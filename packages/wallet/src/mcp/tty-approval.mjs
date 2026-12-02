import { closeSync, openSync, readSync, writeSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** One line of untrusted text: no line breaks, bidi/zero-width shown as escapes (mirrors agent/display.ts). */
function clean(value, max = 200) {
    return String(value ?? "")
        .replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, " ")
        .replace(
            /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g,
            (char) => `\\u{${char.codePointAt(0).toString(16)}}`,
        )
        .slice(0, max);
}

const KINDS = new Set(["transfer_eth", "transfer_erc20", "agent_action"]);

/** Mirrors the wire format built by approval.ts `approvalPayload()`. */
export function valid(value) {
    if (!value || typeof value !== "object") return false;
    const agent = value.kind === "agent_action";
    const text = (item, max) => typeof item === "string" && item.length <= max;
    const list = (item) =>
        item === undefined || (Array.isArray(item) && item.length <= 20 && item.every((entry) => text(entry, 300)));
    return (
        KINDS.has(value.kind) &&
        text(value.amount, 48) &&
        /^\d+(?:\.\d{1,18})?$/.test(value.amount) &&
        (agent || Number(value.amount) > 0) &&
        (agent
            ? text(value.actionTitle, 80) &&
              value.actionTitle.length > 0 &&
              Array.isArray(value.actionLines) &&
              value.actionLines.length <= 30 &&
              value.actionLines.every((line) => text(line, 300))
            : value.actionTitle === undefined && value.actionLines === undefined) &&
        text(value.tokenSymbol, 16) &&
        value.tokenSymbol.length > 0 &&
        text(value.address, 200) &&
        /^eip155:\d+$/.test(String(value.chain)) &&
        text(value.payloadHash, 128) &&
        list(value.policyReasons) &&
        list(value.warnings)
    );
}

async function readRequest() {
    const chunks = [];
    let size = 0;
    for await (const chunk of process.stdin) {
        size += chunk.length;
        if (size > 16_384) throw new Error("Approval request is too large");
        chunks.push(chunk);
    }
    const request = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!valid(request)) throw new Error("Invalid approval request");
    return request;
}

function readLine(fd) {
    const buffer = Buffer.alloc(1);
    let line = "";
    while (line.length < 16) {
        const read = readSync(fd, buffer, 0, 1, null);
        if (read === 0) break;
        const char = buffer.toString("utf8");
        if (char === "\n" || char === "\r") break;
        line += char;
    }
    return line;
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

const request = !isMain
    ? undefined
    : await readRequest().catch((error) => {
          process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
          process.exitCode = 2;
          return undefined;
      });

if (request) {
    let fd;
    try {
        fd = openSync("/dev/tty", "r+");
    } catch {
        process.stderr.write("No controlling terminal for WALLET_APPROVAL_MODE=tty; run inside Pi or use a session.\n");
        process.exitCode = 2;
    }

    if (fd !== undefined) {
        const write = (text) => writeSync(fd, text);
        write("\n=== Pi wallet approval (terminal) ===\n");
        if (request.kind === "agent_action") {
            write(`${clean(request.actionTitle, 80)}\n`);
            for (const line of request.actionLines) write(`  ${clean(line, 300)}\n`);
        }
        write(`Amount:  ${clean(request.amount, 40)} ${clean(request.tokenSymbol, 16)}\n`);
        if (request.tokenAddress) write(`Contract: ${clean(request.tokenAddress, 44)}\n`);
        // Full address, never clipped: a 0zk Railgun address is ~127 characters.
        // Long ones are printed in 64-character rows so the terminal cannot hide a tail.
        const address = clean(request.address, 200);
        if (address.length <= 44) {
            write(
                `To:      ${clean(request.contactName, 80)}${request.recipientSource ? ` (${clean(request.recipientSource, 40)})` : ""} <${address}>\n`,
            );
        } else {
            write(
                `To:      ${clean(request.contactName, 80)}${request.recipientSource ? ` (${clean(request.recipientSource, 40)})` : ""}\n`,
            );
            for (let at = 0; at < address.length; at += 64) write(`         ${address.slice(at, at + 64)}\n`);
        }
        if (request.recipientSource)
            write("Note:    the wallet does not verify this name; the address is authoritative\n");
        write(`Network: ${clean(request.networkName ?? request.chain, 60)}\n`);
        if (request.requestedAt) {
            write(`Requested: ${new Date(request.requestedAt).toLocaleString()}\n`);
        }
        write(`Gas:     ${clean(request.feeEth, 24)} ${clean(request.feeSymbol ?? "ETH", 12)}\n`);
        if (request.tokenFee) write(`Token fee: ${clean(request.tokenFee, 24)}\n`);
        if (request.simulation) write(`Simulation: ${clean(request.simulation, 120)}\n`);
        if (request.memo) write(`Memo from the agent (unverified, stays local): ${clean(request.memo, 120)}\n`);
        if (request.policyReasons?.length)
            write(`Why you are asked: ${clean(request.policyReasons.join(", "), 600)}\n`);
        if (request.warnings?.length) {
            for (const warning of request.warnings) write(`Warning: ${clean(warning, 300)}\n`);
        }
        write(`Approval code: ${clean(request.payloadHash, 128)}\n`);
        write("Approve? [y/N] ");

        const answer = readLine(fd);
        closeSync(fd);
        const allowed = /^y(es)?$/i.test(answer.trim());
        process.stdout.write(`${JSON.stringify({ allowed })}\n`);
    }
}
