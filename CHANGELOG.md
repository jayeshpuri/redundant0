# Changelog

This file records notable changes to the standalone repository.

## 2026-11-28

- Wallet keys moved to one MetaMask-style encrypted vault
  (`<walletDir>/vault.json`: scrypt + HKDF subkeys, AES-256-GCM, authenticated
  header; "HD Key Tree" and "Simple Key Pair" keyrings). `wallets.json` holds
  public metadata only. There is no unlock session: every signature (payment,
  contract call, message, typed data, x402, delegation, EIP-7702) shows an
  approval card, then asks for the wallet password in a masked prompt, signs
  exactly the approved payload (canonical digest; fee approved as an upper
  bound) and wipes the key. `autoApproveBelowWei` no longer skips the human.
  Failed passwords are rate-limited (`lockout.json`: 1 min after the 3rd, up to
  72 h). Inside Pi the password prompt is drawn by the extension and returned
  over a 0600 unix socket, answered only for a one-time id on a card the user
  just allowed. The shielded signer is encrypted under a random secret held inside
  the vault (so one password reaches both halves and a password change needs no
  shielded re-key), starts locked, is unlocked per session with the new
  `privacy_unlock` tool (idle re-lock), and still asks for the password on
  every shielded send.
  New CLI commands: `restore` (replaces `import`), `password`,
  `export-phrase`, `accounts rebuild`; `/wallets` creates, restores and changes
  the password through masked prompts. Release is a property of the entry
  point (`wallet/src/vault/boot-release.ts`), not an environment variable.
  Removed with no migration: `WALLET_PRIVATE_KEY`, `WALLET_KEY_FILE`,
  `WALLET_PASSWORD_FILE`, `<walletDir>/password`, `<walletDir>/key`,
  `keystore.json`, `imported/<addr>.json`, `WALLET_SIGNER_PASSPHRASE_FILE`,
  `WALLET_SIGNER_PASSPHRASE`, `WALLET_SIGNER_DEMO`, `WALLET_SIGNER_RELEASE`,
  and `--file` secret input; `WALLET_SIGNER_TOR_BREAKGLASS` is refused by every
  release process. `make demo` writes a generated demo password to
  `~/.pi/wallet/DEMO-PASSWORD.txt` (test funds only) and passes it only
  to the fixture that builds the vault. Cybertron also hard-denies
  `WALLET_*_SOCKET` paths.

- Everything runs on live Sepolia. `make demo` sets up the
  wallet in `~/.pi/wallet` (created on the first run), start the x402
  paid APIs, signs the policy and opens Pi through Tor. The default RPC is built in and editable from
  `/networks`. The Anvil fork, fake POI node, devnet shielded backend, demo swap
  router and stale-fork hints are gone; real POI is the default. Tests run
  offline on an in-process fake Sepolia chain, and `npm run test:sepolia` checks
  the live deployments.

- Removed the PII guard, its commands, and redaction previews. Optimus still
  scrubs credentials before sending requests, and old audit entries remain
  excluded from model context.

## 2026-11-27

### Review fixes (judge verdict on b45a853)

- Wallet: the macOS stale-PID check no longer signals unrelated processes;
  the Railgun disclosure says "via Tor" only when Tor routing is installed;
  Waku is refused under Tor; every outbound request is logged centrally in a
  SHA-256 hash-chained egress log; a partly sent batch keeps its outflow;
  delegations always expire, are re-checked after approval and show unsigned
  caveat args; x402 refuses unverified token domains, enforces the per-token
  daily cap and re-checks the policy after approval; the terminal approval
  shows full 0zk addresses; the private demo checks Anvil really uses Tor
  and gives the sandbox the Tor endpoint.
- Optimus: real truncation, `structuredContent`/`details` screened,
  project-rooted trusted paths, `wallet_switch_network` and attacker-reachable
  lookups screened, codemode aliasing caught, negation/amount/token-aware
  recipient shortcut, flagged replies withheld, scan failures never pass as
  clean, every OpenRouter payload secret-scrubbed, and the request taken after
  the PII transform.
- PII guard re-enabled (after Optimus, before Cybertron) with a Bech32m 0zk
  rule; audit blocks never store raw prompts and log public-chain rows only
  for calls that ran; the approval card keeps warnings, caveats, "Why asked"
  and the full address.
- Cybertron: demo accounts, recovery phrases, keystores, signer DBs and the
  live wallet folders are hard-denied; project-relative deny globs now mask
  files below the project root for bash too.
- Added a composed plugin test, CI on Ubuntu and macOS, an architecture
  diagram, a "who sees what" table, published attack-corpus results, measured
  benchmarks and A/B comparisons, and a demo video script.

## 2026-11-24

### Initial repository migration

- Imported the complete `pi-integration` `shielded-wallet-cli` branch at
  `fe6c071564457ff1e2c42b2666457d7997f1c939` into `re0`.
- Added standalone contributor guidance and shared Git identity configuration.
- Renamed repository-facing package and documentation labels from
  `pi-integration` to `re0`; runtime behavior is otherwise unchanged.
