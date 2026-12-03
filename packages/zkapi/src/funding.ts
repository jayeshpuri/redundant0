/**
 * Funding the zkAPI note from the Pi wallet (plan decision D10).
 *
 * Pi extensions cannot run a tool outside a live tool call, so `/zkapi fund`
 * hands the agent one self-contained instruction (as automations does). The
 * agent then uses the normal wallet tools, which Decision Hook screens and the
 * wallet's signed policy plus human approval decide. Nothing here can move
 * funds or approve anything.
 *
 * - private (default): Railgun `unshield` of native ETH, sent through the
 *   Waku broadcaster, straight to the clientd funding address. Nothing on
 *   chain links the user's 0x to the zkAPI deposit.
 * - public (`--public`): `prepare_payment` from the user's public 0x, with
 *   the funding label as the approval memo. This links the 0x to the deposit.
 */

import { FUNDING_LABEL } from "./config.ts";
import { isAddress } from "./clientd.ts";

export type FundingMode = "private" | "public";

/** vault MIN_DEPOSIT (D6): 1,000,000 gwei. */
export const MIN_FUND_ETH = 0.001;

export type AmountCheck = { ok: true; amount: string } | { ok: false; reason: string };

export function checkFundAmount(raw: string | undefined, maxEth: number): AmountCheck {
    const amount = (raw ?? "").trim();
    if (!/^(?:0|[1-9]\d{0,6})(?:\.\d{1,18})?$/.test(amount)) {
        return { ok: false, reason: "give the amount in ETH as a decimal, e.g. /zkapi fund 0.005" };
    }
    const value = Number(amount);
    if (!(value >= MIN_FUND_ETH))
        return {
            ok: false,
            reason: `the vault's minimum deposit is ${MIN_FUND_ETH} ETH; send at least that plus deposit gas`,
        };
    if (value > maxEth)
        return { ok: false, reason: `${amount} ETH is above the ${maxEth} ETH funding limit (ZKAPI_MAX_FUND_ETH)` };
    return { ok: true, amount };
}

export function fundingInstruction(address: string, amount: string, mode: FundingMode): string {
    if (!isAddress(address)) throw new Error("invalid funding address");
    const header = [
        `The user ran /zkapi fund ${amount}${mode === "public" ? " --public" : ""}: ${FUNDING_LABEL}.`,
        `Recipient ${address} is the funding address of the user's own local zkapi-clientd; \`zkapi-clientd serve\` deposits what arrives there into the private zkAPI note.`,
        "",
    ];
    if (mode === "private") {
        return [
            ...header,
            "Call the pi-wallet `unshield` tool (mcp__pi-wallet__unshield) exactly once with these fields, unchanged:",
            "```json",
            JSON.stringify({ token: "ETH", amount, recipient: address, waitForFinal: true }, null, 2),
            "```",
            "Do not change the token, amount or recipient, and do not switch to a public transfer on your own.",
            "If the unshield is refused (for example, not enough shielded ETH or no broadcaster), report the reason and stop: " +
                "the user can rerun /zkapi fund with --public, which links their public 0x to the deposit.",
            "The wallet's signed policy and the user's approval are the final gate; report the terminal status and tx hash.",
        ].join("\n");
    }
    return [
        ...header,
        "The user chose a public transfer and accepted that it links their public 0x to this zkAPI deposit.",
        "Call the pi-wallet `prepare_payment` tool (mcp__pi-wallet__prepare_payment) exactly once with these fields, unchanged:",
        "```json",
        JSON.stringify({ to: address, amount, token: "ETH", memo: FUNDING_LABEL, waitForFinal: true }, null, 2),
        "```",
        "Do not change the recipient, amount or token. If the policy denies it, report the denial instead of retrying.",
        "Report the terminal draft status and tx hash.",
    ].join("\n");
}
