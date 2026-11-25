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

/** Collapse whitespace and cap a string for a table cell. */
export function clip(value: string, max = 160): string {
  const oneLine = value.replace(/\s+/g, " ").trim();
  if (oneLine.length <= max) return oneLine;
  return `${oneLine.slice(0, max - 1)}…`;
}
