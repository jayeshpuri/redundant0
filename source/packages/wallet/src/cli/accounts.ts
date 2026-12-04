/**
 * Public 0x accounts from the terminal: list, create, select, and import a
 * recovery phrase or a private key. Secrets come from hidden terminal input or
 * a 0600 file, never from argv (shell history) and never through Pi or MCP.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { connect } from "node:net";

import { loadConfig } from "../mcp/config.ts";
import {
    AccountStore,
    AccountsError,
    accountPaths,
    MIN_PASSWORD_LENGTH,
    normalizePhrase,
    normalizePrivateKey,
    verifyWalletPassword,
    type AccountPaths,
} from "../mcp/agent/accounts.ts";
import { isLoopbackHost } from "../shielded/tor.ts";
import { ask, CliError, EXIT, askSecret, option, print, requireTty, type Globals } from "./io.ts";

export interface PublicStore {
    store: AccountStore;
    paths: AccountPaths;
}

let launcherPassword: string | undefined;

const PASSWORD_TIMEOUT_MS = 30_000;

function passwordAddress(addr: string): { host: string; port: number } {
    const at = addr.lastIndexOf(":");
    const host = addr.slice(0, at).replace(/^\[|\]$/g, "");
    const port = Number(addr.slice(at + 1));
    if (at <= 0 || !host || !Number.isInteger(port) || port <= 0 || port > 65_535) {
        throw new CliError(EXIT.usage, `invalid WALLET_PASSWORD_ADDR "${addr}" (use host:port)`);
    }
    if (!isLoopbackHost(host)) {
        throw new CliError(EXIT.usage, "WALLET_PASSWORD_ADDR must be a loopback address");
    }
    return { host, port };
}

/** One-shot request to the launcher: prove the token, then read until EOF. */
function receivePassword(addr: string, token: string): Promise<string> {
    const { host, port } = passwordAddress(addr);
    return new Promise((resolve, reject) => {
        const socket = connect({ host, port });
        let received = "";
        let settled = false;
        const timer = setTimeout(
            () => fail(new Error("timed out waiting for the wallet password")),
            PASSWORD_TIMEOUT_MS,
        );
        const close = () => {
            settled = true;
            clearTimeout(timer);
            socket.destroy();
        };
        const fail = (error: Error) => {
            if (settled) return;
            close();
            reject(new CliError(EXIT.usage, `wallet password handoff failed: ${error.message}`));
        };
        socket.once("connect", () => socket.write(`${token}\n`, "utf8"));
        socket.on("data", (chunk) => {
            received += chunk.toString("utf8");
        });
        socket.once("end", () => {
            if (settled) return;
            close();
            resolve(received.replace(/\r?\n$/, ""));
        });
        socket.once("error", fail);
    });
}

/**
 * The password `make demo` (live.py) asked the user for, handed to this child
 * over a one-shot loopback socket: only a random single-use token is in the
 * environment, never the password itself (not a file, not argv, not an
 * inherited fd). Works on Windows too. Read once; undefined when not set.
 */
export async function readLauncherPassword(env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
    if (launcherPassword !== undefined) return launcherPassword;
    const addr = env.WALLET_PASSWORD_ADDR?.trim();
    const token = env.WALLET_PASSWORD_TOKEN?.trim();
    if (!addr && !token) return undefined;
    if (!addr || !token) {
        throw new CliError(EXIT.usage, "WALLET_PASSWORD_ADDR and WALLET_PASSWORD_TOKEN must be set together.");
    }
    launcherPassword = await receivePassword(addr, token);
    if (!launcherPassword) throw new CliError(EXIT.usage, "No wallet password arrived from the launcher.");
    return launcherPassword;
}

