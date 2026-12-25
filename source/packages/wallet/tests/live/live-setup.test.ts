/**
 * `make demo` setup (wallet/scripts/live/live.py) on Sepolia: which RPC it
 * uses, that a /networks edit survives a re-run, and what it writes to Pi's
 * MCP config and env file. No RPC, no Tor: the Python helpers are driven
 * directly.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { DEFAULT_SEPOLIA_RPC_URL, FALLBACK_SEPOLIA_RPC_URL, rpcCandidates } from "../../src/chains.ts";
import { loadConfig } from "../../src/mcp/config.ts";
import { loadNetworks } from "../../src/mcp/networks.ts";

const LIVE = new URL("../../scripts/live", import.meta.url).pathname;
const dirs: string[] = [];

after(() => {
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

test("the launcher password reaches the Node child on every platform", () => {
    // Regression: an inherited fd was dropped by Node wrappers and is unsupported
    // on Windows. The launcher now uses a one-shot loopback socket with a
    // single-use token; the password itself is never in argv or an env var.
    const probe = join(LIVE, "_password-probe.test.ts");
    writeFileSync(
        probe,
        [
            'import { readLauncherPassword } from "../../src/cli/accounts.ts";',
            "const password = await readLauncherPassword();",
            "console.log(JSON.stringify({ password, inEnv: Object.values(process.env).includes(password!), inArgv: process.argv.includes(password!) }));",
        ].join("\n"),
    );
    try {
        const { value } = py(
            walletDir(),
            [
                "result = live.run_node_script('_password-probe.test.ts', [], {}, 60, False, 'secret-password')",
                "print(json.dumps({'code': result.returncode, 'out': result.stdout.strip(), 'err': result.stderr.strip()[-300:]}))",
            ].join("\n"),
        );
        assert.equal(value.code, 0, value.err);
        assert.deepEqual(JSON.parse(value.out), { password: "secret-password", inEnv: false, inArgv: false });
    } finally {
        rmSync(probe, { force: true });
    }
});

test("the Python default RPC is the same Sepolia endpoint as the TypeScript default", () => {
    const { value } = py(walletDir(), "print(json.dumps(live_lib.DEFAULT_SEPOLIA_RPC_URL))");
    assert.equal(value, DEFAULT_SEPOLIA_RPC_URL);
    assert.match(DEFAULT_SEPOLIA_RPC_URL, /^https:\/\/eth-sepolia\.g\.alchemy\.com\/v2\//);
});

test("the Python fallback list matches the TypeScript one: team endpoints back each other up, a user RPC does not", () => {
    const cases = [DEFAULT_SEPOLIA_RPC_URL, FALLBACK_SEPOLIA_RPC_URL, "https://my-node.example/rpc"];
    const { value } = py(
        walletDir(),
        `print(json.dumps([live_lib.FALLBACK_SEPOLIA_RPC_URL, [live_lib.rpc_candidates(u) for u in ${JSON.stringify(cases)}]]))`,
    );
    assert.equal(value[0], FALLBACK_SEPOLIA_RPC_URL);
    assert.deepEqual(
        value[1],
        cases.map((url) => rpcCandidates(11155111, url, {})),
    );
});

test("an RPC refusing the Tor exit (HTTP 403) gets an error that says to restart Tor, with the URL key redacted", () => {
    const { value } = py(
        walletDir(),
        `
def refuse(url, body, socks):
    raise live.DemoError("HTTP 403")
live.post_via_tor = refuse
try:
    live.rpc_call("https://blocked.example/v2/key", "eth_chainId", socks="127.0.0.1:9050")
    print(json.dumps(None))
except live.DemoError as error:
    print(json.dumps(str(error)))
`,
    );
    assert.match(value, /through Tor: HTTP 403\. The RPC provider is refusing the Tor exit node in use\. Restart Tor/);
    assert.doesNotMatch(value, /v2\/key/);
});

test("startup continues over Tor when the RPC is unavailable, without balance probes or Railgun", () => {
    const { value, stderr } = py(
        walletDir(),
        `
import contextlib, io
rpc = "https://rpc.example/v2/private-rpc-key"
calls = []
live.tor_up = lambda socks: True
live.PROJECT_MCP = p["wallet"] / "mcp.json"
def fail(url, body, socks):
    calls.append([json.loads(body)["method"], socks])
    raise TimeoutError("timed out reaching " + url)
live.post_via_tor = fail
def wallet(values, phrase, paths):
    assert values["WALLET_SIGNER_ENABLED"] == "0"
    assert values["WALLET_TOR"] == "1"
    return {"address": "0x" + "aa" * 20}, "dummy-password"
live.ensure_wallet = wallet
sys.argv = ["live.py", "setup", "--wallet-dir", str(p["wallet"]), "--rpc", rpc]
out = io.StringIO()
with contextlib.redirect_stdout(out):
    live.main()
print(json.dumps({
    "banner": out.getvalue(),
    "calls": calls,
    "rpc": live.networks_rpc(p),
    "env": live.read_env(p["env"]),
    "mcp": json.loads(live.PROJECT_MCP.read_text())["mcpServers"],
    "policy": p["policy"].is_file(),
}))
`,
    );
    assert.match(stderr, /warning: RPC https:\/\/rpc\.example\/… did not answer eth_chainId through Tor: TimeoutError/);
    assert.match(stderr, /Continuing to Pi/);
    assert.doesNotMatch(stderr + value.banner, /private-rpc-key/);
    assert.match(value.banner, /Balance:\s+\? ETH, \? USDC/);
    assert.doesNotMatch(value.banner, /Fund the wallet/);
    assert.deepEqual(value.calls, [["eth_chainId", "127.0.0.1:9050"]]);
    assert.equal(value.env.WALLET_SIGNER_ENABLED, "0");
    assert.equal(value.env.WALLET_PI_MANAGED, "1");
    assert.equal(value.env.WALLET_DEFER_RPC, "1");
    assert.equal(value.env.WALLET_TOR, "1");
    assert.equal(value.mcp["pi-wallet"], undefined);
    assert.equal(value.env.EVM_RPC_URL, value.rpc);
    assert.equal(value.policy, true);
});

test("the RPC preflight treats broken responses as unavailable but still rejects a confirmed wrong chain", () => {
    const { value } = py(
        walletDir(),
        `
rpc = "https://rpc.example/v2/private-rpc-key"
def response(url, body, socks):
    return replies.pop(0)
live.post_via_tor = response
cases = [
    [b'{"error":{"message":"private-rpc-key"}}'],
    [b'{"result": "not hex"}'],
    [b'{"result": "0xaa36a7"}', b'{"result": null}'],
    [b'{"result": "0x1"}'],
]
out = []
for replies in cases:
    try:
        live.check_rpc(rpc, "127.0.0.1:9050")
        out.append(None)
    except live.DemoError as error:
        out.append([type(error).__name__, str(error)])
print(json.dumps(out))
`,
    );
    assert.deepEqual(
        value.map(([kind]: [string, string]) => kind),
        ["RpcUnavailable", "RpcUnavailable", "RpcUnavailable", "DemoError"],
    );
    assert.match(value[2][1], /eth_blockNumber/);
    assert.match(value[3][1], /is chain 1, not Sepolia/);
    assert.doesNotMatch(JSON.stringify(value), /private-rpc-key/);
});

test("RPC resolution: RPC= wins, then the networks.json Sepolia entry (/networks), then the default", () => {
    const dir = walletDir();
    let { value } = py(dir, "print(json.dumps(live.resolve_rpc(p, None)))");
    assert.deepEqual(value, [DEFAULT_SEPOLIA_RPC_URL, "default"]);

    writeFileSync(
        join(dir, "networks.json"),
        JSON.stringify({
            activeChainId: 11155111,
            networks: [
                { name: "Sepolia", chainId: 11155111, rpcUrl: "https://my-node.example/sepolia", nativeSymbol: "ETH" },
            ],
        }),
    );
    ({ value } = py(dir, "print(json.dumps(live.resolve_rpc(p, None)))"));
    assert.equal(value[0], "https://my-node.example/sepolia", "a /networks edit is what the next make demo uses");

    // A saved copy of a retired team default is replaced by the current default, not kept.
    writeFileSync(
        join(dir, "networks.json"),
        JSON.stringify({
            activeChainId: 11155111,
            networks: [
                {
                    name: "Sepolia",
                    chainId: 11155111,
                    rpcUrl: "https://eth-sepolia.g.alchemy.com/v2/qNkPWtpPRHTWTmsFdCvbQ",
                    nativeSymbol: "ETH",
                },
            ],
        }),
    );
    ({ value } = py(dir, "print(json.dumps(live.resolve_rpc(p, None)))"));
    assert.equal(value[0], DEFAULT_SEPOLIA_RPC_URL, "a retired default saved in networks.json is upgraded");
    assert.match(value[1], /^default/);

    ({ value } = py(dir, "print(json.dumps(live.resolve_rpc(p, '  https://explicit.example/rpc ')))"));
    assert.deepEqual(value, ["https://explicit.example/rpc", "RPC="]);

    // A networks.json without a Sepolia entry (e.g. only Base Sepolia) falls back to the default.
    writeFileSync(
        join(dir, "networks.json"),
        JSON.stringify({
            activeChainId: 84532,
            networks: [{ name: "Base Sepolia", chainId: 84532, rpcUrl: "https://base.example", nativeSymbol: "ETH" }],
        }),
    );
    ({ value } = py(dir, "print(json.dumps(live.resolve_rpc(p, None)))"));
    assert.deepEqual(value, [DEFAULT_SEPOLIA_RPC_URL, "default"]);
});

test("write_networks creates Sepolia, or only sets its RPC: other networks and the active choice are kept", () => {
    const dir = walletDir();
    py(dir, `live.write_networks(p, ${JSON.stringify(DEFAULT_SEPOLIA_RPC_URL)}); print("null")`);
    const config = loadConfig({ WALLET_DIR: dir, WALLET_NETWORKS_FILE: join(dir, "networks.json") });
    let file = loadNetworks(config);
    assert.equal(file.activeChainId, 11155111);
    assert.deepEqual(
        file.networks.map((n) => [n.name, n.chainId, n.rpcUrl]),
        [["Sepolia", 11155111, DEFAULT_SEPOLIA_RPC_URL]],
    );
    assert.equal(statSync(join(dir, "networks.json")).mode & 0o777, 0o600);

    writeFileSync(
        join(dir, "networks.json"),
        JSON.stringify({
            activeChainId: 84532,
            networks: [
                { name: "My Sepolia", chainId: 11155111, rpcUrl: "https://old.example", nativeSymbol: "ETH" },
                { name: "Base Sepolia", chainId: 84532, rpcUrl: "https://base.example", nativeSymbol: "ETH" },
            ],
        }),
    );
    py(dir, `live.write_networks(p, "https://new.example/rpc"); print("null")`);
    file = loadNetworks(config);
    assert.equal(file.activeChainId, 84532, "the active network is not switched back");
    assert.deepEqual(
        file.networks.map((n) => [n.name, n.rpcUrl]),
        [
            ["My Sepolia", "https://new.example/rpc"],
            ["Base Sepolia", "https://base.example"],
        ],
    );
});

test("the wallet server's built-in default is Sepolia on the default RPC when no networks.json exists", () => {
    const dir = walletDir();
    const config = loadConfig({ WALLET_DIR: dir });
    assert.equal(config.rpcUrl, DEFAULT_SEPOLIA_RPC_URL);
    assert.equal(config.chainId, 11155111);
    const file = loadNetworks(config);
    assert.deepEqual(file.networks, [
        { name: "Sepolia", chainId: 11155111, rpcUrl: DEFAULT_SEPOLIA_RPC_URL, nativeSymbol: "ETH" },
    ]);
    // An empty EVM_RPC_URL (e.g. an unset make variable) still means the default.
    assert.equal(loadConfig({ WALLET_DIR: dir, EVM_RPC_URL: "" }).rpcUrl, DEFAULT_SEPOLIA_RPC_URL);
});

test("env file: Sepolia values, no fork leftovers; Tor adds the sandbox SOCKS endpoint; 0600", () => {
    const dir = walletDir();
    const { value } = py(
        dir,
        `
values = live.env_values(p, "https://rpc.example/key", False, "127.0.0.1:9050")
live.write_env(p, values)
tor = live.env_values(p, "https://rpc.example/key", True, "127.0.0.1:9050")
print(json.dumps({"direct": values, "tor": tor}))
`,
    );
    assert.equal(value.direct.EVM_RPC_URL, "https://rpc.example/key");
    assert.equal(value.direct.WALLET_SIGNER_RPC_URLS, "https://rpc.example/key");
    assert.equal(value.direct.EVM_CHAIN_ID, "11155111");
    assert.equal(value.direct.WALLET_SIGNER_POI, "real");
    assert.equal(value.direct.WALLET_TOR, "0");
    assert.equal(value.direct.WALLET_SIGNER_ENABLED, "1", "turning Tor back on only needs a restart");
    assert.equal(value.direct.WALLET_SIGNER_TOR_BREAKGLASS, undefined);
    assert.equal(value.direct.WALLET_SIGNER_SIM_RPC, undefined);
    assert.equal(value.tor.WALLET_TOR, "1");
    assert.equal(value.tor.WALLET_SIGNER_ENABLED, "1");
    assert.equal(value.tor.SANDBOX_TOR_SOCKS_ENDPOINT, "tor://127.0.0.1:9050");
    assert.equal(value.tor.WALLET_SIGNER_TOR_BREAKGLASS, undefined);
    const text = readFileSync(join(dir, "env.sh"), "utf8");
    assert.match(
        text,
        /^unset .*WALLET_SIGNER_SWAP_ROUTER.*WALLET_SIGNER_SIM_RPC/m,
        "a shell that sourced the old fork env is cleaned",
    );
    assert.match(text, /^export WALLET_TOR=0$/m, "direct mode is explicit");
    assert.match(text, /^unset .*WALLET_TOR_SOCKS .*SANDBOX_TOR_SOCKS_ENDPOINT/m, "direct mode clears Tor endpoints");
    assert.match(text, /^unset .*WALLET_DEFER_RPC/m, "a healthy setup clears a prior launch's deferral");
    assert.equal(statSync(join(dir, "env.sh")).mode & 0o777, 0o600);
});

test("live setup reads the same persisted Tor preference as Pi and the CLI", () => {
    const dir = walletDir();
    let result = py(dir, "print(json.dumps(live.saved_tor_preference(p['wallet'])))");
    assert.equal(result.value, null);
    writeFileSync(join(dir, "tor.json"), JSON.stringify({ version: 1, enabled: false }), { mode: 0o600 });
    result = py(dir, "print(json.dumps(live.saved_tor_preference(p['wallet'])))");
    assert.equal(result.value, false);
    writeFileSync(join(dir, "tor.json"), JSON.stringify({ version: 1, enabled: true }), { mode: 0o600 });
    result = py(dir, "print(json.dumps(live.saved_tor_preference(p['wallet'])))");
    assert.equal(result.value, true);
});

test("env file: make demo broadcasts through Waku by default; Waku next to Tor needs the explicit direct opt-in", () => {
    const dir = walletDir();
    const { value } = py(
        dir,
        `
out = {
    "torWaku": live.env_values(p, "https://rpc.example/key", True, "127.0.0.1:9050"),
    "directWaku": live.env_values(p, "https://rpc.example/key", False, "127.0.0.1:9050", "waku"),
    "torPublic": live.env_values(p, "https://rpc.example/key", True, "127.0.0.1:9050", "public_wallet"),
}
live.write_env(p, out["torPublic"])
try:
    live.env_values(p, "https://rpc.example/key", True, "127.0.0.1:9050", "relayer")
    out["bad"] = None
except live.DemoError as error:
    out["bad"] = str(error)
print(json.dumps(out))
`,
    );
    assert.equal(value.torWaku.WALLET_SIGNER_BROADCAST, "waku", "the default");
    assert.equal(
        value.torWaku.WALLET_SIGNER_WAKU_DIRECT,
        "1",
        "Waku cannot go through Tor: the opt-in says peers see the IP",
    );
    assert.equal(value.directWaku.WALLET_SIGNER_BROADCAST, "waku");
    assert.equal(value.directWaku.WALLET_SIGNER_WAKU_DIRECT, undefined, "without Tor there is nothing to opt out of");
    assert.equal(value.torPublic.WALLET_SIGNER_BROADCAST, "public_wallet");
    assert.equal(value.torPublic.WALLET_SIGNER_WAKU_DIRECT, undefined);
    assert.match(value.bad, /BROADCAST must be one of waku, public_wallet/);
    const text = readFileSync(join(dir, "env.sh"), "utf8");
    assert.match(text, /^unset .*WALLET_SIGNER_WAKU_DIRECT/m, "a shell that sourced a Waku env forgets the opt-in");
    assert.match(
        readFileSync(join(LIVE, "..", "..", "..", "..", "Makefile"), "utf8"),
        /--broadcast "\$\(BROADCAST\)"/,
        "make demo BROADCAST=<mode> reaches live.py",
    );
});

test("Pi MCP entry: legacy pi-wallet is removed, other servers and an invalid file are handled", () => {
    const dir = walletDir();
    const mcp = join(dir, "mcp.json");
    writeFileSync(mcp, JSON.stringify({ mcpServers: { other: { command: "x" }, "pi-wallet": { command: "old" } } }));
    py(dir, `live.PROJECT_MCP = Path(${JSON.stringify(mcp)}); live.write_mcp(); print("null")`);
    const written = JSON.parse(readFileSync(mcp, "utf8")).mcpServers;
    assert.deepEqual(written.other, { command: "x" });
    assert.equal(written["pi-wallet"], undefined);
    assert.equal(statSync(mcp).mode & 0o777, 0o600);

    writeFileSync(mcp, "{not json");
    const { stderr } = py(dir, `live.PROJECT_MCP = Path(${JSON.stringify(mcp)}); live.write_mcp(); print("null")`);
    assert.match(stderr, /backed up .*mcp\.json/);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(mcp, "utf8")).mcpServers), []);
});

test("make demo installs with the selected Node and starts the locked Pi from home unless overridden", () => {
    const cwd = join(LIVE, "../../../..");
    const env = { ...process.env };
    delete env.PI;
    const dryRun = (...args: string[]) => {
        const result = spawnSync("make", ["-Bn", "demo", "ZKAPI=0", ...args], {
            cwd,
            encoding: "utf8",
            env,
        });
        assert.equal(result.status, 0, result.stderr);
        return result.stdout;
    };
    const normal = dryRun();
    assert.match(normal, /with-node22\.sh" sh -c '[\s\S]*?ci --include=dev/);
    assert.ok(normal.includes('cd "$HOME"'));
    assert.ok(normal.includes(`"${join(cwd, "node_modules/.bin/pi")}"`));
    assert.ok(dryRun("PI=./another pi").includes(`"${cwd}/./another pi"`));
    assert.ok(dryRun("PI=pi-custom").includes('"pi-custom"'));
});

/** A fake ~/.pi with `files` (path -> content) under it; returns its path. */
function piHome(files: Record<string, string>): string {
    const home = walletDir();
    for (const [path, text] of Object.entries(files)) {
        mkdirSync(join(home, path, ".."), { recursive: true });
        writeFileSync(join(home, path), text);
    }
    return home;
}

