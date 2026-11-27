/**
 * Import first in every wallet entry point (MCP server, CLI). Installs
 * whole-process Tor routing before any other module can open a connection.
 * See processTorPlan in shielded/tor.ts for when it is on.
 */
import { bootProcessTor } from "./shielded/tor.ts";

export const torPlan = bootProcessTor();
