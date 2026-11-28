/**
 * Public 0x accounts from the terminal.
 *
 * Every secret - the wallet password, a recovery phrase, a private key -
 * comes from masked terminal input and nowhere else. There is no `--file`
 * ingestion any more: a secret in a file is a secret in a backup, a container
 * layer and an editor's undo history, and it can be read without a human
 * present. Secrets are never accepted as arguments either, because arguments
 * land in shell history and in `ps`.
 */
import { loadConfig } from "../mcp/config.ts";
import { AccountsError } from "../vault/accounts.ts";
import { assertPassword, checkPassword } from "../vault/password.ts";
import { askSecretPrompt, SecretPromptFailed } from "../vault/prompt.ts";
import {
  normalizePhrase,
  normalizePrivateKey,
  VaultService,
} from "../vault/service.ts";
import { VaultError } from "../vault/vault.ts";
import { ask, CliError, EXIT, option, print, requireTty, type Globals } from "./io.ts";

/** One service for the whole CLI, pointed at the configured wallet directory. */
export function openVault(): VaultService {
  return new VaultService({ walletDir: loadConfig().walletDir });
}

const SECRET_TIMEOUT_MS = 5 * 60_000;

/** Pasting a key or a phrase as an argument would put it in shell history. */
export function refuseSecretArgs(args: string[]): void {
  // A phrase is usually pasted unquoted, i.e. as 12+ separate arguments, so
  // count the words across all plain (non-flag) arguments too.
  const words = args
    .filter((arg) => !arg.startsWith("--"))
    .flatMap((arg) => arg.trim().split(/\s+/))
    .filter((word) => /^[a-z]+$/i.test(word));
  if (words.length >= 12) {
    throw new CliError(
      EXIT.usage,
      "Do not pass secrets as arguments (they end up in shell history). Run the command again and paste when asked; the input is hidden.",
    );
  }
  for (const arg of args) {
    if (/^(0x)?[0-9a-fA-F]{64}$/.test(arg) || arg.trim().split(/\s+/).length >= 12) {
      throw new CliError(
        EXIT.usage,
        "Do not pass secrets as arguments (they end up in shell history). Run the command again and paste when asked; the input is hidden.",
      );
    }
  }
  if (args.includes("--file")) {
    throw new CliError(
      EXIT.usage,
      "--file is gone: a secret in a file can be read with no one present. Run the command again and paste when asked; the input is hidden.",
    );
  }
}

/** The wallet password, typed twice when it is a new one. */
export async function askPassword(
  purpose: "create" | "unlock" | "confirm" | "change",
  what: string,
): Promise<string> {
  requireTty();
  const isNew = purpose === "create" || purpose === "change";
  return askSecretPrompt({
    purpose,
    requestId: "cli",
    title: what,
    lines: isNew
      ? [
          "This password encrypts every key in your wallet on this device.",
          "It is NOT your recovery phrase: losing it does not lose your accounts, and knowing it is not enough to restore them elsewhere.",
        ]
      : [],
    timeoutMs: SECRET_TIMEOUT_MS,
    confirm: isNew,
    validate: isNew ? (value) => checkPassword(value) : undefined,
  });
}

export async function askRecoveryPhrase(): Promise<string> {
  requireTty();
  return askSecretPrompt({
    purpose: "recovery_phrase",
    requestId: "cli",
    title: "Paste your recovery phrase",
    lines: ["12, 15, 18, 21 or 24 BIP-39 words. The input is hidden."],
    timeoutMs: SECRET_TIMEOUT_MS,
    validate: (value) => {
      try {
        normalizePhrase(value);
        return { ok: true };
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : "invalid phrase" };
      }
    },
  });
}

export async function askPrivateKey(): Promise<string> {
  requireTty();
  return askSecretPrompt({
    purpose: "private_key",
    requestId: "cli",
    title: "Paste the private key",
    lines: ["64 hex characters, optionally 0x-prefixed. The input is hidden."],
    timeoutMs: SECRET_TIMEOUT_MS,
    validate: (value) => {
      try {
        normalizePrivateKey(value);
        return { ok: true };
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : "invalid key" };
      }
    },
  });
}

/** Turn vault/account/prompt failures into clean CLI exits. */
export function cliError(error: unknown): never {
  if (error instanceof VaultError) {
    const code =
      error.code === "bad_password" || error.code === "locked_out"
        ? EXIT.locked
        : error.code === "no_vault"
          ? EXIT.usage
          : EXIT.usage;
    throw new CliError(code, error.message);
  }
  if (error instanceof AccountsError) throw new CliError(EXIT.usage, error.message);
  if (error instanceof SecretPromptFailed) {
    throw new CliError(error.reason === "timeout" ? EXIT.locked : EXIT.declined, error.message);
  }
  throw error;
}

const RESTART_NOTE =
  "The wallet server picks this up within seconds; restart Pi only if the footer stays stale.";

/**
 * `pi-wallet init`: create a brand new encrypted vault. The recovery phrase is
 * generated locally, encrypted before it is shown, and displayed once.
 */
