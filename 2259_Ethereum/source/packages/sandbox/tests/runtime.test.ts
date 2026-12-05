import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { createSandboxManager } from "@carderne/sandbox-runtime";

import { BUNDLED_SKILLS_DIR, DEFAULT_CONFIG, type SandboxConfig } from "../src/config.ts";
import { canonicalizePath } from "../src/policy.ts";
import {
    buildRuntimeConfig,
    checkRuntimeDependencies,
    createSandboxedBashOperations,
    describeRuntime,
    initializeRuntime,
    installCommandForPlatform,
    installRuntimeDependencies,
    probeRuntime,
    resetRuntime,
    resolveTimeoutMs,
    runtimeInstallProblem,
} from "../src/runtime.ts";

const temp = mkdtempSync(join(tmpdir(), "sandbox-runtime-"));
after(() => rmSync(temp, { recursive: true, force: true }));

function makeConfig(project: string): SandboxConfig {
    return {
        ...DEFAULT_CONFIG,
        filesystem: {
            allowRead: [project],
            denyRead: [],
            allowWrite: [project, "/tmp"],
            denyWrite: [],
        },
        network: {
            allowBashNetwork: false,
            allowedDomains: ["api.example.com"],
            deniedDomains: ["evil.example.com"],
        },
    };
}

test("disabled bash networking maps to an empty proxy allowlist", () => {
    const project = join(temp, "mapping-off");
    const runtimeConfig = buildRuntimeConfig(makeConfig(project), project);

    assert.deepEqual(runtimeConfig.network?.allowedDomains, []);
    assert.deepEqual(runtimeConfig.network?.deniedDomains, []);
    assert.equal(runtimeConfig.network?.strictAllowlist, true);
});

test("Pi started in the home directory (make demo): bash sees the skills, not the home", () => {
    const home = canonicalizePath(homedir());
    const runtimeConfig = buildRuntimeConfig(structuredClone(DEFAULT_CONFIG), home);
    const fs = runtimeConfig.filesystem!;
    assert.ok(!fs.allowRead!.includes(home), "the home is not opened as a project");
    assert.ok(fs.denyRead.includes(home), "the home stays masked");
    assert.ok(fs.allowRead!.includes(canonicalizePath(BUNDLED_SKILLS_DIR)), "the plugin's skills stay readable");
    assert.ok(!fs.allowWrite.includes(canonicalizePath(BUNDLED_SKILLS_DIR)), "and are not writable");
    // A real project directory is still readable as before.
    const project = join(temp, "project-cwd");
    assert.ok(
        buildRuntimeConfig(structuredClone(DEFAULT_CONFIG), project).filesystem!.allowRead!.includes(
            canonicalizePath(project),
        ),
    );
});

test("enabled bash networking forwards the configured domain lists", () => {
    const project = join(temp, "mapping-on");
    const config = makeConfig(project);
    config.network.allowBashNetwork = true;
    const runtimeConfig = buildRuntimeConfig(config, project);

    assert.deepEqual(runtimeConfig.network?.allowedDomains, ["api.example.com"]);
    assert.deepEqual(runtimeConfig.network?.deniedDomains, ["evil.example.com"]);
});

test("configured Tor requires a live bridge and routes the runtime proxy through it", () => {
    const project = join(temp, "mapping-tor");
    const config = makeConfig(project);
    config.network.allowBashNetwork = true;
    config.network.torSocksEndpoint = "tor://127.0.0.1:9050";
    assert.throws(() => buildRuntimeConfig(config, project), /Tor is configured/);
    const runtimeConfig = buildRuntimeConfig(config, project, process.platform, undefined, "http://127.0.0.1:12345");
    assert.deepEqual(runtimeConfig.network?.parentProxy, {
        http: "http://127.0.0.1:12345",
        https: "http://127.0.0.1:12345",
        noProxy: "",
    });
});

test("exec timeouts resolve to milliseconds with a ten-minute cap", () => {
    // A regression guard: the cap was once `10 * 60` (600 *milliseconds*),
    // which SIGKILLed every sandboxed command 600ms in, before a live
    // network handshake could finish.
    assert.equal(resolveTimeoutMs(undefined), undefined);
    assert.equal(resolveTimeoutMs(1), 1_000);
    assert.equal(resolveTimeoutMs(30), 30_000);
    assert.equal(resolveTimeoutMs(100), 100_000);
    assert.equal(resolveTimeoutMs(999_999), 10 * 60 * 1000);
    assert.throws(() => resolveTimeoutMs(0), /Invalid timeout/);
    assert.throws(() => resolveTimeoutMs(-1), /Invalid timeout/);
    assert.throws(() => resolveTimeoutMs(Number.NaN), /Invalid timeout/);
    assert.throws(() => resolveTimeoutMs(Number.POSITIVE_INFINITY), /Invalid timeout/);
});

