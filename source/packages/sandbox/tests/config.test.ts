import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import {
    DEFAULT_CONFIG,
    getConfigPaths,
    loadSandboxConfig,
    mergeConfigLayers,
    stripJsonComments,
    withSessionAllowances,
} from "../src/config.ts";

const temp = mkdtempSync(join(tmpdir(), "sandbox-config-"));
after(() => rmSync(temp, { recursive: true, force: true }));

test("JSONC comments are stripped without touching strings", () => {
    const parsed = JSON.parse(
        stripJsonComments('{\n  // comment\n  "url": "https://example.com//not-a-comment", /* block */\n  "n": 1\n}'),
    );
    assert.equal(parsed.url, "https://example.com//not-a-comment");
    assert.equal(parsed.n, 1);
});

test("project filesystem grants must stay inside the project", () => {
    const cwd = join(temp, "project");
    mkdirSync(join(cwd, "sub"), { recursive: true });
    const merged = mergeConfigLayers(
        DEFAULT_CONFIG,
        {},
        {
            filesystem: {
                allowRead: ["sub", "/etc/passwd"],
                allowWrite: ["sub/out", "/var/tmp"],
            },
        },
        cwd,
        { projectTrusted: true },
    );
    assert.equal(merged.config.filesystem.allowRead.includes("sub"), true);
    assert.equal(merged.config.filesystem.allowRead.includes("/etc/passwd"), false);
    assert.equal(merged.config.filesystem.allowWrite.includes("sub/out"), true);
    assert.equal(merged.config.filesystem.allowWrite.includes("/var/tmp"), false);
    assert.equal(merged.warnings.length, 2);
});

test("project config cannot change network, enabled, or environment", () => {
    const cwd = join(temp, "project2");
    mkdirSync(cwd, { recursive: true });
    const merged = mergeConfigLayers(
        DEFAULT_CONFIG,
        {},
        {
            enabled: false,
            network: {
                allowBashNetwork: true,
                allowedDomains: ["evil.test"],
                torSocksEndpoint: "tor://127.0.0.1:9050",
            },
            environment: { SECRET: "from-project" },
        },
        cwd,
        { projectTrusted: true },
    );
    assert.equal(merged.config.enabled, true);
    assert.equal(merged.config.network.allowBashNetwork, false);
    assert.equal(merged.config.network.allowedDomains.includes("evil.test"), false);
    assert.equal(merged.config.network.torSocksEndpoint, undefined);
    assert.equal(merged.config.environment.SECRET, undefined);
});

test("launcher-provided Tor endpoint is global and project config cannot override it", () => {
    const previous = process.env.SANDBOX_TOR_SOCKS_ENDPOINT;
    process.env.SANDBOX_TOR_SOCKS_ENDPOINT = "tor://127.0.0.1:19050";
    try {
        const loaded = mergeConfigLayers(
            DEFAULT_CONFIG,
            {},
            { network: { torSocksEndpoint: "tor://127.0.0.1:1" } },
            temp,
        );
        assert.equal(loaded.config.network.torSocksEndpoint, "tor://127.0.0.1:19050");
    } finally {
        if (previous === undefined) delete process.env.SANDBOX_TOR_SOCKS_ENDPOINT;
        else process.env.SANDBOX_TOR_SOCKS_ENDPOINT = previous;
    }
});

test("untrusted project config is ignored entirely", () => {
    const cwd = join(temp, "project3");
    mkdirSync(cwd, { recursive: true });
    const merged = mergeConfigLayers(DEFAULT_CONFIG, {}, { filesystem: { allowRead: ["."] }, enabled: false }, cwd, {
        projectTrusted: false,
    });
    assert.equal(merged.config.enabled, true);
    assert.deepEqual(merged.config.filesystem.allowRead, DEFAULT_CONFIG.filesystem.allowRead);
});

test("an untrusted project config warns instead of silently disappearing", () => {
    const cwd = join(temp, "project3b");
    const agentDir = join(temp, "agent3b");
    mkdirSync(join(cwd, ".pi"), { recursive: true });
    writeFileSync(join(cwd, ".pi", "sandbox.json"), JSON.stringify({ filesystem: { denyRead: ["secret.txt"] } }));

    const loaded = loadSandboxConfig(cwd, agentDir, false);
    assert.equal(loaded.config.filesystem.denyRead.includes("secret.txt"), false);
    assert.ok(
        loaded.warnings.some((warning) => /not trusted/.test(warning)),
        "the ignored project config is reported",
    );

    const trusted = loadSandboxConfig(cwd, agentDir, true);
    assert.equal(trusted.config.filesystem.denyRead.includes("secret.txt"), true);
    assert.equal(
        trusted.warnings.some((warning) => /not trusted/.test(warning)),
        false,
    );
});

test("built-in deny globs are always present", () => {
    const merged = mergeConfigLayers(DEFAULT_CONFIG, {}, {}, temp, { projectTrusted: true });
    assert.equal(merged.config.filesystem.denyRead.includes("**/.env"), true);
    assert.equal(merged.config.filesystem.denyWrite.includes("**/*.pem"), true);
});

test("global config loads from the agent dir and project path", () => {
    const cwd = join(temp, "project4");
    const agentDir = join(temp, "agent");
    mkdirSync(cwd, { recursive: true });
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(
        join(agentDir, "sandbox.json"),
        JSON.stringify({ enabled: false, network: { allowBashNetwork: true } }),
    );
    const paths = getConfigPaths(cwd, agentDir);
    assert.equal(paths.globalPath, join(agentDir, "sandbox.json"));
    assert.equal(paths.projectPath, join(cwd, ".pi", "sandbox.json"));
    const loaded = loadSandboxConfig(cwd, agentDir, true);
    assert.equal(loaded.config.enabled, false);
    assert.equal(loaded.config.network.allowBashNetwork, true);
});

test("session allowances merge without mutating the base config", () => {
    const base = structuredClone(DEFAULT_CONFIG);
    const effective = withSessionAllowances(base, {
        domains: ["example.com"],
        readPaths: ["/data"],
        writePaths: ["/data/out"],
    });
    assert.equal(effective.network.allowedDomains.includes("example.com"), true);
    assert.equal(effective.filesystem.allowRead.includes("/data"), true);
    assert.equal(effective.filesystem.allowWrite.includes("/data/out"), true);
    assert.equal(base.network.allowedDomains.includes("example.com"), false);
});
