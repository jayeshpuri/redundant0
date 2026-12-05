import assert from "node:assert/strict";
import { test } from "node:test";

import { loadScenario, loadScenarios, scenarioFiles, scenarioLabel } from "../src/config.ts";
import { runScenario } from "../src/runner.ts";

for (const scenario of loadScenarios()) {
    test(scenarioLabel(scenario), { timeout: scenario.timeoutMs + 2_000 }, async () => {
        const result = await runScenario(scenario);
        assert.equal(result.status, "passed", result.error);
    });
}

test("example scenario configurations are valid", () => {
    for (const file of scenarioFiles("tests/examples")) loadScenario(file);
});
