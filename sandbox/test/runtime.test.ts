import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { createSandboxManager } from "@carderne/sandbox-runtime";

import { DEFAULT_CONFIG, type SandboxConfig } from "../src/config.ts";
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

test("enabled bash networking forwards the configured domain lists", () => {
  const project = join(temp, "mapping-on");
  const config = makeConfig(project);
  config.network.allowBashNetwork = true;
  const runtimeConfig = buildRuntimeConfig(config, project);

  assert.deepEqual(runtimeConfig.network?.allowedDomains, ["api.example.com"]);
  assert.deepEqual(runtimeConfig.network?.deniedDomains, ["evil.example.com"]);
});

test("filesystem policy denies home roots and secrets but allows the project", () => {
  const project = join(temp, "mapping-fs");
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, ".env"), "SECRET=1\n", "utf8");
  const runtimeConfig = buildRuntimeConfig(makeConfig(project), project);
  const denyRead = runtimeConfig.filesystem?.denyRead ?? [];

  assert.ok(denyRead.includes("/home"), "home directories are denied");
  assert.ok(
    denyRead.includes(join(project, ".env")),
    "the .env glob inside the project is expanded to a concrete deny path",
  );
  assert.ok(
    runtimeConfig.filesystem?.allowRead?.includes(project),
    "the project stays readable",
  );
  assert.ok(
    runtimeConfig.filesystem?.allowWrite?.includes(project),
    "the project stays writable",
  );
  assert.equal(
    runtimeConfig.filesystem?.allowRead?.some((entry) => entry.endsWith(".ssh")),
    false,
    "built-in credential paths are not allowed",
  );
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
  assert.ok(allowWrite.includes(project), "the project stays writable");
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
  assert.match(describeRuntime(), /@carderne\/sandbox-runtime/);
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