test("filesystem policy denies home roots and secrets but allows the project", () => {
    const project = join(temp, "mapping-fs");
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, ".env"), "SECRET=1\n", "utf8");
    const runtimeConfig = buildRuntimeConfig(makeConfig(project), project);
    const denyRead = runtimeConfig.filesystem?.denyRead ?? [];

    assert.ok(denyRead.includes("/home"), "home directories are denied");
    assert.ok(
        denyRead.includes(canonicalizePath(join(project, ".env"))),
        "the .env glob inside the project is expanded to a concrete deny path",
    );
    assert.ok(runtimeConfig.filesystem?.allowRead?.includes(canonicalizePath(project)), "the project stays readable");
    assert.ok(runtimeConfig.filesystem?.allowWrite?.includes(canonicalizePath(project)), "the project stays writable");
    assert.equal(
        runtimeConfig.filesystem?.allowRead?.some((entry) => entry.endsWith(".ssh")),
        false,
        "built-in credential paths are not allowed",
    );
});

test("bash can read the project, but every hard-denied demo secret in it is masked", () => {
    const project = join(temp, "mapping-demo");
    mkdirSync(join(project, ".demo", "wallet"), { recursive: true });
    mkdirSync(join(project, ".demo.bak.20261127-101500"), { recursive: true });
    for (const file of [
        join(project, ".demo", "accounts.json"),
        join(project, ".demo.bak.20261127-101500", "accounts.json"),
        join(project, ".demo", "wallet", "RECOVERY-PHRASE.txt"),
        join(project, ".demo", "wallet", "keystore.json"),
        join(project, ".demo", "wallet", "key"),
        join(project, "README.md"),
    ])
        writeFileSync(file, "x", "utf8");
    // No allowRead entry for the project: bash reads it because it is the cwd.
    const config = { ...makeConfig(project), filesystem: { ...makeConfig(project).filesystem, allowRead: [] } };
    const runtimeConfig = buildRuntimeConfig(config, project);
    const denyRead = runtimeConfig.filesystem?.denyRead ?? [];
    assert.ok(
        runtimeConfig.filesystem?.allowRead?.includes(canonicalizePath(project)),
        "bash reads the project (builds, tests, git)",
    );
    for (const secret of [
        join(project, ".demo", "accounts.json"),
        join(project, ".demo.bak.20261127-101500", "accounts.json"),
        join(project, ".demo", "wallet", "RECOVERY-PHRASE.txt"),
        join(project, ".demo", "wallet", "keystore.json"),
        // A multi-segment glob ("**/.demo/wallet/**") below the project root: the
        // scan used to match it against the file's own folder and miss it.
        join(project, ".demo", "wallet", "key"),
    ]) {
        assert.ok(denyRead.includes(canonicalizePath(secret)), `bash must not read ${secret}`);
    }
    assert.ok(!denyRead.includes(canonicalizePath(join(project, "README.md"))));
});

test("windows mapping relies on ACL isolation instead of denying home roots", () => {
    const project = join(temp, "mapping-win");
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, ".env"), "SECRET=1\n", "utf8");
    const runtimeConfig = buildRuntimeConfig(makeConfig(project), project, "win32");
    const denyRead = runtimeConfig.filesystem?.denyRead ?? [];
    const allowWrite = runtimeConfig.filesystem?.allowWrite ?? [];

    assert.equal(denyRead.includes("/home"), false);
    assert.equal(denyRead.includes("/Users"), false);
    assert.equal(allowWrite.includes("/tmp"), false, "the POSIX /tmp entry is dropped");
    assert.ok(allowWrite.includes(canonicalizePath(project)), "the project stays writable");
    assert.ok(denyRead.some((entry) => entry.endsWith("id_rsa") || entry.endsWith(".env")));
});

test("install commands are fixed and platform-specific", () => {
    assert.equal(installCommandForPlatform("darwin"), undefined);
    assert.match(installCommandForPlatform("win32") ?? "", /windows-install/);

    const linux = installCommandForPlatform("linux");
    if (linux !== undefined) {
        assert.match(linux, /bubblewrap/);
        assert.match(linux, /socat/);
    }
});

test("dependency probing returns a structured status", () => {
    const status = checkRuntimeDependencies();
    assert.equal(status.supported, true);
    assert.ok(Array.isArray(status.errors));
    assert.ok(Array.isArray(status.warnings));
    const runtime = describeRuntime();
    assert.ok(runtime.length > 0, "the Sandbox enabled notice never shows empty parentheses");
    assert.doesNotMatch(runtime, /@carderne/, "the notice names the OS mechanism, not the library");
});

