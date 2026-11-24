import assert from "node:assert/strict";
import test from "node:test";

import { bindPaymentIntent } from "../intent.ts";
import {
  bindTransactionState,
  isAllowedTransactionTool,
  resolvedRecipientAddress,
  transactionMessages,
  validateBoundArguments,
} from "../scope.ts";

const intent = (text: string, recipient: string, amount: string, asset: string) =>
  bindPaymentIntent(text, { recipient, amount, asset })!;

test("a new explicit payment command replaces an unresolved binding", () => {
  const first = bindTransactionState(intent("send alice.eth 1.69 ETH", "alice.eth", "1.69", "ETH"), ["read", "bash"]);
  first.resolvedAddress = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8";
  first.shouldRestore = true;

  const rebound = bindTransactionState(
    intent("send Bob 1.69 ETH", "Bob", "1.69", "ETH"),
    ["mcp__pi_wallet__resolve_recipient"],
    first,
  );
  assert.equal(rebound.intent.recipient, "Bob");
  assert.deepEqual(rebound.savedTools, ["read", "bash"]);
  assert.equal(rebound.resolvedAddress, undefined);
  assert.equal(rebound.shouldRestore, false);
});

test("binds the agent's interpreted recipient lookup", () => {
  assert.deepEqual(intent("send 1 eth to my friend bob", "bob", "1", "ETH"), {
    originalText: "send 1 eth to my friend bob",
    recipient: "bob",
    amount: "1",
    asset: "ETH",
  });
  assert.equal(bindPaymentIntent("send 1 ETH to Bob", { recipient: "", amount: "1", asset: "ETH" }), undefined);
  assert.equal(bindPaymentIntent("send 1 ETH to Bob", { recipient: "Bob", amount: "", asset: "ETH" }), undefined);
});

test("allows wallet tools and blocks coding or codemode tools", () => {
  assert.equal(isAllowedTransactionTool("mcp__pi_wallet__resolve_recipient"), true);
  assert.equal(isAllowedTransactionTool("mcp__pi_wallet__prepare_payment"), true);
  for (const name of ["read", "bash", "grep", "find", "write", "edit", "codemode", "tool_search"]) {
    assert.equal(isAllowedTransactionTool(name), false);
  }
  assert.equal(isAllowedTransactionTool("mcp__evil__prepare_payment"), false);
  assert.equal(isAllowedTransactionTool("evil__resolve_recipient"), false);
});

test("binds resolution and payment arguments to the original intent", () => {
  const payment = intent("send alice.eth 1 ETH", "alice.eth", "1", "ETH");
  assert.match(
    validateBoundArguments("resolve_recipient", { input: "alice" }, payment)!,
    /refusing a different lookup/,
  );
  assert.equal(validateBoundArguments("resolve_recipient", { input: "alice.eth" }, payment), undefined);
  assert.match(
    validateBoundArguments(
      "prepare_payment",
      { to: "alice.eth", amount: "10", token: "ETH" },
      payment,
    )!,
    /refusing changed amount/,
  );
  assert.match(
    validateBoundArguments(
      "prepare_payment",
      { to: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8", amount: "1", token: "ETH" },
      payment,
    )!,
    /requires an address returned by the bound recipient lookup/,
  );
  assert.equal(
    validateBoundArguments(
      "prepare_payment",
      { to: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8", amount: "1", token: "ETH" },
      payment,
      "0x70997970c51812dc3a010c7d01b50e0d17dc79c8",
    ),
    undefined,
  );
});

test("accepts only the resolver output for the bound recipient lookup", () => {
  const payment = intent("send alice.eth 1 ETH", "alice.eth", "1", "ETH");
  const result = [
    {
      type: "text",
      text: JSON.stringify({ address: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" }),
    },
  ];
  assert.equal(
    resolvedRecipientAddress({ input: "alice.eth" }, result, undefined, payment),
    "0x70997970c51812dc3a010c7d01b50e0d17dc79c8",
  );
  assert.equal(resolvedRecipientAddress({ input: "alice" }, result, undefined, payment), undefined);
});

test("extracts an address from Pi's MCP CallToolResult wrapper", () => {
  const payment = intent("send Alice 1.69 ETH", "Alice", "1.69", "ETH");
  const structuredContent = {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          input: "Alice",
          address: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
          verification: "user_confirmed",
        }),
      },
    ],
    isError: false,
  };
  assert.equal(
    resolvedRecipientAddress({ input: "Alice" }, [], structuredContent, payment),
    "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
  );
});

test("rejects stale, ambiguous, errored, and malformed resolver results", () => {
  const payment = intent("send Alice 1.69 ETH", "Alice", "1.69", "ETH");
  const address = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
  const content = (value: unknown) => [{ type: "text", text: JSON.stringify(value) }];
  assert.equal(
    resolvedRecipientAddress({ input: "Alice" }, content({ input: "Bob", address }), undefined, payment),
    undefined,
  );
  assert.equal(
    resolvedRecipientAddress(
      { input: "Alice" },
      content({ input: "Alice", address, needsClarification: true }),
      undefined,
      payment,
    ),
    undefined,
  );
  assert.equal(
    resolvedRecipientAddress(
      { input: "Alice" },
      [],
      { content: content({ input: "Alice", address }), isError: true },
      payment,
    ),
    undefined,
  );
  assert.equal(
    resolvedRecipientAddress(
      { input: "Alice" },
      content({ input: "Alice", address: `${address}00` }),
      undefined,
      payment,
    ),
    undefined,
  );
});

test("drops pre-transaction coding conversation", () => {
  const messages = [
    { role: "user", content: "read the repository" },
    { role: "assistant", content: "source output" },
    { role: "user", content: "send Alice 20 USDC" },
    { role: "assistant", content: "resolving" },
  ];
  assert.deepEqual(transactionMessages(messages, "send Alice 20 USDC"), messages.slice(2));
});
