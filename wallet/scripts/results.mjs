#!/usr/bin/env node
/**
 * Publish the latest attack-corpus run as committed results.
 *
 *   npm run test:wallet          # writes wallet/test/test-results/attacks.json (git-ignored)
 *   node wallet/scripts/results.mjs
 *
 * Copies attacks.json to wallet/docs/results/attacks.json and rewrites the
 * attack table in wallet/docs/results/RESULTS.md between the
 * `<!-- attacks:start -->` / `<!-- attacks:end -->` markers. Everything else
 * in RESULTS.md (suite counts, notes) is kept as written.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const source = join(root, "wallet", "test", "test-results", "attacks.json");
const outDir = join(root, "wallet", "docs", "results");
const resultsFile = join(outDir, "RESULTS.md");
const START = "<!-- attacks:start -->";
const END = "<!-- attacks:end -->";

if (!existsSync(source)) {
  console.error(`No ${source}; run \`npm run test:wallet\` first.`);
  process.exit(1);
}
const report = JSON.parse(readFileSync(source, "utf8"));
if (!Array.isArray(report.attacks) || report.attacks.length === 0) {
  console.error(`${source} has no attacks`);
  process.exit(1);
}

const cell = (value) => String(value ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
const passed = report.attacks.filter((attack) => attack.pass).length;
const table = [
  `Generated ${report.generatedAt} by \`wallet/test/mcp/attacks.test.ts\`: **${passed}/${report.attacks.length} pass**.`,
  "",
  "| ID | Attack | Layer | Expected | Observed | Pass | ms | Residual |",
  "|---|---|---|---|---|---|---|---|",
  ...report.attacks.map((a) =>
    `| ${cell(a.id)} | ${cell(a.name)} | ${cell(a.layer)} | ${cell(a.expected)} | ${cell(a.observed)} | ${a.pass ? "yes" : "**NO**"} | ${cell(a.costMs)} | ${cell(a.residual)} |`,
  ),
].join("\n");

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "attacks.json"), `${JSON.stringify(report, null, 2)}\n`);

const existing = existsSync(resultsFile)
  ? readFileSync(resultsFile, "utf8")
  : `# Test results\n\n## Attack corpus\n\n${START}\n${END}\n`;
if (!existing.includes(START) || !existing.includes(END)) {
  console.error(`${resultsFile} is missing the ${START} / ${END} markers`);
  process.exit(1);
}
const updated = `${existing.slice(0, existing.indexOf(START) + START.length)}\n${table}\n${existing.slice(existing.indexOf(END))}`;
writeFileSync(resultsFile, updated);
console.log(`Wrote ${join("wallet", "docs", "results", "attacks.json")} and updated RESULTS.md (${passed}/${report.attacks.length} pass).`);
if (passed !== report.attacks.length) process.exitCode = 1;
