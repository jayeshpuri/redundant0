import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, renameSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { registerAudit } from "../index.ts";
import { redactionPreview } from "../redact.ts";
import { createAuditRenderer } from "../renderer.ts";
import { createEgressTailer } from "../tail.ts";
import { askOptimus } from "../../optimus/src/client.ts";
import { logDecision } from "../../optimus/src/state.ts";

const temp = mkdtempSync(join(tmpdir(), "egress-test-"));
after(() => rmSync(temp, { recursive: true, force: true }));

// Most tests assert the visible path; the hidden-mode test overrides this.
process.env.EGRESS_CHAT = "collapsed";

type Handler = (event: Record<string, unknown>) => unknown;

function fakePi() {
  const handlers = new Map<string, Handler[]>();
  const sent: Array<{ message: Record<string, unknown>; options?: Record<string, unknown> }> = [];
  const renderers = new Map<string, unknown>();
  const api = {
    on(event: string, handler: Handler) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
      return () => {};
    },
    sendMessage(message: Record<string, unknown>, options?: Record<string, unknown>) {
      sent.push({ message, options });
    },
    registerMessageRenderer(customType: string, renderer: unknown) {
      renderers.set(customType, renderer);
    },
    registerCommand() {},
  } as unknown as ExtensionAPI;

  const emit = (event: string, payload: Record<string, unknown> = {}) => {
    const results: unknown[] = [];
    for (const handler of handlers.get(event) ?? []) results.push(handler(payload));
    return results;
  };

  return { api, sent, emit, handlers, renderers };
}

function custom(customType: string) {
  return { role: "custom", customType, content: "row", display: true };
}

test("the context filter removes egress, pii, and optimus messages only", () => {
  const { api, emit } = fakePi();
  registerAudit(api);

  const messages = [
    { role: "user", content: "hello" },
    custom("egress"),
    custom("pii"),
    custom("optimus"),
    custom("other-extension"),
    { role: "assistant", content: "hi" },
  ];

  for (const event of ["context", "context_with_system"]) {
    const [result] = emit(event, { type: event, messages }) as Array<{
      messages: Array<{ role?: string; customType?: string }>;
    }>;
    assert.ok(result, `${event} returned nothing`);
    assert.deepEqual(
      result.messages.map((message) => message.customType ?? message.role),
      ["user", "other-extension", "assistant"],
      event,
    );
  }
});

test("PII and Jev are live; egress is one combined block at prompt end", () => {
  const { api, sent, emit } = fakePi();
  registerAudit(api);

  emit("before_agent_start", {
    messageType: "user",
    prompt: "pay alice@example.com 20 USDC for logo work",
  });
  emit("tool_result", {
    toolName: "mcp__pi-wallet__prepare_payment",
    input: { amount: "20", token: "USDC", to: "0x" + "11".repeat(20) },
    content: [{ type: "text", text: "{}" }],
    isError: false,
  });

  // PII is already visible before the prompt ends.
  assert.equal(sent.filter((entry) => entry.message.customType === "pii").length, 2);
  assert.equal(sent.filter((entry) => entry.message.customType === "egress").length, 0);

  emit("before_provider_request", { payload: { model: "test-model", messages: [] } });
  emit("before_provider_request", { payload: { model: "test-model-2", messages: [] } });
  emit("agent_end", {});

  const egressBlocks = sent.filter((entry) => entry.message.customType === "egress");
  assert.equal(egressBlocks.length, 1, "egress must be a single combined block");
  const egressBody = String(egressBlocks[0]!.message.content);
  assert.match(egressBody, /test-model/);
  assert.match(egressBody, /test-model-2/);

  for (const entry of sent) {
    assert.equal(entry.message.display, true);
    assert.equal(entry.options?.triggerTurn, false);
    assert.match(String(entry.message.customType), /^(egress|pii|optimus)$/);
  }

  const piiBody = sent
    .filter((entry) => entry.message.customType === "pii")
    .map((entry) => String(entry.message.content))
    .join("\n");
  // The raw prompt never lands in an audit block (they are kept in /export).
  assert.ok(!piiBody.includes("alice@example.com"), piiBody);
  assert.match(piiBody, /pay alice@…\.com 20 USDC/);
  assert.match(piiBody, /\[EMAIL_ADDRESS_1\]/);
  assert.match(piiBody, /public chain \(prepare_payment\)/);
  // prepare_payment's recipient is `to`, and it is shown masked.
  assert.match(piiBody, /→ 0x1111…1111/);
  assert.ok(!piiBody.includes("0x" + "11".repeat(20)));
});

