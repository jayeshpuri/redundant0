import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "egress-chain-"));
const file = join(dir, "egress.jsonl");
process.env.WALLET_EGRESS_FILE = file;
process.env.EGRESS_ENABLED = "1";

const { chainedLine, EGRESS_GENESIS, recordWalletEgress, verifyEgressChain, verifyEgressFile } =
    await import("../../src/mcp/egress.ts");
const { installDirectEgressTap, noteEgress, uninstallDirectEgressTap } = await import("../../src/shielded/tor.ts");

after(() => {
    uninstallDirectEgressTap();
    rmSync(dir, { recursive: true, force: true });
});

const lines = () => readFileSync(file, "utf8").split("\n").filter(Boolean);

test("every egress row is hash-chained to the one before and the chain verifies", () => {
    writeFileSync(file, "");
    recordWalletEgress({ ts: "t1", dest: "rpc.example", purpose: "rpc eth_call" });
    recordWalletEgress({ ts: "t2", dest: "rpc.example", purpose: "rpc eth_chainId" });
    recordWalletEgress({ ts: "t3", dest: "seller.example", purpose: "http GET" });
    const rows = lines().map((line) => JSON.parse(line) as { prev: string; hash: string });
    assert.equal(rows.length, 3);
    assert.equal(rows[0]!.prev, EGRESS_GENESIS);
    assert.equal(rows[1]!.prev, rows[0]!.hash);
    assert.equal(rows[2]!.prev, rows[1]!.hash);
    assert.deepEqual(verifyEgressFile(file), { ok: true, lines: 3 });
});

test("editing, deleting or reordering a row breaks the chain at that row", () => {
    const original = lines();
    const edited = [...original];
    edited[1] = edited[1]!.replace("eth_chainId", "eth_sendRawTransaction");
    assert.equal(verifyEgressChain(edited.join("\n")).brokenAt, 2);
    assert.equal(verifyEgressChain([original[0], original[2]].join("\n")).brokenAt, 2);
    assert.equal(verifyEgressChain([original[1], original[0], original[2]].join("\n")).ok, false);
    const forged = chainedLine({ seq: 1, ts: "t9", dest: "evil", purpose: "x" }, "f".repeat(64));
    assert.equal(verifyEgressChain([...original, forged].join("\n")).brokenAt, 4);
});

test("legacy unchained rows before the chain are tolerated, not after it", () => {
    const legacy = JSON.stringify({ seq: 1, ts: "t0", dest: "old", purpose: "x" });
    assert.equal(verifyEgressChain([legacy, ...lines()].join("\n")).ok, true);
    assert.equal(verifyEgressChain([...lines(), legacy].join("\n")).ok, false);
});

test("a new process keeps extending the existing chain (re-seeded from the last line)", () => {
    const before = lines();
    const last = JSON.parse(before.at(-1)!) as { hash: string };
    recordWalletEgress({ ts: "t4", dest: "rpc.example", purpose: "rpc eth_blockNumber" });
    const row = JSON.parse(lines().at(-1)!) as { prev: string };
    assert.equal(row.prev, last.hash);
    assert.equal(verifyEgressFile(file).ok, true);
});

let server: Server | undefined;
after(() => server?.close());

test("with Tor off, the direct tap records each non-loopback request once, never loopback", async () => {
    writeFileSync(file, "");
    noteEgress("https://sepolia.example/v3/KEY?secret=1", "rpc eth_call", "direct", 1_000);
    noteEgress("https://sepolia.example/v3/KEY", "rpc eth_call", "direct", 2_000); // folded (within 10s)
    noteEgress("https://sepolia.example/v3/KEY", "rpc eth_call", "direct", 20_000);
    noteEgress("http://127.0.0.1:8545", "rpc eth_call", "direct", 30_000);
    noteEgress("http://[::1]:8545", "rpc eth_call", "direct", 30_000);
    const rows = lines().map((line) => JSON.parse(line) as { dest: string; purpose: string; detail: string });
    assert.equal(rows.length, 2);
    assert.ok(rows.every((row) => row.dest === "sepolia.example" && row.detail === "via direct"));
    assert.ok(!readFileSync(file, "utf8").includes("KEY"), "path and query (API keys) never reach the log");

    // The tap wraps global fetch; loopback requests pass through unrecorded.
    server = createServer((_req, res) => res.end("ok"));
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    installDirectEgressTap();
    const port = (server.address() as { port: number }).port;
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), "ok");
    assert.equal(lines().length, 2);
    assert.equal(verifyEgressFile(file).ok, true);
});
