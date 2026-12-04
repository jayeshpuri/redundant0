/**
 * zkAPI paths and limits. Every value can be overridden through the
 * environment; nothing here is secret.
 *
 * State layout (never in git, never in LLM context):
 *
 *   ~/.pi/wallet/zkapi/
 *     operator/   deployer.key, openrouter-management.key, state/clear seeds,
 *                 deployment.json, trusted.json, server.db, indexer/, logs/
 *     client/     zkapi-clientd --config-dir (wallet journals, keys)
 *     bin/        our patched zkapi-clientd + zkapi-walletd + dev setup copy
 *     deployment-public.json   clientd profile
 */

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

function home(): string {
    return process.env.HOME || homedir();
}

function positiveNumber(raw: string | undefined, fallback: number): number {
    if (raw === undefined || raw.trim() === "") return fallback;
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 ? value : fallback;
}

export interface ZkapiConfig {
    /** ~/.pi/wallet/zkapi */
    root: string;
    /** zkapi-clientd --config-dir */
    clientDir: string;
    /** Our patched zkapi-clientd build. */
    clientdBinary: string;
    /** Operator protocol server (zkapi serverd). */
    serverUrl: string;
    /** Operator indexer (zkapi-indexerd). */
    indexerUrl: string;
    /** Per-session spending budget for zkapi_delegate, in USD. */
    sessionBudgetUsd: number;
    /** Calls whose model cap is above this many USD need a human confirm. */
    confirmAboveUsd: number;
    /** Largest amount `/zkapi fund` accepts, in ETH (test ETH; a typo guard). */
    maxFundEth: number;
    /**
     * The only models zkapi_delegate may use (cheap ones, to save the
     * operator's OpenRouter credit), or undefined for any catalog model.
     * ZKAPI_ALLOWED_MODELS (comma or space separated), else
     * $ZKAPI_HOME/models.txt (one ID per line, # comments).
     */
    allowedModels?: string[];
    /** Where allowedModels came from, for messages. */
    allowedModelsSource?: string;
    /**
     * OpenRouter prices of the listed models, from the price columns of
     * models.txt (`<id> <input $/M> <output $/M>`). The guard and the zkAPI
     * provider estimate a call's worst case from them; a model without prices
     * is counted at its coarse per-call cap.
     */
    modelPrices: Map<string, ModelPrice>;
}

/** USD per million tokens. */
export interface ModelPrice {
    inputPerM: number;
    outputPerM: number;
    /** Marked `R`: a reasoning model (bills hidden thinking as output). */
    reasoning: boolean;
}

const MODEL_ID = /^[a-z0-9][a-z0-9._~-]*\/[a-z0-9][a-z0-9._:~-]*$/i;

