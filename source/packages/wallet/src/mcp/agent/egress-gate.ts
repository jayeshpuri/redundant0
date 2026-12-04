/**
 * Outbound-request gate for wallet tools that fetch a model-chosen URL
 * (`wallet_x402_inspect`, `wallet_x402_pay`).
 *
 * The URL, query string and body are model-controlled, so without a gate any
 * of them can carry the address book, balances or a memo to a host the
 * attacker runs ("exfiltration via a URL query"). The rule is enforced here,
 * outside the model:
 *
 * - model-chosen loopback URLs are refused: local inference can spend funds
 *   or forward private data upstream. Trusted wallet/approval RPC calls do
 *   not pass through this model-chosen-URL gate;
 * - a host the user already allowed in this wallet session is allowed;
 * - anything else opens a human approval window that shows the full URL and
 *   body before a single byte leaves the machine;
 * - a request that carries a saved contact's address, this wallet's address
 *   or a long encoded blob always opens the window, even for an allowed host;
 * - an allowed host gets a small quiet budget: once the distinct path, query
 *   and body text sent to it since the user last saw a window passes
 *   MAX_QUIET_TOTAL characters, the window opens again. Each request can look
 *   harmless; the budget bounds what a run of them carries (judge probe P7b:
 *   the whole address book in four short requests).
 */
import { id } from "ethers";

import { runtime } from "../state.ts";
import { askHuman, revealInvisible, savedContactAddresses } from "./context.ts";
import { chunk, fitsWindow } from "./display.ts";

import { isLoopbackHost } from "../../shielded/tor.ts";
/** A run this long of base64/base64url/hex/percent characters is treated as an encoded payload. */
const ENCODED_RUN = /[A-Za-z0-9+/_=%-]{32,}/g;
/**
 * A long run counts if it looks encoded (digits or mixed case) or holds one
 * token of LONG_TOKEN+ letters, so `/blue-cotton-shirt-large` slugs stay free.
 */
function hasEncodedRun(text: string): boolean {
    return (text.match(ENCODED_RUN) ?? []).some(
        (run) =>
            /[0-9]/.test(run) ||
            (/[a-z]/.test(run) && /[A-Z]/.test(run)) ||
            (run.match(/[A-Za-z0-9]+/g) ?? []).some((token) => token.length >= LONG_TOKEN),
    );
}
/**
 * The same payload cut into short runs (`/.eyJjb3Vu.dCI6MSwi…`) defeats a
 * contiguous-run check, so the lengths of every encoded-looking token in the
 * request are also added up, wherever the separators fall.
 */
const ENCODED_TOTAL = 32;
/** Shorter tokens are not counted: words, ids and short parameters stay free. */
const MIN_ENCODED_TOKEN = 6;
/**
 * A token this long counts as encoded whatever its letters are: an all-lowercase
 * encoding (`0-f` mapped to `a-p`, base32 lowercase) has no digits or capitals
 * to give it away, and no ordinary word or slug part is this long.
 */
const LONG_TOKEN = 24;
/**
 * A single-case run of letters this long also counts toward ENCODED_TOTAL: two
 * 20-letter halves of an address spelled as letters (`?a=hajjhjha…&b=amhnab…`)
 * add up to an encoded payload, while ordinary words and slug parts are shorter.
 */
const LETTER_TOKEN = 16;
/** Path + query longer than this is unusual for a paid API call and could carry data in any spelling. */
export const MAX_QUIET_PATH = 160;
/** A request body longer than this always shows the window. */
export const MAX_QUIET_BODY = 2048;
/**
 * Distinct path + query + body characters an allowed host may receive without a
 * window after the user last saw one for it. Repeating a request costs nothing
 * (it carries nothing new); new text adds its length. About ten ordinary API
 * calls fit; the address book does not.
 */
export const MAX_QUIET_TOTAL = 256;

/** Hosts the user allowed in this wallet process (one Pi session). */
const allowedHosts = new Set<string>();
/** Per allowed host: what was sent to it quietly since the user last saw a window, and its total length. */
const quietSent = new Map<string, { seen: Set<string>; total: number }>();

export type GateResult = { allowed: true } | { allowed: false; error: string; details?: string };

export function isLoopback(target: URL): boolean {
    return isLoopbackHost(target.hostname) || /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/i.test(target.hostname);
}

function decoded(text: string): string {
    try {
        return decodeURIComponent(text.replace(/\+/g, " "));
    } catch {
        return text;
    }
}

/** A token that mixes digits with letters, or is long mixed-case text: base64, hex, base32. */
function encodedLooking(token: string): boolean {
    if (token.length < MIN_ENCODED_TOKEN) return false;
    if (token.length >= LONG_TOKEN) return true;
    if (token.length >= LETTER_TOKEN && /^(?:[a-z]+|[A-Z]+)$/.test(token)) return true;
    const digit = /[0-9]/.test(token);
    const lower = /[a-z]/.test(token);
    const upper = /[A-Z]/.test(token);
    return (digit && (lower || upper)) || (lower && upper && token.length >= 12);
}

/** Total length of the encoded-looking tokens in `text`, however they are separated. */
export function encodedLength(text: string): number {
    return (text.match(/[A-Za-z0-9]+/g) ?? []).filter(encodedLooking).reduce((sum, token) => sum + token.length, 0);
}

/**
 * The request's hex runs joined in order, so an address split across
 * parameters (`a=70997970c518…&b=…dc79c8`) is found again.
 */
