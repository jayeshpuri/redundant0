import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

import { Keystore } from "../../src/shielded/keystore.ts";
import { PolicyEngine } from "../../src/shielded/policy.ts";
import { Signer } from "../../src/shielded/signer.ts";
import { Store } from "../../src/shielded/store.ts";
import { MockBackend } from "../../src/shielded/wallet/mock.ts";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { startFakeBridge, walletTestClient, type FakeBridge } from "./helpers/harness.ts";

const temp = mkdtempSync(join(tmpdir(), "shielded-mcp-"));
// Never fall through to the default ~/.pi bridge: that is a live Pi session's popup.
let bridge: FakeBridge;
before(async () => {
    bridge = await startFakeBridge(temp);
});
after(async () => {
    await bridge?.close();
    rmSync(temp, { recursive: true, force: true });
});

async function connect(env: Record<string, string> = {}): Promise<Client> {
    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [new URL("../../src/mcp/server.ts", import.meta.url).pathname],
        env: {
            ...process.env,
            WALLET_DIR: temp,
            EVM_CHAIN_ID: "11155111",
            CONTACTBOOK_FILE: join(temp, "contacts.json"),
            WALLET_SIGNER_DIR: join(temp, "signer"),
            WALLET_SIGNER_CHAIN_ID: "11155111",
            WALLET_SHIELDED_BACKEND: "mock",
            WALLET_APPROVAL_TIMEOUT_MS: "1000",
            WALLET_APPROVAL_BRIDGE: bridge.file,
            ...env,
        },
        stderr: "pipe",
    });
    const client = walletTestClient("shielded-mcp-test", bridge);
    await client.connect(transport);
    return client;
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
    const response = (await client.callTool({ name, arguments: args })) as {
        content?: Array<{ text?: string }>;
        isError?: boolean;
    };
    return JSON.parse(response.content?.[0]?.text ?? "{}") as Record<string, unknown>;
}

test("privacy_status reports the disabled signer actionably", async () => {
    const client = await connect({ WALLET_SIGNER_ENABLED: "0" });
    try {
        const result = await call(client, "privacy_status", {});
        assert.equal(result.configured, false);
        assert.match(String(result.error), /make demo/);
    } finally {
        await client.close();
    }
});

test("user-disabled Tor keeps every shielded tool unavailable without direct fallback", async () => {
    const client = await connect({ WALLET_SIGNER_ENABLED: "1", WALLET_TOR: "0" });
    try {
        const status = await call(client, "privacy_status", {});
        assert.equal(status.configured, false);
        assert.match(String(status.error), /require Tor.*tor on.*restart/i);

        const shield = await call(client, "shield", { token: "USDC", amount: "20" });
        assert.equal(shield.status, "failed");
        assert.deepEqual(shield.reasons, ["shielded_unavailable"]);
        assert.match(String(shield.message), /require Tor/i);
    } finally {
        await client.close();
    }
});

test("shielded tools run in-process and fail closed while locked", async () => {
    const client = await connect({ WALLET_SIGNER_ENABLED: "1" });
    try {
        const status = await call(client, "privacy_status", {});
        assert.equal(status.configured, true);
        assert.equal(status.enabled, true);
        assert.equal(status.hasWallet, false);
        assert.equal(status.unlocked, false);

        const shield = await call(client, "shield", { token: "USDC", amount: "20" });
        assert.equal(shield.status, "denied");
        assert.match(String(shield.message), /locked/);

        const missing = await call(client, "private_transfer", { token: "USDC", amount: "5" });
        assert.equal(missing.status, "failed");
        assert.deepEqual(missing.reasons, ["recipient_required"]);

        // Broadcaster is off by default: the model must be told sends are linkable.
        assert.equal(status.broadcastMode, "public_wallet");
        assert.match(String(status.linkability), /links it to them on-chain/);
        assert.equal((status.poi as { mode: string }).mode, "real", "real POI nodes by default");

        const balances = await call(client, "private_balances", {});
        assert.equal(balances.status, "locked");

        const unknown = await call(client, "private_draft_status", { id: "a".repeat(24) });
        assert.equal(unknown.status, "failed");
        assert.match(String(unknown.message), /unknown draft/);
    } finally {
        await client.close();
    }
});

