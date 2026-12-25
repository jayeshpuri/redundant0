/**
 * zkAPI extension, offline: a loopback fake zkapi-clientd daemon, a fake
 * clientd CLI and a fake Pi. No network beyond 127.0.0.1, no keys, no chain.
 */
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";

import { setZkapiEgressSink, type ZkapiEgressRecord } from "../src/audit-sink.ts";
import { SessionBudget } from "../src/budget.ts";
import { loopbackOrigin, parseNoteStatus, parseQuote, readClientProfile, serveProgress } from "../src/clientd.ts";
import { FUNDING_LABEL, MAX_CONTEXT_BYTES, MAX_TASK_BYTES, parseModelList } from "../src/config.ts";
import { checkFundAmount, fundingInstruction } from "../src/funding.ts";
import { isPreSendRejection, validateDelegateArgs } from "../src/guard.ts";
import { createZkapi } from "../src/index.ts";
import {
    FUNDING,
    QUOTE_ID,
    QUOTE_ID_2,
    STATUS_OUT,
    WALLET,
    createPi,
    delegateCall,
    delegateResult,
    fail,
    fakeCli,
    makeHome,
    ok,
    profileFor,
    quoteOut,
    startDaemon,
    type FakeDaemon,
} from "./helpers.ts";

let daemon: FakeDaemon;
const homes: string[] = [];
const egress: ZkapiEgressRecord[] = [];

before(async () => {
    daemon = await startDaemon();
    setZkapiEgressSink((record) => egress.push(record));
});
after(async () => {
    setZkapiEgressSink(undefined);
    await daemon.close();
    for (const home of homes) rmSync(home, { recursive: true, force: true });
});
beforeEach(() => {
    daemon.mode = "ok";
    daemon.requests.length = 0;
    egress.length = 0;
});

function setup(
    options: {
        profile?: Record<string, unknown> | null;
        env?: Record<string, string>;
        cli?: ReturnType<typeof fakeCli>;
        confirm?: (title: string, message: string) => boolean | Promise<boolean>;
        hasUI?: boolean;
        input?: string;
    } = {},
) {
    const home = makeHome(options.profile === null ? undefined : (options.profile ?? profileFor(daemon.listen)));
    homes.push(home.root);
    const cli = options.cli ?? fakeCli(() => ok(STATUS_OUT));
    const harness = createPi({
        ...(options.confirm ? { confirm: options.confirm } : {}),
        ...(options.hasUI !== undefined ? { hasUI: options.hasUI } : {}),
        ...(options.input !== undefined ? { input: options.input } : {}),
    });
    createZkapi(harness.pi as never, {
        runner: cli.runner,
        env: {
            HOME: home.root,
            ZKAPI_HOME: home.root,
            ZKAPI_CLIENTD_BIN: "/opt/zkapi/bin/zkapi-clientd",
            // Nothing listens here: operator health reports "down" without leaving loopback.
            ZKAPI_SERVER_URL: "http://127.0.0.1:9",
            ZKAPI_INDEXER_URL: "http://127.0.0.1:9",
            ...options.env,
        },
    });
    return { ...harness, cli, home };
}

async function startSession(options: Parameters<typeof setup>[0] = {}) {
    const harness = setup(options);
    await harness.emit("session_start", { type: "session_start", reason: "startup" });
    return harness;
}

const TASK = {
    task: "Find the bug in this function and give the fix.",
    context: "func last(xs []int) int { return xs[len(xs)] }",
};

// ------------------------------------------------------------------ success

test("make demo's PI_ZKAPI_MCP registers zkapi-clientd's MCP server, wherever Pi runs", () => {
    const entry = { command: "/opt/zkapi/bin/zkapi-clientd", args: ["--config-dir", "/x/client", "mcp"], timeout: 660 };
    assert.deepEqual(setup({ env: { PI_ZKAPI_MCP: JSON.stringify(entry) } }).mcpServers.get("zkapi"), entry);
    // Unset (make demo ZKAPI=0, no Tor) or malformed: no zkapi tools.
    assert.equal(setup().mcpServers.size, 0);
    for (const bad of ["{", "null", '{"command":"zkapi-clientd","args":[]}', '{"command":"/x","args":"mcp"}']) {
        assert.equal(setup({ env: { PI_ZKAPI_MCP: bad } }).mcpServers.size, 0, bad);
    }
});

