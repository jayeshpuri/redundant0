import assert from "node:assert/strict";
import { test } from "node:test";

import { promptDependencyFix, promptPermission, type UiContextLike } from "../src/ui.ts";

function fakeContext(options: { hasUI?: boolean; choose?: string | undefined }): UiContextLike & { offered: string[] } {
    const offered: string[] = [];
    const choose = "choose" in options ? options.choose : undefined;
    return {
        offered,
        hasUI: options.hasUI ?? true,
        ui: {
            select: async (_title, choices) => {
                offered.push(...choices);
                return "choose" in options ? choose : choices[0];
            },
            confirm: async () => false,
            notify: () => {},
        },
    };
}

test("dependency prompt offers an install action when a command exists", async () => {
    const ctx = fakeContext({});
    const choice = await promptDependencyFix(ctx, {
        errors: ["bubblewrap (bwrap) not installed"],
        installCommand: "sudo apt-get install -y bubblewrap socat",
    });

    assert.equal(choice, "install");
    assert.ok(ctx.offered.some((label) => /Install dependencies now/.test(label)));
    assert.ok(ctx.offered.some((label) => /Disable the sandbox/.test(label)));
});

test("dependency prompt omits install without a command", async () => {
    const ctx = fakeContext({});
    const choice = await promptDependencyFix(ctx, {
        errors: ["bubblewrap cannot mount a private /proc"],
        hint: "Grant namespace privileges.",
    });

    assert.equal(choice, "show");
    assert.equal(
        ctx.offered.some((label) => /Install dependencies now/.test(label)),
        false,
    );
});

test("dependency prompt maps a cancelled selection to show-only", async () => {
    const ctx = fakeContext({ choose: undefined });
    const choice = await promptDependencyFix(ctx, {
        errors: ["missing"],
        installCommand: "sudo apt-get install -y bubblewrap socat",
    });
    assert.equal(choice, "show");
});

test("non-interactive contexts never install", async () => {
    const ctx = fakeContext({ hasUI: false });
    const choice = await promptDependencyFix(ctx, {
        errors: ["missing"],
        installCommand: "sudo apt-get install -y bubblewrap socat",
    });
    assert.equal(choice, "show");
    assert.equal(ctx.offered.length, 0);
});

test("restricted permission prompts only offer the allowed scopes", async () => {
    const ctx = fakeContext({});
    const result = await promptPermission(ctx, {
        kind: "read",
        target: "/srv/private/notes.txt",
        timeoutSeconds: 0,
        allowProject: true,
        reason: "path is in denyRead",
        note: "Approving overrides the deny for this session only.",
        scopes: ["abort", "session"],
    });

    assert.deepEqual(ctx.offered, ["Abort (keep blocked)", "Allow for this session only"]);
    assert.equal(result.scope, "abort");
    assert.match(result.value, /notes\.txt$/);
});

test("unrestricted prompts can offer project and global scopes", async () => {
    const ctx = fakeContext({});
    await promptPermission(ctx, {
        kind: "write",
        target: "/project/file.txt",
        timeoutSeconds: 0,
        allowProject: true,
    });

    assert.ok(ctx.offered.some((label) => /this project/i.test(label)));
    assert.ok(ctx.offered.some((label) => /all projects/i.test(label)));
});

test("network prompts never offer the project scope", async () => {
    const ctx = fakeContext({});
    await promptPermission(ctx, {
        kind: "domain",
        target: "api.example.com",
        timeoutSeconds: 0,
        allowProject: true,
    });

    assert.equal(
        ctx.offered.some((label) => /this project/i.test(label)),
        false,
    );
    assert.ok(ctx.offered.some((label) => /all projects/i.test(label)));
});
