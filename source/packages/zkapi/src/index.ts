/**
 * Pi extension: zkAPI — private, unlinkable paid AI calls through our own
 * zkAPI vault and operator on Sepolia (see docs/zkapi-operations.md).
 *
 * The paid tool itself (`zkapi_delegate`) and the free `zkapi_list_models`
 * come from zkapi-clientd's own MCP server (`zkapi-clientd mcp`), which this
 * extension registers from `PI_ZKAPI_MCP` (set by `make demo`, zkAPI on by
 * default; see mcp-server.ts). This extension adds what that adapter lacks:
 *
 * - `tool_call`:   the spending guard (guard.ts): per-session budget, human
 *                  confirm above a per-call cap, argument validation, fail
 *                  closed when the daemon is unreachable.
 * - `tool_result`: budget settlement (refund only for pre-send rejections)
 *                  and one `[egress]` audit row per delegation (no text).
 * - `/zkapi`:      status, fund (through the wallet), withdraw (quote →
 *                  human approval), models, budget.
 * - provider:      zkAPI in /login and its cheap models in /model
 *                  (provider.ts): whole Pi turns paid from the note, under
 *                  the same session budget.
 * - footer:        `zkAPI $spent/$budget`.
 */

import { join } from "node:path";

import type { ExtensionAPI, ExtensionContext, ToolCallEventResult } from "@earendil-works/pi-coding-agent";

import { argumentChoices } from "../../../command-completions.ts";
import { recordZkapiEgress } from "./audit-sink.ts";
import { SessionBudget, usd } from "./budget.ts";
import {
    ClientdApi,
    ClientdCli,
    ZkapiError,
    defaultRunner,
    isAddress,
    readClientProfile,
    serveProgress,
    type CatalogModel,
    type ClientProfile,
    type Runner,
} from "./clientd.ts";
import { DELEGATE_TOOL, loadConfig, normalizeToolName, remoteOperatorUrl, type ZkapiConfig } from "./config.ts";
import { checkFundAmount, fundingInstruction, type FundingMode } from "./funding.ts";
import { decideDelegation, isPreSendRejection } from "./guard.ts";
import { zkapiMcpEntry } from "./mcp-server.ts";
import { PROVIDER_ID, defaultZkapiModel, providerModels, registerZkapiProvider } from "./provider.ts";

export interface ZkapiDeps {
    fetch?: typeof fetch;
    runner?: Runner;
    env?: NodeJS.ProcessEnv;
}

const LOGIN_SWITCH_ATTEMPTS = 10;
const LOGIN_SWITCH_DELAY_MS = 300;
const CATALOG_TTL_MS = 10 * 60_000;
const CATALOG_STALE_MS = 60 * 60_000;
const EGRESS_DEST = "openrouter.ai (Tor, zkAPI)";
/** customType of /zkapi result blocks: shown in the chat, never sent to the model. */
const STATUS_TYPE = "zkapi";

interface Pending {
    model: string;
    chargeUsd: number;
    priced: boolean;
}

function textOf(content: readonly { type: string; text?: string }[] | undefined): string {
    return (content ?? [])
        .filter((part) => part.type === "text" && typeof part.text === "string")
        .map((part) => part.text as string)
        .join("\n");
}

function tokensOf(structured: unknown): number | undefined {
    const usage = (structured as { usage?: { total_tokens?: unknown } } | undefined)?.usage;
    return typeof usage?.total_tokens === "number" ? usage.total_tokens : undefined;
}

function healthDetail(status: number, text: string): string {
    try {
        const body = JSON.parse(text) as Record<string, unknown>;
        const facts: string[] = [];
        for (const key of [
            "status",
            "contract_address",
            "testnet_password_required",
            "request_modes",
            "root_status",
            "root",
            "head",
        ]) {
            if (body[key] !== undefined) facts.push(`${key}=${JSON.stringify(body[key]).slice(0, 80)}`);
        }
        if (facts.length) return facts.join(" ");
    } catch {
        // Not JSON: keep the status code.
    }
    return `HTTP ${status}`;
}

/**
 * GET <url>/health. A cloud operator (https) that does not answer directly is
 * tried once more through Tor, the client's real path: some networks block
 * its hostname (sslip.io) while the client, which uses Tor, works.
 */
