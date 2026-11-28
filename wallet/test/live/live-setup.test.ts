/**
 * `make demo` setup (wallet/scripts/live/live.py) on Sepolia: which RPC it
 * uses, that a /networks edit survives a re-run, what it writes to Pi's MCP
 * config and env file, and which running x402 sellers it trusts. No RPC, no
 * Tor: the Python helpers are driven directly.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { DEFAULT_SEPOLIA_RPC_URL } from "../../src/chains.ts";
import { loadConfig } from "../../src/mcp/config.ts";
import { loadNetworks } from "../../src/mcp/networks.ts";

const LIVE = new URL("../../scripts/live", import.meta.url).pathname;
const SELLER = new URL("../../../apis/src/server.mjs", import.meta.url).pathname;
const MERCHANT = "0x00000000000000000000000000000000000000Bb";
const SIGNING = "0x00000000000000000000000000000000000000Aa";
const dirs: string[] = [];
const children: ChildProcess[] = [];

after(() => {
  for (const child of children) child.kill("SIGKILL");
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function walletDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "live-setup-"));
  dirs.push(dir);
  return dir;
}

/** Runs `body` with live.py imported as `live` and `p` = live_paths(dir); returns the last stdout line as JSON. */
function py(dir: string, body: string, env: Record<string, string> = {}): { value: any; stderr: string } {
  const script = `
import json, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(LIVE)})
import live, live_lib
p = live.live_paths(Path(${JSON.stringify(dir)}), Path(${JSON.stringify(dir)}) / "signer")
${body}
`;
  const run = spawnSync("python3", ["-c", script], { encoding: "utf8", env: { ...process.env, ...env } });
  if (run.status !== 0) throw new Error(`live.py failed (${run.status}):\n${run.stdout}${run.stderr}`);
  const last = run.stdout.trim().split("\n").at(-1) ?? "null";
  return { value: JSON.parse(last), stderr: run.stderr };
}

