/**
 * The in-process secret provider, reachable only under the `test` capability
 * profile.
 *
 * The test suite and the devnet fixtures have to sign without a human, so
 * something has to supply the password. Making that an environment variable
 * or a file would recreate exactly what this change removes - and an
 * inherited value could then weaken a real wallet. Instead the password is
 * handed over programmatically, by a caller that already holds it, in a
 * process that has declared itself a test process.
 *
 * `declareProfile("test")` happens in `test-env.mjs`, which Node preloads
 * before any test module. A release entry point declares `release` as its
 * first import, and the profile cannot then be changed, so nothing here is
 * reachable from `pi-wallet` or the wallet MCP server.
 */
import { assertTestProfile } from "./release.ts";
import {
  setSecretPrompt,
  type SecretPrompt,
  type SecretPromptRequest,
  type SecretPromptResult,
} from "./prompt.ts";

export interface ScriptedSecrets {
  /** Used for unlock/confirm/create/change. */
  password?: string;
  recoveryPhrase?: string;
  privateKey?: string;
}

/** Every prompt this provider answered, for assertions. Never holds secrets. */
export interface PromptRecord {
  purpose: SecretPromptRequest["purpose"];
  requestId: string;
  title: string;
  lines: string[];
  answered: boolean;
}

export class TestSecretPrompt implements SecretPrompt {
  readonly name = "test";
  readonly seen: PromptRecord[] = [];
  private secrets: ScriptedSecrets;

  constructor(secrets: ScriptedSecrets) {
    assertTestProfile("the in-process secret provider");
    this.secrets = secrets;
  }

  available(): boolean {
    return true;
  }

  /** Change what the next prompt will answer, e.g. to test a wrong password. */
  script(secrets: ScriptedSecrets): void {
    this.secrets = secrets;
  }

  async ask(request: SecretPromptRequest): Promise<SecretPromptResult> {
    const value =
      request.purpose === "recovery_phrase"
        ? this.secrets.recoveryPhrase
        : request.purpose === "private_key"
          ? this.secrets.privateKey
          : this.secrets.password;
    this.seen.push({
      purpose: request.purpose,
      requestId: request.requestId,
      title: request.title,
      lines: [...request.lines],
      answered: value !== undefined,
    });
    if (value === undefined) {
      return { ok: false, reason: "cancelled", detail: "nothing scripted for this prompt" };
    }
    const verdict = request.validate?.(value) ?? { ok: true };
    if (!verdict.ok) return { ok: false, reason: "rejected", detail: verdict.reason };
    return { ok: true, secret: value };
  }
}

/**
 * Install a scripted provider for the duration of a test. Returns it so the
 * test can assert which prompts were shown, and a `restore` to put back
 * whatever was there before.
 */
export function useTestSecrets(secrets: ScriptedSecrets): {
  prompt: TestSecretPrompt;
  restore: () => void;
} {
  assertTestProfile("the in-process secret provider");
  const prompt = new TestSecretPrompt(secrets);
  setSecretPrompt(prompt);
  return { prompt, restore: () => setSecretPrompt(undefined) };
}

/** A provider that refuses everything, for "nothing is signed" assertions. */
export function useNoSecrets(): { restore: () => void } {
  assertTestProfile("the in-process secret provider");
  setSecretPrompt({
    name: "test-refuses",
    available: () => true,
    ask: async () => ({ ok: false, reason: "cancelled" }),
  });
  return { restore: () => setSecretPrompt(undefined) };
}

/**
 * Build a vault for a fixture, with the password supplied in process rather
 * than typed. This is the only way the test suite and the devnet fixtures
 * create a wallet: they do NOT go through a password file, a raw key or any
 * other release secret path, because none of those exist any more.
 */
export async function createTestVault(options: {
  walletDir: string;
  password: string;
  /** Restore this phrase instead of generating one. */
  recoveryPhrase?: string;
  label?: string;
  /** TEST FUNDS ONLY: no wrong-password rate limiting (`make demo NO_LOCKOUT=1`). */
  demo?: boolean;
  env?: NodeJS.ProcessEnv;
}): Promise<{ address: string; recoveryPhrase: string }> {
  assertTestProfile("building a wallet vault for a fixture");
  const { VaultService } = await import("./service.ts");
  const vault = new VaultService({ walletDir: options.walletDir, env: options.env });
  if (options.recoveryPhrase) {
    const { account } = await vault.restoreVault(options.recoveryPhrase, options.password, {
      label: options.label,
      replace: true,
      demo: options.demo,
    });
    return { address: account.address, recoveryPhrase: options.recoveryPhrase };
  }
  const { account, recoveryPhrase } = await vault.createVault(options.password, { label: options.label, demo: options.demo });
  return { address: account.address, recoveryPhrase };
}

/** The fixture's recovery phrase, so a test can set the shielded side up too. */
export async function testRecoveryPhrase(options: {
  walletDir: string;
  password: string;
  env?: NodeJS.ProcessEnv;
}): Promise<string> {
  assertTestProfile("reading a fixture's recovery phrase");
  const { VaultService } = await import("./service.ts");
  const vault = new VaultService({ walletDir: options.walletDir, env: options.env });
  return vault.exportRecoveryPhrase(options.password);
}

/** The fixture vault's shielded secret, to build a Railgun signer the vault can unlock. */
export async function testShieldedSecret(options: {
  walletDir: string;
  password: string;
  env?: NodeJS.ProcessEnv;
}): Promise<string> {
  assertTestProfile("reading a fixture's shielded secret");
  const { VaultService } = await import("./service.ts");
  const vault = new VaultService({ walletDir: options.walletDir, env: options.env });
  return vault.withShieldedSecret(options.password, (secret) => secret);
}
