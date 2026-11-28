/**
 * `/networks` and `/wallets`: OpenCode-style pickers for the public wallet's
 * network and accounts, with the same fail-closed approval modal payments
 * use (audible, Deny selected by default, Esc refuses).
 *
 * - /networks lists networks.json (known testnets and, deliberately,
 *   well-known mainnets). Switching asks for one approval, then rewrites
 *   activeChainId atomically; the wallet server picks it up on restart.
 * - /wallets lists the account store (recovery-phrase accounts and imported
 *   keys). Create, restore, import, select, remove, lock and password change
 *   each ask for one approval, and every secret is typed into a masked
 *   component this extension draws itself (secret-prompt-ui.ts): one bullet
 *   per character, no echo, keyboard owned by the prompt.
 *
 * Secrets typed here never reach a log, an audit block, a notification, a Pi
 * message, the model, or an MCP argument. They go from the masked component
 * to the vault in this process and are dropped. Pi's own `ctx.ui.input`
 * echoes what is typed and is never used for a secret.
 */
import { existsSync, writeFileSync } from "node:fs";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { requestPermission } from "../contactbook/src/index.ts";
import { loadConfig } from "./src/mcp/config.ts";
import { checkPassword } from "./src/vault/password.ts";
import { normalizePhrase, normalizePrivateKey, VaultService } from "./src/vault/service.ts";
import { VaultError } from "./src/vault/vault.ts";
import { askMaskedSecret, type MaskedPromptCtx } from "./secret-prompt-ui.ts";
import { loadNetworks, redactRpcUrl, saveNetworks, type NetworkConfig } from "./src/mcp/networks.ts";
import { CHAIN_NAMES, DEFAULT_SEPOLIA_RPC_URL, isMainnetChain, isKnownChain, KNOWN_CHAIN_ORDER, MAINNET_WARNING, SEPOLIA_CHAIN_ID } from "./src/chains.ts";
import { readRpcChainId } from "./src/rpc-chain.ts";
import { renderHelp, TOPICS } from "./src/help.ts";
import { requestFooterRefresh, statusSource } from "./src/status-source.ts";
import { fetchWalletSnapshot } from "./status-footer.ts";

interface PickerCtx {
  hasUI: boolean;
  mode: string;
  ui: {
    notify(message: string, type?: string): void;
    input(title: string, placeholder?: string): Promise<string | undefined>;
    custom(render: (tui: unknown, theme: unknown, keybindings: unknown, done: (value?: number) => void) => object): Promise<number | undefined>;
    [key: string]: unknown;
  };
}

const SECRET_TIMEOUT_MS = 5 * 60_000;

/**
 * Ask for a secret in the masked component. Returns undefined when the user
 * cancels, the entries do not match, or there is no TUI to draw on - all of
 * which mean "do nothing".
 */
async function askSecret(
  ctx: PickerCtx,
  request: {
    title: string;
    lines: string[];
    confirm?: boolean;
    validate?: (value: string) => { ok: boolean; reason?: string };
  },
): Promise<string | undefined> {
  const outcome = await askMaskedSecret(ctx as unknown as MaskedPromptCtx, {
    ...request,
    timeoutMs: SECRET_TIMEOUT_MS,
  });
  if (outcome.ok) return outcome.secret;
  ctx.ui.notify(
    outcome.reason === "mismatch"
      ? "The two entries did not match. Nothing was changed."
      : outcome.reason === "timeout"
        ? "The prompt timed out. Nothing was changed."
        : outcome.reason === "unavailable"
          ? "A masked prompt needs the interactive TUI. Run the equivalent `pi-wallet` command in a terminal."
          : "Cancelled. Nothing was changed.",
    outcome.reason === "cancelled" ? "info" : "warning",
  );
  return undefined;
}

/** Ask for a brand new wallet password, twice, with the strength rules applied. */
function askNewPassword(ctx: PickerCtx, title: string): Promise<string | undefined> {
  return askSecret(ctx, {
    title,
    lines: [
      "This password encrypts every key in this wallet on this device.",
      "It is NOT your recovery phrase: losing it does not lose your accounts.",
      "You will be asked for it each time something is signed.",
    ],
    confirm: true,
    validate: checkPassword,
  });
}

function askExistingPassword(ctx: PickerCtx, title: string, lines: string[] = []): Promise<string | undefined> {
  return askSecret(ctx, { title, lines });
}

function vaultMessage(error: unknown): string {
  if (error instanceof VaultError) return error.message;
  return error instanceof Error ? error.message : String(error);
}

