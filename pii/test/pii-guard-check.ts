import assert from "node:assert/strict";

const { default: guard } = await import("../src/index.ts");
const { normalizeToolName } = await import("../src/config.ts");
const { detectRules } = await import("../src/engine/rules.ts");
const { restoreCodemodeMetadata } = await import("../src/codemode.ts");
const { updateMapping } = await import("../src/state.ts");

const zk = "0zk1" + "q".repeat(120);
assert.ok(
  detectRules(`pay ${zk}`).some((span) => span.category === "CRYPTO_WALLET_ADDRESS"),
  "0zk addresses must be detected",
);
// Real Railgun addresses are Bech32m and contain "0" (encoded with
// @railgun-community/engine encodeAddress); the old Base58 rule missed them.
for (const real of [
  "0zk1q8xfcemjc9pawyd9736wts2mnpwx49zw2ujkm2ghyn2ura8qr0aqlrv7j6fe3z53l7s9gx0n9a7kwet0ex6nkyrvc9auy4rel65hw5sz85hu62s4ty5zvsv4uw8",
  "0zk1q8qtqate8nvwjvgzhjzjzm7rv8je806fn4vp2xjktlg9y8pjwqlr8rv7j6fe3z53laytqg3722kjg87fde8px20366pt94kmxftenqmdkww3tf8xhsqzzhtqvn9",
]) {
  const spans = detectRules(`send to ${real} now`);
  assert.ok(
    spans.some((span) => span.category === "CRYPTO_WALLET_ADDRESS" && span.end - span.start === real.length),
    `a real Bech32m 0zk address must be detected in full: ${real.slice(0, 16)}…`,
  );
}
assert.equal(
  detectRules("0zk1" + "b".repeat(120)).length,
  0,
  "characters outside the bech32 charset are not a 0zk address",
);
assert.ok(
  detectRules("mail alice@example.com").some((span) => span.category === "EMAIL_ADDRESS"),
  "emails must be detected",
);
assert.ok(
  detectRules("call 9876543210").some((span) => span.category === "PHONE_NUMBER"),
  "phone numbers must be detected",
);
assert.ok(
  detectRules("host 10.0.0.1").some((span) => span.category === "IP_ADDRESS"),
  "IPv4 addresses must be detected",
);
assert.equal(
  detectRules("send 0.2 eth").some((span) => span.category === "CRYPTO_AMOUNT"),
  false,
  "crypto amounts must not be redacted",
);
for (const [label, text] of [
  ["credit card", "4111111111111111"],
  ["PAN", "ABCDE1234F"],
  ["URL", "https://example.com/path"],
] as const) {
  assert.equal(
    detectRules(text).length,
    0,
    `${label} must not be redacted by the trimmed rule set`,
  );
}

assert.equal(normalizeToolName("mcp__pi-wallet__prepare_payment"), "prepare_payment");
assert.equal(normalizeToolName("pi-wallet__prepare_payment"), "prepare_payment");
assert.equal(normalizeToolName("Prepare_Payment"), "prepare_payment");
assert.equal(
  restoreCodemodeMetadata("[PERSON_1] [PERSON_2] [PERSON_3]", {
    "[PERSON_1]": "mcp__pi_wallet__prepare_payment",
    "[PERSON_2]": "read",
    "[PERSON_3]": "Alice",
  }),
  "mcp__pi_wallet__prepare_payment read [PERSON_3]",
);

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
assert.equal(input.text, "send 1 eth to [CRYPTO_WALLET_ADDRESS_1]");

// Crypto amounts are no longer auto-redacted; seed the mapping so the restore
// path below is still exercised.
updateMapping({ "[CRYPTO_AMOUNT_1]": "1 eth" });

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

const codemode = {
  type: "tool_call",
  toolName: "codemode",
  toolCallId: "t5a",
  input: {
    code:
      'const [status, rec] = await Promise.allSettled([' +
      'tools.mcp__pi_wallet__wallet_status({}),' +
      'tools.mcp__pi_wallet__resolve_recipient({ input: "[CRYPTO_WALLET_ADDRESS_1]" })' +
      ']);',
  },
};
blocked = await call("tool_call", codemode);
assert.equal(blocked, undefined, "codemode may release placeholders inside wallet tool args");
assert.ok(!codemode.input.code.includes("[CRYPTO_WALLET_ADDRESS_1]"));
assert.ok(codemode.input.code.includes(wallet));

const codemodeAmount = {
  type: "tool_call",
  toolName: "codemode",
  toolCallId: "t5a2",
  input: {
    code:
      'tools.mcp__pi_wallet__prepare_payment({ amount: "[CRYPTO_AMOUNT_1]", to: "[CRYPTO_WALLET_ADDRESS_1]" });',
  },
};
blocked = await call("tool_call", codemodeAmount);
assert.equal(blocked, undefined, "amount placeholders are restored inside prepare_payment");
assert.ok(codemodeAmount.input.code.includes("1 eth"));
assert.ok(!codemodeAmount.input.code.includes("[CRYPTO_AMOUNT_1]"));

