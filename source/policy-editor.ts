/**
 * Nested, drill-down editor for the signed wallet policy.
 *
 * /policy edit opens this instead of a raw JSON text box. Every value is
 * shown with a human-readable amount next to it, each screen is an arrow-key
 * menu, and Esc walks back one level. The editor only produces a Policy body;
 * the existing confirm-and-sign card is still the single human approval that
 * writes the MAC.
 */
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { formatEther, formatUnits, isAddress, parseEther, parseUnits } from "ethers";

import { CHAIN_NAMES, KNOWN_CHAIN_ORDER } from "./packages/wallet/src/chains.ts";
import { tokensForChain } from "./packages/wallet/src/mcp/catalogs.ts";
import { PolicySchema, type Policy, type PolicySession } from "./packages/wallet/src/mcp/policy.schema.ts";

interface EditorCtx {
    mode: string;
    hasUI: boolean;
    ui: {
        notify(message: string, type?: string): void;
        input(title: string, placeholder?: string): Promise<string | undefined>;
        custom(
            factory: (
                tui: unknown,
                theme: unknown,
                keybindings: unknown,
                done: (value: number | undefined) => void,
            ) => { render(width: number): string[]; handleInput(data: string): void; invalidate(): void },
            options?: unknown,
        ): Promise<number | undefined>;
    };
}

const BACK = "← Back";

function clone(policy: Policy): Policy {
    return JSON.parse(JSON.stringify(policy)) as Policy;
}

function trimZeros(value: string): string {
    return value.includes(".") ? value.replace(/0+$/, "").replace(/\.$/, "") : value;
}

function fmtEth(wei: string): string {
    try {
        return `${trimZeros(formatEther(BigInt(wei)))} ETH`;
    } catch {
        return `${wei} wei`;
    }
}

function fmtToken(wei: string, decimals: number): string {
    try {
        return trimZeros(formatUnits(BigInt(wei), decimals));
    } catch {
        return wei;
    }
}

function chainName(chainId: number): string {
    return CHAIN_NAMES[chainId] ?? `chain ${chainId}`;
}

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

/** ETH caps: decimal input is ETH, an integer suffixed with `wei` is exact wei. */
function parseEthCap(raw: string): Parsed<string> {
    const value = raw.trim();
    if (/^\d+wei$/i.test(value)) {
        const wei = value.slice(0, -3);
        return { ok: true, value: wei };
    }
    if (/^\d+(?:\.\d+)?$/.test(value)) {
        try {
            return { ok: true, value: parseEther(value).toString() };
        } catch {
            return { ok: false, error: "Not a valid ETH amount." };
        }
    }
    return { ok: false, error: "Enter ETH (for example 0.2) or an exact amount like 500wei." };
}

/** Token caps: decimal input is whole tokens, an integer suffixed with `base` is base units. */
function parseTokenCap(raw: string, decimals: number): Parsed<string> {
    const value = raw.trim();
    if (/^\d+base$/i.test(value)) return { ok: true, value: value.slice(0, -4) };
    if (/^\d+(?:\.\d+)?$/.test(value)) {
        try {
            return { ok: true, value: parseUnits(value, decimals).toString() };
        } catch {
            return { ok: false, error: `Not a valid amount for a ${decimals}-decimal token.` };
        }
    }
    return { ok: false, error: `Enter tokens (for example 20) or exact base units like 20000000base.` };
}

function parseUsd(raw: string): Parsed<string> {
    return /^\d+(?:\.\d+)?$/.test(raw.trim())
        ? { ok: true, value: raw.trim() }
        : { ok: false, error: "Enter a non-negative USD amount." };
}

/** Ask once, re-asking with the error shown. Esc/empty leaves the value alone. */
async function ask<T>(
    ctx: EditorCtx,
    title: string,
    placeholder: string,
    parse: (raw: string) => Parsed<T>,
): Promise<T | undefined> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
        const raw = await ctx.ui.input(title, placeholder);
        if (raw === undefined || raw.trim() === "") return undefined;
        const parsed = parse(raw);
        if (parsed.ok) return parsed.value;
        ctx.ui.notify(parsed.error, "error");
    }
    return undefined;
}

