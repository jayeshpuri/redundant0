/**
 * `make demo` (zkAPI on by default; plan Z8): live.py adds Pi's `zkapi` MCP
 * entry only once the client is built and configured, and `make demo ZKAPI=0`
 * removes it again. Offline: live.py is imported, not run.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { zkapiMcpEntry } from "../src/mcp-server.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
const LIVE = join(REPO, "packages", "wallet", "scripts", "live");
const dirs: string[] = [];
after(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function py(body: string): unknown {
    const script = `
import json, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(LIVE)})
import live
${body}
`;
    const run = spawnSync("python3", ["-c", script], { encoding: "utf8" });
    if (run.status !== 0) throw new Error(`live.py failed (${run.status}):\n${run.stdout}${run.stderr}`);
    return JSON.parse(run.stdout.trim().split("\n").at(-1) ?? "null");
}

function zkapiHome(configured: boolean): string {
    const home = mkdtempSync(join(tmpdir(), "zkapi-live-"));
    dirs.push(home);
    mkdirSync(join(home, "bin"), { recursive: true });
    mkdirSync(join(home, "client"), { recursive: true });
    if (configured) {
        // A stand-in client: prints a status like `withdraw --allow-expensive-gas=false`.
        writeFileSync(
            join(home, "bin", "zkapi-clientd"),
            "#!/bin/sh\necho 'Sepolia withdrawal'\necho 'Private balance: 0.0042 ETH'\n",
        );
        chmodSync(join(home, "bin", "zkapi-clientd"), 0o700);
        writeFileSync(join(home, "client", "config.json"), "{}");
        // Written by make zkapi-client-config when the setup finished.
        writeFileSync(join(home, "client-setup-complete"), "");
    }
    return home;
}

test("the zkapi MCP entry points at our client's stdio adapter with an 11-minute timeout", () => {
    const home = zkapiHome(true);
    const entry = py(`print(json.dumps(live.zkapi_mcp_entry(Path(${JSON.stringify(home)}))))`);
    assert.deepEqual(entry, {
        command: join(home, "bin", "zkapi-clientd"),
        args: ["--config-dir", join(home, "client"), "mcp"],
        timeout: 660,
    });
    assert.equal(py(`print(json.dumps(live.zkapi_mcp_entry(Path(${JSON.stringify(zkapiHome(false))}))))`), null);

    // A setup that stopped half-way (config.json, no marker, no password) gives Pi no zkapi tools.
    const half = zkapiHome(true);
    rmSync(join(half, "client-setup-complete"));
    assert.equal(py(`print(json.dumps(live.zkapi_mcp_entry(Path(${JSON.stringify(half)}))))`), null);
    // A client set up before the marker existed has its saved Sepolia password.
    writeFileSync(join(half, "client", "sepolia-password"), "x".repeat(20));
    assert.notEqual(py(`print(json.dumps(live.zkapi_mcp_entry(Path(${JSON.stringify(half)}))))`), null);
});

test("the zkapi entry reaches Pi through PI_ZKAPI_MCP in env.sh, which the extension parses back", () => {
    const home = zkapiHome(true);
    const env = py(
        `print(json.dumps(live.zkapi_mcp_env(live.zkapi_mcp_entry(Path(${JSON.stringify(home)})))))`,
    ) as Record<string, string>;
    const entry = zkapiMcpEntry(env);
    assert.deepEqual(entry, {
        command: join(home, "bin", "zkapi-clientd"),
        args: ["--config-dir", join(home, "client"), "mcp"],
        timeout: 660,
    });
    assert.equal((entry as Record<string, unknown>).env, undefined, "no wallet env reaches the zkapi adapter");
    // No client (or ZKAPI=0, no Tor): nothing is exported, and write_env unsets a stale value.
    assert.deepEqual(py(`print(json.dumps(live.zkapi_mcp_env(None)))`), {});
    assert.equal(py(`print(json.dumps("PI_ZKAPI_MCP" in live.OPTIONAL_VARS))`), true);
});

test("write_mcp drops the zkapi and pi-wallet entries older setups wrote, keeping other servers", () => {
    const home = zkapiHome(true);
    const mcp = join(home, "mcp.json");
    writeFileSync(
        mcp,
        JSON.stringify({ mcpServers: { other: { command: "x" }, zkapi: { command: "old" }, "pi-wallet": { command: "old" } } }),
    );
    py(`live.PROJECT_MCP = Path(${JSON.stringify(mcp)}); live.write_mcp(); print("null")`);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(mcp, "utf8")).mcpServers), ["other"]);
});

test("the banner line reports the note balance, or what is missing; an empty note is not a dead end", () => {
    const summary = (home: string, balance: string | null) =>
        String(
            py(
                `print(json.dumps(live.zkapi_summary(Path(${JSON.stringify(home)}), ${balance === null ? "None" : JSON.stringify(balance)})))`,
            ),
        );
    const home = zkapiHome(true);
    assert.match(summary(home, null), /not set up on this machine \(make demo offers it/);
    // A machine that joined the cloud operator has remote.json, not deployment.json.
    mkdirSync(join(home, "operator"), { recursive: true });
    writeFileSync(join(home, "operator", "remote.json"), "{}");
    // The balance comes from the client's read-only status (the stand-in prints 0.0042).
    assert.equal(py(`print(json.dumps(live.zkapi_note_balance(Path(${JSON.stringify(home)}))))`), "0.0042");
    assert.match(summary(home, "0.0042"), /note balance 0\.0042 ETH; session budget \$1/);
    assert.match(summary(home, "0.000000000"), /note not funded yet: in Pi run \/zkapi fund 0\.005/);
    assert.match(summary(home, null), /note balance unknown/);
    const bare = zkapiHome(false);
    mkdirSync(join(bare, "operator"), { recursive: true });
    writeFileSync(join(bare, "operator", "deployment.json"), "{}");
    assert.match(summary(bare, null), /client setup not finished/);
});

test("make demo has zkAPI on by default, reaches live.py and starts the operator first", () => {
    const makefile = readFileSync(join(REPO, "Makefile"), "utf8");
    assert.match(makefile, /\$\(if \$\(filter 1,\$\(ZKAPI\)\),--zkapi --zkapi-home "\$\(ZKAPI_HOME\)"\)/);
    assert.match(makefile, /^ZKAPI \?= 1$/m, "on by default; ZKAPI=0 turns it off");
    assert.match(makefile, /zkapi\/scripts\/operator\.mjs up/);
    // A local deployment or a cloud operator (remote.json) starts it; without
    // either the demo goes on without zkAPI.
    assert.match(
        makefile,
        /\{ test -f "\$\(ZKAPI_HOME\)\/operator\/trusted\.json" \|\| test -f "\$\(ZKAPI_HOME\)\/operator\/remote\.json"; \} && .*operator\.mjs up .*\|\| echo "zkAPI: operator not deployed/,
    );
    // Decision Hook switches to zkAPI only when a client profile exists.
    // Only a finished client setup routes Decision Hook through zkAPI (not a half-finished one).
    // ...and only while Tor is on (zkAPI only works over Tor).
    // ...and only when the note can pay (an empty note would fail every check).
    assert.match(
        makefile,
        /if \$\(ZKAPI_CLIENT_READY\) && ! \$\(TOR_OFF\) && \[ "\$\$\{ZKAPI_NOTE_FUNDED:-0\}" = 1 \]; then export DECISION_HOOK_VIA_ZKAPI=1/,
    );
    assert.match(makefile, /^ZKAPI_CLIENT_READY = .*client\/config\.json.*client-setup-complete.*sepolia-password/m);
});

test("make demo: ZKAPI=0 and DECISION_HOOK_ZKAPI=0 turn zkAPI and Decision Hook-through-zkAPI off", () => {
    const dry = (...vars: string[]) => {
        const result = spawnSync("make", ["-n", "demo", ...vars], { cwd: REPO, encoding: "utf8" });
        return `${result.stdout}`;
    };
    const plain = dry();
    assert.match(plain, /--zkapi --zkapi-home/);
    assert.match(plain, /export DECISION_HOOK_VIA_ZKAPI=1/);
    assert.match(
        plain,
        /join\.mjs --ask \|\| echo "zkAPI: setup did not finish/,
        "make demo offers the zkAPI setup and never fails on it",
    );
    const off = dry("ZKAPI=0");
    assert.doesNotMatch(off, /--zkapi|operator\.mjs up|DECISION_HOOK_VIA_ZKAPI|join\.mjs/);
    const decisionHookOff = dry("DECISION_HOOK_ZKAPI=0");
    assert.match(decisionHookOff, /--zkapi --zkapi-home/);
    assert.doesNotMatch(decisionHookOff, /DECISION_HOOK_VIA_ZKAPI/);
});
