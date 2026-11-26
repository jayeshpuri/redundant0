/** Unit tests for the agent-wallet building blocks (no chain). */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Interface, MaxUint256, SigningKey, Transaction, Wallet, getAddress, parseEther, recoverAddress } from "ethers";

import { decodeCalldata, decodeTypedData } from "../../src/mcp/agent/decode.ts";
import {
  caveatsFor,
  decodePermissionContext,
  encodePermissionContext,
  newDelegation,
  type DelegationContracts,
} from "../../src/mcp/agent/delegation.ts";
import { authorizationDigest, decodeSetCodeTx, delegatedTo, signAuthorization, signSetCodeTx, signingHash } from "../../src/mcp/agent/eip7702.ts";
import { checkAgentPolicy, OutflowLedger } from "../../src/mcp/agent/policy-agent.ts";
import { RequestStore } from "../../src/mcp/agent/requests.ts";
import { assessCall } from "../../src/mcp/agent/threat.ts";
import { chainIdForNetwork, urlAllowed } from "../../src/mcp/agent/x402.ts";
import type { Policy } from "../../src/mcp/policy.schema.ts";

const temp = mkdtempSync(join(tmpdir(), "agent-unit-"));
after(() => rmSync(temp, { recursive: true, force: true }));

const ERC20 = new Interface(["function approve(address,uint256)", "function transfer(address,uint256)"]);
const BOB = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const CAROL = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const TOKEN = "0x5FbDB2315678afecb367f032d93F642f64180aa3";

function policy(agent: Policy["agent"]): Policy {
  return {
    version: 1, chains: [31337], perTxCapWei: "1", dailyCapWei: "1", feeCapWei: "1",
    tokens: [{ chainId: 31337, address: TOKEN, symbol: "USDC", decimals: 6, maxPerTx: "1", maxDaily: "1" }],
    autoApproveBelowWei: "0", contacts: { allowUnverified: false }, sessions: [],
    disclosure: { showBalanceToModel: true, showHistoryToModel: true, maskAddressesInToolOutput: false },
    agent,
  };
}

test("decode: transfer, unlimited approve, unknown selector, batch via multicall", () => {
  const transfer = decodeCalldata(ERC20.encodeFunctionData("transfer", [BOB, 5n]));
  assert.deepEqual(transfer.transfer, { to: BOB, amount: "5" });
  assert.deepEqual(decodeCalldata(ERC20.encodeFunctionData("approve", [BOB, MaxUint256])).risks, ["token_approval", "unlimited_approval"]);
  assert.deepEqual(decodeCalldata("0xdeadbeef00").risks, ["unknown_selector"]);
  const multicall = new Interface(["function aggregate3((address,bool,bytes)[])"]).encodeFunctionData("aggregate3", [[[TOKEN, false, ERC20.encodeFunctionData("approve", [BOB, MaxUint256])]]]);
  const batch = decodeCalldata(multicall);
  assert.ok(batch.risks.includes("batch_call") && batch.risks.includes("unlimited_approval"));
});

test("decode typed data: permit, EIP-3009 and unknown messages", () => {
  const permit = decodeTypedData({ domain: { chainId: 1, verifyingContract: TOKEN }, types: { Permit: [] }, primaryType: "Permit", message: { spender: BOB, value: MaxUint256.toString(), deadline: "1" } });
  assert.equal(permit.kind, "permit");
  assert.ok(permit.risks.includes("unlimited_approval"));
  assert.equal(decodeTypedData({ domain: {}, types: { TransferWithAuthorization: [] }, message: { to: BOB, value: "1" } }).kind, "transfer_authorization");
  assert.equal(decodeTypedData({ domain: {}, types: { Mail: [] }, message: {} }).kind, "other");
});

