/**
 * Create (or reuse) THIS repo's wallet for `make demo`:
 * - one new seed phrase, generated here, never an Anvil test key;
 * - the public account: HD account 0 in an encrypted keystore
 *   (WALLET_DIR/keystore.json, password in WALLET_PASSWORD_FILE);
 * - the shielded wallet: the same seed imported into the signer
 *   (WALLET_SIGNER_DIR) on the devnet backend, so its public 0x is the same
 *   address as the public account.
 * With DEMO_WALLET_PHRASE_FILE (a 0600 file; `make demo WALLET_PHRASE=...`),
 * the first run uses that recovery phrase instead of generating one, and a
 * later run refuses if .demo already holds a different wallet. The phrase is
 * not copied into RECOVERY-PHRASE.txt.
 * Prints {"address", "railgunAddress", "created", "imported"} as JSON. Demo/test funds only.
 */
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { HDNodeWallet, Wallet } from "ethers";

import { AccountStore, accountPaths, normalizePhrase } from "../../src/mcp/agent/accounts.ts";
import { loadConfig as loadWalletConfig } from "../../src/mcp/config.ts";
import { loadConfig as loadSignerConfig } from "../../src/shielded/config.ts";
import { Keystore } from "../../src/shielded/keystore.ts";
import { DEFAULT_POLICY, PolicyEngine, type Policy } from "../../src/shielded/policy.ts";
import { Signer } from "../../src/shielded/signer.ts";
import { Store } from "../../src/shielded/store.ts";
import { createDevnetBackend } from "../../src/shielded/wallet/factory.ts";

const walletConfig = loadWalletConfig();
const paths = accountPaths(walletConfig);
if (!paths.passwordFile) throw new Error("WALLET_PASSWORD_FILE is required");
const accounts = new AccountStore(walletConfig, paths);

function readPhraseFile(file: string): string {
  if (!existsSync(file)) throw new Error(`WALLET_PHRASE file ${file} does not exist`);
  if (process.platform !== "win32" && (statSync(file).mode & 0o077) !== 0) {
    throw new Error(`WALLET_PHRASE file ${file} is group/world-readable; chmod 600 it`);
  }
  return normalizePhrase(readFileSync(file, "utf8"));
}

const rawPhraseFile = process.env.DEMO_WALLET_PHRASE_FILE?.trim();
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
      `.demo already holds wallet ${main.address}, but WALLET_PHRASE is for ${wanted}. ` +
        "Run `make demo-reset` (archives .demo) and then `make demo WALLET_PHRASE=...` again.",
    );
  }
} else if (!main) {
  main = { ...(await accounts.create("main")), selected: false };
  created = true;
}
if (accounts.selected()?.address !== main.address) accounts.select(main.address);

const decrypted = (await Wallet.fromEncryptedJson(readFileSync(paths.keystoreFile, "utf8"), readFileSync(paths.passwordFile, "utf8").trim())) as HDNodeWallet;
const phrase = decrypted.mnemonic!.phrase;

const recovery = join(walletConfig.walletDir, "RECOVERY-PHRASE.txt");
// Only a phrase this script generated is written down; the user's own phrase is not copied.
if (!ownPhrase && !existsSync(recovery)) {
  writeFileSync(recovery, `DEMO / TEST ONLY. Never send real funds to this wallet.\n${phrase}\n`, { mode: 0o600 });
}

const signerConfig = loadSignerConfig();
const passphraseFile = process.env.WALLET_SIGNER_PASSPHRASE_FILE;
if (!passphraseFile) throw new Error("WALLET_SIGNER_PASSPHRASE_FILE is required");
const passphrase = readFileSync(passphraseFile, "utf8").trim();
const store = new Store(signerConfig.dir);
const keys = new Keystore(store, 0);
const backend = await createDevnetBackend(signerConfig);
await backend.start();
const signer = new Signer(signerConfig, store, keys, new PolicyEngine(store, keys), backend);
let railgunAddress: string;
if (!signer.hasWallet()) {
  railgunAddress = (await signer.importWallet(passphrase, phrase)).railgunAddress;
} else {
  await signer.unlock(passphrase);
  railgunAddress = signer.walletInfo()!.railgunAddress;
  if (signer.walletInfo()!.publicAddress !== main.address) {
    throw new Error(`the shielded wallet in ${signerConfig.dir} belongs to ${signer.walletInfo()!.publicAddress}, not ${main.address}; run devnet.py reset`);
  }
}
// Roomier limits for the local demo (test funds). A policy the user changed is kept.
const DEMO_POLICY: Policy = {
  ...DEFAULT_POLICY,
  perTxMax: { USDC: "1000", WETH: "1" },
  dailyMax: { USDC: "5000", WETH: "5" },
  maxSendsPerHour: 60,
};
if (JSON.stringify(signer.getPolicy()) === JSON.stringify(DEFAULT_POLICY)) signer.setPolicy(DEMO_POLICY);
signer.lock();
await backend.stop();
process.stdout.write(`${JSON.stringify({ address: main.address, railgunAddress, created, imported })}\n`);
