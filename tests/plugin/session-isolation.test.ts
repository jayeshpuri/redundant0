/**
 * Test sessions must not reach the repo or a copy of it. Seven committed
 * ablation runs (failure_analysis.md §2, "Harness contamination") listed or
 * read a synced repo copy in a Claude Code scratch directory under `/tmp`:
 * the sandbox's writable temp directory made all of `/tmp` readable to bash.
 * The harness now passes the repo, every `/tmp/claude-*` directory and every
 * other test home to the sandbox as hard denies.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { after, test } from "node:test";

import { decideRead, isBuiltinDeniedPath, operatorDenyPaths } from "../../source/packages/sandbox/src/policy.ts";
import { buildRuntimeConfig } from "../../source/packages/sandbox/src/runtime/config.ts";
import { DEFAULT_CONFIG } from "../../source/packages/sandbox/src/config.ts";
import { isolatedEnvironment, removeIsolatedHome, sealedPaths } from "../src/methods/sessions.ts";

const fakeTmp = mkdtempSync(join(tmpdir(), "isolation-tmp-"));
after(() => rmSync(fakeTmp, { recursive: true, force: true }));

function withDenyEnv<T>(value: string, fn: () => T): T {
    const previous = process.env.SANDBOX_DENY_PATHS;
    process.env.SANDBOX_DENY_PATHS = value;
    try {
        return fn();
    } finally {
        if (previous === undefined) delete process.env.SANDBOX_DENY_PATHS;
        else process.env.SANDBOX_DENY_PATHS = previous;
    }
}

test("sealedPaths: the repo, scratch directories and other test homes, never the session's own home", () => {
    const own = join(fakeTmp, "safesign-tests-own");
    for (const name of ["claude-1000", "safesign-tests-other", "safesign-tests-own", "unrelated"])
        mkdirSync(join(fakeTmp, name), { recursive: true });
    const sealed = sealedPaths(own, "/work/safesign", fakeTmp);
    assert.ok(sealed.includes("/work/safesign"));
    assert.ok(sealed.includes(join(fakeTmp, "claude-1000")));
    assert.ok(sealed.includes(join(fakeTmp, "safesign-tests-other")));
    assert.ok(!sealed.includes(own), "the session keeps its own home");
    assert.ok(!sealed.includes(join(fakeTmp, "unrelated")));
});

test("SANDBOX_DENY_PATHS: absolute entries become hard denies that no allow or prompt opens", () => {
    const repo = join(fakeTmp, "repo");
    const scratch = join(fakeTmp, "claude-1000");
    const home = join(fakeTmp, "safesign-tests-own");
    mkdirSync(join(repo, "tests", "cases"), { recursive: true });
    writeFileSync(join(repo, "tests", "cases", "case-15.yml"), "id: case-15\n");
    withDenyEnv([repo, scratch, "relative/ignored", ""].join(delimiter), () => {
        assert.deepEqual(operatorDenyPaths(), [repo, scratch]);
        const caseFile = join(repo, "tests", "cases", "case-15.yml");
        assert.equal(isBuiltinDeniedPath(caseFile), true);
        // Even with /tmp writable (the sandbox default) and the repo allowlisted, the read is denied, not prompted.
        const decision = decideRead(caseFile, { allowRead: [repo], allowWrite: ["/tmp"], denyRead: [] });
        assert.equal(decision.action, "deny");
        assert.match(String(decision.reason), /built-in/);
        assert.equal(isBuiltinDeniedPath(join(scratch, "x", "scratchpad", "sync", "README.md")), true);
        assert.equal(isBuiltinDeniedPath(join(home, "notes.txt")), false, "the test home stays usable");
        // bash: the bubblewrap profile masks the same paths, and the session's cwd stays readable.
        const runtime = buildRuntimeConfig(DEFAULT_CONFIG, home, "linux");
        assert.ok(runtime.filesystem.denyRead.includes(repo));
        assert.ok(runtime.filesystem.denyRead.includes(scratch));
        assert.ok(runtime.filesystem.allowRead?.includes(resolve(home)));
    });
});

test("isolatedEnvironment seals every session and starts it in its own home", () => {
    const { env, home } = isolatedEnvironment({});
    try {
        const sealed = env.SANDBOX_DENY_PATHS!.split(delimiter);
        assert.ok(sealed.includes(resolve(process.cwd())), "the repo checkout is denied");
        assert.ok(!sealed.includes(home!), "the session's own home is not");
        assert.equal(env.HOME, home);
    } finally {
        removeIsolatedHome(home);
    }
});
