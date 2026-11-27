/**
 * The demo's Python setup helpers (wallet/scripts/devnet/devnet_lib), driven
 * offline: port availability, process liveness and seller spawning are all
 * mocked, the project MCP file is a temporary path, and no Anvil, seller or
 * real .pi/ file is touched.
 *
 *   #6  seller port fallback wraps around the documented 4021-4120 range
 *   #11 setup restarts sellers whose port preference or price changed
 *   #15 setup/reset change only the pi-wallet MCP entry
 *   #16 sellers are on disk before the fallible delegation step
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const DEVNET = fileURLToPath(new URL("../../scripts/devnet", import.meta.url));
const dirs: string[] = [];
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "devnet-lib-"));
  dirs.push(dir);
  return dir;
}

/** Run a Python snippet with devnet_lib importable; it prints one JSON line last. */
function py(body: string, env: Record<string, string> = {}): any {
  const script = `import json, os, sys\nsys.path.insert(0, ${JSON.stringify(DEVNET)})\n${body}`;
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(X402_|DEMO_)/.test(key)),
  ) as Record<string, string>;
  const run = spawnSync("python3", ["-c", script], { encoding: "utf8", env: { ...clean, ...env } });
  if (run.status !== 0) throw new Error(`python failed (${run.status}):\n${run.stdout}${run.stderr}`);
  const lines = run.stdout.trim().split("\n");
  return JSON.parse(lines.at(-1)!);
}

// ---------------------------------------------------------------- #6

const PORTS = `
from devnet_lib import contracts as c
def use_ports(free):
    c._port_free = lambda port: port in free
`;

test("a busy preference at the top of the range falls back to a free lower port (#6)", () => {
  const out = py(`${PORTS}
use_ports({4021})
print(json.dumps({"top": c._free_port(4120)}))
`);
  assert.equal(out.top, 4021);
});

test("a preference above the range scans the whole documented range (#6)", () => {
  const out = py(`${PORTS}
use_ports({4050})
print(json.dumps({"above": c._free_port(5000), "below": c._free_port(80)}))
`);
  assert.deepEqual(out, { above: 4050, below: 4050 });
});

test("the scan starts at the preference before wrapping (#6)", () => {
  const out = py(`${PORTS}
use_ports({4030, 4100})
print(json.dumps({"from_4050": c._free_port(4050), "from_4021": c._free_port(4021)}))
`);
  assert.deepEqual(out, { from_4050: 4100, from_4021: 4030 });
});

test("exhaustion is reported only when every documented port is taken (#6)", () => {
  const out = py(`${PORTS}
use_ports(set())
try:
    c._free_port(4120)
    print(json.dumps({"raised": False}))
except c.DemoError as error:
    print(json.dumps({"raised": True, "message": str(error)}))
`);
  assert.equal(out.raised, true);
  assert.match(out.message, /4021-4120/);
});

// ---------------------------------------------------------------- #11

const SELLERS = `
from devnet_lib import contracts as c
MANIFEST = [
    {"name": "weather", "path": "/weather", "port": 4021, "price": {"env": "X402_PRICE_WEATHER", "default": "10000"}},
    {"name": "blogs", "path": "/blogs", "port": 4022, "price": {"env": "X402_PRICE_BLOGS", "default": "10000"}},
]
c.x402_manifest = lambda: MANIFEST
c.rpc_url = lambda: "http://127.0.0.1:8545"
c._is_our_seller = lambda pid: pid is not None
listening = set()
c._healthy = lambda port: port in listening
c._port_free = lambda port: port not in listening
killed = []
c._kill_seller = lambda pid: killed.append(pid)
spawned = []
class FakeProcess:
    next_pid = 5000
    def __init__(self, args, env=None, **_):
        FakeProcess.next_pid += 1
        self.pid = FakeProcess.next_pid
        self.returncode = None
        spawned.append({"pid": self.pid, "port": int(env["X402_PORT"]), "endpoint": env["X402_ENDPOINT"],
                        "price": env.get("X402_PRICE_" + env["X402_ENDPOINT"].upper())})
        listening.add(int(env["X402_PORT"]))
    def poll(self):
        return None
    def kill(self):
        pass
c.subprocess.Popen = FakeProcess
import tempfile, pathlib
LOG = pathlib.Path(tempfile.mkdtemp()) / "x402.log"
CONTRACTS = {"usdc": "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238"}
def setup(state):
    result = c.ensure_x402(state, CONTRACTS, LOG)
    state["x402"] = result
    return result
`;

