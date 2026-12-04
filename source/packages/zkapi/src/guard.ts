/**
 * Spending guard for `zkapi_delegate` (plan decision D11).
 *
 * The clientd MCP adapter has no budget of its own. Before a delegation runs,
 * Pi's `tool_call` hook asks this module, which blocks it when:
 *
 * - the arguments fail validation (known fields only, task ≤ 32 KiB,
 *   context ≤ 192 KiB, a valid model ID, sane token and effort values),
 *   or the task/context carries an obvious secret or wallet identifier;
 * - the profile is missing or not on `tor://` routing (delegation would be
 *   refused anyway; refusing here keeps the message clear);
 * - the daemon is unreachable or its catalog is garbage (fail closed);
 * - the model is unknown to the daemon's catalog;
 * - the session budget cannot cover the call's worst case (from the model's
 *   prices in models.txt; the coarse per-call cap when the price is unknown);
 * - that worst case is above the confirm threshold and the user declines (or
 *   there is no UI to ask).
 */

import { DELEGATE_FIELDS, MAX_CONTEXT_BYTES, MAX_OUTPUT_TOKENS, MAX_TASK_BYTES, REASONING_EFFORTS } from "./config.ts";
import type { ModelPrice } from "./config.ts";
import { validModelId, type CatalogModel, type ClientProfile } from "./clientd.ts";
import { usd, type SessionBudget } from "./budget.ts";
import { delegationWorstCaseUsd } from "./pricing.ts";

export interface DelegateArgs {
    task: string;
    context?: string;
    model?: string;
    max_output_tokens?: number;
    reasoning_effort?: string;
}

export type Validation = { ok: true; args: DelegateArgs } | { ok: false; reason: string };

/**
 * Secrets and wallet identifiers that never belong in a task the provider
 * reads in plain text. Deliberately narrow: hashes and public 0x addresses
 * are common in legitimate code-review context.
 */
const SECRET_PATTERNS: Array<[RegExp, string]> = [
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "a PEM private key"],
    [/\bsk-(?:or-v1-|ant-|proj-)?[A-Za-z0-9_-]{24,}/, "an API key"],
    [/\b0zk1[0-9a-z]{60,}/, "a Railgun 0zk address"],
    [
        /\b(?:private[_ -]?key|mnemonic|seed phrase|recovery phrase)\b\s*[:=]\s*\S{12,}/i,
        "a labelled private key or recovery phrase",
    ],
];

function utf8Bytes(text: string): number {
    return Buffer.byteLength(text, "utf8");
}

function checkText(name: string, value: unknown, limit: number, required: boolean): string | undefined {
    if (value === undefined) return required ? `${name} is required` : undefined;
    if (typeof value !== "string") return `${name} must be a string`;
    if (required && !value.trim()) return `${name} is required`;
    if (utf8Bytes(value) > limit)
        return `${name} is ${utf8Bytes(value)} bytes; the limit is ${limit} bytes (${limit >> 10} KiB)`;
    if (value.includes("\u0000")) return `${name} must not contain NUL characters`;
    return undefined;
}