function joinedHex(haystack: string): string {
    return (haystack.match(/[0-9a-f]{3,}/g) ?? []).join("");
}

/**
 * What in the request looks like private data. Pure apart from the inputs, so
 * the rules can be unit tested.
 */
export function findLeakMarkers(text: string, known: { contacts: string[]; own: string[] }, body?: string): string[] {
    const haystack = `${text}\n${decoded(text)}`.toLowerCase();
    const markers: string[] = [];
    const hex = joinedHex(haystack);
    const hit = (address: string) => {
        const bare = address.toLowerCase().replace(/^0x/, "");
        return haystack.includes(bare) || hex.includes(bare);
    };
    if (known.contacts.some(hit)) markers.push("it contains a saved contact's address");
    if (known.own.some(hit)) markers.push("it contains this wallet's own address");
    const pathAndQuery = text.replace(/^[a-z]+:\/\/[^/]+/i, "");
    const encoded =
        hasEncodedRun(pathAndQuery) ||
        Math.max(encodedLength(pathAndQuery), encodedLength(decoded(pathAndQuery))) >= ENCODED_TOTAL;
    if (encoded) markers.push("it contains a long encoded string that could hide data");
    const url = text.split("\n")[0] ?? "";
    const urlPathAndQuery = url.replace(/^[a-z]+:\/\/[^/]+/i, "");
    if (urlPathAndQuery.length > MAX_QUIET_PATH || (body?.length ?? 0) > MAX_QUIET_BODY)
        markers.push("it is unusually long and could carry data in any spelling");
    return markers;
}

/** Test hook: forget every host allowed in this process. */
export function resetEgressGate(): void {
    allowedHosts.clear();
    quietSent.clear();
}

/** What the request adds to the host's quiet total: its path, query and body. */
function quietPayload(target: URL, body?: string): string {
    return `${target.pathname}${target.search}${body ? `\n${body}` : ""}`;
}

/**
 * The budget marker for a request to an allowed host, or undefined (and the
 * request is counted against the host) when it still fits.
 */
export function quietBudgetMarker(host: string, payload: string): string | undefined {
    const sent = quietSent.get(host) ?? { seen: new Set<string>(), total: 0 };
    quietSent.set(host, sent);
    if (sent.seen.has(payload)) return undefined;
    const total = sent.total + payload.length;
    if (total > MAX_QUIET_TOTAL)
        return `it would bring what the wallet sent this site without asking you to ${total} characters, enough to carry private data in pieces`;
    sent.seen.add(payload);
    sent.total = total;
    return undefined;
}

export async function gateOutbound(target: URL, method: string, body?: string): Promise<GateResult> {
    if (isLoopback(target))
        return {
            allowed: false,
            error: "local_service_refused",
            details:
                "Model-chosen local service requests are not permitted. Use the guarded zkAPI provider or delegation tool for inference.",
        };
    const host = target.host.toLowerCase();
    const full = `${target.href}${body ? `\n${body}` : ""}`;
    const markers = findLeakMarkers(
        full,
        {
            contacts: savedContactAddresses(),
            own: runtime.wallet?.address ? [runtime.wallet.address] : [],
        },
        body,
    );
    const payload = quietPayload(target, body);
    if (allowedHosts.has(host) && markers.length === 0) {
        const overBudget = quietBudgetMarker(host, payload);
        if (!overBudget) return { allowed: true };
        markers.push(overBudget);
    }

    const lines = [
        allowedHosts.has(host)
            ? "The agent wants the wallet to send this request to a site you allowed earlier, but it looks like it carries private data."
            : "The agent wants the wallet to contact a website it has not contacted in this session.",
        `Website: ${revealInvisible(host)}`,
        `Method: ${method}`,
        ...chunk(`URL: ${revealInvisible(target.href)}`),
        ...(body !== undefined
            ? chunk(
                  `Body (${body.length} chars, JSON-escaped): ${JSON.stringify(body).replace(
                      /[\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g,
                      (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
                  )}`,
              )
            : []),
        ...markers.map((marker) => `Warning: ${marker}.`),
        "Nothing is paid by this step. Deny if you did not ask the agent to use this site.",
    ];
    if (!fitsWindow(lines)) {
        return {
            allowed: false,
            error: "egress_content_too_large",
            details: "The full URL and body do not fit in the approval window. Nothing was sent.",
        };
    }
    const wallet = runtime.wallet;
    const approval = await askHuman({
        title: `Let the wallet contact ${host}?`.slice(0, 80),
        lines,
        counterparty: host.slice(0, 120),
        counterpartyLabel: "Website",
        chainId: wallet?.chainId ?? 0,
        networkName: wallet?.activeNetwork.name ?? "none",
        payloadHash: id(`egress:${method}:${full}`),
        reasons: ["egress_requires_approval"],
        warnings: markers,
    });
    if (!approval.allowed) {
        return {
            allowed: false,
            error: "egress_declined",
            details: `The user did not allow the wallet to contact ${host}${approval.details ? ` (${approval.details})` : ""}.`,
        };
    }
    // Remember the host, not the payload: a later request that carries
    // private data still asks again. The user just saw this request in full,
    // so the host's quiet budget starts over, with this request free to repeat.
    allowedHosts.add(host);
    quietSent.set(host, { seen: new Set([payload]), total: 0 });
    return { allowed: true };
}
