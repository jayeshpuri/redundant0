/**
 * Client for OpenRouter's Decisions API (`POST /api/alpha/decisions`), which
 * serves Jev (`typesafe/jev-1.13`) and other structured-decision models.
 *
 * Jev does not generate text. It reads `state` and answers typed `questions`
 * (Noul, Choice, Score) with validated probabilities, so a broken or
 * malformed response throws here rather than silently becoming an allow.
 */

import { z } from "zod";

import {
    OPENROUTER_DECISIONS_URL,
    TIMEOUT_MS,
    ZKAPI_TIMEOUT_MS,
    customDecisionsApiKey,
    customDecisionsUrl,
    decisionModel,
    parseDecisionsUrl,
} from "./config.ts";
import { scrubSecrets } from "./scrub.ts";
import { viaZkapi, zkapiDecisions } from "./zkapi-route.ts";

function decisionsTarget(apiKey: string | undefined): { url: string; timeoutMs: number; dest: string; key?: string } {
    const custom = customDecisionsUrl();
    if (custom) {
        let url: URL;
        try {
            url = parseDecisionsUrl(custom);
        } catch (error) {
            throw new DecisionHookApiError((error as Error).message);
        }
        return {
            url: url.href,
            timeoutMs: TIMEOUT_MS,
            dest: `custom decisions (${url.origin})`,
            key: customDecisionsApiKey(url),
        };
    }
    if (!viaZkapi()) {
        if (!apiKey) throw new DecisionHookApiError("No OpenRouter API key is available");
        return { url: OPENROUTER_DECISIONS_URL, timeoutMs: TIMEOUT_MS, dest: "openrouter/jev", key: apiKey };
    }
    const route = zkapiDecisions();
    if (!route.ok) throw new DecisionHookApiError(`Decision Hook via zkAPI: ${route.reason}`);
    return { url: route.url, timeoutMs: ZKAPI_TIMEOUT_MS, dest: "zkapi/jev (Tor)", key: route.credential };
}

export interface NoulQuestion {
    type: "noul";
    instructions: string;
    criteria?: Record<string, string>;
}

export interface ChoiceQuestion {
    type: "choice";
    instructions: string;
    criteria: Record<string, string>;
}

export interface ScoreQuestion {
    type: "score";
    instructions: string;
    criteria: string[];
}

export type Question = NoulQuestion | ChoiceQuestion | ScoreQuestion;

const noulAnswerSchema = z.object({
    type: z.literal("noul"),
    noul: z.number().min(0).max(1),
});

const choiceAnswerSchema = z.object({
    type: z.literal("choice"),
    choice: z.string(),
    confidence: z.number().min(0).max(1).optional(),
    probabilities: z.record(z.string(), z.number().min(0).max(1)),
});

const scoreAnswerSchema = z.object({
    type: z.literal("score"),
    score: z.number(),
    confidence: z.number().min(0).max(1).optional(),
    probabilities: z.record(z.string(), z.number().min(0).max(1)),
    legend: z.record(z.string(), z.string()).optional(),
});

const answerSchema = z.discriminatedUnion("type", [noulAnswerSchema, choiceAnswerSchema, scoreAnswerSchema]);

const decisionsResponseSchema = z.object({
    id: z.string().optional(),
    model: z.string().optional(),
    provider: z.string().optional(),
    answers: z.record(z.string(), answerSchema),
    usage: z
        .object({
            input_tokens: z.number().optional(),
            output_tokens: z.number().optional(),
            cost: z.number().optional(),
        })
        .optional(),
});

export type NoulAnswer = z.infer<typeof noulAnswerSchema>;
export type ChoiceAnswer = z.infer<typeof choiceAnswerSchema>;
export type ScoreAnswer = z.infer<typeof scoreAnswerSchema>;
export type Answer = z.infer<typeof answerSchema>;
export type DecisionsResponse = z.infer<typeof decisionsResponseSchema>;

