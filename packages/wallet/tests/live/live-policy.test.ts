import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { loadConfig } from "../../src/mcp/config.ts";
import { loadPolicy } from "../../src/mcp/policy.ts";
import { resolveEndpoint, sellerEnv } from "../../scripts/live/x402.ts";

const LIVE = new URL("../../scripts/live", import.meta.url).pathname;
const dirs: string[] = [];

after(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function walletDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "live-policy-"));
    dirs.push(dir);
    return dir;
}

/** Runs live.py's write_policy for `dir` (no RPC, no Tor), returns stdout+stderr. */
function generate(dir: string, refresh = false): string {
    const script = `
import sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(LIVE)})
import live
p = live.live_paths(Path(${JSON.stringify(dir)}), Path(${JSON.stringify(dir)}) / "signer")
deployments = live.read_json(p["deployments"])
x402 = live.read_json(p["wallet"] / "x402-weather.json")
live.write_policy(p, live.live_policy(deployments, x402), refresh=${refresh ? "True" : "False"})
`;
    const run = spawnSync("python3", ["-c", script], { encoding: "utf8" });
    if (run.status !== 0) throw new Error(`live.py failed (${run.status}):\n${run.stdout}${run.stderr}`);
    return `${run.stdout}${run.stderr}`;
}

function load(dir: string) {
    return loadPolicy(
        loadConfig({
            WALLET_DIR: dir,
            WALLET_POLICY_FILE: join(dir, "policy.json"),
            WALLET_POLICY_KEY_FILE: join(dir, "policy.key"),
        }),
    ).policy;
}

/** Re-sign the policy file with its own key after an edit (as a user would). */
function resign(dir: string, edit: (policy: Record<string, any>) => void): void {
    const script = `
import json, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(LIVE)})
from live_lib import sign_policy
d = Path(${JSON.stringify(dir)})
policy = json.loads(sys.stdin.read())
mac = sign_policy(policy, (d / "policy.key").read_text().strip())
(d / "policy.json").write_text(json.dumps({"mac": mac, "policy": policy}))
`;
    const policy = JSON.parse(readFileSync(join(dir, "policy.json"), "utf8")).policy;
    edit(policy);
    execFileSync("python3", ["-c", script], { input: JSON.stringify(policy) });
}

const DELEGATION = {
    entryPoint: "0x00000000000000000000000000000000000000e1",
    delegationManager: "0x00000000000000000000000000000000000000d1",
    statelessDeleGator: "0x00000000000000000000000000000000000000d2",
    enforcers: { AllowedTargetsEnforcer: "0x00000000000000000000000000000000000000f1" },
};

test("generated live policy verifies in the wallet: V2 + V3 venues, Chainlink feed, buy limits", () => {
    const dir = walletDir();
    generate(dir);
    const policy = load(dir);
    assert.deepEqual(policy.chains, [11155111]);
    const venues = policy.agent?.venues ?? [];
    assert.deepEqual(
        venues.map((v) => v.kind),
        ["uniswap_v2", "uniswap_v3"],
    );
    assert.equal(venues[1]!.quoter, "0xEd1f6473345F45b75F8179591dd5bA1888cf2FB3");
    assert.equal(venues[1]!.routerVersion, "02");
    assert.equal(policy.agent?.priceFeeds?.[0]?.address, "0x694AA1769357215DE4FAC081bf1f309aDC325306");
    assert.ok(policy.agent?.tokenBuy);
    assert.equal(policy.agent?.delegation, undefined, "no delegation before deployment");
    assert.deepEqual(policy.agent?.allowlists.tokenRecipients, []);
});

test("deployments and a running x402 seller are signed in: vault venue, delegation, payee allowlisted", () => {
    const dir = walletDir();
    writeFileSync(
        join(dir, "deployments.json"),
        JSON.stringify({
            chainId: 11155111,
            vault: "0x00000000000000000000000000000000000000aa",
            delegation: DELEGATION,
        }),
    );
    writeFileSync(
        join(dir, "x402-weather.json"),
        JSON.stringify({ payTo: "0x00000000000000000000000000000000000000bb" }),
    );
    generate(dir);
    const policy = load(dir);
    assert.ok(
        policy.agent?.venues?.some(
            (v) => v.kind === "erc4626" && v.address === "0x00000000000000000000000000000000000000aa",
        ),
    );
    assert.equal(policy.agent?.delegation?.delegationManager, DELEGATION.delegationManager);
    assert.deepEqual(policy.agent?.allowlists.tokenRecipients, ["0x00000000000000000000000000000000000000bb"]);
});