test("a wallet call that was blocked or failed leaves no public-chain row", () => {
  const { api, sent, emit } = fakePi();
  registerAudit(api);
  emit("before_agent_start", { messageType: "user", prompt: "pay bob 5 USDC" });
  // The call is proposed (and then blocked by a guard): no row yet.
  emit("tool_call", { toolName: "mcp__pi-wallet__prepare_payment", input: { amount: "5", token: "USDC", to: "0x" + "22".repeat(20) } });
  // A blocked/failed call reaches tool_result only as an error.
  emit("tool_result", {
    toolName: "mcp__pi-wallet__prepare_payment",
    input: { amount: "5", token: "USDC", to: "0x" + "22".repeat(20) },
    content: [{ type: "text", text: "blocked" }],
    isError: true,
  });
  assert.equal(sent.filter((entry) => String(entry.message.content).includes("public chain")).length, 0);
});

test("shielded tools keep using `recipient` for the public-chain row", () => {
  const { api, sent, emit } = fakePi();
  registerAudit(api);
  emit("tool_result", {
    toolName: "mcp__pi-wallet__unshield",
    input: { amount: "1", token: "USDC", recipient: "0x" + "33".repeat(20) },
    content: [{ type: "text", text: "{}" }],
    isError: false,
  });
  const body = sent.map((entry) => String(entry.message.content)).join("\n");
  assert.match(body, /public chain \(unshield\)/);
  assert.match(body, /→ 0x3333…3333/);
});

test("a real Bech32m 0zk address is detected and redacted", () => {
  // Encoded with @railgun-community/engine encodeAddress (bech32m, contains "0").
  const zk = "0zk1q8xfcemjc9pawyd9736wts2mnpwx49zw2ujkm2ghyn2ura8qr0aqlrv7j6fe3z53l7s9gx0n9a7kwet0ex6nkyrvc9auy4rel65hw5sz85hu62s4ty5zvsv4uw8";
  const preview = redactionPreview(`send to ${zk} please`);
  assert.equal(preview.count, 1, preview.text);
  assert.ok(!preview.text.includes(zk));
});

test("the redaction preview never keeps the raw identifier in the redacted column", () => {
  const preview = redactionPreview("email alice@example.com and wallet 0x" + "ab".repeat(20));
  assert.ok(!preview.text.includes("alice@example.com"), preview.text);
  assert.equal(preview.count, 2);
});

test("Jev decisions are grouped into one block per turn", async () => {
  const { api, sent, emit } = fakePi();
  registerAudit(api);

  await logDecision({
    timestamp: new Date().toISOString(),
    stage: "tool_call",
    subject: "bash",
    outcome: "warn",
    reason: "risk score 0.72 is above the warn threshold",
  });
  await logDecision({
    timestamp: new Date().toISOString(),
    stage: "tool_result",
    subject: "read",
    outcome: "allow",
    reason: "clean",
  });

  assert.equal(
    sent.filter((entry) => entry.message.customType === "optimus").length,
    0,
    "Jev rows must wait for the turn boundary",
  );

  emit("turn_end", {});

  const blocks = sent.filter((entry) => entry.message.customType === "optimus");
  assert.equal(blocks.length, 1, "a burst of decisions must be one block");
  const body = String(blocks[0]!.message.content);
  assert.match(body, /bash/);
  assert.match(body, /risk score 0\.72/);
  assert.match(body, /read/);
});

test("the Jev fetch emits one egress row on success and one on failure", async (t) => {
  const realFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
  });

  const question = { risk: { type: "score", instructions: "rate", criteria: [] } };

  const ok = fakePi();
  registerAudit(ok.api);
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        answers: { risk: { type: "score", score: 0.2, probabilities: {} } },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  await askOptimus({ task: "x" }, question, "test-key");
  ok.emit("agent_end", {});
  const success = ok.sent.find((entry) => entry.message.customType === "egress");
  assert.ok(success, "missing success egress block");
  assert.match(String(success.message.content), /openrouter\/jev/);

  const bad = fakePi();
  registerAudit(bad.api);
  globalThis.fetch = async () => new Response("nope", { status: 500 });
  await assert.rejects(() => askOptimus({ task: "x" }, question, "test-key"));
  bad.emit("agent_end", {});
  const failure = bad.sent.find((entry) => entry.message.customType === "egress");
  assert.ok(failure, "missing failure egress block");
  assert.match(String(failure.message.content), /500/);
});

test("batching caps a block at 50 rows", () => {
  const { api, sent, emit } = fakePi();
  registerAudit(api);

  for (let index = 0; index < 60; index += 1) {
    emit("before_provider_request", { payload: { model: `m${index}`, messages: [] } });
  }
  emit("agent_end", {});

  const block = sent.find((entry) => entry.message.customType === "egress");
  assert.ok(block, "missing egress block");
  assert.match(String(block.message.content), /…10 more/);
});

