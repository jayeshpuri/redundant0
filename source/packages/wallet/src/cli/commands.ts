import type { Balance } from "../shielded/wallet/backend.ts";
import { checkTransport, socksHandshake } from "../shielded/tor.ts";
import { wakuPeerNotice } from "../shielded/config.ts";
import { saveTorPreference, torSetting } from "../tor-preference.ts";
import { renderCommand, renderHelp } from "../help.ts";
import { accountsCommand, importKeyCommand, importPhraseCommand, importPublicPhrase } from "./accounts.ts";
import { approveDraft } from "./approve.ts";
import { applyPolicySet, policySetSummary } from "./policy-set.ts";
import { networksCommand } from "./networks.ts";
import { CliError, EXIT, ask, askSecret, confirm, option, print, requireTty, type Globals } from "./io.ts";
import { acquireWalletLock } from "./lock.ts";
import { configFor, openRuntime, readDemoPassphrase, requireTransport, unlock, type CliRuntime } from "./runtime.ts";

export async function runCommand(command: string, args: string[], globals: Globals): Promise<number> {
    // `pi-wallet <command> --help` works for every command.
    if (command !== "help" && (args.includes("--help") || args.includes("-h"))) {
        const text = renderCommand(command);
        if (!text) throw new CliError(EXIT.usage, `Unknown command "${command}". Run pi-wallet help.`);
        print(text, false);
        return EXIT.ok;
    }
    switch (command) {
        case "init":
            return init(args, globals);
        case "import":
            return importPhraseCommand(args, globals, (phrase) => importShielded(phrase, globals));
        case "import-key":
            return importKeyCommand(args, globals);
        case "accounts":
            return accountsCommand(args, globals);
        case "networks":
            return networksCommand(args, globals);
        case "status":
            return status(globals);
        case "whoami":
            return whoami(globals);
        case "balance":
            return balance(args, globals);
        case "wrap":
            return wrap(args, globals);
        case "shield":
            return submit("shield", args, globals);
        case "send":
            return submit("private_transfer", args, globals);
        case "unshield":
            return submit("unshield", args, globals);
        case "swap":
            return submit("private_swap", args, globals);
        case "drafts":
            return drafts(args, globals);
        case "policy":
            return policy(args, globals);
        case "audit":
            return audit(args, globals);
        case "inspect":
            return inspect(args, globals);
        case "tor":
            return torCommand(args, globals);
        case "poi":
            return poiStatus(globals);
        case "rescan":
            return rescan(globals);
        case "artifacts":
            return artifacts(args, globals);
        case "restore-guide":
            return restoreGuide(globals);
        case "export":
            return exportSecret(args, globals);
        case "mcp":
            return mcp(globals);
        case "agent":
            return agentTool(args, globals);
        case "help":
            return help(args[0]);
        default:
            throw new CliError(EXIT.usage, `Unknown command "${command}". Run pi-wallet help.`);
    }
}

async function withRuntime<T>(globals: Globals, command: string, fn: (runtime: CliRuntime) => Promise<T>): Promise<T> {
    const runtime = await openRuntime(globals, command);
    try {
        return await fn(runtime);
    } finally {
        // Close LevelDB / Waku before releasing the lock so the next command starts clean.
        await runtime.backend.stop().catch(() => undefined);
        runtime.release();
    }
}

async function init(args: string[], globals: Globals): Promise<number> {
    requireTty();
    if (globals.json) {
        throw new CliError(EXIT.usage, "init cannot use --json; the recovery phrase is TTY-only.");
    }
    const demoPass = readDemoPassphrase();
    return withRuntime(globals, "init", async (runtime) => {
        const pass = demoPass ?? (await askSecret("New passphrase: "));
        if (pass.length < 10) throw new CliError(EXIT.usage, "Passphrase must be at least 10 characters.");
        if (demoPass === undefined) {
            const again = await askSecret("Again: ");
            if (again !== pass) throw new CliError(EXIT.usage, "Passphrases do not match.");
        }
        const { mnemonic, info } = await runtime.signer.createWallet(pass);
        // Same phrase for the public account, so one recovery phrase restores both.
        let publicAccount: unknown = "skipped (--shielded-only)";
        let note: string | undefined;
        if (!args.includes("--shielded-only")) {
            try {
                // One password for both: the public keystore uses the passphrase just chosen.
                const imported = await importPublicPhrase(mnemonic, { label: "main", password: pass });
                publicAccount = imported.address;
                note = imported.notes.join(" ");
            } catch (error) {
                publicAccount = `not created: ${error instanceof Error ? error.message : String(error)}`;
            }
        }
        print(
            {
                ok: true,
                publicAddress: info.publicAddress,
                railgunAddress: info.railgunAddress,
                publicAccount,
                mnemonic,
                warning: "Write the recovery phrase down; it is shown once.",
                ...(note ? { note } : {}),
            },
            globals.json,
        );
        return EXIT.ok;
    });
}

