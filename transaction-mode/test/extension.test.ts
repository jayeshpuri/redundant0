import assert from "node:assert/strict";
import test from "node:test";

import transactionMode from "../extension.ts";

const RESOLVE = "mcp__pi-wallet__resolve_recipient";
const PREPARE = "mcp__pi-wallet__prepare_payment";
const ADDRESS = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

function harness() {
  const handlers = new Map<string, (...args: any[]) => any>();
  let activeTools = ["read", "bash"];
  const statuses: Array<[string, string | undefined]> = [];
  const pi = {
    on(name: string, handler: (...args: any[]) => any) {
      handlers.set(name, handler);
      return () => undefined;
    },
    registerCommand() {},
    getActiveTools: () => [...activeTools],
    setActiveTools(tools: string[]) {
      activeTools = [...tools];
    },
    getAllTools: () => [
      { name: "read" },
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
  return { handlers, get activeTools() { return activeTools; }, statuses, ctx };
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
  await h.handlers.get("input")!({ text: "send Alice 1.69 ETH", source: "user" }, h.ctx);

  const promptEvent = {
    systemPromptOptions: {
      selectedTools: ["read", "bash"],
      contextFiles: ["AGENTS.md"],
      skills: ["coding"],
    },
  };
  h.handlers.get("before_agent_start")!(promptEvent);
  assert.deepEqual(h.activeTools, [RESOLVE, PREPARE]);
  assert.deepEqual(promptEvent.systemPromptOptions.contextFiles, []);
  assert.deepEqual(promptEvent.systemPromptOptions.skills, []);

  const blocked = await h.handlers.get("tool_call")!({ toolName: "read", input: {} });
  assert.equal(blocked.block, true);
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
  await h.handlers.get("input")!({ text: "send Alice 1.69 ETH", source: "user" }, h.ctx);
  await h.handlers.get("input")!({ text: "send Bob 1.69 ETH", source: "user" }, h.ctx);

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