test("hidden mode keeps the TUI empty but keeps the block in the session", () => {
  const previous = process.env.EGRESS_CHAT;
  process.env.EGRESS_CHAT = "hidden";
  try {
    const { api, sent, emit, renderers } = fakePi();
    registerAudit(api);

    emit("before_agent_start", {
      messageType: "user",
      prompt: "email alice@example.com about the invoice",
    });
    emit("before_provider_request", { payload: { model: "m", messages: [] } });
    emit("agent_end", {});

    assert.ok(sent.length >= 2, "blocks must still be recorded");
    for (const entry of sent) {
      assert.equal(entry.message.display, true, "export needs display:true");
      assert.ok(String(entry.message.content).length > 0);
    }

    const theme = { fg: (_c: string, t: string) => t, bold: (t: string) => t } as never;
    const collapsed = {
      expanded: false,
      outputPad: 1,
      keyText: () => "ctrl+o",
      keyHint: () => "ctrl+o to expand",
    } as never;
    const renderer = renderers.get("egress") as (
      message: unknown,
      options: unknown,
      theme: unknown,
    ) => { render(width: number): readonly string[] } | undefined;
    const egressEntry = sent.find((entry) => entry.message.customType === "egress");
    assert.ok(egressEntry, "missing egress block");
    const component = renderer(egressEntry.message, collapsed, theme);
    assert.ok(component, "hidden renderer must return a component");
    assert.deepEqual(component.render(120), [], "hidden renderer draws no rows");
    assert.equal(renderer(egressEntry.message, { ...collapsed, expanded: true } as never, theme), undefined);
  } finally {
    if (previous === undefined) delete process.env.EGRESS_CHAT;
    else process.env.EGRESS_CHAT = previous;
  }
});

test("collapsed blocks show a summary, two rows, and an expand hint", () => {
  const theme = {
    fg: (_color: string, text: string) => text,
    bold: (text: string) => text,
  } as never;
  const options = {
    expanded: false,
    outputPad: 1,
    keyText: () => "ctrl+o",
    keyHint: (_binding: string, description: string) => `ctrl+o ${description}`,
  } as never;
  const details = {
    kind: "egress" as const,
    headers: ["dest", "purpose", "status"],
    rows: [
      ["llm provider", "request", "sent"],
      ["openrouter/jev", "decisions", "200"],
      ["rpc", "broadcast", "ok"],
    ],
  };
  const message = { customType: "egress", role: "custom", content: "", display: true, details } as never;

  const renderer = createAuditRenderer("egress");
  const component = renderer(message, options, theme);
  assert.ok(component, "collapsed renderer must return a component");
  const lines = component.render(120);
  assert.match(lines[0]!, /\[egress\]/);
  assert.match(lines[0]!, /3 rows/);
  assert.equal(lines.length, 4, "summary + 2 rows + hint");
  assert.match(lines.join("\n"), /openrouter\/jev/);
  assert.match(lines.join("\n"), /…1 more/);
  assert.match(lines.join("\n"), /ctrl\+o to expand/);

  assert.equal(renderer(message, { ...options, expanded: true } as never, theme), undefined);
  assert.equal(renderer({ ...message, details: undefined } as never, options, theme), undefined);
});

test("the wallet JSONL tailer reads incrementally and dedupes by seq", () => {
  const file = join(temp, "egress.jsonl");
  writeFileSync(file, "");
  appendFileSync(file, `${JSON.stringify({ seq: 1, ts: "t", dest: "rpc", purpose: "a" })}\n`);
  appendFileSync(file, `${JSON.stringify({ seq: 2, ts: "t", dest: "rpc", purpose: "b" })}\n`);
  appendFileSync(file, `${JSON.stringify({ seq: 2, ts: "t", dest: "rpc", purpose: "b" })}\n`);
  appendFileSync(file, "not json\n");

  const tailer = createEgressTailer(file);
  const first = tailer.readNew();
  assert.deepEqual(first.map((row) => row.purpose), ["a", "b"]);
  assert.deepEqual(tailer.readNew(), []);

  appendFileSync(file, `${JSON.stringify({ seq: 3, ts: "t", dest: "rpc", purpose: "c" })}\n`);
  assert.deepEqual(tailer.readNew().map((row) => row.purpose), ["c"]);
});

test("the tailer keeps multi-byte UTF-8 intact when a write spans reads", () => {
  const file = join(temp, "utf8.jsonl");
  const line = Buffer.from(
    `${JSON.stringify({ seq: 1, ts: "t", dest: "rpc", purpose: "sök-日本語", detail: "payload 🚀 …" })}\n`,
    "utf8",
  );
  writeFileSync(file, "");

  const tailer = createEgressTailer(file);
  // Feed the line in slices that repeatedly cut inside multi-byte characters.
  // Every slice except the last leaves the line incomplete, so the tailer must
  // emit nothing; the last slice carries the newline and must deliver the
  // line intact, with no replacement characters.
  const steps = [3, 5, 7, 2, 6, 4, 8];
  let at = 0;
  let i = 0;
  while (at < line.length) {
    const end = Math.min(line.length, at + steps[i % steps.length]!);
    i += 1;
    appendFileSync(file, line.subarray(at, end));
    at = end;
    const events = tailer.readNew();
    if (end < line.length) {
      assert.deepEqual(events, [], "nothing is emitted before the line is complete");
    } else {
      assert.equal(events.length, 1);
      assert.equal(events[0]!.purpose, "sök-日本語");
      assert.equal(events[0]!.detail, "payload 🚀 …");
    }
  }

  const events = tailer.readNew();
  assert.deepEqual(events, [], "the line was already delivered by the completing read");
});

