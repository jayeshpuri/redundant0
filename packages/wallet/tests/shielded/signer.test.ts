import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { Keystore } from "../../src/shielded/keystore.ts";
import { PolicyEngine, DEFAULT_POLICY, LEGACY_DEFAULT_POLICIES } from "../../src/shielded/policy.ts";
import { Signer } from "../../src/shielded/signer.ts";
import { Store } from "../../src/shielded/store.ts";
import { MockBackend } from "../../src/shielded/wallet/mock.ts";
import type { SignerConfig } from "../../src/shielded/config.ts";

const CHAIN = 11155111;
const PASS = "correct horse battery";
// Private transfers need 0zk recipients (the real backend and the signer both refuse 0x).
const ALICE = "0zk1" + "a".repeat(120);
const ATTACKER = "0zk1" + "x".repeat(120);
const ALICE_PUBLIC = "0x1111111111111111111111111111111111111111";

let store: Store, keys: Keystore, backend: MockBackend, signer: Signer;

beforeEach(async () => {
    const cfg: SignerConfig = {
        dir: ":memory:",
        chainId: CHAIN,
        idleLockMs: 0,
        approvalTimeoutMs: 60_000,
        rpcUrls: ["http://127.0.0.1:1"],
        poiNodes: [],
        poiMode: "off",
        broadcastMode: "public_wallet",
        wakuFeeSigners: [],
        wakuDirect: false,
        confirmations: 1,
        receiptTimeoutMs: 1_000,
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
    signer.submit({
        action: "private_transfer",
        token: "USDC",
        amount: "20",
        recipient: ALICE,
        chainId: CHAIN,
        ...over,
    });

test("legitimate: transfer to an address waits for approval, then sends", async () => {
    const r = await send();
    assert.equal(r.status, "pending_approval");
    const d = signer.describe(r.id!)!;
    assert.equal(d.recipientAddress, ALICE); // full address shown
    assert.equal(d.amount, "20 USDC"); // decimals from the pinned list
    const done = await signer.approve(r.id!, d.hash);
    assert.equal(done.status, "confirmed");
    assert.equal(backend.broadcasts.length, 1);
});

test("a high auto-approve limit still asks, since the shielded wallet has no address book", async () => {
    signer.setPolicy({ ...DEFAULT_POLICY, autoApproveMax: { USDC: "25", WETH: "0" } });
    const r = await send();
    assert.equal(r.status, "pending_approval");
    assert.ok(r.rules!.includes("recipient_requires_review"));
});

test("lost exit verification after approval prevents proof and broadcast", async () => {
    const proposal = await send();
    // Exercise the network-backend branch without performing network I/O:
    // there is no installed proxy, so verification must fail immediately.
    Object.defineProperty(backend, "offline", { value: false });
    backend.proveAndPopulate = async () => {
        assert.fail("proof must not start");
    };
    const done = await signer.approve(proposal.id!, signer.describe(proposal.id!)!.hash);
    assert.equal(done.status, "failed");
    assert.match(JSON.stringify(done), /does not match the installed route/);
    assert.equal(backend.broadcasts.length, 0);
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

test("injection: raw address from the model always needs approval with a warning", async () => {
    signer.setPolicy({ ...DEFAULT_POLICY, autoApproveMax: { USDC: "1000", WETH: "0" } }); // even with a high auto limit
    const r = await send({ recipient: ATTACKER });
    assert.equal(r.status, "pending_approval");
    assert.ok(r.rules!.includes("recipient_requires_review"));
    assert.ok(signer.describe(r.id!)!.recipientWarning);
});

test("contact names are not wallet inputs", async () => {
    const r = await send({ recipient: "alice" });
    assert.equal(r.status, "denied");
    assert.match(r.message, /0x address|ENS name/);
});

test("ENS names resolve through the backend (unshield to a public address)", async () => {
    const r = await signer.submit({
        action: "unshield",
        token: "USDC",
        amount: "20",
        recipient: "alice.eth",
        chainId: CHAIN,
    });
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
    // Default mode self-signs: the disclosure must say the 0x paid gas.
    assert.match(sent.disclosed, /your 0x address paid the gas/);
    // Mock backend, no Tor routing installed: the RPC line must not claim Tor.
    assert.doesNotMatch(sent.disclosed, /via Tor/);
    assert.match(sent.disclosed, /RPC \(direct, NO Tor\)/);
});

test("the disclosure says Tor only when Tor routing is really installed", async () => {
    const torStore = new Store(":memory:");
    const torKeys = new Keystore(torStore, 0);
    let routed = true;
    const viaTor = new Signer(
        (signer as unknown as { cfg: SignerConfig }).cfg,
        torStore,
        torKeys,
        new PolicyEngine(torStore, torKeys),
        new MockBackend(),
        () => (routed ? "tor" : "socks"),
    );
    await viaTor.createWallet(PASS);
    const r = await viaTor.submit({
        action: "private_transfer",
        token: "USDC",
        amount: "20",
        recipient: ALICE,
        chainId: CHAIN,
    });
    assert.ok(viaTor.describe(r.id!)!.becomesPublic.includes("RPC (via Tor): reads only, not your IP"));
    routed = false;
    assert.ok(!viaTor.describe(r.id!)!.becomesPublic.some((line) => line.includes("via Tor")));
    assert.ok(viaTor.describe(r.id!)!.becomesPublic.some((line) => line.includes("Tor exit unverified")));
});

test("break-glass (direct RPC): the disclosure never claims Tor, before approval or in the audit", async () => {
    const glassStore = new Store(":memory:");
    const glassKeys = new Keystore(glassStore, 0);
    const glass = new Signer(
        {
            dir: ":memory:",
            chainId: CHAIN,
            idleLockMs: 0,
            approvalTimeoutMs: 60_000,
            rpcUrls: ["http://127.0.0.1:1"],
            poiNodes: [],
            poiMode: "off",
            broadcastMode: "public_wallet",
            wakuFeeSigners: [],
            wakuDirect: false,
            confirmations: 1,
            receiptTimeoutMs: 1_000,
            torMode: "docker",
            torSocks: "127.0.0.1:9050",
            torBreakglass: true,
            release: false,
            railgunDebug: false,
        },
        glassStore,
        glassKeys,
        new PolicyEngine(glassStore, glassKeys),
        new MockBackend(),
    );
    await glass.createWallet(PASS);
    const r = await glass.submit({
        action: "private_transfer",
        token: "USDC",
        amount: "20",
        recipient: ALICE,
        chainId: CHAIN,
    });
    assert.equal(r.status, "pending_approval");
    const shown = glass.describe(r.id!)!;
    assert.ok(!shown.becomesPublic.some((line) => line.includes("via Tor")), shown.becomesPublic.join(" | "));
    assert.ok(
        shown.becomesPublic.some(
            (line) => /direct, developer break-glass, NO Tor/.test(line) && /sees your IP/.test(line),
        ),
    );
    await glass.approve(r.id!, shown.hash);
    const sent = glassStore.auditFor(r.id!).find((x) => x.event === "signed_and_sent")!;
    assert.doesNotMatch(sent.disclosed, /via Tor/);
    assert.match(sent.disclosed, /developer break-glass, NO Tor/);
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
    assert.equal((await signer.approve(r.id!, d.hash)).status, "confirmed");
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

    const ens = await signer.submit({
        action: "unshield",
        token: "USDC",
        amount: "20",
        recipient: "alice.eth",
        chainId: CHAIN,
    });
    const ensWarning = signer.describe(ens.id!)!.recipientWarning;
    assert.match(ensWarning ?? "", /ENS name resolved/);
});

// ---------- lifecycle: proof progress, receipts, POI follow-up ----------

test("lifecycle: proof progress is reported, receipt confirms, POI follow-up runs", async () => {
    const r = await send();
    const done = await signer.approve(r.id!, signer.describe(r.id!)!.hash);
    assert.equal(done.status, "confirmed");
    assert.equal(done.proofProgress, 1);
    assert.equal(done.blockNumber, 1);
    assert.deepEqual(backend.progress, [0.25, 0.5, 1]);
    assert.equal(backend.afterSends.length, 1);
    assert.equal(backend.afterSends[0], done.txHash);
    assert.ok(store.auditFor(r.id!).some((x) => x.event === "confirmed"));
});

test("lifecycle: a reverted receipt fails the draft and releases the daily-cap reservation", async () => {
    backend.receiptResult = { status: "reverted", blockNumber: 9 };
    const r = await send({ amount: "100" });
    const out = await signer.approve(r.id!, signer.describe(r.id!)!.hash);
    assert.equal(out.status, "failed");
    assert.ok(out.rules!.includes("reverted_onchain"));
    assert.equal(backend.afterSends.length, 0);
    // 300 daily cap: the reverted 100 no longer counts.
    for (let i = 0; i < 3; i++) assert.equal((await send({ amount: "100" })).status, "pending_approval");
});

test("lifecycle: a receipt timeout leaves the draft submitted (reserved), refresh confirms it later", async () => {
    backend.receiptResult = { status: "timeout" };
    const r = await send();
    const out = await signer.approve(r.id!, signer.describe(r.id!)!.hash);
    assert.equal(out.status, "submitted");
    assert.ok(out.txHash);
    backend.receiptResult = { status: "confirmed", blockNumber: 42 };
    const refreshed = await signer.refreshStatus(r.id!);
    assert.equal(refreshed.status, "confirmed");
    assert.equal(refreshed.blockNumber, 42);
});

test("lifecycle: a POI follow-up error does not turn a confirmed send into a failure", async () => {
    backend.afterSend = async () => {
        throw new Error("poi node down");
    };
    const r = await send();
    const out = await signer.approve(r.id!, signer.describe(r.id!)!.hash);
    assert.equal(out.status, "confirmed");
    assert.ok(out.rules!.some((rule) => rule.startsWith("poi_followup_failed")));
});

test("self-signing a private transfer always asks, even inside the auto-approve limit", async () => {
    signer.setPolicy({ ...DEFAULT_POLICY, autoApproveMax: { USDC: "1000", WETH: "0" } });
    const r = await send({ amount: "1" });
    assert.equal(r.status, "pending_approval");
    assert.ok(r.rules!.includes("self_sign_links_public_address"));
    const d = signer.describe(r.id!)!;
    assert.equal(d.broadcastMode, "public_wallet");
    assert.equal(d.linksPublicAddress, true);
});

// ---------- estimate failures ----------

test("estimate failure names the RPC node's own error, not just 'RPC connection error.'", async () => {
    // What Railgun's sanitizeError throws when the RPC provider refuses a request.
    const ethersError = Object.assign(
        new Error('missing revert data (action="estimateGas", transaction={ "data": "0xd5774a28" })'),
        {
            code: "CALL_EXCEPTION",
            info: {
                error: {
                    code: -32603,
                    message:
                        "failed to get account for 0x7e3d929EbD5bDC84d02Bd3205c777578f33A214D: HTTP error 403 with body: Archive requests require a personal token.",
                },
            },
        },
    );
    backend.estimate = async () => {
        throw new Error("RPC connection error.", { cause: ethersError });
    };
    const r = await signer.submit({ action: "shield", token: "ETH", amount: "0.0003", recipient: "", chainId: CHAIN });
    assert.equal(r.status, "denied");
    assert.deepEqual(r.rules, ["estimate_failed"]);
    assert.match(
        r.message,
        /^Could not prepare: RPC connection error\. \(RPC node said: failed to get account for 0x7e3d929E/,
    );
    assert.match(r.message, /Archive requests require a personal token/);
    assert.doesNotMatch(r.message, /make demo-stop|fork/, "no fork-era hint");
    assert.doesNotMatch(r.message, /0xd5774a28/, "the transaction payload stays out of the message");
});

const RAILGUN_TOO_LOW =
    "RAILGUN spendable private balance too low for 0xfff9976782d46cc05630d1f6ebab18b2324d6b14. Amount required: 2000000000000000. Balance: 0.";

test("private transfer with no shielded funds: says it is empty (not clearing) and points to shield({ recipient })", async () => {
    backend.estimate = async () => {
        throw new Error(RAILGUN_TOO_LOW);
    };
    backend.balances = async () => [
        { symbol: "ETH", address: "native", decimals: 18, public: "5", shielded: "0", spendable: "0", clearing: "0" },
    ];
    const r = await send({ token: "ETH", amount: "0.002" });
    assert.equal(r.status, "denied");
    assert.deepEqual(r.rules, ["estimate_failed", "insufficient_shielded_balance"]);
    assert.match(r.message, /not enough spendable shielded ETH for 0\.002/);
    assert.match(r.message, /spendable shielded ETH is 0 and nothing is clearing/);
    assert.match(r.message, /someone else's 0zk address go to them/);
    assert.match(r.message, /shield\(\{ recipient \}\)/);
    assert.doesNotMatch(r.message, /check private_balances later/);
    assert.equal(backend.broadcasts.length, 0);
});

test("private transfer while funds are still clearing: names the clearing amount and says to wait", async () => {
    backend.estimate = async () => {
        throw new Error(RAILGUN_TOO_LOW);
    };
    backend.balances = async () => [
        {
            symbol: "ETH",
            address: "native",
            decimals: 18,
            public: "5",
            shielded: "0.9975",
            spendable: "0",
            clearing: "0.9975",
        },
    ];
    const r = await send({ token: "ETH", amount: "0.002" });
    assert.equal(r.status, "denied");
    assert.match(r.message, /0\.9975 more is still clearing/);
    assert.match(r.message, /check private_balances later/);
});

test("unshield with too little shielded balance suggests shielding to yourself first", async () => {
    backend.estimate = async () => {
        throw new Error(RAILGUN_TOO_LOW);
    };
    const r = await signer.submit({
        action: "unshield",
        token: "USDC",
        amount: "1000",
        recipient: ALICE_PUBLIC,
        chainId: CHAIN,
    });
    assert.equal(r.status, "denied");
    assert.ok(r.rules!.includes("insufficient_shielded_balance"));
    assert.match(r.message, /spendable shielded USDC is 40 \(10 more is still clearing/);
    assert.match(r.message, /Shield funds to yourself first/);
});

test("shortfall message still explains the route when the balance lookup fails", async () => {
    backend.estimate = async () => {
        throw new Error(RAILGUN_TOO_LOW);
    };
    backend.balances = async () => {
        throw new Error("engine busy");
    };
    const r = await send({ token: "ETH", amount: "0.002" });
    assert.equal(r.status, "denied");
    assert.match(
        r.message,
        /^Could not prepare: not enough spendable shielded ETH for 0\.002\. Shields to someone else's/,
    );
    assert.match(r.message, /shield\(\{ recipient \}\)/);
});

test("estimate failure without a node error keeps the plain message", async () => {
    backend.estimate = async () => {
        throw new Error("public ETH balance 0 is below 0.0003");
    };
    const r = await signer.submit({ action: "shield", token: "ETH", amount: "0.0003", recipient: "", chainId: CHAIN });
    assert.equal(r.status, "denied");
    assert.equal(r.message, "Could not prepare: public ETH balance 0 is below 0.0003");
});

// ---------- recipient kinds (same rules for real and mock backends) ----------

test("malformed: a private transfer to a public 0x address is refused before any estimate", async () => {
    const r = await send({ recipient: ALICE_PUBLIC });
    assert.equal(r.status, "denied");
    assert.ok(r.rules!.includes("wrong_recipient_kind"));
    assert.match(r.message, /needs a Railgun 0zk/);
});

test("malformed: an unshield to a 0zk address is refused", async () => {
    const r = await signer.submit({ action: "unshield", token: "USDC", amount: "1", recipient: ALICE, chainId: CHAIN });
    assert.equal(r.status, "denied");
    assert.match(r.message, /Use a private transfer instead/);
});

// ---------- native ETH ----------

test("native ETH: shield counts against the WETH limits and binds the native flag in the hash", async () => {
    const eth = await signer.submit({
        action: "shield",
        token: "ETH",
        amount: "0.05",
        recipient: "self",
        chainId: CHAIN,
    });
    const weth = await signer.submit({
        action: "shield",
        token: "WETH",
        amount: "0.05",
        recipient: "self",
        chainId: CHAIN,
    });
    assert.equal(eth.status, "pending_approval");
    const de = signer.describe(eth.id!)!;
    const dw = signer.describe(weth.id!)!;
    assert.equal(de.native, true);
    assert.equal(de.title, "Shield ETH into Railgun");
    assert.notEqual(de.hash, dw.hash);
    // The WETH per-send cap (DEFAULT_POLICY.perTxMax.WETH) is shared by ETH.
    const overAmount = String(Number(DEFAULT_POLICY.perTxMax.WETH) + 0.1);
    const over = await signer.submit({
        action: "shield",
        token: "ETH",
        amount: overAmount,
        recipient: "self",
        chainId: CHAIN,
    });
    assert.equal(over.status, "denied");
    assert.ok(over.rules!.includes("per_tx_cap"));
    assert.equal((await signer.approve(eth.id!, de.hash)).status, "confirmed");
});

test("native ETH: a private transfer of ETH moves WETH inside the pool and is sent (no built_tx_mismatch:native)", async () => {
    // The real decoder reports native=false for every private transfer (ETH is
    // WETH inside Railgun). A draft that claimed native=true failed every time.
    const r = await signer.submit({
        action: "private_transfer",
        token: "ETH",
        amount: "0.0023",
        recipient: ALICE,
        chainId: CHAIN,
    });
    assert.equal(r.status, "pending_approval");
    const d = signer.describe(r.id!)!;
    assert.equal(d.native, false);
    assert.equal(d.title, "Private transfer");
    const out = await signer.approve(r.id!, d.hash);
    assert.equal(out.status, "confirmed", out.message);
    assert.equal(backend.broadcasts.length, 1);
});

test("native ETH: an unshield of ETH still pays native ETH and keeps the native flag", async () => {
    const r = await signer.submit({
        action: "unshield",
        token: "ETH",
        amount: "0.01",
        recipient: ALICE_PUBLIC,
        chainId: CHAIN,
    });
    assert.equal(r.status, "pending_approval");
    const d = signer.describe(r.id!)!;
    assert.equal(d.native, true);
    assert.equal(d.title, "Unshield as native ETH (public payment)");
    assert.equal((await signer.approve(r.id!, d.hash)).status, "confirmed");
});

test("native ETH: a built tx that sends a different native value is refused", async () => {
    const r = await signer.submit({
        action: "shield",
        token: "ETH",
        amount: "0.05",
        recipient: "self",
        chainId: CHAIN,
    });
    backend.tamper = { nativeValueWei: 10n ** 18n };
    const out = await signer.approve(r.id!, signer.describe(r.id!)!.hash);
    assert.equal(out.status, "failed");
    assert.match(out.message, /native_value/);
    assert.equal(backend.broadcasts.length, 0);
});

test("tampering: a built tx whose target is not Railgun is refused", async () => {
    const r = await send();
    backend.tamper = {
        verified: { target: false, token: false, amount: false, recipient: false },
        contractsTouched: [ATTACKER],
    };
    const out = await signer.approve(r.id!, signer.describe(r.id!)!.hash);
    assert.equal(out.status, "failed");
    assert.match(out.message, /unexpected_contract/);
    assert.equal(backend.broadcasts.length, 0);
});

// ---------- broadcaster mode (Waku; `make demo` default, mocked here) ----------

test("broadcaster mode: fee in the sent token, disclosure names the broadcaster", async () => {
    const bstore = new Store(":memory:");
    const bkeys = new Keystore(bstore, 0);
    const bbackend = new MockBackend({ broadcastMode: "broadcaster" });
    const cfg = { ...(signer as unknown as { cfg: object }).cfg } as never;
    const bsigner = new Signer(cfg, bstore, bkeys, new PolicyEngine(bstore, bkeys), bbackend);
    await bsigner.createWallet(PASS);
    const r = await bsigner.submit({
        action: "private_transfer",
        token: "USDC",
        amount: "20",
        recipient: ALICE,
        chainId: CHAIN,
    });
    const d = bsigner.describe(r.id!)!;
    assert.equal(d.broadcastMode, "broadcaster");
    assert.equal(d.linksPublicAddress, false);
    assert.equal(d.maxFee, "0.24 USDC"); // 1% fee + 20% cap headroom
    const out = await bsigner.approve(r.id!, d.hash);
    assert.equal(out.status, "confirmed");
    assert.equal(out.via, "broadcaster");
    const sent = bstore.auditFor(r.id!).find((x) => x.event === "signed_and_sent")!;
    assert.match(sent.disclosed, /Broadcaster/);
    assert.match(sent.disclosed, /Waku peers: your IP address \(not your 0x\)/);
    assert.doesNotMatch(sent.disclosed, /your 0x address paid the gas/);
});

function broadcasterSigner() {
    const bstore = new Store(":memory:");
    const bkeys = new Keystore(bstore, 0);
    const bbackend = new MockBackend({ broadcastMode: "broadcaster" });
    const cfg = { ...(signer as unknown as { cfg: object }).cfg } as never;
    const bsigner = new Signer(cfg, bstore, bkeys, new PolicyEngine(bstore, bkeys), bbackend);
    return { bstore, bbackend, bsigner };
}

test("broadcaster mode: the approval screen lists that Waku peers see the IP, never for self-signing", async () => {
    const { bsigner } = broadcasterSigner();
    await bsigner.createWallet(PASS);
    const r = await bsigner.submit({
        action: "private_transfer",
        token: "USDC",
        amount: "20",
        recipient: ALICE,
        chainId: CHAIN,
    });
    assert.ok(bsigner.describe(r.id!)!.becomesPublic.includes("Waku peers: your IP address (not your 0x)"));
    const self = await send();
    assert.ok(!signer.describe(self.id!)!.becomesPublic.some((line) => /Waku/.test(line)));
});

test("broadcaster mode: a re-quote above the approved fee cap is refused, nothing is sent", async () => {
    const { bsigner, bbackend } = broadcasterSigner();
    await bsigner.createWallet(PASS);
    const r = await bsigner.submit({
        action: "private_transfer",
        token: "USDC",
        amount: "20",
        recipient: ALICE,
        chainId: CHAIN,
    });
    const d = bsigner.describe(r.id!)!;
    bbackend.tamper = { feeBase: BigInt(d.maxFeeBase) + 1n }; // broadcaster raised its fee after approval
    const out = await bsigner.approve(r.id!, d.hash);
    assert.equal(out.status, "failed");
    assert.match(out.message, /fee_above_cap/);
    assert.equal(bbackend.broadcasts.length, 0);
});

test("broadcaster mode: no broadcaster at the first quote fails the draft, with no fallback to self-signing", async () => {
    const { bsigner, bbackend, bstore } = broadcasterSigner();
    await bsigner.createWallet(PASS);
    bbackend.noBroadcasterAt = "estimate";
    const r = await bsigner.submit({
        action: "private_transfer",
        token: "USDC",
        amount: "20",
        recipient: ALICE,
        chainId: CHAIN,
    });
    assert.equal(r.status, "failed");
    assert.deepEqual(r.rules, ["no_broadcaster"]);
    assert.match(r.message, /No Railgun broadcaster/);
    assert.match(r.message, /chain 11155111/);
    assert.equal(bbackend.broadcasts.length, 0);
    assert.equal(bsigner.status(r.id!).status, "failed");
    assert.match(bsigner.status(r.id!).message, /No Railgun broadcaster/);
    assert.equal(bstore.auditFor(r.id!).at(-1)!.signed, "nothing (no_broadcaster)");
});

test("broadcaster mode: no broadcaster at the pre-proof re-quote fails the draft and releases the reservation", async () => {
    const { bsigner, bbackend } = broadcasterSigner();
    await bsigner.createWallet(PASS);
    const r = await bsigner.submit({
        action: "private_transfer",
        token: "USDC",
        amount: "100",
        recipient: ALICE,
        chainId: CHAIN,
    });
    bbackend.noBroadcasterAt = "requote";
    const out = await bsigner.approve(r.id!, bsigner.describe(r.id!)!.hash);
    assert.equal(out.status, "failed");
    assert.ok(out.rules!.includes("no_broadcaster"));
    assert.match(out.message, /No Railgun broadcaster/);
    assert.equal(bbackend.broadcasts.length, 0);
    // Released: the daily cap (300 USDC) still fits three more 100 USDC drafts.
    bbackend.noBroadcasterAt = null;
    for (let i = 0; i < 3; i++) {
        const again = await bsigner.submit({
            action: "private_transfer",
            token: "USDC",
            amount: "100",
            recipient: ALICE,
            chainId: CHAIN,
        });
        assert.equal(again.status, "pending_approval", JSON.stringify(again));
    }
});

test("broadcaster mode: shield is still self-signed from the public 0x and never asks a broadcaster", async () => {
    const { bsigner, bbackend } = broadcasterSigner();
    await bsigner.createWallet(PASS);
    bbackend.noBroadcasterAt = "estimate";
    const r = await bsigner.submit({ action: "shield", token: "USDC", amount: "5", recipient: "self", chainId: CHAIN });
    assert.equal(r.status, "pending_approval");
    assert.equal(bsigner.describe(r.id!)!.linksPublicAddress, true);
});

// ---------- private swap (mock backend) ----------

const swap = (over: Partial<{ token: string; tokenOut: string; amount: string; slippageBps: number }> = {}) =>
    signer.submit({
        action: "private_swap",
        token: "USDC",
        tokenOut: "WETH",
        amount: "10",
        recipient: "ignored",
        chainId: CHAIN,
        slippageBps: 100,
        ...over,
    });

test("private swap: quoted, bound to router/min-out, self-sign rule, then confirmed", async () => {
    const r = await swap();
    assert.equal(r.status, "pending_approval", JSON.stringify(r));
    assert.ok(r.rules!.includes("self_sign_links_public_address"));
    const d = signer.describe(r.id!)!;
    assert.equal(d.title, "Private swap (inside Railgun)");
    assert.equal(d.recipientAddress, signer.walletInfo()!.railgunAddress); // always reshields to self
    assert.match(d.swap!.router, /Uniswap V2 0xeE567Fe1712Faf6149d80dA1E6934E354124CfE3/);
    assert.equal(d.swap!.slippage, "1%");
    assert.equal((await signer.approve(r.id!, d.hash)).status, "confirmed");
});

test("private swap: a lower min-out or a different router after approval is refused", async () => {
    const a = await swap();
    backend.tamper = {
        swap: {
            router: "0xeE567Fe1712Faf6149d80dA1E6934E354124CfE3".toLowerCase(),
            path: [],
            amountIn: 1n,
            minOut: 0n,
            recipient: "x",
            approveSpender: "0xeE567Fe1712Faf6149d80dA1E6934E354124CfE3".toLowerCase(),
            approveAmount: 1n,
            reshieldTokens: [],
        },
    };
    const out = await signer.approve(a.id!, signer.describe(a.id!)!.hash);
    assert.equal(out.status, "failed");
    assert.match(out.message, /swap_min_out/);
    assert.match(out.message, /swap_reshield/);

    backend.tamper = { contractsTouched: ["railgun", "0xbad0000000000000000000000000000000000bad"] };
    const b = await swap();
    const out2 = await signer.approve(b.id!, signer.describe(b.id!)!.hash);
    assert.equal(out2.status, "failed");
    assert.match(out2.message, /unexpected_contract/);
    assert.equal(backend.broadcasts.length, 0);
});

test("private swap: malformed inputs are refused before any estimate", async () => {
    assert.match((await swap({ tokenOut: "DOGE" })).message, /not in the pinned token list/);
    assert.match((await swap({ tokenOut: "USDC" })).message, /same/);
    assert.match((await swap({ slippageBps: 900 })).message, /Slippage/);
    assert.match((await swap({ token: "ETH" })).message, /WETH/);
});

test("private swap: a different swap terms hash than the approved screen fails", async () => {
    const a = await swap({ slippageBps: 50 });
    const b = await swap({ slippageBps: 300 });
    assert.notEqual(signer.describe(a.id!)!.hash, signer.describe(b.id!)!.hash);
});

test("an approval window that fails is reported as a window error, not as the user declining", async () => {
    const r = await send();
    const out = signer.decline(r.id!, {
        reason: "window_error",
        details: "Pi approval bridge returned 400: invalid approval request",
    });
    assert.equal(out.status, "declined");
    assert.ok(out.rules!.some((rule) => rule.startsWith("approval_window_error")));
    assert.match(signer.status(r.id!).message, /approval window failed/);
    const user = await send();
    assert.equal(signer.decline(user.id!).message, "The user declined.");
});

test("policy denials carry the explanation in the reply and in draft status", async () => {
    signer.setPolicy({ ...DEFAULT_POLICY, perTxMax: { ...DEFAULT_POLICY.perTxMax, USDC: "10" } });
    const r = await send({ amount: "20" });
    assert.equal(r.status, "denied");
    assert.match(r.message!, /20 USDC is above the per-send limit of 10 USDC/);
    assert.match(signer.status(r.id!).message ?? "", /per-send limit/);
});

test("limitsSummary shows the private limits and how to change them", () => {
    const s = signer.limitsSummary();
    assert.equal(s.tokens.WETH!.perSend, DEFAULT_POLICY.perTxMax.WETH);
    assert.equal(s.tokens.WETH!.flatFeeAllowance, DEFAULT_POLICY.maxFeeFloor!.WETH);
    assert.match(s.howToChange, /policy set/);
});

test("unlock upgrades a never-edited legacy default policy", async () => {
    store.putPolicyRow(
        JSON.stringify(LEGACY_DEFAULT_POLICIES[0]),
        keys.mac(JSON.stringify(LEGACY_DEFAULT_POLICIES[0])),
    );
    signer.lock();
    await signer.unlock(PASS);
    assert.deepEqual(signer.getPolicy(), DEFAULT_POLICY);
});

test("broadcaster mode: a POI refusal is retried with another broadcaster and then sent", async () => {
    const { bsigner, bbackend, bstore } = broadcasterSigner();
    await bsigner.createWallet(PASS);
    const r = await bsigner.submit({
        action: "unshield",
        token: "USDC",
        amount: "20",
        recipient: ALICE_PUBLIC,
        chainId: CHAIN,
    });
    bbackend.refuseBroadcasts = 1;
    const out = await bsigner.approve(r.id!, bsigner.describe(r.id!)!.hash);
    assert.equal(out.status, "confirmed", out.message);
    assert.equal(bbackend.proofs, 2, "re-proved for the next broadcaster");
    assert.equal(bbackend.broadcasts.length, 1);
    assert.ok(
        out.rules!.some((rule) => /^broadcaster_refused:.*Proof of Innocence/.test(rule)),
        JSON.stringify(out.rules),
    );
    assert.ok(bstore.auditFor(r.id!).some((a) => a.event === "retry"));
    assert.equal(bstore.auditFor(r.id!).filter((a) => a.event === "authorised").length, 1);
});

test("broadcaster mode: three refusals fail the draft with the reason, nothing sent, reservation released", async () => {
    const { bsigner, bbackend } = broadcasterSigner();
    await bsigner.createWallet(PASS);
    const r = await bsigner.submit({
        action: "unshield",
        token: "USDC",
        amount: "100",
        recipient: ALICE_PUBLIC,
        chainId: CHAIN,
    });
    bbackend.refuseBroadcasts = 5;
    const out = await bsigner.approve(r.id!, bsigner.describe(r.id!)!.hash);
    assert.equal(out.status, "failed");
    assert.equal(bbackend.proofs, 3);
    assert.equal(bbackend.broadcasts.length, 0);
    assert.match(bsigner.status(r.id!).message, /3 broadcasters refused.*Proof of Innocence/);
    bbackend.refuseBroadcasts = 0;
    for (let i = 0; i < 3; i++) {
        const again = await bsigner.submit({
            action: "unshield",
            token: "USDC",
            amount: "100",
            recipient: ALICE_PUBLIC,
            chainId: CHAIN,
        });
        assert.equal(again.status, "pending_approval", JSON.stringify(again));
    }
});

test("broadcaster mode: our own invalid POI fails before any broadcaster is asked", async () => {
    const { bsigner, bbackend } = broadcasterSigner();
    await bsigner.createWallet(PASS);
    const r = await bsigner.submit({
        action: "unshield",
        token: "USDC",
        amount: "20",
        recipient: ALICE_PUBLIC,
        chainId: CHAIN,
    });
    bbackend.poiInvalid = "Invalid POI merkleroots: list efc6ddb5";
    const out = await bsigner.approve(r.id!, bsigner.describe(r.id!)!.hash);
    assert.equal(out.status, "failed");
    assert.ok(out.rules!.includes("poi_invalid"));
    assert.match(bsigner.status(r.id!).message, /Invalid POI merkleroots/);
    assert.equal(bbackend.proofs, 1, "no retry: no broadcaster would accept it");
    assert.equal(bbackend.broadcasts.length, 0);
});