/** Ask for a NEW wallet password twice (hidden). The user chooses it; nothing generates it. */
export async function chooseWalletPassword(): Promise<string> {
    requireTty();
    const password = await askSecret(
        `Choose your wallet password (${MIN_PASSWORD_LENGTH}+ characters; Pi asks for it at every signature): `,
    );
    if (password.length < MIN_PASSWORD_LENGTH) {
        throw new CliError(EXIT.usage, `Wallet password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
    }
    if ((await askSecret("Again: ")) !== password) throw new CliError(EXIT.usage, "Passwords do not match.");
    return password;
}

/**
 * Open the public account store with the user's wallet password, held in
 * memory only. The password is never written to disk: it comes from the
 * explicit WALLET_PASSWORD_FILE opt-in (headless tests), from make demo's
 * loopback socket, from `password`, or from a hidden prompt. With `create` and nothing
 * encrypted yet, the user chooses a new password.
 */
export async function openPublicStore(create: boolean, password?: string): Promise<PublicStore> {
    const config = loadConfig();
    const paths = accountPaths(config);
    if (paths.passwordFile && password === undefined) {
        return { store: new AccountStore(config, paths), paths };
    }
    const memoryPaths = { ...paths, passwordFile: undefined };
    const given = password ?? (await readLauncherPassword());
    if (given !== undefined) {
        if (!(await verifyWalletPassword(config, given, memoryPaths)))
            throw new CliError(EXIT.usage, "Wrong wallet password.");
        return { store: new AccountStore(config, memoryPaths, { password: given }), paths: memoryPaths };
    }
    const probe = new AccountStore(config, memoryPaths);
    const nothingEncrypted = !probe.hasKeystore() && !probe.list().some((account) => account.keystore);
    if (create && nothingEncrypted) {
        return {
            store: new AccountStore(config, memoryPaths, { password: await chooseWalletPassword() }),
            paths: memoryPaths,
        };
    }
    requireTty();
    for (let tries = 0; tries < 3; tries += 1) {
        const typed = await askSecret("Wallet password: ");
        if (await verifyWalletPassword(config, typed, memoryPaths)) {
            return { store: new AccountStore(config, memoryPaths, { password: typed }), paths: memoryPaths };
        }
        process.stderr.write("Wrong password.\n");
    }
    throw new CliError(EXIT.locked, "Wrong wallet password 3 times.");
}

/** Secret from --file (must be 0600) or hidden paste. Never from argv. */
export async function readSecret(args: string[], prompt: string): Promise<string> {
    const file = option(args, "--file");
    if (file) {
        if (!existsSync(file)) throw new CliError(EXIT.usage, `${file} does not exist.`);
        if (process.platform !== "win32") {
            const mode = statSync(file).mode & 0o777;
            if ((mode & 0o077) !== 0) {
                throw new CliError(EXIT.usage, `${file} is group/world-readable (${mode.toString(8)}); chmod 600 it.`);
            }
        }
        return readFileSync(file, "utf8").trim();
    }
    requireTty();
    return askSecret(prompt);
}

/** Pasting a key as an argument would put it in shell history: refuse loudly. */
export function refuseSecretArgs(args: string[]): void {
    for (const arg of args) {
        if (/^(0x)?[0-9a-fA-F]{64}$/.test(arg) || arg.trim().split(/\s+/).length >= 12) {
            throw new CliError(
                EXIT.usage,
                "Do not pass secrets as arguments (they end up in shell history). Run the command without them and paste when asked, or use --file.",
            );
        }
    }
}

function accountsError(error: unknown): never {
    if (error instanceof AccountsError) throw new CliError(EXIT.usage, error.message);
    throw error;
}

export function restartNote(_store: PublicStore): string[] {
    return [
        "Restart Pi (or the wallet MCP server) so it signs with this account; it asks for your wallet password at each signature.",
    ];
}

/** Add a recovery phrase-backed public account. Shared by `import` and `init`. */
export async function importPublicPhrase(
    phrase: string,
    options: { label?: string; replace?: boolean; password?: string },
): Promise<{ address: string; notes: string[] }> {
    const store = await openPublicStore(true, options.password);
    try {
        const entry = await store.store.importPhrase(phrase, options);
        return { address: entry.address, notes: restartNote(store) };
    } catch (error) {
        accountsError(error);
    }
}

export async function importKeyCommand(args: string[], globals: Globals): Promise<number> {
    refuseSecretArgs(args);
    const raw = await readSecret(args, "Paste the private key (input hidden): ");
    let key: string;
    try {
        key = normalizePrivateKey(raw);
    } catch (error) {
        accountsError(error);
    }
    const store = await openPublicStore(true);
    try {
        const entry = await store.store.importKey(key, { label: option(args, "--label") });
        print(
            {
                ok: true,
                imported: entry.address,
                label: entry.label,
                selected: true,
                note: [
                    "Stored encrypted under your wallet password.",
                    "A private key gives a public account only; shielded 0zk wallets need a recovery phrase.",
                    ...restartNote(store),
                ].join(" "),
            },
            globals.json,
        );
        return EXIT.ok;
    } catch (error) {
        accountsError(error);
    }
}

export async function accountsCommand(args: string[], globals: Globals): Promise<number> {
    const [sub = "list", ...rest] = args;
    switch (sub) {
        case "list": {
            const { store } = await openPublicStore(false).catch(() => ({ store: new AccountStore(loadConfig()) }));
            const accounts = store.list();
            if (!accounts.length) {
                print(
                    globals.json
                        ? { accounts: [] }
                        : "No public accounts yet. Create one: pi-wallet init, or import: pi-wallet import / pi-wallet import-key",
                    globals.json,
                );
                return EXIT.ok;
            }
            print(
                globals.json
                    ? { accounts }
                    : accounts
                          .map(
                              (account) =>
                                  `${account.selected ? "*" : " "} ${account.address}  ${account.label}  (${
                                      account.source === "hd"
                                          ? `recovery phrase #${account.index ?? 0}`
                                          : account.source === "phrase"
                                            ? "imported recovery phrase"
                                            : "imported key"
                                  })`,
                          )
                          .join("\n"),
                globals.json,
            );
            return EXIT.ok;
        }
        case "create": {
            const store = await openPublicStore(true);
            try {
                const entry = await store.store.create(option(rest, "--label") ?? "");
                print(
                    {
                        ok: true,
                        created: entry.address,
                        label: entry.label,
                        note: "Select it with: pi-wallet accounts select " + entry.address,
                    },
                    globals.json,
                );
                return EXIT.ok;
            } catch (error) {
                accountsError(error);
            }
            break;
        }
        case "select": {
            const address = rest[0];
            if (!address) throw new CliError(EXIT.usage, "Usage: pi-wallet accounts select <0x...>");
            const { store } = await openPublicStore(false).catch(() => ({ store: new AccountStore(loadConfig()) }));
            try {
                const entry = store.select(address);
                print(
                    {
                        ok: true,
                        selected: entry.address,
                        label: entry.label,
                        note: "Restart Pi so the wallet server signs with it.",
                    },
                    globals.json,
                );
                return EXIT.ok;
            } catch (error) {
                if (error instanceof Error && /invalid address/i.test(error.message)) {
                    throw new CliError(EXIT.usage, `${address} is not a valid 0x address.`);
                }
                accountsError(error);
            }
            break;
        }
        case "remove": {
            const address = rest[0];
            if (!address) throw new CliError(EXIT.usage, "Usage: pi-wallet accounts remove <0x...>");
            const { store } = await openPublicStore(false).catch(() => ({ store: new AccountStore(loadConfig()) }));
            const entry = store.list().find((account) => account.address.toLowerCase() === address.toLowerCase());
            if (!entry) throw new CliError(EXIT.usage, `${address} is not one of this wallet's accounts.`);
            if (entry.selected)
                throw new CliError(
                    EXIT.usage,
                    `${entry.label} is the selected signing account; select another account first.`,
                );
            // An imported key's encrypted file is deleted: require a typed confirm,
            // like `export mnemonic` does for equally irreversible actions.
            const typed = await ask(`Type 'remove' to stop offering ${entry.label} (${entry.address}): `);
            if (typed !== "remove") throw new CliError(EXIT.declined, "Confirmation did not match; nothing changed.");
            const removed = store.remove(address);
            print(
                { ok: true, removed: removed.address, label: removed.label, note: "On-chain funds are unaffected." },
                globals.json,
            );
            return EXIT.ok;
        }
        case "import-phrase":
            return importPhraseCommand([...rest, "--public"], globals);
        case "import-key":
            return importKeyCommand(rest, globals);
        default:
            throw new CliError(EXIT.usage, `Unknown accounts command "${sub}". Run: pi-wallet help accounts`);
    }
}