export function validateDelegateArgs(input: unknown): Validation {
    if (!input || typeof input !== "object" || Array.isArray(input))
        return { ok: false, reason: "arguments must be an object" };
    const record = input as Record<string, unknown>;
    const unknown = Object.keys(record).filter((key) => !DELEGATE_FIELDS.has(key));
    if (unknown.length)
        return {
            ok: false,
            reason: `unknown argument(s): ${unknown.join(", ")}; allowed: ${[...DELEGATE_FIELDS].join(", ")}`,
        };

    const problem =
        checkText("task", record.task, MAX_TASK_BYTES, true) ??
        checkText("context", record.context, MAX_CONTEXT_BYTES, false);
    if (problem) return { ok: false, reason: problem };

    if (record.model !== undefined && record.model !== "" && !validModelId(record.model)) {
        return {
            ok: false,
            reason: "model must be a model ID from zkapi_list_models (no spaces or control characters, ≤ 256 characters)",
        };
    }
    if (typeof record.model === "string" && record.model.toLowerCase().endsWith(":online")) {
        return { ok: false, reason: "web-search (:online) models are not available for delegation" };
    }
    const tokens = record.max_output_tokens;
    if (
        tokens !== undefined &&
        (typeof tokens !== "number" || !Number.isInteger(tokens) || tokens < 1 || tokens > MAX_OUTPUT_TOKENS)
    ) {
        return { ok: false, reason: `max_output_tokens must be an integer from 1 to ${MAX_OUTPUT_TOKENS}` };
    }
    const effort = record.reasoning_effort;
    if (effort !== undefined && (typeof effort !== "string" || !REASONING_EFFORTS.has(effort))) {
        return { ok: false, reason: "reasoning_effort must be low, medium or high" };
    }

    const text = `${record.task as string}\n${(record.context as string | undefined) ?? ""}`;
    for (const [pattern, label] of SECRET_PATTERNS) {
        if (pattern.test(text)) {
            return {
                ok: false,
                reason: `the task or context contains what looks like ${label}; the provider reads every task in plain text, so remove it`,
            };
        }
    }

    return {
        ok: true,
        args: {
            task: record.task as string,
            ...(typeof record.context === "string" ? { context: record.context } : {}),
            ...(typeof record.model === "string" && record.model ? { model: record.model } : {}),
            ...(typeof tokens === "number" ? { max_output_tokens: tokens } : {}),
            ...(typeof effort === "string" ? { reasoning_effort: effort } : {}),
        },
    };
}

export interface GuardDeps {
    /** Throws ZkapiError when there is no usable profile. */
    profile(): ClientProfile;
    healthy(profile: ClientProfile): Promise<boolean>;
    /** Throws when the catalog cannot be read or is garbage. */
    models(profile: ClientProfile): Promise<CatalogModel[]>;
    budget: SessionBudget;
    confirmAboveUsd: number;
    /** When set, the only models allowed (the user's cheap-model list). */
    allowedModels?: string[];
    allowedModelsSource?: string;
    /** OpenRouter prices per model (models.txt); a model without one is counted at its cap. */
    prices?: Map<string, ModelPrice>;
    /** undefined: no UI to ask, which blocks. */
    confirm?: (title: string, message: string) => Promise<boolean>;
}

export type GuardDecision =
    | { allow: true; model: string; capUsd: number; chargeUsd: number; priced: boolean; confirmed: boolean }
    | { allow: false; reason: string; stage: "args" | "profile" | "daemon" | "model" | "budget" | "declined" };

