/**
 * Public 0x accounts from the terminal: list, create, select, and import a
 * recovery phrase or a private key. Secrets come from hidden terminal input or
 * a 0600 file, never from argv (shell history) and never through Pi or MCP.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { loadConfig } from "../mcp/config.ts";
import {
  AccountStore,
  AccountsError,
  accountPaths,
  normalizePhrase,
  normalizePrivateKey,
  type AccountPaths,
} from "../mcp/agent/accounts.ts";
import { ask, CliError, EXIT, askSecret, option, print, requireTty, type Globals } from "./io.ts";

export interface PublicStore {
  store: AccountStore;
  paths: AccountPaths & { passwordFile: string };
  /** Set when this run created the password file; the MCP server needs to be told. */
  createdPasswordFile: boolean;
}

/**
 * Open the public account store. Without WALLET_PASSWORD_FILE the password
 * lives in <walletDir>/password; `create` asks for a new one when missing.
 */
export async function openPublicStore(create: boolean): Promise<PublicStore> {
  const config = loadConfig();
  const paths = accountPaths(config);
  const passwordFile = paths.passwordFile ?? join(config.walletDir, "password");
  let createdPasswordFile = false;
  if (!existsSync(passwordFile)) {
    if (!create) {
      throw new CliError(
        EXIT.usage,
        `No wallet password file at ${passwordFile}. Run \`pi-wallet init\` or \`pi-wallet import\` first ` +
          "(or `source ~/.pi/wallet-sepolia/env.sh` to use the demo wallet).",
      );
    }
    requireTty();
    const password = await askSecret("New wallet password for your public accounts (8+ characters): ");
    if (password.length < 8) throw new CliError(EXIT.usage, "Wallet password must be at least 8 characters.");
    if ((await askSecret("Again: ")) !== password) throw new CliError(EXIT.usage, "Passwords do not match.");
    mkdirSync(dirname(passwordFile), { recursive: true, mode: 0o700 });
    writeFileSync(passwordFile, `${password}\n`, { mode: 0o600, flag: "wx" });
    createdPasswordFile = true;
  }
  return {
    store: new AccountStore(config, { ...paths, passwordFile }),
    paths: { ...paths, passwordFile },
    createdPasswordFile,
  };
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

export function restartNote(store: PublicStore): string[] {
  return [
    ...(store.createdPasswordFile
      ? [`Saved the wallet password to ${store.paths.passwordFile} (0600). Set WALLET_PASSWORD_FILE to this path for the wallet MCP server.`]
      : []),
    "Restart Pi (or the wallet MCP server) so it signs with this account.",
  ];
}

/** Put a recovery phrase into the public keystore. Shared by `import` and `init`. */
export async function importPublicPhrase(
  phrase: string,
  options: { label?: string; replace?: boolean },
): Promise<{ address: string; notes: string[] }> {
  const store = await openPublicStore(true);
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
                    account.source === "hd" ? `recovery phrase #${account.index ?? 0}` : "imported key"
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
        print({ ok: true, created: entry.address, label: entry.label, note: "Select it with: pi-wallet accounts select " + entry.address }, globals.json);
        return EXIT.ok;
      } catch (error) {
        accountsError(error);
      }
    }
    case "select": {
      const address = rest[0];
      if (!address) throw new CliError(EXIT.usage, "Usage: pi-wallet accounts select <0x...>");
      const { store } = await openPublicStore(false).catch(() => ({ store: new AccountStore(loadConfig()) }));
      try {
        const entry = store.select(address);
        print({ ok: true, selected: entry.address, label: entry.label, note: "Restart Pi so the wallet server signs with it." }, globals.json);
        return EXIT.ok;
      } catch (error) {
        if (error instanceof Error && /invalid address/i.test(error.message)) {
          throw new CliError(EXIT.usage, `${address} is not a valid 0x address.`);
        }
        accountsError(error);
      }
    }
    case "remove": {
      const address = rest[0];
      if (!address) throw new CliError(EXIT.usage, "Usage: pi-wallet accounts remove <0x...>");
      const { store } = await openPublicStore(false).catch(() => ({ store: new AccountStore(loadConfig()) }));
      const entry = store.list().find((account) => account.address.toLowerCase() === address.toLowerCase());
      if (!entry) throw new CliError(EXIT.usage, `${address} is not one of this wallet's accounts.`);
      if (entry.selected) throw new CliError(EXIT.usage, `${entry.label} is the selected signing account; select another account first.`);
      // An imported key's encrypted file is deleted: require a typed confirm,
      // like `export mnemonic` does for equally irreversible actions.
      const typed = await ask(`Type 'remove' to stop offering ${entry.label} (${entry.address}): `);
      if (typed !== "remove") throw new CliError(EXIT.declined, "Confirmation did not match; nothing changed.");
      const removed = store.remove(address);
      print({ ok: true, removed: removed.address, label: removed.label, note: "On-chain funds are unaffected." }, globals.json);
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
