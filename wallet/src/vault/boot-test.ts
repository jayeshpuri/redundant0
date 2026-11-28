/**
 * Import FIRST in developer tooling and test fixtures that genuinely need a
 * capability the release wallet refuses - today that means handing a raw key
 * to a third-party library, and building vaults for test fixtures.
 *
 * Importing this is a deliberate, visible act in a script a developer runs.
 * No release entry point imports it, and because the profile is fixed by the
 * first declaration, a release process that has already started cannot be
 * moved into this profile afterwards.
 */
import { declareProfile } from "./release.ts";

declareProfile("test");
