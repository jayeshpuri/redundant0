import { loadScenarios, scenarioLabel } from "./config.ts";
import { runScenario } from "./runner.ts";

const requested = new Set(process.argv.slice(2));
const scenarios = loadScenarios().filter((scenario) => requested.size === 0 || requested.has(scenario.id));
if (scenarios.length === 0) throw new Error(`No test scenarios matched: ${[...requested].join(", ")}`);

let failed = false;
for (const scenario of scenarios) {
  const result = await runScenario(scenario);
  console.log(`${result.status === "passed" ? "PASS" : "FAIL"} ${scenarioLabel(scenario)} (${result.durationMs}ms)`);
  for (const note of result.notes) console.log(`  ${note}`);
  for (const diagnostic of result.diagnostics ?? []) console.log(`  diagnostic: ${diagnostic}`);
  if (result.error) console.error(`  ${result.error}`);
  failed ||= result.status === "failed";
}
if (failed) process.exitCode = 1;