/** Shielded half of `pi-wallet import`; the phrase is already validated. */
async function importShielded(phrase: string, globals: Globals): Promise<Record<string, unknown>> {
    const demoPass = readDemoPassphrase();
    return withRuntime(globals, "import", async (runtime) => {
        const pass = demoPass ?? (await askSecret("New shielded signer passphrase (10+ characters): "));
        if (!demoPass && (await askSecret("Again: ")) !== pass) {
            throw new CliError(EXIT.usage, "Passphrases do not match.");
        }
        const info = await runtime.signer.importWallet(pass, phrase);
        return { publicAddress: info.publicAddress, railgunAddress: info.railgunAddress };
    });
}

async function status(globals: Globals): Promise<number> {
    const cfg = configFor(globals);
    const { Store } = await import("../shielded/store.ts");
    const { Keystore } = await import("../shielded/keystore.ts");
    const store = new Store(cfg.dir);
    const keys = new Keystore(store, cfg.idleLockMs);
    const setting = torSetting();
    let transport: unknown = { ready: false, enabled: false, detail: "Tor is disabled by user preference" };
    if (setting.enabled) {
        try {
            transport = await checkTransport(cfg);
        } catch (error) {
            transport = { ready: false, enabled: true, detail: error instanceof Error ? error.message : String(error) };
        }
    }
    const lock = await readLockInfo(cfg.dir);
    print(
        {
            dir: cfg.dir,
            chainId: cfg.chainId,
            hasWallet: store.getMeta("walletId") !== undefined,
            // Both addresses of this zero-knowledge wallet; neither is secret.
            publicAddress: store.getMeta("publicAddress") ?? null,
            railgunAddress: store.getMeta("railgunAddress") ?? null,
            initialised: keys.isInitialised(),
            lockedBy: lock,
            torPreference: { enabled: setting.enabled, source: setting.source },
            transport,
        },
        globals.json,
    );
    return EXIT.ok;
}

async function whoami(globals: Globals): Promise<number> {
    return withRuntime(globals, "whoami", async (runtime) => {
        await unlock(runtime.signer, runtime.keys);
        const info = runtime.signer.walletInfo()!;
        print(
            {
                publicAddress: info.publicAddress,
                railgunAddress: info.railgunAddress,
                derivation: "public key: m/44'/60'/0'/0/0; private key: Railgun SDK",
                note: "use restore-guide for import steps; never paste the mnemonic into chat",
            },
            globals.json,
        );
        return EXIT.ok;
    });
}

async function balance(args: string[], globals: Globals): Promise<number> {
    return withRuntime(globals, "balance", async (runtime) => {
        await requireTransport(runtime);
        await unlock(runtime.signer, runtime.keys);
        const filter = option(args, "--token")?.toUpperCase();
        const all = await runtime.signer.balances();
        const balances = filter ? all.filter((balance) => balance.symbol === filter) : all;
        if (filter && balances.length === 0) {
            throw new CliError(EXIT.unknown, `No balance entry for token ${filter}.`);
        }
        print(globals.json ? { balances } : renderBalances(balances), globals.json);
        return EXIT.ok;
    });
}

function renderBalances(balances: Balance[]): string {
    const rows = balances.map(
        (b) =>
            `${b.symbol.padEnd(6)} public ${b.public.padEnd(14)} shielded ${b.shielded.padEnd(14)} spendable ${b.spendable.padEnd(14)} clearing ${b.clearing}`,
    );
    return ["token  public         shielded       spendable      clearing", ...rows].join("\n");
}

