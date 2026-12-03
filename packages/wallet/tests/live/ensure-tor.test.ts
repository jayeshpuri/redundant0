/**
 * make demo's Tor step (packages/wallet/scripts/ensure-tor.sh): a running Tor is
 * used as it is; otherwise the user chooses Tor (set up now) or no Tor (saved
 * as /tor off, the same switch as Pi's, and zkAPI is skipped). Offline: the
 * wiring, the saved choice and the non-interactive paths; starting a real tor
 * needs tor and is not run here.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    statSync,
    symlinkSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const ROOT = new URL("../../../../", import.meta.url).pathname;
const SCRIPT = join(ROOT, "packages", "wallet", "scripts", "ensure-tor.sh");
const dirs: string[] = [];
after(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** A wallet dir and a runner whose PATH has only basic tools: no tor, npx, apt-get, systemctl, sudo or terminal. */
function walletDir() {
    const dir = mkdtempSync(join(tmpdir(), "ensure-tor-"));
    dirs.push(dir);
    const bin = join(dir, "bin");
    mkdirSync(bin);
    for (const tool of ["python3", "mkdir", "chmod", "mv", "dirname", "grep", "cat", "seq", "sleep"]) {
        const from = ["/usr/bin", "/bin"].map((d) => join(d, tool)).find((path) => existsSync(path));
        if (from) symlinkSync(from, join(bin, tool));
    }
    const run = (env: Record<string, string> = {}) =>
        spawnSync("/bin/bash", [SCRIPT], {
            encoding: "utf8",
            env: {
                PATH: bin,
                HOME: dir,
                DEMO_WALLET_DIR: dir,
                WALLET_SIGNER_TOR_SOCKS: "127.0.0.1:1",
                ...env,
            },
            stdio: ["ignore", "pipe", "pipe"],
        });
    const pref = () => JSON.parse(readFileSync(join(dir, "tor.json"), "utf8")) as { version: number; enabled: boolean };
    return { dir, run, pref };
}

test("make demo asks about Tor first; zkAPI steps are skipped when Tor is off", () => {
    const makefile = readFileSync(join(ROOT, "Makefile"), "utf8");
    const recipe = makefile.slice(makefile.indexOf("\ndemo: setup\n"));
    const tor = recipe.indexOf("ensure-tor.sh");
    assert.ok(tor > 0, "make demo runs ensure-tor.sh");
    assert.ok(tor < recipe.indexOf("join.mjs --ask"), "before the zkAPI setup (it reaches the operator through Tor)");
    assert.ok(tor < recipe.indexOf("$(DEMO_SETUP)"), "before the wallet setup");
    assert.match(recipe.slice(0, tor + 20), /TOR="\$\(TOR\)"/, "TOR=0/1 is passed through");
    assert.match(recipe, /if \$\(TOR_OFF\); then echo "zkAPI: skipped/, "no zkAPI offer without Tor");
    assert.match(recipe, /if ! \$\(TOR_OFF\); then \{ test -f/, "no clientd start without Tor");
    assert.match(
        makefile,
        /\$\(ZKAPI_CLIENT_READY\) && ! \$\(TOR_OFF\) && [^;]*; then export DECISION_HOOK_VIA_ZKAPI=1/,
    );
    const live = readFileSync(join(ROOT, "packages", "wallet", "scripts", "live", "live.py"), "utf8");
    assert.match(live, /zkapi_mcp_entry\(zkapi_home\) if zkapi_home and tor else None/, "no zkapi tools in Pi");
});

test("TOR=0: continue without Tor, saved as /tor off (0600, the format Pi writes)", () => {
    const { dir, run, pref } = walletDir();
    const out = run({ TOR: "0" });
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /continuing WITHOUT Tor/);
    assert.match(out.stdout, /zkAPI is skipped/);
    assert.deepEqual(pref(), { version: 1, enabled: false });
    assert.equal(statSync(join(dir, "tor.json")).mode & 0o777, 0o600);
});

test("a saved /tor off: no Tor and no question on later runs", () => {
    const { dir, run } = walletDir();
    writeFileSync(join(dir, "tor.json"), JSON.stringify({ version: 1, enabled: false }));
    chmodSync(join(dir, "tor.json"), 0o600);
    const out = run();
    assert.equal(out.status, 0, out.stderr);
    assert.match(out.stdout, /Tor is off \(your saved choice\)/);
    assert.doesNotMatch(out.stdout, /Choose/);
});

test("TOR=1 turns a saved /tor off back on, then sets Tor up (here: not installed, so it says how)", () => {
    const { dir, run, pref } = walletDir();
    writeFileSync(join(dir, "tor.json"), JSON.stringify({ version: 1, enabled: false }));
    chmodSync(join(dir, "tor.json"), 0o600);
    const out = run({ TOR: "1" });
    assert.deepEqual(pref(), { version: 1, enabled: true });
    assert.match(out.stdout, /Tor turned back on/);
    assert.equal(out.status, 1, "no tor on this PATH and no terminal to install it in");
    assert.match(out.stdout, /Tor is not installed[\s\S]*make demo TOR=0/);
});

test("no Tor, no saved choice and no terminal: fail with both options, save nothing", () => {
    const { dir, run } = walletDir();
    const out = run();
    assert.equal(out.status, 1);
    assert.match(out.stdout, /make demo TOR=1 \(set Tor up\) or make demo TOR=0 \(continue without Tor\)/);
    assert.equal(existsSync(join(dir, "tor.json")), false, "no choice is made for the user");
});

test("a TOR value other than 1 or 0 is refused", () => {
    const { run } = walletDir();
    const out = run({ TOR: "maybe" });
    assert.equal(out.status, 2);
    assert.match(out.stdout, /TOR must be 1 \(use Tor\) or 0 \(no Tor\)/);
});
