/**
 * Decision Hook via zkAPI (`DECISION_HOOK_VIA_ZKAPI=1`, set by `make demo` when a zkapi-clientd profile exists).
 *
 * Jev's Decisions requests then go to the local zkapi-clientd
 * (`POST /v1/decisions`, our client build's patch 9), which pays for each one
 * from the private zkAPI note with an unlinkable key and sends it to
 * OpenRouter over Tor. The user's own OpenRouter account never sees them.
 *
 * Only the client profile's loopback address (and, when the profile requires
 * one, its local inference key) is read; nothing is sent to OpenRouter
 * directly, and an OpenRouter key is never sent to clientd. When the profile
 * is missing, Decision Hook reports itself disconnected and falls back to asking the
 * user, as it does without a key.
 */

import { readClientProfile } from "../../zkapi/src/clientd.ts";
import { loadConfig } from "../../zkapi/src/config.ts";

/** Placeholder credential: clientd needs no key on loopback. */
export const ZKAPI_LOCAL_CREDENTIAL = "zkapi-local";

export function viaZkapi(env: NodeJS.ProcessEnv = process.env): boolean {
    const raw = env.DECISION_HOOK_VIA_ZKAPI;
    return raw !== undefined && raw !== "" && raw !== "0" && raw.toLowerCase() !== "false";
}

export type ZkapiDecisions = { ok: true; url: string; credential: string } | { ok: false; reason: string };

/** Where Jev requests go in zkAPI mode, read from the zkapi-clientd profile. */
export function zkapiDecisions(env: NodeJS.ProcessEnv = process.env): ZkapiDecisions {
    try {
        const profile = readClientProfile(loadConfig(env).clientDir);
        if (!profile.torRouting) {
            return {
                ok: false,
                reason: "zkapi-clientd is not on Tor routing (config --relay-url tor://127.0.0.1:9050)",
            };
        }
        return {
            ok: true,
            url: `${profile.origin}/v1/decisions`,
            credential: profile.apiKey ?? ZKAPI_LOCAL_CREDENTIAL,
        };
    } catch (error) {
        return { ok: false, reason: (error as Error).message };
    }
}