async function submit(
    action: "shield" | "private_transfer" | "unshield" | "private_swap",
    args: string[],
    globals: Globals,
): Promise<number> {
    const swap = action === "private_swap";
    const token = option(args, swap ? "--from" : "--token");
    const amount = option(args, "--amount");
    const tokenOut = swap ? option(args, "--to") : undefined;
    const slippage = option(args, "--slippage");
    const recipient = swap ? "self" : (option(args, "--to") ?? (action === "shield" ? "self" : undefined));
    if (swap && (!token || !tokenOut || !amount))
        throw new CliError(EXIT.usage, "Provide --from SYM --to SYM --amount N [--slippage PCT].");
    if (!token || !amount) throw new CliError(EXIT.usage, "Provide --token SYM --amount N.");
    if (!recipient) throw new CliError(EXIT.usage, "Provide --to <0x|0zk|ens>.");

    return withRuntime(globals, action, async (runtime) => {
        await requireTransport(runtime);
        await unlock(runtime.signer, runtime.keys);
        const reply = await runtime.signer.submit({
            action,
            token,
            amount,
            recipient,
            chainId: runtime.cfg.chainId,
            ...(swap ? { tokenOut, slippageBps: Math.round(Number(slippage ?? "0.5") * 100) } : {}),
        });
        if (reply.status === "pending_approval") {
            if (globals.json) {
                print(
                    {
                        ...reply,
                        note: `Approve in a TTY with: pi-wallet drafts approve ${reply.id}`,
                    },
                    true,
                );
                return EXIT.ok;
            }
            const approved = await approveDraft(runtime.signer, reply.id!, globals);
            print(approved, false);
            return resultCode(approved.status);
        }
        print(reply, globals.json);
        return resultCode(reply.status);
    });
}

function resultCode(status: string): number {
    switch (status) {
        case "sent":
        case "submitted":
        case "confirmed":
            return EXIT.ok;
        case "denied":
            return EXIT.denied;
        case "declined":
        case "expired":
            return EXIT.declined;
        case "needs_clarification":
            return EXIT.unknown;
        case "failed":
            return EXIT.sendFailed;
        default:
            return EXIT.error;
    }
}

async function drafts(args: string[], globals: Globals): Promise<number> {
    return withRuntime(globals, "drafts", async (runtime) => {
        await unlock(runtime.signer, runtime.keys);
        const sub = args[0] ?? "list";
        if (sub === "list") {
            print(runtime.signer.recentDrafts(Number(option(args, "--limit") ?? 20)), globals.json);
            return EXIT.ok;
        }
        if (sub === "show") {
            const id = args[1];
            if (!id) throw new CliError(EXIT.usage, "drafts show <id>");
            const draft = runtime.signer.describe(id);
            if (!draft) throw new CliError(EXIT.unknown, `Unknown draft ${id}.`);
            print(draft, globals.json);
            return EXIT.ok;
        }
        if (sub === "approve") {
            const id = args[1];
            if (!id) throw new CliError(EXIT.usage, "drafts approve <id>");
            const result = await approveDraft(runtime.signer, id, globals);
            print(result, globals.json);
            return resultCode(result.status);
        }
        if (sub === "decline") {
            const id = args[1];
            if (!id) throw new CliError(EXIT.usage, "drafts decline <id>");
            const result = runtime.signer.decline(id);
            print(result, globals.json);
            return resultCode(result.status);
        }
        throw new CliError(EXIT.usage, "drafts [list|show <id>|approve <id>|decline <id>]");
    });
}

async function policy(args: string[], globals: Globals): Promise<number> {
    return withRuntime(globals, "policy", async (runtime) => {
        await unlock(runtime.signer, runtime.keys);
        const sub = args[0] ?? "show";
        if (sub === "show") {
            print(runtime.signer.getPolicy(), globals.json);
            return EXIT.ok;
        }
        if (sub === "kill") {
            const on = args[1] === "on";
            if (args[1] !== "on" && args[1] !== "off") {
                throw new CliError(EXIT.usage, "policy kill on|off");
            }
            runtime.signer.setKillSwitch(on);
            print({ ok: true, killSwitch: on }, globals.json);
            return EXIT.ok;
        }
        if (sub === "set") {
            const current = runtime.signer.getPolicy();
            const { policy: next, token } = applyPolicySet(current, args);
            requireTty();
            print({ before: policySetSummary(current, token), after: policySetSummary(next, token) }, globals.json);
            if (!(await confirm(token ? `Save policy for ${token}?` : "Save policy?", false))) {
                return EXIT.declined;
            }
            runtime.signer.setPolicy(next);
            print({ ok: true, policy: next }, globals.json);
            return EXIT.ok;
        }
        throw new CliError(EXIT.usage, "policy [show|set|kill on|off]");
    });
}