/** Arrow-key menu with a title, one-line hint and a value column per row. */
async function menu(ctx: EditorCtx, title: string, hint: string, lines: string[]): Promise<number | undefined> {
    if (ctx.mode !== "tui" || !ctx.hasUI || lines.length === 0) return undefined;
    let selected = 0;
    return ctx.ui.custom(
        (tui: unknown, theme: unknown, keybindings: unknown, done: (value: number | undefined) => void) => {
            const themeApi = theme as {
                fg?: (token: string, text: string) => string;
                bg?: (token: string, text: string) => string;
                bold?: (text: string) => string;
            };
            const color = (token: string, text: string) =>
                typeof themeApi?.fg === "function" ? themeApi.fg(token, text) : text;
            const accent = (text: string) => color("accent", text);
            const dim = (text: string) => color("dim", text);
            const bold = (text: string) => (typeof themeApi?.bold === "function" ? themeApi.bold(text) : text);
            // Same token the permission and password cards use (purple in the theme).
            const border = (text: string) => color("borderAccent", text);
            const selectedRow = (text: string) =>
                typeof themeApi?.bg === "function" ? themeApi.bg("selectedBg", bold(text)) : accent(text);
            const printable = (text: string, max: number) => text.replace(/[\x00-\x1f\x7f\x1b]/g, " ").slice(0, max);
            const keys = keybindings as { matches(input: string, binding: string): boolean };
            const tuiApi = tui as { requestRender?(): void };
            const move = (delta: number) => {
                selected = (selected + delta + lines.length) % lines.length;
                tuiApi.requestRender?.();
            };
            return {
                render(width: number): string[] {
                    const cardW = Math.min(width, 100);
                    const innerW = Math.max(10, cardW - 2);
                    const margin = " ".repeat(Math.max(0, Math.floor((width - cardW) / 2)));
                    const row = (content = "") =>
                        truncateToWidth(
                            margin +
                                border("│") +
                                content +
                                " ".repeat(Math.max(0, innerW - visibleWidth(content))) +
                                border("│"),
                            width,
                        );
                    const right = (content: string) => {
                        const padding = Math.max(0, innerW - visibleWidth(content) - 2);
                        return row(`${" ".repeat(padding)}${content}  `);
                    };
                    const clip = (text: string, max: number) =>
                        text.length > max ? `${text.slice(0, max - 1)}…` : text;
                    const wrap = (text: string, paint: (text: string) => string) =>
                        wrapTextWithAnsi(printable(text, 400), Math.max(8, innerW - 4)).map((chunk) =>
                            row("  " + paint(chunk)),
                        );

                    const titleText = border(` ${bold(printable(title, innerW - 4))} `);
                    const out = [
                        margin +
                            border("╭") +
                            titleText +
                            border("─".repeat(Math.max(0, innerW - visibleWidth(titleText)))) +
                            border("╮"),
                    ];
                    out.push(row());
                    out.push(...wrap(hint, dim));
                    out.push(row());
                    lines.forEach((line, index) => {
                        const marker = index === selected ? "▸" : " ";
                        const text = `  ${marker} ${clip(printable(line, 400), innerW - 5)}`;
                        out.push(row(index === selected ? selectedRow(text) : text));
                    });
                    out.push(row());
                    out.push(...wrap("↑↓ navigate · Enter open", dim));
                    out.push(right(dim("Esc to close")));
                    out.push(margin + border("╰" + "─".repeat(innerW) + "╯"));
                    return out;
                },
                handleInput(data: string): void {
                    if (keys.matches(data, "tui.select.up") || data === "\x1b[A" || data === "k") move(-1);
                    else if (keys.matches(data, "tui.select.down") || data === "\x1b[B" || data === "j") move(1);
                    else if (keys.matches(data, "tui.select.confirm") || data === "\r" || data === "\n") done(selected);
                    else if (keys.matches(data, "tui.select.cancel") || data === "\x1b") done(undefined);
                },
                invalidate(): void {},
            };
        },
        { overlay: true, overlayOptions: { anchor: "center", width: "82%", minWidth: 64, margin: 2 } },
    );
}

const capsHint = "Enter ETH (0.2) or exact wei (500wei). Esc keeps the current value.";

async function editLimits(ctx: EditorCtx, draft: Policy): Promise<void> {
    for (;;) {
        const choice = await menu(ctx, "Policy / Limits", capsHint, [
            `Per-tx cap: ${fmtEth(draft.perTxCapWei)}`,
            `Daily cap: ${fmtEth(draft.dailyCapWei)}`,
            `Fee cap: ${fmtEth(draft.feeCapWei)}`,
            `Auto-approve below: ${fmtEth(draft.autoApproveBelowWei)}`,
            BACK,
        ]);
        if (choice === undefined || choice === 4) return;
        const fields = ["perTxCapWei", "dailyCapWei", "feeCapWei", "autoApproveBelowWei"] as const;
        const field = fields[choice]!;
        const value = await ask(ctx, `New ${field}`, fmtEth(draft[field]), parseEthCap);
        if (value !== undefined) draft[field] = value;
    }
}