test("refresh: a generated policy is replaced when deployments change; a hand-edited one is kept", () => {
    const dir = walletDir();
    generate(dir);
    assert.equal(load(dir).agent?.delegation, undefined);

    writeFileSync(join(dir, "deployments.json"), JSON.stringify({ chainId: 11155111, delegation: DELEGATION }));
    generate(dir);
    assert.equal(
        load(dir).agent?.delegation?.delegationManager,
        DELEGATION.delegationManager,
        "generated policy refreshed",
    );

    resign(dir, (policy) => {
        policy.perTxCapWei = "1";
    });
    writeFileSync(
        join(dir, "deployments.json"),
        JSON.stringify({
            chainId: 11155111,
            vault: "0x00000000000000000000000000000000000000aa",
            delegation: DELEGATION,
        }),
    );
    const out = generate(dir);
    assert.equal(load(dir).perTxCapWei, "1", "the user's edit survives");
    assert.ok(!load(dir).agent?.venues?.some((v) => v.kind === "erc4626"));
    assert.doesNotMatch(out, /Signed a new live policy/);

    generate(dir, true);
    assert.notEqual(load(dir).perTxCapWei, "1", "REFRESH_POLICY replaces it");
    assert.ok(load(dir).agent?.venues?.some((v) => v.kind === "erc4626"));
    assert.ok(
        readdirSync(dir).some((name) => name.startsWith("policy.json.replaced-by-live-setup")),
        "backup kept",
    );
});

test("the first live.py version's policy is recognised as generated and upgraded", () => {
    const dir = walletDir();
    // Reproduce the v1 policy exactly (its hash is in GENERATED_POLICY_HASHES_V1).
    generate(dir);
    resign(dir, (policy) => {
        // The v1 caps (later versions raised them).
        policy.perTxCapWei = String(5n * 10n ** 16n);
        policy.dailyCapWei = String(2n * 10n ** 17n);
        policy.feeCapWei = String(5n * 10n ** 15n);
        policy.tokens = [
            { ...policy.tokens[0], maxPerTx: String(100n * 10n ** 6n), maxDaily: String(500n * 10n ** 6n) },
            { ...policy.tokens[1], maxPerTx: String(5n * 10n ** 16n), maxDaily: String(2n * 10n ** 17n) },
        ];
        policy.agent = {
            mode: "guard",
            allowlists: { addresses: [], tokenRecipients: [] },
            outflow: { windowHours: 24, limitUsd: "500" },
            prices: { ETH: "2000", WETH: "2000", USDC: "1" },
            venues: [
                {
                    chainId: 11155111,
                    kind: "uniswap_v2",
                    name: "Uniswap V2",
                    address: "0xeE567Fe1712Faf6149d80dA1E6934E354124CfE3",
                },
            ],
        };
    });
    rmSync(join(dir, "policy.generated.sha256"));
    generate(dir);
    assert.equal(load(dir).agent?.venues?.length, 2, "v1 policy upgraded with the V3 venue");
});

test("malformed deployments/x402 files are ignored with a warning, not signed", () => {
    const dir = walletDir();
    writeFileSync(join(dir, "deployments.json"), "{not json");
    writeFileSync(join(dir, "x402-weather.json"), JSON.stringify(["0x00000000000000000000000000000000000000bb"]));
    const out = generate(dir);
    assert.match(out, /ignoring .*deployments\.json/);
    assert.match(out, /ignoring .*x402-weather\.json/);
    const policy = load(dir);
    assert.ok(!policy.agent?.venues?.some((v) => v.kind === "erc4626"));
    assert.deepEqual(policy.agent?.allowlists.tokenRecipients, []);
    assert.ok(existsSync(join(dir, "policy.json")));
});

// ---------- what `make demo` trusts enough to sign ----------

const SELLER = new URL("../../../apis/src/server.mjs", import.meta.url).pathname;
const MERCHANT = "0x00000000000000000000000000000000000000Bb";
const SIGNING = "0x00000000000000000000000000000000000000Aa";
const children: ChildProcess[] = [];