async function audit(args: string[], globals: Globals): Promise<number> {
    return withRuntime(globals, "audit", async (runtime) => {
        await unlock(runtime.signer, runtime.keys);
        const limit = Number(option(args, "--limit") ?? 20);
        print(runtime.signer.auditTail(limit), globals.json);
        return EXIT.ok;
    });
}

async function inspect(args: string[], globals: Globals): Promise<number> {
    return withRuntime(globals, "inspect", async (runtime) => {
        await unlock(runtime.signer, runtime.keys);
        const id = args[0] === "--last" || !args[0] ? runtime.signer.recentDrafts(1)[0]?.id : args[0];
        if (!id) throw new CliError(EXIT.unknown, "No drafts yet.");
        const draft = runtime.signer.describe(id);
        if (!draft) throw new CliError(EXIT.unknown, `Unknown draft ${id}.`);
        print(
            {
                draft,
                transport: runtime.transport,
                broadcastMode: runtime.backend.broadcastMode,
                selfSign:
                    runtime.backend.broadcastMode === "public_wallet"
                        ? "public 0x pays gas and is linked to the private transaction"
                        : false,
                wakuPeers: wakuPeerNotice(runtime.backend.broadcastMode),
            },
            globals.json,
        );
        return EXIT.ok;
    });
}

async function torCommand(args: string[], globals: Globals): Promise<number> {
    const action = (args[0] ?? "status").toLowerCase();
    if (action === "on" || action === "off") {
        const enabled = action === "on";
        const file = saveTorPreference(enabled);
        const cfg = configFor(globals);
        const proxy = enabled ? await socksHandshake(cfg.torSocks) : undefined;
        print(
            {
                ok: true,
                enabled,
                savedTo: file,
                ...(proxy ? { proxyReachable: proxy.ok, proxyDetail: proxy.detail } : {}),
                shieldedWallet: enabled ? "available after restart when Tor is reachable" : "disabled after restart",
                restartRequired: true,
                next: "Restart Pi and any running pi-wallet MCP process.",
            },
            globals.json,
        );
        return EXIT.ok;
    }
    if (action !== "status") throw new CliError(EXIT.usage, "tor status|on|off");
    const setting = torSetting();
    if (!setting.enabled) {
        print(
            {
                enabled: false,
                source: setting.source,
                preferenceFile: setting.file,
                ...(setting.error ? { preferenceError: setting.error } : {}),
                shieldedWallet: "disabled while Tor is off",
            },
            globals.json,
        );
        return EXIT.ok;
    }
    const cfg = configFor(globals);
    try {
        const status = await checkTransport(cfg);
        print(
            {
                enabled: true,
                source: setting.source,
                preferenceFile: setting.file,
                ...(setting.error ? { preferenceError: setting.error } : {}),
                ...status,
            },
            globals.json,
        );
        return status.ready ? EXIT.ok : EXIT.transport;
    } catch (error) {
        print(
            {
                enabled: true,
                source: setting.source,
                preferenceFile: setting.file,
                ...(setting.error ? { preferenceError: setting.error } : {}),
                ready: false,
                detail: error instanceof Error ? error.message : String(error),
            },
            globals.json,
        );
        return EXIT.transport;
    }
}

async function restoreGuide(globals: Globals): Promise<number> {
    return withRuntime(globals, "restore-guide", async (runtime) => {
        await unlock(runtime.signer, runtime.keys);
        const info = runtime.signer.walletInfo()!;
        print(
            {
                chainId: runtime.cfg.chainId,
                railgunAddress: info.railgunAddress,
                publicAddress: info.publicAddress,
                steps: [
                    "Recover the phrase from your own offline backup; never paste it into chat.",
                    "Import it into Railway wallet (desktop) or Ender; both derive the same Railgun 0zk.",
                    `Confirm the restored 0zk matches: ${info.railgunAddress}`,
                    "Send only test funds until the separate-signer design is in place.",
                    "Full guide: run `pi-wallet help` for import and restore commands.",
                ],
            },
            globals.json,
        );
        return EXIT.ok;
    });
}

