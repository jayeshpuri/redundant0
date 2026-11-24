/**
 * GLiNER ONNX backend.
 *
 * Uses the same `knowledgator/gliner-pii-base-v1.0` model and label groups as
 * the Python pipeline, loaded through `@lmoe/gliner-onnx` on onnxruntime-node.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";

import type { GLiNER1ONNXRuntime } from "@lmoe/gliner-onnx";

import {
  CHUNK_CHARS,
  CHUNK_OVERLAP_CHARS,
  DIRECT_MAX_CHARS,
  FINANCE_SPAN_CUE,
  GROUP_THRESHOLDS,
  LABEL_TO_CATEGORY,
  MAX_WIDTH,
  MODEL_DIR,
  MODEL_FILES,
  SCORE_THRESHOLD,
} from "./config.ts";
import type { DetectedSpan } from "./types.ts";

export interface ModelAssets {
  runtime: GLiNER1ONNXRuntime;
  labels: string[];
}

interface TextChunk {
  base: number;
  text: string;
}

const CHUNK_BOUNDARIES = ["\n\n", "\n", ". ", "! ", "? ", "; ", ", "];

const PERSON_BLOCKLIST = new Set([
  "he",
  "she",
  "it",
  "they",
  "we",
  "i",
  "you",
  "his",
  "her",
  "their",
  "my",
  "our",
  "this",
  "that",
  "the",
  "a",
  "an",
  "someone",
  "anyone",
  "person",
  "name",
]);

const GENERIC_LABEL_BLOCKLIST = new Set([
  "iban",
  "ssn",
  "mac",
  "url",
  "upi",
  "pan",
  "ifsc",
  "dob",
  "kyc",
  "account",
  "number",
  "card",
  "email",
  "phone",
  "password",
  "secret",
]);

const EMPLOYMENT_BLOCKLIST = new Set([
  "employed",
  "employment",
  "driver",
  "work",
  "occupation",
]);

/**
 * Code identifiers such as `mcp__pi_wallet__draft_status`, `feeWei`, and
 * `USDC` are not names. The NER model has no schema, so it labels them as
 * people/organizations at low confidence. Ignore identifier-shaped tokens for
 * identity categories; real names (`Alice`, `Alice Smith`, `Acme Corp`) are
 * unaffected.
 */
const CODE_IDENTIFIER =
  /^(?:[a-z][A-Za-z0-9]*[A-Z][A-Za-z0-9]*|[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9_]+)+)$/;

/** Token symbols the model mistakes for organization names. */
const CRYPTO_SYMBOLS = new Set([
  "BNB",
  "BTC",
  "DAI",
  "ETH",
  "MATIC",
  "POL",
  "SOL",
  "USDC",
  "USDT",
  "WETH",
]);

/** A real wallet address or ENS name, not a hash or arbitrary token. */
function isWalletAddress(value: string): boolean {
  return (
    /^0x[0-9a-fA-F]{40}$/.test(value) ||
    /^(?:[a-z0-9-]+\.)+eth$/i.test(value)
  );
}

/** A real unit-suffixed crypto amount, not a bare number. */
function isCryptoAmount(value: string): boolean {
  return /^\d+(?:\.\d+)?\s?(?:eth|btc|usdt|usdc|dai|sol|matic|bnb)$/i.test(
    value.replace(/,/g, ""),
  );
}

