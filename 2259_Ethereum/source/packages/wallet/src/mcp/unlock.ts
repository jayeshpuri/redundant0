/**
 * The wallet password at signing time.
 *
 * The password is chosen by the user at setup (`make demo`, `pi-wallet`,
 * /wallets): it is never generated and never written to disk. The wallet
 * server therefore starts locked: it knows the signing ADDRESS (public, in
 * wallets.json) but holds no key. Every signature asks the human for the
 * password in Pi's masked prompt (through the token-protected approval
 * bridge); the key is decrypted for that one signature and then dropped.
 * The model never sees the prompt or the password, and no tool takes it.
 *
 * Headless test runs may opt in to WALLET_PASSWORD_FILE (0600) instead;
 * `make demo` never sets it.
 */
import { existsSync, readFileSync } from "node:fs";

import { approvalBridgeFile, type ApprovalBridgeInfo } from "../bridge.ts";
import { AccountStore, AccountsError, accountPaths, isWrongPassword } from "./agent/accounts.ts";
import type { WalletMcpConfig } from "./config.ts";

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

/**
 * Ask in Pi through the approval bridge (POST /password). Fails closed: no
 * bridge, a broken bridge or a timeout all mean nothing is signed.
 */
export async function askPasswordViaPi(request: PasswordRequest): Promise<string | undefined> {
    const file = approvalBridgeFile();
    if (!existsSync(file)) {
        throw new WalletLockedError(
            "no_prompt",
            "Pi is not running its approval bridge, so nobody can type the wallet password. Nothing was signed.",
        );
    }
    let bridge: ApprovalBridgeInfo;
    try {
        bridge = JSON.parse(readFileSync(file, "utf8")) as ApprovalBridgeInfo;
        if (!bridge.url || !bridge.token) throw new Error("missing url/token");
    } catch (error) {
        throw new WalletLockedError(
            "no_prompt",
            `Pi approval bridge is unreadable: ${error instanceof Error ? error.message : String(error)}`,
        );
    }
    let response: Response;
    try {
        response = await fetch(`${bridge.url}/password`, {
            method: "POST",
            headers: { authorization: `Bearer ${bridge.token}`, "content-type": "application/json" },
            body: JSON.stringify({
                title: printable(request.title, 80),
                lines: request.lines.slice(0, MAX_LINES).map((line) => printable(line, 300)),
                ...(request.error ? { error: printable(request.error, 200) } : {}),
            }),
            signal: AbortSignal.timeout(request.timeoutMs),
        });
    } catch (error) {
        throw new WalletLockedError(
            "no_prompt",
            `Pi password prompt failed: ${error instanceof Error ? error.message : String(error)}`,
        );
    }
    if (!response.ok) {
        throw new WalletLockedError("no_prompt", `Pi password prompt returned ${response.status}`);
    }
    const body = (await response.json().catch(() => ({}))) as { password?: unknown; cancelled?: unknown };
    if (body.cancelled === true) return undefined;
    if (typeof body.password !== "string")
        throw new WalletLockedError("no_prompt", "Pi password prompt returned no answer");
    return body.password;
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
