import assert from "node:assert/strict";
import { test } from "node:test";

import notifications from "../src/index.ts";

test("notifications registers the test command", () => {
    const commands = new Map<string, unknown>();
    const pi = {
        registerCommand(name: string, definition: unknown) {
            commands.set(name, definition);
        },
        registerTool() {},
        registerFlag() {},
        registerShortcut() {},
        on() {},
        getFlag() {
            return false;
        },
    };

    notifications(pi as never);

    assert.ok(commands.has("notify-test"));
});
