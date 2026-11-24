import type { PaymentIntent } from "./intent.ts";

export const WALLET_TOOL_SUFFIXES = new Set([
  "wallet_status",
  "wallet_networks",
  "wallet_token_catalog",
  "list_contacts",
  "resolve_recipient",
  "prepare_payment",
  "draft_status",
]);

export interface TransactionState {
  intent: PaymentIntent;
  savedTools: string[];
  resolvedAddress?: string;
  shouldRestore: boolean;
}

/** Start a fresh immutable request while preserving the pre-mode tool set. */
export function bindTransactionState(
  intent: PaymentIntent,
  activeTools: string[],
  previous?: TransactionState,
): TransactionState {
  return {
    intent,
    savedTools: previous?.savedTools ?? activeTools,
    shouldRestore: false,
  };
}

export function normalizedToolName(name: string): string {
  return name.split("__").at(-1) ?? name;
}

export function isAllowedTransactionTool(name: string): boolean {
  if (WALLET_TOOL_SUFFIXES.has(name)) return true;
  const match = /^mcp__(?:pi-wallet|pi_wallet)__(.+)$/.exec(name);
  return match !== null && WALLET_TOOL_SUFFIXES.has(match[1]);
}

export function walletToolNames(tools: Array<{ name: string }>): string[] {
  return tools.map((tool) => tool.name).filter(isAllowedTransactionTool);
}

export function validateBoundArguments(
  toolName: string,
  input: Record<string, unknown>,
  intent: PaymentIntent,
  resolvedAddress?: string,
): string | undefined {
  const tool = normalizedToolName(toolName);
  if (tool === "resolve_recipient") {
    if (typeof input.input !== "string" || input.input.trim() !== intent.recipient) {
      return `Transaction mode bound recipient is “${intent.recipient}”; refusing rewritten recipient`;
    }
  }
  if (tool === "prepare_payment") {
    if (String(input.amount ?? "") !== intent.amount) {
      return `Transaction mode bound amount is ${intent.amount}; refusing changed amount`;
    }
    const token = String(input.token ?? "ETH").toUpperCase();
    if (token !== intent.asset) {
      return `Transaction mode bound asset is ${intent.asset}; refusing changed asset`;
    }
    const to = String(input.to ?? "").trim();
    const usesAddress = isRecipientAddress(to);
    if (usesAddress && (!resolvedAddress || to.toLowerCase() !== resolvedAddress.toLowerCase())) {
      return "Transaction mode refuses an address not returned by exact recipient resolution";
    }
    if (!usesAddress && to !== intent.recipient) {
      return `Transaction mode bound recipient is “${intent.recipient}”; refusing changed recipient`;
    }
  }
}

function isRecipientAddress(value: string): boolean {
  return /^0x[0-9a-f]{40}$/i.test(value) || /^0zk1[02-9ac-hj-np-z]{100,}$/i.test(value);
}

function parseTextContent(content: Array<{ type: string; text?: string }>): any {
  for (const item of content) {
    if (item.type !== "text" || typeof item.text !== "string") continue;
    try {
      return JSON.parse(item.text);
    } catch {
      // MCP results may contain explanatory text before their JSON payload.
    }
  }
}

function parseResultObject(
  content: Array<{ type: string; text?: string }>,
  structuredContent: unknown,
): any {
  const wrapper = structuredContent && typeof structuredContent === "object"
    ? structuredContent as {
        address?: unknown;
        structuredContent?: unknown;
        content?: Array<{ type: string; text?: string }>;
        isError?: unknown;
      }
    : undefined;
  if (wrapper?.isError === true) return;
  if (typeof wrapper?.address === "string") return wrapper;
  if (wrapper?.structuredContent && typeof wrapper.structuredContent === "object") {
    const nested = wrapper.structuredContent as { address?: unknown };
    if (typeof nested.address === "string") return nested;
  }
  if (Array.isArray(wrapper?.content)) {
    const nested = parseTextContent(wrapper.content);
    if (nested) return nested;
  }
  return parseTextContent(content);
}

/** Capture only an address produced by resolving the exact bound recipient. */
export function resolvedRecipientAddress(
  input: Record<string, unknown>,
  content: Array<{ type: string; text?: string }>,
  structuredContent: unknown,
  intent: PaymentIntent,
): string | undefined {
  if (String(input.input ?? "").trim() !== intent.recipient) return;
  const result = parseResultObject(content, structuredContent);
  if (!result || result.needsClarification === true || result.isError === true) return;
  if (typeof result.input === "string" && result.input.trim() !== intent.recipient) return;
  const address = typeof result?.address === "string" ? result.address.trim() : "";
  return isRecipientAddress(address) ? address : undefined;
}

function messageText(message: any): string {
  if (typeof message?.content === "string") return message.content;
  if (!Array.isArray(message?.content)) return "";
  return message.content
    .filter((item: any) => item?.type === "text" && typeof item.text === "string")
    .map((item: any) => item.text)
    .join("\n");
}

/** Keep only the transaction conversation beginning with the exact bound request. */
export function transactionMessages(messages: any[], originalText: string): any[] {
  let start = -1;
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]?.role === "user" && messageText(messages[index]).includes(originalText)) {
      start = index;
      break;
    }
  }
  return start >= 0 ? messages.slice(start) : messages.slice(-1);
}

export function transactionPrompt(intent: PaymentIntent): string {
  return `You are in transaction mode for one exact payment request.

Bound request: ${intent.originalText}
Bound recipient: ${intent.recipient}
Bound amount: ${intent.amount}
Bound asset: ${intent.asset}

Use only the declared wallet tools. Resolve the recipient exactly as written before preparing the
payment. Never reinterpret an ENS name as a similarly named contact. Never change the amount or
asset. If resolution is ambiguous or unavailable, ask the user to cancel and submit a new exact
payment request. Prepare the payment with waitForFinal enabled and report the returned terminal
status and transaction details. “Sent” means broadcast, not block confirmation. Never inspect files
or source code. The wallet policy and human approval are authoritative.`;
}