async function exportSecret(args: string[], globals: Globals): Promise<number> {
    if (args[0] !== "mnemonic") throw new CliError(EXIT.usage, "export mnemonic");
    if (globals.json) throw new CliError(EXIT.usage, "export mnemonic refuses --json.");
    requireTty();
    return withRuntime(globals, "export", async (runtime) => {
        await unlock(runtime.signer, runtime.keys);
        const info = runtime.signer.walletInfo()!;
        const expected = info.railgunAddress.slice(0, 6);
        const typed = await ask(`Type the first 6 characters of ${info.railgunAddress} to continue: `);
        if (typed !== expected) throw new CliError(EXIT.declined, "Confirmation did not match.");
        const mnemonic = await runtime.signer.exportMnemonic();
        print(mnemonic, false);
        return EXIT.ok;
    });
}

async function mcp(globals: Globals): Promise<number> {
    const cfg = configFor(globals);
    // server.ts reads the env directly; make --dir/--chain effective before import.
    process.env.WALLET_SIGNER_DIR = cfg.dir;
    process.env.WALLET_SIGNER_CHAIN_ID = String(cfg.chainId);
    const release = acquireWalletLock(cfg.dir, "mcp");
    process.once("exit", release);
    await import("../mcp/server.ts");
    return EXIT.ok;
}

/**
 * `pi-wallet agent [tool] [key=value ...]`: run any agent-wallet MCP tool
 * (MetaMask `mm` parity: balance, sign, send, swap, earn, x402, delegation...)
 * from the terminal. It drives the same MCP server the agent uses, with
 * approvals on this terminal (WALLET_APPROVAL_MODE=tty). Values are JSON when
 * they parse (numbers, booleans, objects), otherwise strings.
 */
async function agentTool(args: string[], globals: Globals): Promise<number> {
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
    const server = new URL("../mcp/server.ts", import.meta.url).pathname;
    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [server],
        env: {
            ...(process.env as Record<string, string>),
            WALLET_APPROVAL_MODE: "tty",
            WALLET_SIGNER_ENABLED: process.env.WALLET_SIGNER_ENABLED ?? "0",
        },
        stderr: globals.debug ? "inherit" : "ignore",
    });
    const client = new Client({ name: "pi-wallet-cli", version: "0.1.0" });
    await client.connect(transport);
    try {
        const [tool, ...pairs] = args;
        if (!tool || tool === "list") {
            const { tools } = await client.listTools();
            const agentTools = tools.filter(
                (t) =>
                    t.name.startsWith("wallet_") ||
                    ["prepare_payment", "resolve_recipient", "list_contacts"].includes(t.name),
            );
            print(
                globals.json
                    ? agentTools.map((t) => ({
                          name: t.name,
                          args: Object.keys((t.inputSchema as { properties?: object }).properties ?? {}),
                      }))
                    : agentTools
                          .map(
                              (t) =>
                                  `${t.name.padEnd(30)} ${Object.keys((t.inputSchema as { properties?: object }).properties ?? {}).join(" ")}`,
                          )
                          .join("\n"),
                globals.json,
            );
            return EXIT.ok;
        }
        const input: Record<string, unknown> = {};
        for (const pair of pairs) {
            const at = pair.indexOf("=");
            if (at <= 0) throw new CliError(EXIT.usage, `Expected key=value, got "${pair}".`);
            const key = pair.slice(0, at);
            const raw = pair.slice(at + 1);
            try {
                const parsed = JSON.parse(raw) as unknown;
                // Keep numeric-looking amounts as strings: tools take decimal strings.
                input[key] = typeof parsed === "number" && /amount|value|maxAmount/i.test(key) ? raw : parsed;
            } catch {
                input[key] = raw;
            }
        }
        const response = (await client.callTool({ name: tool, arguments: input })) as {
            content?: Array<{ text?: string }>;
            isError?: boolean;
        };
        const text = response.content?.[0]?.text ?? "{}";
        print(globals.json ? JSON.parse(text) : text, globals.json);
        return response.isError ? EXIT.error : EXIT.ok;
    } finally {
        await client.close().catch(() => undefined);
    }
}