/**
 * `pi-wallet import`: one recovery phrase for the public account and/or the
 * shielded signer. `importShielded` is injected so this module does not open
 * the shielded runtime itself.
 */
export async function importPhraseCommand(
    args: string[],
    globals: Globals,
    importShielded?: (phrase: string) => Promise<Record<string, unknown>>,
): Promise<number> {
    refuseSecretArgs(args);
    const publicOnly = args.includes("--public");
    const shieldedOnly = args.includes("--shielded");
    if (publicOnly && shieldedOnly) throw new CliError(EXIT.usage, "Use --public or --shielded, not both.");
    const raw = await readSecret(args, "Paste your recovery phrase (input hidden): ");
    let phrase: string;
    try {
        phrase = normalizePhrase(raw);
    } catch (error) {
        accountsError(error);
    }

    const result: Record<string, unknown> = { ok: true };
    let failed = false;
    if (!shieldedOnly) {
        try {
            const imported = await importPublicPhrase(phrase, {
                label: option(args, "--label"),
                replace: args.includes("--replace"),
            });
            result.public = { address: imported.address, selected: true };
            result.note = imported.notes.join(" ");
        } catch (error) {
            failed = true;
            result.public = { error: error instanceof Error ? error.message : String(error) };
        }
    }
    if (!publicOnly) {
        if (!importShielded) throw new CliError(EXIT.error, "shielded import is not available here");
        try {
            result.shielded = await importShielded(phrase);
        } catch (error) {
            failed = true;
            const message = error instanceof Error ? error.message : String(error);
            result.shielded = {
                error: /already initialised/.test(message)
                    ? "A shielded wallet already exists in this signer directory. Use --dir <new dir> or --public to import only the public account."
                    : message,
            };
        }
    }
    if (failed) result.ok = false;
    print(result, globals.json);
    return failed ? EXIT.error : EXIT.ok;
}
