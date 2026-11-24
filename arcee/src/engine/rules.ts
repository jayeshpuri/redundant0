/**
 * Deterministic recognizers for structured identifiers. These run alongside
 * the ONNX NER model and are intentionally high precision.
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

function pushGroup(
  out: DetectedSpan[],
  match: RegExpExecArray,
  group: number,
  category: string,
  score: number,
): void {
  const raw = match[group];
  if (!raw) return;
  const start = match.index + match[0].indexOf(raw);
  out.push({ start, end: start + raw.length, category, score, source: "rule" });
}

function luhnValid(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let value = Number(digits[index]);
    if (double) {
      value *= 2;
      if (value > 9) value -= 9;
    }
    sum += value;
    double = !double;
  }
  return digits.length >= 13 && sum % 10 === 0;
}

function ibanValid(value: string): boolean {
  const compact = value.replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(compact)) return false;
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const digits = /[A-Z]/.test(char) ? String(char.charCodeAt(0) - 55) : char;
    for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

function ssnValid(value: string): boolean {
  const digits = value.replace(/\D/g, "");
  if (digits.length !== 9) return false;
  const area = Number(digits.slice(0, 3));
  const group = Number(digits.slice(3, 5));
  const serial = Number(digits.slice(5));
  return area !== 0 && area !== 666 && area < 900 && group !== 0 && serial !== 0;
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

  for (const match of text.matchAll(/\bhttps?:\/\/[^\s<>"']+/gi)) {
    const trimmed = match[0].replace(/[.,;:!?]+$/, "");
    if (trimmed) {
      out.push({
        start: match.index,
        end: match.index + trimmed.length,
        category: "URL",
        score: 0.95,
        source: "rule",
      });
    }
  }

  for (const match of text.matchAll(/\b(?:\d[ -]?){13,19}\b/g)) {
    const digits = match[0].replace(/\D/g, "");
    if (luhnValid(digits)) push(out, text, match, "CREDIT_CARD");
  }

  for (const match of text.matchAll(/\b[A-Z]{2}\d{2}[A-Z0-9 ]{11,32}\b/g)) {
    if (ibanValid(match[0])) push(out, text, match, "IBAN_CODE");
  }

  for (const match of text.matchAll(/\b\d{3}[- ]\d{2}[- ]\d{4}\b/g)) {
    if (ssnValid(match[0])) push(out, text, match, "US_SSN");
  }

  for (const match of text.matchAll(/\b(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,4}\)?[\s.-]?){2,5}\d{2,4}\b/g)) {
    const raw = match[0].trim();
    // Numeric dates look like phone numbers; leave them to DATE_TIME.
    if (
      /^\d{4}-\d{2}-\d{2}$/.test(raw) ||
      /^\d{1,2}[/-]\d{1,2}[/-]\d{2,4}$/.test(raw)
    ) {
      continue;
    }
    const digits = raw.replace(/\D/g, "");
    const hasFormatting = /[+\-().\s]/.test(raw);
    if (!hasFormatting && digits.length > 10) {
      continue;
    }
    if (digits.length >= 7 && digits.length <= 15) {
      push(out, text, match, "PHONE_NUMBER", 0.8);
    }
  }

  for (const match of text.matchAll(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g)) {
    if (ipv4Valid(match[0])) push(out, text, match, "IP_ADDRESS");
  }

  for (const match of text.matchAll(/\b(?:[0-9A-F]{2}[:-]){5}[0-9A-F]{2}\b/gi)) {
    push(out, text, match, "MAC_ADDRESS");
  }

  for (const match of text.matchAll(/\b0x[a-fA-F0-9]{40}\b/g)) {
    push(out, text, match, "CRYPTO_WALLET_ADDRESS");
  }

  for (const match of text.matchAll(/\b(?:[a-z0-9-]+\.)+eth\b/gi)) {
    push(out, text, match, "CRYPTO_WALLET_ADDRESS");
  }

  for (const match of text.matchAll(
    /\b\d+(?:\.\d+)?\s?(?:eth|btc|usdt|usdc|dai|sol|matic|bnb)\b/gi,
  )) {
    push(out, text, match, "CRYPTO_AMOUNT");
  }

  for (const match of text.matchAll(
    /(?<![\d+])(?:(?:\+91|0)[\s.-]?)?(?:[6-9]\d{9}|[6-9]\d{4}[\s.-]\d{5})(?!\d)/g,
  )) {
    push(out, text, match, "PHONE_NUMBER", 0.98);
  }

  for (const match of text.matchAll(/(?<![A-Z0-9])[A-Z]{5}[0-9]{4}[A-Z](?![A-Z0-9])/g)) {
    push(out, text, match, "FINANCIAL_IDENTIFIER");
  }

  for (const match of text.matchAll(/(?<![A-Z0-9])[A-Z]{4}0[A-Z0-9]{6}(?![A-Z0-9])/g)) {
    push(out, text, match, "FINANCIAL_IDENTIFIER");
  }

  for (const match of text.matchAll(
    /(?<![\w.-])[A-Za-z0-9._-]{2,}@(?:okhdfcbank|okaxis|oksbi|okicici|paytm|ybl|apl|ibl|axl)(?!\w)(?!\.\w)/gi,
  )) {
    push(out, text, match, "FINANCIAL_IDENTIFIER");
  }

  for (const match of text.matchAll(
    /\b(?:account|acct|a\/c)\s*(?:number|no\.?|#)?\s*(?:(?:is|:|=)\s*)?(?<num>\d{9,18})\b/gi,
  )) {
    pushGroup(out, match, match.groups?.num ? 1 : 0, "FINANCIAL_IDENTIFIER", 1);
  }

  for (const match of text.matchAll(
    /\b(?:credit\s+score|cibil\s+score|experian\s+score)\s*(?:is|of|:)?\s*(?<num>\d{3})\b/gi,
  )) {
    pushGroup(out, match, match.groups?.num ? 1 : 0, "FINANCIAL_INFORMATION", 1);
  }

  for (const match of text.matchAll(
    /\b(?:date\s+of\s+birth|dob|birth\s+date|born\s+on)\s*(?:is|:|-)?\s*(?<date>\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{1,2}\s+(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{4})/gi,
  )) {
    pushGroup(out, match, match.groups?.date ? 1 : 0, "DATE_TIME", 1);
  }

  for (const match of text.matchAll(
    /(?<![\w])(?:(?:₹|Rs\.?|INR)\s*\d{1,3}(?:,\d{2,3}){1,4}(?:\.\d{1,2})?|\d{1,3}(?:,\d{2,3}){1,4}(?:\.\d{1,2})?\s*(?:lakh|lac|crore|rupees|rs|inr))/gi,
  )) {
    push(out, text, match, "FINANCIAL_AMOUNT");
  }

  for (const match of text.matchAll(
    /(?<![\w])(?:(?:US\$|\$|€|£|USD|EUR|GBP)\s*\d+(?:,\d{3})*(?:\.\d+)?|\d+(?:,\d{3})*(?:\.\d+)?\s*(?:dollars?|euros?|pounds?|usd|eur|gbp))/gi,
  )) {
    push(out, text, match, "FINANCIAL_AMOUNT");
  }

  for (const match of text.matchAll(
    /\b(?:medical|hospital|healthcare|health\s*care)\s+(?:bills?|expenses?)\b/gi,
  )) {
    push(out, text, match, "MEDICAL_INFORMATION", 0.98);
  }

  for (const match of text.matchAll(
    /\b(?:my|his|her|their|our)\s+(?:father|mother|dad|mom|mum|parent|brother|sister|sibling|son|daughter|child|wife|husband|spouse|fiance|fiancé|fiancee|fiancée|cousin|uncle|aunt|nephew|niece|grandfather|grandmother|grandson|granddaughter)\b/gi,
  )) {
    push(out, text, match, "FAMILY_INFORMATION", 0.95);
  }

  for (const match of text.matchAll(
    /\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2},?\s+\d{4})\b/gi,
  )) {
    push(out, text, match, "DATE_TIME", 0.75);
  }

  return out;
}