test("threat: calldata to an EOA and unlimited approval to an EOA are malicious", () => {
  const data = ERC20.encodeFunctionData("approve", [BOB, MaxUint256]);
  const base = { to: TOKEN, data, value: 0n, decoded: decodeCalldata(data), isAllowed: () => false, isDenied: () => false };
  assert.equal(assessCall({ ...base, targetHasCode: false }).level, "malicious");
  assert.equal(assessCall({ ...base, targetHasCode: true, spenderHasCode: false }).level, "malicious");
  const flagged = assessCall({ ...base, targetHasCode: true, spenderHasCode: true });
  assert.equal(flagged.level, "flagged");
  assert.ok(flagged.reasons.includes("unlimited_approval"));
});

test("agent policy: guard denies, beast warns, unpriced and denylisted handled", () => {
  const ledger = new OutflowLedger(join(temp, "outflow.jsonl"));
  const agent = { mode: "guard" as const, allowlists: { addresses: [BOB], tokenRecipients: [] }, outflow: { windowHours: 24, limitUsd: "100" }, prices: { ETH: "2000" }, denylist: [CAROL] };
  const input = { chainId: 31337, targets: [CAROL], tokenRecipients: [], tokens: [], outflows: [{ symbol: "ETH", amount: parseEther("0.1"), decimals: 18 }], verifiedContacts: [] };
  const guard = checkAgentPolicy(policy(agent), input, ledger);
  assert.ok(guard.deny.some((d) => d.startsWith("denylisted_address")));
  assert.ok(guard.deny.some((d) => d.startsWith("address_not_allowlisted")));
  assert.ok(guard.deny.some((d) => d.startsWith("outflow_limit"))); // $200 > $100
  const beast = checkAgentPolicy(policy({ ...agent, mode: "beast" }), input, ledger);
  assert.deepEqual(beast.deny, [`denylisted_address:${CAROL}`]); // denylist is never relaxed
  assert.ok(beast.warnings.some((w) => w.startsWith("beast_mode:outflow_limit")));
  const unpriced = checkAgentPolicy(policy(agent), { ...input, targets: [BOB], outflows: [{ symbol: "DOGE", amount: 1n, decimals: 0 }] }, ledger);
  assert.deepEqual(unpriced.deny, ["unpriced_outflow:DOGE"]);
  ledger.record("a", 60);
  const windowed = checkAgentPolicy(policy(agent), { ...input, targets: [BOB], outflows: [{ symbol: "ETH", amount: parseEther("0.025"), decimals: 18 }] }, ledger);
  assert.ok(windowed.deny.some((d) => d.startsWith("outflow_limit:110.00"))); // $60 used + $50
  const missingAgent = checkAgentPolicy(policy(undefined), { ...input, targets: [], outflows: [] }, ledger);
  assert.equal(missingAgent.mode, "guard");
});

test("request store persists, expires stale approvals on reload, and keeps terminal states final", () => {
  const file = join(temp, "requests.jsonl");
  const store = new RequestStore(file);
  const pending = store.create({ kind: "sign_message", chainId: 1, account: BOB, summary: "x", reasons: [], warnings: [] });
  const done = store.create({ kind: "sign_message", chainId: 1, account: BOB, summary: "y", reasons: [], warnings: [] });
  store.update(done.pollingId, { state: "signed" });
  assert.throws(() => store.update(done.pollingId, { state: "failed" }), /already signed/);
  const reloaded = new RequestStore(file);
  assert.equal(reloaded.get(pending.pollingId)!.state, "expired");
  assert.equal(reloaded.get(done.pollingId)!.state, "signed");
});