function migrate(home: string): { moves: string[]; stderr: string } {
    const script = `
import json, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(LIVE)})
import live
home = Path(${JSON.stringify(home)})
p = live.live_paths(home / "wallet", home / "wallet" / "signer")
try:
    print(json.dumps(live.migrate_legacy(home, p)))
except live.DemoError as error:
    print(json.dumps({"error": str(error)}))
`;
    const run = spawnSync("python3", ["-c", script], { encoding: "utf8" });
    if (run.status !== 0) throw new Error(`migrate failed (${run.status}):\n${run.stdout}${run.stderr}`);
    const value = JSON.parse(run.stdout.trim().split("\n").at(-1)!);
    if (!Array.isArray(value)) throw new Error(value.error);
    return { moves: value, stderr: run.stderr };
}

test("one directory: the Sepolia demo dirs become ~/.pi/wallet; an older wallet there is archived, nothing deleted", () => {
    const home = piHome({
        "wallet/keystore.json": "older wallet",
        "wallet/wallets.json": "older accounts",
        "wallet/approval.json": "running Pi bridge",
        "wallet-signer/signer.db": "older signer",
        "wallet-sepolia/keystore.json": "demo wallet",
        "wallet-sepolia/policy.json": "demo policy",
        "wallet-signer-sepolia/signer.db": "demo signer",
        "wallet-signer-sepolia/railgun-db/000001.log": "railgun",
    });
    const { moves } = migrate(home);
    assert.ok(moves.length >= 6);
    assert.deepEqual(readdirSync(home).sort(), ["wallet"], "exactly one wallet directory is left in ~/.pi");
    const read = (path: string) => readFileSync(join(home, path), "utf8");
    assert.equal(read("wallet/keystore.json"), "demo wallet");
    assert.equal(read("wallet/policy.json"), "demo policy");
    assert.equal(read("wallet/signer/signer.db"), "demo signer");
    assert.equal(read("wallet/signer/railgun-db/000001.log"), "railgun");
    assert.equal(read("wallet/approval.json"), "running Pi bridge", "the running Pi's bridge file stays put");
    const [stamp] = readdirSync(join(home, "wallet", "legacy"));
    assert.equal(read(`wallet/legacy/${stamp}/wallet/keystore.json`), "older wallet");
    assert.equal(read(`wallet/legacy/${stamp}/wallet/wallets.json`), "older accounts");
    assert.equal(read(`wallet/legacy/${stamp}/wallet-signer/signer.db`), "older signer");
    assert.deepEqual(migrate(home).moves, [], "a second run has nothing to do");
});