test("unchanged settings reuse the running sellers (#11)", () => {
  const out = py(`${SELLERS}
state = {}
first = setup(state)
spawned_first = len(spawned)
second = setup(state)
print(json.dumps({"spawned_first": spawned_first, "spawned_total": len(spawned), "same": first == second, "killed": killed}))
`);
  assert.equal(out.spawned_first, 2);
  assert.equal(out.spawned_total, 2, "no new sellers on a repeated setup");
  assert.equal(out.same, true);
});

test("a changed port preference restarts the sellers on the new port (#11)", () => {
  const out = py(`${SELLERS}
state = {}
setup(state)
old_pids = [e["pid"] for e in state["x402"]["endpoints"]]
os.environ["X402_PORT_WEATHER"] = "4099"
listening.clear()  # the stopped sellers free their ports
result = setup(state)
weather = next(e for e in result["endpoints"] if e["name"] == "weather")
print(json.dumps({"killed": [pid for pid in killed if pid is not None], "old": old_pids, "url": weather["url"], "port": weather["port"], "spawned": len(spawned)}))
`);
  assert.equal(out.spawned, 4, "both sellers restarted");
  assert.deepEqual(out.killed, out.old, "the old sellers were stopped");
  assert.equal(out.port, 4099);
  assert.equal(out.url, "http://127.0.0.1:4099/");
});

test("a changed price restarts the seller with the new price in force, and it is recorded (#11)", () => {
  const out = py(`${SELLERS}
state = {}
setup(state)
os.environ["X402_PRICE_BLOGS"] = "25000"
listening.clear()
result = setup(state)
blogs = next(e for e in result["endpoints"] if e["name"] == "blogs")
latest = next(s for s in reversed(spawned) if s["endpoint"] == "blogs")
print(json.dumps({"spawned": len(spawned), "recorded": blogs["price"], "child_env": latest["price"], "human": c.format_price(blogs["price"])}))
`);
  assert.equal(out.spawned, 4);
  assert.equal(out.recorded, "25000");
  assert.equal(out.child_env, "25000", "the seller process got the override");
  assert.equal(out.human, "0.025 USDC");
});

test("a fallen-back port is still reused while the preference is unchanged (#11)", () => {
  const out = py(`${SELLERS}
listening.add(4021)  # someone else holds the weather default
state = {}
setup(state)
weather = next(e for e in state["x402"]["endpoints"] if e["name"] == "weather")
before = len(spawned)
setup(state)
print(json.dumps({"port": weather["port"], "respawned": len(spawned) - before}))
`);
  assert.notEqual(out.port, 4021);
  assert.equal(out.respawned, 0);
});

test("state from before this fix (no recorded price/port) is restarted once, then reused (#11)", () => {
  const out = py(`${SELLERS}
listening.update({4021, 4022})
state = {"x402": {"usdc": CONTRACTS["usdc"], "rpc_url": "http://127.0.0.1:8545", "endpoints": [
    {"name": "weather", "port": 4021, "pid": 11, "url": "http://127.0.0.1:4021/"},
    {"name": "blogs", "port": 4022, "pid": 12, "url": "http://127.0.0.1:4022/"}], "pids": [11, 12]}}
c.stop_x402 = (lambda real: (lambda st: (listening.clear(), real(st))))(c.stop_x402)
setup(state)
first = len(spawned)
setup(state)
print(json.dumps({"first": first, "after": len(spawned), "killed": killed}))
`);
  assert.equal(out.first, 2);
  assert.equal(out.after, 2);
  assert.deepEqual(out.killed, [11, 12]);
});

// ---------------------------------------------------------------- #15

function mcpRun(dir: string, body: string): any {
  return py(`
import pathlib
from devnet_lib import mcp
mcp.PROJECT_MCP = pathlib.Path(${JSON.stringify(join(dir, ".pi", "mcp.json"))})
mcp.mcp_entry = lambda p: {"command": "node", "args": ["server.ts"], "env": {}}
P = {"mcp": pathlib.Path(${JSON.stringify(join(dir, "generated-mcp.json"))})}
def read():
    return json.loads(mcp.PROJECT_MCP.read_text()) if mcp.PROJECT_MCP.exists() else None
${body}
`);
}

