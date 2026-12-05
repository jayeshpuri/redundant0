/**
 * Import first in every wallet entry point (MCP server, CLI). Installs
 * whole-process Tor routing before any other module can open a connection.
 * See processTorPlan in shielded/tor.ts for when it is on.
 */
import { bootProcessTor } from "./shielded/tor.ts";
import { applyTorPreferenceToProcess } from "./tor-preference.ts";

export const torSetting = applyTorPreferenceToProcess();
if (torSetting.error) console.error(`[pi-wallet] Tor preference invalid; forcing Tor on: ${torSetting.error}`);
export const torPlan = bootProcessTor();