test("one directory: without a Sepolia demo dir, ~/.pi/wallet-signer belongs to ~/.pi/wallet and moves into it", () => {
    const home = piHome({ "wallet/keystore.json": "my wallet", "wallet-signer/signer.db": "my signer" });
    migrate(home);
    assert.deepEqual(readdirSync(home), ["wallet"]);
    assert.equal(readFileSync(join(home, "wallet", "keystore.json"), "utf8"), "my wallet");
    assert.equal(readFileSync(join(home, "wallet", "signer", "signer.db"), "utf8"), "my signer");
    assert.ok(!existsSync(join(home, "wallet", "legacy")));
});

test("one directory: nothing to migrate is a no-op; a running wallet server blocks the move", () => {
    const empty = piHome({ "wallet/keystore.json": "w" });
    assert.deepEqual(migrate(empty).moves, []);

    const busy = piHome({
        "wallet-sepolia/keystore.json": "demo wallet",
        // This test process is alive and is not the Python process.
        "wallet-signer-sepolia/wallet.lock": JSON.stringify({ pid: process.pid, command: "mcp" }),
    });
    assert.throws(() => migrate(busy), /is open in pid .*Quit it/);
    assert.ok(existsSync(join(busy, "wallet-sepolia", "keystore.json")), "nothing moved");
    assert.ok(!existsSync(join(busy, "wallet")));
});

