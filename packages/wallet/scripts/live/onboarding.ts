/**
 * The wallet question `make demo` asks before Pi opens (wallet.ts runs it on
 * an interactive terminal):
 *
 * - no wallet yet: create a new one (a new recovery phrase), or import your
 *   own recovery phrase;
 * - a wallet already: continue with the signing account (Enter), switch the
 *   signing account, create another account from the same phrase, or import a
 *   different wallet (the old encrypted keystore and shielded data are kept
 *   as backups in the wallet directory, never deleted).
 *
 * The recovery phrase is read with hidden input and never echoed, logged or
 * written in plain text. The prompter is injected so the tests drive every
 * path offline.
 */
import { existsSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { HDNodeWallet } from "ethers";

import { AccountsError, normalizePhrase, type AccountEntry, type AccountStore } from "../../src/mcp/agent/accounts.ts";

/** The account the x402 sellers are paid to (x402.ts creates it and re-exports this). */
export const MERCHANT_LABEL = "x402 merchant";

export interface Prompter {
    say(line: string): void;
    /** One line of visible input, trimmed; "" means Enter. */
    ask(question: string): Promise<string>;
    /** One line of hidden input. */
    askSecret(question: string): Promise<string>;
}

export interface OnboardInput {
    store: AccountStore;
    walletDir: string;
    signerDir: string;
    io: Prompter;
    now?: () => number;
}

export interface OnboardOutcome {
    /** A new recovery phrase was generated. */
    created: boolean;
    /** The user's own recovery phrase was imported. */
    imported: boolean;
    /** An earlier wallet was moved aside (encrypted keystore and signer data). */
    replaced: boolean;
}

const NOTHING: OnboardOutcome = { created: false, imported: false, replaced: false };

function short(address: string): string {
    return `${address.slice(0, 8)}…${address.slice(-4)}`;
}

/** The recovery phrase's first account (HD index 0): the wallet's identity and its shielded 0x. */
export function hdMain(store: AccountStore): AccountEntry | undefined {
    return store.list().find((account) => account.source === "hd" && (account.index ?? 0) === 0);
}

/** The pid holding `dir`/wallet.lock (Pi's wallet server or pi-wallet), if it is still alive. */
export function lockHolder(dir: string): number | undefined {
    const file = join(dir, "wallet.lock");
    if (!existsSync(file)) return undefined;
    try {
        const pid = (JSON.parse(readFileSync(file, "utf8")) as { pid?: unknown }).pid;
        if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0 || pid === process.pid) return undefined;
        process.kill(pid, 0);
        return pid;
    } catch (error) {
        // EPERM: alive but owned by someone else. Anything else: no live holder.
        return (error as NodeJS.ErrnoException).code === "EPERM" ? -1 : undefined;
    }
}

/** Renames `path` to `path.replaced-<stamp>`; returns the new name, or undefined when there was nothing. */
export function moveAside(path: string, stamp: number): string | undefined {
    if (!existsSync(path)) return undefined;
    const target = `${path}.replaced-${stamp}`;
    renameSync(path, target);
    return target;
}

/** Numbered menu; Enter takes `fallback`. Gives up after five invalid answers. */
async function choose(io: Prompter, question: string, options: string[], fallback = 0): Promise<number> {
    options.forEach((option, index) => io.say(`  ${index + 1}) ${option}`));
    for (let tries = 0; tries < 5; tries += 1) {
        const answer = await io.ask(`${question} [${fallback + 1}]: `);
        if (!answer) return fallback;
        const choice = Number(answer);
        if (Number.isInteger(choice) && choice >= 1 && choice <= options.length) return choice - 1;
        io.say(`  Type a number from 1 to ${options.length}, or press Enter for ${fallback + 1}.`);
    }
    throw new Error("no valid choice after five tries; nothing was changed");
}

