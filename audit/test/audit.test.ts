import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { registerAudit } from "../index.ts";
import { codemodeResolver } from "../tool-view.ts";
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
  const toolRenderers: unknown[] = [];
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
    registerToolRenderer(resolver: unknown) {
      toolRenderers.push(resolver);
    },
    registerCommand() {},
  } as unknown as ExtensionAPI;

  const emit = (event: string, payload: Record<string, unknown> = {}) => {
    const results: unknown[] = [];
    for (const handler of handlers.get(event) ?? []) results.push(handler(payload));
    return results;
  };

  return { api, sent, emit, handlers, renderers, toolRenderers };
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
  emit("tool_call", {
    toolName: "mcp__pi-wallet__prepare_payment",
    input: { amount: "20", token: "USDC", recipient: "0x" + "11".repeat(20) },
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
  assert.match(piiBody, /pay alice@example\.com 20 USDC/);
  assert.match(piiBody, /\[EMAIL_ADDRESS_1\]/);
  assert.match(piiBody, /public chain \(prepare_payment\)/);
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

test("codemode rows are hidden unless expanded, or when CODEMODE_CHAT=full", () => {
  const theme = { fg: (_color: string, text: string) => text, bold: (text: string) => text } as never;
  const base = {
    renderCall: () => ({ render: () => ["base-call"], invalidate() {} }),
    renderResult: () => ({ render: () => ["base-result"], invalidate() {} }),
  };
  const next = () => base;
  const hidden = codemodeResolver("hidden")("codemode", next)!;
  assert.deepEqual(
    hidden.renderCall?.({ code: "a\nb" } as never, theme, { expanded: false } as never)?.render(80),
    [],
  );
  assert.deepEqual(
    hidden.renderResult?.({} as never, { expanded: false } as never, theme, {
      expanded: false,
    } as never)?.render(80),
    [],
  );
  assert.deepEqual(
    hidden.renderCall?.({} as never, theme, { expanded: true } as never)?.render(80),
    ["base-call"],
  );
  assert.equal(codemodeResolver("full")("codemode", next), base);

  const collapsed = codemodeResolver("collapsed")("codemode", next)!;
  const line = collapsed.renderResult?.({} as never, { expanded: false } as never, theme, {
    expanded: false,
    isError: false,
    durationMs: 1200,
  } as never);
  assert.match(String(line?.render(80)[0]), /codemode/);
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