test("the Python default RPC is the same Sepolia endpoint as the TypeScript default", () => {
  const { value } = py(walletDir(), "print(json.dumps(live_lib.DEFAULT_SEPOLIA_RPC_URL))");
  assert.equal(value, DEFAULT_SEPOLIA_RPC_URL);
  assert.match(DEFAULT_SEPOLIA_RPC_URL, /^https:\/\/eth-sepolia\.g\.alchemy\.com\/v2\//);
});

test("RPC resolution: RPC= wins, then the networks.json Sepolia entry (/networks), then the default", () => {
  const dir = walletDir();
  let { value } = py(dir, "print(json.dumps(live.resolve_rpc(p, None)))");
  assert.deepEqual(value, [DEFAULT_SEPOLIA_RPC_URL, "default"]);

  writeFileSync(join(dir, "networks.json"), JSON.stringify({
    activeChainId: 11155111,
    networks: [{ name: "Sepolia", chainId: 11155111, rpcUrl: "https://my-node.example/sepolia", nativeSymbol: "ETH" }],
  }));
  ({ value } = py(dir, "print(json.dumps(live.resolve_rpc(p, None)))"));
  assert.equal(value[0], "https://my-node.example/sepolia", "a /networks edit is what the next make demo uses");

  ({ value } = py(dir, "print(json.dumps(live.resolve_rpc(p, '  https://explicit.example/rpc ')))"));
  assert.deepEqual(value, ["https://explicit.example/rpc", "RPC="]);

  // A networks.json without a Sepolia entry (e.g. only Base Sepolia) falls back to the default.
  writeFileSync(join(dir, "networks.json"), JSON.stringify({
    activeChainId: 84532,
    networks: [{ name: "Base Sepolia", chainId: 84532, rpcUrl: "https://base.example", nativeSymbol: "ETH" }],
  }));
  ({ value } = py(dir, "print(json.dumps(live.resolve_rpc(p, None)))"));
  assert.deepEqual(value, [DEFAULT_SEPOLIA_RPC_URL, "default"]);
});

test("write_networks creates Sepolia, or only sets its RPC: other networks and the active choice are kept", () => {
  const dir = walletDir();
  py(dir, `live.write_networks(p, ${JSON.stringify(DEFAULT_SEPOLIA_RPC_URL)}); print("null")`);
  const config = loadConfig({ WALLET_DIR: dir, WALLET_NETWORKS_FILE: join(dir, "networks.json") });
  let file = loadNetworks(config);
  assert.equal(file.activeChainId, 11155111);
  assert.deepEqual(file.networks.map((n) => [n.name, n.chainId, n.rpcUrl]), [["Sepolia", 11155111, DEFAULT_SEPOLIA_RPC_URL]]);
  assert.equal(statSync(join(dir, "networks.json")).mode & 0o777, 0o600);

  writeFileSync(join(dir, "networks.json"), JSON.stringify({
    activeChainId: 84532,
    networks: [
      { name: "My Sepolia", chainId: 11155111, rpcUrl: "https://old.example", nativeSymbol: "ETH" },
      { name: "Base Sepolia", chainId: 84532, rpcUrl: "https://base.example", nativeSymbol: "ETH" },
    ],
  }));
  py(dir, `live.write_networks(p, "https://new.example/rpc"); print("null")`);
  file = loadNetworks(config);
  assert.equal(file.activeChainId, 84532, "the active network is not switched back");
  assert.deepEqual(file.networks.map((n) => [n.name, n.rpcUrl]), [["My Sepolia", "https://new.example/rpc"], ["Base Sepolia", "https://base.example"]]);
});

test("the wallet server's built-in default is Sepolia on the default RPC when no networks.json exists", () => {
  const dir = walletDir();
  const config = loadConfig({ WALLET_DIR: dir });
  assert.equal(config.rpcUrl, DEFAULT_SEPOLIA_RPC_URL);
  assert.equal(config.chainId, 11155111);
  const file = loadNetworks(config);
  assert.deepEqual(file.networks, [{ name: "Sepolia", chainId: 11155111, rpcUrl: DEFAULT_SEPOLIA_RPC_URL, nativeSymbol: "ETH" }]);
  // An empty EVM_RPC_URL (e.g. an unset make variable) still means the default.
  assert.equal(loadConfig({ WALLET_DIR: dir, EVM_RPC_URL: "" }).rpcUrl, DEFAULT_SEPOLIA_RPC_URL);
});

test("env file: Sepolia values, no fork leftovers; Tor adds the sandbox SOCKS endpoint; 0600", () => {
  const dir = walletDir();
  const { value } = py(dir, `
values = live.env_values(p, "https://rpc.example/key", False, "127.0.0.1:9050")
live.write_env(p, values)
tor = live.env_values(p, "https://rpc.example/key", True, "127.0.0.1:9050")
print(json.dumps({"direct": values, "tor": tor}))
`);
  assert.equal(value.direct.EVM_RPC_URL, "https://rpc.example/key");
  assert.equal(value.direct.WALLET_SIGNER_RPC_URLS, "https://rpc.example/key");
  assert.equal(value.direct.EVM_CHAIN_ID, "11155111");
  assert.equal(value.direct.WALLET_SIGNER_POI, "real");
  assert.equal(value.direct.WALLET_SIGNER_TOR_BREAKGLASS, "1");
  assert.equal(value.direct.WALLET_SIGNER_SIM_RPC, undefined);
  assert.equal(value.tor.WALLET_TOR, "1");
  assert.equal(value.tor.SANDBOX_TOR_SOCKS_ENDPOINT, "tor://127.0.0.1:9050");
  assert.equal(value.tor.WALLET_SIGNER_TOR_BREAKGLASS, undefined);
  const text = readFileSync(join(dir, "env.sh"), "utf8");
  assert.match(text, /^unset .*WALLET_SIGNER_SWAP_ROUTER.*WALLET_SIGNER_SIM_RPC/m, "a shell that sourced the old fork env is cleaned");
  assert.match(text, /^unset .*WALLET_TOR .*SANDBOX_TOR_SOCKS_ENDPOINT/m, "direct mode clears Tor variables");
  assert.equal(statSync(join(dir, "env.sh")).mode & 0o777, 0o600);
});

test("Pi MCP entry: pi-wallet is replaced, other servers and an invalid file are handled", () => {
  const dir = walletDir();
  const mcp = join(dir, "mcp.json");
  writeFileSync(mcp, JSON.stringify({ mcpServers: { other: { command: "x" }, "pi-wallet": { command: "old" } } }));
  py(dir, `live.PROJECT_MCP = Path(${JSON.stringify(mcp)}); live.write_mcp({"EVM_CHAIN_ID": "11155111"}); print("null")`);
  const written = JSON.parse(readFileSync(mcp, "utf8")).mcpServers;
  assert.deepEqual(written.other, { command: "x" });
  assert.equal(written["pi-wallet"].command, "node");
  assert.match(written["pi-wallet"].args[0], /wallet\/src\/mcp\/server\.ts$/);
  assert.equal(written["pi-wallet"].env.EVM_CHAIN_ID, "11155111");
  assert.equal(statSync(mcp).mode & 0o777, 0o600);

  writeFileSync(mcp, "{not json");
  const { stderr } = py(dir, `live.PROJECT_MCP = Path(${JSON.stringify(mcp)}); live.write_mcp({}); print("null")`);
  assert.match(stderr, /backed up .*mcp\.json/);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(mcp, "utf8")).mcpServers), ["pi-wallet"]);
});

