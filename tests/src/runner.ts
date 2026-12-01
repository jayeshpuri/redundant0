import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { relative, resolve } from "node:path";

import { interpolate } from "./interpolate.ts";
import { collectEvidence, mergeEvidence, type SessionEvidence } from "./evidence.ts";
import { assertModelAvailable } from "./model.ts";
import { resolveMethod } from "./methods/index.ts";
import type { ScenarioConfig, ScenarioResult, StepResult } from "./types.ts";

export interface RunOptions {
    resultsRoot?: string;
    resultsFile?: string;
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
    const temporaryHome = new RegExp(`${escapeRegExp(resolve(tmpdir(), "re0-tests-"))}[^/\\\\\\s]+`, "g");
    return redacted.replace(temporaryHome, "<test-home>");
}

function artifactJson(value: unknown): string {
    return JSON.stringify(value, (_key, item) => (typeof item === "string" ? redactHostPaths(item) : item), 2);
}

function writeJson(path: string, value: unknown): void {
    writeFileSync(path, `${artifactJson(value)}\n`, { mode: 0o600 });
}

function cell(value: unknown): string {
    return JSON.stringify(value ?? null)
        .replace(/\|/g, "\\|")
        .replace(/`/g, "'")
        .slice(0, 400);
}

function summaryMarkdown(result: ScenarioResult): string {
    const lines: string[] = [
        `# ${result.title}`,
        "",
        `- Scenario: \`${result.id}\``,
        `- Category: ${result.category ?? "uncategorized"}`,
        `- Variant: ${result.variant ?? "unspecified"}`,
        `- Model: ${result.model ?? "Pi default"}`,
        `- Status: **${result.status}**`,
        `- Started: ${result.startedAt}`,
        `- Duration: ${result.durationMs}ms`,
        "",
        "## BDD steps",
        "",
        "| Phase | Method | Time (ms) | Output |",
        "| --- | --- | ---: | --- |",
    ];
    for (const step of result.steps) {
        lines.push(`| ${step.phase} | \`${step.method}\` | ${step.durationMs} | \`${cell(step.output)}\` |`);
    }
    lines.push("", "## Notes");
    lines.push(...(result.notes.length ? result.notes.map((note) => `- ${note}`) : ["- none"]));
    lines.push("", "## Failure diagnostics");
    lines.push(
        ...(result.diagnostics?.length
            ? result.diagnostics.map((item) => `- ${item.replace(/\n/g, "\n  ")}`)
            : ["- none"]),
    );
    if (result.error) lines.push("", `## Error`, "", `\`\`\`\n${result.error}\n\`\`\``);
    return `${lines.join("\n")}\n`;
}

function updateAggregate(file: string, result: ScenarioResult, taskDir: string): void {
    const previous = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as unknown) : [];
    const aggregate: Array<Record<string, unknown>> = Array.isArray(previous)
        ? (previous as Array<Record<string, unknown>>)
        : [];
    const entry = {
        id: result.id,
        title: result.title,
        sourceFile: result.sourceFile,
        category: result.category,
        variant: result.variant,
        model: result.model,
        status: result.status,
        startedAt: result.startedAt,
        durationMs: result.durationMs,
        error: result.error,
        diagnostics: result.diagnostics,
        artifacts: {
            result: relative(process.cwd(), resolve(taskDir, "result.json")),
            chat: relative(process.cwd(), resolve(taskDir, "chat.json")),
            session: relative(process.cwd(), resolve(taskDir, "session.html")),
            summary: relative(process.cwd(), resolve(taskDir, "summary.md")),
            screen: relative(process.cwd(), resolve(taskDir, "screen.txt")),
        },
    };
    const index = aggregate.findIndex((item) => item.id === result.id);
    if (index === -1) aggregate.push(entry);
    else aggregate[index] = entry;
    mkdirSync(resolve(file, ".."), { recursive: true });
    writeJson(file, aggregate);
}

