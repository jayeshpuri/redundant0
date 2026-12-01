/**
 * `pi-wallet networks list|use`: terminal parity with the /networks picker.
 * Mainnet switches require typing 'mainnet' - never a fat finger.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const temp = mkdtempSync(join(tmpdir(), "cli-networks-"));
after(() => rmSync(temp, { recursive: true, force: true }));

const SEPOLIA = { name: "Sepolia", chainId: 11155111, rpcUrl: "https://sepolia.example" };
const BASE_SEPOLIA = { name: "Base Sepolia", chainId: 84532, rpcUrl: "https://base-sepolia.example" };
const ETHEREUM = { name: "Ethereum", chainId: 1, rpcUrl: "https://mainnet.example" };

function walletDir(name: string, networks: object[], activeChainId: number): string {
    const dir = join(temp, name);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, "networks.json"), `${JSON.stringify({ activeChainId, networks }, null, 2)}\n`, {
        mode: 0o600,
    });
    return dir;
}

const cli = new URL("../../src/cli.ts", import.meta.url).pathname;
function run(dir: string, input: string, ...args: string[]) {
    const result = spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
        env: { ...process.env, WALLET_DIR: dir } as NodeJS.ProcessEnv,
        input,
        encoding: "utf8",
        timeout: 30_000,
    });
    return { status: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
}

function activeChain(dir: string): number {
    return (JSON.parse(readFileSync(join(dir, "networks.json"), "utf8")) as { activeChainId: number }).activeChainId;
}

test("networks list shows the active network and marks mainnets", () => {
    const dir = walletDir("list", [SEPOLIA, BASE_SEPOLIA, ETHEREUM], SEPOLIA.chainId);
    const listed = run(dir, "", "networks", "list");
    assert.equal(listed.status, 0, listed.stderr);
    assert.match(listed.stdout, /\* Sepolia/);
    assert.match(listed.stdout, /Base Sepolia/);
    assert.match(listed.stdout, /⚠MAINNET Ethereum/);
});

test("networks use switches testnets without ceremony", () => {
    const dir = walletDir("use", [SEPOLIA, BASE_SEPOLIA], SEPOLIA.chainId);
    const switched = run(dir, "", "networks", "use", "84532");
    assert.equal(switched.status, 0, switched.stderr);
    assert.equal(activeChain(dir), 84532);
    assert.match(switched.stdout, /adopts it within seconds/);
});

test("networks use refuses unknown chains and unconfigured chains", () => {
    const dir = walletDir("refuse", [SEPOLIA, BASE_SEPOLIA], SEPOLIA.chainId);
    const unknown = run(dir, "", "networks", "use", "999999");
    assert.notEqual(unknown.status, 0);
    assert.match(unknown.stderr + unknown.stdout, /neither a known network nor in/);

    const unconfigured = run(dir, "", "networks", "use", "421614");
    assert.notEqual(unconfigured.status, 0);
    assert.match(unconfigured.stderr + unconfigured.stdout, /not in .*networks\.json.*networks add/);
    assert.equal(activeChain(dir), SEPOLIA.chainId);
});

test("networks use on a mainnet requires typing 'mainnet'", () => {
    const dir = walletDir("mainnet", [SEPOLIA, ETHEREUM], SEPOLIA.chainId);
    const declined = run(dir, "nope\n", "networks", "use", "1");
    assert.notEqual(declined.status, 0);
    assert.match(declined.stderr + declined.stdout, /Confirmation did not match/);
    assert.equal(activeChain(dir), SEPOLIA.chainId, "a wrong confirmation changes nothing");

    const confirmed = run(dir, "mainnet\n", "networks", "use", "1");
    assert.equal(confirmed.status, 0, confirmed.stderr);
    assert.equal(activeChain(dir), 1);
    assert.match(confirmed.stdout, /adopts it within seconds/);
});

test("networks add adds any chain with any RPC; configured chains point to rpc instead", () => {
    const dir = walletDir("add-cli", [SEPOLIA], SEPOLIA.chainId);

    // A custom chain with an unreachable RPC: saved only after typed consent
    // (the mismatch case is covered by the /networks TUI suite, in process).
    const added = run(dir, "unverified\n", "networks", "add", "42220", "http://127.0.0.1:9", "--name", "Celo");
    assert.equal(added.status, 0, added.stderr);
    const afterAdd = JSON.parse(readFileSync(join(dir, "networks.json"), "utf8")) as {
        networks: Array<Record<string, unknown>>;
    };
    assert.deepEqual(
        afterAdd.networks.map((network) => network.chainId),
        [SEPOLIA.chainId, 42220],
    );
    assert.equal(afterAdd.networks[1]!.name, "Celo");

    // Adding an already-configured chain refuses and points at `rpc`.
    const duplicate = run(dir, "", "networks", "add", "11155111", "https://other.example");
    assert.notEqual(duplicate.status, 0);
    assert.match(duplicate.stderr + duplicate.stdout, /already configured.*networks rpc/);
});

test("networks rpc swaps an existing chain's endpoint after a typed confirm", () => {
    const dir = walletDir("rpc-cli", [SEPOLIA, BASE_SEPOLIA], SEPOLIA.chainId);

    const declined = run(dir, "no\n", "networks", "rpc", "11155111", "https://ethereum-sepolia.example");
    assert.notEqual(declined.status, 0);
    const file = JSON.parse(readFileSync(join(dir, "networks.json"), "utf8")) as {
        networks: Array<{ chainId: number; rpcUrl: string }>;
    };
    assert.equal(file.networks[0]!.rpcUrl, "https://sepolia.example", "a wrong confirm changes nothing");

    const confirmed = run(dir, "rpc\n", "networks", "rpc", "11155111", "https://ethereum-sepolia.example");
    assert.equal(confirmed.status, 0, confirmed.stderr);
    const updated = JSON.parse(readFileSync(join(dir, "networks.json"), "utf8")) as {
        networks: Array<{ chainId: number; rpcUrl: string }>;
    };
    assert.equal(updated.networks[0]!.rpcUrl, "https://ethereum-sepolia.example");
    assert.equal(updated.networks[0]!.chainId, SEPOLIA.chainId, "rpc edits the endpoint, never the chain");
});

test("networks use now explains how to add a chain it does not know", () => {
    const dir = walletDir("use-add-hint", [SEPOLIA], SEPOLIA.chainId);
    const unknown = run(dir, "", "networks", "use", "999999");
    assert.notEqual(unknown.status, 0);
    assert.match(unknown.stderr + unknown.stdout, /neither a known network nor in.*networks add/);
});

test("networks add verifies the RPC serves the chain; unreachable requires typed consent", () => {
    const dir = walletDir("add-verify", [SEPOLIA], SEPOLIA.chainId);
    // Nothing is listening on :9, so verification cannot reach the endpoint.
    const declined = run(dir, "nope\n", "networks", "add", "42220", "http://127.0.0.1:9");
    assert.notEqual(declined.status, 0);
    assert.match(declined.stderr + declined.stdout, /Could not reach .* to verify its chain ID/);
    assert.match(declined.stderr + declined.stdout, /nothing was added/i);
    const before = JSON.parse(readFileSync(join(dir, "networks.json"), "utf8")) as { networks: unknown[] };
    assert.equal(before.networks.length, 1, "nothing was added without consent");

    const consented = run(dir, "unverified\n", "networks", "add", "42220", "http://127.0.0.1:9");
    assert.equal(consented.status, 0, consented.stderr);
    const after = JSON.parse(readFileSync(join(dir, "networks.json"), "utf8")) as { networks: unknown[] };
    assert.equal(after.networks.length, 2, "typed consent saves it; the switch-time wire check still guards it");
});

test("networks rpc warns when the new endpoint cannot be verified", () => {
    const dir = walletDir("rpc-verify", [SEPOLIA], SEPOLIA.chainId);
    const confirmed = run(dir, "rpc\n", "networks", "rpc", "11155111", "http://127.0.0.1:9");
    assert.equal(confirmed.status, 0, confirmed.stderr);
    assert.match(confirmed.stdout, /Could not reach .* to verify its chain/);
    assert.match(confirmed.stdout, /Type 'rpc' to point Sepolia at it anyway/);
    const file = JSON.parse(readFileSync(join(dir, "networks.json"), "utf8")) as {
        networks: Array<{ chainId: number; rpcUrl: string }>;
    };
    assert.equal(file.networks[0]!.rpcUrl, "http://127.0.0.1:9");
    assert.equal(file.networks[0]!.chainId, SEPOLIA.chainId, "rpc edits the endpoint, never the chain");
});