describe("success", () => {
    test("a cheap delegation within budget runs without a prompt and is charged its cap", async () => {
        const s = await startSession();
        const call = delegateCall({ ...TASK, model: "cheap/model" });
        assert.equal(await s.emit("tool_call", call), undefined);
        assert.equal(s.confirms.length, 0);
        assert.equal(s.status.get("zkapi"), "zkAPI $0.20/$1.00");
        await s.emit("tool_result", delegateResult(call, { text: "Index out of range; use len(xs)-1.", usage: 321 }));
        assert.equal(s.status.get("zkapi"), "zkAPI $0.20/$1.00");
        const row = egress.find((r) => r.status === "ok");
        assert.ok(row, JSON.stringify(egress));
        assert.match(row.purpose, /cheap\/model/);
        assert.match(row.detail ?? "", /cap \$0\.20, 321 tokens/);
        assert.ok(
            egress.every(
                (r) => !JSON.stringify(r).includes("Index out of range") && !JSON.stringify(r).includes("Find the bug"),
            ),
        );
    });

    test("an omitted model uses the profile's default model and its cap", async () => {
        const s = await startSession();
        assert.equal(await s.emit("tool_call", delegateCall(TASK)), undefined);
        assert.equal(s.status.get("zkapi"), "zkAPI $0.20/$1.00");
    });

    test("a confirmed above-threshold call runs and is charged", async () => {
        const s = await startSession({ confirm: () => true });
        assert.equal(await s.emit("tool_call", delegateCall({ ...TASK, model: "mid/model" })), undefined);
        assert.equal(s.confirms.length, 1);
        assert.match(s.confirms[0]!.message, /up to \$1\.00/);
        assert.match(s.confirms[0]!.message, /plain text/);
        assert.equal(s.status.get("zkapi"), "zkAPI $1.00/$1.00");
    });

    test("zkapi_list_models and other tools are not guarded", async () => {
        const s = await startSession();
        assert.equal(
            await s.emit("tool_call", {
                type: "tool_call",
                toolCallId: "l1",
                toolName: "mcp__zkapi__zkapi_list_models",
                input: {},
            }),
            undefined,
        );
        assert.equal(
            await s.emit("tool_call", { type: "tool_call", toolCallId: "r1", toolName: "read", input: { path: "x" } }),
            undefined,
        );
        assert.equal(daemon.requests.length, 0);
    });

    test("/zkapi models lists usable models with caps, without :online or capless entries", async () => {
        const s = await startSession();
        await s.command("zkapi", "models");
        const text = s.notes.at(-1)!.message;
        assert.match(text, /cheap\/model {2}cap \$0\.20 \[default\]/);
        assert.match(text, /big\/model {2}cap \$6\.00/);
        assert.doesNotMatch(text, /:online/);
        assert.doesNotMatch(text, /no cap/);
    });

    test("/zkapi status shows the operator, clientd, note balance, funding address and budget", async () => {
        const s = await startSession();
        await s.command("zkapi", "status");
        const block = s.blocks.at(-1)!;
        assert.equal(block.customType, "zkapi");
        assert.equal(block.display, true);
        const text = block.content;
        assert.match(text, /server: {3}down/);
        assert.match(text, /indexer: {2}down/);
        assert.match(text, /clientd: {2}serving .*Tor routing; default model cheap\/model/);
        assert.match(text, /note: {5}0\.004812 ETH private \(ready/);
        assert.match(text, new RegExp(`funding: {2}${FUNDING}`));
        assert.match(text, /budget: {3}\$0\.00 of \$1\.00/);
        assert.deepEqual(s.cli.calls[0], ["--config-dir", s.home.clientDir, "withdraw", "--allow-expensive-gas=false"]);
    });

    test("/zkapi status blocks never reach the model", async () => {
        const s = await startSession();
        await s.command("zkapi", "status");
        const messages = [
            { role: "user", content: "hi" },
            { role: "custom", customType: "zkapi", content: s.blocks.at(-1)!.content },
        ];
        const filtered = await s.emit("context", { type: "context", messages });
        assert.deepEqual(filtered.messages, [messages[0]]);
    });

    test("/zkapi status reports serve's deposit progress and skips the CLI while it funds the note", async () => {
        const s = await startSession();
        mkdirSync(join(s.home.root, "operator", "logs"), { recursive: true });
        writeFileSync(
            join(s.home.root, "operator", "logs", "clientd.log"),
            "zkapi-clientd 2026/11/30 14:40:54 request started method=GET route=/v1/models request=3\n" +
                "\u001b[1mFunds available.\u001b[0m Receiving account balance: 0.004987500000000000 ETH.\n" +
                "Preparing deposit of 0.004987046000000000 ETH...\n" +
                "zkapi-clientd 2026/11/30 14:41:00 request finished method=GET route=/v1/models status=200\n",
        );
        await s.command("zkapi", "status");
        const text = s.blocks.at(-1)!.content;
        assert.match(text, /serve: {4}Preparing deposit of 0\.004987046000000000 ETH\.\.\. \(\d+ s ago\)/);
        assert.match(text, /note: {5}not checked while serve is funding the note/);
        assert.equal(s.cli.calls.length, 0, "no CLI status during a deposit");
    });

    test("serve progress skips request noise, strips ANSI, redacts RPC keys and ages out", () => {
        const home = makeHome(undefined);
        homes.push(home.root);
        const log = join(home.root, "clientd.log");
        writeFileSync(
            log,
            "zkapi-clientd: wallet: the RPC https://eth-sepolia.g.alchemy.com/v2/alch_cI158Zx-1iDa-86liS-xT is unavailable\n[supervisor] zkapi-clientd serve exited (code 1); restarting in 5 s\n",
        );
        const p = serveProgress(log)!;
        assert.match(p.line, /alchemy\.com\/v2\/<key> is unavailable/);
        assert.equal(p.funding, false);
        writeFileSync(log, "\u001b[32mWatching the receiving account\u001b[0m on Sepolia\n");
        assert.equal(serveProgress(log)!.funding, true);
        assert.equal(
            serveProgress(log, Date.now() + 10 * 60_000)!.funding,
            false,
            "a stale log is not an active deposit",
        );
        assert.equal(serveProgress(join(home.root, "missing.log")), undefined);
    });

    test("/zkapi fund hands the agent a Railgun unshield to the clientd funding address", async () => {
        const s = await startSession();
        await s.command("zkapi", "fund 0.005");
        assert.equal(s.confirms.length, 1);
        assert.match(s.confirms[0]!.message, /Unshield 0\.005 ETH/);
        assert.equal(s.sent.length, 1);
        const text = String(s.sent[0]!.content);
        assert.match(text, /mcp__pi-wallet__unshield/);
        assert.ok(text.includes(`"recipient": "${FUNDING}"`));
        assert.ok(text.includes('"token": "ETH"'));
        assert.ok(text.includes('"amount": "0.005"'));
        assert.ok(text.includes(FUNDING_LABEL));
        assert.doesNotMatch(text, /prepare_payment/);
        assert.deepEqual(s.sent[0]!.options, { deliverAs: "followUp" });
    });

    test("/zkapi fund --public warns about linking and uses prepare_payment with the funding memo", async () => {
        const s = await startSession();
        await s.command("zkapi", "fund 0.005 --public");
        assert.match(s.confirms[0]!.message, /links your public 0x/);
        const text = String(s.sent[0]!.content);
        assert.match(text, /mcp__pi-wallet__prepare_payment/);
        assert.ok(text.includes(`"to": "${FUNDING}"`));
        assert.ok(text.includes(`"memo": "${FUNDING_LABEL}"`));
    });

    test("the local inference key is sent only when the profile requires it", async () => {
        let s = await startSession();
        await s.emit("tool_call", delegateCall(TASK));
        assert.ok(daemon.requests.length > 0 && daemon.requests.every((r) => r.auth === undefined));
        daemon.requests.length = 0;
        s = await startSession({ profile: profileFor(daemon.listen, { require_api_key: true }) });
        await s.emit("tool_call", delegateCall(TASK));
        assert.ok(daemon.requests.every((r) => r.auth === "Bearer local-inference-key-that-should-stay-local-000"));
    });
});

// ------------------------------------------------------------------- denial

describe("denial", () => {
    test("calls beyond the session budget are blocked", async () => {
        const s = await startSession();
        for (let i = 0; i < 5; i += 1) {
            assert.equal(
                await s.emit("tool_call", delegateCall({ ...TASK, model: "cheap/model" })),
                undefined,
                `call ${i}`,
            );
        }
        const blocked = await s.emit("tool_call", delegateCall({ ...TASK, model: "cheap/model" }));
        assert.equal(blocked?.block, true);
        assert.match(blocked.reason, /budget is \$1\.00 with \$0\.00 left/);
        assert.match(blocked.reason, /\/zkapi budget/);
        assert.ok(egress.some((r) => r.status === "blocked" && /^budget:/.test(r.detail ?? "")));
    });

    test("a model whose cap exceeds the whole budget is blocked before any prompt", async () => {
        const s = await startSession({ confirm: () => true });
        const result = await s.emit("tool_call", delegateCall({ ...TASK, model: "big/model" }));
        assert.equal(result?.block, true);
        assert.equal(s.confirms.length, 0);
    });

    test("an above-threshold call the user declines is blocked and not charged", async () => {
        const s = await startSession({ confirm: () => false });
        const result = await s.emit("tool_call", delegateCall({ ...TASK, model: "mid/model" }));
        assert.equal(result?.block, true);
        assert.match(result.reason, /declined/);
        assert.equal(s.status.get("zkapi"), "zkAPI $0.00/$1.00");
    });

    test("an above-threshold call without a UI is blocked", async () => {
        const s = await startSession({ hasUI: false });
        const result = await s.emit("tool_call", delegateCall({ ...TASK, model: "mid/model" }));
        assert.equal(result?.block, true);
        assert.match(result.reason, /no UI/);
    });

    test("a lower confirm threshold from the environment prompts even cheap calls", async () => {
        const s = await startSession({ env: { ZKAPI_CONFIRM_ABOVE_USD: "0.1" }, confirm: () => false });
        assert.equal((await s.emit("tool_call", delegateCall(TASK)))?.block, true);
        assert.equal(s.confirms.length, 1);
    });

    test("the daemon being down blocks (fail closed)", async () => {
        const s = await startSession({ profile: profileFor("127.0.0.1:9") });
        const result = await s.emit("tool_call", delegateCall(TASK));
        assert.equal(result?.block, true);
        assert.match(result.reason, /not reachable/);
    });

    test("no client profile blocks and hides the footer", async () => {
        const s = await startSession({ profile: null });
        assert.equal(s.status.get("zkapi"), undefined);
        const result = await s.emit("tool_call", delegateCall(TASK));
        assert.equal(result?.block, true);
        assert.match(result.reason, /no zkapi-clientd profile/);
    });

    test("a profile without tor:// routing blocks before contacting the daemon", async () => {
        const s = await startSession({ profile: profileFor(daemon.listen, { relay_url: "" }) });
        const result = await s.emit("tool_call", delegateCall(TASK));
        assert.equal(result?.block, true);
        assert.match(result.reason, /tor:\/\//);
        assert.equal(daemon.requests.length, 0);
    });

    test("/zkapi fund the user cancels sends nothing to the wallet", async () => {
        const s = await startSession({ confirm: () => false });
        await s.command("zkapi", "fund 0.005");
        assert.equal(s.sent.length, 0);
        assert.match(s.notes.at(-1)!.message, /cancelled/);
    });

    test("the funding instruction leaves the decision to the wallet policy and never self-escalates to public", () => {
        const text = fundingInstruction(FUNDING, "0.005", "private");
        assert.match(text, /signed policy and the user's approval are the final gate/);
        assert.match(text, /do not switch to a public transfer on your own/);
        assert.match(
            fundingInstruction(FUNDING, "0.005", "public"),
            /If the policy denies it, report the denial instead of retrying/,
        );
    });

    test("/zkapi fund without a funding address from clientd sends nothing", async () => {
        const s = await startSession({ cli: fakeCli(() => fail("zkapi-clientd: configuration missing")) });
        await s.command("zkapi", "fund 0.005");
        assert.equal(s.sent.length, 0);
        assert.equal(s.notes.at(-1)!.type, "error");
    });
});

// ---------------------------------------------------------------- malformed

describe("malformed input", () => {
    const cases: Array<[string, Record<string, unknown>, RegExp]> = [
        ["unknown argument", { ...TASK, messages: [] }, /unknown argument\(s\): messages/],
        ["missing task", { context: "x" }, /task is required/],
        ["blank task", { task: "   " }, /task is required/],
        ["non-string task", { task: 42 }, /task must be a string/],
        ["oversize task", { task: "a".repeat(MAX_TASK_BYTES + 1) }, /limit is 32768 bytes/],
        ["oversize multibyte task", { task: "é".repeat(MAX_TASK_BYTES / 2 + 1) }, /limit is 32768 bytes/],
        ["oversize context", { task: "t", context: "a".repeat(MAX_CONTEXT_BYTES + 1) }, /limit is 196608 bytes/],
        ["NUL in task", { task: "a\u0000b" }, /NUL/],
        ["bad model ID", { ...TASK, model: "bad model" }, /model ID/],
        ["online model", { ...TASK, model: "cheap/model:online" }, /:online/],
        ["zero tokens", { ...TASK, max_output_tokens: 0 }, /max_output_tokens/],
        ["too many tokens", { ...TASK, max_output_tokens: 40000 }, /max_output_tokens/],
        ["fractional tokens", { ...TASK, max_output_tokens: 1.5 }, /max_output_tokens/],
        ["bad effort", { ...TASK, reasoning_effort: "max" }, /reasoning_effort/],
        ["API key in task", { task: "use key sk-or-v1-" + "a".repeat(48) }, /API key/],
        ["PEM key in context", { task: "t", context: "-----BEGIN EC PRIVATE KEY-----\nabc" }, /PEM private key/],
        ["0zk address", { task: "pay 0zk1" + "q".repeat(100) }, /Railgun 0zk/],
    ];
    for (const [name, input, reason] of cases) {
        test(`blocks ${name}`, async () => {
            const s = await startSession();
            const result = await s.emit("tool_call", delegateCall(input));
            assert.equal(result?.block, true, name);
            assert.match(result.reason, reason);
            assert.equal(daemon.requests.length, 0, "rejected before contacting the daemon");
        });
    }

    test("a public 0x address and a tx hash in context are allowed", () => {
        const check = validateDelegateArgs({ task: "explain this tx", context: `${WALLET} 0x${"1".repeat(64)}` });
        assert.equal(check.ok, true);
    });

    test("a model unknown to the catalog is blocked", async () => {
        const s = await startSession();
        const result = await s.emit("tool_call", delegateCall({ ...TASK, model: "nobody/knows" }));
        assert.equal(result?.block, true);
        assert.match(result.reason, /not in zkapi-clientd's catalog/);
    });

    test("garbage from the daemon blocks", async () => {
        const s = await startSession();
        daemon.mode = "garbage";
        const result = await s.emit("tool_call", delegateCall(TASK));
        assert.equal(result?.block, true);
        assert.match(result.reason, /not reachable|invalid model catalog/);
    });

    test("a failing model catalog blocks", async () => {
        const s = await startSession();
        daemon.mode = "models-500";
        const result = await s.emit("tool_call", delegateCall(TASK));
        assert.equal(result?.block, true);
        assert.match(result.reason, /HTTP 500/);
    });

    test("one failed catalog read (clientd's 20 s Tor timeout) is retried", async () => {
        const s = await startSession();
        daemon.mode = "models-500-once";
        const result = await s.emit("tool_call", delegateCall(TASK));
        assert.notEqual(result?.block, true, result?.reason);
    });

    test("a catalog read in this session keeps serving when the daemon's catalog later fails", async () => {
        const s = await startSession();
        const first = await s.emit("tool_call", delegateCall(TASK));
        assert.notEqual(first?.block, true, first?.reason);
        daemon.mode = "models-500";
        const second = await s.emit("tool_call", delegateCall(TASK));
        assert.notEqual(second?.block, true, second?.reason);
    });

    test("an allowed-model list (ZKAPI_ALLOWED_MODELS) blocks every other model", async () => {
        const s = await startSession({ env: { ZKAPI_ALLOWED_MODELS: "cheap/model, other/cheap" } });
        const blocked = await s.emit("tool_call", delegateCall({ ...TASK, model: "mid/model" }));
        assert.equal(blocked?.block, true);
        assert.match(
            blocked.reason,
            /mid\/model is not in the user's allowed zkAPI models \(ZKAPI_ALLOWED_MODELS\).*cheap\/model, other\/cheap/,
        );
        assert.equal(await s.emit("tool_call", delegateCall({ ...TASK, model: "cheap/model" })), undefined);
        assert.equal(await s.emit("tool_call", delegateCall(TASK)), undefined, "the default cheap/model is allowed");
        assert.equal(daemon.requests.filter((r) => r.path.includes("delegate")).length, 0, "the guard never sends");
    });

    test("models.txt limits the models, and a default model outside it blocks calls without a model", async () => {
        const s = setup();
        writeFileSync(
            join(s.home.root, "models.txt"),
            "# cheap models only\nmid/model   # fine for code\n\nnot a model id\n",
        );
        await s.emit("session_start", { type: "session_start", reason: "startup" });
        const result = await s.emit("tool_call", delegateCall(TASK));
        assert.equal(result?.block, true);
        assert.match(
            result.reason,
            /the default model cheap\/model is not in the user's allowed zkAPI models \(.*models\.txt\).*use one of: mid\/model$/,
        );
    });

    test("model lists parse IDs from lines, commas and spaces, skipping comments and junk", () => {
        assert.deepEqual(parseModelList("a/b, c/d e/f:free\n# x/y\ng/h # i/j\nnot-an-id\na/b"), [
            "a/b",
            "c/d",
            "e/f:free",
            "g/h",
        ]);
        assert.deepEqual(parseModelList(""), []);
    });

    test("fund amounts are validated", () => {
        for (const bad of [undefined, "", "abc", "-1", "1e-3", "0.0001", "5", "0.1.2", "01"]) {
            assert.equal(checkFundAmount(bad, 0.1).ok, false, String(bad));
        }
        assert.deepEqual(checkFundAmount("0.005", 0.1), { ok: true, amount: "0.005" });
        assert.throws(() => fundingInstruction("not-an-address", "0.005", "private"));
    });

    test("/zkapi fund with a bad amount never calls clientd", async () => {
        const s = await startSession();
        await s.command("zkapi", "fund lots");
        assert.equal(s.cli.calls.length, 0);
        assert.equal(s.notes.at(-1)!.type, "error");
    });

    test("/zkapi withdraw rejects a non-address destination", async () => {
        const s = await startSession({ input: "vitalik" });
        await s.command("zkapi", "withdraw");
        assert.equal(s.cli.calls.length, 0);
        assert.match(s.notes.at(-1)!.message, /0x address/);
    });

    test("profiles that listen off loopback or by name are refused", () => {
        for (const listen of [
            "0.0.0.0:8787",
            "localhost:8787",
            "10.0.0.1:8787",
            "127.0.0.1",
            "127.0.0.1:0",
            "127.0.0.1:70000",
            8787,
        ]) {
            assert.throws(() => loopbackOrigin(listen), String(listen));
        }
        assert.equal(loopbackOrigin("127.0.0.1:8787"), "http://127.0.0.1:8787");
        assert.equal(loopbackOrigin("[::1]:8787"), "http://[::1]:8787");
    });

    test("a corrupt config.json is reported, not trusted", () => {
        const home = makeHome(undefined);
        homes.push(home.root);
        assert.throws(() => readClientProfile(home.clientDir), /no zkapi-clientd profile/);
    });
});

// ---------------------------------------------------------------- lifecycle

describe("lifecycle", () => {
    test("withdraw: quote → user approves → approve that exact quote → done", async () => {
        const cli = fakeCli((args) => {
            if (args.includes("--to")) return ok(quoteOut(QUOTE_ID));
            if (args.includes("--approve")) return ok("complete: Withdrawal confirmed.\nTransaction: 0xabc");
            return ok(STATUS_OUT);
        });
        const s = await startSession({ cli });
        await s.command("zkapi", `withdraw ${WALLET}`);
        assert.deepEqual(
            cli.calls.map((args) => args.slice(2)),
            [
                ["withdraw", "--to", WALLET],
                ["withdraw", "--approve", QUOTE_ID],
            ],
        );
        assert.match(s.confirms[0]!.message, /Fixed amount: 0\.004812 ETH/);
        assert.match(s.notes.at(-1)!.message, /done/);
    });

    test("withdraw: an expired quote is re-quoted and the new quote approved", async () => {
        let quotes = 0;
        const cli = fakeCli((args) => {
            if (args.includes("--to")) return ok(quoteOut(quotes++ === 0 ? QUOTE_ID : QUOTE_ID_2));
            if (args.includes(QUOTE_ID))
                return fail(
                    "quote changed; the quote expired or was replaced, and nothing was approved; rerun withdraw --to " +
                        WALLET,
                );
            return ok("complete: Withdrawal confirmed.");
        });
        const s = await startSession({ cli });
        await s.command("zkapi", `withdraw ${WALLET}`);
        assert.deepEqual(
            cli.calls.map((args) => args.slice(2).join(" ")),
            [
                `withdraw --to ${WALLET}`,
                `withdraw --approve ${QUOTE_ID}`,
                `withdraw --to ${WALLET}`,
                `withdraw --approve ${QUOTE_ID_2}`,
            ],
        );
        assert.equal(s.confirms.length, 2);
        assert.match(s.notes.at(-1)!.message, /done/);
    });

    test("withdraw: a declined quote is never approved", async () => {
        const cli = fakeCli((args) => (args.includes("--to") ? ok(quoteOut(QUOTE_ID)) : ok("")));
        const s = await startSession({ cli, confirm: () => false });
        await s.command("zkapi", `withdraw ${WALLET}`);
        assert.equal(cli.calls.length, 1);
        assert.match(s.notes.at(-1)!.message, /nothing was signed/);
    });

    test("withdraw: a quote naming another destination is refused", async () => {
        const other = "0x" + "99".repeat(20);
        const cli = fakeCli(() => ok(quoteOut(QUOTE_ID, other)));
        const s = await startSession({ cli });
        await s.command("zkapi", `withdraw ${WALLET}`);
        assert.equal(cli.calls.length, 1);
        assert.equal(s.confirms.length, 0);
    });

    test("the budget resets on each new session", async () => {
        const s = await startSession({ confirm: () => true });
        await s.emit("tool_call", delegateCall({ ...TASK, model: "mid/model" }));
        assert.equal((await s.emit("tool_call", delegateCall(TASK)))?.block, true);
        await s.emit("session_start", { type: "session_start", reason: "new" });
        assert.equal(s.status.get("zkapi"), "zkAPI $0.00/$1.00");
        assert.equal(await s.emit("tool_call", delegateCall(TASK)), undefined);
    });

    test("/zkapi budget raises this session's limit", async () => {
        const s = await startSession({ confirm: () => true });
        await s.command("zkapi", "budget 7");
        assert.equal(s.status.get("zkapi"), "zkAPI $0.00/$7.00");
        assert.equal(await s.emit("tool_call", delegateCall({ ...TASK, model: "big/model" })), undefined);
        await s.command("zkapi", "budget lots");
        assert.equal(s.notes.at(-1)!.type, "error");
    });

    test("a pre-send rejection is refunded; an ambiguous failure stays charged", async () => {
        const s = await startSession();
        const first = delegateCall(TASK);
        await s.emit("tool_call", first);
        await s.emit(
            "tool_result",
            delegateResult(first, {
                isError: true,
                text: "Delegation requires Tor routing. (delegation_requires_tor)",
            }),
        );
        assert.equal(s.status.get("zkapi"), "zkAPI $0.00/$1.00");
        assert.ok(egress.some((r) => r.status === "rejected, nothing sent"));

        const second = delegateCall(TASK);
        await s.emit("tool_call", second);
        await s.emit(
            "tool_result",
            delegateResult(second, {
                isError: true,
                text: "The delegation was canceled or timed out. It was not retried; if it reached the provider it may have been charged.",
            }),
        );
        assert.equal(s.status.get("zkapi"), "zkAPI $0.20/$1.00");
        assert.ok(egress.some((r) => r.status === "error, may be charged"));
    });

    test("the session budget is cent-exact and refunds once", () => {
        const budget = new SessionBudget(1);
        for (let i = 0; i < 10; i += 1) assert.equal(budget.charge(`c${i}`, 0.1), true);
        assert.equal(budget.charge("c10", 0.000001), false);
        budget.refund("c3");
        budget.refund("c3");
        assert.equal(budget.snapshot().spentUsd, 0.9);
        assert.equal(budget.charge("c3", 0.1), true);
        assert.equal(budget.charge("c3", 0.1), true, "re-charging the same call ID is a no-op");
        assert.equal(budget.snapshot().spentUsd, 1);
    });

    test("pre-send rejection detection", () => {
        assert.equal(
            isPreSendRejection(
                "The running zkapi-clientd daemon does not provide strict delegation (an older build). Upgrade zkapi-clientd and restart serve. Nothing was spent.",
            ),
            true,
        );
        assert.equal(isPreSendRejection("model not found (model_not_found)"), true);
        assert.equal(isPreSendRejection("upstream error (inference_transport_failed)"), false);
        assert.equal(
            isPreSendRejection("The daemon returned an invalid delegation result. The delegation's outcome is unknown"),
            false,
        );
    });
});

describe("clientd output parsing", () => {
    test("status lines", () => {
        assert.deepEqual(parseNoteStatus(STATUS_OUT), {
            network: "Sepolia",
            privateBalanceEth: "0.004812",
            fundingAddress: FUNDING,
            phase: "ready",
            message: "The private balance is ready to withdraw.",
        });
        assert.deepEqual(parseNoteStatus("garbage\n\u001b[31mnope"), {});
    });

    test("quote", () => {
        const quote = parseQuote(quoteOut(QUOTE_ID));
        assert.equal(quote?.id, QUOTE_ID);
        assert.equal(quote?.amountEth, "0.004812");
        assert.equal(quote?.destination, WALLET);
        assert.equal(quote?.expires, "2026-11-29T18:00:00Z");
        assert.match(quote!.text, /^Sepolia withdrawal quote/);
        assert.equal(parseQuote(STATUS_OUT), undefined);
        assert.equal(parseQuote("--approve deadbeef"), undefined);
    });
});
