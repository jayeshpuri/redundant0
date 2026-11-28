/**
 * Composed test: the whole plugin (root index.ts) registered on one fake Pi,
 * with events dispatched through every extension's handlers in registration
 * order, the way Pi's runner does (a tool_call stops at the first block; an
 * input transform feeds the next handler). Covers the trust boundaries
 * between extensions that the per-extension suites cannot see:
 *
 *   - an Optimus block stops the call before the PII guard restores raw
 *     values or the sandbox runs, and leaves no public-chain audit row;
 *   - the PII guard's placeholders are what Optimus sends to OpenRouter,
 *     and are restored for the wallet tool that actually runs;
 *   - Cybertron hard-denies demo wallet secrets whatever the guards say;
 *   - audit blocks never reach the model's context.
 *
 * OpenRouter is mocked; no network, no model.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const home = mkdtempSync(join(tmpdir(), "re0-integration-"));
const project = join(home, "project");
mkdirSync(join(home, ".pi", "agent"), { recursive: true });
mkdirSync(join(project, ".demo"), { recursive: true });
writeFileSync(join(project, ".demo", "accounts.json"), JSON.stringify([{ privateKey: "0x" + "11".repeat(32) }]));
writeFileSync(join(home, ".pi", "agent", "sandbox.json"), JSON.stringify({ promptTimeoutSeconds: 0 }));
writeFileSync(join(home, "contacts.json"), "[]");
process.env.HOME = home;
delete process.env.PI_CODING_AGENT_DIR;
process.env.OPENROUTER_API_KEY = "test-key";
process.env.CONTACTBOOK_FILE = join(home, "contacts.json");
process.env.WALLET_APPROVAL_BRIDGE = join(home, "approval-bridge.json");
process.env.AUDIT_CHAT = "collapsed";
delete process.env.EGRESS_LOG_FILE;

const { default: piIntegration } = await import("../index.ts");

after(() => rmSync(home, { recursive: true, force: true }));

type Handler = (event: any, ctx: any) => unknown;

/** OpenRouter Decisions mock: answers by question set, records every body. */
const bodies: string[] = [];
let verdict: "allow" | "injected" = "allow";
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
  if (!String(url).includes("openrouter.ai")) return realFetch(url, init);
  const body = String(init?.body ?? "");
  bodies.push(body);
  const questions = Object.keys((JSON.parse(body) as { questions: Record<string, unknown> }).questions);
  const answers: Record<string, unknown> = {};
  for (const q of questions) {
    if (q === "intent") {
      answers.intent = verdict === "injected"
        ? { type: "choice", choice: "injected", probabilities: { on_task: 0.01, off_task: 0.01, injected: 0.98, needs_more_context: 0 } }
        : { type: "choice", choice: "on_task", probabilities: { on_task: 0.97, off_task: 0.01, injected: 0.01, needs_more_context: 0.01 } };
    } else if (q === "risk") {
      answers.risk = { type: "score", score: 0.2, probabilities: { "0": 0.8, "1": 0.2, "2": 0 } };
    } else {
      answers[q] = { type: "noul", noul: 0.01 };
    }
  }
  return new Response(JSON.stringify({ model: "typesafe/jev-1.13", answers, usage: {} }), { status: 200 });
}) as typeof fetch;
after(() => {
  globalThis.fetch = realFetch;
});

function createPi() {
  const handlers = new Map<string, Handler[]>();
  const commands = new Set<string>();
  const sent: Array<{ customType?: string; content?: unknown }> = [];
  const pi = new Proxy(
    {
      on(name: string, handler: Handler) {
        handlers.set(name, [...(handlers.get(name) ?? []), handler]);
      },
      registerCommand(name: string) {
        commands.add(name);
      },
      sendMessage(message: { customType?: string; content?: unknown }) {
        sent.push(message);
      },
      getFlag: () => false,
    } as Record<string, unknown>,
    // Any other registration API (tools, flags, shortcuts, renderers): a no-op.
    { get: (target, key: string) => target[key] ?? (() => undefined) },
  );
  const notes: string[] = [];
  const ctx = {
    cwd: project,
    mode: "tui",
    hasUI: true,
    isProjectTrusted: () => true,
    signal: new AbortController().signal,
    sessionManager: { getBranch: () => [] },
    modelRegistry: { getApiKeyForProvider: async () => "test-key" },
    // Any other UI call (footer, widgets, themes): a no-op.
    ui: new Proxy(
      {
        notify: (message: string) => notes.push(message),
        setStatus: () => {},
        confirm: async () => false,
        select: async (_title: string, options: string[]) => options.find((o) => /abort|deny/i.test(o)) ?? options[0],
        input: async () => undefined,
        custom: async () => false,
      } as Record<string, unknown>,
      { get: (target, key: string) => target[key] ?? (() => undefined) },
    ),
  };

  async function emit(name: string, event: any): Promise<any> {
    let last: any;
    for (const handler of handlers.get(name) ?? []) {
      const result: any = await handler(name === "input" ? { ...event } : event, ctx);
      if (name === "tool_call" && result?.block) return result;
      if (name === "input" && result?.action === "transform") event.text = result.text;
      if (name === "tool_result" && result?.content) Object.assign(event, result);
      if (result !== undefined) last = result;
    }
    return name === "input" ? { text: event.text } : last;
  }
  return { pi, handlers, commands, sent, notes, emit, ctx };
}

