/**
 * Offline checks of the E2E showcase harness (no model, no chain).
 *
 * - The results index (`tests/results.json`) listed `screen.txt` and
 *   `session.html` for every case, although screen.txt exists only for TUI
 *   cases and session.html only when the case exports: 25 dead links. The
 *   runner now lists only files that exist, and the committed indexes are
 *   checked here.
 * - Every case file loads and uses only registered methods.
 */
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { loadScenarios } from "../src/config.ts";
import { resolveMethod } from "../src/methods/index.ts";
import { runScenario } from "../src/runner.ts";
import type { ScenarioConfig } from "../src/types.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

function scenario(id: string): ScenarioConfig {
  return {
    version: 1,
    id,
    title: "index test",
    timeoutMs: 10_000,
    given: [],
    when: [{ use: "report.note", with: { message: "ran" } }],
    then: [{ use: "report.note", with: { message: "checked" } }],
    sourceFile: join(ROOT, "tests", "cases", `${id}.yml`),
  };
}

test("results index lists only artifacts that exist (screen.txt and session.html are optional)", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "showcase-index-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const resultsRoot = join(dir, "results");
  const resultsFile = join(dir, "results.json");

  await runScenario(scenario("rpc-like"), { resultsRoot, resultsFile });
  // A TUI case leaves screen.txt; simulate one written before the index is updated.
  mkdirSync(join(resultsRoot, "tui-like"), { recursive: true });
  writeFileSync(join(resultsRoot, "tui-like", "screen.txt"), "=== agent ===\n");
  await runScenario(scenario("tui-like"), { resultsRoot, resultsFile });

  const index = JSON.parse(readFileSync(resultsFile, "utf8")) as Array<{
    id: string;
    artifacts: Record<string, string>;
  }>;
  const artifacts = Object.fromEntries(
    index.map((entry) => [entry.id, entry.artifacts]),
  );
  assert.deepEqual(Object.keys(artifacts["rpc-like"]!).sort(), [
    "chat",
    "result",
    "summary",
  ]);
  assert.deepEqual(Object.keys(artifacts["tui-like"]!).sort(), [
    "chat",
    "result",
    "screen",
    "summary",
  ]);
  for (const entry of index) {
    for (const path of Object.values(entry.artifacts))
      assert.ok(existsSync(resolve(path)), path);
  }
});

test("committed results indexes point only at files that exist", () => {
  const indexes = [join(ROOT, "tests", "results.json")];
  for (const name of readdirSync(join(ROOT, "tests"))) {
    if (!name.startsWith("results-ablation")) continue;
    for (const variant of readdirSync(join(ROOT, "tests", name), {
      withFileTypes: true,
    })) {
      const file = join(ROOT, "tests", name, variant.name, "results.json");
      if (variant.isDirectory() && existsSync(file)) indexes.push(file);
    }
  }
  const missing: string[] = [];
  for (const file of indexes) {
    const index = JSON.parse(readFileSync(file, "utf8")) as Array<{
      id: string;
      artifacts?: Record<string, string>;
    }>;
    for (const entry of index) {
      for (const path of Object.values(entry.artifacts ?? {})) {
        if (!existsSync(join(ROOT, path))) missing.push(`${entry.id}: ${path}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});

test("every case file loads and uses only registered methods", () => {
  for (const config of loadScenarios(join(ROOT, "tests", "cases"))) {
    for (const step of [...config.given, ...config.when, ...config.then]) {
      assert.doesNotThrow(
        () => resolveMethod(step.use),
        `${config.id}: ${step.use}`,
      );
    }
  }
});