test("shielded tools fail closed when Tor is down and no break-glass is set", async () => {
    // Real railgun path (not the mock backend): no SOCKS proxy is listening and
    // WALLET_SIGNER_TOR_BREAKGLASS is unset, so every shielded entry point must
    // refuse instead of falling back to direct RPC.
    const client = await connect({
        WALLET_SIGNER_ENABLED: "1",
        WALLET_SHIELDED_BACKEND: "railgun",
        WALLET_SIGNER_TOR_MODE: "external",
        WALLET_SIGNER_TOR_SOCKS: "127.0.0.1:1",
        WALLET_SIGNER_TOR_BREAKGLASS: "",
    });
    try {
        const status = await call(client, "privacy_status", {});
        assert.equal(status.configured, false);
        assert.match(String(status.error), /Tor is not ready/);

        const shield = await call(client, "shield", { token: "USDC", amount: "20" });
        assert.equal(shield.status, "failed");
        assert.deepEqual(shield.reasons, ["shielded_unavailable"]);
        assert.match(String(shield.message), /Tor is not ready/);

        const transfer = await call(client, "private_transfer", {
            token: "USDC",
            amount: "5",
            recipient: "0zk1" + "q".repeat(120),
        });
        assert.equal(transfer.status, "failed");
        assert.deepEqual(transfer.reasons, ["shielded_unavailable"]);
        assert.match(String(transfer.message), /Tor is not ready/);
    } finally {
        await client.close();
    }
});

test("a saved 0zk contact resolves before the signer sees it", async () => {
    const signerDir = join(temp, "signer-contact");
    const store = new Store(signerDir);
    const keys = new Keystore(store, 0);
    const signer = new Signer(
        {
            dir: signerDir,
            chainId: 11155111,
            idleLockMs: 0,
            approvalTimeoutMs: 60_000,
            rpcUrls: ["http://127.0.0.1:1"],
            poiNodes: [],
            torMode: "docker",
            torSocks: "127.0.0.1:1",
            torBreakglass: false,
            release: false,
            railgunDebug: false,
        } as never,
        store,
        keys,
        new PolicyEngine(store, keys),
        new MockBackend(),
    );
    await signer.createWallet("correct horse battery");
    signer.lock();

    const passFile = join(temp, "contact-passphrase");
    writeFileSync(passFile, "correct horse battery", { mode: 0o600 });
    const contactFile = join(temp, "contacts-0zk.json");
    const now = new Date().toISOString();
    writeFileSync(
        contactFile,
        JSON.stringify([
            {
                id: "alice-private",
                name: "Alice",
                address: "0zk1" + "q".repeat(120),
                chain: "eip155:11155111",
                aliases: [],
                notes: "",
                createdAt: now,
                updatedAt: now,
            },
        ]),
    );

    const client = await connect({
        WALLET_SIGNER_ENABLED: "1",
        WALLET_SIGNER_DIR: signerDir,
        WALLET_SIGNER_DEMO: "1",
        WALLET_SIGNER_PASSPHRASE_FILE: passFile,
        CONTACTBOOK_FILE: contactFile,
    });
    try {
        const result = await call(client, "private_transfer", {
            token: "USDC",
            amount: "5",
            recipient: "Alice",
        });
        // The call waits for the window; the fake bridge denies by default.
        assert.equal(result.status, "declined", JSON.stringify(result));
        const shown = bridge.seen.at(-1)!;
        assert.equal(shown.recipient, "0zk1" + "q".repeat(120));
        assert.equal(shown.contactName, "Alice");
        assert.deepEqual(bridge.rejected, []);
    } finally {
        await client.close();
    }
});