test("env file points Pi's approval bridge into the wallet directory", () => {
    const dir = walletDir();
    const { value } = py(
        dir,
        `print(json.dumps(live.env_values(p, "https://rpc.example/key", False, "127.0.0.1:9050")))`,
    );
    assert.equal(value.WALLET_APPROVAL_BRIDGE, join(dir, "approval.json"));
    assert.equal(value.WALLET_SIGNER_DIR, join(dir, "signer"));
});

test("setup RPC calls go through Tor (SOCKS5h, remote DNS) and fail closed without it", () => {
    const { value } = py(
        walletDir(),
        `
import socket, threading, http.server

# A JSON-RPC node on loopback, reachable only through the fake proxy below.
class Rpc(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        out = json.dumps({"jsonrpc": "2.0", "id": 1, "result": "0xaa36a7" if body["method"] == "eth_chainId" else "0x10"}).encode()
        self.send_response(200); self.send_header("content-length", str(len(out))); self.end_headers(); self.wfile.write(out)
    def log_message(self, *args): pass
node = http.server.HTTPServer(("127.0.0.1", 0), Rpc)
threading.Thread(target=node.serve_forever, daemon=True).start()

asked = []
proxy = socket.socket(); proxy.bind(("127.0.0.1", 0)); proxy.listen(4)
def serve():
    while True:
        client, _ = proxy.accept()
        def handle(client=client):
            assert client.recv(3) == b"\\x05\\x01\\x00"; client.sendall(b"\\x05\\x00")
            head = client.recv(5); name = client.recv(head[4]); port = int.from_bytes(client.recv(2), "big")
            asked.append([head[3], name.decode(), port])
            upstream = socket.create_connection(node.server_address)
            client.sendall(b"\\x05\\x00\\x00\\x01" + bytes(4) + b"\\x00\\x00")
            def pump(a, b):
                while (chunk := a.recv(65536)): b.sendall(chunk)
                b.shutdown(socket.SHUT_WR)
            threading.Thread(target=pump, args=(upstream, client), daemon=True).start()
            pump(client, upstream)
        threading.Thread(target=handle, daemon=True).start()
threading.Thread(target=serve, daemon=True).start()
socks = "127.0.0.1:%d" % proxy.getsockname()[1]

chain = live.rpc_call("http://rpc.example.invalid:8545/v2/key?x=1", "eth_chainId", socks=socks)
eth, usdc = live.balances("http://rpc.example.invalid:8545/", "0x" + "11" * 20, socks)

dead = socket.socket(); dead.bind(("127.0.0.1", 0)); dead_port = dead.getsockname()[1]; dead.close()
try:
    live.rpc_call("http://rpc.example.invalid:8545/", "eth_chainId", socks="127.0.0.1:%d" % dead_port)
    failed = None
except live.DemoError as error:
    failed = str(error)
print(json.dumps({"chain": chain, "eth": eth, "usdc": usdc, "asked": asked, "failed": failed}))
`,
    );
    assert.equal(value.chain, "0xaa36a7");
    assert.deepEqual(
        [value.eth, value.usdc],
        [16, 16],
        "the balance lookup (which names the address) goes through Tor too",
    );
    // ATYP 3 = domain name: the proxy (Tor) resolves it, no local DNS lookup leaks the RPC host.
    assert.deepEqual(value.asked[0], [3, "rpc.example.invalid", 8545]);
    assert.equal(value.asked.length, 3);
    assert.match(
        value.failed,
        /through Tor.*not reachable/,
        "a dead Tor proxy fails closed, never falls back to direct",
    );
});

