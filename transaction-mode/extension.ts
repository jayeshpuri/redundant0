import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { parsePaymentIntent } from "./intent.ts";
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

export default function transactionMode(pi: ExtensionAPI): void {
  let state: TransactionState | undefined;

  const restore = () => {
    if (!state) return;
    pi.setActiveTools(state.savedTools);
    state = undefined;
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

  pi.on("input", async (event, ctx) => {
    if (event.source === "extension" || event.streamingBehavior) return { action: "continue" };
    const intent = parsePaymentIntent(event.text);
    if (state) {
      if (/^(?:cancel|stop|never mind|nevermind)$/i.test(event.text.trim())) {
        restore();
        ctx.ui.setStatus("transaction-mode", undefined);
        ctx.ui.notify("Transaction mode cancelled", "warning");
        return { action: "handled" };
      }
      if (intent) {
        state = bindTransactionState(intent, pi.getActiveTools(), state);
        ctx.ui.setStatus("transaction-mode", `Transaction: ${intent.amount} ${intent.asset}`);
      }
      return { action: "continue" };
    }

    if (!intent) return { action: "continue" };
    state = bindTransactionState(intent, pi.getActiveTools());
    ctx.ui.setStatus("transaction-mode", `Transaction: ${intent.amount} ${intent.asset}`);
    return { action: "continue" };
  });

  pi.on("before_agent_start", (event) => {
    if (!state) return;
    const allowed = walletToolNames(pi.getAllTools());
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
    if (event.aborted || state.shouldRestore) {
      restore();
      ctx.ui.setStatus("transaction-mode", undefined);
    }
  });

  pi.on("session_shutdown", async () => restore());
}
