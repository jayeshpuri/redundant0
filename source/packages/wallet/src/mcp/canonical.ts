import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/** Recursively sort object keys and drop insignificant whitespace. */
export function canonicalJson(value: unknown): string {
    return JSON.stringify(canonicalValue(value));
}

function canonicalValue(value: unknown): unknown {
    if (value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(canonicalValue);
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
        sorted[key] = canonicalValue(record[key]);
    }
    return sorted;
}

export function sha256Hex(text: string): string {
    return createHash("sha256").update(text, "utf8").digest("hex");
}

export function hmacSha256Hex(key: Buffer | string, text: string): string {
    return createHmac("sha256", key).update(text, "utf8").digest("hex");
}

/** Constant-time comparison for hex MAC strings of equal length. */
export function safeEqualHex(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    const left = Buffer.from(a, "hex");
    const right = Buffer.from(b, "hex");
    if (left.length !== right.length) return false;
    return timingSafeEqual(left, right);
}
