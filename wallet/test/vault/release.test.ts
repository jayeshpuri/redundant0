/**
 * The release boundary.
 *
 * A release process must refuse every shortcut that could produce a
 * signature without a human: raw keys, password files, passphrase files,
 * unattended unlock and the Tor bypass. The capability profile is fixed per
 * process, so each case runs in its own child with the release entry point's
 * declaration, not this test process's `test` profile.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { assertTestProfile, declareProfile, profile, resetProfileForTests } from "../../src/vault/release.ts";

const ROOT = new URL("../../../", import.meta.url).pathname;
const temps: string[] = [];

function freshDir(): string {
  const made = mkdtempSync(join(tmpdir(), "pi-release-"));
  temps.push(made);
  return made;
}

after(() => {
  for (const path of temps) rmSync(path, { recursive: true, force: true });
});

/** Run a snippet in a child that declares the release profile first. */
function inReleaseProcess(code: string, env: Record<string, string> = {}): { ok: boolean; output: string } {
  const script = `import "${ROOT}wallet/src/vault/boot-release.ts";\n${code}`;
  try {
    const stdout = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8",
      timeout: 60_000,
      // No NODE_OPTIONS: the test preloader would declare the test profile.
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, output: stdout };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; message?: string };
    return { ok: false, output: `${failure.stdout ?? ""}${failure.stderr ?? ""}${failure.message ?? ""}` };
  }
}

test("the profile defaults to release, tightens freely, and never loosens", () => {
  // This process is "test" (declared by test-env.mjs).
  assert.equal(profile(), "test");

  // Tightening is always allowed: a release entry point spawned by this
  // harness inherits NODE_OPTIONS, so it must be able to strip the test
  // capabilities back off.
  declareProfile("release");
  assert.equal(profile(), "release");
  assert.throws(() => declareProfile("test"), /cannot be loosened|already been read/i);

  resetProfileForTests();
  assert.equal(profile(), "release", "an undeclared profile is release: the strict path is the default");
  assert.throws(
    () => declareProfile("test"),
    /cannot be declared afterwards/,
    "once something has acted on release, it cannot be downgraded",
  );

  // Put this process back the way the harness left it.
  resetProfileForTests();
  declareProfile("test");
  assert.equal(profile(), "test");
});

test("test-only capabilities are refused in a release process", () => {
  const release = inReleaseProcess(`
    const { assertTestProfile, profile } = await import("${ROOT}wallet/src/vault/release.ts");
    if (profile() !== "release") throw new Error("expected release, got " + profile());
    try {
      assertTestProfile("the in-process secret provider");
      console.log("NOT REFUSED");
    } catch (error) {
      console.log("REFUSED: " + error.message);
    }
  `);
  assert.ok(release.ok, release.output);
  assert.match(release.output, /REFUSED: .*only under the test capability profile/);

  // And in this (test) process it is allowed.
  assert.doesNotThrow(() => assertTestProfile("the in-process secret provider"));
});

test("a release process refuses to export a raw private key from the vault", () => {
  const dir = freshDir();
  // Build the vault here, under the test profile.
  const result = inReleaseProcess(`
    const { VaultService } = await import("${ROOT}wallet/src/vault/service.ts");
    const vault = new VaultService({ walletDir: ${JSON.stringify(dir)} });
    await vault.createVault("correct horse battery staple 7");
    const account = vault.selectedAccount();
    try {
      await vault.exportPrivateKey(account.address, "correct horse battery staple 7");
      console.log("NOT REFUSED");
    } catch (error) {
      console.log("REFUSED: " + error.message);
    }
  `, { WALLET_VAULT_SCRYPT_N: "1024" });
  assert.ok(result.ok, result.output);
  assert.match(result.output, /REFUSED: .*only under the test capability profile/);
});