/** Model IDs from a list: one per line or comma/space separated, # starts a comment. */
export function parseModelList(text: string): string[] {
    const ids = text
        .split("\n")
        .map((line) => line.replace(/#.*/, ""))
        .flatMap((line) => line.split(/[\s,]+/))
        .filter((id) => MODEL_ID.test(id));
    return [...new Set(ids)];
}

const PRICE = /^\d{1,4}(?:\.\d{1,6})?$/;

/**
 * Prices from models.txt lines of the form `<id> <input> <output> [R]`
 * (USD per million tokens, before any `#` comment). Lines without two
 * prices are skipped; the first line for an ID wins.
 */
export function parseModelPrices(text: string): Map<string, ModelPrice> {
    const prices = new Map<string, ModelPrice>();
    for (const raw of text.split("\n")) {
        const [id, input, output, flag] = raw.replace(/#.*/, "").trim().split(/\s+/);
        if (
            !id ||
            !MODEL_ID.test(id) ||
            prices.has(id) ||
            !input ||
            !output ||
            !PRICE.test(input) ||
            !PRICE.test(output)
        )
            continue;
        prices.set(id, { inputPerM: Number(input), outputPerM: Number(output), reasoning: flag === "R" });
    }
    return prices;
}

function allowedModels(
    env: NodeJS.ProcessEnv,
    root: string,
): { list?: string[]; source?: string; prices: Map<string, ModelPrice> } {
    const file = join(root, "models.txt");
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    const prices = parseModelPrices(text);
    if (env.ZKAPI_ALLOWED_MODELS !== undefined && env.ZKAPI_ALLOWED_MODELS.trim() !== "") {
        const list = parseModelList(env.ZKAPI_ALLOWED_MODELS);
        return list.length ? { list, source: "ZKAPI_ALLOWED_MODELS", prices } : { prices };
    }
    const list = parseModelList(text);
    return list.length ? { list, source: file, prices } : { prices };
}

/**
 * The cloud operator's URL when this machine runs only the client
 * ($ZKAPI_HOME/operator/remote.json, written by make zkapi-cloud / zkapi-join).
 */
export function remoteOperatorUrl(root: string): string | undefined {
    try {
        const value = JSON.parse(readFileSync(join(root, "operator", "remote.json"), "utf8")) as { url?: unknown };
        return typeof value.url === "string" && /^https:\/\/[^\s/]+$/.test(value.url.replace(/\/+$/, ""))
            ? value.url.replace(/\/+$/, "")
            : undefined;
    } catch {
        return undefined;
    }
}

/** Read at call time so tests (and `/zkapi` after an env change) see fresh values. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): ZkapiConfig {
    const root = env.ZKAPI_HOME || join(home(), ".pi", "wallet", "zkapi");
    const remote = remoteOperatorUrl(root);
    return {
        root,
        clientDir: env.ZKAPI_CLIENT_DIR || join(root, "client"),
        clientdBinary: env.ZKAPI_CLIENTD_BIN || join(root, "bin", "zkapi-clientd"),
        // Cloud operator: its Caddy serves /health (server) and /indexer/health.
        serverUrl: env.ZKAPI_SERVER_URL || remote || "http://127.0.0.1:3000",
        indexerUrl: env.ZKAPI_INDEXER_URL || (remote ? `${remote}/indexer` : "http://127.0.0.1:3001"),
        sessionBudgetUsd: positiveNumber(env.ZKAPI_SESSION_BUDGET_USD, 1),
        confirmAboveUsd: positiveNumber(env.ZKAPI_CONFIRM_ABOVE_USD, 0.25),
        maxFundEth: positiveNumber(env.ZKAPI_MAX_FUND_ETH, 0.1),
        ...(() => {
            const { list, source, prices } = allowedModels(env, root);
            return list
                ? { allowedModels: list, allowedModelsSource: source, modelPrices: prices }
                : { modelPrices: prices };
        })(),
    };
}

/** zkapi-clientd's strict delegation bounds (oa-clientd pkg/server/delegate.go). */
export const MAX_TASK_BYTES = 32 << 10;
export const MAX_CONTEXT_BYTES = 192 << 10;
export const MAX_OUTPUT_TOKENS = 32768;
export const DELEGATE_FIELDS = new Set(["task", "context", "model", "max_output_tokens", "reasoning_effort"]);
export const REASONING_EFFORTS = new Set(["low", "medium", "high"]);

/** MCP tool names as zkapi-clientd's adapter registers them. */
export const DELEGATE_TOOL = "zkapi_delegate";
export const LIST_MODELS_TOOL = "zkapi_list_models";

/** The label the wallet approval shows for a funding transfer. */
export const FUNDING_LABEL = "zkAPI note funding (your local zkapi-clientd)";

/** Same normalization as Decision Hook/audit: `mcp__zkapi__zkapi_delegate` → `zkapi_delegate`. */
export function normalizeToolName(name: string): string {
    const normalized = name.trim().toLowerCase();
    const segments = normalized.split("__");
    return segments.length > 1 ? segments[segments.length - 1]! : normalized;
}