test("EIP-7702: authorization recovers to the signer; type-4 tx round-trips and signs over its fields", () => {
  const wallet = Wallet.createRandom();
  const key = new SigningKey(wallet.privateKey);
  const auth = signAuthorization(key, 31337n, CAROL, 5n);
  assert.equal(recoverAddress(authorizationDigest(31337n, CAROL, 5n), { r: auth.r, s: auth.s, yParity: auth.yParity as 0 | 1 }), wallet.address);
  const tx = { chainId: 31337n, nonce: 4n, maxPriorityFeePerGas: 1n, maxFeePerGas: 2n, gasLimit: 100_000n, to: wallet.address, value: 0n, data: "0x", authorizationList: [auth] };
  const { raw } = signSetCodeTx(key, tx);
  const decoded = decodeSetCodeTx(raw);
  assert.equal(decoded.to, wallet.address);
  assert.deepEqual(decoded.authorizations, [{ chainId: 31337n, address: getAddress(CAROL), nonce: 5n }]);
  assert.notEqual(signingHash(tx), signingHash({ ...tx, authorizationList: [{ ...auth, address: BOB }] }));
  assert.throws(() => Transaction.from(raw)); // ethers 6.13 cannot parse type 4: why this module exists
  assert.equal(delegatedTo(`0xef0100${CAROL.slice(2).toLowerCase()}`), getAddress(CAROL));
  assert.equal(delegatedTo("0x6080"), undefined);
});

test("caveats: terms layouts match the enforcers; permission contexts round-trip", () => {
  const contracts: DelegationContracts = {
    delegationManager: BOB,
    statelessDeleGator: CAROL,
    enforcers: Object.fromEntries(["NativeTokenPeriodTransferEnforcer", "ERC20TransferAmountEnforcer", "AllowedTargetsEnforcer", "AllowedMethodsEnforcer", "TimestampEnforcer", "LimitedCallsEnforcer", "ValueLteEnforcer"].map((name, i) => [name, `0x${String(i + 1).padStart(40, "0")}`])),
  };
  const periodic = caveatsFor({ type: "native-token-periodic", amount: 5n, periodSeconds: 60, startTimestamp: 7, allowedTargets: [BOB, CAROL], allowedMethods: ["transfer(address,uint256)"], validUntil: 99, maxCalls: 3, maxValueWei: 1n }, contracts);
  assert.equal((periodic[0]!.terms.length - 2) / 2, 96); // packed uint256 x3
  assert.equal((periodic[1]!.terms.length - 2) / 2, 40); // two packed addresses
  assert.equal(periodic[2]!.terms, "0xa9059cbb");
  assert.equal((periodic[3]!.terms.length - 2) / 2, 32); // ValueLte uint256
  assert.equal((periodic[4]!.terms.length - 2) / 2, 32); // uint128 + uint128
  const erc20 = caveatsFor({ type: "erc20-token-allowance", amount: 9n, token: TOKEN }, contracts);
  assert.equal((erc20[0]!.terms.length - 2) / 2, 52); // address + uint256 packed
  assert.throws(() => caveatsFor({ type: "erc20-token-periodic", amount: 1n }, contracts), /need a token/);
  assert.throws(() => caveatsFor({ type: "native-token-allowance", amount: 0n }, contracts), /greater than zero/);
  assert.throws(() => caveatsFor({ type: "native-token-allowance", amount: 1n }, contracts), /NativeTokenTransferAmountEnforcer is not deployed/);
  const d = { ...newDelegation(BOB, CAROL, periodic), signature: "0x1234" };
  assert.deepEqual(decodePermissionContext(encodePermissionContext([d])), [d]);
});

test("x402 helpers: only https or localhost http; network names map to chains", () => {
  assert.ok(urlAllowed("https://api.example.com/x"));
  assert.ok(urlAllowed("http://127.0.0.1:4021/weather"));
  assert.equal(urlAllowed("http://example.com/"), undefined);
  assert.equal(urlAllowed("https://user:pass@example.com/"), undefined);
  assert.equal(urlAllowed("file:///etc/passwd"), undefined);
  assert.equal(chainIdForNetwork("base-sepolia"), 84532);
  assert.equal(chainIdForNetwork("eip155:31337"), 31337);
  assert.equal(chainIdForNetwork("mars"), undefined);
});