test("WALLET_PRIVATE_KEY and WALLET_KEY_FILE are no longer read by anything", () => {
  const result = inReleaseProcess(`
    const config = await import("${ROOT}wallet/src/mcp/config.ts");
    console.log("readPrivateKey:" + typeof config.readPrivateKey);
    const loaded = config.loadConfig({ WALLET_DIR: "/tmp/pi-nowhere", WALLET_KEY_FILE: "/tmp/pi-key" });
    console.log("keyFile:" + ("keyFile" in loaded));
  `);
  assert.ok(result.ok, result.output);
  assert.match(result.output, /readPrivateKey:undefined/, "the raw-key reader must be gone");
  assert.match(result.output, /keyFile:false/, "the config must have no key file");
});

test("the shielded signer refuses an unattended passphrase in a release process", () => {
  const dir = freshDir();
  const passphraseFile = join(dir, "passphrase");
  writeFileSync(passphraseFile, "a test passphrase 12\n", { mode: 0o600 });

  const result = inReleaseProcess(`
    const { loadConfig } = await import("${ROOT}wallet/src/shielded/config.ts");
    console.log("release:" + loadConfig(process.env).release);
  `, { WALLET_SIGNER_PASSPHRASE_FILE: passphraseFile });
  assert.ok(result.ok, result.output);
  assert.match(result.output, /release:true/, "a release process must report itself as release");

  // The CLI path refuses the variable outright.
  const refused = inReleaseProcess(`
    const { refuseUnattendedPassphrase } = await import("${ROOT}wallet/src/cli/runtime.ts");
    try {
      refuseUnattendedPassphrase(process.env);
      console.log("NOT REFUSED");
    } catch (error) {
      console.log("REFUSED: " + error.message);
    }
  `, { WALLET_SIGNER_PASSPHRASE_FILE: passphraseFile });
  assert.ok(refused.ok, refused.output);
  assert.match(refused.output, /REFUSED: .*no longer read/);
});

test("the Tor bypass is refused in a release process, before any network use", () => {
  const result = inReleaseProcess(`
    const { loadConfig } = await import("${ROOT}wallet/src/shielded/config.ts");
    const { assertTransport } = await import("${ROOT}wallet/src/shielded/tor.ts");
    const cfg = loadConfig(process.env);
    console.log("breakglass:" + cfg.torBreakglass + " release:" + cfg.release);
    try {
      await assertTransport(cfg, { probeExit: false });
      console.log("NOT REFUSED");
    } catch (error) {
      console.log("REFUSED: " + error.message);
    }
  `, {
    WALLET_SIGNER_TOR_BREAKGLASS: "1",
    // Point the SOCKS check at a closed port so a real Tor on this machine
    // cannot make the test pass for the wrong reason.
    WALLET_SIGNER_TOR_SOCKS: "127.0.0.1:1",
  });
  assert.ok(result.ok, result.output);
  assert.match(result.output, /breakglass:true release:true/);
  assert.match(result.output, /REFUSED: .*refused/, "the bypass must not be honoured");
  assert.doesNotMatch(result.output, /NOT REFUSED/);
});

test("WALLET_SIGNER_RELEASE in the environment cannot weaken a release process", () => {
  const result = inReleaseProcess(`
    const { loadConfig } = await import("${ROOT}wallet/src/shielded/config.ts");
    console.log("release:" + loadConfig(process.env).release);
  `, { WALLET_SIGNER_RELEASE: "0", WALLET_SIGNER_DEMO: "1" });
  assert.ok(result.ok, result.output);
  assert.match(
    result.output,
    /release:true/,
    "release must come from the entry point, not from WALLET_SIGNER_RELEASE",
  );
});

test("a release process cannot create a vault without the password rate limit", () => {
  const dir = freshDir();
  const result = inReleaseProcess(`
    const { VaultService } = await import("${ROOT}wallet/src/vault/service.ts");
    const vault = new VaultService({ walletDir: ${JSON.stringify(dir)} });
    try {
      await vault.createVault("correct horse battery staple 7", { demo: true });
      console.log("NOT REFUSED");
    } catch (error) {
      console.log("REFUSED: " + error.message);
    }
  `, { WALLET_VAULT_SCRYPT_N: "1024" });
  assert.ok(result.ok, result.output);
  assert.match(result.output, /REFUSED: .*only under the test capability profile/);
});