test("wallet secrets are never written to plaintext files by setup", () => {
    const dir = walletDir();
    const { value } = py(
        dir,
        `
values = live.env_values(p, "https://rpc.example/key", True, "127.0.0.1:9050")
live.write_env(p, values)
print(json.dumps({"values": values, "files": sorted(x.name for x in p["wallet"].iterdir())}))
`,
    );
    for (const key of ["WALLET_PASSWORD_FILE", "WALLET_SIGNER_PASSPHRASE_FILE", "WALLET_SIGNER_DEMO"]) {
        assert.equal(value.values[key], undefined, `${key} is not set`);
    }
    assert.deepEqual(value.files, ["env.sh"], "setup writes no password or passphrase file");
    const text = readFileSync(join(dir, "env.sh"), "utf8");
    assert.match(
        text,
        /^unset .*WALLET_PASSWORD_FILE WALLET_SIGNER_PASSPHRASE_FILE WALLET_SIGNER_DEMO/m,
        "a shell that sourced an older env forgets them",
    );
    const live = readFileSync(join(LIVE, "live.py"), "utf8");
    assert.doesNotMatch(live, /password\s*=\s*secrets\./, "live.py does not generate the wallet password");
    assert.match(
        live,
        /token\s*=\s*secrets\.token_hex\(16\)[\s\S]{0,200}WALLET_PASSWORD_TOKEN/,
        "the only generated secret is the one-use handoff token",
    );
    const wallet = readFileSync(join(LIVE, "wallet.ts"), "utf8");
    assert.doesNotMatch(wallet, /RECOVERY-PHRASE\.txt/, "wallet.ts never creates a plaintext phrase file");
    assert.doesNotMatch(wallet, /writeFileSync/, "wallet.ts does not write any decrypted secret");
});