/** A valid recovery phrase (hidden input), confirmed by the address it opens. Undefined = gave up. */
async function askPhrase(io: Prompter): Promise<string | undefined> {
    for (let tries = 0; tries < 3; tries += 1) {
        const raw = await io.askSecret("Recovery phrase (12 or 24 words, hidden; Enter when done): ");
        if (!raw.trim()) return undefined;
        let phrase: string;
        try {
            phrase = normalizePhrase(raw);
        } catch (error) {
            io.say(`  ${error instanceof AccountsError ? error.message : "That is not a valid recovery phrase."}`);
            continue;
        }
        const address = HDNodeWallet.fromPhrase(phrase, undefined, "m/44'/60'/0'/0/0").address;
        const answer = (await io.ask(`  This phrase opens ${address}. Use it? [Y/n]: `)).toLowerCase();
        if (!answer || answer === "y" || answer === "yes") return phrase;
    }
    return undefined;
}

async function firstRun(input: OnboardInput): Promise<OnboardOutcome> {
    const { store, io } = input;
    io.say("");
    io.say(`No wallet yet in ${input.walletDir}. How do you want to start?`);
    const choice = await choose(io, "Choose", [
        "Create a new wallet (a new recovery phrase is generated for you)",
        "Import an existing wallet (your recovery phrase)",
    ]);
    if (choice === 1) {
        const phrase = await askPhrase(io);
        if (phrase) {
            const entry = await store.importPhrase(phrase, { label: "main" });
            io.say(`Imported ${entry.address}. It signs from now on.`);
            return { ...NOTHING, imported: true };
        }
        io.say("No phrase imported; creating a new wallet instead (Ctrl-C to stop).");
    }
    const entry = await store.create("main");
    store.select(entry.address);
    io.say(`Created ${entry.address}. It signs from now on.`);
    return { ...NOTHING, created: true };
}

async function replaceWallet(input: OnboardInput, main: AccountEntry): Promise<OnboardOutcome> {
    const { store, io, walletDir, signerDir } = input;
    const holder = lockHolder(signerDir);
    if (holder !== undefined) {
        throw new Error(
            `the shielded wallet in ${signerDir} is open in ${holder > 0 ? `pid ${holder}` : "another process"} ` +
                "(Pi or pi-wallet). Quit it, then run make demo again to import a different wallet.",
        );
    }
    io.say("");
    io.say(`This replaces the recovery phrase of ${main.address} (and every account derived from it).`);
    io.say(`Its encrypted keystore and shielded data stay in ${walletDir} as *.replaced-<time> backups.`);
    const typed = await io.ask('Type "replace" to continue (Enter keeps the current wallet): ');
    if (typed !== "replace") {
        io.say(`Kept ${main.address}.`);
        return NOTHING;
    }
    const phrase = await askPhrase(io);
    if (!phrase) {
        io.say(`No phrase entered; kept ${main.address}.`);
        return NOTHING;
    }
    if (HDNodeWallet.fromPhrase(phrase, undefined, "m/44'/60'/0'/0/0").address === main.address) {
        io.say(`That phrase is already this wallet (${main.address}); nothing changed.`);
        return NOTHING;
    }
    const stamp = (input.now ?? Date.now)();
    // importPhrase keeps the old keystore as keystore.json.replaced-<time>.
    const entry = await store.importPhrase(phrase, { label: "main", replace: true });
    // Preserve a plaintext recovery file only when upgrading an older setup.
    // New versions never create one, and deleting an existing secret without
    // explicit user action could destroy the only backup.
    const moved = [moveAside(signerDir, stamp), moveAside(join(walletDir, "RECOVERY-PHRASE.txt"), stamp)].filter(
        Boolean,
    );
    io.say(`Imported ${entry.address}. It signs from now on.`);
    for (const path of moved) io.say(`  kept the old wallet's data in ${path}`);
    return { created: false, imported: true, replaced: true };
}

