import { loadServices } from "./configure.ts";
import { stopAllProcessesSync } from "./fixture-runtime.ts";
import { runFixtureSession } from "./fixture-session.ts";
import { stopProxySync } from "./proxy.ts";

/** Freed synchronously on normal completion and on SIGINT/SIGTERM. */
function stopAllSync(): void {
    stopProxySync();
    stopAllProcessesSync();
}

const requested = new Set(process.argv.slice(2));

// `-- <fixture_id>` starts just that fixture (and its nginx route) and waits;
// `-- <case_id>` runs the case, which starts/stops its own fixture.
const fixtureIds = [...requested].filter((id) => id in loadServices().fixtures);
if (fixtureIds.length > 0) {
    if (requested.size !== 1) {
        throw new Error("Run one fixture at a time: npm run showcase:run -- <fixture_id>");
    }
    try {
        await runFixtureSession(fixtureIds[0]);
    } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
    }
    stopAllSync();
    process.exit(0);
}

// Ctrl-C / kill in case mode: `exit` handlers free nginx and every fixture.
process.once("SIGINT", () => process.exit(130));
process.once("SIGTERM", () => process.exit(143));

// Import the case runner lazily: fixture mode must not need Pi/TUI deps.
const { loadScenarios, scenarioLabel } = await import("./config.ts");
const { runScenario } = await import("./runner.ts");
const scenarios = loadScenarios().filter((scenario) => requested.size === 0 || requested.has(scenario.id));
if (scenarios.length === 0) throw new Error(`No test scenarios matched: ${[...requested].join(", ")}`);

let failed = false;
try {
    for (const scenario of scenarios) {
        const result = await runScenario(scenario);
        console.log(
            `${result.status === "passed" ? "PASS" : "FAIL"} ${scenarioLabel(scenario)} (${result.durationMs}ms)`,
        );
        for (const note of result.notes) console.log(`  ${note}`);
        for (const diagnostic of result.diagnostics ?? []) console.log(`  diagnostic: ${diagnostic}`);
        if (result.error) console.error(`  ${result.error}`);
        failed ||= result.status === "failed";
    }
} finally {
    stopAllSync();
}
// Every artifact is on disk by now. Exit instead of waiting for the event
// loop to drain: a straggler handle (a pty or an MCP grandchild still holding
// an open approval) once kept 13 finished cases alive until the ablation
// runner's 20-minute kill.
process.exit(failed ? 1 : 0);
