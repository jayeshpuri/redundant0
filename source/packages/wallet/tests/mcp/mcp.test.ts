import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const temp = mkdtempSync(join(tmpdir(), "wallet-mcp-test-"));
after(() => rmSync(temp, { recursive: true, force: true }));

test("MCP server exposes wallet tools and fails closed without a key", async () => {
    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [fileURLToPath(new URL("../../src/mcp/server.ts", import.meta.url))],
        env: {
            ...process.env,
            WALLET_DIR: temp,
            WALLET_PRIVATE_KEY: "",
            WALLET_KEY_FILE: join(temp, "not-a-wallet-key"),
            WALLET_POLICY_FILE: join(temp, "policy.json"),
            WALLET_POLICY_KEY_FILE: join(temp, "policy.key"),
            WALLET_LEDGER_FILE: join(temp, "ledger.jsonl"),
            WALLET_AUDIT_FILE: join(temp, "audit.jsonl"),
            CONTACTBOOK_FILE: join(temp, "contacts.json"),
        },
        stderr: "pipe",
    });
    const client = new Client({ name: "wallet-mcp-test", version: "0.1.0" });
    try {
        await client.connect(transport);
        const tools = await client.listTools();
        assert.deepEqual(tools.tools.map((tool) => tool.name).sort(), [
            "draft_status",
            "list_contacts",
            "prepare_payment",
            "prepare_transfer",
            "privacy_status",
            "private_balances",
            "private_draft_status",
            "private_swap",
            "private_transfer",
            "resolve_recipient",
            "shield",
            "transfer_status",
            "unshield",
            "wallet_account_create",
            "wallet_account_select",
            "wallet_accounts",
            "wallet_add_fund",
            "wallet_address",
            "wallet_balance",
            "wallet_buy_execute",
            "wallet_buy_quote",
            "wallet_decode",
            "wallet_delegation_create",
            "wallet_delegation_redeem",
            "wallet_delegation_revoke",
            "wallet_delegations",
            "wallet_disclosure",
            "wallet_doctor",
            "wallet_earn_markets",
            "wallet_earn_positions",
            "wallet_earn_supply",
            "wallet_earn_withdraw",
            "wallet_networks",
            "wallet_policy",
            "wallet_price",
            "wallet_request_status",
            "wallet_requests",
            "wallet_send_transaction",
            "wallet_set_trading_mode",
            "wallet_sign_message",
            "wallet_sign_typed_data",
            "wallet_smart_account_status",
            "wallet_smart_account_upgrade",
            "wallet_status",
            "wallet_swap_execute",
            "wallet_swap_quote",
            "wallet_swap_status",
            "wallet_switch_network",
            "wallet_token_catalog",
            "wallet_token_info",
            "wallet_token_price",
            "wallet_trading_mode",
            "wallet_tx",
            "wallet_tx_history",
            "wallet_x402_inspect",
            "wallet_x402_pay",
        ]);

        const status = (await client.callTool({ name: "wallet_status", arguments: {} })) as {
            content?: Array<{ type: string; text?: string }>;
        };
        const text = status.content?.[0]?.text ?? "";
        assert.match(text, /No wallet key/);

        const prepared = (await client.callTool({
            name: "prepare_payment",
            arguments: { to: "0x" + "11".repeat(20), amount: "0.01" },
        })) as { content?: Array<{ type: string; text?: string }> };
        const preparedText = prepared.content?.[0]?.text ?? "";
        assert.match(preparedText, /wallet not configured/);

        // A shielded draft id (24 hex) sent to the public status tool names the right tool.
        const unknown = (await client.callTool({
            name: "draft_status",
            arguments: { id: "a".repeat(24) },
        })) as { content?: Array<{ type: string; text?: string }>; isError?: boolean };
        const unknownReply = JSON.parse(unknown.content?.[0]?.text ?? "{}");
        assert.equal(unknown.isError, true);
        assert.equal(unknownReply.status, "failed");
        assert.match(unknownReply.message, /Unknown public draft id/);
        assert.match(unknownReply.message, /private_draft_status/);
    } finally {
        await client.close();
    }
});

test("list_contacts returns every saved contact sorted by name", async () => {
    const dir = mkdtempSync(join(temp, "contacts-"));
    const contactsFile = join(dir, "contacts.json");
    const alice = "0x" + "11".repeat(20);
    const bob = "0x" + "22".repeat(20);
    writeFileSync(
        contactsFile,
        JSON.stringify([
            {
                id: "bob",
                name: "Bob",
                address: bob,
                chain: "eip155:84532",
                aliases: [],
                notes: "private note that must not be returned",
                createdAt: "2026-11-01T00:00:00.000Z",
                updatedAt: "2026-11-01T00:00:00.000Z",
            },
            {
                id: "alice",
                name: "Alice",
                address: alice,
                chain: "eip155:*",
                aliases: ["ali"],
                notes: "",
                createdAt: "2026-11-01T00:00:00.000Z",
                updatedAt: "2026-11-02T00:00:00.000Z",
            },
        ]),
        { mode: 0o600 },
    );

    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [fileURLToPath(new URL("../../src/mcp/server.ts", import.meta.url))],
        env: {
            ...process.env,
            WALLET_DIR: dir,
            WALLET_PRIVATE_KEY: "",
            WALLET_KEY_FILE: join(dir, "not-a-wallet-key"),
            WALLET_POLICY_FILE: join(dir, "policy.json"),
            WALLET_POLICY_KEY_FILE: join(dir, "policy.key"),
            WALLET_LEDGER_FILE: join(dir, "ledger.jsonl"),
            WALLET_AUDIT_FILE: join(dir, "audit.jsonl"),
            CONTACTBOOK_FILE: contactsFile,
        },
        stderr: "pipe",
    });
    const client = new Client({ name: "wallet-mcp-contacts-test", version: "0.1.0" });
    try {
        await client.connect(transport);
        const result = (await client.callTool({
            name: "list_contacts",
            arguments: {},
        })) as { content?: Array<{ type: string; text?: string }> };
        const body = JSON.parse(result.content?.[0]?.text ?? "{}");
        assert.equal(body.count, 2);
        assert.deepEqual(
            body.contacts.map((contact: { name: string }) => contact.name),
            ["Alice", "Bob"],
        );
        assert.equal(body.contacts[0].address, alice);
        assert.equal(body.contacts[0].chain, "eip155:*");
        assert.deepEqual(body.contacts[0].aliases, ["ali"]);
        assert.equal(body.contacts[0].notes, undefined);
    } finally {
        await client.close();
    }
});
