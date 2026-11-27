import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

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
x402 = live.read_json(p["x402"])
live.write_policy(p, live.live_policy(deployments, x402), refresh=${refresh ? "True" : "False"})
`;
  const run = spawnSync("python3", ["-c", script], { encoding: "utf8" });
  if (run.status !== 0) throw new Error(`live.py failed (${run.status}):\n${run.stdout}${run.stderr}`);
  return `${run.stdout}${run.stderr}`;
}

function load(dir: string) {
  return loadPolicy(
    loadConfig({ WALLET_DIR: dir, WALLET_POLICY_FILE: join(dir, "policy.json"), WALLET_POLICY_KEY_FILE: join(dir, "policy.key") }),
  ).policy;
}

/** Re-sign the policy file with its own key after an edit (as a user would). */
function resign(dir: string, edit: (policy: Record<string, any>) => void): void {
  const script = `
import json, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(join(LIVE, "..", "devnet"))})
from devnet_lib.common import sign_policy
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
  assert.deepEqual(venues.map((v) => v.kind), ["uniswap_v2", "uniswap_v3"]);
  assert.equal(venues[1]!.quoter, "0xEd1f6473345F45b75F8179591dd5bA1888cf2FB3");
  assert.equal(venues[1]!.routerVersion, "02");
  assert.equal(policy.agent?.priceFeeds?.[0]?.address, "0x694AA1769357215DE4FAC081bf1f309aDC325306");
  assert.ok(policy.agent?.tokenBuy);
  assert.equal(policy.agent?.delegation, undefined, "no delegation before make live-deploy");
  assert.deepEqual(policy.agent?.allowlists.tokenRecipients, []);
});

test("deployments and a running x402 seller are signed in: vault venue, delegation, payee allowlisted", () => {
  const dir = walletDir();
  writeFileSync(join(dir, "deployments.json"), JSON.stringify({ chainId: 11155111, vault: "0x00000000000000000000000000000000000000aa", delegation: DELEGATION }));
  writeFileSync(join(dir, "x402.json"), JSON.stringify({ payTo: "0x00000000000000000000000000000000000000bb" }));
  generate(dir);
  const policy = load(dir);
  assert.ok(policy.agent?.venues?.some((v) => v.kind === "erc4626" && v.address === "0x00000000000000000000000000000000000000aa"));
  assert.equal(policy.agent?.delegation?.delegationManager, DELEGATION.delegationManager);
  assert.deepEqual(policy.agent?.allowlists.tokenRecipients, ["0x00000000000000000000000000000000000000bb"]);
});

test("refresh: a generated policy is replaced when deployments change; a hand-edited one is kept", () => {
  const dir = walletDir();
  generate(dir);
  assert.equal(load(dir).agent?.delegation, undefined);

  writeFileSync(join(dir, "deployments.json"), JSON.stringify({ chainId: 11155111, delegation: DELEGATION }));
  generate(dir);
  assert.equal(load(dir).agent?.delegation?.delegationManager, DELEGATION.delegationManager, "generated policy refreshed");

  resign(dir, (policy) => {
    policy.perTxCapWei = "1";
  });
  writeFileSync(join(dir, "deployments.json"), JSON.stringify({ chainId: 11155111, vault: "0x00000000000000000000000000000000000000aa", delegation: DELEGATION }));
  const out = generate(dir);
  assert.equal(load(dir).perTxCapWei, "1", "the user's edit survives");
  assert.ok(!load(dir).agent?.venues?.some((v) => v.kind === "erc4626"));
  assert.doesNotMatch(out, /Signed a new live policy/);

  generate(dir, true);
  assert.notEqual(load(dir).perTxCapWei, "1", "REFRESH_POLICY replaces it");
  assert.ok(load(dir).agent?.venues?.some((v) => v.kind === "erc4626"));
  assert.ok(readdirSync(dir).some((name) => name.startsWith("policy.json.replaced-by-live-setup")), "backup kept");
});

test("the first live.py version's policy is recognised as generated and upgraded", () => {
  const dir = walletDir();
  // Reproduce the v1 policy exactly (its hash is in GENERATED_POLICY_HASHES_V1).
  generate(dir);
  resign(dir, (policy) => {
    policy.agent = {
      mode: "guard",
      allowlists: { addresses: [], tokenRecipients: [] },
      outflow: { windowHours: 24, limitUsd: "500" },
      prices: { ETH: "2000", WETH: "2000", USDC: "1" },
      venues: [{ chainId: 11155111, kind: "uniswap_v2", name: "Uniswap V2", address: "0xeE567Fe1712Faf6149d80dA1E6934E354124CfE3" }],
    };
  });
  rmSync(join(dir, "policy.generated.sha256"));
  generate(dir);
  assert.equal(load(dir).agent?.venues?.length, 2, "v1 policy upgraded with the V3 venue");
});

test("malformed deployments/x402 files are ignored with a warning, not signed", () => {
  const dir = walletDir();
  writeFileSync(join(dir, "deployments.json"), "{not json");
  writeFileSync(join(dir, "x402.json"), JSON.stringify(["0x00000000000000000000000000000000000000bb"]));
  const out = generate(dir);
  assert.match(out, /ignoring .*deployments\.json/);
  assert.match(out, /ignoring .*x402\.json/);
  const policy = load(dir);
  assert.ok(!policy.agent?.venues?.some((v) => v.kind === "erc4626"));
  assert.deepEqual(policy.agent?.allowlists.tokenRecipients, []);
  assert.ok(existsSync(join(dir, "policy.json")));
});