test("unlocked: private_balances and POI summary come from the signer; waku mode drops the warning", async () => {
    const signerDir = join(temp, "signer-balances");
    const store = new Store(signerDir);
    const keys = new Keystore(store, 0);
    const signer = new Signer(
        { dir: signerDir, chainId: 11155111, idleLockMs: 0, approvalTimeoutMs: 60_000 } as never,
        store,
        keys,
        new PolicyEngine(store, keys),
        new MockBackend(),
    );
    await signer.createWallet("correct horse battery");
    signer.lock();
    const passFile = join(temp, "balances-passphrase");
    writeFileSync(passFile, "correct horse battery", { mode: 0o600 });

    const env = {
        WALLET_SIGNER_ENABLED: "1",
        WALLET_SIGNER_DIR: signerDir,
        WALLET_SIGNER_DEMO: "1",
        WALLET_SIGNER_PASSPHRASE_FILE: passFile,
    };
    const client = await connect(env);
    try {
        const balances = await call(client, "private_balances", {});
        const rows = balances.balances as Array<{ symbol: string; spendable: string }>;
        assert.deepEqual(
            rows.map((row) => row.symbol),
            ["USDC", "WETH", "ETH"],
        );
        assert.equal(rows[0].spendable, "40");

        const status = await call(client, "privacy_status", {});
        assert.equal(status.unlocked, true);
        assert.deepEqual((status.poi as { pendingByToken: object }).pendingByToken, { USDC: "10000000" });
    } finally {
        await client.close();
    }

    // The mock ignores WALLET_SIGNER_BROADCAST, but the reported mode and warning follow config.
    const waku = await connect({ ...env, WALLET_SIGNER_BROADCAST: "waku" });
    try {
        const status = await call(waku, "privacy_status", {});
        assert.equal(status.broadcastMode, "waku");
        assert.equal(status.linkability, undefined);
    } finally {
        await waku.close();
    }
});

test("zk wallet: both addresses are reported, routes pick the right address kind, unshield to self", async () => {
    const signerDir = join(temp, "signer-addresses");
    const store = new Store(signerDir);
    const keys = new Keystore(store, 0);
    const signer = new Signer(
        { dir: signerDir, chainId: 11155111, idleLockMs: 0, approvalTimeoutMs: 60_000 } as never,
        store,
        keys,
        new PolicyEngine(store, keys),
        new MockBackend(),
    );
    const { info } = await signer.createWallet("correct horse battery");
    signer.lock();
    const passFile = join(temp, "addresses-passphrase");
    writeFileSync(passFile, "correct horse battery", { mode: 0o600 });
    const now = new Date().toISOString();
    const entry = (id: string, name: string, address: string) => ({
        id,
        name,
        address,
        chain: "eip155:*",
        aliases: [],
        notes: "",
        createdAt: now,
        updatedAt: now,
    });
    const contactFile = join(temp, "contacts-kinds.json");
    writeFileSync(
        contactFile,
        JSON.stringify([
            entry("alice", "Alice", "0x" + "11".repeat(20)),
            entry("alice-private", "Alice Private", "0zk1" + "p".repeat(120)),
        ]),
    );

    const client = await connect({
        WALLET_SIGNER_ENABLED: "1",
        WALLET_SIGNER_DIR: signerDir,
        WALLET_SIGNER_DEMO: "1",
        WALLET_SIGNER_PASSPHRASE_FILE: passFile,
        CONTACTBOOK_FILE: contactFile,
    });
    try {
        // Readable before the engine starts: the signer stored its 0zk at creation.
        const before = await call(client, "wallet_address", {});
        assert.equal(before.private0zk, info.railgunAddress, JSON.stringify(before));
        assert.match(String(before.walletType), /zero-knowledge/);

        const status = await call(client, "privacy_status", {});
        const addresses = status.addresses as { private0zk: string; shieldedPublic0x: string };
        assert.equal(addresses.private0zk, info.railgunAddress);
        // The mock reloads a wallet in another process with a fixed 0x; the real backend keeps it.
        assert.match(addresses.shieldedPublic0x, /^0x[0-9a-fA-F]{40}$/);

        const contacts = await call(client, "list_contacts", {});
        const kinds = Object.fromEntries(
            (contacts.contacts as Array<{ name: string; addressKind: string }>).map((c) => [c.name, c.addressKind]),
        );
        assert.deepEqual(kinds, { Alice: "public 0x", "Alice Private": "private 0zk" });

        // "send privately to Alice": Alice is 0x-only, so ask and offer Alice Private.
        const ask = await call(client, "private_transfer", { token: "USDC", amount: "1", recipient: "Alice" });
        assert.equal(ask.status, "needs_clarification", JSON.stringify(ask));
        assert.match(String(ask.message), /only a public 0x/);
        assert.deepEqual(ask.options, [`Alice Private (${"0zk1" + "p".repeat(120)})`]);

        const resolved = await call(client, "resolve_recipient", { input: "Alice", kind: "private" });
        assert.equal(resolved.needsClarification, true);

        // A 0zk handed to unshield is the wrong route.
        const wrong = await call(client, "unshield", {
            token: "USDC",
            amount: "1",
            recipient: "0zk1" + "p".repeat(120),
        });
        assert.equal(wrong.status, "denied");
        assert.match(String(wrong.message), /private_transfer/);

        // unshield to "self" pays the wallet's own public 0x (the fake bridge declines).
        const self = await call(client, "unshield", { token: "USDC", amount: "1", recipient: "self" });
        assert.equal(self.status, "declined", JSON.stringify(self));
        const shown = bridge.seen.at(-1)!;
        assert.equal(String(shown.recipient).toLowerCase(), addresses.shieldedPublic0x.toLowerCase());
    } finally {
        await client.close();
    }
});

