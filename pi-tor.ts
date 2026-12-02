/**
 * Tor for the Pi host process itself.
 *
 * The wallet MCP and the Cybertron sandbox each read the saved Tor preference
 * at their own startup. This module applies the same effective setting to the
 * process running Pi, so Pi's own LLM provider calls (OpenRouter chat, Jev /
 * System One classifier) and the Optimus guardrail go through the same SOCKS5
 * proxy instead of leaking the host IP. Loopback stays direct for the local
 * approval bridge and paid APIs; a dead proxy fails closed rather than
 * silently sending requests directly.
 */
import { installTorProcessRouting, processTorPlan, type ProcessTorPlan } from "./packages/wallet/src/shielded/tor.ts";
import { applyTorPreferenceToProcess, type TorSetting } from "./packages/wallet/src/tor-preference.ts";

export interface PiTorConfig {
    setting: TorSetting;
    plan: ProcessTorPlan;
}

/**
 * Apply the saved Tor choice (or launch default) to this process before any
 * network client is created. Repeating the same endpoint is idempotent; a
 * conflicting endpoint fails closed.
 */
export function configurePiTor(
    env: NodeJS.ProcessEnv = process.env,
    log: (line: string) => void = (line) => console.error(line),
): PiTorConfig {
    // Sets WALLET_TOR / SANDBOX_TOR_SOCKS_ENDPOINT from the persisted choice so
    // the wallet MCP and sandbox see the same value this process just resolved.
    const setting = applyTorPreferenceToProcess(env);
    const plan = processTorPlan(env);
    if (plan.enabled) {
        installTorProcessRouting(plan.socks);
        log(
            `[pi] Tor: Pi's own LLM provider and Jev traffic go through SOCKS5 ` +
                `${plan.socks} (${plan.reason}); no direct fallback`,
        );
    }
    return { setting, plan };
}
