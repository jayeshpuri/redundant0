/** Deterministic, model-free redaction preview for the audit tables. */

import { PlaceholderState, anonymizeText } from "../pii/src/engine/anonymize.ts";
import { detectRules } from "../pii/src/engine/rules.ts";

export interface RedactionPreview {
  text: string;
  count: number;
  categories: Record<string, number>;
}

const MAX_PREVIEW_CHARS = 400;

/** Rules-only redaction. A fresh placeholder state keeps rows independent. */
export function redactionPreview(text: string): RedactionPreview {
  if (!text.trim()) return { text, count: 0, categories: {} };
  const clipped =
    text.length > MAX_PREVIEW_CHARS ? `${text.slice(0, MAX_PREVIEW_CHARS)}…` : text;
  const result = anonymizeText(clipped, detectRules(clipped), new PlaceholderState());
  return { text: result.text, count: result.count, categories: result.categories };
}

/**
 * The prompt with every detected value partly masked (`0x7099…79C8`,
 * `al…@…com`), for the "user" column. The raw prompt is never stored in an
 * audit block: those blocks are kept in `/export`.
 */
export function maskedPreview(text: string): string {
  if (!text.trim()) return text;
  const clipped = text.length > MAX_PREVIEW_CHARS ? `${text.slice(0, MAX_PREVIEW_CHARS)}…` : text;
  const spans = detectRules(clipped).sort((a, b) => a.start - b.start);
  let out = "";
  let at = 0;
  for (const span of spans) {
    if (span.start < at) continue;
    const value = clipped.slice(span.start, span.end);
    out += clipped.slice(at, span.start) + (value.length > 12 ? `${value.slice(0, 6)}…${value.slice(-4)}` : `[${span.category}]`);
    at = span.end;
  }
  return out + clipped.slice(at);
}

/** Collapse whitespace and cap a string for a table cell. */
export function clip(value: string, max = 160): string {
  const oneLine = value.replace(/\s+/g, " ").trim();
  if (oneLine.length <= max) return oneLine;
  return `${oneLine.slice(0, max - 1)}…`;
}
