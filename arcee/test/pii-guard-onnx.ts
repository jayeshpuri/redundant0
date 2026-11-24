import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const modelDir = resolve(here, "..", "models", "gliner-pii-base-v1.0");
const hasModel = existsSync(join(modelDir, "onnx", "model.onnx"));
if (!hasModel) {
  console.log("PII model not downloaded; skipping ONNX guard check.");
  process.exit(0);
}
delete process.env.PI_PII_FAKE;
process.env.PI_PII_MODEL_DIR = modelDir;

const { default: guard } = await import("../src/index.ts");

type Handler = (event: any, ctx: any) => any;
const handlers = new Map<string, Handler[]>();
const commands = new Map<string, unknown>();
let transformer: ((markdown: string) => string) | undefined;

const pi = {
  on(name: string, handler: Handler) {
    handlers.set(name, [...(handlers.get(name) ?? []), handler]);
  },
  registerCommand(name: string, options: unknown) {
    commands.set(name, options);
  },
  registerMarkdownTransformer(fn: (markdown: string) => string) {
    transformer = fn;
  },
};

guard(pi as never);

const statuses: Record<string, string | undefined> = {};
const notes: string[] = [];
const ctx = {
  ui: {
    setStatus(key: string, value: string | undefined) {
      statuses[key] = value;
    },
    notify(message: string, type?: string) {
      notes.push(`${type ?? "info"}: ${message}`);
    },
  },
  signal: undefined,
  sessionManager: { getBranch: () => [] as unknown[] },
};

async function call(name: string, event: unknown): Promise<any> {
  let result: any;
  for (const handler of handlers.get(name) ?? []) {
    result = await handler(event, ctx);
  }
  return result;
}

const wallet = "0x" + "ab".repeat(20);
const otherWallet = "0x" + "cd".repeat(20);

await call("session_start", { type: "session_start", reason: "startup" });

const input = await call("input", {
  type: "input",
  text: `send 1 eth to ${wallet}`,
  source: "interactive",
});
assert.equal(input.action, "transform");
assert.ok(!input.text.includes(wallet), "raw wallet must not reach the model");
assert.equal(input.text, "send [CRYPTO_AMOUNT_1] to [CRYPTO_WALLET_ADDRESS_1]");

const generic = {
  type: "tool_call",
  toolName: "send_money",
  toolCallId: "t1",
  input: {
    to: "[CRYPTO_WALLET_ADDRESS_1]",
    amount: "[CRYPTO_AMOUNT_1]",
  },
};
let blocked = await call("tool_call", generic);
assert.equal(blocked?.block, true, "generic payment tools must be blocked");
assert.match(blocked.reason, /wallet MCP/);

const payment = {
  type: "tool_call",
  toolName: "prepare_payment",
  toolCallId: "t2",
  input: {
    to: "[CRYPTO_WALLET_ADDRESS_1]",
    amount: "[CRYPTO_AMOUNT_1]",
  },
};
blocked = await call("tool_call", payment);
assert.equal(blocked, undefined, "wallet MCP payment must pass");
assert.equal(payment.input.to, wallet);
assert.equal(payment.input.amount, "1 eth");

const resolveTool = {
  type: "tool_call",
  toolName: "resolve_recipient",
  toolCallId: "t3",
  input: { input: "[CRYPTO_WALLET_ADDRESS_1]" },
};
blocked = await call("tool_call", resolveTool);
assert.equal(blocked, undefined, "read-only wallet resolution must pass");
assert.equal(resolveTool.input.input, wallet);

const prefixed = {
  type: "tool_call",
  toolName: "mcp__pi-wallet__prepare_payment",
  toolCallId: "t4",
  input: {
    to: "[CRYPTO_WALLET_ADDRESS_1]",
    amount: "[CRYPTO_AMOUNT_1]",
  },
};
blocked = await call("tool_call", prefixed);
assert.equal(blocked, undefined, "prefixed MCP wallet tool must pass");
assert.equal(prefixed.input.to, wallet);

const tampered = {
  type: "tool_call",
  toolName: "send_money",
  toolCallId: "t5",
  input: {
    to: "[CRYPTO_WALLET_ADDRESS_1]",
    amount: "10 ETH",
  },
};
blocked = await call("tool_call", tampered);
assert.equal(blocked?.block, true, "generic payment tools stay blocked");

const api = (globalThis as unknown as Record<PropertyKey, unknown>)[
  Symbol.for("pi.pii-guard")
] as { active?: boolean };
assert.equal(api?.active, true, "guard API must be registered");

const bash = {
  type: "tool_call",
  toolName: "bash",
  toolCallId: "t3",
  input: { command: "echo [CRYPTO_WALLET_ADDRESS_1]" },
};
blocked = await call("tool_call", bash);
assert.equal(blocked?.block, true, "placeholders must not reach bash");

const toolResult = await call("tool_result", {
  type: "tool_result",
  toolName: "read",
  toolCallId: "t4",
  input: {},
  content: [{ type: "text", text: `found ${otherWallet} in the config` }],
  details: undefined,
  isError: false,
});
assert.ok(!toolResult.content[0].text.includes(otherWallet));
assert.ok(toolResult.content[0].text.includes("[CRYPTO_WALLET_ADDRESS_2]"));

const context = await call("context", {
  type: "context",
  messages: [
    { role: "assistant", content: [{ type: "text", text: `leak ${wallet}` }] },
  ],
});
assert.ok(!JSON.stringify(context).includes(wallet));
assert.ok(JSON.stringify(context).includes("[CRYPTO_WALLET_ADDRESS_1]"));

assert.equal(transformer?.("[CRYPTO_WALLET_ADDRESS_1]"), wallet);
assert.ok(commands.has("pii-status"));
assert.ok(commands.has("pii-clear"));

await call("session_shutdown", { type: "session_shutdown", reason: "quit" });
assert.equal(
  (globalThis as unknown as Record<PropertyKey, unknown>)[Symbol.for("pi.pii-guard")],
  undefined,
);

console.log("pii-guard ONNX integration OK");
console.log(notes.join("\n"));
