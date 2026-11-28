/**
 * Test preloader: strip the active demo's wallet/egress environment so no
 * test inherits live configuration (issue #7).
 *
 * `make demo` writes an env file (~/.pi/wallet/env.sh; older
 * setups: .demo/env.sh) that exports WALLET_*, EVM_*, EGRESS_*,
 * CONTACTBOOK_FILE, SANDBOX_* into the shell that sourced them. Without this
 * preloader, `npm test` and the processes its tests spawn silently pick that
 * configuration up: a wallet test could read the live demo's policy, an audit
 * test could tail the demo's egress log, and results depend on what happens
 * to be running on this machine.
 *
 * Wired into every `npm run test:*` script via NODE_OPTIONS="--import
 * ./test-env.mjs" plus the one-shot PI_TEST_ENV_CLEAN marker: the marker is
 * set only in the script shell, so exactly the top test process cleans here
 * and then drops the marker. Spawned children skip cleaning entirely — they
 * inherit the already-cleaned environment, and any configuration a test
 * passes to a child explicitly (a temp WALLET_DIR, ...) must survive
 * untouched.
 *
 * It also declares the wallet's `test` capability profile. Node evaluates
 * this `--import` module before any test module, so the declaration lands
 * before a vault, a signer or a network client can exist - which is what
 * lets tests install an in-process password provider. A release entry point
 * declares `release` the same way, as its first import, and whichever
 * declaration happens first wins, so this cannot weaken a real wallet.
 */
import { declareProfile } from "./wallet/src/vault/release.ts";

declareProfile("test");

const PREFIXES = ["WALLET_", "EGRESS_", "EVM_", "SANDBOX_"];
// Names without a family prefix.
const NAMES = ["CONTACTBOOK_FILE"];

if (process.env.PI_TEST_ENV_CLEAN === "1") {
  delete process.env.PI_TEST_ENV_CLEAN;
  let removed = 0;
  for (const name of Object.keys(process.env)) {
    if (NAMES.includes(name) || PREFIXES.some((prefix) => name.startsWith(prefix))) {
      delete process.env[name];
      removed += 1;
    }
  }
  if (removed > 0) {
    console.warn(`[test-env] removed ${removed} inherited demo wallet/egress env var(s)`);
  }
}
