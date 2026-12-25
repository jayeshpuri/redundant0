/**
 * zkAPI as a Pi model provider: `/login` → "zkAPI", then pick a zkAPI model in
 * `/model`, like Anthropic or Codex. Every turn then runs through our local
 * zkapi-clientd (OpenAI-compatible on loopback), which pays for it from the
 * private zkAPI note with a fresh unlinkable key, over Tor.
 *
 * - Login stores no secret: it checks that the clientd profile exists, is on
 *   `tor://` routing and that `serve` answers, and saves a placeholder
 *   credential. clientd needs no API key on loopback (when a profile requires
 *   one, getApiKey reads it from the profile at request time).
 * - Models: the cheap models of models.txt (the guard's allowlist), priced
 *   from its price columns, so Pi shows real costs.
 * - Budget: each turn reserves its worst case (all context in, the full
 *   output allowance out) against the same per-session budget as
 *   zkapi_delegate and is refused when it does not fit; the reported cost
 *   replaces the reservation when the turn ends.
 */

import { randomUUID } from "node:crypto";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { streamSimple as openAIStreamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import {
    createAssistantMessageEventStream,
    type AssistantMessage,
    type AssistantMessageEventStream,
} from "@earendil-works/pi-ai";

import type { ZkapiEgressRecord } from "./audit-sink.ts";
import { usd, type SessionBudget } from "./budget.ts";
import { readClientProfile, type ClientProfile } from "./clientd.ts";
import type { ZkapiConfig } from "./config.ts";
import { tokensForBytes, worstCaseUsd } from "./pricing.ts";

export const PROVIDER_ID = "zkapi";
const PROVIDER_NAME = "zkAPI (private, paid from your Sepolia note)";
/** Saved by /login; not a secret (clientd needs no key on loopback). */
export const LOCAL_CREDENTIAL = "zkapi-local";
const CREDENTIAL_LIFETIME_MS = 365 * 24 * 60 * 60_000;
const DEFAULT_ORIGIN = "http://127.0.0.1:8787";
const CONTEXT_WINDOW = 128_000;
const MAX_OUTPUT_TOKENS = 8_192;
const EGRESS_DEST = "openrouter.ai (Tor, zkAPI)";

type StreamFn = typeof openAIStreamSimple;
type Model = Parameters<StreamFn>[0];
type Context = Parameters<StreamFn>[1];
type Options = Parameters<StreamFn>[2];

export interface ProviderDeps {
    config(): ZkapiConfig;
    budget: SessionBudget;
    healthy(profile: ClientProfile): Promise<boolean>;
    /** The model's coarse per-call cap from clientd's catalog (for models without a price). */
    capFor(profile: ClientProfile, modelId: string): Promise<number | undefined>;
    record(entry: ZkapiEgressRecord): void;
    /** Called after the budget changed (footer). */
    changed(): void;
    /**
     * Called after a successful /login: switch the session to a zkAPI model.
     * Pi saves the credential only after login() returns, so this runs later.
     */
    afterLogin?(): void;
    /** Tests replace the OpenAI-compatible streamer. */
    stream?: StreamFn;
}

/** The zkAPI model to switch to: clientd's default when listed, else the first listed. */
export function defaultZkapiModel(config: ZkapiConfig, defaultModel?: string): string | undefined {
    const ids = providerModels(config, defaultModel).map((model) => model.id);
    return defaultModel && ids.includes(defaultModel) ? defaultModel : ids[0];
}

/** Model entries for Pi: the allowed models, priced from models.txt. */
export function providerModels(config: ZkapiConfig, defaultModel?: string) {
    const ids = [...(config.allowedModels ?? config.modelPrices.keys())];
    if (!ids.length && defaultModel) ids.push(defaultModel);
    return ids.map((id) => {
        const price = config.modelPrices.get(id);
        return {
            id,
            name: `${id} · zkAPI${price ? "" : " (no price in models.txt)"}`,
            reasoning: price?.reasoning ?? false,
            input: ["text"] as ("text" | "image")[],
            cost: { input: price?.inputPerM ?? 0, output: price?.outputPerM ?? 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: CONTEXT_WINDOW,
            maxTokens: MAX_OUTPUT_TOKENS,
            // clientd forwards to OpenRouter. No session-affinity header: it would
            // give the provider a stable ID across zkAPI's unlinkable keys.
            compat: {
                supportsStore: false,
                supportsDeveloperRole: false,
                maxTokensField: "max_tokens" as const,
                thinkingFormat: "openrouter" as const,
                sendSessionAffinityHeaders: false,
            },
        };
    });
}

function failedMessage(model: Model, reason: string): AssistantMessage {
    return {
        role: "assistant",
        content: [],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "error",
        errorMessage: reason,
        timestamp: Date.now(),
    };
}

type Gate = { ok: true; chargeUsd: number } | { ok: false; reason: string };

/** Check one provider turn and reserve its worst case under `callId`. */
export async function gateTurn(
    callId: string,
    model: Model,
    context: Context,
    options: Options,
    deps: ProviderDeps,
): Promise<Gate> {
    const config = deps.config();
    let profile: ClientProfile;
    try {
        profile = readClientProfile(config.clientDir);
    } catch (error) {
        return { ok: false, reason: (error as Error).message };
    }
    if (!profile.torRouting) {
        return {
            ok: false,
            reason: "zkapi-clientd is not on Tor routing (config --relay-url tor://127.0.0.1:9050); nothing was sent",
        };
    }
    if (config.allowedModels && !config.allowedModels.includes(model.id)) {
        return {
            ok: false,
            reason: `${model.id} is not in your allowed zkAPI models (${config.allowedModelsSource}); nothing was sent`,
        };
    }
    if (!(await deps.healthy(profile).catch(() => false))) {
        return {
            ok: false,
            reason: `zkapi-clientd serve is not answering on ${profile.origin}; start it with make zkapi-up. Nothing was sent`,
        };
    }
    const price = config.modelPrices.get(model.id);
    let charge: number;
    if (price) {
        const input = tokensForBytes(Buffer.byteLength(JSON.stringify(context), "utf8"));
        charge = worstCaseUsd(price, input, options?.maxTokens ?? model.maxTokens);
    } else {
        const cap = await deps.capFor(profile, model.id).catch(() => undefined);
        if (cap === undefined)
            return {
                ok: false,
                reason: `${model.id} has no price in models.txt and clientd's catalog has no cap for it; nothing was sent`,
            };
        charge = cap;
    }
    const before = deps.budget.snapshot();
    if (!deps.budget.charge(callId, charge)) {
        return {
            ok: false,
            reason:
                `this turn may cost up to ${usd(charge)} and the session zkAPI budget has ${usd(before.remainingUsd)} of ${usd(before.limitUsd)} left; ` +
                "raise it with /zkapi budget <usd> or start a new session. Nothing was sent",
        };
    }
    return { ok: true, chargeUsd: charge };
}

/** Pi streamSimple for zkAPI models: gate, then the stock OpenAI-compatible streamer against clientd. */
export function zkapiStream(deps: ProviderDeps): StreamFn {
    return (model, context, options) => {
        const out: AssistantMessageEventStream = createAssistantMessageEventStream();
        const callId = `zkapi-turn-${randomUUID()}`;
        void (async () => {
            const gate = await gateTurn(callId, model, context, options, deps);
            if (!gate.ok) {
                deps.record({
                    dest: EGRESS_DEST,
                    purpose: `chat (${model.id})`,
                    status: "blocked",
                    detail: gate.reason,
                });
                out.push({ type: "error", reason: "error", error: failedMessage(model, `zkAPI: ${gate.reason}`) });
                out.end();
                return;
            }
            deps.changed();
            let finished = false;
            try {
                for await (const event of (deps.stream ?? openAIStreamSimple)(model, context, options)) {
                    if (event.type === "done" || event.type === "error") {
                        const message = event.type === "done" ? event.message : event.error;
                        const cost = message.usage?.cost?.total;
                        // A finished turn reports its cost. A failed one without usage may
                        // still have been charged: keep the reservation.
                        if (event.type === "done" && typeof cost === "number" && Number.isFinite(cost))
                            deps.budget.adjust(callId, cost);
                        else deps.budget.settle(callId);
                        finished = true;
                        deps.record({
                            dest: EGRESS_DEST,
                            purpose: `chat (${model.id})`,
                            status:
                                event.type === "done"
                                    ? "ok"
                                    : event.reason === "aborted"
                                      ? "aborted, may be charged"
                                      : "error, may be charged",
                            detail:
                                event.type === "done"
                                    ? `${message.usage.totalTokens} tokens, ${usd(cost ?? 0)}`
                                    : `reserved ${usd(gate.chargeUsd)}`,
                        });
                        deps.changed();
                    }
                    out.push(event);
                }
            } catch (error) {
                if (!finished) {
                    deps.budget.settle(callId);
                    deps.changed();
                    out.push({
                        type: "error",
                        reason: "error",
                        error: failedMessage(model, `zkAPI: ${(error as Error).message}`),
                    });
                }
            }
            out.end();
        })();
        return out;
    };
}

/** Register the zkAPI provider: /login entry, /model entries, gated streaming. */
export function registerZkapiProvider(pi: ExtensionAPI, deps: ProviderDeps): void {
    const config = deps.config();
    let profile: ClientProfile | undefined;
    try {
        profile = readClientProfile(config.clientDir);
    } catch {
        profile = undefined;
    }
    const stream = zkapiStream(deps);
    pi.registerProvider(PROVIDER_ID, {
        name: PROVIDER_NAME,
        baseUrl: `${profile?.origin ?? DEFAULT_ORIGIN}/v1`,
        api: "openai-completions",
        models: providerModels(config, profile?.defaultModel),
        // Every model of this provider is registered with api "openai-completions".
        streamSimple: (model, context, options) => stream(model as Model, context, options),
        oauth: {
            name: PROVIDER_NAME,
            async login(callbacks) {
                callbacks.onProgress?.("Checking your local zkapi-clientd…");
                const current = readClientProfile(deps.config().clientDir);
                if (!current.torRouting)
                    throw new Error(
                        "zkapi-clientd is not on Tor routing; run make zkapi-client-config (see docs/zkapi-operations.md)",
                    );
                if (!(await deps.healthy(current).catch(() => false))) {
                    throw new Error(
                        `zkapi-clientd serve is not answering on ${current.origin}; start the operator and client with make zkapi-up, then /login again`,
                    );
                }
                callbacks.onProgress?.(
                    "zkapi-clientd is ready. Switching this session to a zkAPI model; each turn is paid from your private note.",
                );
                deps.afterLogin?.();
                return {
                    access: LOCAL_CREDENTIAL,
                    refresh: LOCAL_CREDENTIAL,
                    expires: Date.now() + CREDENTIAL_LIFETIME_MS,
                };
            },
            async refreshToken(credentials) {
                return { ...credentials, expires: Date.now() + CREDENTIAL_LIFETIME_MS };
            },
            getApiKey() {
                try {
                    return readClientProfile(deps.config().clientDir).apiKey ?? LOCAL_CREDENTIAL;
                } catch {
                    return LOCAL_CREDENTIAL;
                }
            },
        },
    });
}
