import { readFileSync, statSync } from "node:fs";

import type { Balance } from "../shielded/wallet/backend.ts";
import { checkTransport } from "../shielded/tor.ts";
import { approveDraft } from "./approve.ts";
import {
  CliError,
  EXIT,
  ask,
  askSecret,
  confirm,
  flag,
  option,
  print,
  requireTty,
  type Globals,
} from "./io.ts";
import { acquireWalletLock } from "./lock.ts";
import { configFor, openRuntime, requireTransport, unlock, type CliRuntime } from "./runtime.ts";

export async function runCommand(
  command: string,
  args: string[],
  globals: Globals,
): Promise<number> {
  switch (command) {
    case "init":
      return init(globals);
    case "import":
      return importWallet(args, globals);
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
    case "drafts":
      return drafts(args, globals);
    case "policy":
      return policy(args, globals);
    case "audit":
      return audit(args, globals);
    case "inspect":
      return inspect(args, globals);
    case "tor":
      return torStatus(globals);
    case "restore-guide":
      return restoreGuide(globals);
    case "export":
      return exportSecret(args, globals);
    case "mcp":
      return mcp(globals);
    case "help":
      return help();
    default:
      throw new CliError(EXIT.usage, `Unknown command "${command}". Run pi-wallet help.`);
  }
}

async function withRuntime<T>(
  globals: Globals,
  command: string,
  fn: (runtime: CliRuntime) => Promise<T>,
): Promise<T> {
  const runtime = await openRuntime(globals, command);
  try {
    return await fn(runtime);
  } finally {
    runtime.release();
  }
}

async function init(globals: Globals): Promise<number> {
  requireTty();
  if (globals.json) {
    throw new CliError(EXIT.usage, "init cannot use --json; the recovery phrase is TTY-only.");
  }
  return withRuntime(globals, "init", async (runtime) => {
    const demo = process.env.WALLET_SIGNER_DEMO === "1";
    const pass = (demo ? process.env.WALLET_SIGNER_PASSPHRASE : undefined) ?? (await askSecret("New passphrase: "));
    if (pass.length < 10) throw new CliError(EXIT.usage, "Passphrase must be at least 10 characters.");
    if (!(process.env.WALLET_SIGNER_DEMO === "1" && process.env.WALLET_SIGNER_PASSPHRASE)) {
      const again = await askSecret("Again: ");
      if (again !== pass) throw new CliError(EXIT.usage, "Passphrases do not match.");
    }
    const { mnemonic, info } = await runtime.signer.createWallet(pass);
    print(
      {
        ok: true,
        publicAddress: info.publicAddress,
        railgunAddress: info.railgunAddress,
        mnemonic,
        warning: "Write the recovery phrase down; it is shown once.",
      },
      globals.json,
    );
    return EXIT.ok;
  });
}

async function importWallet(args: string[], globals: Globals): Promise<number> {
  const file = option(args, "--file");
  if (!file) throw new CliError(EXIT.usage, "import needs --file <0600 file>.");
  if (process.platform !== "win32") {
    const mode = statSync(file).mode & 0o777;
    if ((mode & 0o077) !== 0) {
      throw new CliError(EXIT.usage, `${file} is group/world-readable (${mode.toString(8)}); chmod 600 it.`);
    }
  }
  const mnemonic = readFileSync(file, "utf8").trim();
  return withRuntime(globals, "import", async (runtime) => {
    requireTty();
    const demo = process.env.WALLET_SIGNER_DEMO === "1";
    const pass = (demo ? process.env.WALLET_SIGNER_PASSPHRASE : undefined) ?? (await askSecret("Passphrase: "));
    const info = await runtime.signer.importWallet(pass, mnemonic);
    print({ ok: true, ...info }, globals.json);
    return EXIT.ok;
  });
}

async function status(globals: Globals): Promise<number> {
  const cfg = configFor(globals);
  const { Store } = await import("../shielded/store.ts");
  const { Keystore } = await import("../shielded/keystore.ts");
  const store = new Store(cfg.dir);
  const keys = new Keystore(store, cfg.idleLockMs);
  let transport;
  try {
    transport = await checkTransport(cfg);
  } catch (error) {
    transport = { ready: false, detail: error instanceof Error ? error.message : String(error) };
  }
  const lock = await readLockInfo(cfg.dir);
  print(
    {
      dir: cfg.dir,
      chainId: cfg.chainId,
      hasWallet: store.getMeta("walletId") !== undefined,
      initialised: keys.isInitialised(),
      lockedBy: lock,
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
  action: "shield" | "private_transfer" | "unshield",
  args: string[],
  globals: Globals,
): Promise<number> {
  const token = option(args, "--token");
  const amount = option(args, "--amount");
  const recipient = option(args, "--to") ?? (action === "shield" ? "self" : undefined);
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
      requireTty();
      const token = option(args, "--token")?.toUpperCase();
      if (!token) throw new CliError(EXIT.usage, "policy set needs --token SYM.");
      const p = runtime.signer.getPolicy();
      const perTx = option(args, "--per-tx");
      const daily = option(args, "--daily");
      const auto = option(args, "--auto");
      const check = (value: string | undefined, label: string) => {
        if (value !== undefined && !/^\d+(?:\.\d+)?$/.test(value)) {
          throw new CliError(EXIT.usage, `${label} must be a plain positive decimal.`);
        }
      };
      check(perTx, "per-tx");
      check(daily, "daily");
      check(auto, "auto");
      if (perTx) p.perTxMax[token] = perTx;
      if (daily) p.dailyMax[token] = daily;
      if (auto) p.autoApproveMax[token] = auto;
      if (!(await confirm(`Save policy for ${token}?`, false))) {
        return EXIT.declined;
      }
      runtime.signer.setPolicy(p);
      print({ ok: true, policy: p }, globals.json);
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
    const id = args[0] === "--last" || !args[0]
      ? runtime.signer.recentDrafts(1)[0]?.id
      : args[0];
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
      },
      globals.json,
    );
    return EXIT.ok;
  });
}

async function torStatus(globals: Globals): Promise<number> {
  const cfg = configFor(globals);
  const status = await checkTransport(cfg);
  print(status, globals.json);
  return status.ready ? EXIT.ok : EXIT.transport;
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
          "Full guide: megatron/docs/restore.md",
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

async function readLockInfo(dir: string): Promise<unknown> {
  try {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    return JSON.parse(readFileSync(join(dir, "wallet.lock"), "utf8"));
  } catch {
    return undefined;
  }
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

function help(): number {
  print(
    `pi-wallet — local human wallet door

Usage: pi-wallet [--dir PATH] [--chain ID] [--json] [--debug] <command> [args]

  init | import --file <0600> | status | whoami | balance | wrap --amount N
  shield --token SYM --amount N [--to self|0zk]
  send --to <0x|0zk|ens> --token SYM --amount N
  unshield --to <0x|ens> --token SYM --amount N
  drafts [list|show <id>|approve <id>|decline <id>]
  policy [show|set --token SYM --per-tx N --daily N --auto N|kill on|off]
  audit [tail] [--limit N]
  inspect [<id>|--last]
  tor status
  restore-guide
  export mnemonic
  mcp
  shell`,
    false,
  );
  return EXIT.ok;
}