export async function initCommand(args: string[], globals: Globals): Promise<number> {
  refuseSecretArgs(args);
  requireTty();
  if (globals.json) {
    throw new CliError(EXIT.usage, "init cannot use --json: the recovery phrase is shown on the terminal only.");
  }
  const vault = openVault();
  if (vault.initialised()) {
    throw new CliError(
      EXIT.usage,
      `A wallet vault already exists at ${vault.status().vaultFile}. Use \`pi-wallet password\` to change its password, or \`pi-wallet restore --replace\` to replace it with another recovery phrase.`,
    );
  }
  try {
    const password = await askPassword("create", "Choose a wallet password");
    assertPassword(password);
    const { account, recoveryPhrase } = await vault.createVault(password, {
      label: option(args, "--label"),
    });
    print(
      [
        "",
        "Write these words down and keep them offline. They are shown once.",
        "Anyone who has them controls this wallet. Nobody can recover them for you.",
        "",
        recoveryPhrase,
        "",
        `Public address: ${account.address}`,
        `Vault: ${vault.status().vaultFile} (encrypted, 0600)`,
        "",
        "Your password unlocks the vault on this device. Your recovery phrase restores the wallet anywhere.",
        "You will be asked for the password each time something is signed.",
      ].join("\n"),
      false,
    );
    const typed = await ask("Type 'saved' once you have written the phrase down: ");
    if (typed.trim().toLowerCase() !== "saved") {
      print("Not confirmed. The wallet is created; back the phrase up before you fund it.", false);
    }
    return EXIT.ok;
  } catch (error) {
    cliError(error);
  }
}

/** `pi-wallet restore`: restore a recovery phrase into a new encrypted vault. */
export async function restoreCommand(args: string[], globals: Globals): Promise<number> {
  refuseSecretArgs(args);
  requireTty();
  const vault = openVault();
  const replace = args.includes("--replace");
  if (vault.initialised() && !replace) {
    throw new CliError(
      EXIT.usage,
      `A wallet vault already exists at ${vault.status().vaultFile}. Restoring replaces every account in it; re-run with --replace if that is what you mean.`,
    );
  }
  try {
    const phrase = await askRecoveryPhrase();
    const password = await askPassword("create", "Choose a wallet password for the restored wallet");
    const { account, backup } = await vault.restoreVault(phrase, password, {
      label: option(args, "--label"),
      replace,
    });
    print(
      {
        ok: true,
        restored: account.address,
        label: account.label,
        ...(backup
          ? {
              backup,
              backupNote:
                "The previous vault was kept, still encrypted under its OLD password. Delete it once you are sure you no longer need it.",
            }
          : {}),
        note: [
          "Accounts you had imported as private keys are NOT part of a recovery phrase; import them again with `pi-wallet import-key`.",
          RESTART_NOTE,
        ].join(" "),
      },
      globals.json,
    );
    return EXIT.ok;
  } catch (error) {
    cliError(error);
  }
}

/** `pi-wallet import-key`: add one private key as its own account. */
export async function importKeyCommand(args: string[], globals: Globals): Promise<number> {
  refuseSecretArgs(args);
  requireTty();
  const vault = openVault();
  if (!vault.initialised()) {
    throw new CliError(
      EXIT.usage,
      "Wallet setup required: run `pi-wallet init` or `pi-wallet restore` before importing a key.",
    );
  }
  try {
    const key = await askPrivateKey();
    const password = await askPassword("confirm", "Wallet password (to add this key to your vault)");
    const entry = await vault.importAccount(key, password, { label: option(args, "--label") });
    print(
      {
        ok: true,
        imported: entry.address,
        label: entry.label,
        selected: true,
        note: [
          "Encrypted into your vault and selected for signing.",
          "This account is NOT derived from your recovery phrase: back its key up separately, or it cannot be restored.",
          "A private key gives a public account only; shielded 0zk wallets need a recovery phrase.",
          RESTART_NOTE,
        ].join(" "),
      },
      globals.json,
    );
    return EXIT.ok;
  } catch (error) {
    cliError(error);
  }
}

/** `pi-wallet password`: change the local password; addresses do not change. */
export async function passwordCommand(args: string[], globals: Globals): Promise<number> {
  refuseSecretArgs(args);
  requireTty();
  const vault = openVault();
  if (!vault.initialised()) {
    throw new CliError(EXIT.usage, "Wallet setup required: there is no vault to change the password of.");
  }
  try {
    const current = await askPassword("confirm", "Current wallet password");
    const next = await askPassword("change", "Choose a new wallet password");
    await vault.changePassword(current, next);
    print(
      {
        ok: true,
        note: [
          "The whole vault was re-encrypted. Every address is unchanged and nothing was broadcast.",
          "Your recovery phrase has not changed; it never does.",
        ].join(" "),
      },
      globals.json,
    );
    return EXIT.ok;
  } catch (error) {
    cliError(error);
  }
}

