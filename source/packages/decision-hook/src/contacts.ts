/**
 * Best-effort address -> contact name lookup, read independently from the
 * same contact book file the wallet extension writes (`CONTACTBOOK_FILE`,
 * defaulting to the same path `packages/wallet/src/mcp/config.ts` falls back to).
 *
 * This exists purely to enrich what Jev sees on a wallet call's `to`/`from`/
 * `recipient` field — recognizing a bare address as "Bob" so a call inside a
 * "pay all of my contacts" loop scores clearly on-task instead of Jev having
 * to guess from a hex string alone. Decision Hook has no import dependency on
 * packages/wallet/ (the two extensions stay isolated); it just reads the same JSON
 * file by convention.
 *
 * Never throws: a missing, unreadable, or malformed contact file just means
 * no enrichment, never a failed or skipped security check.
 */

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

function contactsFilePath(): string {
    return process.env.CONTACTBOOK_FILE || join(homedir(), ".pi", "contactbook", "contacts.json");
}

export function resolveContactName(address: string): string | undefined {
    try {
        const file = contactsFilePath();
        if (!existsSync(file)) return undefined;
        const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
        if (!Array.isArray(parsed)) return undefined;
        const needle = address.toLowerCase();
        for (const item of parsed) {
            if (!item || typeof item !== "object") continue;
            const record = item as Record<string, unknown>;
            if (
                typeof record.address === "string" &&
                typeof record.name === "string" &&
                record.address.toLowerCase() === needle
            ) {
                return record.name;
            }
        }
    } catch {
        // Best-effort enrichment only; a bad contact file must never affect the decision.
    }
    return undefined;
}

/** Every saved 0x address in the contact book (for the egress leak check). Never throws. */
export function savedContactAddresses(): string[] {
    try {
        const file = contactsFilePath();
        if (!existsSync(file)) return [];
        const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
        if (!Array.isArray(parsed)) return [];
        return parsed
            .map((item) => (item && typeof item === "object" ? (item as Record<string, unknown>).address : undefined))
            .filter((address): address is string => typeof address === "string" && /^0x[0-9a-fA-F]{40}$/.test(address));
    } catch {
        return [];
    }
}
