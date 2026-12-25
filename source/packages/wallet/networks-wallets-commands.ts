/**
 * `/networks` and `/wallets`: OpenCode-style pickers for the public wallet's
 * network and accounts, with the same fail-closed approval modal payments
 * use (audible, Deny selected by default, Esc refuses).
 *
 * - /networks lists networks.json (known testnets and, deliberately,
 *   well-known mainnets). Switching asks for one approval, then rewrites
 *   activeChainId atomically; the wallet server picks it up on restart.
 * - /wallets lists the account store (recovery-phrase HD accounts and
 *   imported keys). Create, import or export (seed phrase or private key),
 *   select and remove each ask for one approval. Imported secrets use a
 *   dedicated masked input card.
 *
 * Secrets typed here never reach a log, an audit block, or a notification:
 * they are used once and dropped.
 *
 * The wallet password is the user's own: chosen here (masked) when nothing is
 * encrypted yet, otherwise typed and checked against the wallet. It is never
 * written to a file; the wallet server asks for it again at every signature.
 */

import { copyToClipboard, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

import { argumentChoices } from "../../command-completions.ts";
import { requestPermission, type ContactHost } from "../contactbook/src/index.ts";
import { AccountStore, MIN_PASSWORD_LENGTH, accountPaths, verifyWalletPassword } from "./src/mcp/agent/accounts.ts";
import { askMaskedInput, askPassword } from "./password-prompt.ts";
import { loadConfig } from "./src/mcp/config.ts";
import { loadNetworks, redactRpcUrl, saveNetworks, type NetworkConfig } from "./src/mcp/networks.ts";
import {
    CHAIN_NAMES,
    DEFAULT_SEPOLIA_RPC_URL,
    isMainnetChain,
    isKnownChain,
    KNOWN_CHAIN_ORDER,
    MAINNET_WARNING,
    SEPOLIA_CHAIN_ID,
} from "./src/chains.ts";
import { readRpcChainId } from "./src/rpc-chain.ts";
import { socksHandshake } from "./src/shielded/tor.ts";
import { saveTorPreference, torSetting } from "./src/tor-preference.ts";
import { renderHelp, TOPICS } from "./src/help.ts";
import { requestFooterRefresh, statusSource } from "./src/status-source.ts";
import { fetchWalletSnapshot } from "./status-footer.ts";

const SECRET_INPUT_WARNING =
    "Input is masked. Still protect your clipboard and make sure nobody watches you paste secrets.";

/** Compact arrow-key picker: returns the chosen index, or undefined on Esc. */
async function pick(ctx: ContactHost, title: string, lines: string[]): Promise<number | undefined> {
    if (!lines.length) return undefined;
    let selected = 0;
    const choice = await ctx.ui.custom(
        (tui: unknown, theme: unknown, keybindings: unknown, done: (value?: number) => void) => {
            const themeApi = theme as { fg?: (token: string, text: string) => string };
            const fg = (text: string) => (typeof themeApi.fg === "function" ? themeApi.fg("accent", text) : text);
            const dim = (text: string) => (typeof themeApi.fg === "function" ? themeApi.fg("dim", text) : text);
            const keys = keybindings as { matches(input: string, binding: string): boolean };
            return {
                render(_width: number): string[] {
                    return [
                        fg(`  ${title}`),
                        dim(`  ${lines.length} items  |  ↑↓ navigate  Enter select  Esc cancel`),
                        "",
                        ...lines.map((line, index) => (index === selected ? fg(`> ${line}`) : `  ${line}`)),
                    ];
                },
                handleInput(data: string): void {
                    if (data === "\x1b" || data === "\x03" || keys.matches(data, "tui.select.cancel")) {
                        done(undefined);
                        return;
                    }
                    if (keys.matches(data, "tui.select.up")) selected = (selected - 1 + lines.length) % lines.length;
                    else if (keys.matches(data, "tui.select.down")) selected = (selected + 1) % lines.length;
                    else if (keys.matches(data, "tui.select.confirm")) {
                        done(selected);
                        return;
                    }
                },
            };
        },
    );
    return choice as number | undefined;
}

/**
 * Human-only secret display. The value is rendered in the TUI for manual
 * copying and is never sent through a notification, command result, or audit.
 */
async function revealSecret(ctx: ContactHost, title: string, secret: string, guidance: string): Promise<void> {
    await ctx.ui.custom(
        (tui: unknown, theme: unknown, keybindings: unknown, done: () => void) => {
            const themeApi = theme as {
                fg?: (token: string, text: string) => string;
                bg?: (token: string, text: string) => string;
                bold?: (text: string) => string;
            };
            const fg = (token: string, text: string) =>
                typeof themeApi.fg === "function" ? themeApi.fg(token, text) : text;
            const bg = (token: string, text: string) =>
                typeof themeApi.bg === "function" ? themeApi.bg(token, text) : text;
            const bold = (text: string) => (typeof themeApi.bold === "function" ? themeApi.bold(text) : text);
            const keys = keybindings as { matches(input: string, binding: string): boolean };
            const tuiApi = tui as { requestRender?(): void };
            const wordCount = secret.includes(" ") ? secret.trim().split(/\s+/).length : undefined;
            const masked = wordCount
                ? Array.from({ length: wordCount }, () => "••••").join(" ")
                : `${secret.startsWith("0x") ? "0x" : ""}${"•".repeat(32)}`;
            let selectedButton: "copy" | "reveal" = "copy";
            let revealed = false;
            let copyState: "ready" | "copying" | "copied" | "failed" = "ready";
            return {
                render(width: number): string[] {
                    const cardW = Math.min(width, 100);
                    const innerW = Math.max(10, cardW - 2);
                    const left = " ".repeat(Math.max(0, Math.floor((width - cardW) / 2)));
                    const border = (text: string) => fg("borderAccent", text);
                    const row = (content = "") =>
                        truncateToWidth(
                            left +
                                border("│") +
                                content +
                                " ".repeat(Math.max(0, innerW - visibleWidth(content))) +
                                border("│"),
                            width,
                        );
                    const center = (content: string) => {
                        const padding = Math.max(0, Math.floor((innerW - visibleWidth(content)) / 2));
                        return row(`${" ".repeat(padding)}${content}`);
                    };
                    const right = (content: string) => {
                        const padding = Math.max(0, innerW - visibleWidth(content) - 2);
                        return row(`${" ".repeat(padding)}${content}  `);
                    };
                    const wrap = (text: string, color: string) =>
                        wrapTextWithAnsi(text, innerW - 4).map((chunk) => row(`  ${fg(color, chunk)}`));
                    const wrapCentered = (text: string, color: string) =>
                        wrapTextWithAnsi(text, innerW - 4).map((chunk) => center(fg(color, chunk)));
                    const heading = ` ${bold(title)} `;
                    const button = (label: string, selected: boolean, color: "success" | "warning") =>
                        selected ? bg("selectedBg", bold(` ▸ ${label} `)) : fg(color, `   ${label}   `);
                    const buttons =
                        `${button("Copy", selectedButton === "copy", "success")}       ` +
                        button(revealed ? "Hide" : "Reveal", selectedButton === "reveal", "warning");
                    const status =
                        copyState === "copied"
                            ? fg("success", "Copied to clipboard")
                            : copyState === "failed"
                              ? fg("error", "Clipboard unavailable")
                              : copyState === "copying"
                                ? fg("muted", "Copying…")
                                : "";
                    return [
                        left +
                            border("╭") +
                            heading +
                            border("─".repeat(Math.max(0, innerW - visibleWidth(heading)))) +
                            border("╮"),
                        row(),
                        ...wrap(guidance, "warning"),
                        row(),
                        ...wrapCentered(revealed ? secret : masked, revealed ? "text" : "muted"),
                        row(),
                        center(buttons),
                        ...(status ? [center(status)] : []),
                        row(),
                        row(
                            `  ${fg("dim", revealed ? "The secret is visible. Hide it when finished." : "The secret is hidden. Clear your clipboard after use.")}`,
                        ),
                        right(fg("dim", "Esc to close")),
                        left + border("╰" + "─".repeat(innerW) + "╯"),
                    ];
                },
                handleInput(data: string): void {
                    if (data === "\x1b" || data === "\x03" || keys.matches(data, "tui.select.cancel")) {
                        done();
                        return;
                    }
                    if (
                        data === "\t" ||
                        data === "\x1b[D" ||
                        data === "\x1b[C" ||
                        keys.matches(data, "tui.select.up") ||
                        keys.matches(data, "tui.select.down")
                    ) {
                        selectedButton = selectedButton === "copy" ? "reveal" : "copy";
                        tuiApi.requestRender?.();
                        return;
                    }
                    if (data.toLowerCase() === "r") {
                        revealed = !revealed;
                        selectedButton = "reveal";
                        tuiApi.requestRender?.();
                        return;
                    }
                    if (
                        copyState !== "copying" &&
                        (data === "\r" ||
                            data === "\n" ||
                            data.toLowerCase() === "c" ||
                            keys.matches(data, "tui.select.confirm"))
                    ) {
                        if (selectedButton === "reveal" && data.toLowerCase() !== "c") {
                            revealed = !revealed;
                            copyState = "ready";
                            tuiApi.requestRender?.();
                            return;
                        }
                        copyState = "copying";
                        tuiApi.requestRender?.();
                        void copyToClipboard(secret)
                            .then(() => {
                                copyState = "copied";
                                tuiApi.requestRender?.();
                            })
                            .catch(() => {
                                copyState = "failed";
                                tuiApi.requestRender?.();
                            });
                    }
                },
                invalidate(): void {},
            };
        },
        { overlay: true, overlayOptions: { anchor: "center", width: "80%", minWidth: 50, margin: 2 } },
    );
}

function footerRefresh(): void {
    requestFooterRefresh();
}

/**
 * Ask the RPC which chain it really serves before it is saved
 * ("ok"), or "unreachable" when the endpoint cannot answer in 10s.
 */
async function verifyRpcChain(rpcUrl: string, chainId: number): Promise<"ok" | "unreachable" | number> {
    try {
        const reported = await Promise.race([
            readRpcChainId(rpcUrl),
            new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error("rpc verification timed out")), 10_000),
            ),
        ]);
        return reported === chainId ? "ok" : reported;
    } catch {
        return "unreachable";
    }
}