async function editChains(ctx: EditorCtx, draft: Policy): Promise<void> {
    for (;;) {
        const options = draft.chains.map((id) => `${chainName(id)} (${id})`);
        const choice = await menu(ctx, "Policy / Chains", "A payment is denied on any chain that is not listed here.", [
            ...options,
            "+ Add a known chain",
            BACK,
        ]);
        if (choice === undefined || choice === options.length + 1) return;
        if (choice === options.length) {
            const available = KNOWN_CHAIN_ORDER.filter((id) => !draft.chains.includes(id));
            const picked = await menu(
                ctx,
                "Policy / Chains / Add",
                "Only networks the wallet already knows can be added here.",
                [...available.map((id) => `${chainName(id)} (${id})`), BACK],
            );
            if (picked === undefined || picked === available.length) continue;
            draft.chains = [...draft.chains, available[picked]!].sort((a, b) => a - b);
            continue;
        }
        const chainId = draft.chains[choice]!;
        const remove = await menu(
            ctx,
            `Policy / Chains / ${chainName(chainId)}`,
            "Removing a chain denies every payment on it.",
            ["Remove this chain", BACK],
        );
        if (remove === 0 && draft.chains.length > 1) {
            draft.chains = draft.chains.filter((id) => id !== chainId);
            draft.tokens = draft.tokens.filter((token) => token.chainId !== chainId);
        } else if (remove === 0) {
            ctx.ui.notify("Keep at least one chain in the policy.", "warning");
        }
    }
}

async function editToken(ctx: EditorCtx, draft: Policy, index: number): Promise<void> {
    const token = draft.tokens[index]!;
    for (;;) {
        const choice = await menu(
            ctx,
            `Policy / Tokens / ${token.symbol}`,
            `${chainName(token.chainId)} · ${token.address} · ${token.decimals} decimals`,
            [
                `Per-tx cap: ${fmtToken(token.maxPerTx, token.decimals)} ${token.symbol}`,
                `Daily cap: ${fmtToken(token.maxDaily, token.decimals)} ${token.symbol}`,
                "Remove token",
                BACK,
            ],
        );
        if (choice === undefined || choice === 3) return;
        if (choice === 2) {
            draft.tokens.splice(index, 1);
            return;
        }
        const field = choice === 0 ? "maxPerTx" : "maxDaily";
        const value = await ask(ctx, `New ${field} in ${token.symbol}`, fmtToken(token[field], token.decimals), (raw) =>
            parseTokenCap(raw, token.decimals),
        );
        if (value !== undefined) token[field] = value;
    }
}

async function editTokens(ctx: EditorCtx, draft: Policy): Promise<void> {
    for (;;) {
        const options = draft.tokens.map(
            (token, index) =>
                `${index + 1}. ${token.symbol} on ${chainName(token.chainId)} · max ${fmtToken(token.maxPerTx, token.decimals)} / ${fmtToken(token.maxDaily, token.decimals)}`,
        );
        const choice = await menu(ctx, "Policy / Tokens", "Zero caps disable a token without removing it.", [
            ...options,
            "+ Add a catalog token",
            BACK,
        ]);
        if (choice === undefined || choice === options.length + 1) return;
        if (choice === options.length) {
            const chainChoice = await menu(
                ctx,
                "Policy / Tokens / Add / Chain",
                "Choose the chain whose catalog to browse.",
                [...draft.chains.map((id) => chainName(id)), BACK],
            );
            if (chainChoice === undefined || chainChoice === draft.chains.length) continue;
            const chainId = draft.chains[chainChoice]!;
            const candidates = tokensForChain(chainId).filter(
                (candidate) =>
                    !draft.tokens.some(
                        (token) =>
                            token.chainId === chainId &&
                            token.address.toLowerCase() === candidate.address.toLowerCase(),
                    ),
            );
            const picked = await menu(
                ctx,
                "Policy / Tokens / Add",
                "New tokens start disabled (zero caps); edit them to allow payments.",
                [...candidates.map((candidate) => `${candidate.symbol} · ${candidate.address}`), BACK],
            );
            if (picked === undefined || picked === candidates.length) continue;
            const candidate = candidates[picked]!;
            draft.tokens.push({
                chainId,
                address: candidate.address,
                symbol: candidate.symbol,
                decimals: candidate.decimals,
                maxPerTx: "0",
                maxDaily: "0",
            });
            continue;
        }
        await editToken(ctx, draft, choice);
    }
}