test("no passphrase file: the user's own password unlocks Railgun on first use and is asked again after Accept", async () => {
    const PASSWORD = "my own wallet password";
    const signerDir = join(temp, "signer-user-password");
    const store = new Store(signerDir);
    const keys = new Keystore(store, 0);
    const signer = new Signer(
        { dir: signerDir, chainId: 11155111, idleLockMs: 0, approvalTimeoutMs: 60_000 } as never,
        store,
        keys,
        new PolicyEngine(store, keys),
        new MockBackend(),
    );
    await signer.createWallet(PASSWORD);
    signer.lock();
    store.db.close();
    const now = new Date().toISOString();
    const contactFile = join(temp, "contacts-user-password.json");
    writeFileSync(
        contactFile,
        JSON.stringify([
            {
                id: "alice-private",
                name: "Alice",
                address: "0zk1" + "q".repeat(120),
                chain: "eip155:11155111",
                aliases: [],
                notes: "",
                createdAt: now,
                updatedAt: now,
            },
        ]),
    );

    const client = await connect({
        WALLET_SIGNER_ENABLED: "1",
        WALLET_SIGNER_DIR: signerDir,
        CONTACTBOOK_FILE: contactFile,
    });
    try {
        // Locked and the user cancels the unlock card: nothing is drafted.
        const promptsBefore = bridge.passwordPrompts.length;
        const seenBefore = bridge.seen.length;
        const locked = await call(client, "private_transfer", { token: "USDC", amount: "5", recipient: "Alice" });
        assert.equal(locked.status, "locked", JSON.stringify(locked));
        assert.match(String(locked.message), /cancelled/);
        assert.equal(bridge.seen.length, seenBefore, "no approval card while locked");

        // Wrong then right unlocks; Accept; the confirm card gets a wrong password three times: declined.
        bridge.passwords.push("not it", PASSWORD, "bad 1", "bad 2", "bad 3");
        bridge.decisions.push(true);
        const refused = await call(client, "private_transfer", { token: "USDC", amount: "5", recipient: "Alice" });
        assert.equal(refused.status, "declined", JSON.stringify(refused));
        const cards = bridge.passwordPrompts.slice(promptsBefore);
        assert.ok((cards[1]!.lines as string[]).some((line) => /Unlocks your private \(Railgun\) wallet/.test(line)));
        assert.match(String(cards[2]!.error), /Wrong password/);
        assert.ok((cards.at(-1)!.lines as string[]).some((line) => line.includes("5 USDC to Alice")));

        // Still unlocked for the session: only the confirm card, with the right password, and it is approved.
        const count = bridge.passwordPrompts.length;
        bridge.passwords.push(PASSWORD);
        bridge.decisions.push(true);
        const sent = await call(client, "private_transfer", { token: "USDC", amount: "5", recipient: "Alice" });
        assert.notEqual(sent.status, "declined", JSON.stringify(sent));
        assert.notEqual(sent.status, "locked", JSON.stringify(sent));
        assert.equal(bridge.passwordPrompts.length, count + 1, "one password card per spend once unlocked");
    } finally {
        await client.close();
    }
});