function short(address: string): string {
    return `${address.slice(0, 8)}…${address.slice(-4)}`;
}

/**
 * A store holding the user's wallet password in memory (masked input, never
 * written anywhere). With nothing encrypted yet the user chooses it (twice);
 * otherwise it must decrypt the wallet, so every keystore shares the one
 * password. undefined when cancelled or wrong three times.
 */
async function storeWithUserPassword(
    ctx: ContactHost,
    config: ReturnType<typeof loadConfig>,
    why: string,
): Promise<AccountStore | undefined> {
    const paths = { ...accountPaths(config), passwordFile: undefined };
    const probe = new AccountStore(config, paths);
    const nothingEncrypted = !probe.hasKeystore() && !probe.list().some((account) => account.keystore);
    if (nothingEncrypted) {
        const password = await askPassword(ctx, {
            title: "Choose your wallet password",
            lines: [
                why,
                `At least ${MIN_PASSWORD_LENGTH} characters. Pi asks for it at every payment or signature.`,
                "It is not stored anywhere: do not lose it.",
            ],
        });
        if (password === undefined) return undefined;
        if (password.length < MIN_PASSWORD_LENGTH) {
            ctx.ui.notify(
                `The wallet password must be at least ${MIN_PASSWORD_LENGTH} characters. Nothing was changed.`,
                "error",
            );
            return undefined;
        }
        const repeat = await askPassword(ctx, { title: "Repeat your wallet password", lines: [why] });
        if (repeat !== password) {
            ctx.ui.notify("Passwords did not match. Nothing was changed.", "error");
            return undefined;
        }
        return new AccountStore(config, paths, { password });
    }
    let error: string | undefined;
    for (let tries = 0; tries < 3; tries += 1) {
        const password = await askPassword(ctx, { title: "Wallet password", lines: [why], error });
        if (password === undefined) return undefined;
        if (await verifyWalletPassword(config, password, paths)) return new AccountStore(config, paths, { password });
        error = `Wrong password. ${2 - tries} ${2 - tries === 1 ? "try" : "tries"} left.`;
    }
    ctx.ui.notify("Wrong wallet password 3 times. Nothing was changed.", "error");
    return undefined;
}

