/**
 * The release boundary.
 *
 * The plan is explicit that a runtime `WALLET_SIGNER_RELEASE=1` toggle is not a
 * sufficient boundary: an omitted or inherited environment value must never be
 * able to weaken the wallet. So the capability profile is a property of the
 * entry point, declared once, in code, before anything else runs - and the
 * default, when nothing declares anything, is `release`.
 *
 * - Release entry points (`wallet/src/mcp/server.ts`, `wallet/src/cli.ts`)
 *   import `./boot-release.ts` as their very first import. ESM evaluates
 *   imports in order, so the profile is fixed before any networking, signer or
 *   vault module is even loaded.
 * - The test harness declares `test` from `test-env.mjs`, which Node preloads
 *   via `--import` ahead of every test module.
 * - Whoever declares first wins; a second, different declaration throws. A
 *   release process can therefore never be downgraded mid-flight, and reading
 *   the profile before it is declared pins it to `release`.
 *
 * `test` only unlocks the in-process password provider used by the suite and
 * the devnet fixtures (see `./testing.ts`). It is not a "demo mode": no
 * passphrase file, no raw key, no Tor bypass is reachable from any profile.
 */
export type CapabilityProfile = "release" | "test";

let declared: CapabilityProfile | undefined;
let frozen = false;

/**
 * Fix this process's capability profile.
 *
 * The rule is one-way: a process can always be TIGHTENED to `release`, and
 * can never be LOOSENED to `test`. That matters because NODE_OPTIONS is
 * inherited, so a release entry point spawned by a test harness would
 * otherwise start with the harness's `test` declaration already in place.
 * Declaring `release` from the entry point strips those capabilities back
 * off; nothing can put them back.
 */
export function declareProfile(profile: CapabilityProfile): void {
  if (declared === profile) return;
  if (profile === "release") {
    // Tightening. Always allowed, even after the profile has been read: it
    // only ever removes capabilities.
    declared = "release";
    return;
  }
  if (declared !== undefined) {
    throw new Error(
      `wallet capability profile is already "${declared}"; it cannot be loosened to "${profile}"`,
    );
  }
  if (frozen) {
    throw new Error(
      'wallet capability profile was already read as "release"; it cannot be declared afterwards',
    );
  }
  declared = profile;
}

/** The active profile. Unset means release: the strict path is the default. */
export function profile(): CapabilityProfile {
  if (declared === undefined) {
    // Pin it: once something has acted on "release", a later declaration of
    // "test" would silently change the rules underneath that decision.
    frozen = true;
    return "release";
  }
  return declared;
}

export function isRelease(): boolean {
  return profile() === "release";
}

/**
 * Refuse a capability that only the test profile may have. The message names
 * the capability so a misconfigured deployment fails loudly instead of
 * quietly signing with something it should not have.
 */
export function assertTestProfile(capability: string): void {
  if (profile() !== "test") {
    throw new Error(
      `${capability} is available only under the test capability profile; this process is "release".`,
    );
  }
}

/** Test-only: forget the declaration so each test file can set its own. */
export function resetProfileForTests(): void {
  declared = undefined;
  frozen = false;
}
