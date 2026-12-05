/**
 * Secret scrubbing for everything Decision Hook sends to OpenRouter. `askDecisionHook`
 * runs every state object through `scrubSecrets`, so no builder can forget
 * it: user requests, recent conversation, tool inputs and outputs, replies.
 *
 * Only the matched secret is replaced (the surrounding text stays, so Jev
 * can still judge it). Keys that name a credential have their whole value
 * replaced.
 */

import { LangEn } from "ethers";

import { SECRET_KEY_RE, SECRET_VALUE_RE } from "./config.ts";

const BIP39 = LangEn.wordlist();
/** Shortest BIP39 phrase; any longer run of wordlist words is redacted too. */
const MIN_MNEMONIC_WORDS = 12;

function isBip39Word(word: string): boolean {
    return /^[a-z]{3,8}$/.test(word) && BIP39.getWordIndex(word) >= 0;
}

/** Replace any run of 12+ consecutive BIP39 words (a likely recovery phrase). */
function scrubMnemonics(text: string): string {
    const tokens = text.split(/(\s+)/);
    const words: Array<{ index: number; word: string }> = [];
    tokens.forEach((token, index) => {
        // Trailing punctuation ("...zoo.") does not hide a word.
        if (token && !/^\s+$/.test(token))
            words.push({ index, word: token.toLowerCase().replace(/[.,;:!?"')\]]+$/, "") });
    });
    let changed = false;
    let i = 0;
    while (i < words.length) {
        let run = 0;
        while (i + run < words.length && isBip39Word(words[i + run]!.word)) run++;
        if (run >= MIN_MNEMONIC_WORDS) {
            const first = words[i]!.index;
            const last = words[i + run - 1]!.index;
            tokens[first] = "[REDACTED-MNEMONIC]";
            for (let t = first + 1; t <= last; t++) tokens[t] = "";
            changed = true;
            i += run;
        } else {
            i += Math.max(run, 1);
        }
    }
    return changed ? tokens.join("") : text;
}

export function scrubText(text: string): string {
    const global = new RegExp(
        SECRET_VALUE_RE.source,
        SECRET_VALUE_RE.flags.includes("g") ? SECRET_VALUE_RE.flags : `${SECRET_VALUE_RE.flags}g`,
    );
    return scrubMnemonics(text.replace(global, "[REDACTED]"));
}

/** Recursively scrubs values that look like secrets before anything reaches Jev. */
export function scrubSecrets(value: unknown): unknown {
    if (typeof value === "string") return scrubText(value);
    if (Array.isArray(value)) return value.map(scrubSecrets);
    if (value && typeof value === "object") {
        const out: Record<string, unknown> = {};
        for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
            out[key] = SECRET_KEY_RE.test(key) ? "[REDACTED]" : scrubSecrets(item);
        }
        return out;
    }
    return value;
}
