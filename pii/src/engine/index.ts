/**
 * In-process PII engines: ONNX NER plus deterministic rules, and a rules-only
 * engine for tests and degraded operation.
 */

import { DEFAULT_MODEL_DIR, MODEL_NAME } from "./config.ts";
import { anonymizeText, PlaceholderState } from "./anonymize.ts";
import { detectModel, loadModel, type ModelAssets } from "./model.ts";
import { detectRules } from "./rules.ts";
import type {
  AnonymizeResult,
  EngineStatus,
  PiiEngine,
  SanitizeResult,
} from "./types.ts";

const CACHE_CAPACITY = 256;
const SKIPPED_MARKER = "[PII scan skipped: {omitted} chars omitted]";
const TRUNCATION_MARKER =
  "\n\n[PII scan truncated: {scanned} of {total} chars scanned, " +
  "{omitted} chars omitted. Read a smaller range to inspect the rest.]";

interface CachedScan {
  text: string;
  count: number;
  categories: Record<string, number>;
}

function findScanCut(text: string, limit: number): number {
  if (limit >= text.length) return text.length;
  const floor = Math.max(0, limit - 128);
  for (let index = limit; index > floor; index -= 1) {
    const char = text[index - 1];
    if (char === "\n" || char === "." || char === "," || char === ";" || char === " ") {
      return index;
    }
  }
  return 0;
}

abstract class BaseEngine implements PiiEngine {
  protected readonly state = new PlaceholderState();
  protected readonly cache = new Map<string, CachedScan>();
  protected readonly maxChars: number | undefined;
  protected readyFlag = false;

  constructor(options: { maxChars?: number } = {}) {
    // Match the Python pipeline's 30k-character tool-result budget by default.
    this.maxChars = options.maxChars ?? 30_000;
  }

  get ready(): boolean {
    return this.readyFlag;
  }

  get mapping(): Record<string, string> {
    return Object.fromEntries(this.state.mapping);
  }

  importMapping(mapping: Record<string, string>): void {
    for (const [placeholder, raw] of Object.entries(mapping)) {
      this.state.mapping.set(placeholder, raw);
      this.state.rawToPlaceholder.set(raw, placeholder);
      const match = /^\[([A-Z0-9_]+)_(\d+)\]$/.exec(placeholder);
      if (!match) continue;
      const category = match[1]!;
      const index = Number(match[2]);
      this.state.counters.set(
        category,
        Math.max(this.state.counters.get(category) ?? 0, index),
      );
    }
  }

  abstract get status(): EngineStatus;

  abstract load(): Promise<void>;
  abstract detect(text: string): Promise<AnonymizeResult>;

  async anonymize(text: string): Promise<AnonymizeResult> {
    if (!this.readyFlag) throw new Error("PII engine is not ready");
    return this.detect(text);
  }

  async reset(): Promise<void> {
    this.state.reset();
    this.cache.clear();
  }

  async dispose(): Promise<void> {
    this.readyFlag = false;
  }

  protected async scanText(
    text: string,
    stats: { entities: number; categories: Record<string, number>; cacheHits: number },
  ): Promise<string> {
    if (!text) return text;
    const cached = this.cache.get(text);
    if (cached) {
      stats.cacheHits += 1;
      stats.entities += cached.count;
      for (const [category, count] of Object.entries(cached.categories)) {
        stats.categories[category] = (stats.categories[category] ?? 0) + count;
      }
      return cached.text;
    }

    const result = await this.detect(text);
    if (this.cache.size >= CACHE_CAPACITY) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(text, {
      text: result.text,
      count: result.count,
      categories: result.categories,
    });
    stats.entities += result.count;
    for (const [category, count] of Object.entries(result.categories)) {
      stats.categories[category] = (stats.categories[category] ?? 0) + count;
    }
    return result.text;
  }

  async sanitize(value: unknown): Promise<SanitizeResult> {
    if (!this.readyFlag) throw new Error("PII engine is not ready");
    const started = Date.now();
    const stats = { entities: 0, categories: {} as Record<string, number>, cacheHits: 0 };
    const budget = { limit: this.maxChars, scanned: 0, omitted: 0 };

    const scanString = async (text: string): Promise<string> => {
      if (!text) return text;
      const limit = budget.limit;
      if (limit !== undefined) {
        const remaining = limit - budget.scanned;
        if (remaining <= 0) {
          budget.omitted += text.length;
          return SKIPPED_MARKER.replace("{omitted}", String(text.length));
        }
        if (text.length > remaining) {
          const cut = findScanCut(text, remaining);
          const omitted = text.length - cut;
          budget.scanned += cut;
          budget.omitted += omitted;
          const head = cut > 0 ? await this.scanText(text.slice(0, cut), stats) : "";
          return (
            head +
            TRUNCATION_MARKER.replace("{scanned}", String(cut))
              .replace("{total}", String(text.length))
              .replace("{omitted}", String(omitted))
          );
        }
      }
      budget.scanned += text.length;
      return this.scanText(text, stats);
    };

    const walk = async (node: unknown): Promise<unknown> => {
      if (typeof node === "string") return scanString(node);
      if (Array.isArray(node)) {
        const out: unknown[] = [];
        for (const item of node) out.push(await walk(item));
        return out;
      }
      if (node && typeof node === "object") {
        const out: Record<string, unknown> = {};
        for (const [key, item] of Object.entries(node)) out[key] = await walk(item);
        return out;
      }
      return node;
    };

    const sanitized = await walk(value);
    return {
      value: sanitized,
      mapping: Object.fromEntries(this.state.mapping),
      truncated: budget.omitted > 0,
      scannedChars: budget.scanned,
      omittedChars: budget.omitted,
      count: stats.entities,
      categories: stats.categories,
      cacheHits: stats.cacheHits,
      elapsedMs: Date.now() - started,
    };
  }
}

export class OnnxPiiEngine extends BaseEngine {
  private assets: ModelAssets | undefined;
  private readonly modelDir: string;

  constructor(options: { maxChars?: number; modelDir?: string } = {}) {
    super(options);
    this.modelDir = options.modelDir ?? DEFAULT_MODEL_DIR;
  }

  get status(): EngineStatus {
    return {
      ready: this.readyFlag,
      model: MODEL_NAME,
      maxChars: this.maxChars,
    };
  }

  async load(): Promise<void> {
    this.assets = await loadModel(this.modelDir);
    this.readyFlag = true;
  }

  async detect(text: string): Promise<AnonymizeResult> {
    if (!this.assets) throw new Error("PII model is not loaded");
    const modelSpans = await detectModel(text, this.assets);
    const ruleSpans = detectRules(text);
    return anonymizeText(text, [...ruleSpans, ...modelSpans], this.state);
  }

  async dispose(): Promise<void> {
    this.assets = undefined;
    await super.dispose();
  }
}

export class RulesPiiEngine extends BaseEngine {
  get status(): EngineStatus {
    return {
      ready: this.readyFlag,
      fake: true,
      maxChars: this.maxChars,
    };
  }

  async load(): Promise<void> {
    this.readyFlag = true;
  }

  async detect(text: string): Promise<AnonymizeResult> {
    return anonymizeText(text, detectRules(text), this.state);
  }
}
