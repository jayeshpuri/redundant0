/**
 * In-memory placeholder mapping and scrubbers.
 */

import {
  DEGRADED_TEST_RE,
  EXACT_PLACEHOLDER_RE,
  NUMBERED_TEST_RE,
  PLACEHOLDER_PATTERN,
  type UiLike,
} from "./config.ts";

export const state = {
  ui: undefined as UiLike | undefined,
  mapping: new Map<string, string>(),
  rawToPlaceholder: new Map<string, string>(),
  textScrub: undefined as RegExp | undefined,
  numericScrub: undefined as RegExp | undefined,
  degradedReason: undefined as string | undefined,
  warnedDegraded: false,
  restartCount: 0,
  lastStderr: "",
};

export function resetSessionState(): void {
  state.mapping = new Map();
  state.rawToPlaceholder = new Map();
  state.textScrub = undefined;
  state.numericScrub = undefined;
  state.degradedReason = undefined;
  state.warnedDegraded = false;
  state.restartCount = 0;
  state.lastStderr = "";
}

export function updateMapping(next: Record<string, string> | undefined): void {
  if (!next) return;
  let changed = false;
  for (const [key, value] of Object.entries(next)) {
    const normalized = key.replace(/\s+/g, "").toUpperCase();
    if (state.mapping.get(normalized) !== value) {
      state.mapping.set(normalized, value);
      changed = true;
    }
  }
  if (changed) rebuildScrubbers();
}

function rebuildScrubbers(): void {
  state.rawToPlaceholder = new Map();
  const values = new Map<string, string>();
  for (const [placeholder, raw] of state.mapping) {
    if (typeof raw !== "string" || raw.trim().length < 3) continue;
    if (!values.has(raw)) values.set(raw, placeholder);
  }

  const entries = [...values.entries()]
    .sort((left, right) => right[0].length - left[0].length)
    .slice(0, 500);

  const numeric: string[] = [];
  const text: string[] = [];
  for (const [raw, placeholder] of entries) {
    state.rawToPlaceholder.set(raw, placeholder);
    state.rawToPlaceholder.set(raw.toLowerCase(), placeholder);
    (isNumericValue(raw) ? numeric : text).push(escapeRegExp(raw));
  }

  state.numericScrub = numeric.length
    ? new RegExp(`(?<![\\d,])(${numeric.join("|")})(?![\\d,])`, "g")
    : undefined;
  state.textScrub = text.length
    ? new RegExp(
        `(?<![\\p{L}\\p{N}_])(${text.join("|")})(?![\\p{L}\\p{N}_])`,
        "giu",
      )
    : undefined;
}

function isNumericValue(value: string): boolean {
  return /^[₹$€£]?\s?\d/.test(value);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function scrubText(text: string): string {
  if (!text || state.mapping.size === 0) return text;
  let out = text;
  if (state.numericScrub) {
    out = out.replace(
      state.numericScrub,
      (match) =>
        state.rawToPlaceholder.get(match) ??
        state.rawToPlaceholder.get(match.toLowerCase()) ??
        match,
    );
  }
  if (state.textScrub) {
    out = out.replace(
      state.textScrub,
      (match) =>
        state.rawToPlaceholder.get(match) ??
        state.rawToPlaceholder.get(match.toLowerCase()) ??
        match,
    );
  }
  return out;
}

export function restoreText(text: string): string {
  if (!text || state.mapping.size === 0) return text;
  let out = text.replace(
    new RegExp(PLACEHOLDER_PATTERN, "g"),
    (whole: string, name: string, digits: string) =>
      state.mapping.get(`[${name.toUpperCase()}_${digits}]`) ?? whole,
  );
  out = out.replace(
    EXACT_PLACEHOLDER_RE,
    (whole) =>
      state.mapping.get(whole.replace(/\s+/g, "").toUpperCase()) ??
      state.mapping.get(whole) ??
      whole,
  );
  return out;
}

export function hasPlaceholder(text: string): boolean {
  return NUMBERED_TEST_RE.test(text) || DEGRADED_TEST_RE.test(text);
}

export function collectPlaceholders(
  text: string,
): Array<{ key: string; placeholder: string }> {
  const pattern = new RegExp(PLACEHOLDER_PATTERN, "g");
  const out: Array<{ key: string; placeholder: string }> = [];
  for (const match of text.matchAll(pattern)) {
    out.push({
      key: `[${match[1].toUpperCase()}_${match[2]}]`,
      placeholder: match[0],
    });
  }
  return out;
}

export function restoreValue(value: unknown): unknown {
  if (typeof value === "string") return restoreText(value);
  if (Array.isArray(value)) return value.map(restoreValue);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = restoreValue(item);
    return out;
  }
  return value;
}