async function editSession(ctx: EditorCtx, draft: Policy, index: number): Promise<void> {
    const session = draft.sessions[index]!;
    for (;;) {
        const choice = await menu(
            ctx,
            `Policy / Sessions / ${session.id}`,
            `${session.token} on ${chainName(session.chainId ?? draft.chains[0]!)} · ${session.actions.join(", ")}`,
            [
                `Per-tx cap: ${fmtEth(session.perTxCapWei)}`,
                `Session cap: ${fmtEth(session.capWei)}`,
                `Token: ${session.token}`,
                `Chain: ${chainName(session.chainId ?? draft.chains[0]!)}`,
                "Remove session",
                BACK,
            ],
        );
        if (choice === undefined || choice === 5) return;
        if (choice === 4) {
            draft.sessions.splice(index, 1);
            return;
        }
        if (choice === 2) {
            const token = await ask(ctx, "Session token symbol", session.token, (raw) =>
                /^[A-Za-z0-9._-]{1,16}$/.test(raw.trim())
                    ? { ok: true, value: raw.trim() }
                    : { ok: false, error: "Invalid symbol." },
            );
            if (token !== undefined) session.token = token;
            continue;
        }
        if (choice === 3) {
            const picked = await menu(ctx, "Policy / Sessions / Chain", "Sessions only auto-approve on one chain.", [
                ...draft.chains.map((id) => chainName(id)),
                BACK,
            ]);
            if (picked !== undefined && picked < draft.chains.length) session.chainId = draft.chains[picked]!;
            continue;
        }
        const field = choice === 0 ? "perTxCapWei" : "capWei";
        const value = await ask(ctx, `New ${field}`, fmtEth(session[field]), parseEthCap);
        if (value !== undefined) session[field] = value;
    }
}

async function editSessions(ctx: EditorCtx, draft: Policy): Promise<void> {
    for (;;) {
        const options = draft.sessions.map(
            (session) => `${session.id}: ${fmtEth(session.perTxCapWei)} per tx / ${fmtEth(session.capWei)} total`,
        );
        const choice = await menu(ctx, "Policy / Sessions", "Sessions are the only way to auto-approve a payment.", [
            ...options,
            "+ Add a session",
            BACK,
        ]);
        if (choice === undefined || choice === options.length + 1) return;
        if (choice === options.length) {
            const id = await ask(ctx, "Session id", "demo", (raw) =>
                /^[A-Za-z0-9_-]{1,64}$/.test(raw.trim())
                    ? { ok: true, value: raw.trim() }
                    : { ok: false, error: "Use letters, digits, _ or - (max 64)." },
            );
            if (id === undefined) continue;
            if (draft.sessions.some((session) => session.id === id)) {
                ctx.ui.notify(`Session ${id} already exists.`, "warning");
                continue;
            }
            const now = Date.now();
            const session: PolicySession = {
                id,
                actions: ["transfer_eth", "transfer_erc20"],
                token: "ETH",
                chainId: draft.chains[0]!,
                perTxCapWei: draft.perTxCapWei,
                capWei: draft.dailyCapWei,
                startsAt: now,
                expiresAt: now + 86_400_000,
            };
            draft.sessions.push(session);
            continue;
        }
        await editSession(ctx, draft, choice);
    }
}

async function editDisclosure(ctx: EditorCtx, draft: Policy): Promise<void> {
    for (;;) {
        const flags = [
            ["showBalanceToModel", draft.disclosure.showBalanceToModel],
            ["showHistoryToModel", draft.disclosure.showHistoryToModel],
            ["maskAddressesInToolOutput", draft.disclosure.maskAddressesInToolOutput],
            ["fetchAvatars", draft.disclosure.fetchAvatars ?? false],
        ] as const;
        const choice = await menu(ctx, "Policy / Disclosure", "Enter toggles a setting; Esc goes back.", [
            ...flags.map(([key, value]) => `${key}: ${value ? "on" : "off"}`),
            BACK,
        ]);
        if (choice === undefined || choice === 4) return;
        const [key, value] = flags[choice]!;
        if (key === "fetchAvatars") draft.disclosure.fetchAvatars = !value;
        else draft.disclosure[key] = !value;
    }
}