const WALLET_ACTIONS = {
    list: "List accounts",
    create: "Create a new account (next recovery-phrase index)",
    import: "Import the seed phrase/key",
    export: "Export the seed phrase/key",
    select: "Select the signing account",
    remove: "Remove an account",
    status: "Show address and balances (live wallet server)",
    help: "Wallet help",
};
const NETWORK_ACTIONS = { switch: "Switch to a configured chain", add: "Add or edit a network" };

export default function networksWalletsCommands(pi: ExtensionAPI): void {
    pi.registerCommand("networks", {
        description:
            "Switch the public wallet between networks, or add/edit any RPC (Sepolia, other testnets, mainnets, custom)",
        getArgumentCompletions: (prefix) => {
            const typed = prefix.trimStart();
            const match = /^switch\s+(\d*)$/.exec(typed);
            if (match) {
                try {
                    const { networks } = loadNetworks(loadConfig());
                    const choices = Object.fromEntries(networks.map(({ chainId, name }) => [chainId, name]));
                    return argumentChoices(match[1]!, choices, "switch ");
                } catch {
                    return null;
                }
            }
            return argumentChoices(typed, NETWORK_ACTIONS, "", " ");
        },
        handler: async (args, ctx) => {
            const uiCtx = ctx as unknown as ContactHost;
            if (!uiCtx.hasUI || uiCtx.mode !== "tui") {
                uiCtx.ui.notify(
                    "/networks needs the interactive TUI. Use `pi-wallet networks list` from a terminal.",
                    "warning",
                );
                return;
            }
            try {
                const config = loadConfig();
                let request = args.trim();
                const switchTo = /^switch\s+(\d+)$/.exec(request);
                if (request && request !== "add" && !switchTo) {
                    uiCtx.ui.notify("Usage: /networks [add|switch <chain-id>]", "warning");
                    return;
                }
                // One loop: after adding a network the picker reopens with it listed,
                // so switching to it is one Enter away.
                for (;;) {
                    const file = loadNetworks(config);
                    const lines = file.networks.map((network) => {
                        const active = network.chainId === file.activeChainId ? "[active] " : "";
                        const mainnet = isMainnetChain(network.chainId) ? " ⚠MAINNET" : "";
                        return `${active}${network.name} (chain ${network.chainId})${mainnet}`;
                    });
                    const requestedIndex = switchTo
                        ? file.networks.findIndex(({ chainId }) => chainId === Number(switchTo[1]))
                        : undefined;
                    if (requestedIndex === -1) {
                        uiCtx.ui.notify(`Chain ${switchTo![1]} is not configured.`, "warning");
                        return;
                    }
                    const choice =
                        requestedIndex ??
                        (request === "add"
                            ? file.networks.length
                            : await pick(uiCtx, "Switch to which network? (Esc keeps the current one)", [
                                  ...lines,
                                  "＋ Add or edit a network…",
                              ]));
                    if (choice === undefined) return;
                    request = ""; // After a direct add, return to the usual network picker.

                    if (choice < file.networks.length) {
                        const target = file.networks[choice]!;
                        if (target.chainId === file.activeChainId) {
                            uiCtx.ui.notify(`${target.name} is already the active network.`, "info");
                            return;
                        }
                        const current = file.networks.find((network) => network.chainId === file.activeChainId);
                        const allowed = await requestPermission(uiCtx, {
                            title: "Switch network",
                            description:
                                "Changes which chain the public wallet transacts on. The signed policy and every payment approval still apply.",
                            details: [
                                `From: ${current?.name ?? "unknown"} (chain ${file.activeChainId})`,
                                `To: ${target.name} (chain ${target.chainId})`,
                                isMainnetChain(target.chainId) ? MAINNET_WARNING : "",
                                "The wallet server picks the new chain up after a restart.",
                            ]
                                .filter(Boolean)
                                .join("\n"),
                        });
                        if (!allowed) {
                            uiCtx.ui.notify(`Network unchanged: ${current?.name ?? "current"}.`, "warning");
                            return;
                        }
                        saveNetworks(config, { activeChainId: target.chainId, networks: file.networks });
                        requestFooterRefresh();
                        uiCtx.ui.notify(
                            `Active network is now ${target.name} (chain ${target.chainId})${isMainnetChain(target.chainId) ? " — MAINNET, real funds" : ""}. The wallet server picks it up within seconds; restart Pi only if the footer stays stale.`,
                            "info",
                        );
                        return;
                    }

                    // "＋ Add or edit a network…": every known chain is offered, plus a
                    // fully custom path. Already-configured chains are not hidden (the
                    // same chain often needs a different RPC, e.g. your own provider
                    // instead of the default Sepolia endpoint); picking one edits its RPC.
                    const configured = new Map(file.networks.map((network) => [network.chainId, network]));
                    const known = KNOWN_CHAIN_ORDER.filter(isKnownChain);
                    const addLines = known.map((chainId) => {
                        const name = CHAIN_NAMES[chainId] ?? `Chain ${chainId}`;
                        const state = configured.has(chainId) ? "[configured - edits its RPC] " : "";
                        return `${state}${name} (chain ${chainId})${isMainnetChain(chainId) ? " ⚠MAINNET" : ""}`;
                    });
                    addLines.push("＋ Custom network (any chain ID + any RPC URL)…");
                    const addChoice = await pick(uiCtx, "Add or edit which network? (Esc cancels)", addLines);
                    if (addChoice === undefined) return;

                    // The custom path: paste any RPC; the chain ID is detected from the
                    // endpoint itself (eth_chainId) so a mislabeled chain cannot be
                    // configured silently. Offline or unreachable RPC: type the ID.
                    if (addChoice >= known.length) {
                        const rpcUrl = (await uiCtx.ui.input("RPC URL (http/https)", ""))?.trim();
                        if (!rpcUrl) continue;
                        let parsedCustom: URL;
                        try {
                            parsedCustom = new URL(rpcUrl);
                            if (parsedCustom.protocol !== "http:" && parsedCustom.protocol !== "https:")
                                throw new Error("protocol");
                        } catch {
                            uiCtx.ui.notify(`"${rpcUrl}" is not a valid http(s) RPC URL. Nothing was added.`, "error");
                            continue;
                        }
                        let chainId: number | undefined;
                        try {
                            chainId = await readRpcChainId(rpcUrl);
                        } catch {
                            uiCtx.ui.notify(
                                `Could not ask ${redactRpcUrl(rpcUrl)} for its chain ID (offline?).`,
                                "warning",
                            );
                        }
                        if (chainId === undefined) {
                            const typed = (await uiCtx.ui.input("Type the chain ID this RPC serves", ""))?.trim();
                            if (!typed || !/^\d+$/.test(typed) || Number(typed) <= 0) {
                                uiCtx.ui.notify("A positive chain ID is required. Nothing was added.", "error");
                                continue;
                            }
                            chainId = Number(typed);
                        }
                        if (configured.has(chainId)) {
                            const existing = configured.get(chainId)!;
                            const answer = await requestPermission(uiCtx, {
                                title: `Replace ${existing.name}'s RPC?`,
                                description:
                                    "That chain is already configured; this replaces its RPC URL with the one you pasted.",
                                details: `From: ${redactRpcUrl(existing.rpcUrl)}\nTo: ${redactRpcUrl(rpcUrl)}`,
                            });
                            if (!answer) {
                                uiCtx.ui.notify("Nothing was changed.", "warning");
                                continue;
                            }
                            saveNetworks(config, {
                                activeChainId: file.activeChainId,
                                networks: file.networks.map((network) =>
                                    network.chainId === chainId ? { ...network, rpcUrl } : network,
                                ),
                            });
                            footerRefresh();
                            uiCtx.ui.notify(
                                `RPC of ${existing.name} (chain ${chainId}) updated. The wallet server uses the new endpoint after a restart.`,
                                "info",
                            );
                            continue;
                        }
                        const defaultName = CHAIN_NAMES[chainId] ?? `Chain ${chainId}`;
                        const name =
                            (await uiCtx.ui.input(`Name for chain ${chainId}`, defaultName))?.trim() || defaultName;
                        if (name === undefined) continue;
                        const allowed = await requestPermission(uiCtx, {
                            title: `Add ${name} to networks.json?`,
                            description:
                                "The network becomes selectable. No switch happens yet; select it in the picker to switch.",
                            details: [
                                `Chain: ${chainId}`,
                                `RPC: ${redactRpcUrl(rpcUrl)}`,
                                isKnownChain(chainId)
                                    ? ""
                                    : "Not one of the wallet's known networks: double-check this is really the chain you mean.",
                                isMainnetChain(chainId) ? MAINNET_WARNING : "",
                                "Switching to it later goes through the same approval as any other switch, and the RPC is verified to really serve this chain.",
                            ]
                                .filter(Boolean)
                                .join("\n"),
                        });
                        if (!allowed) {
                            uiCtx.ui.notify("Nothing was added.", "warning");
                            continue;
                        }
                        saveNetworks(config, {
                            activeChainId: file.activeChainId,
                            networks: [...file.networks, { name, chainId, rpcUrl, nativeSymbol: "ETH" }],
                        });
                        footerRefresh();
                        uiCtx.ui.notify(
                            `Added ${name} (chain ${chainId}). Select it in the picker to switch${isMainnetChain(chainId) ? " — MAINNET, real funds" : ""}.`,
                            "info",
                        );
                        continue;
                    }

                    const chainId = known[addChoice]!;
                    const editing = configured.get(chainId);
                    // An edit keeps the entry's own name; a new add uses the registry name.
                    const name = editing ? editing.name : (CHAIN_NAMES[chainId] ?? `Chain ${chainId}`);
                    const suggested =
                        chainId === SEPOLIA_CHAIN_ID && editing?.rpcUrl !== DEFAULT_SEPOLIA_RPC_URL
                            ? DEFAULT_SEPOLIA_RPC_URL
                            : "";
                    const rpcUrl = (
                        await uiCtx.ui.input(
                            editing
                                ? `New RPC URL for ${name} (current: ${redactRpcUrl(editing.rpcUrl)})`
                                : `RPC URL for ${name} (http/https)`,
                            suggested,
                        )
                    )?.trim();
                    if (!rpcUrl) continue;
                    try {
                        const parsed = new URL(rpcUrl);
                        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("protocol");
                    } catch {
                        uiCtx.ui.notify(`"${rpcUrl}" is not a valid http(s) RPC URL. Nothing was changed.`, "error");
                        continue;
                    }
                    if (editing) {
                        const verdict = await verifyRpcChain(rpcUrl, chainId);
                        if (typeof verdict === "number") {
                            uiCtx.ui.notify(
                                `That RPC reports chain ${verdict}, but ${name} is chain ${chainId}. A wrong-chain RPC is exactly how funds land on a network you did not mean. Nothing was changed.`,
                                "error",
                            );
                            continue;
                        }
                        const allowed = await requestPermission(uiCtx, {
                            title: `Replace ${name}'s RPC?`,
                            description: "Keeps the chain and name; only the RPC endpoint changes.",
                            details: [
                                `From: ${redactRpcUrl(editing.rpcUrl)}`,
                                `To: ${redactRpcUrl(rpcUrl)}`,
                                verdict === "ok"
                                    ? "Verified: the new RPC really serves this chain."
                                    : "Could not reach the new RPC to verify its chain: double-check the URL before accepting.",
                            ].join("\n"),
                        });
                        if (!allowed) {
                            uiCtx.ui.notify("Nothing was changed.", "warning");
                            continue;
                        }
                        saveNetworks(config, {
                            activeChainId: file.activeChainId,
                            networks: file.networks.map((network) =>
                                network.chainId === chainId ? { ...network, rpcUrl } : network,
                            ),
                        });
                        footerRefresh();
                        uiCtx.ui.notify(
                            `RPC of ${name} (chain ${chainId}) updated. The wallet server uses the new endpoint after a restart.`,
                            "info",
                        );
                        continue;
                    }
                    const verdict = await verifyRpcChain(rpcUrl, chainId);
                    if (typeof verdict === "number") {
                        uiCtx.ui.notify(
                            `That RPC reports chain ${verdict}, but you are adding ${name} as chain ${chainId}. Nothing was added.`,
                            "error",
                        );
                        continue;
                    }
                    const allowed = await requestPermission(uiCtx, {
                        title: `Add ${name} to networks.json?`,
                        description:
                            "The network becomes selectable. No switch happens yet; select it in the picker to switch.",
                        details: [
                            `Chain: ${chainId}`,
                            `RPC: ${redactRpcUrl(rpcUrl)}`,
                            verdict === "ok"
                                ? "Verified: the RPC really serves this chain."
                                : "Could not reach the RPC to verify its chain: double-check the URL before accepting.",
                            isMainnetChain(chainId) ? MAINNET_WARNING : "",
                            "Switching to it later goes through the same approval as any other switch.",
                        ]
                            .filter(Boolean)
                            .join("\n"),
                    });
                    if (!allowed) {
                        uiCtx.ui.notify("Nothing was added.", "warning");
                        continue;
                    }
                    const entry: NetworkConfig = {
                        name,
                        chainId,
                        rpcUrl,
                        nativeSymbol: "ETH",
                    };
                    saveNetworks(config, { activeChainId: file.activeChainId, networks: [...file.networks, entry] });
                    footerRefresh();
                    uiCtx.ui.notify(
                        `Added ${name} (chain ${chainId}). Select it in the picker to switch${isMainnetChain(chainId) ? " — MAINNET, real funds" : ""}.`,
                        "info",
                    );
                    // Loop back into the picker: the new network is now listed.
                }
            } catch (error) {
                uiCtx.ui.notify(
                    `Networks unavailable: ${error instanceof Error ? error.message : String(error)}`,
                    "error",
                );
            }
        },
    });

    pi.registerCommand("tor", {
        description: "Show, enable, or disable Tor for wallet, sandbox, and Pi's own LLM/Decision Hook traffic",
        getArgumentCompletions: (prefix) =>
            argumentChoices(prefix, { status: "Show current status", on: "Enable Tor", off: "Disable Tor" }),
        handler: async (rawArgs, ctx) => {
            const uiCtx = ctx as unknown as ContactHost;
            if (!uiCtx.hasUI || uiCtx.mode !== "tui") {
                uiCtx.ui.notify(
                    "/tor needs the interactive TUI. Use `pi-wallet tor status|on|off` from a terminal.",
                    "warning",
                );
                return;
            }
            try {
                const current = torSetting();
                let action = rawArgs.trim().toLowerCase();
                if (!action) {
                    const choice = await pick(uiCtx, `Tor is ${current.enabled ? "ON" : "OFF"} (${current.source})`, [
                        "Show current status",
                        "Enable Tor",
                        "Disable Tor",
                    ]);
                    if (choice === undefined) return;
                    action = ["status", "on", "off"][choice]!;
                }
                if (!new Set(["status", "on", "off"]).has(action)) {
                    uiCtx.ui.notify("Usage: /tor [status|on|off]", "warning");
                    return;
                }
                if (action === "status") {
                    let connected = false;
                    const source = statusSource();
                    if (source) {
                        try {
                            connected =
                                (await fetchWalletSnapshot(source, "status", AbortSignal.timeout(5_000)))
                                    .torConnected === true;
                        } catch {
                            // The saved setting is still useful when the wallet server is not running.
                        }
                    }
                    uiCtx.ui.notify(
                        [
                            `Tor preference: ${current.enabled ? "on" : "off"} (${current.source})`,
                            `Connected now: ${connected ? "yes" : "no"}`,
                            `Preference file: ${current.file}`,
                            ...(current.error ? [`Preference error: ${current.error}`] : []),
                            current.enabled
                                ? "Shielded wallet: enabled when Tor is connected"
                                : "Shielded wallet: disabled",
                        ].join("\n"),
                        connected ? "info" : "warning",
                    );
                    return;
                }

                const enabled = action === "on";
                if (enabled === current.enabled && current.source === "saved") {
                    uiCtx.ui.notify(`Tor is already configured ${enabled ? "on" : "off"}.`, "info");
                    return;
                }
                const allowed = await requestPermission(uiCtx, {
                    title: `${enabled ? "Enable" : "Disable"} Tor?`,
                    description: enabled
                        ? "After restart, wallet, sandbox and Pi's own LLM/Decision Hook traffic use the configured Tor SOCKS proxy. Some providers block Tor exits."
                        : "After restart, public wallet and Pi's own traffic may connect directly and shielded wallet operations are disabled.",
                    details:
                        "This is a persistent security setting. Restart Pi and any running wallet MCP process for it to take effect.",
                });
                if (!allowed) {
                    uiCtx.ui.notify("Tor preference unchanged.", "warning");
                    return;
                }
                const file = saveTorPreference(enabled);
                let proxyNote = "";
                if (enabled) {
                    const endpoint =
                        process.env.WALLET_TOR_SOCKS?.trim() ||
                        process.env.WALLET_SIGNER_TOR_SOCKS?.trim() ||
                        "127.0.0.1:9050";
                    const proxy = await socksHandshake(endpoint);
                    proxyNote = proxy.ok ? " Tor is reachable now." : ` Tor is not reachable yet: ${proxy.detail}.`;
                }
                uiCtx.ui.notify(
                    `Tor configured ${enabled ? "on" : "off"} in ${file}.${proxyNote} Restart Pi and any wallet MCP process to apply it.` +
                        (enabled ? "" : " Shielded wallet operations will remain disabled while Tor is off."),
                    enabled ? "info" : "warning",
                );
            } catch (error) {
                uiCtx.ui.notify(
                    `Tor configuration unavailable: ${error instanceof Error ? error.message : String(error)}`,
                    "error",
                );
            }
        },
    });

    pi.registerCommand("wallets", {
        description: "Manage the wallet's accounts: create, import/export (phrase/key), select, remove",
        getArgumentCompletions: (prefix) => argumentChoices(prefix, WALLET_ACTIONS),
        handler: async (args, ctx) => {
            const uiCtx = ctx as unknown as ContactHost;
            if (!uiCtx.hasUI || uiCtx.mode !== "tui") {
                uiCtx.ui.notify(
                    "/wallets needs the interactive TUI. Use `pi-wallet accounts list` from a terminal.",
                    "warning",
                );
                return;
            }
            try {
                const config = loadConfig();
                const verb = args.trim();
                const verbs = Object.keys(WALLET_ACTIONS);
                const action = verb
                    ? verbs.indexOf(verb)
                    : await pick(uiCtx, "What do you want to do with your wallets?", Object.values(WALLET_ACTIONS));
                if (action === -1) {
                    uiCtx.ui.notify(`Usage: /wallets [${verbs.join("|")}]`, "warning");
                    return;
                }
                if (action === undefined) return;
                if (action === 7) {
                    const topic = await pick(uiCtx, "Wallet help", ["Overview", ...TOPICS.map(({ title }) => title)]);
                    if (topic !== undefined)
                        uiCtx.ui.notify(renderHelp(topic === 0 ? undefined : TOPICS[topic - 1]?.id).text, "info");
                    return;
                }

                const store = new AccountStore(config);
                const listLines = () => {
                    const accounts = store.list();
                    return accounts.map(
                        (account) =>
                            `${account.selected ? "[signing] " : ""}${account.address} · ${account.label} · ` +
                            (account.source === "hd"
                                ? `recovery phrase #${account.index ?? 0}`
                                : account.source === "phrase"
                                  ? "imported recovery phrase"
                                  : "imported key"),
                    );
                };

                if (action === 0) {
                    const accounts = store.list();
                    if (!accounts.length) {
                        uiCtx.ui.notify("No accounts yet. Create one here, or run: pi-wallet init", "info");
                        return;
                    }
                    uiCtx.ui.notify(listLines().join("\n"), "info");
                    return;
                }

                if (action === 1) {
                    const label = (await uiCtx.ui.input("Label for the new account (optional)", ""))?.trim();
                    if (label === undefined) return;
                    if (
                        !(await requestPermission(uiCtx, {
                            title: "Create a new account",
                            description: "Derives the next account from your recovery phrase. No funds move.",
                            details: `Label: ${label || "(default label)"}`,
                        }))
                    )
                        return;
                    const withPassword = await storeWithUserPassword(
                        uiCtx,
                        config,
                        `Create account${label ? ` "${label}"` : ""}`,
                    );
                    if (!withPassword) return;
                    const entry = await withPassword.create(label);
                    footerRefresh();
                    uiCtx.ui.notify(
                        `Created ${short(entry.address)} (${entry.label}). Select it from this menu when you want it to sign.`,
                        "info",
                    );
                    return;
                }

                if (action === 2) {
                    const importAction = await pick(uiCtx, "What do you want to import?", [
                        "Import a recovery phrase (keystore)",
                        "Import a private key",
                    ]);
                    if (importAction === undefined) return;
                    const asPhrase = importAction === 0;
                    const storeWithPassword = await storeWithUserPassword(
                        uiCtx,
                        config,
                        asPhrase ? "Import a recovery phrase" : "Import a private key",
                    );
                    if (!storeWithPassword) return;
                    uiCtx.ui.notify(SECRET_INPUT_WARNING, "warning");
                    if (asPhrase) {
                        const phrase = await askMaskedInput(uiCtx, {
                            title: "Import recovery phrase",
                            lines: ["Paste or type all 12 or 24 words.", "The words stay hidden while you enter them."],
                            label: "Recovery phrase",
                            secretName: "recovery phrase",
                            maxLength: 1024,
                        });
                        if (phrase === undefined || !phrase.trim()) return;
                        const label = (await uiCtx.ui.input("Label (optional)", ""))?.trim();
                        if (label === undefined) return;
                        if (
                            !(await requestPermission(uiCtx, {
                                title: "Import recovery phrase",
                                description:
                                    "Adds the phrase's first account and makes it the signing account. Existing accounts are kept.",
                                details: `${MAINNET_WARNING}\nThe phrase gets its own encrypted keystore. It is never stored in plain text, logged, or sent to the model.`,
                            }))
                        )
                            return;
                        const entry = await storeWithPassword.importPhrase(phrase, { label });
                        footerRefresh();
                        uiCtx.ui.notify(
                            `Imported ${short(entry.address)} (${entry.label}). It is now the signing account; the wallet server picks it up within seconds (restart Pi if the footer stays stale).`,
                            "info",
                        );
                    } else {
                        const key = await askMaskedInput(uiCtx, {
                            title: "Import private key",
                            lines: [
                                "Paste or type the 0x-prefixed private key.",
                                "The key stays hidden while you enter it.",
                            ],
                            label: "Private key",
                            secretName: "private key",
                            maxLength: 128,
                        });
                        if (key === undefined || !key.trim()) return;
                        const label = (await uiCtx.ui.input("Label (optional)", ""))?.trim();
                        if (label === undefined) return;
                        if (
                            !(await requestPermission(uiCtx, {
                                title: "Import private key",
                                description:
                                    "The key is encrypted under your wallet password; this address becomes the signing account.",
                                details:
                                    "A private key gives a public account only; shielded 0zk wallets need a recovery phrase.\nThe key is never stored in plain text, never logged, and never sent to the model.",
                            }))
                        )
                            return;
                        const entry = await storeWithPassword.importKey(key, { label });
                        footerRefresh();
                        uiCtx.ui.notify(
                            `Imported ${short(entry.address)} (${entry.label}). It is now the signing account; the wallet server picks it up within seconds (restart Pi if the footer stays stale).`,
                            "info",
                        );
                    }
                    return;
                }

                if (action === 3) {
                    const exportAction = await pick(uiCtx, "What do you want to export?", [
                        "Export recovery phrase",
                        "Export private key",
                    ]);
                    if (exportAction === undefined) return;

                    if (exportAction === 0) {
                        const phraseAccounts = store
                            .list()
                            .filter(
                                (account, index, accounts) =>
                                    account.source === "phrase" ||
                                    (account.source === "hd" &&
                                        accounts.findIndex((candidate) => candidate.source === "hd") === index),
                            );
                        if (!phraseAccounts.length) {
                            uiCtx.ui.notify("There is no recovery-phrase keystore to export.", "warning");
                            return;
                        }
                        const phraseChoice =
                            phraseAccounts.length === 1
                                ? 0
                                : await pick(
                                      uiCtx,
                                      "Export the recovery phrase for which wallet?",
                                      phraseAccounts.map((account) => `${short(account.address)} · ${account.label}`),
                                  );
                        if (phraseChoice === undefined) return;
                        const target = phraseAccounts[phraseChoice]!;
                        if (
                            !(await requestPermission(uiCtx, {
                                title: "Reveal recovery phrase?",
                                description: "Anyone with this phrase can control every account derived from it.",
                                details: `Wallet: ${target.label} (${target.address})\nThe phrase will be shown only in this TUI. Make sure nobody can see your screen.`,
                            }))
                        )
                            return;
                        const withPassword = await storeWithUserPassword(uiCtx, config, "Export recovery phrase");
                        if (!withPassword) return;
                        const phrase = await withPassword.recoveryPhrase(target.address);
                        await revealSecret(
                            uiCtx,
                            "Recovery phrase",
                            phrase,
                            "Keep this phrase secret. Anyone who has it can spend your funds.",
                        );
                        return;
                    }

                    const accounts = store.list();
                    if (!accounts.length) {
                        uiCtx.ui.notify("There are no accounts with a private key to export.", "warning");
                        return;
                    }
                    const choice = await pick(uiCtx, "Export the private key for which account?", listLines());
                    if (choice === undefined) return;
                    const target = accounts[choice]!;
                    if (
                        !(await requestPermission(uiCtx, {
                            title: "Reveal private key?",
                            description: "Anyone with this key can control this account.",
                            details: `Account: ${target.label} (${target.address})\nThe key will be shown only in this TUI. Make sure nobody can see your screen.`,
                        }))
                    )
                        return;
                    const withPassword = await storeWithUserPassword(
                        uiCtx,
                        config,
                        `Export the private key for ${target.label}`,
                    );
                    if (!withPassword) return;
                    const privateKey = await withPassword.privateKeyFor(target.address);
                    await revealSecret(
                        uiCtx,
                        `Private key · ${target.label}`,
                        privateKey,
                        "Keep this key secret. Anyone who has it can spend this account's funds.",
                    );
                    return;
                }

                if (action === 4) {
                    const accounts = store.list();
                    if (accounts.length <= 1) {
                        uiCtx.ui.notify("There is only one account, already selected for signing.", "info");
                        return;
                    }
                    const choice = await pick(uiCtx, "Which account should sign?", listLines());
                    if (choice === undefined) return;
                    const target = accounts[choice]!;
                    if (target.selected) {
                        uiCtx.ui.notify(`${target.label} already signs.`, "info");
                        return;
                    }
                    if (
                        !(await requestPermission(uiCtx, {
                            title: "Switch the signing account",
                            description: "Changes which address signs payments and messages.",
                            details: `From: ${store.selected()?.label ?? "unknown"}\nTo: ${target.label} (${target.address})\nRestart Pi so the wallet server signs with it.`,
                        }))
                    )
                        return;
                    const selected = store.select(target.address);
                    footerRefresh();
                    uiCtx.ui.notify(
                        `Signing account is now ${selected.label} (${short(selected.address)}). The wallet server picks it up within seconds (restart Pi if the footer stays stale).`,
                        "info",
                    );
                    return;
                }

                if (action === 5) {
                    const accounts = store.list().filter((account) => !account.selected);
                    if (!accounts.length) {
                        uiCtx.ui.notify("Nothing to remove: the selected account is the only one.", "info");
                        return;
                    }
                    const removableLines = accounts.map(
                        (account) =>
                            `${short(account.address)} · ${account.label} · ` +
                            (account.source === "hd"
                                ? `recovery phrase #${account.index ?? 0}`
                                : account.source === "phrase"
                                  ? "imported recovery phrase"
                                  : "imported key"),
                    );
                    const choice = await pick(uiCtx, "Remove which account? (Esc cancels)", removableLines);
                    if (choice === undefined) return;
                    const target = accounts[choice]!;
                    if (
                        !(await requestPermission(uiCtx, {
                            title: "Remove this account?",
                            description: "The address stops being offered for signing. On-chain funds are NOT touched.",
                            details: `Account: ${target.label} (${target.address})\nAn imported key or phrase file is deleted; a primary recovery-phrase account stays derivable from the primary phrase.`,
                        }))
                    )
                        return;
                    const removed = store.remove(target.address);
                    footerRefresh();
                    uiCtx.ui.notify(`Removed ${removed.label} (${short(removed.address)}).`, "info");
                    return;
                }

                // action === 6: live balances from the wallet MCP server (the old
                // /wallet command, folded in here so one command owns the wallet).
                const source = statusSource();
                if (!source) {
                    uiCtx.ui.notify(
                        "No wallet status source is registered, so live balances are unavailable. " +
                            "With `make demo` the Pi-managed wallet registers over its private connection on " +
                            "every platform; a standalone `pi-wallet mcp` registers only on Linux. Wallet tools " +
                            "still work — ask for wallet_status.",
                        "warning",
                    );
                    return;
                }
                try {
                    const details = await fetchWalletSnapshot(source, "details", AbortSignal.timeout(20_000));
                    const mainnet = details.account ? isMainnetChain(details.account.chainId) : false;
                    const lines = details.account
                        ? [
                              `Public wallet on ${details.account.network} (chain ${details.account.chainId})${mainnet ? " — MAINNET" : ""}`,
                              ...(mainnet ? [MAINNET_WARNING] : []),
                              details.account.address,
                              ...details.public.map((balance) => `${balance.amount ?? "—"} ${balance.symbol}`),
                          ]
                        : ["Public wallet unavailable"];
                    if (details.shielded) {
                        const { chainId, state, balances } = details.shielded;
                        lines.push(
                            "",
                            `Shielded spendable balances (chain ${chainId})`,
                            ...(state === "ready"
                                ? balances.map((balance) => `${balance.amount ?? "—"} ${balance.symbol}`)
                                : [state]),
                        );
                    }
                    lines.push("", `Checked ${new Date(details.checkedAt).toLocaleTimeString()}`);
                    uiCtx.ui.notify(lines.join("\n"), "info");
                } catch {
                    uiCtx.ui.notify("Could not refresh wallet details. Is the wallet server still running?", "warning");
                }
                return;
            } catch (error) {
                uiCtx.ui.notify(
                    `Wallets unavailable: ${error instanceof Error ? error.message : String(error)}`,
                    "error",
                );
            }
        },
    });
}
