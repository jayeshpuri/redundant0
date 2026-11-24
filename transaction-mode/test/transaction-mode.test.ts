import assert from "node:assert/strict";
import test from "node:test";

import { parsePaymentIntent } from "../intent.ts";
import {
  bindTransactionState,
  isAllowedTransactionTool,
  resolvedRecipientAddress,
  transactionMessages,
  validateBoundArguments,
} from "../scope.ts";

test("a new explicit payment command replaces an unresolved binding", () => {
  const first = bindTransactionState(parsePaymentIntent("send alice.eth 1.69 ETH")!, ["read", "bash"]);
  first.resolvedAddress = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8";
  first.shouldRestore = true;

  const rebound = bindTransactionState(
    parsePaymentIntent("send Bob 1.69 ETH")!,
    ["mcp__pi_wallet__resolve_recipient"],
    first,
  );
  assert.equal(rebound.intent.recipient, "Bob");
  assert.deepEqual(rebound.savedTools, ["read", "bash"]);
  assert.equal(rebound.resolvedAddress, undefined);
  assert.equal(rebound.shouldRestore, false);
});

test("parses exact recipient-first and amount-first requests", () => {
  assert.deepEqual(parsePaymentIntent("send alice.eth 1 ETH"), {
    originalText: "send alice.eth 1 ETH",
    recipient: "alice.eth",
    amount: "1",
    asset: "ETH",
  });
  assert.deepEqual(parsePaymentIntent("send 20 USDC to Alice"), {
    originalText: "send 20 USDC to Alice",
    recipient: "Alice",
    amount: "20",
    asset: "USDC",
  });
  assert.equal(parsePaymentIntent("explain how to send 1 ETH to Alice"), undefined);
  assert.equal(parsePaymentIntent("don't send Alice 1 ETH"), undefined);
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
  const intent = parsePaymentIntent("send alice.eth 1 ETH")!;
  assert.match(
    validateBoundArguments("resolve_recipient", { input: "alice" }, intent)!,
    /refusing rewritten recipient/,
  );
  assert.equal(validateBoundArguments("resolve_recipient", { input: "alice.eth" }, intent), undefined);
  assert.match(
    validateBoundArguments(
      "prepare_payment",
      { to: "alice.eth", amount: "10", token: "ETH" },
      intent,
    )!,
    /refusing changed amount/,
  );
  assert.match(
    validateBoundArguments(
      "prepare_payment",
      { to: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8", amount: "1", token: "ETH" },
      intent,
    )!,
    /not returned by exact recipient resolution/,
  );
  assert.equal(
    validateBoundArguments(
      "prepare_payment",
      { to: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8", amount: "1", token: "ETH" },
      intent,
      "0x70997970c51812dc3a010c7d01b50e0d17dc79c8",
    ),
    undefined,
  );
});

test("accepts only the resolver output for the exact original recipient", () => {
  const intent = parsePaymentIntent("send alice.eth 1 ETH")!;
  const result = [
    {
      type: "text",
      text: JSON.stringify({ address: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" }),
    },
  ];
  assert.equal(
    resolvedRecipientAddress({ input: "alice.eth" }, result, undefined, intent),
    "0x70997970c51812dc3a010c7d01b50e0d17dc79c8",
  );
  assert.equal(resolvedRecipientAddress({ input: "alice" }, result, undefined, intent), undefined);
});

test("extracts an address from Pi's MCP CallToolResult wrapper", () => {
  const intent = parsePaymentIntent("send Alice 1.69 ETH")!;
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
    resolvedRecipientAddress({ input: "Alice" }, [], structuredContent, intent),
    "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
  );
});

test("rejects stale, ambiguous, errored, and malformed resolver results", () => {
  const intent = parsePaymentIntent("send Alice 1.69 ETH")!;
  const address = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
  const content = (value: unknown) => [{ type: "text", text: JSON.stringify(value) }];
  assert.equal(
    resolvedRecipientAddress({ input: "Alice" }, content({ input: "Bob", address }), undefined, intent),
    undefined,
  );
  assert.equal(
    resolvedRecipientAddress(
      { input: "Alice" },
      content({ input: "Alice", address, needsClarification: true }),
      undefined,
      intent,
    ),
    undefined,
  );
  assert.equal(
    resolvedRecipientAddress(
      { input: "Alice" },
      [],
      { content: content({ input: "Alice", address }), isError: true },
      intent,
    ),
    undefined,
  );
  assert.equal(
    resolvedRecipientAddress(
      { input: "Alice" },
      content({ input: "Alice", address: `${address}00` }),
      undefined,
      intent,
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

test("agent-wallet money-moving and signing tools stay blocked in transaction mode", () => {
  for (const tool of [
    "wallet_send_transaction",
    "wallet_sign_message",
    "wallet_sign_typed_data",
    "wallet_swap_execute",
    "wallet_earn_supply",
    "wallet_x402_pay",
    "wallet_delegation_create",
    "wallet_delegation_redeem",
    "wallet_smart_account_upgrade",
    "wallet_set_trading_mode",
    "wallet_account_select",
    "shield",
    "private_transfer",
  ]) {
    assert.equal(isAllowedTransactionTool(tool), false, tool);
    assert.equal(isAllowedTransactionTool(`mcp__pi_wallet__${tool}`), false, tool);
  }
});