test("a wallet whose password Pi generated is moved aside (nothing deleted); a user-password wallet is kept", () => {
    const dir = walletDir();
    const files: Record<string, string> = {
        password: "a".repeat(48),
        "signer.passphrase": "b".repeat(48),
        "keystore.json": "old keystore",
        "keystore.json.replaced-1": "older keystore",
        "wallets.json": "old accounts",
        "imported/0xA.json": "old key",
        "RECOVERY-PHRASE.txt": "old phrase",
        "signer/signer.db": "old signer",
        "policy.json": "policy",
        "policy.key": "policy key",
        "contacts.json": "[]",
        "networks.json": "{}",
    };
    for (const [name, text] of Object.entries(files)) {
        mkdirSync(join(dir, name, ".."), { recursive: true });
        writeFileSync(join(dir, name), text);
    }
    const { value } = py(dir, `print(json.dumps(live.retire_generated_password(p)))`);
    assert.equal(value.length, 8);
    const left = readdirSync(dir).sort();
    assert.deepEqual(left, ["contacts.json", "legacy", "networks.json", "policy.json", "policy.key"]);
    const [stamp] = readdirSync(join(dir, "legacy"));
    const archived = (name: string) => readFileSync(join(dir, "legacy", stamp!, name), "utf8");
    assert.equal(archived("password"), "a".repeat(48));
    assert.equal(archived("keystore.json"), "old keystore");
    assert.equal(archived("keystore.json.replaced-1"), "older keystore");
    assert.equal(archived("imported/0xA.json"), "old key");
    assert.equal(archived("signer/signer.db"), "old signer");
    assert.equal(archived("RECOVERY-PHRASE.txt"), "old phrase");

    // A wallet under the user's own password has no password file: untouched.
    writeFileSync(join(dir, "keystore.json"), "user keystore");
    assert.deepEqual(py(dir, `print(json.dumps(live.retire_generated_password(p)))`).value, []);
    assert.equal(readFileSync(join(dir, "keystore.json"), "utf8"), "user keystore");
});

test("make demo asks for the password on a terminal and refuses to run without one", () => {
    const dir = walletDir();
    assert.throws(() => py(dir, `live.ask_password(p)`), /needs a terminal: it asks you for your wallet password/);
});