async function existing(input: OnboardInput, main: AccountEntry): Promise<OnboardOutcome> {
    const { store, io } = input;
    const accounts = store.list();
    const signing = accounts.find((account) => account.selected) ?? { ...main, selected: true };
    io.say("");
    io.say(`Your wallet (${input.walletDir}):`);
    for (const account of accounts) {
        const kind =
            account.source === "hd"
                ? `recovery phrase #${account.index ?? 0}`
                : account.source === "phrase"
                  ? "imported recovery phrase"
                  : "imported key";
        const note = account.label === MERCHANT_LABEL ? ", paid by the x402 demo APIs" : "";
        io.say(`  ${account.selected ? "*" : " "} ${account.label.padEnd(16)} ${account.address}  (${kind}${note})`);
    }
    // The merchant is the x402 payee; signing with it would pay itself.
    const switchable = accounts.filter((account) => account.label !== MERCHANT_LABEL);
    const actions: Array<{ label: string; run: () => Promise<OnboardOutcome> }> = [
        { label: `Continue with ${signing.label} (${short(signing.address)})`, run: async () => NOTHING },
    ];
    if (switchable.length > 1) {
        actions.push({
            label: "Switch the signing account",
            run: async () => {
                io.say("");
                const index = await choose(
                    io,
                    "Which account should sign",
                    switchable.map(
                        (account) => `${account.label} (${account.address})${account.selected ? " - signing now" : ""}`,
                    ),
                    Math.max(
                        0,
                        switchable.findIndex((account) => account.selected),
                    ),
                );
                const target = switchable[index]!;
                store.select(target.address);
                io.say(`${target.label} (${target.address}) signs from now on.`);
                return NOTHING;
            },
        });
    }
    actions.push({
        label: "Create another account from your recovery phrase",
        run: async () => {
            const label = await io.ask("Label for the new account (Enter for a default): ");
            const entry = await store.create(label);
            io.say(`Created ${entry.label} (${entry.address}).`);
            const answer = (await io.ask(`Sign with ${entry.label} from now on? [y/N]: `)).toLowerCase();
            if (answer === "y" || answer === "yes") {
                store.select(entry.address);
                io.say(`${entry.label} signs from now on.`);
            }
            return NOTHING;
        },
    });
    actions.push({
        label: "Import a different wallet (replaces this recovery phrase; the old one is kept as a backup)",
        run: () => replaceWallet(input, main),
    });
    io.say("");
    const choice = await choose(
        io,
        "Choose (Enter continues)",
        actions.map((action) => action.label),
    );
    return actions[choice]!.run();
}

/** Asks the wallet question; see the module comment. */
export async function onboard(input: OnboardInput): Promise<OnboardOutcome> {
    const main = hdMain(input.store);
    return main ? existing(input, main) : firstRun(input);
}

/**
 * The shielded wallet in the signer directory belongs to `owner`, not the
 * wallet's current phrase (e.g. a phrase imported in Pi's /wallets menu).
 * Asks to move it aside so wallet.ts can set the shielded wallet up for
 * `current`. True = moved.
 */
export async function confirmShieldedReplace(
    io: Prompter,
    signerDir: string,
    owner: string,
    current: string,
    stamp: number,
): Promise<boolean> {
    io.say("");
    io.say(`The shielded wallet in ${signerDir} belongs to ${owner}, but your wallet is now ${current}.`);
    const holder = lockHolder(signerDir);
    if (holder !== undefined) {
        io.say(
            `It is open in ${holder > 0 ? `pid ${holder}` : "another process"} (Pi or pi-wallet); quit it and run make demo again.`,
        );
        return false;
    }
    const answer = (
        await io.ask(`Keep the old one as a backup and set up the shielded wallet for ${short(current)}? [y/N]: `)
    ).toLowerCase();
    if (answer !== "y" && answer !== "yes") return false;
    const moved = moveAside(signerDir, stamp);
    if (moved) io.say(`  kept the old shielded data in ${moved}`);
    return true;
}