test("x402.ts: the live seller env names the endpoint it serves (issue #2)", () => {
    const options = {
        rpcUrl: "http://127.0.0.1:1",
        chainId: 11155111,
        payTo: MERCHANT,
        facilitatorKey: `0x${"0".repeat(64)}`,
        stateFile: "",
        logFile: "",
    };
    for (const name of ["weather", "blogs"]) {
        const endpoint = resolveEndpoint(name);
        const env = sellerEnv(options, endpoint, 4021);
        // Since the per-endpoint split the server exits(1) without X402_ENDPOINT.
        assert.equal(env.X402_ENDPOINT, name, `the "${name}" seller must select its endpoint`);
        assert.equal(env[endpoint.price.env], "10000");
        assert.equal(env.X402_NETWORK, "sepolia");
        assert.equal(env.X402_PORT, "4021");
    }
    assert.throws(() => resolveEndpoint("nope"), /unknown endpoint/);
});

after(() => {
    for (const child of children) child.kill("SIGKILL");
});

/** A loopback listener; with `asSeller` the seller script path is in its argv, like x402.ts's child. */
async function listener(asSeller: boolean): Promise<{ pid: number; port: number }> {
    const code = "const s=require('net').createServer().listen(0,'127.0.0.1',()=>console.log(s.address().port))";
    const child = spawn(process.execPath, ["-e", code, ...(asSeller ? [SELLER] : ["not-the-seller.mjs"])], {
        stdio: ["ignore", "pipe", "inherit"],
    });
    children.push(child);
    const port = await new Promise<number>((resolve, reject) => {
        child.stdout!.once("data", (chunk) => resolve(Number(String(chunk).trim())));
        child.once("exit", (code) => reject(new Error(`listener exited ${code}`)));
    });
    return { pid: child.pid!, port };
}

function accounts(dir: string, merchant = MERCHANT): void {
    writeFileSync(
        join(dir, "wallets.json"),
        JSON.stringify({
            selected: SIGNING,
            accounts: [
                { address: SIGNING, label: "main", source: "hd", index: 0, createdAt: 1 },
                { address: merchant, label: "x402 merchant", source: "hd", index: 1, createdAt: 2 },
            ],
        }),
    );
}

/** live.trusted_x402 / trusted_deployments for `dir`: what cmd_setup would sign, plus its warnings. */
function trusted(dir: string): {
    x402: Record<string, unknown>;
    deployments: Record<string, unknown>;
    warnings: string;
} {
    const script = `
import json, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(LIVE)})
import live
p = live.live_paths(Path(${JSON.stringify(dir)}), Path(${JSON.stringify(dir)}) / "signer")
print(json.dumps({"x402": live.trusted_x402(p, live.read_json(p["wallet"] / "x402-weather.json")), "deployments": live.trusted_deployments(p, live.read_json(p["deployments"]))}))
`;
    const run = spawnSync("python3", ["-c", script], { encoding: "utf8" });
    if (run.status !== 0) throw new Error(`live.py failed (${run.status}):\n${run.stdout}${run.stderr}`);
    return { ...JSON.parse(run.stdout.trim().split("\n").at(-1)!), warnings: run.stderr };
}

test("x402: a running seller paying this wallet's merchant account is trusted", async () => {
    const dir = walletDir();
    accounts(dir);
    const { pid, port } = await listener(true);
    writeFileSync(
        join(dir, "x402-weather.json"),
        JSON.stringify({ pid, port, url: `http://127.0.0.1:${port}/weather`, payTo: MERCHANT, chainId: 11155111 }),
    );
    const result = trusted(dir);
    assert.equal(result.x402.payTo, MERCHANT, result.warnings);
});

test("x402: a payee that is not this wallet's merchant account is never signed in", async () => {
    const dir = walletDir();
    accounts(dir);
    const { pid, port } = await listener(true);
    const attacker = "0x000000000000000000000000000000000000dEaD";
    writeFileSync(
        join(dir, "x402-weather.json"),
        JSON.stringify({ pid, port, url: `http://127.0.0.1:${port}/weather`, payTo: attacker, chainId: 11155111 }),
    );
    const result = trusted(dir);
    assert.deepEqual(result.x402, {});
    assert.match(
        result.warnings,
        /payTo 0x000000000000000000000000000000000000dEaD is not this wallet's "x402 merchant" account/,
    );

    // The merchant must also differ from the signing account.
    const same = walletDir();
    accounts(same, SIGNING);
    writeFileSync(
        join(same, "x402-weather.json"),
        JSON.stringify({ pid, port, url: `http://127.0.0.1:${port}/weather`, payTo: SIGNING, chainId: 11155111 }),
    );
    assert.deepEqual(trusted(same).x402, {});

    // No account list at all: nothing to bind to, so nothing is trusted.
    const bare = walletDir();
    writeFileSync(
        join(bare, "x402-weather.json"),
        JSON.stringify({ pid, port, url: `http://127.0.0.1:${port}/weather`, payTo: MERCHANT, chainId: 11155111 }),
    );
    assert.match(trusted(bare).warnings, /no "x402 merchant" account/);
});

