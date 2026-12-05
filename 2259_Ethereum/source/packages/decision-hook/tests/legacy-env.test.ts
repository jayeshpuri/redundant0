/**
 * Settings from before the rename (OPTIMUS_*) still apply under their new
 * DECISION_HOOK_* names; a new-style value always wins.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

test("OPTIMUS_* settings are copied to DECISION_HOOK_* unless the new name is set", async () => {
    process.env.OPTIMUS_LEGACY_ONLY_TEST = "old";
    delete process.env.DECISION_HOOK_LEGACY_ONLY_TEST;
    process.env.OPTIMUS_BOTH_SET_TEST = "old";
    process.env.DECISION_HOOK_BOTH_SET_TEST = "new";

    await import("../src/legacy-env.ts");

    assert.equal(process.env.DECISION_HOOK_LEGACY_ONLY_TEST, "old");
    assert.equal(process.env.DECISION_HOOK_BOTH_SET_TEST, "new", "the new name wins");
});

test("the guard's config module applies the legacy names before reading them", async () => {
    const source = await import("node:fs").then((fs) =>
        fs.readFileSync(new URL("../src/config.ts", import.meta.url), "utf8"),
    );
    const firstImport = source.split("\n").find((line) => line.startsWith("import "));
    assert.equal(firstImport, 'import "./legacy-env.ts";');
});
