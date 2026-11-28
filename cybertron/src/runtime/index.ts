import { spawnSync } from "node:child_process";

import type { SandboxConfig } from "../config.ts";
import { buildRuntimeConfig, runtimeInstallProblem } from "./config.ts";
import { checkRuntimeDependencies } from "./dependencies.ts";
import { createManager } from "./platform.ts";
import type { RuntimeHandle } from "./types.ts";
import { startTorBridge } from "./tor.ts";

export * from "./bash.ts";
export * from "./config.ts";
export * from "./dependencies.ts";
export * from "./process.ts";
export * from "./types.ts";

/** Create a runtime instance and verify that the required binaries exist. */
export function probeRuntime(): RuntimeHandle {
  const manager = createManager();
  const status = checkRuntimeDependencies();
  if (!status.supported || status.errors.length > 0) {
    throw new Error(`Sandbox dependencies are unavailable: ${status.errors.join("; ")}`);
  }
  const problem = runtimeInstallProblem();
  if (problem) {
    throw new Error(
      `The sandbox runtime installation is incomplete (${problem}). ` +
        "If the extension was moved, restart Pi from its current path.",
    );
  }
  return { manager, warnings: status.warnings };
}

export async function initializeRuntime(
  runtime: RuntimeHandle,
  config: SandboxConfig,
  cwd: string,
): Promise<void> {
  if (config.network.torSocksEndpoint) {
    runtime.torBridge = await startTorBridge(config.network.torSocksEndpoint);
  }
  try {
    await runtime.manager.initialize(buildRuntimeConfig(config, cwd, process.platform, undefined, runtime.torBridge?.url));
  } catch (error) {
    await runtime.torBridge?.close();
    runtime.torBridge = undefined;
    throw error;
  }
}

export async function resetRuntime(runtime: RuntimeHandle): Promise<void> {
  try {
    await runtime.manager.reset();
  } finally {
    await runtime.torBridge?.close();
    runtime.torBridge = undefined;
  }
}

export function describeRuntime(): string {
  if (process.platform === "darwin") {
    // return "@carderne/sandbox-runtime (macOS sandbox-exec)";
    return "macOS sandbox-exec";
  }
  if (process.platform === "win32") {
    //return "@carderne/sandbox-runtime (Windows srt-win, alpha)";
    return "Windows srt-win, alpha";
  }
  const version = spawnSync("bwrap", ["--version"], {
    encoding: "utf8",
    timeout: 2_000,
  });
  const bwrap = version.status === 0 ? version.stdout.trim() : undefined;
  return bwrap
    ? `${bwrap}`
    : "";
  // return bwrap
  //  ? `@carderne/sandbox-runtime (${bwrap})`
  //  : "@carderne/sandbox-runtime";
  
}