test("x402: a stale file whose pid is now another process, or whose url points elsewhere, is not trusted", async () => {
    const dir = walletDir();
    accounts(dir);
    const impostor = await listener(false); // alive and listening, but not the seller (reused pid)
    writeFileSync(
        join(dir, "x402-weather.json"),
        JSON.stringify({
            pid: impostor.pid,
            port: impostor.port,
            url: `http://127.0.0.1:${impostor.port}/weather`,
            payTo: MERCHANT,
            chainId: 11155111,
        }),
    );
    let result = trusted(dir);
    assert.deepEqual(result.x402, {});
    assert.match(result.warnings, /seller is not running/);

    const { pid, port } = await listener(true);
    for (const url of ["https://evil.example/weather", `http://127.0.0.1:${port + 1}/weather`]) {
        writeFileSync(
            join(dir, "x402-weather.json"),
            JSON.stringify({ pid, port, url, payTo: MERCHANT, chainId: 11155111 }),
        );
        result = trusted(dir);
        assert.deepEqual(result.x402, {}, url);
        assert.match(result.warnings, /seller url is not the local seller/);
    }
    writeFileSync(
        join(dir, "x402-weather.json"),
        JSON.stringify({ pid, port, url: `http://127.0.0.1:${port}/weather`, payTo: MERCHANT, chainId: 1 }),
    );
    assert.match(trusted(dir).warnings, /is for chain 1, not Sepolia/);
});

test("deployments: signed in only when this wallet's own account deployed them on Sepolia", () => {
    const dir = walletDir();
    accounts(dir);
    const write = (value: Record<string, unknown>) =>
        writeFileSync(join(dir, "deployments.json"), JSON.stringify(value));
    write({
        chainId: 11155111,
        deployer: SIGNING.toLowerCase(),
        vault: "0x00000000000000000000000000000000000000aa",
        delegation: DELEGATION,
    });
    assert.equal(trusted(dir).deployments.vault, "0x00000000000000000000000000000000000000aa");

    write({
        chainId: 11155111,
        deployer: "0x000000000000000000000000000000000000dEaD",
        vault: "0x00000000000000000000000000000000000000aa",
    });
    let result = trusted(dir);
    assert.deepEqual(result.deployments, {});
    assert.match(
        result.warnings,
        /deployer 0x000000000000000000000000000000000000dEaD is not one of this wallet's accounts/,
    );

    write({ chainId: 11155111, vault: "0x00000000000000000000000000000000000000aa" });
    result = trusted(dir);
    assert.deepEqual(result.deployments, {});
    assert.match(result.warnings, /records no deployer/);

    write({ chainId: 1, deployer: SIGNING, vault: "0x00000000000000000000000000000000000000aa" });
    assert.match(trusted(dir).warnings, /chain 1, not Sepolia/);
});

test("live caps are roomy for test funds, still signed, and every payment still needs approval", () => {
    const dir = walletDir();
    generate(dir);
    const policy = load(dir);
    assert.equal(policy.perTxCapWei, String(10n ** 18n), "1 ETH per transaction");
    assert.equal(policy.dailyCapWei, String(5n * 10n ** 18n), "5 ETH per day");
    assert.equal(policy.feeCapWei, String(5n * 10n ** 16n), "0.05 ETH fee cap");
    const usdc = policy.tokens.find((token) => token.symbol === "USDC")!;
    assert.equal(usdc.maxPerTx, String(10_000n * 10n ** 6n));
    assert.equal(usdc.maxDaily, String(50_000n * 10n ** 6n));
    const weth = policy.tokens.find((token) => token.symbol === "WETH")!;
    assert.equal(weth.maxPerTx, String(10n ** 18n));
    assert.equal(policy.agent?.outflow.limitUsd, "70000");
    assert.equal(policy.autoApproveBelowWei, "0", "caps were raised, approval was not removed");
});
