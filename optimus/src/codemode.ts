/**
 * Recognizes codemode scripts built entirely from `tools.mcp__<server>__<tool>(...)`
 * calls to known pi-wallet tools.
 *
 * Nested calls a codemode script makes run through Pi's own tool pipeline
 * (`ctx.executeTool`), so each one fires its own independent `tool_call`
 * event with its real, native arguments — exactly as if it had been called
 * directly. Optimus's ordinary tool_call screening already sees and judges
 * each of those on its own; this module exists only to decide whether the
 * *wrapping* `codemode` call itself still needs its own, separate
 * raw-source-text screening on top of that.
 *
 * When every call in the script targets a tool this module recognizes, the
 * wrapper adds nothing: each call already gets correctly screened (or
 * skipped) individually, with better data than static text parsing could
 * ever produce. Screening the wrapper too would, at best, duplicate that
 * work, and at worst misjudge a legitimate call by reading source text
 * instead of the actual arguments it runs with. So the wrapper should be
 * skipped in that case.
 *
 * When the script calls something unrecognized, this returns false and the
 * caller falls back to screening the wrapper's raw source as before —
 * fail closed, since we can't vouch for what an unrecognized call does.
 */

/** Tools with no side effects: nothing here can move funds or change state that matters to risk. */
export const WALLET_READONLY_TOOLS = new Set([
  "wallet_status",
  "wallet_networks",
  // Moves no funds; only changes which network the next payment uses.
  "wallet_switch_network",
  "wallet_token_catalog",
  "wallet_disclosure",
  "list_contacts",
  "resolve_recipient",
  "draft_status",
  "transfer_status",
  "private_draft_status",
  "privacy_status",
]);

/** Tools that move funds or change a shielded balance. Each gets its own tool_call screening via its own native nested-call event; never put these in SKIP_TOOLS. */
export const WALLET_FINANCIAL_TOOLS = new Set([
  "prepare_payment",
  "prepare_transfer",
  "shield",
  "private_transfer",
  "unshield",
]);

const CALL_RE = /tools\.mcp__[A-Za-z0-9_-]+__([A-Za-z0-9_]+)\s*\(/g;

/**
 * True if `code` contains at least one `tools.mcp__<server>__<tool>(...)`
 * call, and every such call targets a tool in `WALLET_READONLY_TOOLS` or
 * `WALLET_FINANCIAL_TOOLS`. False for a script with no recognized calls at
 * all (nothing to vouch for) or with any call to an unrecognized tool.
 */
export function codemodeUsesOnlyKnownWalletTools(code: string): boolean {
  CALL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  let found = false;
  while ((match = CALL_RE.exec(code))) {
    found = true;
    const tool = match[1]!;
    if (!WALLET_READONLY_TOOLS.has(tool) && !WALLET_FINANCIAL_TOOLS.has(tool)) return false;
  }
  return found;
}
