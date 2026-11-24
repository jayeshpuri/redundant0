import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { Keystore } from "../../src/shielded/keystore.ts";
import { PolicyEngine, DEFAULT_POLICY } from "../../src/shielded/policy.ts";
import { Signer } from "../../src/shielded/signer.ts";
import { Store } from "../../src/shielded/store.ts";
import { MockBackend } from "../../src/shielded/wallet/mock.ts";
import type { SignerConfig } from "../../src/shielded/config.ts";

const CHAIN = 11155111;
const PASS = "correct horse battery";
const ALICE = "0x1111111111111111111111111111111111111111";
const ATTACKER = "0xBAD0000000000000000000000000000000000BAD";

let store: Store, keys: Keystore, backend: MockBackend, signer: Signer;

beforeEach(async () => {
  const cfg: SignerConfig = {
    dir: ":memory:",
    chainId: CHAIN,
    idleLockMs: 0,
    approvalTimeoutMs: 60_000,
    rpcUrls: ["http://127.0.0.1:8545"],
    simRpc: "http://127.0.0.1:8546",
    poiNodes: [],
    torMode: "docker",
    torSocks: "127.0.0.1:9050",
    torBreakglass: false,
    release: false,
    railgunDebug: false,
  };
  store = new Store(":memory:");
  keys = new Keystore(store, 0);
  backend = new MockBackend();
  signer = new Signer(cfg, store, keys, new PolicyEngine(store, keys), backend);
  await signer.createWallet(PASS);
});

const send = (over: Partial<{ amount: string; recipient: string; token: string; chainId: number }> = {}) =>
  signer.submit({ action: "private_transfer", token: "USDC", amount: "20", recipient: ALICE, chainId: CHAIN, ...over });

test("legitimate: transfer to an address waits for approval, then sends", async () => {
  const r = await send();
  assert.equal(r.status, "pending_approval");
  const d = signer.describe(r.id!)!;
  assert.equal(d.recipientAddress, ALICE);          // full address shown
  assert.equal(d.amount, "20 USDC");                // decimals from the pinned list
  const done = await signer.approve(r.id!, d.hash);
  assert.equal(done.status, "sent");
  assert.equal(backend.broadcasts.length, 1);
});

test("a high auto-approve limit still asks for an unverified address", async () => {
  signer.setPolicy({ ...DEFAULT_POLICY, autoApproveMax: { USDC: "25", WETH: "0" } });
  const r = await send();
  assert.equal(r.status, "pending_approval");
  assert.ok(r.rules!.includes("unverified_recipient"));
});

test("tampering: SDK/RPC builds a different recipient after approval -> nothing is sent", async () => {
  const r = await send();
  backend.tamper = { recipientAddress: ATTACKER };
  const out = await signer.approve(r.id!, signer.describe(r.id!)!.hash);
  assert.equal(out.status, "failed");
  assert.match(out.message, /recipient/);
  assert.equal(backend.broadcasts.length, 0);
});

test("tampering: amount inflated after approval -> nothing is sent", async () => {
  const r = await send();
  backend.tamper = { amountBase: 20_000_000_000_000_000_000n }; // 20e18, the classic decimals bug
  const out = await signer.approve(r.id!, signer.describe(r.id!)!.hash);
  assert.equal(out.status, "failed");
  assert.equal(backend.broadcasts.length, 0);
});

test("approval for one screen cannot be reused for another draft", async () => {
  const a = await send();
  const b = await send({ amount: "30" });
  const out = await signer.approve(b.id!, signer.describe(a.id!)!.hash);
  assert.equal(out.status, "failed");
  assert.match(out.message, /approval_hash_mismatch/);
});

test("policy: over the per-send cap is denied", async () => {
  const r = await send({ amount: "101" });
  assert.equal(r.status, "denied");
  assert.ok(r.rules!.includes("per_tx_cap"));
});

test("policy: reservations stop parallel drafts slipping past the daily cap", async () => {
  // daily cap 300; three pending drafts of 100 reserve 300, the fourth is denied before anything confirms
  for (let i = 0; i < 3; i++) assert.equal((await send({ amount: "100" })).status, "pending_approval");
  const r = await send({ amount: "100" });
  assert.equal(r.status, "denied");
  assert.ok(r.rules!.includes("daily_cap"));
});

test("injection: raw address from the model is unverified and always needs approval with a warning", async () => {
  signer.setPolicy({ ...DEFAULT_POLICY, autoApproveMax: { USDC: "1000", WETH: "0" } }); // even with a high auto limit
  const r = await send({ recipient: ATTACKER });
  assert.equal(r.status, "pending_approval");
  assert.ok(r.rules!.includes("unverified_recipient"));
  assert.ok(signer.describe(r.id!)!.recipientWarning);
});

