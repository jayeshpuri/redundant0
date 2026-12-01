/**
 * Pi extension: OS-level filesystem and network sandboxing.
 *
 * - bash and `!` commands run under @carderne/sandbox-runtime (bubblewrap on
 *   Linux, sandbox-exec on macOS) with an empty network allowlist by default
 * - read/write/edit/grep/find/ls are checked against the same path policy
 * - blocked paths and hosts prompt for permission instead of only refusing
 * - only explicit allowed paths are readable/writable inside the sandbox
 * - host environment variables are never forwarded
 * - SSH/GPG/cloud credentials and key material are hard-denied
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { registerCommands } from "./commands.ts";
import { registerHandlers } from "./handlers.ts";
import { createLifecycle } from "./lifecycle.ts";
import { createPermissions } from "./permissions.ts";
import { createState } from "./state.ts";
import { registerTools } from "./tools.ts";

export default function sandbox(pi: ExtensionAPI): void {
    const state = createState(pi);
    const lifecycle = createLifecycle(state);
    const permissions = createPermissions(state);

    registerTools(state);
    registerHandlers(state, lifecycle, permissions);
    registerCommands(state, lifecycle, permissions);
}
