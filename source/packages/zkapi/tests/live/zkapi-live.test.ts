/**
 * Live zkAPI end-to-end on Sepolia (plan Z7). Paid: one real delegation is
 * charged to the note and to the operator's OpenRouter credit.
 *
 * Runs under `npm run test:sepolia` only when ZKAPI_LIVE=1 and both operator
 * key files exist (deployer.key, openrouter-management.key). It needs, already
 * in place: the operator up (make zkapi-up), the public URL answering, and a
 * funded note (`/zkapi fund 0.005` in Pi, or send ETH to the funding address
 * that `zkapi-clientd serve` prints). It never funds or withdraws by itself.
 *
 *   ZKAPI_LIVE=1 npm run test:sepolia
 *   ZKAPI_LIVE_MODEL=<provider/model>   default: the cheapest catalog model
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { ClientdApi, ClientdCli, readClientProfile } from "../../src/clientd.ts";
import { loadConfig } from "../../src/config.ts";

const config = loadConfig();
const operator = join(config.root, "operator");
const keys = [join(operator, "deployer.key"), join(operator, "openrouter-management.key")];
const enabled = process.env.ZKAPI_LIVE === "1" && keys.every((path) => existsSync(path));
const skip = enabled ? false : "set ZKAPI_LIVE=1 with both operator key files to run the paid zkAPI live test";

function eth(value: string | undefined): number {
    return value === undefined ? Number.NaN : Number(value);
}

test("operator, client and one paid delegation on our Sepolia vault", { skip, timeout: 15 * 60_000 }, async (t) => {
    const publicUrl = readFileSync(join(operator, "public-url.txt"), "utf8").trim();
    const health = await fetch(`${publicUrl}/health`, { signal: AbortSignal.timeout(15_000) });
    assert.equal(health.status, 200, `operator ${publicUrl}/health`);
    const body = (await health.json()) as Record<string, unknown>;
    assert.notEqual(body.testnet_password_required, true, "our server has no testnet password gate");

    const profile = readClientProfile(config.clientDir);
    assert.ok(profile.torRouting, "the client profile uses tor:// routing");
    const api = new ClientdApi(profile);
    assert.ok(await api.healthy(), "zkapi-clientd serve is running");
    const catalog = await api.models();
    assert.ok(catalog.length > 0, "the catalog lists models");
    const model = process.env.ZKAPI_LIVE_MODEL ?? [...catalog].sort((a, b) => a.capUsd - b.capUsd)[0]!.id;

    const cli = new ClientdCli(config.clientdBinary, config.clientDir);
    const before = await cli.status();
    if (!(eth(before.privateBalanceEth) > 0)) {
        t.skip(
            `the note is not funded yet (phase ${before.phase ?? "?"}); fund ${before.fundingAddress ?? "the funding address"} first`,
        );
        return;
    }

    const transport = new StdioClientTransport({
        command: config.clientdBinary,
        args: ["--config-dir", config.clientDir, "mcp"],
    });
    const client = new Client({ name: "safesign-zkapi-live", version: "0" });
    await client.connect(transport);
    try {
        const tools = (await client.listTools()).tools.map((tool) => tool.name).sort();
        assert.deepEqual(tools, ["zkapi_delegate", "zkapi_list_models"]);
        const result = await client.callTool(
            {
                name: "zkapi_delegate",
                arguments: { task: "Reply with the single word: pong", model, max_output_tokens: 16 },
            },
            undefined,
            { timeout: 11 * 60_000 },
        );
        assert.notEqual(result.isError, true, JSON.stringify(result.content));
        const text = (result.content as Array<{ type: string; text?: string }>).map((part) => part.text ?? "").join("");
        assert.match(text, /pong/i);
    } finally {
        await client.close();
    }

    // Settlement follows the response; give it a moment, then the balance must have dropped.
    let after = before;
    for (let i = 0; i < 20 && eth(after.privateBalanceEth) >= eth(before.privateBalanceEth); i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 15_000));
        after = await cli.status();
    }
    assert.ok(
        eth(after.privateBalanceEth) < eth(before.privateBalanceEth),
        `balance ${before.privateBalanceEth} → ${after.privateBalanceEth}`,
    );
});
