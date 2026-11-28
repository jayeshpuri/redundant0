/**
 * Create (or reuse) the wallet for `make demo` on Sepolia:
 * - the public account: HD account 0 in an encrypted keystore
 *   (WALLET_DIR/keystore.json, password in WALLET_PASSWORD_FILE), from a new
 *   recovery phrase written to WALLET_DIR/RECOVERY-PHRASE.txt (0600), or from
 *   your own phrase with WALLET_PHRASE_FILE (`make demo WALLET_PHRASE=<0600 file>`);
 * - the shielded wallet: the same seed imported into the Railgun signer
 *   (WALLET_SIGNER_DIR), so its public 0x is the same address.
 * Nothing is funded: use a Sepolia faucet. An existing wallet is reused
 * without starting the Railgun engine. A phrase generated here has no history,
 * so its Railgun scan starts at the current block; any other phrase gets a full
 * scan (slow on the first run).
 * Prints {"address", "railgunAddress", "created", "imported"} as JSON. Test funds only.
 *
 *   (env sourced from ~/.pi/wallet-sepolia/env.sh) npx tsx wallet/scripts/live/wallet.ts
 */
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { HDNodeWallet, JsonRpcProvider, Wallet } from "ethers";

import { AccountStore, accountPaths, normalizePhrase } from "../../src/mcp/agent/accounts.ts";
import { loadConfig as loadWalletConfig } from "../../src/mcp/config.ts";
import { loadConfig as loadSignerConfig } from "../../src/shielded/config.ts";
import { Keystore } from "../../src/shielded/keystore.ts";
import { PolicyEngine } from "../../src/shielded/policy.ts";
import { Signer } from "../../src/shielded/signer.ts";
import { Store } from "../../src/shielded/store.ts";
import { assertTransport } from "../../src/shielded/tor.ts";
import { createRailgunBackend } from "../../src/shielded/wallet/factory.ts";

function readPhraseFile(file: string): string {
  if (!existsSync(file)) throw new Error(`WALLET_PHRASE file ${file} does not exist`);
  if (process.platform !== "win32" && (statSync(file).mode & 0o077) !== 0) {
    throw new Error(`WALLET_PHRASE file ${file} is group/world-readable; chmod 600 it`);
  }
  return normalizePhrase(readFileSync(file, "utf8"));
}

const walletConfig = loadWalletConfig();
const paths = accountPaths(walletConfig);
if (!paths.passwordFile) throw new Error("WALLET_PASSWORD_FILE is required");
const accounts = new AccountStore(walletConfig, paths);

const rawPhraseFile = process.env.WALLET_PHRASE_FILE?.trim();
const phraseFile = rawPhraseFile ? resolve(rawPhraseFile.replace(/^~(?=$|\/)/, homedir())) : undefined;
const ownPhrase = phraseFile ? readPhraseFile(phraseFile) : undefined;

let created = false;
let imported = false;
let main = accounts.list().find((account) => account.source === "hd" && account.index === 0);
if (ownPhrase) {
  const wanted = HDNodeWallet.fromPhrase(ownPhrase, undefined, "m/44'/60'/0'/0/0").address;
  if (!main) {
    main = { ...(await accounts.importPhrase(ownPhrase, { label: "main" })), selected: true };
    created = true;
    imported = true;
  } else if (main.address !== wanted) {
    throw new Error(
      `${walletConfig.walletDir} already holds wallet ${main.address}, but WALLET_PHRASE is for ${wanted}. ` +
        "Import it from Pi's /wallets menu instead, or move that directory away first.",
    );
  }
} else if (!main) {
  main = { ...(await accounts.create("main")), selected: false };
  created = true;
}
if (!accounts.selected()) accounts.select(main.address);

const recovery = join(walletConfig.walletDir, "RECOVERY-PHRASE.txt");
const signerConfig = loadSignerConfig();
let railgunAddress = "";

if (process.env.WALLET_SIGNER_ENABLED === "1" && process.env.WALLET_SHIELDED_BACKEND !== "mock") {
  const passphraseFile = process.env.WALLET_SIGNER_PASSPHRASE_FILE;
  if (!passphraseFile) throw new Error("WALLET_SIGNER_PASSPHRASE_FILE is required");
  const passphrase = readFileSync(passphraseFile, "utf8").trim();
  const store = new Store(signerConfig.dir);
  const keys = new Keystore(store, 0);
  // hasWallet()/publicAddress() are local reads: no engine start for a wallet that already exists.
  const probe = new Signer(signerConfig, store, keys, new PolicyEngine(store, keys), undefined as never);
  const owner = probe.hasWallet() ? probe.publicAddress() : undefined;
  if (probe.hasWallet() && owner && owner !== main.address) {
    throw new Error(
      `the shielded wallet in ${signerConfig.dir} belongs to ${owner}, not ${main.address}; ` +
        "refusing to replace it. Move that directory away to recreate it from the current phrase.",
    );
  }
  railgunAddress = probe.railgunAddress() ?? "";
  if (!probe.hasWallet()) {
    const decrypted = (await Wallet.fromEncryptedJson(
      readFileSync(paths.keystoreFile, "utf8"),
      readFileSync(paths.passwordFile, "utf8").trim(),
    )) as HDNodeWallet;
    const phrase = decrypted.mnemonic!.phrase;
    // Only a phrase this script generated is written down; your own phrase is not copied.
    if (created && !ownPhrase && !existsSync(recovery)) {
      writeFileSync(recovery, `TEST FUNDS ONLY (Sepolia). Keep this phrase private.\n${phrase}\n`, { mode: 0o600 });
    }
    const generated = existsSync(recovery) && readFileSync(recovery, "utf8").includes(phrase);
    // Fails closed: with Tor on (make demo-private) this needs a confirmed Tor exit;
    // without it (make demo) the env sets the developer break-glass.
    await assertTransport(signerConfig);
    const backend = await createRailgunBackend(signerConfig);
    await backend.start();
    try {
      const signer = new Signer(signerConfig, store, keys, new PolicyEngine(store, keys), backend);
      const creationBlock = generated
        ? await new JsonRpcProvider(signerConfig.rpcUrls[0], signerConfig.chainId, { staticNetwork: true }).getBlockNumber()
        : undefined;
      if (creationBlock === undefined) console.error("[wallet] importing an existing phrase: the first Railgun scan is a full scan and can take a while");
      railgunAddress = (await signer.importWallet(passphrase, phrase, creationBlock)).railgunAddress;
      signer.lock();
    } finally {
      // The Railgun engine keeps polling the RPC: stop it (bounded).
      await Promise.race([backend.stop().catch(() => undefined), new Promise((done) => setTimeout(done, 5_000).unref())]);
    }
  }
} else if (created && !ownPhrase && !existsSync(recovery)) {
  const decrypted = (await Wallet.fromEncryptedJson(
    readFileSync(paths.keystoreFile, "utf8"),
    readFileSync(paths.passwordFile, "utf8").trim(),
  )) as HDNodeWallet;
  writeFileSync(recovery, `TEST FUNDS ONLY (Sepolia). Keep this phrase private.\n${decrypted.mnemonic!.phrase}\n`, { mode: 0o600 });
}

process.stdout.write(`${JSON.stringify({ address: main.address, railgunAddress, created, imported })}\n`);
process.exit(0);