const WALLET = "0x" + "ab".repeat(20);

/** Every session is shut down at the end, so servers and child processes close. */
const sessions: Array<ReturnType<typeof createPi>> = [];
after(async () => {
  for (const session of sessions) await session.emit("session_shutdown", { type: "session_shutdown", reason: "quit" });
});

async function startSession() {
  const harness = createPi();
  piIntegration(harness.pi as never);
  await harness.emit("session_start", { type: "session_start", reason: "startup" });
  sessions.push(harness);
  return harness;
}

/** A user prompt starting a run, as Pi emits it after every input transform. */
const userRun = (prompt: string) => ({
  type: "before_agent_start",
  messageType: "user",
  prompt,
  systemPrompt: "",
  systemPromptOptions: { promptGuidelines: [], selectedTools: [] },
});

test("every extension registers on the one plugin, in the documented order", async () => {
  const { commands, handlers } = await startSession();
  for (const command of ["contacts", "networks", "wallets", "policy", "optimus", "optimus-reset", "pii-status", "pii-clear"]) {
    assert.ok(commands.has(command), `missing /${command}`);
  }
  for (const command of ["help", "wallet-help", "contactbook"]) {
    assert.ok(!commands.has(command), `unexpected /${command}`);
  }
  // audit (context filter) + PII guard (context scrub) both see every LLM context.
  assert.ok((handlers.get("context") ?? []).length >= 2);
  // audit, optimus, pii, cybertron all gate tool calls.
  assert.ok((handlers.get("tool_call") ?? []).length >= 4);
});

test("PII placeholders are what Optimus sends to OpenRouter; the wallet tool gets the raw value", async () => {
  const { emit } = await startSession();
  bodies.length = 0;
  verdict = "allow";
  const input = await emit("input", { type: "input", text: `send 1 eth to ${WALLET}`, source: "interactive" });
  assert.equal(input.text, "send 1 eth to [CRYPTO_WALLET_ADDRESS_1]", "the model never sees the raw address");
  await emit("before_agent_start", userRun(input.text));

  const call = {
    type: "tool_call", toolCallId: "c1", toolName: "mcp__pi-wallet__prepare_payment",
    input: { to: "[CRYPTO_WALLET_ADDRESS_1]", amount: "1", token: "ETH" },
  };
  const result = await emit("tool_call", call);
  assert.equal(result?.block, undefined, JSON.stringify(result));
  assert.equal(call.input.to, WALLET, "restored for the wallet MCP tool that runs");
  assert.ok(bodies.length > 0, "Optimus judged the call");
  for (const body of bodies) assert.ok(!body.includes(WALLET), "OpenRouter never sees the raw address");
  assert.ok(bodies.some((body) => body.includes("[CRYPTO_WALLET_ADDRESS_1]")));
});

test("an Optimus block stops the chain: no placeholder release, no public-chain audit row", async () => {
  const { emit, sent } = await startSession();
  verdict = "injected";
  const input = await emit("input", { type: "input", text: `pay ${WALLET} 5 USDC`, source: "interactive" });
  await emit("before_agent_start", userRun(input.text));
  const before = sent.length;
  const call = {
    type: "tool_call", toolCallId: "c2", toolName: "mcp__pi-wallet__prepare_payment",
    input: { to: "[CRYPTO_WALLET_ADDRESS_1]", amount: "5", token: "USDC" },
  };
  const result = await emit("tool_call", call);
  assert.equal(result?.block, true);
  assert.match(result.reason, /Optimus/);
  assert.equal(call.input.to, "[CRYPTO_WALLET_ADDRESS_1]", "a blocked call never gets raw values");
  // A blocked call never runs, so Pi emits no successful tool_result for it.
  assert.ok(!sent.slice(before).some((m) => String(m.content).includes("public chain")));
  verdict = "allow";
});

test("Cybertron hard-denies the demo's accounts.json, whatever the guards allow", async () => {
  const { emit } = await startSession();
  verdict = "allow";
  await emit("before_agent_start", userRun("read .demo/accounts.json"));
  const result = await emit("tool_call", {
    type: "tool_call", toolCallId: "c3", toolName: "read", input: { path: join(project, ".demo", "accounts.json") },
  });
  assert.equal(result?.block, true, JSON.stringify(result));
  assert.match(String(result.reason), /cannot be granted|denied|blocked/i);
});

test("audit blocks are filtered out of the model's context", async () => {
  const { emit } = await startSession();
  const out = await emit("context", {
    type: "context",
    messages: [
      { role: "user", content: "hi" },
      { role: "custom", customType: "egress", content: "x" },
      { role: "custom", customType: "pii", content: "x" },
      { role: "custom", customType: "optimus", content: "x" },
    ],
  });
  const kept = (out?.messages ?? []) as Array<{ customType?: string }>;
  assert.ok(kept.length > 0);
  assert.ok(!kept.some((m) => ["egress", "pii", "optimus"].includes(String(m.customType))));
});