/** Decide one zkapi_delegate call. On allow, its worst case is already charged under `callId`. */
export async function decideDelegation(callId: string, input: unknown, deps: GuardDeps): Promise<GuardDecision> {
    const validation = validateDelegateArgs(input);
    if (!validation.ok) return { allow: false, stage: "args", reason: validation.reason };
    const args = validation.args;

    let profile: ClientProfile;
    try {
        profile = deps.profile();
    } catch (error) {
        return { allow: false, stage: "profile", reason: (error as Error).message };
    }
    if (!profile.torRouting) {
        return {
            allow: false,
            stage: "profile",
            reason: "zkapi-clientd is not on Tor routing; delegation needs `config --relay-url tor://127.0.0.1:9050` (Tor with IsolateSOCKSAuth)",
        };
    }

    if (!(await deps.healthy(profile).catch(() => false))) {
        return {
            allow: false,
            stage: "daemon",
            reason: "zkapi-clientd serve is not reachable on loopback; nothing was sent",
        };
    }
    let catalog: CatalogModel[];
    try {
        catalog = await deps.models(profile);
    } catch (error) {
        return {
            allow: false,
            stage: "daemon",
            reason: `cannot read zkapi-clientd's model catalog: ${(error as Error).message}`,
        };
    }

    const modelId = args.model ?? profile.defaultModel;
    if (!modelId) {
        return {
            allow: false,
            stage: "model",
            reason: "no model given and zkapi-clientd has no default model; pick one from zkapi_list_models",
        };
    }
    if (deps.allowedModels && !deps.allowedModels.includes(modelId)) {
        const shown = deps.allowedModels.slice(0, 8).join(", ") + (deps.allowedModels.length > 8 ? ", …" : "");
        return {
            allow: false,
            stage: "model",
            reason:
                `${args.model === undefined ? `the default model ${modelId}` : `model ${modelId}`} is not in the user's allowed zkAPI models ` +
                `(${deps.allowedModelsSource ?? "allowed list"}), kept to cheap models to save credit; use one of: ${shown}`,
        };
    }
    const model = catalog.find((entry) => entry.id === modelId);
    if (!model) {
        return {
            allow: false,
            stage: "model",
            reason: `model ${modelId} is not in zkapi-clientd's catalog; pick one from zkapi_list_models`,
        };
    }

    const price = deps.prices?.get(model.id);
    const charge = price ? delegationWorstCaseUsd(price, args, model.capUsd) : model.capUsd;
    const basis = price
        ? `at most ${usd(charge)} for this call (from its models.txt price and max_output_tokens ${args.max_output_tokens ?? "default 4096"})`
        : `up to ${usd(charge)} per call (its cap: models.txt has no price for it)`;
    const before = deps.budget.snapshot();
    if (!deps.budget.fits(charge)) {
        return {
            allow: false,
            stage: "budget",
            reason:
                `the session zkAPI budget is ${usd(before.limitUsd)} with ${usd(before.remainingUsd)} left, and ${model.id} ` +
                `may cost ${basis}; the user can raise it with /zkapi budget <usd>`,
        };
    }

    let confirmed = false;
    if (charge > deps.confirmAboveUsd) {
        if (!deps.confirm) {
            return {
                allow: false,
                stage: "declined",
                reason: `a call that may cost ${usd(charge)} needs the user's confirmation and there is no UI to ask`,
            };
        }
        const approved = await deps
            .confirm(
                "zkAPI: paid delegation",
                `Send one task to ${model.id} through zkAPI?\n\n` +
                    `It may cost ${basis} from your private note (usually less).\n` +
                    `Session budget: ${usd(before.spentUsd)} spent of ${usd(before.limitUsd)}.\n` +
                    `The provider reads the task (${Buffer.byteLength(args.task, "utf8")} bytes` +
                    `${args.context ? ` + ${Buffer.byteLength(args.context, "utf8")} bytes context` : ""}) in plain text.`,
            )
            .catch(() => false);
        if (!approved)
            return { allow: false, stage: "declined", reason: "the user declined this paid zkAPI delegation" };
        confirmed = true;
    }

    // Re-check after the (possibly long) confirm: another call may have spent meanwhile.
    if (!deps.budget.charge(callId, charge)) {
        return {
            allow: false,
            stage: "budget",
            reason: "the session zkAPI budget was used up while waiting for confirmation",
        };
    }
    return {
        allow: true,
        model: model.id,
        capUsd: model.capUsd,
        chargeUsd: charge,
        priced: price !== undefined,
        confirmed,
    };
}

/**
 * Errors the daemon or adapter raises before anything reaches the provider
 * (oa-clientd delegatemcp/server): safe to refund. Everything else may have
 * been charged and stays spent.
 */
const PRE_SEND_ERRORS = [
    /Nothing was spent/i,
    /\((?:invalid_task|invalid_context|invalid_model|invalid_delegation|model_not_found|model_budget_unavailable|model_policy_unavailable|delegation_requires_tor|tor_preparation_failed|delegation_unsupported)\)/,
    /must be UTF-8 text of at most/i,
    /^task is required/i,
];

export function isPreSendRejection(text: string): boolean {
    return PRE_SEND_ERRORS.some((pattern) => pattern.test(text));
}
