import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { loadConfig } from "../../src/mcp/config.ts";
import { loadPolicy } from "../../src/mcp/policy.ts";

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

test("deployments are signed in: vault venue and delegation", () => {
    const dir = walletDir();
    writeFileSync(
        join(dir, "deployments.json"),
        JSON.stringify({
            chainId: 11155111,
            vault: "0x00000000000000000000000000000000000000aa",
            delegation: DELEGATION,
        }),
    );
    generate(dir);
    const policy = load(dir);
    assert.ok(
        policy.agent?.venues?.some(
            (v) => v.kind === "erc4626" && v.address === "0x00000000000000000000000000000000000000aa",
        ),
    );
    assert.equal(policy.agent?.delegation?.delegationManager, DELEGATION.delegationManager);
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

test("malformed deployments files are ignored with a warning, not signed", () => {
    const dir = walletDir();
    writeFileSync(join(dir, "deployments.json"), "{not json");
    const out = generate(dir);
    assert.match(out, /ignoring .*deployments\.json/);
    const policy = load(dir);
    assert.ok(!policy.agent?.venues?.some((v) => v.kind === "erc4626"));
    assert.ok(existsSync(join(dir, "policy.json")));
});

// ---------- what `make demo` trusts enough to sign ----------

const MERCHANT = "0x00000000000000000000000000000000000000Bb";
const SIGNING = "0x00000000000000000000000000000000000000Aa";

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

/** live.trusted_deployments for `dir`: what cmd_setup would sign, plus its warnings. */
function trusted(dir: string): { deployments: Record<string, unknown>; warnings: string } {
    const script = `
import json, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(LIVE)})
import live
p = live.live_paths(Path(${JSON.stringify(dir)}), Path(${JSON.stringify(dir)}) / "signer")
print(json.dumps({"deployments": live.trusted_deployments(p, live.read_json(p["deployments"]))}))
`;
    const run = spawnSync("python3", ["-c", script], { encoding: "utf8" });
    if (run.status !== 0) throw new Error(`live.py failed (${run.status}):\n${run.stdout}${run.stderr}`);
    return { ...JSON.parse(run.stdout.trim().split("\n").at(-1)!), warnings: run.stderr };
}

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
