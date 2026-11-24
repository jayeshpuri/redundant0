import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { bindPaymentIntent } from "./intent.ts";
import {
  bindTransactionState,
  isAllowedTransactionTool,
  normalizedToolName,
  resolvedRecipientAddress,
  transactionMessages,
  transactionPrompt,
  type TransactionState,
  validateBoundArguments,
  walletToolNames,
} from "./scope.ts";

const CANCEL_WORDS = new Set(["cancel", "stop", "never mind", "nevermind"]);

export default function transactionMode(pi: ExtensionAPI): void {
  let state: TransactionState | undefined;
  let latestUserText: string | undefined;

  const restore = () => {
    if (!state) return;
    pi.setActiveTools(state.savedTools);
    state = undefined;
    latestUserText = undefined;
  };

  pi.registerCommand("transaction-cancel", {
    description: "Cancel transaction mode and restore normal agent tools",
    handler: async (_args, ctx) => {
      if (!state) return ctx.ui.notify("Transaction mode is not active", "info");
      restore();
      ctx.ui.setStatus("transaction-mode", undefined);
      ctx.ui.notify("Transaction mode cancelled", "warning");
    },
  });

  pi.registerTool({
    name: "transaction_bind",
    label: "Bind payment request",
    description: "For a user request to make a payment, interpret the intended recipient lookup name, amount, and asset. Call this before resolving the recipient or preparing payment. For 'send 1 ETH to my friend bob', use recipient 'bob'. For 'send 1 ETH to alice.eth', use recipient 'alice.eth'. Do not call for examples, questions, or negated requests. Never guess an address.",
    promptGuidelines: ["For a payment request, call transaction_bind before resolve_recipient or prepare_payment. Interpret natural language references as a contact lookup name: 'my friend bob' means look up 'bob'. Preserve ENS names and raw addresses. Never guess the recipient's address."],
    parameters: Type.Object({
      recipient: Type.String({ minLength: 1 }),
      amount: Type.String({ minLength: 1 }),
      asset: Type.String({ minLength: 1 }),
    }),
    executionMode: "sequential",
    async execute(_id, fields, _signal, _onUpdate, ctx) {
      const intent = latestUserText && bindPaymentIntent(latestUserText, fields);
      if (!intent) {
        return { content: [{ type: "text", text: "A payment request and nonempty recipient, amount, and asset are required." }], details: {} };
      }
      state = bindTransactionState(intent, pi.getActiveTools(), state);
      pi.setActiveTools(["transaction_bind", "codemode", ...walletToolNames(pi.getAllTools())]);
      ctx.ui.setStatus("transaction-mode", `Transaction: ${intent.amount} ${intent.asset}`);
      return { content: [{ type: "text", text: `Bound payment: ${intent.amount} ${intent.asset}; recipient lookup: “${intent.recipient}”. In codemode, call tools.mcp__pi_wallet__resolve_recipient({ input: ${JSON.stringify(intent.recipient)} }). You may call tools.mcp__pi_wallet__wallet_status({}) in the same script. Do not read files or skills. Prepare only after successful unambiguous resolution.` }], details: {} };
    },
  });

  pi.on("input", async (event, ctx) => {
    if (event.source === "extension" || event.streamingBehavior) return { action: "continue" };
    latestUserText = event.text;
    if (state) {
      if (CANCEL_WORDS.has(event.text.trim().toLowerCase())) {
        restore();
        ctx.ui.setStatus("transaction-mode", undefined);
        ctx.ui.notify("Transaction mode cancelled", "warning");
        return { action: "handled" };
      }
      return { action: "continue" };
    }
    return { action: "continue" };
  });

  pi.on("before_agent_start", (event) => {
    if (!state) return;
    const allowed = ["transaction_bind", "codemode", ...walletToolNames(pi.getAllTools())];
    pi.setActiveTools(allowed);
    event.systemPromptOptions.selectedTools.splice(
      0,
      event.systemPromptOptions.selectedTools.length,
      ...allowed,
    );
    event.systemPromptOptions.contextFiles.splice(0);
    event.systemPromptOptions.skills.splice(0);
    return { systemPrompt: transactionPrompt(state.intent) };
  });

  pi.on("context", (event) => {
    if (!state) return;
    return { messages: transactionMessages(event.messages, state.intent.originalText) };
  });

  pi.on("tool_call", async (event, ctx) => {
    if (event.toolName === "transaction_bind") return;
    // Pi's wallet MCP tools use codemode exposure by default. Nested calls
    // still emit tool_call events, where the wallet allowlist and bindings apply.
    if (state && event.toolName === "codemode") return;
    if (!state && isAllowedTransactionTool(event.toolName) && normalizedToolName(event.toolName) === "prepare_payment") {
      return { block: true, reason: "Bind the latest payment request with transaction_bind before preparing a payment" };
    }
    if (!state) return;
    if (!isAllowedTransactionTool(event.toolName)) {
      return { block: true, reason: `Transaction mode blocks non-wallet tool ${event.toolName}` };
    }
    const mismatch = validateBoundArguments(
      event.toolName,
      event.input as Record<string, unknown>,
      state.intent,
      state.resolvedAddress,
    );
    if (mismatch) return { block: true, reason: mismatch };
    const tool = normalizedToolName(event.toolName);
    if (tool === "prepare_payment") {
      (event.input as Record<string, unknown>).waitForFinal = true;
      state.shouldRestore = true;
      ctx.ui.setStatus("transaction-mode", `Waiting for approval: ${state.intent.amount} ${state.intent.asset}`);
    }
    if (tool === "draft_status") state.shouldRestore = true;
  });

  pi.on("tool_result", (event) => {
    if (
      !state ||
      event.isError ||
      !isAllowedTransactionTool(event.toolName) ||
      normalizedToolName(event.toolName) !== "resolve_recipient"
    ) return;
    state.resolvedAddress = resolvedRecipientAddress(
      event.input,
      event.content,
      event.structuredContent,
      state.intent,
    );
  });

  pi.on("agent_settled", async (event, ctx) => {
    if (!state) return;
    if (state.shouldRestore) {
      restore();
      ctx.ui.setStatus("transaction-mode", undefined);
    } else if (event.aborted) {
      ctx.ui.setStatus("transaction-mode", `Transaction paused: ${state.intent.amount} ${state.intent.asset}`);
    }
  });

  pi.on("session_shutdown", async () => restore());
}
