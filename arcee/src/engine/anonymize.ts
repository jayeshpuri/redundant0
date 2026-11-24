/**
 * Span merging, placeholder allocation, and text replacement.
 */

import type { AnonymizeResult, DetectedSpan } from "./types.ts";

export class PlaceholderState {
  mapping = new Map<string, string>();
  rawToPlaceholder = new Map<string, string>();
  counters = new Map<string, number>();

  reset(): void {
    this.mapping = new Map();
    this.rawToPlaceholder = new Map();
    this.counters = new Map();
  }

  placeholderFor(category: string, raw: string): string {
    const existing = this.rawToPlaceholder.get(raw);
    if (existing) return existing;

    const normalized = category.replace(/[^A-Z0-9_]/gi, "_").toUpperCase();
    const next = (this.counters.get(normalized) ?? 0) + 1;
    this.counters.set(normalized, next);
    const placeholder = `[${normalized}_${next}]`;
    this.rawToPlaceholder.set(raw, placeholder);
    this.mapping.set(placeholder, raw);
    return placeholder;
  }
}

/**
 * Prefer deterministic rules over the model when they overlap. A rule match
 * such as an email or a validated card number is generally more precise than
 * a token-classification boundary.
 */
export function mergeSpans(spans: DetectedSpan[]): DetectedSpan[] {
  const sorted = [...spans].sort(
    (left, right) =>
      left.start - right.start ||
      right.end - left.end ||
      (left.source === "rule" ? -1 : 1) - (right.source === "rule" ? -1 : 1),
  );

  const merged: DetectedSpan[] = [];
  for (const span of sorted) {
    const last = merged.at(-1);
    if (!last || span.start >= last.end) {
      merged.push({ ...span });
      continue;
    }

    if (span.source === "rule" && last.source !== "rule") {
      merged[merged.length - 1] = { ...span };
      continue;
    }
    if (last.source === "rule" && span.source !== "rule") continue;

    if (span.category === last.category) {
      last.end = Math.max(last.end, span.end);
      last.score = Math.max(last.score, span.score);
      continue;
    }

    const spanLength = span.end - span.start;
    const lastLength = last.end - last.start;
    if (spanLength > lastLength) merged[merged.length - 1] = { ...span };
  }

  return merged;
}

export function anonymizeText(
  text: string,
  spans: DetectedSpan[],
  state: PlaceholderState,
): AnonymizeResult {
  const ordered = mergeSpans(spans).sort((left, right) => left.start - right.start);
  const categories: Record<string, number> = {};
  let count = 0;

  const replacements: Array<{ start: number; end: number; placeholder: string }> = [];
  for (const span of ordered) {
    const raw = text.slice(span.start, span.end).trim();
    if (!raw) continue;
    const placeholder = state.placeholderFor(span.category, raw);
    replacements.push({ start: span.start, end: span.end, placeholder });
    categories[span.category] = (categories[span.category] ?? 0) + 1;
    count += 1;
  }

  let output = text;
  for (const replacement of replacements.reverse()) {
    output =
      output.slice(0, replacement.start) +
      replacement.placeholder +
      output.slice(replacement.end);
  }

  return {
    text: output,
    mapping: Object.fromEntries(state.mapping),
    count,
    categories,
  };
}
