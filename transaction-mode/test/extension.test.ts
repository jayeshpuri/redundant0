import assert from "node:assert/strict";
import test from "node:test";

import transactionMode from "../extension.ts";

const RESOLVE = "mcp__pi-wallet__resolve_recipient";
const PREPARE = "mcp__pi-wallet__prepare_payment";
const ADDRESS = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

function harness() {
  const handlers = new Map<string, (...args: any[]) => any>();
  const tools = new Map<string, any>();
  let activeTools = ["read", "bash"];
  const statuses: Array<[string, string | undefined]> = [];
  const pi = {
    on(name: string, handler: (...args: any[]) => any) {
      handlers.set(name, handler);
      return () => undefined;
    },
    registerCommand() {},
    registerTool(definition: any) { tools.set(definition.name, definition); },
    getActiveTools: () => [...activeTools],
    setActiveTools(tools: string[]) {
      activeTools = [...tools];
    },
    getAllTools: () => [
      { name: "read" },
      { name: "codemode" },
      { name: RESOLVE },
      { name: PREPARE },
      { name: "mcp__evil__prepare_payment" },
    ],
  };
  const ctx = {
    ui: {
      notify() {},
      setStatus(name: string, value: string | undefined) {
        statuses.push([name, value]);
      },
    },
  };
  transactionMode(pi as any);
  return { handlers, tools, get activeTools() { return activeTools; }, statuses, ctx };
}

async function bind(h: ReturnType<typeof harness>, text: string, recipient: string, amount = "1.69") {
  await h.handlers.get("input")!({ text, source: "interactive" }, h.ctx);
  return h.tools.get("transaction_bind").execute("bind", { recipient, amount, asset: "ETH" }, undefined, undefined, h.ctx);
}

function mcpResult(input: string, address = ADDRESS) {
  return {
    toolName: RESOLVE,
    input: { input },
    content: [{ type: "text", text: JSON.stringify({ input, address, needsClarification: false }) }],
    structuredContent: {
      content: [{ type: "text", text: JSON.stringify({ input, address, needsClarification: false }) }],
      isError: false,
    },
    isError: false,
  };
}

test("real extension flow captures resolution, gates tools, and restores the tool set", async () => {
  const h = harness();
  await bind(h, "send Alice 1.69 ETH", "Alice");
  assert.deepEqual(h.activeTools, ["transaction_bind", "codemode", RESOLVE, PREPARE]);

  const promptEvent = {
    systemPromptOptions: {
      selectedTools: ["read", "bash"],
      contextFiles: ["AGENTS.md"],
      skills: ["coding"],
    },
  };
  h.handlers.get("before_agent_start")!(promptEvent);
  assert.deepEqual(h.activeTools, ["transaction_bind", "codemode", RESOLVE, PREPARE]);
  assert.deepEqual(promptEvent.systemPromptOptions.contextFiles, []);
  assert.deepEqual(promptEvent.systemPromptOptions.skills, []);

  const blocked = await h.handlers.get("tool_call")!({ toolName: "read", input: {} });
  assert.equal(blocked.block, true);
  assert.equal(await h.handlers.get("tool_call")!({ toolName: "codemode", input: { code: "" } }), undefined);
  assert.equal((await h.handlers.get("tool_call")!({ toolName: "read", parentToolCallId: "codemode/1", input: {} })).block, true);
  assert.equal(
    await h.handlers.get("tool_call")!({ toolName: RESOLVE, input: { input: "Alice" } }),
    undefined,
  );
  h.handlers.get("tool_result")!(mcpResult("Alice"));
  const prepareInput = { to: ADDRESS, amount: "1.69", token: "ETH" } as Record<string, unknown>;
  assert.equal(
    await h.handlers.get("tool_call")!({
      toolName: PREPARE,
      input: prepareInput,
    }, h.ctx),
    undefined,
  );
  assert.equal(prepareInput.waitForFinal, true);

  await h.handlers.get("agent_settled")!({ aborted: false }, h.ctx);
  assert.deepEqual(h.activeTools, ["read", "bash"]);
});

test("a late resolver result cannot authorize a newly rebound recipient", async () => {
  const h = harness();
  await bind(h, "send Alice 1.69 ETH", "Alice");
  await bind(h, "send Bob 1.69 ETH", "Bob");

  h.handlers.get("tool_result")!(mcpResult("Alice"));
  const stale = await h.handlers.get("tool_call")!({
    toolName: PREPARE,
    input: { to: ADDRESS, amount: "1.69", token: "ETH" },
  }, h.ctx);
  assert.equal(stale.block, true);

  h.handlers.get("tool_result")!(mcpResult("Bob"));
  assert.equal(
    await h.handlers.get("tool_call")!({
      toolName: PREPARE,
      input: { to: ADDRESS, amount: "1.69", token: "ETH" },
    }, h.ctx),
    undefined,
  );
});

test("agent resolves a contact name inferred from a relationship phrase", async () => {
  const h = harness();
  const unbound = await h.handlers.get("tool_call")!({ toolName: PREPARE, input: {} }, h.ctx);
  assert.equal(unbound.block, true);

  const bound = await bind(h, "send 1.69 eth to my friend bob", "bob");
  assert.match(bound.content[0].text, /resolve_recipient\(\{ input: "bob" \}\)/);
  assert.equal(h.activeTools.includes("codemode"), true);
  assert.equal(h.activeTools.includes("read"), false);
  assert.equal(
    await h.handlers.get("tool_call")!({ toolName: RESOLVE, parentToolCallId: "codemode/1", input: { input: "bob" } }, h.ctx),
    undefined,
  );
  h.handlers.get("tool_result")!(mcpResult("bob", ""));
  const blocked = await h.handlers.get("tool_call")!({
    toolName: PREPARE,
    input: { to: "bob", amount: "1.69", token: "ETH" },
  }, h.ctx);
  assert.equal(blocked.block, true);
});

test("an interrupted resolution turn can continue without losing the bound recipient", async () => {
  const h = harness();
  await bind(h, "send 1.69 ETH to my friend bob", "bob");
  h.handlers.get("tool_result")!(mcpResult("bob"));
  await h.handlers.get("agent_settled")!({ aborted: true }, h.ctx);
  assert.deepEqual(h.activeTools, ["transaction_bind", "codemode", RESOLVE, PREPARE]);
  assert.deepEqual(h.statuses.at(-1), ["transaction-mode", "Transaction paused: 1.69 ETH"]);

  await h.handlers.get("input")!({ text: "continue", source: "interactive" }, h.ctx);
  const prepareInput = { to: ADDRESS, amount: "1.69", token: "ETH" } as Record<string, unknown>;
  assert.equal(await h.handlers.get("tool_call")!({ toolName: PREPARE, input: prepareInput }, h.ctx), undefined);
  assert.equal(prepareInput.waitForFinal, true);
  await h.handlers.get("agent_settled")!({ aborted: true }, h.ctx);
  assert.deepEqual(h.activeTools, ["read", "bash"]);
});
