import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { relative, resolve } from "node:path";

import { interpolate } from "./interpolate.ts";
import { resolveMethod } from "./methods/index.ts";
import type { ScenarioConfig, ScenarioResult, StepResult } from "./types.ts";

export interface RunOptions {
  artifactsDir?: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function redactHostPaths(value: string): string {
  let redacted = value.split(process.cwd()).join("<repo>");
  if (process.env.HOME) redacted = redacted.split(process.env.HOME).join("<home>");
  const temporaryHome = new RegExp(`${escapeRegExp(resolve(tmpdir(), "re0-showcase-"))}[^/\\\\\s]+`, "g");
  return redacted.replace(temporaryHome, "<showcase-home>");
}

function artifactJson(result: ScenarioResult): string {
  return JSON.stringify(result, (_key, value) => typeof value === "string" ? redactHostPaths(value) : value, 2);
}

function writeResult(result: ScenarioResult, directory: string): void {
  mkdirSync(directory, { recursive: true });
  writeFileSync(resolve(directory, `${result.id}.json`), `${artifactJson(result)}\n`, { mode: 0o600 });
}

export async function runScenario(
  scenario: ScenarioConfig,
  options: RunOptions = {},
): Promise<ScenarioResult> {
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const steps: StepResult[] = [];
  const notes: string[] = [];
  const values: Record<string, unknown> = {};
  const resources = new Map<string, unknown>();
  const cleanups: Array<() => void | Promise<void>> = [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Scenario timed out after ${scenario.timeoutMs}ms`)), scenario.timeoutMs);
  const artifactsDir = resolve(options.artifactsDir ?? process.env.SHOWCASE_ARTIFACTS_DIR ?? "showcase/artifacts");

  let failure: string | undefined;
  try {
    for (const phase of ["given", "when", "then"] as const) {
      for (const step of scenario[phase]) {
        if (controller.signal.aborted) throw controller.signal.reason;
        const method = resolveMethod(step.use);
        const input = interpolate(step.with ?? {}, values) as Record<string, unknown>;
        const stepStarted = performance.now();
        const stepController = new AbortController();
        const abortStep = () => stepController.abort(controller.signal.reason);
        controller.signal.addEventListener("abort", abortStep, { once: true });
        const stepTimer = step.timeoutMs === undefined ? undefined : setTimeout(
          () => stepController.abort(new Error(`${step.use} timed out after ${step.timeoutMs}ms`)),
          step.timeoutMs,
        );
        const execution = method(input, {
          scenarioId: scenario.id,
          phase,
          signal: stepController.signal,
          values,
          notes,
          resources,
          artifactsDir,
          addCleanup: (cleanup) => cleanups.push(cleanup),
        });
        const output = await Promise.race([
          execution,
          new Promise<never>((_resolve, reject) => {
            stepController.signal.addEventListener("abort", () => reject(stepController.signal.reason), { once: true });
          }),
        ]).finally(() => {
          if (stepTimer) clearTimeout(stepTimer);
          controller.signal.removeEventListener("abort", abortStep);
        });
        if (step.as) values[step.as] = output;
        steps.push({
          phase,
          method: step.use,
          ...(step.as ? { as: step.as } : {}),
          ...(step.timeoutMs ? { timeoutMs: step.timeoutMs } : {}),
          durationMs: Math.round((performance.now() - stepStarted) * 100) / 100,
          output,
        });
      }
    }
  } catch (error) {
    failure = errorMessage(error);
  } finally {
    clearTimeout(timer);
    for (const cleanup of cleanups.reverse()) {
      try {
        await cleanup();
      } catch (error) {
        failure ??= `Cleanup failed: ${errorMessage(error)}`;
      }
    }
  }

  const result: ScenarioResult = {
    id: scenario.id,
    title: scenario.title,
    sourceFile: relative(process.cwd(), scenario.sourceFile),
    status: failure ? "failed" : "passed",
    startedAt,
    durationMs: Math.round((performance.now() - started) * 100) / 100,
    steps,
    notes,
    ...(failure ? { error: failure } : {}),
  };
  writeResult(result, artifactsDir);
  return result;
}
