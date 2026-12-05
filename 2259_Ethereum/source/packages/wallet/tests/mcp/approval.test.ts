import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("tty approval rejects a malformed request before prompting", () => {
    const result = spawnSync(process.execPath, [new URL("../../src/mcp/tty-approval.mjs", import.meta.url).pathname], {
        input: "{}",
        encoding: "utf8",
        timeout: 10_000,
    });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Invalid approval request/);
});

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { approvalPayload, requestApproval, type ApprovalRequest } from "../../src/mcp/approval.ts";
// @ts-expect-error plain .mjs child script without type declarations
import { valid as ttyValid } from "../../src/mcp/tty-approval.mjs";

const TTY_SCRIPT = new URL("../../src/mcp/tty-approval.mjs", import.meta.url).pathname;

function modernRequest(overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
    return {
        approvalMode: "tty",
        kind: "transfer_erc20",
        amount: "20",
        tokenSymbol: "USDC",
        tokenAddress: "0x" + "cd".repeat(20),
        requestedAt: Date.now(),
        recipient: "0x" + "ab".repeat(20),
        contactName: "Alice",
        chainId: 11155111,
        networkName: "Sepolia",
        feeEth: "0.01",
        feeSymbol: "ETH",
        payloadHash: "0x" + "11".repeat(32),
        policyReasons: ["above_auto_approve"],
        warnings: [],
        timeoutMs: 5_000,
        ...overrides,
    };
}

test("tty approval accepts the wire format approval.ts actually sends", () => {
    assert.equal(ttyValid(JSON.parse(approvalPayload(modernRequest()))), true);
    assert.equal(
        ttyValid(
            JSON.parse(
                approvalPayload(
                    modernRequest({
                        kind: "agent_action",
                        amount: "0",
                        actionTitle: "Sign a message",
                        actionLines: ["Message:", "hello"],
                    }),
                ),
            ),
        ),
        true,
    );
    // Malformed: a transfer may not carry agent lines, and the chain must be CAIP-2.
    assert.equal(ttyValid({ ...JSON.parse(approvalPayload(modernRequest())), actionLines: ["x"] }), false);
    assert.equal(ttyValid({ ...JSON.parse(approvalPayload(modernRequest())), chain: "sepolia" }), false);
});

// End to end through a real pseudo-terminal (`script`: util-linux on Linux,
// BSD on macOS): the child reads the request on stdin and the answer from /dev/tty.
const utilLinuxScript =
    spawnSync("script", ["--version"], { encoding: "utf8" }).stdout?.includes("util-linux") ?? false;

function scriptArgs(command: string): string[] {
    return utilLinuxScript ? ["-qec", command, "/dev/null"] : ["-q", "/dev/null", "sh", "-c", command];
}

// Presence is not enough: macOS's BSD script only allocates a pty when its own
// stdin is a terminal, and spawnSync always hands it a pipe (tcgetattr/ioctl).
// Probe the exact call shape so the tests skip instead of failing on macOS.
function scriptAcceptsPipe(): boolean {
    const probe = spawnSync("script", scriptArgs("exit 0"), { input: "\n", encoding: "utf8", timeout: 5_000 });
    return probe.status === 0 && !/tcgetattr|ioctl/i.test(probe.stderr ?? "");
}

const hasScript =
    (utilLinuxScript || (process.platform === "darwin" && spawnSync("sh", ["-c", "command -v script"]).status === 0)) &&
    scriptAcceptsPipe();

function runTty(request: ApprovalRequest, answer: string) {
    const dir = mkdtempSync(join(tmpdir(), "pi-tty-"));
    try {
        const file = join(dir, "request.json");
        writeFileSync(file, approvalPayload(request));
        const command = `${JSON.stringify(process.execPath)} ${JSON.stringify(TTY_SCRIPT)} < ${JSON.stringify(file)}`;
        return spawnSync("script", scriptArgs(command), { input: `${answer}\n`, encoding: "utf8", timeout: 15_000 });
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

test(
    "tty approval shows a full 127-character 0zk recipient, never clipped",
    { skip: !hasScript && "needs script(1) that accepts piped input (macOS BSD script cannot)" },
    () => {
        const zk = "0zk1q" + "qpzry9x8gf2tvdw0s3jn54khce6mua7l".repeat(4).slice(0, 122);
        assert.equal(zk.length, 127);
        const out = runTty(modernRequest({ recipient: zk }), "n");
        assert.equal(out.status, 0, out.stderr);
        const printed = out.stdout
            .replace(/\r/g, "")
            .split("\n")
            .map((line) => line.trim())
            .join("");
        assert.ok(printed.includes(zk), out.stdout);
        assert.match(out.stdout, /\{"allowed":false\}/);
    },
);

test(
    "tty approval prompts for a valid request and returns the typed decision",
    { skip: !hasScript && "needs script(1) that accepts piped input (macOS BSD script cannot)" },
    () => {
        const yes = runTty(modernRequest(), "y");
        assert.equal(yes.status, 0, yes.stderr);
        assert.match(yes.stdout, /Pi wallet approval \(terminal\)/);
        assert.match(yes.stdout, /Approval code: 0x1111/);
        assert.match(yes.stdout, /\{"allowed":true\}/);

        const no = runTty(
            modernRequest({
                kind: "agent_action",
                amount: "0",
                actionTitle: "Sign a message",
                actionLines: ["Message:", "hello"],
            }),
            "n",
        );
        assert.equal(no.status, 0, no.stderr);
        assert.match(no.stdout, /Sign a message/);
        assert.match(no.stdout, /\{"allowed":false\}/);
    },
);

test("approval does not trust a localhost server even if it returns allowed", async () => {
    const temp = mkdtempSync(join(tmpdir(), "pi-approval-"));
    const token = "bridge-token";
    let seen = false;
    const server = createServer((req, res) => {
        let body = "";
        req.on("data", (chunk) => {
            body += chunk;
        });
        req.on("end", () => {
            seen = req.headers.authorization === `Bearer ${token}` && body.includes("Alice");
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify({ allowed: true }));
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    const file = join(temp, "approval.json");
    writeFileSync(file, JSON.stringify({ url: `http://127.0.0.1:${port}`, token }), {
        mode: 0o600,
    });

    const previous = process.env.WALLET_APPROVAL_BRIDGE;
    process.env.WALLET_APPROVAL_BRIDGE = file;
    try {
        const request: ApprovalRequest = {
            approvalMode: "auto",
            kind: "transfer_erc20",
            amount: "20",
            tokenSymbol: "USDC",
            requestedAt: Date.now(),
            recipient: "0x" + "ab".repeat(20),
            contactName: "Alice",
            chainId: 11155111,
            networkName: "Sepolia",
            feeEth: "0.01",
            feeSymbol: "ETH",
            payloadHash: "0x" + "11".repeat(32),
            policyReasons: ["above_auto_approve"],
            warnings: [],
            timeoutMs: 5_000,
        };
        const result = await requestApproval(request);
        assert.equal(result.allowed, false);
        assert.equal(result.reason, "window_error");
        assert.equal(seen, false);
    } finally {
        if (previous === undefined) delete process.env.WALLET_APPROVAL_BRIDGE;
        else process.env.WALLET_APPROVAL_BRIDGE = previous;
        await new Promise<void>((resolve) => server.close(() => resolve()));
        rmSync(temp, { recursive: true, force: true });
    }
});