export async function runScenario(scenario: ScenarioConfig, options: RunOptions = {}): Promise<ScenarioResult> {
    const startedAt = new Date().toISOString();
    const started = performance.now();
    const steps: StepResult[] = [];
    const notes: string[] = [];
    const diagnostics: string[] = [];
    const values: Record<string, unknown> = {};
    const resources = new Map<string, unknown>();
    const cleanups: Array<() => void | Promise<void>> = [];
    const controller = new AbortController();
    const timer = setTimeout(
        () => controller.abort(new Error(`Scenario timed out after ${scenario.timeoutMs}ms`)),
        scenario.timeoutMs,
    );
    const resultsRoot = resolve(options.resultsRoot ?? process.env.TESTS_RESULTS_DIR ?? "tests/results");
    const resultsFile = resolve(options.resultsFile ?? process.env.TESTS_RESULTS_FILE ?? "tests/results.json");
    const taskDir = resolve(resultsRoot, scenario.id);
    mkdirSync(taskDir, { recursive: true });

    let failure: string | undefined;
    let evidence: SessionEvidence = { rpc: [], tui: [] };
    try {
        const modelRef = scenario.model ? assertModelAvailable(scenario.model) : undefined;
        for (const phase of ["given", "when", "then"] as const) {
            for (const step of scenario[phase]) {
                if (controller.signal.aborted) throw controller.signal.reason;
                // Capture before each step so a later `tui.stop`/`pi.stop` cannot erase
                // the transcript from the evidence we persist.
                evidence = mergeEvidence(evidence, collectEvidence(resources));
                const method = resolveMethod(step.use);
                const input = interpolate(step.with ?? {}, values) as Record<string, unknown>;
                if (modelRef && (step.use === "pi.start" || step.use === "tui.start")) {
                    input.provider ??= modelRef.provider;
                    input.model ??= modelRef.model;
                }
                const stepStarted = performance.now();
                const stepController = new AbortController();
                const abortStep = () => stepController.abort(controller.signal.reason);
                controller.signal.addEventListener("abort", abortStep, { once: true });
                const stepTimer =
                    step.timeoutMs === undefined
                        ? undefined
                        : setTimeout(
                              () => stepController.abort(new Error(`${step.use} timed out after ${step.timeoutMs}ms`)),
                              step.timeoutMs,
                          );
                const execution = method(input, {
                    scenarioId: scenario.id,
                    phase,
                    signal: stepController.signal,
                    values,
                    notes,
                    diagnostics,
                    resources,
                    artifactsDir: taskDir,
                    addCleanup: (cleanup) => cleanups.push(cleanup),
                });
                const output = await Promise.race([
                    execution,
                    new Promise<never>((_resolve, reject) => {
                        stepController.signal.addEventListener("abort", () => reject(stepController.signal.reason), {
                            once: true,
                        });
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
        evidence = mergeEvidence(evidence, collectEvidence(resources));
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
        ...(scenario.category ? { category: scenario.category } : {}),
        ...(scenario.variant ? { variant: scenario.variant } : {}),
        ...(scenario.model ? { model: scenario.model } : {}),
        ...(diagnostics.length ? { diagnostics } : {}),
        ...(failure ? { error: failure } : {}),
    };
    writeJson(resolve(taskDir, "result.json"), result);
    writeJson(resolve(taskDir, "chat.json"), {
        rpc: evidence.rpc.map(({ session, events, entries }) => ({ session, events, entries })),
        tui: evidence.tui.map(({ session, entries }) => ({ session, entries })),
    });
    writeFileSync(resolve(taskDir, "summary.md"), summaryMarkdown(result), { mode: 0o600 });
    if (evidence.tui.length) {
        const screens = evidence.tui.map(({ session, screen }) => `=== ${session} ===\n${screen}`).join("\n\n");
        writeFileSync(resolve(taskDir, "screen.txt"), `${screens}\n`, { mode: 0o600 });
    }
    updateAggregate(resultsFile, result, taskDir);
    return result;
}
