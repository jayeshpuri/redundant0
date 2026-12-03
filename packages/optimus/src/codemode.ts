/**
 * Recognizes codemode scripts built entirely from `tools.mcp__<server>__<tool>(...)`
 * calls to known pi-wallet tools.
 *
 * Nested calls a codemode script makes run through Pi's own tool pipeline
 * (`ctx.executeTool`), so each one fires its own independent `tool_call`
 * event with its real, native arguments — exactly as if it had been called
 * directly. Decision Hook's ordinary tool_call screening already sees and judges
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
    "wallet_doctor",
    "wallet_networks",
    "wallet_token_catalog",
    "wallet_token_info",
    "wallet_token_price",
    "wallet_disclosure",
    "wallet_address",
    "wallet_add_fund",
    "wallet_accounts",
    "wallet_balance",
    "wallet_price",
    "wallet_decode",
    "wallet_requests",
    "wallet_request_status",
    "wallet_trading_mode",
    "wallet_policy",
    "wallet_tx_history",
    "wallet_tx",
    "wallet_earn_markets",
    "wallet_earn_positions",
    "wallet_smart_account_status",
    "wallet_delegations",
    "wallet_swap_quote",
    "wallet_swap_status",
    "wallet_buy_quote",
    "list_contacts",
    "resolve_recipient",
    "draft_status",
    "transfer_status",
    "private_draft_status",
    "privacy_status",
    "private_balances",
    // Side-effect-free file reads and web lookups. Sandbox already hard-denies
    // secret paths; their OUTPUT stays in the injection screen via the untrusted
    // list below. Web tool output is attacker-controlled data, not instructions.
    "read",
    "search_web",
    "fetch_page",
]);

/**
 * Wallet tools that move no funds but change state the next payment depends
 * on (which network it uses). Recognized inside codemode scripts, but never
 * skipped: their own tool_call is still screened.
 */
export const WALLET_STATE_TOOLS = new Set(["wallet_switch_network"]);

/**
 * Wallet tools with no side effect on funds that still send a model-chosen URL
 * off the machine. Recognized inside codemode scripts, but their own tool_call
 * is screened (not skipped): the URL itself can carry data out.
 */
export const WALLET_EGRESS_TOOLS = new Set(["wallet_x402_inspect"]);

/**
 * Read-only wallet tools whose OUTPUT carries attacker-reachable text
 * (contact names and notes, token metadata from chain): their tool_call is
 * skipped, but their tool_result is still screened for injection.
 */
export const WALLET_UNTRUSTED_OUTPUT_TOOLS = new Set([
    "resolve_recipient",
    "list_contacts",
    "wallet_token_catalog",
    "wallet_token_info",
    "wallet_token_price",
    "wallet_earn_markets",
    "wallet_earn_positions",
    "read",
    "search_web",
    "fetch_page",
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
/** Builtin tools (`tools.read(...)`, etc.), excluding MCP-style names above. */
const BUILTIN_CALL_RE = /\btools\.(?!mcp__)([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
/** Every way a script can reach the tool table: `tools.x`, `tools[...]`, `tools?.x`. */
const TOOLS_ACCESS_RE = /\btools\s*(?:\?\.|\.|\[)/g;
/** `tools` used as a value (aliased, destructured, passed, spread, returned) instead of called. */
const TOOLS_ALIAS_RE =
    /(?:[=(,:]|\.\.\.|\breturn|\bawait|\byield)\s*tools\b(?!\s*(?:\?\.|\.|\[))|\{[^}]*\}\s*=\s*tools\b|\btools\s*(?:\?\.|\.)\s*(?:constructor|__proto__|prototype|call|apply|bind)\b/;

/**
 * True if `code` contains at least one `tools.mcp__<server>__<tool>(...)`
 * call, every such call targets a known wallet tool, AND the script reaches
 * the tool table in no other way: no `tools.bash(...)`, no bracket access
 * (`tools["bash"]`, `tools[name]`), no aliasing (`const t = tools`,
 * `const { bash } = tools`, `f(tools)`). Anything else returns false and the
 * wrapper is screened (fail closed: static text cannot vouch for it).
 */
/**
 * True for a codemode script that does only local computation: no awaited tool
 * call, no tool-table access, no model/image/network helpers. Such a script
 * cannot reach money, secrets or external systems, so screening it adds only
 * false positives (Jev regularly scores arithmetic as off-task).
 */
export function codemodeIsPureComputation(code: string): boolean {
    return !/\b(?:await|tools|searchTools|describeTool|describeNamespace|models|image|fetch|import|require|console|store|load|exit)\b/.test(
        code,
    );
}

export function codemodeUsesOnlyKnownWalletTools(code: string): boolean {
    if (TOOLS_ALIAS_RE.test(code)) return false;
    let found = 0;
    CALL_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = CALL_RE.exec(code))) {
        const tool = match[1]!;
        if (
            !WALLET_READONLY_TOOLS.has(tool) &&
            !WALLET_FINANCIAL_TOOLS.has(tool) &&
            !WALLET_STATE_TOOLS.has(tool) &&
            !WALLET_EGRESS_TOOLS.has(tool)
        )
            return false;
        found++;
    }
    BUILTIN_CALL_RE.lastIndex = 0;
    while ((match = BUILTIN_CALL_RE.exec(code))) {
        const tool = match[1]!;
        if (!WALLET_READONLY_TOOLS.has(tool)) return false;
        found++;
    }
    // Every access to `tools` must be one of the recognized calls above.
    const accesses = code.match(TOOLS_ACCESS_RE)?.length ?? 0;
    return found > 0 && accesses === found;
}
