/**
 * Codemode is a single tool call whose `code` string can contain placeholders.
 * Restore placeholders only inside arguments to wallet MCP or read-only Slack
 * tool calls, then refuse the whole script if a placeholder remains elsewhere.
 */
import {
  CODEMODE_PII_TOOLS,
  EXACT_PLACEHOLDER_RE,
  normalizeToolName,
} from "./config.ts";
import { hasPlaceholder, restoreText, state } from "./state.ts";

interface CallSpan {
  tool: string;
  open: number;
  close: number;
}

export interface CodemodeRestoreResult {
  code?: string;
  block?: string;
}

export function restoreCodemodePlaceholders(
  input: Record<string, unknown>,
): CodemodeRestoreResult {
  const code = typeof input.code === "string" ? input.code : undefined;
  if (code === undefined) {
    return { block: "Codemode input is missing the code string." };
  }

  // A tool name may itself have been redacted in an earlier result. Restore
  // only placeholders that map to a known wallet or read-only Slack tool, never
  // user PII.
  let restored = restoreToolNames(code);
  const spans = findToolCallSpans(restored)
    .filter((span) => CODEMODE_PII_TOOLS.has(normalizeToolName(span.tool)))
    .sort((left, right) => right.open - left.open);

  for (const span of spans) {
    const args = restored.slice(span.open + 1, span.close);
    const next = restoreText(args);
    if (next === args) continue;
    restored =
      restored.slice(0, span.open + 1) +
      next +
      restored.slice(span.open + 1 + args.length);
  }

  if (hasPlaceholder(restored)) {
    const remaining = [
      ...new Set(
        [...restored.matchAll(EXACT_PLACEHOLDER_RE)]
          .map((match) => match[0])
          .filter((placeholder) => hasPlaceholder(placeholder)),
      ),
    ];
    const listed = remaining.length > 0 ? ` (${remaining.join(", ")})` : "";
    return {
      block:
        `PII placeholders${listed} are only released inside wallet MCP tool ` +
        "or read-only Slack tool arguments (prepare_payment, resolve_recipient, " +
        "slack_read_email, ...). Inline the placeholder directly in one of those " +
        "calls instead of using a variable, string concatenation, or text(). " +
        "Tool names are not PII: write the canonical name literally, for example " +
        "`tools.mcp__pi_wallet__draft_status({ id: \"...\" })`. If the " +
        "placeholder is a token, omit `token` and put the unit in `amount` " +
        "(for example \"20 USDC\").",
    };
  }

  return { code: restored };
}

/** Restore placeholders whose real value is a known tool name. */
function restoreToolNames(code: string): string {
  return code.replace(EXACT_PLACEHOLDER_RE, (whole) => {
    const key = whole.replace(/\s+/g, "").toUpperCase();
    const raw = state.mapping.get(key) ?? state.mapping.get(whole);
    if (!raw) return whole;
    return CODEMODE_PII_TOOLS.has(normalizeToolName(raw)) ? raw : whole;
  });
}

function findToolCallSpans(code: string): CallSpan[] {
  const spans: CallSpan[] = [];
  const dotPattern = /\btools\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/g;
  for (const match of code.matchAll(dotPattern)) {
    const open = (match.index ?? 0) + match[0].lastIndexOf("(");
    const close = findCallClose(code, open);
    if (close !== -1) spans.push({ tool: match[1]!, open, close });
  }

  const bracketPattern = /\btools\s*\[\s*(['"])([^'"]+)\1\s*\]\s*\(/g;
  for (const match of code.matchAll(bracketPattern)) {
    const open = (match.index ?? 0) + match[0].lastIndexOf("(");
    const close = findCallClose(code, open);
    if (close !== -1) spans.push({ tool: match[2]!, open, close });
  }

  return spans;
}

/** Find the matching `)` for an opening `(` while ignoring strings and templates. */
function findCallClose(code: string, open: number): number {
  let depth = 0;
  let quote: string | undefined;
  let escaped = false;

  for (let index = open; index < code.length; index += 1) {
    const char = code[index]!;
    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === quote) {
        quote = undefined;
      }
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      quote = char;
      continue;
    }
    if (char === "(") {
      depth += 1;
    } else if (char === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}


const SAFE_IDENTIFIERS = new Set([
  ...CODEMODE_PII_TOOLS,
  "read",
  "write",
  "edit",
  "bash",
  "grep",
  "find",
  "ls",
  "glob",
  "codemode",
  "tool_search",
  "sandbox_status",
  "sandbox_request_access",
  "tools",
  "ALL_TOOLS",
  "searchTools",
  "describeNamespace",
]);

/** Un-redact tool names/schema identifiers in codemode metadata, not user PII. */
export function restoreCodemodeMetadata(
  text: string,
  mapping: Record<string, string>,
): string {
  return text.replace(EXACT_PLACEHOLDER_RE, (whole) => {
    const key = whole.replace(/\s+/g, "").toUpperCase();
    const raw = mapping[key];
    if (!raw) return whole;
    if (raw.startsWith("mcp__") || SAFE_IDENTIFIERS.has(raw)) return raw;
    return whole;
  });
}
