import { closeSync, openSync, readSync, writeSync } from "node:fs";

function clean(value, max = 200) {
  return String(value ?? "").replace(/[\x00-\x1f\x7f]/g, " ").slice(0, max);
}

function valid(value) {
  const agent = value?.kind === "agent_action";
  return value && typeof value === "object" &&
    /^\d+(?:\.\d{1,18})?$/.test(value.amount) && (agent || Number(value.amount) > 0) &&
    (!agent || (typeof value.actionTitle === "string" && Array.isArray(value.actionLines))) &&
    typeof value.tokenSymbol === "string" &&
    typeof value.address === "string" &&
    typeof value.chain === "string" &&
    (value.verification === "unverified" || value.verification === "user_confirmed");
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

const request = await readRequest().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
  return undefined;
});

if (request) {
  let fd;
  try {
    fd = openSync("/dev/tty", "r+");
  } catch {
    process.stderr.write(
      "No controlling terminal for WALLET_APPROVAL_MODE=tty; run inside Pi or use a session.\n",
    );
    process.exitCode = 2;
  }

  if (fd !== undefined) {
    const write = (text) => writeSync(fd, text);
    write("\n=== Pi wallet approval (terminal) ===\n");
    if (request.kind === "agent_action") {
      write(`${clean(request.actionTitle, 80)}\n`);
      for (const line of request.actionLines.slice(0, 30)) write(`  ${clean(line, 300)}\n`);
    }
    write(`Amount:  ${clean(request.amount, 40)} ${clean(request.tokenSymbol, 16)}\n`);
    if (request.tokenAddress) write(`Contract: ${clean(request.tokenAddress, 44)}\n`);
    write(`To:      ${clean(request.contactName, 80)}${request.recipientSource ? ` (${clean(request.recipientSource, 40)})` : ""} <${clean(request.address, 44)}>\n`);
    if (request.recipientSource) write("Note:    the wallet does not verify this name; the address is authoritative\n");
    write(`Network: ${clean(request.networkName ?? request.chain, 60)}\n`);
    if (request.requestedAt) {
      write(`Requested: ${new Date(request.requestedAt).toLocaleString()}\n`);
    }
    write(`Gas:     ${clean(request.feeEth, 24)} ${clean(request.feeSymbol ?? "ETH", 12)}\n`);
    if (request.tokenFee) write(`Token fee: ${clean(request.tokenFee, 24)}\n`);
    if (request.simulation) write(`Simulation: ${clean(request.simulation, 120)}\n`);
    if (request.memo) write(`Memo (stays local): ${clean(request.memo, 120)}\n`);
    if (request.warnings?.length) {
      write(`Warning: ${clean(request.warnings.join(", "), 120)}\n`);
    }
    write("Approve? [y/N] ");

    const answer = readLine(fd);
    closeSync(fd);
    const allowed = /^y(es)?$/i.test(answer.trim());
    process.stdout.write(`${JSON.stringify({ allowed })}\n`);
  }
}