/** `"key":` at the start of a JSON object/array entry is schema, not PII. */
function isJsonKey(text: string, start: number, end: number): boolean {
  if (start === 0 || text[start - 1] !== '"') return false;
  if (!/^\s*"\s*:/.test(text.slice(end))) return false;
  const before = text.slice(0, start - 1).trimEnd();
  return before.endsWith("{") || before.endsWith(",");
}

function keepModelSpan(category: string, spanText: string): boolean {
  const raw = spanText.trim();
  const normalized = raw.toLowerCase();
  if (!normalized) return false;
  if (GENERIC_LABEL_BLOCKLIST.has(normalized)) return false;
  if (category === "PERSON" && PERSON_BLOCKLIST.has(normalized)) return false;
  if (category === "EMPLOYMENT_INFORMATION" && EMPLOYMENT_BLOCKLIST.has(normalized)) {
    return false;
  }
  if (category === "CRYPTO_WALLET_ADDRESS") return isWalletAddress(raw);
  if (category === "CRYPTO_AMOUNT") return isCryptoAmount(raw);
  if (
    (category === "PERSON" ||
      category === "ORGANIZATION" ||
      category === "EMPLOYMENT_INFORMATION") &&
    CODE_IDENTIFIER.test(raw)
  ) {
    return false;
  }
  if (
    (category === "PERSON" || category === "ORGANIZATION") &&
    CRYPTO_SYMBOLS.has(raw.toUpperCase())
  ) {
    return false;
  }
  return true;
}

function iterChunks(text: string): TextChunk[] {
  if (text.length <= DIRECT_MAX_CHARS) return [{ base: 0, text }];

  const chunks: TextChunk[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + CHUNK_CHARS, text.length);
    if (end < text.length) {
      const floor = start + Math.max(1, Math.floor(CHUNK_CHARS * 0.6));
      let split = -1;
      for (const boundary of CHUNK_BOUNDARIES) {
        const found = text.lastIndexOf(boundary, end);
        if (found >= floor) split = Math.max(split, found + boundary.length);
      }
      if (split > start) end = split;
    }
    if (end <= start) end = Math.min(start + CHUNK_CHARS, text.length);
    chunks.push({ base: start, text: text.slice(start, end) });
    if (end >= text.length) break;
    start = Math.max(end - CHUNK_OVERLAP_CHARS, start + 1);
  }
  return chunks;
}

export async function loadModel(modelDir = MODEL_DIR): Promise<ModelAssets> {
  const modelPath = join(modelDir, MODEL_FILES.model);
  const tokenizerPath = join(modelDir, MODEL_FILES.tokenizer);
  const tokenizerConfigPath = join(modelDir, MODEL_FILES.tokenizerConfig);
  const glinerConfigPath = join(modelDir, MODEL_FILES.glinerConfig);

  for (const path of [modelPath, tokenizerPath, tokenizerConfigPath, glinerConfigPath]) {
    if (!existsSync(path)) {
      throw new Error(
        `PII model asset missing: ${path}. Run "npm run fetch:pii-model" or set PI_PII_MODEL_DIR.`,
      );
    }
  }

  const { GLiNER1ONNXRuntime, getTokenFromConfig, loadTokenizer } = await import(
    "@lmoe/gliner-onnx"
  );
  const { tokenizer, config: tokenizerConfig } = loadTokenizer(modelDir);
  const sepToken = getTokenFromConfig(tokenizerConfig, "sep_token");
  const sepTokenId = sepToken === null ? undefined : tokenizer.token_to_id(sepToken);

  const wrapped = {
    encode: (text: string): number[] =>
      tokenizer.encode(text, { add_special_tokens: true }).ids,
    sep_token_id: sepTokenId ?? 2,
  };

  const runtime = await GLiNER1ONNXRuntime.create(
    modelDir,
    wrapped,
    { maxWidth: MAX_WIDTH },
    { executionProviders: ["cpu"], graphOptimizationLevel: "all" },
  );

  return {
    runtime,
    labels: Object.keys(LABEL_TO_CATEGORY),
  };
}

function passesFinanceGuard(label: string, span: string): boolean {
  if (label === "bank account" && !/account|\d/i.test(span)) return false;
  if (label === "credit score" && !/\d/.test(span)) return false;
  return FINANCE_SPAN_CUE.test(span) || /\d/.test(span);
}

export async function detectModel(
  text: string,
  assets: ModelAssets,
): Promise<DetectedSpan[]> {
  if (!text.trim()) return [];

  const detected = new Map<string, DetectedSpan>();
  for (const chunk of iterChunks(text)) {
    if (!chunk.text.trim()) continue;
    const entities = await assets.runtime.extractEntities(chunk.text, assets.labels, {
      threshold: SCORE_THRESHOLD,
    });

    for (const entity of entities) {
      const category = LABEL_TO_CATEGORY[entity.label];
      if (!category) continue;
      if (category === "FINANCIAL_INFORMATION" && entity.score < GROUP_THRESHOLDS.finance) {
        continue;
      }
      if (category === "FINANCIAL_INFORMATION" && !passesFinanceGuard(entity.label, entity.text)) {
        continue;
      }
      const start = chunk.base + entity.start;
      const end = chunk.base + entity.end;
      if (end <= start) continue;
      if (isJsonKey(text, start, end)) continue;
      if (!keepModelSpan(category, entity.text)) continue;
      const key = `${start}:${end}:${category}`;
      const existing = detected.get(key);
      if (!existing || existing.score < entity.score) {
        detected.set(key, {
          start,
          end,
          category,
          score: entity.score,
          source: "model",
        });
      }
    }
  }

  return [...detected.values()];
}