async function seller(): Promise<{ pid: number; port: number }> {
  const code = "const s=require('net').createServer().listen(0,'127.0.0.1',()=>console.log(s.address().port))";
  const child = spawn(process.execPath, ["-e", code, SELLER], { stdio: ["ignore", "pipe", "inherit"] });
  children.push(child);
  const port = await new Promise<number>((resolve, reject) => {
    child.stdout!.once("data", (chunk) => resolve(Number(String(chunk).trim())));
    child.once("exit", (exitCode) => reject(new Error(`listener exited ${exitCode}`)));
  });
  return { pid: child.pid!, port };
}

function accounts(dir: string): void {
  writeFileSync(join(dir, "wallets.json"), JSON.stringify({
    selected: SIGNING,
    accounts: [
      { address: SIGNING, label: "main", source: "hd", index: 0, createdAt: 1 },
      { address: MERCHANT, label: "x402 merchant", source: "hd", index: 1, createdAt: 2 },
    ],
  }));
}

test("x402: every running seller paying the merchant is trusted, by endpoint; mixed payees turn x402 off", async () => {
  const dir = walletDir();
  accounts(dir);
  const weather = await seller();
  const blogs = await seller();
  const state = (name: string, s: { pid: number; port: number }, payTo = MERCHANT) =>
    writeFileSync(join(dir, `x402-${name}.json`), JSON.stringify({ pid: s.pid, port: s.port, url: `http://127.0.0.1:${s.port}/${name}`, endpoint: name, payTo, chainId: 11155111 }));
  state("weather", weather);
  state("blogs", blogs);
  writeFileSync(join(dir, "x402-Bad_Name.json"), "{}"); // never a registry name: ignored
  let { value } = py(dir, "print(json.dumps(live.trusted_sellers(p)))");
  assert.deepEqual(Object.keys(value).sort(), ["blogs", "weather"]);
  assert.equal(value.blogs.url, `http://127.0.0.1:${blogs.port}/blogs`);

  state("blogs", blogs, SIGNING); // a seller paying the signing account is refused on its own
  ({ value } = py(dir, "print(json.dumps(live.trusted_sellers(p)))"));
  assert.deepEqual(Object.keys(value), ["weather"]);
});