async function readLockInfo(dir: string): Promise<unknown> {
    try {
        const { readFileSync } = await import("node:fs");
        const { join } = await import("node:path");
        return JSON.parse(readFileSync(join(dir, "wallet.lock"), "utf8"));
    } catch {
        return undefined;
    }
}

async function poiStatus(globals: Globals): Promise<number> {
    return withRuntime(globals, "poi", async (runtime) => {
        await requireTransport(runtime);
        await unlock(runtime.signer, runtime.keys);
        const summary = await runtime.signer.poiSummary();
        print(
            {
                broadcastMode: runtime.cfg.broadcastMode,
                ...summary,
                ...(runtime.cfg.broadcastMode === "public_wallet"
                    ? { warning: "Broadcaster not active: private sends are self-signed and linked to your public 0x." }
                    : { wakuPeers: wakuPeerNotice(runtime.cfg.broadcastMode) }),
            },
            globals.json,
        );
        return EXIT.ok;
    });
}

async function rescan(globals: Globals): Promise<number> {
    return withRuntime(globals, "rescan", async (runtime) => {
        await requireTransport(runtime);
        await unlock(runtime.signer, runtime.keys);
        print(
            { ok: true, action: "rescan", status: "started (full UTXO merkletree rescan; this is slow)" },
            globals.json,
        );
        await runtime.signer.rescan();
        print({ ok: true, action: "rescan", status: "done" }, globals.json);
        return EXIT.ok;
    });
}

async function artifacts(args: string[], globals: Globals): Promise<number> {
    const sub = args[0] ?? "fetch";
    if (sub !== "fetch") throw new CliError(EXIT.usage, "Usage: pi-wallet artifacts fetch [--variants 1x2,2x2]");
    const cfg = configFor(globals);
    const { prefetchArtifacts, COMMON_ARTIFACT_VARIANTS } = await import("../shielded/wallet/railgun.ts");
    const variants = (option(args, "--variants") ?? COMMON_ARTIFACT_VARIANTS.join(","))
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean);
    const done = await prefetchArtifacts(cfg.dir, variants, (variant) => {
        if (!globals.json) print(`downloading circuit artifacts ${variant} ...`, false);
    });
    print({ ok: true, action: "artifacts", variants: done, dir: `${cfg.dir}/artifacts` }, globals.json);
    return EXIT.ok;
}

async function wrap(args: string[], globals: Globals): Promise<number> {
    const amount = option(args, "--amount");
    if (!amount) throw new CliError(EXIT.usage, "Provide --amount N (e.g. --amount 0.01).");
    return withRuntime(globals, "wrap", async (runtime) => {
        await requireTransport(runtime);
        await unlock(runtime.signer, runtime.keys);
        const { findToken } = await import("../shielded/tokens.ts");
        const token = findToken(runtime.cfg.chainId, "WETH");
        if (!token) throw new CliError(EXIT.unknown, "WETH is not configured for this chain.");
        const { Contract, HDNodeWallet, JsonRpcProvider, parseEther } = await import("ethers");
        const wei = parseEther(amount);
        const info = runtime.signer.walletInfo()!;
        const provider = new JsonRpcProvider(runtime.cfg.rpcUrls[0]);
        const { getWalletMnemonic } = await import("@railgun-community/wallet");
        const mnemonic = await getWalletMnemonic(runtime.keys.encryptionKeyHex(), info.walletId);
        const pub = HDNodeWallet.fromPhrase(mnemonic, undefined, "m/44'/60'/0'/0/0").connect(provider);
        const weth = new Contract(token.address, ["function deposit() payable"], pub);
        const tx = await weth.deposit({ value: wei });
        print({ ok: true, action: "wrap", amount, txHash: tx.hash, status: "pending" }, globals.json);
        await tx.wait();
        print({ ok: true, action: "wrap", amount, txHash: tx.hash, status: "confirmed" }, globals.json);
        return EXIT.ok;
    });
}

function help(topic?: string): number {
    const { text, known } = renderHelp(topic);
    print(text, false);
    return known ? EXIT.ok : EXIT.usage;
}
