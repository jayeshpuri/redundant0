/**
 * Resolves an OpenRouter API key, preferring whatever Pi already has
 * configured for the `openrouter` provider — an `OPENROUTER_API_KEY`
 * environment variable or any credential already set up in Pi — and only
 * falling back to an interactive prompt when neither exists.
 */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { PROVIDER_ID, customDecisionsUrl } from "./config.ts";
import type { DecisionHookState } from "./state.ts";
import { viaZkapi, zkapiDecisions } from "./zkapi-route.ts";

/** Status marker, never sent over HTTP. A custom endpoint may not require auth. */
export const CUSTOM_DECISIONS_READY = "custom-decisions";

/**
 * Returns a usable OpenRouter API key, or `undefined` if none is configured
 * and the user declined (or couldn't be asked) to connect one. Caches the
 * result on `state` so a session prompts at most once, and a decline isn't
 * repeated on every tool call.
 */
export async function resolveApiKey(ctx: ExtensionContext, state: DecisionHookState): Promise<string | undefined> {
    if (customDecisionsUrl()) {
        state.apiKey = CUSTOM_DECISIONS_READY;
        return state.apiKey;
    }
    // Through zkAPI: the local zkapi-clientd pays for Jev from the private
    // note. Never ask for, look up or send an OpenRouter key in this mode.
    if (viaZkapi()) {
        const route = zkapiDecisions();
        if (route.ok) {
            state.apiKey = route.credential;
            return route.credential;
        }
        state.apiKey = undefined;
        if (!state.declinedConnect && ctx.hasUI) {
            ctx.ui.notify(
                `Decision Hook via zkAPI: ${route.reason}. Tool calls will ask for approval instead of auto-checking with the decision model.`,
                "warning",
            );
        }
        state.declinedConnect = true;
        return undefined;
    }

    if (state.apiKey) return state.apiKey;

    const configured = await ctx.modelRegistry.getApiKeyForProvider(PROVIDER_ID).catch(() => undefined);
    if (configured) {
        state.apiKey = configured;
        return configured;
    }

    if (state.declinedConnect) return undefined;
    if (!ctx.hasUI) return undefined;

    const connect = await ctx.ui.confirm(
        "Decision Hook: connect OpenRouter",
        "Decision Hook judges tool calls, tool output, and replies with a decision model served through OpenRouter. " +
            "No OpenRouter API key is configured yet (checked Pi's provider settings and OPENROUTER_API_KEY). " +
            "Connect one now? Get a key at https://openrouter.ai/settings/keys",
    );
    if (!connect) {
        state.declinedConnect = true;
        ctx.ui.notify(
            "Decision Hook: no OpenRouter key. Tool calls will ask for approval instead of auto-checking with the decision model. " +
                "Choose Connect or retry OpenRouter in /decision-hook to add one.",
            "warning",
        );
        return undefined;
    }

    const key = await ctx.ui.input("OpenRouter API key", "sk-or-...");
    const trimmed = key?.trim();
    if (!trimmed) {
        state.declinedConnect = true;
        ctx.ui.notify("Decision Hook: no key entered. Tool calls will ask for approval.", "warning");
        return undefined;
    }

    // Scoped to this process only: never written to a config file or the
    // repo. `getApiKeyForProvider` also checks this env var, so Pi's own
    // chat-model auth benefits from it too for the rest of the session.
    process.env.OPENROUTER_API_KEY = trimmed;
    state.apiKey = trimmed;
    state.declinedConnect = false;
    ctx.ui.notify("Decision Hook: connected to OpenRouter for this session.", "info");
    return trimmed;
}
