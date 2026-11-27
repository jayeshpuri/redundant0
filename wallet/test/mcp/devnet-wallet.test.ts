/**
 * `make demo` with OUR wallet: a seed created by our wallet code (encrypted HD
 * keystore + the same seed in the shielded signer on the devnet backend),
 * driven through the real MCP server on a fresh Anvil with the devnet
 * contracts. Shield / private transfer / unshield / private swap move real
 * tokens on Anvil through the simulated pool account.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Contract, JsonRpcProvider, NonceManager, Wallet, parseEther } from "ethers";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

import { loadConfig } from "../../src/mcp/config.ts";
import { initPolicy } from "../../src/mcp/policy.ts";
import { ANVIL_ADDR_2, ANVIL_KEY_0, call, connect, startAnvil, startFakeBridge, stopAnvil, type FakeBridge } from "./helpers/devchain.ts";

const ROOT = new URL("../../..", import.meta.url).pathname;
const CONTRACTS = join(ROOT, "wallet", "contracts");
const POOL_KEY = "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba";
const POOL = "0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc";
const BOB = ANVIL_ADDR_2;
const ERC20 = ["function balanceOf(address) view returns (uint256)", "function mint(address,uint256)", "function approve(address,uint256)", "function deposit() payable", "function transfer(address,uint256)"];

const temp = mkdtempSync(join(tmpdir(), "devnet-wallet-"));
let anvil: Awaited<ReturnType<typeof startAnvil>>;
let bridge: FakeBridge;
let client: Client;
let provider: JsonRpcProvider;
let address = "";
let baseEnv: Record<string, string | undefined> = {};
const addr: Record<string, string> = {};

function forgeCreate(contract: string, ...args: string[]): string {
  const out = execFileSync("forge", ["create", contract, "--root", CONTRACTS, "--broadcast", "--rpc-url", anvil.url, "--private-key", ANVIL_KEY_0, ...(args.length ? ["--constructor-args", ...args] : [])], { cwd: CONTRACTS, encoding: "utf8", timeout: 300_000 });
  return /Deployed to:\s*(0x[0-9a-fA-F]{40})/.exec(out.replace(/\x1b\[[0-9;]*m/g, ""))![1]!;
}

before(async () => {
  anvil = await startAnvil(31337);
  // No response cache (#13): forge create bumps the deployer's nonce outside
  // ethers, and a cached eth_getTransactionCount from before the last block
  // handed out a spent nonce (NONCE_EXPIRED) on a fast automining Anvil.
  provider = new JsonRpcProvider(anvil.url, 31337, { staticNetwork: true, cacheTimeout: -1 });
  addr.usdc = forgeCreate("src/MockUSDC.sol:MockUSDC", "1000000");
  addr.weth = forgeCreate("src/WETH9.sol:WETH9");
  addr.factory = forgeCreate("src/LocalSwap.sol:LocalSwapFactory");
  addr.router = forgeCreate("src/LocalSwap.sol:LocalSwapRouter", addr.factory, addr.weth);
  // ...and one NonceManager for the seeding sequence, created after the last
  // forge deploy, so each seed transaction gets the next nonce deterministically.
  const deployer = new NonceManager(new Wallet(ANVIL_KEY_0, provider));
  const usdc = new Contract(addr.usdc, ERC20, deployer);
  const weth = new Contract(addr.weth, ERC20, deployer);
  await (await weth.deposit({ value: parseEther("100") })).wait();
  await (await usdc.approve(addr.router, 200_000n * 10n ** 6n)).wait();
  await (await weth.approve(addr.router, parseEther("100"))).wait();
  const router = new Contract(addr.router, ["function addLiquidity(address,address,uint256,uint256,uint256,uint256,address,uint256)"], deployer);
  await (await router.addLiquidity(addr.usdc, addr.weth, 200_000n * 10n ** 6n, parseEther("100"), 0, 0, await deployer.getAddress(), 99_999_999_999n)).wait();

  bridge = await startFakeBridge(temp);
  const walletDir = join(temp, "wallet");
  mkdirSync(walletDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(temp, "password"), "demo-password-123\n", { mode: 0o600 });
  writeFileSync(join(temp, "passphrase"), "demo-passphrase-456\n", { mode: 0o600 });
  writeFileSync(join(temp, "contacts.json"), "[]");
  const env: Record<string, string | undefined> = {
    ...process.env,
    WALLET_DIR: walletDir,
    WALLET_KEY_FILE: join(walletDir, "key"),
    WALLET_NETWORKS_FILE: join(walletDir, "networks.json"),
    WALLET_POLICY_FILE: join(walletDir, "policy.json"),
    WALLET_POLICY_KEY_FILE: join(walletDir, "policy.key"),
    WALLET_LEDGER_FILE: join(walletDir, "ledger.jsonl"),
    WALLET_AUDIT_FILE: join(walletDir, "audit.jsonl"),
    CONTACTBOOK_FILE: join(temp, "contacts.json"),
    WALLET_PASSWORD_FILE: join(temp, "password"),
    WALLET_KEYSTORE_SCRYPT_N: "1024",
    WALLET_APPROVAL_BRIDGE: bridge.file,
    WALLET_APPROVAL_TIMEOUT_MS: "20000",
    EVM_RPC_URL: anvil.url,
    EVM_CHAIN_ID: "31337",
    WALLET_SIGNER_ENABLED: "1",
    WALLET_SHIELDED_BACKEND: "devnet",
    WALLET_SIGNER_DIR: join(temp, "signer"),
    WALLET_SIGNER_PASSPHRASE_FILE: join(temp, "passphrase"),
    WALLET_SIGNER_DEMO: "1",
    WALLET_SIGNER_RPC_URLS: anvil.url,
    WALLET_SIGNER_CHAIN_ID: "31337",
    WALLET_SIGNER_DEVNET_ESCROW_KEY: POOL_KEY,
    WALLET_SIGNER_DEVNET_CONTRACTS: JSON.stringify({ usdc: addr.usdc, weth: addr.weth, router: addr.router }),
  };
  const config = loadConfig(env as NodeJS.ProcessEnv);
  writeFileSync(config.networksFile, JSON.stringify({ networks: [{ name: "Local Anvil", chainId: 31337, rpcUrl: anvil.url, nativeSymbol: "ETH" }] }));
  initPolicy(config, { force: true });

  // Our wallet: created by our code (not an Anvil key), then funded with test tokens.
  const out = execFileSync(join(ROOT, "node_modules", ".bin", "tsx"), [join(ROOT, "wallet", "scripts", "devnet", "our-wallet.ts")], { env: env as NodeJS.ProcessEnv, encoding: "utf8", timeout: 120_000 });
  const info = JSON.parse(out.trim().split("\n").at(-1)!) as { address: string; railgunAddress: string; created: boolean };
  assert.equal(info.created, true);
  address = info.address;
  await (await deployer.sendTransaction({ to: address, value: parseEther("10") })).wait();
  await (await usdc.mint(address, 1_000n * 10n ** 6n)).wait();
  baseEnv = env;
  client = await connect(env);
});

after(async () => {
  await client?.close().catch(() => undefined);
  await bridge?.close();
  if (anvil) await stopAnvil(anvil.child);
  rmSync(temp, { recursive: true, force: true });
});

async function settle(reply: Record<string, unknown>) {
  let r = reply;
  for (let i = 0; r.id && ["pending_approval", "generating_proof", "sending", "submitted"].includes(String(r.status)) && i < 60; i++) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    r = await call(client, "private_draft_status", { id: r.id });
  }
  return r;
}
const usdcOf = async (who: string) => (await new Contract(addr.usdc, ERC20, provider).balanceOf(who)) as bigint;

test("our wallet: fresh seed (not an Anvil key), encrypted keystore, same address public and shielded", async () => {
  assert.ok(![ "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266", POOL ].includes(address));
  assert.equal((await call(client, "wallet_address")).address, address);
  const keystore = JSON.parse(readFileSync(join(temp, "wallet", "keystore.json"), "utf8")) as { crypto?: unknown; Crypto?: unknown };
  assert.ok(keystore.crypto ?? keystore.Crypto, "keystore is encrypted JSON");
  const status = await call(client, "privacy_status");
  assert.equal(status.unlocked, true);
  assert.match(String((status.poi as { note?: string }).note), /DEVNET SIMULATION/);
});

test("shield, private transfer, unshield and private swap move real tokens through the pool", async () => {
  const poolBefore = await usdcOf(POOL);
  bridge.decisions.push(true);
  // No polling: the call waits for the approval and returns the final status.
  const shield = await call(client, "shield", { token: "USDC", amount: "100" });
  assert.equal(shield.status, "confirmed", JSON.stringify(shield));
  const shown = bridge.seen.at(-1)!;
  assert.match(String(shown.recipient), /^0zk1/);
  assert.ok(String(shown.recipient).length > 120, "full-length 0zk recipient reached the window");
  assert.equal((await usdcOf(POOL)) - poolBefore, 100_000_000n);

  bridge.decisions.push(true);
  const friend = "0zk1" + "a".repeat(120);
  const send = await settle(await call(client, "private_transfer", { token: "USDC", amount: "10", recipient: friend }));
  assert.equal(send.status, "confirmed", JSON.stringify(send));

  const bobBefore = await usdcOf(BOB);
  bridge.decisions.push(true);
  const unshield = await settle(await call(client, "unshield", { token: "USDC", amount: "5", recipient: BOB }));
  assert.equal(unshield.status, "confirmed", JSON.stringify(unshield));
  assert.equal((await usdcOf(BOB)) - bobBefore, 5_000_000n);

  bridge.decisions.push(true);
  const swap = await settle(await call(client, "private_swap", { tokenIn: "USDC", tokenOut: "WETH", amount: "20", slippagePct: 1 }));
  assert.equal(swap.status, "confirmed", JSON.stringify(swap));

  const balances = (await call(client, "private_balances")).balances as Array<{ symbol: string; shielded: string }>;
  assert.equal(balances.find((b) => b.symbol === "USDC")!.shielded, "65"); // 100 - 10 - 5 - 20
  assert.ok(Number(balances.find((b) => b.symbol === "WETH")!.shielded) > 0.009);
});

test("denials and malformed input: declined window, over-balance unshield, wrong recipient kind", async () => {
  bridge.decisions.push(false);
  const declined = await call(client, "shield", { token: "USDC", amount: "1" });
  assert.equal(declined.status, "declined");
  assert.equal(declined.message, "The user declined.");
  const pending = await call(client, "shield", { token: "USDC", amount: "1", waitForFinal: false });
  assert.equal(pending.status, "pending_approval");
  assert.equal((await settle(pending)).status, "declined"); // empty decision queue denies
  const tooMuch = await call(client, "unshield", { token: "USDC", amount: "100000", recipient: BOB });
  assert.equal(tooMuch.status, "denied");
  const wrongKind = await call(client, "private_transfer", { token: "USDC", amount: "1", recipient: BOB });
  assert.equal(wrongKind.status, "denied");
  assert.match(String(wrongKind.message), /unshield/, "a 0x recipient for a private send points at unshield");
  assert.deepEqual(bridge.rejected, [], "every approval request was valid for the real Pi bridge");
});

test("make demo WALLET_PHRASE: the first run imports the user's phrase, a different phrase is refused", () => {
  const phrase = "test test test test test test test test test test test junk";
  const dir = join(temp, "own-phrase");
  mkdirSync(join(dir, "wallet"), { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, "password"), "own-password-123\n", { mode: 0o600 });
  writeFileSync(join(dir, "passphrase"), "own-passphrase-456\n", { mode: 0o600 });
  const phraseFile = join(dir, "phrase.txt");
  writeFileSync(phraseFile, `${phrase}\n`, { mode: 0o600 });
  const env = {
    ...baseEnv,
    WALLET_DIR: join(dir, "wallet"),
    WALLET_KEY_FILE: join(dir, "wallet", "key"),
    WALLET_PASSWORD_FILE: join(dir, "password"),
    WALLET_SIGNER_DIR: join(dir, "signer"),
    WALLET_SIGNER_PASSPHRASE_FILE: join(dir, "passphrase"),
    DEMO_WALLET_PHRASE_FILE: phraseFile,
  } as NodeJS.ProcessEnv;
  const script = [join(ROOT, "wallet", "scripts", "devnet", "our-wallet.ts")];
  const tsx = join(ROOT, "node_modules", ".bin", "tsx");

  const first = JSON.parse(execFileSync(tsx, script, { env, encoding: "utf8", timeout: 120_000 }).trim().split("\n").at(-1)!);
  assert.equal(first.address, "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266");
  assert.equal(first.imported, true);
  assert.match(first.railgunAddress, /^0zk1/);
  assert.equal(existsSync(join(dir, "wallet", "RECOVERY-PHRASE.txt")), false, "the user's phrase is not copied");

  // Same phrase again: reused, not re-imported.
  const again = JSON.parse(execFileSync(tsx, script, { env, encoding: "utf8", timeout: 120_000 }).trim().split("\n").at(-1)!);
  assert.deepEqual([again.address, again.created, again.imported], [first.address, false, false]);

  writeFileSync(phraseFile, "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about\n", { mode: 0o600 });
  assert.throws(
    () => execFileSync(tsx, script, { env, encoding: "utf8", timeout: 120_000, stdio: "pipe" }),
    (error: { stderr?: string }) => /make demo-reset/.test(String(error.stderr)),
  );
});