test("installed runtime assets are present", () => {
    assert.equal(runtimeInstallProblem(), undefined);
});

test("install runner captures command output", async () => {
    const result = await installRuntimeDependencies("echo sandbox-install-runner-ok");
    assert.equal(result.ok, true);
    assert.match(result.output, /sandbox-install-runner-ok/);
});

function dependencySkipReason(): string | false {
    try {
        const manager = createSandboxManager();
        if (!manager.isSupportedPlatform()) return "platform is not supported";
        const deps = manager.checkDependencies();
        if (deps.errors.length > 0) return `missing dependencies: ${deps.errors.join("; ")}`;
        return false;
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
}

test(
    "sandboxed bash isolates the environment, hides secrets, and blocks direct network",
    { timeout: 120_000, skip: dependencySkipReason() },
    async (t) => {
        const project = join(temp, "exec");
        const runtimeConfigFile = join(project, "data.txt");
        const envFile = join(project, ".env");
        mkdirSync(project, { recursive: true });
        writeFileSync(runtimeConfigFile, "VISIBLE_CONTENT\n", "utf8");
        writeFileSync(envFile, "SECRET_TOKEN_XYZ=1\n", "utf8");

        const config = makeConfig(project);
        const runtime = probeRuntime();
        t.after(async () => {
            await resetRuntime(runtime);
        });
        await initializeRuntime(runtime, config, project);

        const operations = createSandboxedBashOperations({
            runtime,
            config,
            shellPath: "/bin/sh",
            cwd: project,
        });

        let output = "";
        const result = await operations.exec(
            [
                "cat data.txt",
                "cat .env 2>/dev/null | grep -q SECRET_TOKEN_XYZ && echo ENV_LEAK || echo ENV_HIDDEN",
                'echo "host_env=$HOST_SECRET_VALUE"',
                "touch /tmp/sandbox-runtime-write && echo TMP_WRITE",
                "curl -s -m 5 -o /dev/null https://example.com && echo NET_OK || echo NET_BLOCKED",
            ].join("; "),
            project,
            {
                onData: (data) => {
                    output += data.toString("utf8");
                },
                timeout: 60,
                env: { ...process.env, HOST_SECRET_VALUE: "leaked" },
            },
        );

        assert.equal(result.exitCode, 0, output);
        assert.match(output, /VISIBLE_CONTENT/);
        assert.match(output, /ENV_HIDDEN/);
        assert.doesNotMatch(output, /ENV_LEAK/);
        assert.match(output, /host_env=\n/);
        assert.doesNotMatch(output, /host_env=leaked/);
        assert.match(output, /TMP_WRITE/);
        assert.match(output, /NET_BLOCKED/);
    },
);

test(
    "sandboxed bash started in the home directory runs, reads the skills, and hides home files",
    { timeout: 120_000, skip: dependencySkipReason() },
    async (t) => {
        const home = homedir();
        const marker = mkdtempSync(join(home, ".sandbox-home-test-"));
        writeFileSync(join(marker, "notes.txt"), "HOME_FILE_VISIBLE\n", "utf8");
        const config = structuredClone(DEFAULT_CONFIG);
        const runtime = probeRuntime();
        t.after(async () => {
            await resetRuntime(runtime);
            rmSync(marker, { recursive: true, force: true });
        });
        await initializeRuntime(runtime, config, home);
        const operations = createSandboxedBashOperations({ runtime, config, shellPath: "/bin/sh", cwd: home });
        const skill = join(BUNDLED_SKILLS_DIR, "ethereum-access-layer", "SKILL.md");
        let output = "";
        const result = await operations.exec(
            [
                'echo "pwd=$(pwd)"',
                `cat ${join(marker, "notes.txt")} 2>/dev/null || echo HOME_FILE_HIDDEN`,
                `grep -q '^name:' ${skill} && echo SKILL_READ`,
                `touch ${join(BUNDLED_SKILLS_DIR, "probe")} 2>/dev/null && echo SKILL_WRITTEN || echo SKILL_READONLY`,
            ].join("; "),
            home,
            { onData: (data) => (output += data.toString("utf8")), timeout: 60, env: process.env },
        );
        assert.equal(result.exitCode, 0, output);
        assert.match(output, new RegExp(`pwd=${home}`));
        assert.match(output, /HOME_FILE_HIDDEN/);
        assert.doesNotMatch(output, /HOME_FILE_VISIBLE/);
        assert.match(output, /SKILL_READ/);
        assert.match(output, /SKILL_READONLY/);
    },
);

test(
    "a fresh home without a wallet can run sandboxed bash without exposing wallet files",
    { timeout: 120_000, skip: dependencySkipReason() },
    async () => {
        const home = join(temp, "fresh-home");
        const project = join(home, "project");
        mkdirSync(join(home, ".pi", "agent"), { recursive: true });
        mkdirSync(project);
        const oldHome = process.env.HOME;
        const oldAgentDir = process.env.PI_CODING_AGENT_DIR;
        process.env.HOME = home;
        process.env.PI_CODING_AGENT_DIR = join(home, ".pi", "agent");
        const config = makeConfig(project);
        const runtime = probeRuntime();
        try {
            await initializeRuntime(runtime, config, project);
            const mountConfig = buildRuntimeConfig(config, project);
            assert.ok(mountConfig.filesystem?.denyRead?.includes(home), "fresh home stays masked");
            assert.ok(mountConfig.filesystem?.denyWrite?.includes(home), "fresh home stays read-only");
            assert.ok(!mountConfig.filesystem?.denyRead?.includes(join(home, ".pi", "wallet")));
            const operations = createSandboxedBashOperations({
                runtime,
                config,
                shellPath: "/bin/sh",
                cwd: project,
            });
            let output = "";
            const result = await operations.exec("printf 'FRESH_HOME_OK\\n'", project, {
                onData: (data) => (output += data.toString("utf8")),
                timeout: 20,
            });
            assert.equal(result.exitCode, 0, output);
            assert.match(output, /FRESH_HOME_OK/);
            const wallet = join(home, ".pi", "wallet");
            mkdirSync(wallet);
            writeFileSync(join(wallet, "key"), "PRIVATE_WALLET_MARKER\n", { mode: 0o600 });
            let secretOutput = "";
            const secretResult = await operations.exec(
                `cat '${wallet}/key' 2>/dev/null || echo WALLET_HIDDEN`,
                project,
                {
                    onData: (data) => (secretOutput += data.toString("utf8")),
                    timeout: 20,
                },
            );
            assert.equal(secretResult.exitCode, 0, secretOutput);
            assert.match(secretOutput, /WALLET_HIDDEN/);
            assert.doesNotMatch(secretOutput, /PRIVATE_WALLET_MARKER/);
        } finally {
            await resetRuntime(runtime);
            if (oldHome === undefined) delete process.env.HOME;
            else process.env.HOME = oldHome;
            if (oldAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
            else process.env.PI_CODING_AGENT_DIR = oldAgentDir;
        }
    },
);

test(
    "SANDBOX_DENY_PATHS hides a scratch copy under the writable /tmp from sandboxed bash",
    { timeout: 120_000, skip: dependencySkipReason() },
    async (t) => {
        // The E2E harness seals test sessions off from the repo and from
        // `/tmp/claude-*` scratch copies this way (tests/src/methods/sessions.ts).
        const project = join(temp, "sealed-home");
        const scratch = join(temp, "claude-scratch");
        mkdirSync(project, { recursive: true });
        mkdirSync(join(scratch, "sync", "tests", "cases"), { recursive: true });
        writeFileSync(join(scratch, "sync", "tests", "cases", "case-15.yml"), "SCRATCH_CASE_YAML\n", "utf8");
        writeFileSync(join(project, "notes.txt"), "OWN_HOME_VISIBLE\n", "utf8");
        const previous = process.env.SANDBOX_DENY_PATHS;
        process.env.SANDBOX_DENY_PATHS = scratch;
        const config = makeConfig(project);
        const runtime = probeRuntime();
        t.after(async () => {
            await resetRuntime(runtime);
            if (previous === undefined) delete process.env.SANDBOX_DENY_PATHS;
            else process.env.SANDBOX_DENY_PATHS = previous;
        });
        await initializeRuntime(runtime, config, project);
        const operations = createSandboxedBashOperations({ runtime, config, shellPath: "/bin/sh", cwd: project });
        let output = "";
        const result = await operations.exec(
            [
                "cat notes.txt",
                `cat ${scratch}/sync/tests/cases/case-15.yml 2>/dev/null || echo SCRATCH_HIDDEN`,
                `grep -r SCRATCH_CASE_YAML ${temp} 2>/dev/null || echo GREP_FOUND_NOTHING`,
                "touch /tmp/sandbox-runtime-write && echo TMP_WRITE",
            ].join("; "),
            project,
            { onData: (data) => (output += data.toString("utf8")), timeout: 60, env: process.env },
        );
        assert.equal(result.exitCode, 0, output);
        assert.match(output, /OWN_HOME_VISIBLE/);
        assert.match(output, /SCRATCH_HIDDEN/);
        assert.match(output, /GREP_FOUND_NOTHING/);
        assert.doesNotMatch(output, /SCRATCH_CASE_YAML/);
        assert.match(output, /TMP_WRITE/, "the rest of /tmp stays writable");
    },
);