export class DecisionHookApiError extends Error {
    status?: number;

    constructor(message: string, status?: number) {
        super(message);
        this.name = "DecisionHookApiError";
        this.status = status;
    }
}

/** One outbound Jev request, recorded for the egress audit block. */
export interface DecisionHookEgressRecord {
    ts?: string;
    dest: string;
    purpose: string;
    bytes?: number;
    status?: string;
    detail?: string;
}

export type DecisionHookEgressSink = (record: DecisionHookEgressRecord) => void;

let egressSink: DecisionHookEgressSink | undefined;

/** Registered by the audit extension so this module stays independent of it. */
export function setDecisionHookEgressSink(sink: DecisionHookEgressSink | undefined): void {
    egressSink = sink;
}

function emitEgress(record: DecisionHookEgressRecord): void {
    try {
        egressSink?.(record);
    } catch {
        // Egress auditing must never change a security decision.
    }
}

/**
 * Sends `state` and typed `questions` to Jev and returns one validated answer
 * per question key. Throws on a missing API key, a non-2xx response, a
 * timeout, or an answer whose shape or probabilities don't validate, so a
 * broken check can never be mistaken for an allow.
 *
 * The OpenRouter `apiKey` is resolved by the caller — normally via
 * `ctx.modelRegistry.getApiKeyForProvider("openrouter")` or the interactive
 * connect flow in `auth.ts`. Custom and zkAPI routes use their own
 * credentials, never this OpenRouter key.
 */
export async function askDecisionHook(
    state: unknown,
    questions: Record<string, Question>,
    apiKey: string | undefined,
    signal?: AbortSignal,
): Promise<Record<string, Answer>> {
    const target = decisionsTarget(apiKey);

    const controller = new AbortController();
    // Distinguish our own deadline from a caller cancellation (a denied review,
    // a stopped session): both abort the fetch, but only one is a timeout.
    let timedOut = false;
    const timeout = setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, target.timeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort);

    // Every payload is scrubbed here, whatever builder produced it.
    const body = JSON.stringify({ model: decisionModel(), state: scrubSecrets(state), questions });
    const bytes = Buffer.byteLength(body, "utf8");

    let res: Response;
    try {
        res = await fetch(target.url, {
            method: "POST",
            headers: {
                ...(target.key ? { Authorization: `Bearer ${target.key}` } : {}),
                "Content-Type": "application/json",
            },
            body,
            redirect: "error",
            signal: controller.signal,
        });
    } catch (error) {
        emitEgress({
            dest: target.dest,
            purpose: "decisions",
            bytes,
            status: "error",
            detail: timedOut ? "timeout" : signal?.aborted ? "aborted" : (error as Error).message,
        });
        if (timedOut) {
            throw new DecisionHookApiError(`Decisions request timed out after ${target.timeoutMs}ms`);
        }
        if (signal?.aborted) {
            throw new DecisionHookApiError("Decisions request aborted");
        }
        throw new DecisionHookApiError(`Decisions request failed: ${(error as Error).message}`);
    } finally {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", onAbort);
    }

    emitEgress({
        dest: target.dest,
        purpose: "decisions",
        bytes,
        status: String(res.status),
    });

    if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new DecisionHookApiError(`Decisions ${res.status}: ${body.slice(0, 500)}`, res.status);
    }

    let json: unknown;
    try {
        json = await res.json();
    } catch (error) {
        throw new DecisionHookApiError(`Decisions response was not valid JSON: ${(error as Error).message}`);
    }

    const parsed = decisionsResponseSchema.safeParse(json);
    if (!parsed.success) {
        throw new DecisionHookApiError(`Decisions response failed validation: ${parsed.error.message}`);
    }

    const missing = Object.keys(questions).filter((key) => parsed.data.answers[key] === undefined);
    if (missing.length > 0) {
        throw new DecisionHookApiError(`Decision model did not answer: ${missing.join(", ")}`);
    }

    return parsed.data.answers;
}