updateMapping({
  "[CRYPTO_WALLET_ADDRESS_9]": "0x5FbDB2315678afecb367f032d93F642f64180aa3",
  "[ORGANIZATION_9]": "USDC",
});
const codemodeToken = {
  type: "tool_call",
  toolName: "codemode",
  toolCallId: "t5a3",
  input: {
    code:
      'tools.mcp__pi_wallet__prepare_payment({ amount: "20 USDC", to: "[CRYPTO_WALLET_ADDRESS_1]", token: "[CRYPTO_WALLET_ADDRESS_9]" });',
  },
};
blocked = await call("tool_call", codemodeToken);
assert.equal(blocked, undefined, "token placeholders are restored inside prepare_payment");
assert.ok(codemodeToken.input.code.includes("0x5FbDB2315678afecb367f032d93F642f64180aa3"));
assert.ok(!codemodeToken.input.code.includes("[CRYPTO_WALLET_ADDRESS_9]"));

const codemodeSymbol = {
  type: "tool_call",
  toolName: "codemode",
  toolCallId: "t5a4",
  input: {
    code:
      'tools.mcp__pi_wallet__prepare_payment({ amount: "20 USDC", to: "[CRYPTO_WALLET_ADDRESS_1]", token: "[ORGANIZATION_9]" });',
  },
};
blocked = await call("tool_call", codemodeSymbol);
assert.equal(blocked, undefined, "a redacted token symbol is restored inside prepare_payment");
assert.ok(codemodeSymbol.input.code.includes('token: "USDC"'));

updateMapping({
  "[PERSON_7]": "Alice",
  "[CRYPTO_WALLET_ADDRESS_7]": wallet,
});

// Only the wallet MCP tools may receive restored values; any other MCP server
// (a mail or chat integration, say) gets nothing, read-only or not.
const otherRead = {
  type: "tool_call",
  toolName: "codemode",
  toolCallId: "t5s1",
  input: {
    code: 'tools.mcp__mail__search_emails({ query: "[PERSON_7]" });',
  },
};
blocked = await call("tool_call", otherRead);
assert.equal(blocked?.block, true, "non-wallet MCP tools never receive restored placeholders in codemode");
assert.match(blocked.reason, /only released inside wallet MCP tool arguments/);
assert.ok(!otherRead.input.code.includes("Alice"), "the raw name is not written into the script");

const otherReadAddress = {
  type: "tool_call",
  toolName: "codemode",
  toolCallId: "t5s2",
  input: {
    code: 'tools.mcp__mail__search_emails({ query: "[CRYPTO_WALLET_ADDRESS_7]" });',
  },
};
blocked = await call("tool_call", otherReadAddress);
assert.equal(blocked?.block, true, "wallet addresses never reach non-wallet MCP tools");
assert.ok(!otherReadAddress.input.code.includes(wallet));

const otherDirect = {
  type: "tool_call",
  toolName: "mcp__mail__read_email",
  toolCallId: "t5s4",
  input: { id: "eml_1042", query: "[PERSON_7]" },
};
blocked = await call("tool_call", otherDirect);
assert.equal(blocked?.block, true, "direct non-wallet MCP tools are not on the restore allowlist");
assert.match(blocked.reason, /not on the PII restore allowlist/);
assert.equal(otherDirect.input.query, "[PERSON_7]");

const configModule = await import("../src/config.ts");
assert.equal("SLACK_READONLY_TOOLS" in configModule, false, "no Slack allowlist remains");
for (const name of configModule.CODEMODE_PII_TOOLS) {
  assert.ok(configModule.MCP_WALLET_TOOLS.has(name), `${name} is a wallet tool`);
}

updateMapping({
  "[ORGANIZATION_8]": "mcp__pi_wallet__draft_status",
  "[CRYPTO_WALLET_ADDRESS_16]": "3b33f722de1700ea",
});
const codemodeToolName = {
  type: "tool_call",
  toolName: "codemode",
  toolCallId: "t5a5",
  input: {
    code: 'tools.[ORGANIZATION_8]({ id: "[CRYPTO_WALLET_ADDRESS_16]" });',
  },
};
blocked = await call("tool_call", codemodeToolName);
assert.equal(blocked, undefined, "a redacted wallet tool name is restored");
assert.ok(codemodeToolName.input.code.includes("tools.mcp__pi_wallet__draft_status"));
assert.ok(codemodeToolName.input.code.includes('"3b33f722de1700ea"'));

const codemodeBracket = {
  type: "tool_call",
  toolName: "codemode",
  toolCallId: "t5b",
  input: {
    code: 'tools["mcp__pi_wallet__resolve_recipient"]({ input: "[CRYPTO_WALLET_ADDRESS_1]" });',
  },
};
blocked = await call("tool_call", codemodeBracket);
assert.equal(blocked, undefined, "bracket-style wallet tool calls are supported");

const codemodeLeak = {
  type: "tool_call",
  toolName: "codemode",
  toolCallId: "t5c",
  input: { code: 'console.log("[CRYPTO_WALLET_ADDRESS_1]");' },
};
blocked = await call("tool_call", codemodeLeak);
assert.equal(blocked?.block, true, "placeholders outside wallet tool args are blocked");
assert.match(blocked.reason, /wallet MCP tool/);
assert.match(blocked.reason, /CRYPTO_WALLET_ADDRESS_1/);
assert.match(blocked.reason, /Inline/);

const codemodeBash = {
  type: "tool_call",
  toolName: "codemode",
  toolCallId: "t5d",
  input: { code: 'tools.bash({ command: "echo [CRYPTO_WALLET_ADDRESS_1]" });' },
};
blocked = await call("tool_call", codemodeBash);
assert.equal(blocked?.block, true, "placeholders in non-wallet tools are blocked");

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

console.log("pii-guard integration OK");
console.log(notes.join("\n"));