async function operatorHealth(
    fetchImpl: typeof fetch,
    url: string,
    runner?: Runner,
): Promise<{ up: boolean; detail: string }> {
    const target = `${url.replace(/\/+$/, "")}/health`;
    let direct: { up: boolean; detail: string };
    try {
        const response = await fetchImpl(target, { redirect: "error", signal: AbortSignal.timeout(4_000) });
        direct = { up: response.ok, detail: healthDetail(response.status, (await response.text()).slice(0, 64 << 10)) };
    } catch {
        direct = { up: false, detail: "not reachable" };
    }
    if (direct.up || !runner || !target.startsWith("https://")) return direct;
    const tor = await runner(
        "curl",
        ["-s", "-m", "40", "--proto", "=https", "--socks5-hostname", "127.0.0.1:9050", "-w", "\n%{http_code}", target],
        { timeoutMs: 45_000 },
    ).catch(() => undefined);
    if (!tor || tor.code !== 0) return direct;
    const cut = tor.stdout.lastIndexOf("\n");
    const status = Number(tor.stdout.slice(cut + 1));
    if (!(status >= 200 && status < 300)) return direct;
    return { up: true, detail: `${healthDetail(status, tor.stdout.slice(0, cut))} (through Tor)` };
}

export function createZkapi(pi: ExtensionAPI, deps: ZkapiDeps = {}): void {
    const env = deps.env ?? process.env;
    const fetchImpl = deps.fetch ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));
    const runner = deps.runner ?? defaultRunner;
    let config: ZkapiConfig = loadConfig(env);
    const budget = new SessionBudget(config.sessionBudgetUsd);

    // zkapi-clientd's MCP adapter (zkapi_delegate, zkapi_list_models), registered
    // here rather than in a project .pi/mcp.json so it works wherever Pi runs.
    const mcpEntry = zkapiMcpEntry(env);
    if (mcpEntry && typeof pi.registerMcpServer === "function") pi.registerMcpServer("zkapi", mcpEntry);
    const pending = new Map<string, Pending>();
    let catalog: { origin: string; at: number; models: CatalogModel[] } | undefined;

    const api = (profile: ClientProfile) => new ClientdApi(profile, fetchImpl);
    const cli = () => new ClientdCli(config.clientdBinary, config.clientDir, runner);

    // clientd fetches the catalog through Tor on every /v1/models (often 15 s or
    // more, and it gives up at 20 s with a 502). So: cache it, retry a failed
    // refresh once, then fall back to a catalog of this daemon at most an hour
    // old. The guard checks /healthz separately, so a dead daemon still blocks.
    async function models(profile: ClientProfile, fresh = false): Promise<CatalogModel[]> {
        const cached = catalog && catalog.origin === profile.origin ? catalog : undefined;
        if (!fresh && cached && Date.now() - cached.at < CATALOG_TTL_MS) return cached.models;
        let lastError: unknown;
        for (let attempt = 0; attempt < 2; attempt += 1) {
            try {
                const list = await api(profile).models();
                catalog = { origin: profile.origin, at: Date.now(), models: list };
                return list;
            } catch (error) {
                lastError = error;
            }
        }
        if (cached && Date.now() - cached.at < CATALOG_STALE_MS) return cached.models;
        throw lastError;
    }

    function profileOrUndefined(): ClientProfile | undefined {
        try {
            return readClientProfile(config.clientDir);
        } catch {
            return undefined;
        }
    }

    // The provider's turns end outside any event handler: remember a context
    // to refresh the footer with.
    let lastCtx: ExtensionContext | undefined;

    function updateStatus(ctx: ExtensionContext): void {
        lastCtx = ctx;
        if (!profileOrUndefined()) {
            ctx.ui.setStatus("zkapi", undefined);
            return;
        }
        const { spentUsd, limitUsd } = budget.snapshot();
        ctx.ui.setStatus("zkapi", `zkAPI ${usd(spentUsd)}/${usd(limitUsd)}`);
    }

    // ---------------------------------------------------------------- session

    // /zkapi result blocks (balances, funding address) stay out of model requests.
    const isStatusBlock = (message: { role?: unknown; customType?: unknown }) =>
        message.role === "custom" && message.customType === STATUS_TYPE;
    const filterStatus = (event: { messages: unknown[] }) => {
        const messages = event.messages as Array<{ role?: unknown; customType?: unknown }>;
        if (!messages.some(isStatusBlock)) return;
        return {
            messages: (event.messages as never[]).filter(
                (message) => !isStatusBlock(message as { role?: unknown; customType?: unknown }),
            ),
        };
    };
    pi.on("context", filterStatus);
    pi.on("context_with_system", filterStatus);

    pi.on("session_start", (_event, ctx) => {
        config = loadConfig(env);
        budget.reset(config.sessionBudgetUsd);
        pending.clear();
        catalog = undefined;
        updateStatus(ctx);
    });

    // -------------------------------------------------------------- the guard

    pi.on("tool_call", async (event, ctx): Promise<ToolCallEventResult | void> => {
        if (normalizeToolName(event.toolName) !== DELEGATE_TOOL) return;
        const decision = await decideDelegation(event.toolCallId, event.input, {
            profile: () => readClientProfile(config.clientDir),
            healthy: (profile) => api(profile).healthy(),
            models: (profile) => models(profile),
            budget,
            confirmAboveUsd: config.confirmAboveUsd,
            ...(config.allowedModels
                ? { allowedModels: config.allowedModels, allowedModelsSource: config.allowedModelsSource }
                : {}),
            prices: config.modelPrices,
            ...(ctx.hasUI ? { confirm: (title: string, message: string) => ctx.ui.confirm(title, message) } : {}),
        });
        if (!decision.allow) {
            recordZkapiEgress({
                dest: EGRESS_DEST,
                purpose: "delegate",
                status: "blocked",
                detail: `${decision.stage}: ${decision.reason}`,
            });
            updateStatus(ctx);
            return { block: true, reason: `zkAPI guard: ${decision.reason}` };
        }
        pending.set(event.toolCallId, {
            model: decision.model,
            chargeUsd: decision.chargeUsd,
            priced: decision.priced,
        });
        updateStatus(ctx);
    });

    pi.on("tool_result", (event, ctx) => {
        if (normalizeToolName(event.toolName) !== DELEGATE_TOOL) return;
        const call = pending.get(event.toolCallId);
        pending.delete(event.toolCallId);
        const text = textOf(event.content);
        const refunded = event.isError && isPreSendRejection(text);
        if (refunded) budget.refund(event.toolCallId);
        else budget.settle(event.toolCallId);
        const tokens = tokensOf(event.structuredContent ?? event.details);
        recordZkapiEgress({
            dest: EGRESS_DEST,
            purpose: `delegate (${call?.model ?? "unknown model"})`,
            status: event.isError ? (refunded ? "rejected, nothing sent" : "error, may be charged") : "ok",
            detail:
                [
                    call ? `${call.priced ? "at most" : "cap"} ${usd(call.chargeUsd)}` : "",
                    tokens !== undefined ? `${tokens} tokens` : "",
                ]
                    .filter(Boolean)
                    .join(", ") || undefined,
        });
        updateStatus(ctx);
    });

    // ------------------------------------------------------ the zkAPI provider

    /**
     * Switch this session to a zkAPI model (the configured default for new
     * sessions stays as it is). Fails when zkAPI is not logged in.
     */
    async function useZkapiModel(ctx: ExtensionContext, requested?: string): Promise<string> {
        const profile = profileOrUndefined();
        const listed = providerModels(config, profile?.defaultModel).map((entry) => entry.id);
        const target = requested ?? defaultZkapiModel(config, profile?.defaultModel);
        if (!target || !listed.includes(target)) {
            throw new ZkapiError(
                `${target ?? "no model"} is not a zkAPI model; use one of: ${listed.join(", ") || "(none: add models to models.txt)"}`,
            );
        }
        const model = ctx.modelRegistry.find(PROVIDER_ID, target);
        if (!model) throw new ZkapiError(`Pi has no model ${PROVIDER_ID}/${target}`);
        if (!(await pi.setModel(model))) throw new ZkapiError("zkAPI is not logged in: run /login and choose zkAPI");
        return target;
    }

    registerZkapiProvider(pi, {
        config: () => config,
        budget,
        healthy: (profile) => api(profile).healthy(),
        capFor: async (profile, modelId) => (await models(profile)).find((entry) => entry.id === modelId)?.capUsd,
        record: recordZkapiEgress,
        changed: () => {
            if (lastCtx) updateStatus(lastCtx);
        },
        // Pi stores the credential after login() returns: retry for a few seconds.
        afterLogin: () => {
            void (async () => {
                let lastError: unknown;
                for (let attempt = 0; attempt < LOGIN_SWITCH_ATTEMPTS; attempt += 1) {
                    await new Promise((resolve) => setTimeout(resolve, LOGIN_SWITCH_DELAY_MS));
                    if (!lastCtx) continue;
                    try {
                        const id = await useZkapiModel(lastCtx);
                        lastCtx.ui.notify(
                            `zkAPI: this session now uses ${PROVIDER_ID}/${id}; every turn is paid from your private note. /model switches back.`,
                            "info",
                        );
                        return;
                    } catch (error) {
                        lastError = error;
                    }
                }
                lastCtx?.ui.notify(
                    `zkAPI: logged in, but could not switch the model (${(lastError as Error | undefined)?.message ?? "no session"}); use /zkapi use or /model`,
                    "warning",
                );
            })();
        },
    });

    // ---------------------------------------------------------- /zkapi command

    async function status(ctx: ExtensionContext): Promise<void> {
        const lines: string[] = [];
        let profile: ClientProfile | undefined;
        try {
            profile = readClientProfile(config.clientDir);
        } catch (error) {
            lines.push(`client:   ${(error as Error).message}`);
        }
        // While serve is opening or topping up the note, the CLI status competes
        // for the same wallet journal and can cancel the deposit: report serve's
        // own progress line instead of running it.
        const progress = serveProgress(join(config.root, "operator", "logs", "clientd.log"));
        const busy = progress !== undefined && progress.funding;
        if (profile && !busy)
            ctx.ui.notify("zkAPI status: checking the note balance through zkapi-clientd (up to 90 s)…", "info");
        const [server, indexer, daemonUp, note] = await Promise.all([
            operatorHealth(fetchImpl, config.serverUrl, remoteOperatorUrl(config.root) ? runner : undefined),
            operatorHealth(fetchImpl, config.indexerUrl, remoteOperatorUrl(config.root) ? runner : undefined),
            profile ? api(profile).healthy() : Promise.resolve(false),
            profile && !busy
                ? cli()
                      .status()
                      .catch((error: Error) => error)
                : Promise.resolve(undefined),
        ]);
        lines.push(`server:   ${server.up ? "up" : "down"} ${config.serverUrl} (${server.detail})`);
        lines.push(`indexer:  ${indexer.up ? "up" : "down"} ${config.indexerUrl} (${indexer.detail})`);
        if (profile) {
            lines.push(
                `clientd:  ${daemonUp ? "serving" : "not running"} ${profile.origin}; ${profile.torRouting ? "Tor routing" : "NOT on tor:// (delegation refused)"}` +
                    `${profile.defaultModel ? `; default model ${profile.defaultModel}` : ""}`,
            );
        }
        if (progress) lines.push(`serve:    ${progress.line} (${progress.age})`);
        if (busy)
            lines.push(
                "note:     not checked while serve is funding the note; run /zkapi status again once it is open",
            );
        if (note instanceof Error) lines.push(`note:     ${note.message}`);
        else if (note) {
            lines.push(
                `note:     ${note.privateBalanceEth ?? "?"} ETH private (${note.phase ?? "unknown"}${note.message ? `: ${note.message}` : ""})`,
            );
            if (note.fundingAddress) lines.push(`funding:  ${note.fundingAddress}`);
        }
        const snap = budget.snapshot();
        lines.push(
            `budget:   ${usd(snap.spentUsd)} of ${usd(snap.limitUsd)} this session (${snap.calls} call(s)); confirm above ${usd(config.confirmAboveUsd)} per call`,
        );
        show(ctx, "zkAPI status", lines);
    }

    /**
     * A result block that stays in the chat (a notify toast disappears). It is a
     * display-only custom message: the `context` filter below keeps it, with its
     * balances and funding address, out of every model request.
     */
    function show(ctx: ExtensionContext, title: string, lines: string[]): void {
        const text = lines.join("\n");
        try {
            pi.sendMessage(
                { customType: STATUS_TYPE, content: `**${title}**\n\n\`\`\`\n${text}\n\`\`\``, display: true },
                { triggerTurn: false },
            );
        } catch {
            ctx.ui.notify(text, "info");
            return;
        }
        ctx.ui.notify(`${title}: see the block in the chat`, "info");
    }

    async function fund(rest: string[], ctx: ExtensionContext): Promise<void> {
        const mode: FundingMode = rest.includes("--public") ? "public" : "private";
        const check = checkFundAmount(
            rest.find((arg) => arg !== "--public"),
            config.maxFundEth,
        );
        if (!check.ok) {
            ctx.ui.notify(`zkAPI fund: ${check.reason}`, "error");
            return;
        }
        let address: string | undefined;
        try {
            address = (await cli().status()).fundingAddress;
        } catch (error) {
            ctx.ui.notify(`zkAPI fund: ${(error as Error).message}`, "error");
            return;
        }
        if (!address || !isAddress(address)) {
            ctx.ui.notify(
                "zkAPI fund: zkapi-clientd did not report a funding address; start `zkapi-clientd serve` (it prints the address and waits)",
                "error",
            );
            return;
        }
        const question =
            mode === "private"
                ? `Unshield ${check.amount} ETH from your Railgun balance to your zkapi-clientd funding address ${address}?\n\n` +
                  "Sent through the Railgun broadcaster: nothing on-chain links your 0x to this zkAPI deposit. The wallet asks for approval as usual."
                : `Send ${check.amount} ETH publicly from your 0x to your zkapi-clientd funding address ${address}?\n\n` +
                  "WARNING: this links your public 0x to a zkAPI deposit on-chain. Use /zkapi fund without --public to unshield privately instead.";
        if (!ctx.hasUI || !(await ctx.ui.confirm("zkAPI: fund the note", question))) {
            ctx.ui.notify("zkAPI fund: cancelled", "info");
            return;
        }
        pi.sendUserMessage(fundingInstruction(address, check.amount, mode), { deliverAs: "followUp" });
        ctx.ui.notify(
            `zkAPI fund: handed a ${mode === "private" ? "Railgun unshield" : "public transfer"} of ${check.amount} ETH to the wallet; approve it there.`,
            "info",
        );
    }

    async function withdraw(rest: string[], ctx: ExtensionContext): Promise<void> {
        let destination: string | undefined = rest[0];
        if (!destination && ctx.hasUI)
            destination = (await ctx.ui.input("zkAPI withdraw: destination 0x address", "0x…"))?.trim();
        if (!destination || !isAddress(destination)) {
            ctx.ui.notify(
                "zkAPI withdraw: give the destination 0x address, e.g. /zkapi withdraw 0xYourWallet",
                "error",
            );
            return;
        }
        const client = cli();
        for (let attempt = 0; attempt < 2; attempt += 1) {
            let quote;
            try {
                quote = await client.withdrawQuote(destination);
            } catch (error) {
                ctx.ui.notify(`zkAPI withdraw: ${(error as Error).message}`, "error");
                return;
            }
            if (quote.destination && quote.destination.toLowerCase() !== destination.toLowerCase()) {
                ctx.ui.notify(
                    `zkAPI withdraw: the quote names ${quote.destination}, not ${destination}; nothing approved`,
                    "error",
                );
                return;
            }
            const approved =
                ctx.hasUI &&
                (await ctx.ui.confirm("zkAPI: approve withdrawal", `${quote.text}\n\nApprove this withdrawal?`));
            if (!approved) {
                ctx.ui.notify("zkAPI withdraw: not approved; nothing was signed", "info");
                return;
            }
            ctx.ui.notify("zkAPI withdraw: approved; waiting for the withdrawal…", "info");
            const result = await client.withdrawApprove(quote.id);
            if (result.ok) {
                ctx.ui.notify(`zkAPI withdraw: done.\n${result.output}`, "info");
                return;
            }
            if (!result.expired || attempt === 1) {
                ctx.ui.notify(`zkAPI withdraw failed:\n${result.output}`, "error");
                return;
            }
            ctx.ui.notify("zkAPI withdraw: the quote expired before approval; fetching a new one", "warning");
        }
    }

    async function listModels(ctx: ExtensionContext): Promise<void> {
        try {
            const profile = readClientProfile(config.clientDir);
            const list = await models(profile, true);
            const allowed = config.allowedModels;
            const line = (m: CatalogModel) => {
                const price = config.modelPrices.get(m.id);
                const priced = price ? `  $${price.inputPerM}/$${price.outputPerM} per M tokens in/out` : "";
                return `${m.id}${priced}  cap ${usd(m.capUsd)}${m.id === profile.defaultModel ? " [default]" : ""}`;
            };
            let text: string;
            if (!list.length) text = "zkapi-clientd lists no usable models.";
            else if (allowed) {
                const usable = list.filter((m) => allowed.includes(m.id));
                const missing = allowed.filter((id) => !list.some((m) => m.id === id));
                text =
                    `${usable.length} allowed zkAPI model(s) of ${list.length} (${config.allowedModelsSource}; per-call cap, not the price):\n` +
                    usable.map(line).join("\n") +
                    (missing.length ? `\nnot in the catalog: ${missing.join(", ")}` : "") +
                    (profile.defaultModel && !allowed.includes(profile.defaultModel)
                        ? `\nwarning: the default model ${profile.defaultModel} is not allowed, so calls without a model are blocked`
                        : "");
            } else {
                text = `${list.length} zkAPI model(s) (per-call cap, not the price):\n` + list.map(line).join("\n");
            }
            ctx.ui.notify(text, "info");
        } catch (error) {
            ctx.ui.notify(`zkAPI models: ${(error as Error).message}`, "error");
        }
    }

    function setBudget(rest: string[], ctx: ExtensionContext): void {
        if (rest[0] === undefined) {
            const snap = budget.snapshot();
            ctx.ui.notify(
                `zkAPI budget: ${usd(snap.spentUsd)} spent of ${usd(snap.limitUsd)} (${usd(snap.remainingUsd)} left) this session`,
                "info",
            );
            return;
        }
        const value = Number(rest[0]);
        if (!/^\d+(?:\.\d{1,2})?$/.test(rest[0]) || !Number.isFinite(value) || value > 100) {
            ctx.ui.notify("zkAPI budget: give dollars, 0 to 100, e.g. /zkapi budget 2", "error");
            return;
        }
        budget.setLimit(value);
        updateStatus(ctx);
        ctx.ui.notify(`zkAPI budget: ${usd(value)} for this session`, "info");
    }

    const HELP =
        "/zkapi [status]            server, indexer, clientd, note balance, budget\n" +
        "/zkapi fund <eth>          unshield ETH from Railgun to the clientd funding address (wallet approval)\n" +
        "/zkapi fund <eth> --public public transfer instead (links your 0x to the deposit)\n" +
        "/zkapi withdraw [0x…]      quote the note withdrawal, approve it, wait\n" +
        "/zkapi models              model IDs and per-call caps (free)\n" +
        "/zkapi budget [usd]        show or set this session's zkAPI budget\n" +
        "/zkapi use [model]         switch this session to a zkAPI model (after /login → zkAPI)";

    async function use(rest: string[], ctx: ExtensionContext): Promise<void> {
        const id = await useZkapiModel(ctx, rest[0]);
        ctx.ui.notify(
            `zkAPI: this session now uses ${PROVIDER_ID}/${id}; every turn is paid from your private note. /model switches back.`,
            "info",
        );
    }

    pi.registerCommand("zkapi", {
        description: "zkAPI private paid AI calls: status, use, fund, withdraw, models, budget",
        getArgumentCompletions: (prefix) => {
            const typed = prefix.trimStart();
            const match = /^use\s+(\S*)$/.exec(typed);
            if (match) {
                const models = providerModels(config, profileOrUndefined()?.defaultModel);
                return argumentChoices(
                    match[1]!,
                    Object.fromEntries(models.map(({ id }) => [id, "Use this model for the session"])),
                    "use ",
                );
            }
            return argumentChoices(
                typed,
                {
                    status: "Show note and client status",
                    use: "Switch to a zkAPI model",
                    fund: "Fund the zkAPI note",
                    withdraw: "Withdraw from the note",
                    models: "List models and prices",
                    budget: "Show or set the session budget",
                    help: "Show command usage",
                },
                "",
                " ",
            );
        },
        handler: async (args, ctx) => {
            config = loadConfig(env);
            const [verb = "status", ...rest] = (args ?? "").trim().split(/\s+/).filter(Boolean);
            try {
                switch (verb) {
                    case "status":
                        return await status(ctx);
                    case "use":
                        return await use(rest, ctx);
                    case "fund":
                        return await fund(rest, ctx);
                    case "withdraw":
                        return await withdraw(rest, ctx);
                    case "models":
                        return await listModels(ctx);
                    case "budget":
                        return setBudget(rest, ctx);
                    default:
                        ctx.ui.notify(HELP, "info");
                }
            } catch (error) {
                const message =
                    error instanceof ZkapiError ? error.message : `unexpected error: ${(error as Error).message}`;
                ctx.ui.notify(`zkAPI: ${message}`, "error");
            }
        },
    });
}

export default function zkapi(pi: ExtensionAPI): void {
    createZkapi(pi);
}