test("setup keeps unrelated top-level keys and servers; reset removes only pi-wallet (#15)", () => {
  const dir = tempDir();
  const out = mcpRun(dir, `
mcp.PROJECT_MCP.parent.mkdir(parents=True)
mcp.PROJECT_MCP.write_text(json.dumps({"settings": {"theme": "dark"}, "mcpServers": {"other": {"command": "x"}}}))
mcp.ensure_mcp(P)
after_setup = read()
mcp.remove_mcp_entry()
after_reset = read()
print(json.dumps({"setup": after_setup, "reset": after_reset}))
`);
  assert.deepEqual(out.setup.settings, { theme: "dark" });
  assert.deepEqual(Object.keys(out.setup.mcpServers).sort(), ["other", "pi-wallet"]);
  assert.deepEqual(out.reset, { settings: { theme: "dark" }, mcpServers: { other: { command: "x" } } });
});

test("reset keeps the file when pi-wallet was the only server but other content remains (#15)", () => {
  const dir = tempDir();
  const out = mcpRun(dir, `
mcp.PROJECT_MCP.parent.mkdir(parents=True)
mcp.PROJECT_MCP.write_text(json.dumps({"settings": {"a": 1}}))
mcp.ensure_mcp(P)
mcp.remove_mcp_entry()
print(json.dumps({"exists": mcp.PROJECT_MCP.exists(), "content": read()}))
`);
  assert.equal(out.exists, true);
  assert.deepEqual(out.content, { settings: { a: 1 } });
});

test("a file holding only the generated entry is removed on reset (#15)", () => {
  const dir = tempDir();
  const out = mcpRun(dir, `
mcp.ensure_mcp(P)
created = read()
mcp.remove_mcp_entry()
print(json.dumps({"created": created, "exists": mcp.PROJECT_MCP.exists()}))
`);
  assert.deepEqual(Object.keys(out.created), ["mcpServers"]);
  assert.equal(out.exists, false);
});

test("reset leaves a file without a pi-wallet entry untouched (#15)", () => {
  const dir = tempDir();
  const out = mcpRun(dir, `
mcp.PROJECT_MCP.parent.mkdir(parents=True)
original = '{"mcpServers": {"other": {"command": "x"}}, "z": [1, 2]}'
mcp.PROJECT_MCP.write_text(original)
mcp.remove_mcp_entry()
print(json.dumps({"same": mcp.PROJECT_MCP.read_text() == original}))
`);
  assert.equal(out.same, true);
});

// ---------------------------------------------------------------- #16

test("sellers started before a failed delegation are on disk, stoppable, and reused on retry (#16)", () => {
  const dir = tempDir();
  const out = py(
    `${SELLERS}
from devnet_lib import cli
from devnet_lib.common import paths, read_state

cli.require_tools = lambda: None
cli.shielded_mode = lambda: None
cli.tor_enabled = lambda: False
# Like the real ensure_anvil: carry the saved state forward (external Anvil).
cli.ensure_anvil = lambda p: ({**(read_state(p) or {}), "anvil_pid": None, "anvil_managed": False}, False)
cli.ensure_contracts = lambda state: (dict(CONTRACTS, router="0xR"), False)
cli.seed = lambda contracts: None
cli.ensure_v3_market = lambda state, contracts: {"router": "0xV3"}
cli.ensure_x402 = c.ensure_x402
def failing_delegation(state):
    raise c.DemoError("injected delegation failure")
cli.ensure_delegation = failing_delegation

try:
    cli.cmd_start(None)
    failed = False
except c.DemoError:
    failed = True
p = paths()
persisted = read_state(p)
recorded = sorted(e["pid"] for e in persisted["x402"]["endpoints"])
started = sorted(s["pid"] for s in spawned)

# Retry: the recorded sellers are ours and healthy, so no second pair starts.
try:
    cli.cmd_start(None)
except c.DemoError:
    pass
respawned = len(spawned) - len(started)

# Stop: demo-stop finds and signals exactly the recorded sellers.
cli.stop_dev_poi = lambda state: None
cli.stop_tor = lambda path: None
cli.cmd_stop(None)
print(json.dumps({"failed": failed, "recorded": recorded, "started": started,
                  "respawned": respawned, "killed": sorted(pid for pid in killed if pid is not None),
                  "after_stop": "x402" in (read_state(p) or {})}))
`,
    { DEMO_DIR: dir },
  );
  assert.equal(out.failed, true);
  assert.deepEqual(out.recorded, out.started, "every started seller's pid is in the state file");
  assert.equal(out.respawned, 0, "the retry reused them instead of starting another pair");
  assert.deepEqual(out.killed, out.started, "demo-stop signalled exactly those sellers");
  assert.equal(out.after_stop, false);
});