/** `pi-wallet accounts [list|create|select|remove|rebuild]`. */
export async function accountsCommand(args: string[], globals: Globals): Promise<number> {
  const [sub = "list", ...rest] = args;
  const vault = openVault();

  switch (sub) {
    case "list": {
      const accounts = vault.listAccounts();
      if (!accounts.length) {
        print(
          globals.json
            ? { accounts: [], initialised: vault.initialised() }
            : vault.initialised()
              ? "The vault holds no listed accounts. Rebuild the list from the vault: pi-wallet accounts rebuild"
              : "No wallet yet. Create one: pi-wallet init, or restore one: pi-wallet restore",
          globals.json,
        );
        return EXIT.ok;
      }
      print(
        globals.json
          ? { accounts, locked: true }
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
      requireTty();
      if (!vault.initialised()) {
        throw new CliError(EXIT.usage, "Wallet setup required: run `pi-wallet init` first.");
      }
      try {
        const password = await askPassword("confirm", "Wallet password (to derive the next account)");
        const entry = await vault.addAccount(password, { label: option(rest, "--label") });
        print(
          {
            ok: true,
            created: entry.address,
            label: entry.label,
            index: entry.index,
            note: `Derived from your recovery phrase. Select it with: pi-wallet accounts select ${entry.address}`,
          },
          globals.json,
        );
        return EXIT.ok;
      } catch (error) {
        cliError(error);
      }
    }

    case "select": {
      const address = rest[0];
      if (!address) throw new CliError(EXIT.usage, "Usage: pi-wallet accounts select <0x...>");
      try {
        const entry = vault.selectAccount(address);
        print(
          { ok: true, selected: entry.address, label: entry.label, note: RESTART_NOTE },
          globals.json,
        );
        return EXIT.ok;
      } catch (error) {
        if (error instanceof Error && /invalid address/i.test(error.message)) {
          throw new CliError(EXIT.usage, `${address} is not a valid 0x address.`);
        }
        cliError(error);
      }
    }

    case "remove": {
      // No TTY requirement up front: the typed confirmation is a plain line,
      // and only an imported key's removal needs the (masked) password.
      const address = rest[0];
      if (!address) throw new CliError(EXIT.usage, "Usage: pi-wallet accounts remove <0x...>");
      const entry = vault.listAccounts().find(
        (account) => account.address.toLowerCase() === address.toLowerCase(),
      );
      if (!entry) throw new CliError(EXIT.usage, `${address} is not one of this wallet's accounts.`);
      if (entry.selected) {
        throw new CliError(
          EXIT.usage,
          `${entry.label} is the selected signing account; select another account first.`,
        );
      }
      const irreversible = entry.source === "imported";
      print(
        irreversible
          ? "This deletes the imported key from your vault. Without its own backup it cannot be recovered; your recovery phrase will NOT bring it back."
          : "This stops offering the account. It stays derivable from your recovery phrase, and its derivation index is not reused.",
        false,
      );
      const typed = await ask(`Type 'remove' to stop offering ${entry.label} (${entry.address}): `);
      if (typed !== "remove") throw new CliError(EXIT.declined, "Confirmation did not match; nothing changed.");
      try {
        const password = irreversible
          ? await askPassword("confirm", "Wallet password (to delete this key from your vault)")
          : "";
        const removed = await vault.removeAccount(entry.address, password);
        print(
          { ok: true, removed: removed.address, label: removed.label, note: "On-chain funds are unaffected." },
          globals.json,
        );
        return EXIT.ok;
      } catch (error) {
        cliError(error);
      }
    }

    case "rebuild": {
      requireTty();
      try {
        const password = await askPassword("confirm", "Wallet password (to rebuild the account list)");
        const entries = await vault.rebuildAccounts(password);
        print(
          {
            ok: true,
            accounts: entries.length,
            note: "Rebuilt wallets.json from the vault's keyrings. Labels were reset to defaults.",
          },
          globals.json,
        );
        return EXIT.ok;
      } catch (error) {
        cliError(error);
      }
    }

    default:
      throw new CliError(EXIT.usage, `Unknown accounts command "${sub}". Run: pi-wallet help accounts`);
  }
}

/**
 * `pi-wallet export-phrase`: show the recovery phrase for an offline backup.
 * TTY only, never --json, and gated on the password plus a typed confirmation.
 */
export async function exportPhraseCommand(args: string[], globals: Globals): Promise<number> {
  refuseSecretArgs(args);
  requireTty();
  if (globals.json) throw new CliError(EXIT.usage, "export-phrase refuses --json.");
  const vault = openVault();
  const selected = vault.selectedAccount();
  try {
    const typed = await ask(
      `Type 'show' to display the recovery phrase of the wallet at ${vault.status().vaultFile}: `,
    );
    if (typed !== "show") throw new CliError(EXIT.declined, "Confirmation did not match; nothing was shown.");
    const password = await askPassword("confirm", "Wallet password (to decrypt the recovery phrase)");
    const phrase = await vault.exportRecoveryPhrase(password);
    print(
      [
        "",
        phrase,
        "",
        `First account: ${selected?.address ?? "unknown"}`,
        "Never paste this into a chat, a model, a password manager note field, or a photo.",
      ].join("\n"),
      false,
    );
    return EXIT.ok;
  } catch (error) {
    cliError(error);
  }
}
