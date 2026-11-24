import {
  SandboxManager,
  createSandboxManager,
  type ISandboxManager,
} from "@carderne/sandbox-runtime";

/**
 * Windows only has the process-wide manager (independent sessions are not
 * supported there), so use the singleton on win32 and a fresh manager
 * everywhere else.
 */
export function createManager(): ISandboxManager {
  return process.platform === "win32" ? SandboxManager : createSandboxManager();
}

export const IS_WINDOWS = process.platform === "win32";