/** Compact arrow-key picker: returns the chosen index, or undefined on Esc. */
async function pick(ctx: PickerCtx, title: string, lines: string[]): Promise<number | undefined> {
  if (!lines.length) return undefined;
  let selected = 0;
  return ctx.ui.custom((tui: unknown, theme: unknown, keybindings: unknown, done: (value?: number) => void) => {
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
        if (keys.matches(data, "tui.select.up")) selected = (selected - 1 + lines.length) % lines.length;
        else if (keys.matches(data, "tui.select.down")) selected = (selected + 1) % lines.length;
        else if (keys.matches(data, "tui.select.confirm")) {
          done(selected);
          return;
        } else if (keys.matches(data, "tui.select.cancel")) {
          done(undefined);
          return;
        }
      },
    };
  });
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
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("rpc verification timed out")), 10_000)),
    ]);
    return reported === chainId ? "ok" : reported;
  } catch {
    return "unreachable";
  }
}

function short(address: string): string {
  return `${address.slice(0, 8)}…${address.slice(-4)}`;
}



export default function networksWalletsCommands(pi: ExtensionAPI): void {
  pi.registerCommand("networks", {
    description: "Switch the public wallet between networks, or add/edit any RPC (Sepolia, other testnets, mainnets, custom)",
    handler: async (_args, ctx) => {
      const uiCtx = ctx as unknown as PickerCtx;
      if (!uiCtx.hasUI || uiCtx.mode !== "tui") {
        uiCtx.ui.notify("/networks needs the interactive TUI. Use `pi-wallet networks list` from a terminal.", "warning");
        return;
      }
      try {
        const config = loadConfig();
        // One loop: after adding a network the picker reopens with it listed,
        // so switching to it is one Enter away.
        for (;;) {
          const file = loadNetworks(config);
          const lines = file.networks.map((network) => {
            const active = network.chainId === file.activeChainId ? "[active] " : "";
            const mainnet = isMainnetChain(network.chainId) ? " ⚠MAINNET" : "";
            return `${active}${network.name} (chain ${network.chainId})${mainnet}`;
          });
          const choice = await pick(uiCtx, "Switch to which network? (Esc keeps the current one)", [
            ...lines,
            "＋ Add or edit a network…",
          ]);
          if (choice === undefined) return;

          if (choice < file.networks.length) {
            const target = file.networks[choice]!;
            if (target.chainId === file.activeChainId) {
              uiCtx.ui.notify(`${target.name} is already the active network.`, "info");
              return;
            }
            const current = file.networks.find((network) => network.chainId === file.activeChainId);
            const allowed = await requestPermission(uiCtx, {
              title: "Switch network",
              description: "Changes which chain the public wallet transacts on. The signed policy and every payment approval still apply.",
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
              if (parsedCustom.protocol !== "http:" && parsedCustom.protocol !== "https:") throw new Error("protocol");
            } catch {
              uiCtx.ui.notify(`"${rpcUrl}" is not a valid http(s) RPC URL. Nothing was added.`, "error");
              continue;
            }
            let chainId: number | undefined;
            try {
              chainId = await readRpcChainId(rpcUrl);
            } catch {
              uiCtx.ui.notify(`Could not ask ${redactRpcUrl(rpcUrl)} for its chain ID (offline?).`, "warning");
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
                description: "That chain is already configured; this replaces its RPC URL with the one you pasted.",
                details: `From: ${redactRpcUrl(existing.rpcUrl)}\nTo: ${redactRpcUrl(rpcUrl)}`,
              });
              if (!answer) {
                uiCtx.ui.notify("Nothing was changed.", "warning");
                continue;
              }
              saveNetworks(config, {
                activeChainId: file.activeChainId,
                networks: file.networks.map((network) => (network.chainId === chainId ? { ...network, rpcUrl } : network)),
              });
              footerRefresh();
              uiCtx.ui.notify(`RPC of ${existing.name} (chain ${chainId}) updated. The wallet server uses the new endpoint after a restart.`, "info");
              continue;
            }
            const defaultName = CHAIN_NAMES[chainId] ?? `Chain ${chainId}`;
            const name = (await uiCtx.ui.input(`Name for chain ${chainId}`, defaultName))?.trim() || defaultName;
            if (name === undefined) continue;
            const allowed = await requestPermission(uiCtx, {
              title: `Add ${name} to networks.json?`,
              description: "The network becomes selectable. No switch happens yet; select it in the picker to switch.",
              details: [
                `Chain: ${chainId}`,
                `RPC: ${redactRpcUrl(rpcUrl)}`,
                isKnownChain(chainId) ? "" : "Not one of the wallet's known networks: double-check this is really the chain you mean.",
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
          const name = editing ? editing.name : CHAIN_NAMES[chainId] ?? `Chain ${chainId}`;
          const suggested = chainId === SEPOLIA_CHAIN_ID && editing?.rpcUrl !== DEFAULT_SEPOLIA_RPC_URL ? DEFAULT_SEPOLIA_RPC_URL : "";
          const rpcUrl = (await uiCtx.ui.input(
            editing ? `New RPC URL for ${name} (current: ${redactRpcUrl(editing.rpcUrl)})` : `RPC URL for ${name} (http/https)`,
            suggested,
          ))?.trim();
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
              networks: file.networks.map((network) => (network.chainId === chainId ? { ...network, rpcUrl } : network)),
            });
            footerRefresh();
            uiCtx.ui.notify(`RPC of ${name} (chain ${chainId}) updated. The wallet server uses the new endpoint after a restart.`, "info");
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
            description: "The network becomes selectable. No switch happens yet; select it in the picker to switch.",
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
        uiCtx.ui.notify(`Networks unavailable: ${error instanceof Error ? error.message : String(error)}`, "error");
      }
    },
  });

  pi.registerCommand("wallets", {
    description: "Manage the wallet's accounts: create, import (phrase/key), select, remove",
    handler: async (_args, ctx) => {
      const uiCtx = ctx as unknown as PickerCtx;
      if (!uiCtx.hasUI || uiCtx.mode !== "tui") {
        uiCtx.ui.notify("/wallets needs the interactive TUI. Use `pi-wallet accounts list` from a terminal.", "warning");
        return;
      }
      try {
        const config = loadConfig();
        const vault = new VaultService({ walletDir: config.walletDir });
        const status = vault.status();

        // Setup first: with no vault there is nothing to list, select or sign
        // with, so offer only the two ways to make one.
        if (!status.initialised) {
          const setup = await pick(uiCtx, "No wallet yet. What do you want to do?", [
            "Create a new wallet (generates a recovery phrase)",
            "Restore a wallet from a recovery phrase",
            "Wallet help",
          ]);
          if (setup === undefined) return;
          if (setup === 2) {
            const topic = await pick(uiCtx, "Wallet help", ["Overview", ...TOPICS.map(({ title }) => title)]);
            if (topic !== undefined) uiCtx.ui.notify(renderHelp(topic === 0 ? undefined : TOPICS[topic - 1]?.id).text, "info");
            return;
          }
          if (setup === 0) {
            if (!(await requestPermission(uiCtx, {
              title: "Create a new wallet",
              description: "Generates a recovery phrase on this machine and encrypts it under a password you choose.",
              details:
                "The phrase is shown once, here, for you to write down.\nIt is never logged, never stored in plain text and never sent to the model.",
            }))) return;
            const password = await askNewPassword(uiCtx, "Choose a wallet password");
            if (password === undefined) return;
            try {
              const { account, recoveryPhrase } = await vault.createVault(password);
              footerRefresh();
              uiCtx.ui.notify(
                [
                  "Write these words down and keep them offline. They are shown once.",
                  "",
                  recoveryPhrase,
                  "",
                  `Public address: ${account.address}`,
                  "Anyone with the phrase controls this wallet. Nobody can recover it for you.",
                ].join("\n"),
                "warning",
              );
            } catch (error) {
              uiCtx.ui.notify(`Could not create the wallet: ${vaultMessage(error)}`, "error");
            }
            return;
          }
          const phrase = await askSecret(uiCtx, {
            title: "Paste your recovery phrase",
            lines: ["12, 15, 18, 21 or 24 BIP-39 words. The input is hidden."],
            validate: (value) => {
              try {
                normalizePhrase(value);
                return { ok: true };
              } catch (error) {
                return { ok: false, reason: error instanceof Error ? error.message : "invalid phrase" };
              }
            },
          });
          if (phrase === undefined) return;
          if (!(await requestPermission(uiCtx, {
            title: "Restore this wallet",
            description: "The phrase is encrypted into a new vault under a password you choose.",
            details: `${MAINNET_WARNING}\nAccounts you had imported as private keys are not part of a recovery phrase; import them again afterwards.`,
          }))) return;
          const password = await askNewPassword(uiCtx, "Choose a wallet password for the restored wallet");
          if (password === undefined) return;
          try {
            const { account } = await vault.restoreVault(phrase, password);
            footerRefresh();
            uiCtx.ui.notify(
              `Restored ${short(account.address)}. It is the signing account; the wallet server picks it up within seconds.`,
              "info",
            );
          } catch (error) {
            uiCtx.ui.notify(`Could not restore the wallet: ${vaultMessage(error)}`, "error");
          }
          return;
        }

        const action = await pick(uiCtx, "What do you want to do with your wallets?", [
          "List accounts",
          "Create a new account (next recovery-phrase index)",
          "Import a private key",
          "Select the signing account",
          "Remove an account",
          "Change the wallet password",
          "Show address and balances (live wallet server)",
          "Wallet help",
        ]);
        if (action === undefined) return;
        if (action === 7) {
          const topic = await pick(uiCtx, "Wallet help", ["Overview", ...TOPICS.map(({ title }) => title)]);
          if (topic !== undefined) uiCtx.ui.notify(renderHelp(topic === 0 ? undefined : TOPICS[topic - 1]?.id).text, "info");
          return;
        }

        const listLines = () => {
          const accounts = vault.listAccounts();
          return accounts.map((account) =>
            `${account.selected ? "[signing] " : ""}${short(account.address)} · ${account.label} · ` +
            (account.source === "hd" ? `recovery phrase #${account.index ?? 0}` : "imported key"),
          );
        };

        if (action === 0) {
          const accounts = vault.listAccounts();
          if (!accounts.length) {
            uiCtx.ui.notify("The vault holds no listed accounts. Rebuild the list with: pi-wallet accounts rebuild", "info");
            return;
          }
          uiCtx.ui.notify([...listLines(), "", "The wallet is locked. A password is asked for each signature."].join("\n"), "info");
          return;
        }

        if (action === 1) {
          const label = (await uiCtx.ui.input("Label for the new account (optional)", ""))?.trim();
          if (label === undefined) return;
          if (!(await requestPermission(uiCtx, {
            title: "Create a new account",
            description: "Derives the next account from the recovery phrase in your vault. No funds move.",
            details: `Label: ${label || "(default label)"}\nYou will be asked for your wallet password next.`,
          }))) return;
          const password = await askExistingPassword(uiCtx, "Wallet password", [
            "Needed to read the recovery phrase and derive the next account.",
          ]);
          if (password === undefined) return;
          try {
            const entry = await vault.addAccount(password, { label });
            footerRefresh();
            uiCtx.ui.notify(`Created ${short(entry.address)} (${entry.label}). Select it from this menu when you want it to sign.`, "info");
          } catch (error) {
            uiCtx.ui.notify(`Could not create the account: ${vaultMessage(error)}`, "error");
          }
          return;
        }

        if (action === 2) {
          const key = await askSecret(uiCtx, {
            title: "Paste the private key",
            lines: ["64 hex characters, optionally 0x-prefixed. The input is hidden."],
            validate: (value) => {
              try {
                normalizePrivateKey(value);
                return { ok: true };
              } catch (error) {
                return { ok: false, reason: error instanceof Error ? error.message : "invalid key" };
              }
            },
          });
          if (key === undefined) return;
          const label = (await uiCtx.ui.input("Label (optional)", ""))?.trim();
          if (label === undefined) return;
          if (!(await requestPermission(uiCtx, {
            title: "Import private key",
            description: "The key is encrypted into your vault; this address becomes the signing account.",
            details:
              "This account is NOT derived from your recovery phrase: back its key up separately or it cannot be restored.\n" +
              "A private key gives a public account only; shielded 0zk wallets need a recovery phrase.\n" +
              "The key is never stored in plain text, never logged, and never sent to the model.",
          }))) return;
          const password = await askExistingPassword(uiCtx, "Wallet password", ["Needed to add this key to your vault."]);
          if (password === undefined) return;
          try {
            const entry = await vault.importAccount(key, password, { label });
            footerRefresh();
            uiCtx.ui.notify(`Imported ${short(entry.address)} (${entry.label}). It is now the signing account; the wallet server picks it up within seconds.`, "info");
          } catch (error) {
            uiCtx.ui.notify(`Could not import the key: ${vaultMessage(error)}`, "error");
          }
          return;
        }

        if (action === 3) {
          const accounts = vault.listAccounts();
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
          if (!(await requestPermission(uiCtx, {
            title: "Switch the signing account",
            description: "Changes which address signs payments and messages. No password is needed: nothing is unlocked.",
            details: `From: ${vault.selectedAccount()?.label ?? "unknown"}\nTo: ${target.label} (${target.address})`,
          }))) return;
          const selected = vault.selectAccount(target.address);
          footerRefresh();
          uiCtx.ui.notify(`Signing account is now ${selected.label} (${short(selected.address)}). The wallet server picks it up within seconds.`, "info");
          return;
        }

        if (action === 4) {
          const accounts = vault.listAccounts().filter((account) => !account.selected);
          if (!accounts.length) {
            uiCtx.ui.notify("Nothing to remove: the selected account is the only one.", "info");
            return;
          }
          const removableLines = accounts.map((account) => `${short(account.address)} · ${account.label} · ` +
            (account.source === "hd" ? `recovery phrase #${account.index ?? 0}` : "imported key"));
          const choice = await pick(uiCtx, "Remove which account? (Esc cancels)", removableLines);
          if (choice === undefined) return;
          const target = accounts[choice]!;
          const imported = target.source === "imported";
          if (!(await requestPermission(uiCtx, {
            title: "Remove this account?",
            description: "The address stops being offered for signing. On-chain funds are NOT touched.",
            details:
              `Account: ${target.label} (${target.address})\n` +
              (imported
                ? "Its key is deleted from your vault. Without that key's own backup this cannot be undone, and your recovery phrase will NOT bring it back."
                : "It stays derivable from your recovery phrase, and its derivation index is not reused."),
          }))) return;
          try {
            const password = imported
              ? await askExistingPassword(uiCtx, "Wallet password", ["Needed to delete this key from your vault."])
              : "";
            if (password === undefined) return;
            const removed = await vault.removeAccount(target.address, password);
            footerRefresh();
            uiCtx.ui.notify(`Removed ${removed.label} (${short(removed.address)}).`, "info");
          } catch (error) {
            uiCtx.ui.notify(`Could not remove the account: ${vaultMessage(error)}`, "error");
          }
          return;
        }

        if (action === 5) {
          if (!(await requestPermission(uiCtx, {
            title: "Change the wallet password",
            description: "Re-encrypts the whole vault under a new password. Addresses do not change and nothing is broadcast.",
            details: "Your recovery phrase is unchanged; it never changes.\nYou will type the current password, then the new one twice.",
          }))) return;
          const current = await askExistingPassword(uiCtx, "Current wallet password");
          if (current === undefined) return;
          const next = await askNewPassword(uiCtx, "Choose a new wallet password");
          if (next === undefined) return;
          try {
            await vault.changePassword(current, next);
            uiCtx.ui.notify("The vault was re-encrypted under the new password. Every address is unchanged.", "info");
          } catch (error) {
            uiCtx.ui.notify(`The password was not changed: ${vaultMessage(error)}`, "error");
          }
          return;
        }

        // action === 6: live balances from the wallet MCP server (the old
        // /wallet command, folded in here so one command owns the wallet).
        const source = statusSource();
        if (!source) {
          uiCtx.ui.notify("The wallet server is not connected (start `make demo` or pi-wallet mcp), so live balances are unavailable.", "warning");
          return;
        }
        try {
          const details = await fetchWalletSnapshot(source, "details", AbortSignal.timeout(20_000));
          const mainnet = details.account ? isMainnetChain(details.account.chainId) : false;
          const lines = details.account ? [
            `Public wallet on ${details.account.network} (chain ${details.account.chainId})${mainnet ? " — MAINNET" : ""}`,
            ...(mainnet ? [MAINNET_WARNING] : []),
            details.account.address,
            ...details.public.map((balance) => `${balance.amount ?? "—"} ${balance.symbol}`),
          ] : ["Public wallet unavailable"];
          if (details.shielded) {
            const { chainId, state, balances } = details.shielded;
            lines.push("", `Shielded spendable balances (chain ${chainId})`,
              ...(state === "ready" ? balances.map((balance) => `${balance.amount ?? "—"} ${balance.symbol}`) : [state]));
          }
          lines.push("", `Checked ${new Date(details.checkedAt).toLocaleTimeString()}`);
          uiCtx.ui.notify(lines.join("\n"), "info");
        } catch {
          uiCtx.ui.notify("Could not refresh wallet details. Is the wallet server still running?", "warning");
        }
        return;
      } catch (error) {
        uiCtx.ui.notify(`Wallets unavailable: ${error instanceof Error ? error.message : String(error)}`, "error");
      }
    },
  });
}