test("the tailer follows a same-size rotation and honors the new generation's seq numbers", () => {
  const file = join(temp, "rotate-same.jsonl");
  const row = (tag: string, seq: number) =>
    `${JSON.stringify({ seq, ts: "t", dest: "rpc", purpose: `${tag}-${seq}` })}\n`;
  writeFileSync(file, row("old", 1) + row("old", 2) + row("old", 3));
  const tailer = createEgressTailer(file);
  assert.deepEqual(tailer.readNew().map((r) => r.purpose), ["old-1", "old-2", "old-3"]);

  // Rotate: the old file moves aside and a new file of the SAME byte size
  // takes the path, with its writer restarting seq numbering. The old size
  // guard (size < offset) sees nothing here; only file identity does.
  renameSync(file, `${file}.1`);
  writeFileSync(file, row("new", 1) + row("new", 2) + row("new", 3));
  assert.deepEqual(tailer.readNew().map((r) => r.purpose), ["new-1", "new-2", "new-3"]);
  assert.deepEqual(tailer.readNew(), []);
});

test("the tailer follows a larger rotation from byte 0, not from the old offset", () => {
  const file = join(temp, "rotate-big.jsonl");
  const row = (seq: number) => `${JSON.stringify({ seq, ts: "t", dest: "rpc", purpose: `r${seq}` })}\n`;
  writeFileSync(file, row(1) + row(2));
  const tailer = createEgressTailer(file);
  assert.deepEqual(tailer.readNew().map((r) => r.purpose), ["r1", "r2"]);

  // The replacement file is larger than the old offset: every new row must
  // arrive, including the ones before the old byte offset, and the reused
  // seq numbers must not be deduped away.
  renameSync(file, `${file}.1`);
  writeFileSync(file, row(1) + row(2) + row(3) + row(4) + row(5));
  assert.deepEqual(tailer.readNew().map((r) => r.purpose), ["r1", "r2", "r3", "r4", "r5"]);
});

test("same-file truncation starts over but keeps the dedupe set", () => {
  const file = join(temp, "truncate.jsonl");
  const row = (seq: number, purpose: string) =>
    `${JSON.stringify({ seq, ts: "t", dest: "rpc", purpose })}\n`;
  writeFileSync(file, row(1, "old-1") + row(2, "old-2"));
  const tailer = createEgressTailer(file);
  assert.deepEqual(tailer.readNew().map((r) => r.purpose), ["old-1", "old-2"]);

  // copytruncate: the same file emptied; the same writer continues its seqs.
  writeFileSync(file, "");
  appendFileSync(file, row(3, "cont-3"));
  assert.deepEqual(tailer.readNew().map((r) => r.purpose), ["cont-3"]);

  // A reused seq from the same generation is still deduped after truncation.
  appendFileSync(file, row(3, "dup-3"));
  assert.deepEqual(tailer.readNew(), []);
});

test("the test preloader strips inherited demo wallet/egress env (issue #7)", () => {
  // A top test process that "sourced the demo env" must have it removed by
  // the test-env.mjs preloader before any test module could read it, and the
  // one-shot marker must be dropped so spawned children keep their own,
  // intentionally passed configuration.
  const preloader = new URL("../../test-env.mjs", import.meta.url).pathname;
  const probe = spawnSync(
    process.execPath,
    [
      "--import", preloader, "-e",
      `if (process.env.WALLET_DIR !== undefined || process.env.EGRESS_LOG_FILE !== undefined || process.env.CONTACTBOOK_FILE !== undefined) process.exit(3);` +
        `if (process.env.PI_TEST_ENV_CLEAN !== undefined) process.exit(4);` +
        `console.log("clean");`,
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        PI_TEST_ENV_CLEAN: "1",
        WALLET_DIR: "/demo/wallet",
        EGRESS_LOG_FILE: "/demo/egress.jsonl",
        CONTACTBOOK_FILE: "/demo/contacts.json",
        WALLET_PRIVATE_KEY: "0xdeadbeef",
      },
    },
  );
  assert.equal(probe.status, 0, `preloader probe failed (exit ${probe.status}): ${probe.stderr}`);
  assert.match(probe.stdout, /clean/);
});