async function editAgent(ctx: EditorCtx, draft: Policy): Promise<void> {
    if (!draft.agent) {
        const enable = await menu(ctx, "Policy / Agent", "Agent-wallet controls are not enabled in this policy.", [
            "+ Enable agent controls (guard mode)",
            BACK,
        ]);
        if (enable !== 0) return;
        draft.agent = {
            mode: "guard",
            allowlists: { addresses: [], tokenRecipients: [] },
            outflow: { windowHours: 24, limitUsd: "1000" },
            prices: {},
        };
    }
    const agent = draft.agent;
    for (;;) {
        const choice = await menu(
            ctx,
            "Policy / Agent",
            "Guard enforces the allowlist and USD outflow; beast only warns.",
            [
                `Mode: ${agent.mode}`,
                `Outflow limit: ${agent.outflow.limitUsd} USD / ${agent.outflow.windowHours}h`,
                `Allowlisted addresses: ${agent.allowlists.addresses.length}`,
                `Denylisted addresses: ${agent.denylist?.length ?? 0}`,
                BACK,
            ],
        );
        if (choice === undefined || choice === 4) return;
        if (choice === 0) agent.mode = agent.mode === "guard" ? "beast" : "guard";
        if (choice === 1) {
            const limit = await ask(ctx, "Rolling outflow limit (USD)", agent.outflow.limitUsd, parseUsd);
            if (limit !== undefined) agent.outflow.limitUsd = limit;
        }
        if (choice === 2 || choice === 3) {
            const field = choice === 2 ? "addresses" : "denylist";
            const current = field === "addresses" ? agent.allowlists.addresses : (agent.denylist ?? []);
            const picked = await menu(ctx, `Policy / Agent / ${field}`, "Enter toggles remove; Esc goes back.", [
                ...current,
                "+ Add an address",
                BACK,
            ]);
            if (picked === undefined || picked === current.length + 1) continue;
            if (picked === current.length) {
                const address = await ask(ctx, "Address (0x…)", "", (raw) =>
                    isAddress(raw.trim())
                        ? { ok: true, value: raw.trim() }
                        : { ok: false, error: "Not a valid 0x address." },
                );
                if (address !== undefined) {
                    if (field === "addresses") agent.allowlists.addresses.push(address);
                    else agent.denylist = [...(agent.denylist ?? []), address];
                }
            } else if (field === "addresses") {
                agent.allowlists.addresses.splice(picked, 1);
            } else {
                agent.denylist = (agent.denylist ?? []).filter((_, index) => index !== picked);
            }
        }
    }
}

/**
 * Open the nested editor. Returns a validated body, or undefined when the
 * human cancels. The caller still shows the one confirm-and-sign card.
 */
export async function editPolicy(ctx: EditorCtx, initial: Policy): Promise<Policy | undefined> {
    if (ctx.mode !== "tui" || !ctx.hasUI) return undefined;
    const draft = clone(initial);
    for (;;) {
        const choice = await menu(ctx, "Edit wallet policy", "Choose a section · Esc cancels at this level", [
            `Limits · ${fmtEth(draft.perTxCapWei)} per tx / ${fmtEth(draft.dailyCapWei)} daily`,
            `Chains · ${draft.chains.length}`,
            `Tokens · ${draft.tokens.length}`,
            `Sessions · ${draft.sessions.length}`,
            `Disclosure · ${draft.disclosure.showBalanceToModel ? "balance visible" : "balance hidden"}`,
            `Agent · ${draft.agent?.mode ?? "off"}`,
            "Done — review and sign",
            "Cancel — leave unchanged",
        ]);
        if (choice === undefined || choice === 7) return undefined;
        if (choice === 6) {
            const parsed = PolicySchema.safeParse(draft);
            if (!parsed.success) {
                ctx.ui.notify(
                    `Edited policy is invalid: ${parsed.error.issues.map((issue) => issue.path.join(".")).join(", ")}`,
                    "error",
                );
                continue;
            }
            return parsed.data;
        }
        if (choice === 0) await editLimits(ctx, draft);
        if (choice === 1) await editChains(ctx, draft);
        if (choice === 2) await editTokens(ctx, draft);
        if (choice === 3) await editSessions(ctx, draft);
        if (choice === 4) await editDisclosure(ctx, draft);
        if (choice === 5) await editAgent(ctx, draft);
    }
}

/** Exported for tests: the value parsers used by the value-entry dialogs. */
export const __policyEditorTest = { parseEthCap, parseTokenCap, fmtEth, fmtToken };
