/**
 * The wallet password at signing time.
 *
 * The password is chosen by the user at setup (`make demo`, `pi-wallet`,
 * /wallets): it is never generated and never written to disk. The wallet
 * server therefore starts locked: it knows the signing ADDRESS (public, in
 * wallets.json) but holds no key. Every signature asks the human for the
 * password in Pi's masked prompt (over the wallet child's stdin/stdout);
 * the key is decrypted for that one signature and then dropped.
 * The model never sees the prompt or the password, and no tool takes it.
 *
 * Headless test runs may opt in to WALLET_PASSWORD_FILE (0600) instead;
 * `make demo` never sets it.
 */
import { passwordReplySchema, WALLET_PASSWORD_METHOD } from "../password-channel.ts";
import { AccountStore, AccountsError, accountPaths, isWrongPassword } from "./agent/accounts.ts";
import type { WalletMcpConfig } from "./config.ts";
import { privateWalletConnection } from "./private-channel.ts";

/** Wrong passwords allowed for one signature before it is refused. */
export const PASSWORD_ATTEMPTS = 3;

export interface PasswordRequest {
    /** Prompt title, e.g. "Wallet password". */
    title: string;
    /** What will be signed, one fact per line (shown above the input). */
    lines: string[];
    /** Shown after a wrong attempt. */
    error?: string;
    timeoutMs: number;
}

/** Resolves to the typed password, or undefined when the user cancelled. */
export type PasswordPrompt = (request: PasswordRequest) => Promise<string | undefined>;

/** Decrypts the key of `address` for one signature described by `purpose`. */
export type KeyUnlocker = (address: string, purpose: string[]) => Promise<string>;

export class WalletLockedError extends Error {
    readonly code: "password_cancelled" | "wrong_password" | "no_prompt";

    constructor(code: WalletLockedError["code"], message: string) {
        super(message);
        this.name = "WalletLockedError";
        this.code = code;
    }
}

const MAX_LINES = 10;

function printable(value: string, max: number): string {
    return value.replace(/[\x00-\x1f\x7f]/g, " ").slice(0, max);
}

/** No fallback to HTTP, and no prompt from an MCP client that didn't opt in. */
export async function askPasswordViaPi(request: PasswordRequest): Promise<string | undefined> {
    const connection = privateWalletConnection(WALLET_PASSWORD_METHOD);
    if (!connection) {
        throw new WalletLockedError(
            "no_prompt",
            "No private password connection to Pi. Start the wallet through make demo. Nothing was signed.",
        );
    }
    try {
        const reply = await connection.request(
            {
                method: WALLET_PASSWORD_METHOD,
                params: {
                    title: printable(request.title, 80),
                    lines: request.lines.slice(0, MAX_LINES).map((line) => printable(line, 300)),
                    ...(request.error ? { error: printable(request.error, 200) } : {}),
                },
            },
            passwordReplySchema,
            { timeout: request.timeoutMs },
        );
        return "password" in reply ? reply.password : undefined;
    } catch {
        // Do not include protocol errors: a malformed response may contain the password.
        throw new WalletLockedError("no_prompt", "Pi password prompt failed or timed out. Nothing was signed.");
    }
}

/**
 * Ask for the password and run `attempt` with it. A wrong password (as judged
 * by `wrong`) asks again, up to PASSWORD_ATTEMPTS times; a cancel stops at once.
 */
export async function withPassword<T>(
    prompt: PasswordPrompt,
    request: Omit<PasswordRequest, "error">,
    attempt: (password: string) => Promise<T>,
    wrong: (error: unknown) => boolean = isWrongPassword,
): Promise<T> {
    let error: string | undefined;
    for (let tries = 0; tries < PASSWORD_ATTEMPTS; tries += 1) {
        const password = await prompt({ ...request, ...(error ? { error } : {}) });
        if (password === undefined) {
            throw new WalletLockedError(
                "password_cancelled",
                "The wallet password prompt was cancelled. Nothing was signed.",
            );
        }
        try {
            return await attempt(password);
        } catch (failure) {
            if (!wrong(failure)) throw failure;
            const left = PASSWORD_ATTEMPTS - tries - 1;
            error = `Wrong password. ${left} ${left === 1 ? "try" : "tries"} left.`;
        }
    }
    throw new WalletLockedError(
        "wrong_password",
        `Wrong wallet password ${PASSWORD_ATTEMPTS} times. Nothing was signed.`,
    );
}

/**
 * The NormalWallet's key source. Accounts with no password (the legacy
 * plain 0600 key file) and the explicit WALLET_PASSWORD_FILE opt-in decrypt
 * without asking; every other signature asks the user.
 */
export function keyUnlocker(config: WalletMcpConfig, prompt: PasswordPrompt = askPasswordViaPi): KeyUnlocker {
    return async (address, purpose) => {
        const store = new AccountStore(config);
        const entry = store.list().find((account) => account.address.toLowerCase() === address.toLowerCase());
        if (!entry) throw new AccountsError("unknown_account", `${address} is not one of this wallet's accounts`);
        const plainKeyFile = entry.source === "imported" && !entry.keystore;
        if (plainKeyFile || store.hasPassword()) return store.privateKeyFor(entry.address);
        return withPassword(
            prompt,
            {
                title: "Wallet password",
                lines: [...purpose, `Signing account: ${entry.address} (${entry.label})`],
                timeoutMs: config.approvalTimeoutMs,
            },
            // A fresh store per attempt: the decrypted HD root dies with it.
            (password) => new AccountStore(config, accountPaths(config), { password }).privateKeyFor(entry.address),
        );
    };
}
