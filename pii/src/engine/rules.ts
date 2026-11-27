/**
 * Deterministic recognizers for structured identifiers. Redaction is
 * intentionally high precision and needs no model.
 *
 * Kept categories: wallet addresses (`0x`, `0zk`, ENS), email addresses, phone
 * numbers, and IPv4 addresses. Everything else is intentionally ignored.
 */

import type { DetectedSpan } from "./types.ts";

function push(
  out: DetectedSpan[],
  text: string,
  match: RegExpExecArray,
  category: string,
  score = 1,
): void {
  const original = match[0];
  const raw = original.trim();
  if (!raw) return;
  const leading = original.length - original.trimStart().length;
  const start = match.index + leading;
  out.push({ start, end: start + raw.length, category, score, source: "rule" });
}

function ipv4Valid(value: string): boolean {
  const parts = value.split(".");
  return (
    parts.length === 4 &&
    parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
  );
}

export function detectRules(text: string): DetectedSpan[] {
  const out: DetectedSpan[] = [];

  for (const match of text.matchAll(
    /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
  )) {
    push(out, text, match, "EMAIL_ADDRESS");
  }

  for (const match of text.matchAll(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g)) {
    if (ipv4Valid(match[0])) push(out, text, match, "IP_ADDRESS");
  }

  for (const match of text.matchAll(/\b0x[a-fA-F0-9]{40}\b/g)) {
    push(out, text, match, "CRYPTO_WALLET_ADDRESS");
  }

  // Railgun 0zk addresses are Bech32m ("0zk" + separator "1" + data in the
  // bech32 charset, which includes "0"), 127 characters for a v1 address.
  for (const match of text.matchAll(/\b0zk1[02-9ac-hj-np-z]{98,123}\b/gi)) {
    push(out, text, match, "CRYPTO_WALLET_ADDRESS");
  }

  for (const match of text.matchAll(/\b(?:[a-z0-9-]+\.)+eth\b/gi)) {
    push(out, text, match, "CRYPTO_WALLET_ADDRESS");
  }

  for (const match of text.matchAll(/\b(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,4}\)?[\s.-]?){2,5}\d{2,4}\b/g)) {
    const raw = match[0].trim();
    // Numeric dates look like phone numbers; they are not phone numbers.
    if (
      /^\d{4}-\d{2}-\d{2}$/.test(raw) ||
      /^\d{1,2}[/-]\d{1,2}[/-]\d{2,4}$/.test(raw)
    ) {
      continue;
    }
    // An IPv4 address is not a phone number.
    if (ipv4Valid(raw)) continue;
    const digits = raw.replace(/\D/g, "");
    const hasFormatting = /[+\-().\s]/.test(raw);
    if (!hasFormatting && digits.length > 10) {
      continue;
    }
    if (digits.length >= 7 && digits.length <= 15) {
      push(out, text, match, "PHONE_NUMBER", 0.8);
    }
  }

  for (const match of text.matchAll(
    /(?<![\d+])(?:(?:\+91|0)[\s.-]?)?(?:[6-9]\d{9}|[6-9]\d{4}[\s.-]\d{5})(?!\d)/g,
  )) {
    push(out, text, match, "PHONE_NUMBER", 0.98);
  }

  return out;
}
