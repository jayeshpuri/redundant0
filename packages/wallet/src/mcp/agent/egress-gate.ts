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
 *   or a long encoded blob always opens the window, even for an allowed host.
 */
import { id } from "ethers";

import { runtime } from "../state.ts";
import { askHuman, revealInvisible, savedContactAddresses } from "./context.ts";
import { chunk } from "./display.ts";

import { isLoopbackHost } from "../../shielded/tor.ts";
/** A run this long of base64/base64url/hex/percent characters is treated as an encoded payload. */
const ENCODED_RUN = /[A-Za-z0-9+/_=%-]{32,}/;
const MAX_BODY_SHOWN = 600;

/** Hosts the user allowed in this wallet process (one Pi session). */
const allowedHosts = new Set<string>();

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

/**
 * What in the request looks like private data. Pure apart from the inputs, so
 * the rules can be unit tested.
 */
export function findLeakMarkers(text: string, known: { contacts: string[]; own: string[] }): string[] {
    const haystack = `${text}\n${decoded(text)}`.toLowerCase();
    const markers: string[] = [];
    const hit = (address: string) => haystack.includes(address.toLowerCase().replace(/^0x/, ""));
    if (known.contacts.some(hit)) markers.push("it contains a saved contact's address");
    if (known.own.some(hit)) markers.push("it contains this wallet's own address");
    const pathAndQuery = text.replace(/^[a-z]+:\/\/[^/]+/i, "");
    if (ENCODED_RUN.test(pathAndQuery)) markers.push("it contains a long encoded string that could hide data");
    return markers;
}

/** Test hook: forget every host allowed in this process. */
export function resetEgressGate(): void {
    allowedHosts.clear();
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
    const markers = findLeakMarkers(full, {
        contacts: savedContactAddresses(),
        own: runtime.wallet?.address ? [runtime.wallet.address] : [],
    });
    if (allowedHosts.has(host) && markers.length === 0) return { allowed: true };

    const lines = [
        allowedHosts.has(host)
            ? "The agent wants the wallet to send this request to a site you allowed earlier, but it looks like it carries private data."
            : "The agent wants the wallet to contact a website it has not contacted in this session.",
        `Website: ${revealInvisible(host)}`,
        `Method: ${method}`,
        ...chunk(`URL: ${revealInvisible(target.href)}`),
        ...(body
            ? chunk(
                  `Body (${body.length} chars): ${revealInvisible(body.slice(0, MAX_BODY_SHOWN))}${body.length > MAX_BODY_SHOWN ? " …" : ""}`,
              )
            : []),
        ...markers.map((marker) => `Warning: ${marker}.`),
        "Nothing is paid by this step. Deny if you did not ask the agent to use this site.",
    ];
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
    // private data still asks again.
    allowedHosts.add(host);
    return { allowed: true };
}
