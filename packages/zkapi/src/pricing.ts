/**
 * Worst-case cost of one zkAPI call, from the model's OpenRouter prices.
 *
 * zkapi-clientd's catalog only gives a coarse per-call cap ($1.00 even for a
 * model that costs a few hundredths of a cent), and a delegation result
 * carries no price. Counting every call at its cap made any session budget
 * under $1 block every call. With the prices from models.txt we count the most
 * the call can cost instead: all input at the input price plus the full output
 * allowance at the output price, with a safety margin, and never more than the
 * cap (the key clientd mints cannot spend more).
 */

import type { ModelPrice } from "./config.ts";

/** clientd's default output allowance for a delegation without max_output_tokens. */
export const DEFAULT_DELEGATE_OUTPUT_TOKENS = 4096;
/** Tokens clientd and the provider add around a delegation's task and context. */
const DELEGATE_OVERHEAD_TOKENS = 1_000;
/** Covers tokenizer differences and price changes since models.txt was written. */
const SAFETY_MARGIN = 1.25;
/** Never count a call below this (a rounding floor, not a price). */
const MIN_USD = 0.000_001;

/** Conservative token count: ~3 UTF-8 bytes per token (real text averages ~4). */
export function tokensForBytes(bytes: number): number {
    return Math.ceil(Math.max(0, bytes) / 3);
}

/** The most `inputTokens` in and `outputTokens` out can cost, capped at `capUsd` when given. */
export function worstCaseUsd(price: ModelPrice, inputTokens: number, outputTokens: number, capUsd?: number): number {
    const raw = (inputTokens * price.inputPerM + outputTokens * price.outputPerM) / 1_000_000;
    const estimate = Math.max(MIN_USD, raw * SAFETY_MARGIN);
    return capUsd !== undefined && capUsd > 0 ? Math.min(estimate, capUsd) : estimate;
}

/** Worst case of one delegation (task + context in, max_output_tokens out). */
export function delegationWorstCaseUsd(
    price: ModelPrice,
    args: { task: string; context?: string; max_output_tokens?: number },
    capUsd?: number,
): number {
    const bytes = Buffer.byteLength(args.task, "utf8") + Buffer.byteLength(args.context ?? "", "utf8");
    const input = tokensForBytes(bytes) + DELEGATE_OVERHEAD_TOKENS;
    return worstCaseUsd(price, input, args.max_output_tokens ?? DEFAULT_DELEGATE_OUTPUT_TOKENS, capUsd);
}