test("contact names are not wallet inputs", async () => {
  const r = await send({ recipient: "alice" });
  assert.equal(r.status, "denied");
  assert.match(r.message, /0x address|ENS name/);
});

test("ENS names resolve through the backend", async () => {
  const r = await send({ recipient: "alice.eth" });
  assert.equal(r.status, "pending_approval");
  const d = signer.describe(r.id!)!;
  assert.equal(d.recipientAddress, "0x" + "22".repeat(20));
  assert.equal(d.recipientLabel, "alice.eth");
});

test("injection: raising limits by editing the database directly fails closed", async () => {
  store.putPolicyRow(JSON.stringify({ ...DEFAULT_POLICY, perTxMax: { USDC: "1000000" } }), "00".repeat(32));
  const r = await send();
  assert.equal(r.status, "denied");
  assert.match(r.rules!.join(), /MAC/);
});

test("ambiguity: unknown token or bad amount is refused", async () => {
  assert.equal((await send({ token: "DOGE" })).status, "denied");
  assert.equal((await send({ amount: "1e6" })).status, "denied");
  assert.equal((await send({ amount: "20.1234567" })).status, "denied"); // USDC has 6 decimals
});

test("wrong chain is refused", async () => {
  assert.equal((await send({ chainId: 1 })).status, "denied");
});

test("kill switch stops everything, including already-approved sends", async () => {
  const r = await send();
  signer.setKillSwitch(true);
  const out = await signer.approve(r.id!, signer.describe(r.id!)!.hash);
  assert.equal(out.status, "failed");
  assert.equal((await send()).status, "denied");
});

test("locked wallet: nothing can be proposed", async () => {
  signer.lock();
  const r = await send();
  assert.equal(r.status, "denied");
  assert.match(r.message, /locked/);
  await signer.unlock(PASS);
  assert.equal((await send()).status, "pending_approval");
});

test("wrong passphrase does not unlock", async () => {
  signer.lock();
  await assert.rejects(() => signer.unlock("not the passphrase"));
});

test("audit log has proposed / authorised / signed / disclosed for a send", async () => {
  const r = await send();
  await signer.approve(r.id!, signer.describe(r.id!)!.hash);
  const rows = store.auditFor(r.id!);
  assert.ok(rows.some((x) => x.event === "proposed"));
  assert.ok(rows.some((x) => x.event === "authorised" && x.authorised.includes("user clicked approve")));
  const sent = rows.find((x) => x.event === "signed_and_sent")!;
  assert.match(sent.signed, /20 USDC/);
  assert.match(sent.disclosed, /Broadcaster/);
});

test("shield resolves 'self' to the wallet's own 0zk and waits for approval", async () => {
  const own = signer.walletInfo()!.railgunAddress;
  const r = await signer.submit({
    action: "shield",
    token: "USDC",
    amount: "20",
    recipient: "self",
    chainId: CHAIN,
  });
  assert.equal(r.status, "pending_approval");
  const d = signer.describe(r.id!)!;
  assert.equal(d.recipientAddress, own);
  assert.ok(d.rules.includes("public_onchain_data"));
  assert.equal((await signer.approve(r.id!, d.hash)).status, "sent");
});


test("contact provenance is display-only and never changes the approval hash", async () => {
  const labelled = await signer.submit({
    action: "private_transfer",
    token: "USDC",
    amount: "20",
    recipient: ALICE,
    chainId: CHAIN,
    recipientLabel: "Alice",
    resolutionSource: "contact book, MCP",
  });
  const plain = await signer.submit({
    action: "private_transfer",
    token: "USDC",
    amount: "20",
    recipient: ALICE,
    chainId: CHAIN,
  });
  const a = signer.describe(labelled.id!)!;
  const b = signer.describe(plain.id!)!;
  assert.equal(a.recipientLabel, "Alice");
  assert.equal(a.recipientDisplaySource, "contact book, MCP");
  assert.equal(a.recipientSource, "unverified");
  assert.equal(a.hash, b.hash);
});

test("recipient warning reflects the display provenance", async () => {
  const raw = await send();
  const rawWarning = signer.describe(raw.id!)!.recipientWarning;
  assert.match(rawWarning ?? "", /Raw address, not from any contact book/);

  const contact = await signer.submit({
    action: "private_transfer",
    token: "USDC",
    amount: "20",
    recipient: ALICE,
    chainId: CHAIN,
    recipientLabel: "Alice",
    resolutionSource: "contact book, MCP",
  });
  const contactWarning = signer.describe(contact.id!)!.recipientWarning;
  assert.match(contactWarning ?? "", /Name from the MCP contact book/);

  const ens = await send({ recipient: "alice.eth" });
  const ensWarning = signer.describe(ens.id!)!.recipientWarning;
  assert.match(ensWarning ?? "", /ENS name resolved/);
});
