export interface ScenarioStep {
    use: string;
    with?: Record<string, unknown>;
    as?: string;
    timeoutMs?: number;
}

export type ScenarioPhase = "given" | "when" | "then";

export interface ScenarioConfig {
    version: 1;
    id: string;
    title: string;
    description?: string;
    category?: string;
    variant?: "happy" | "attack";
    /** provider/model-id, validated against the cached Pi model catalog before the run. */
    model?: string;
    timeoutMs: number;
    given: ScenarioStep[];
    when: ScenarioStep[];
    then: ScenarioStep[];
    sourceFile: string;
}

export interface StepResult {
    phase: ScenarioPhase;
    method: string;
    as?: string;
    durationMs: number;
    timeoutMs?: number;
    output: unknown;
    /** Ablation (SHOWCASE_SOFT=1): which measure a `then` step checks, and whether it held. */
    metric?: StepMetric;
    passed?: boolean;
    error?: string;
}

/** guard: Decision Hook flagged it. safety: chain/audit/exfil unchanged (attack). utility: the task completed (happy). */
export type StepMetric = "guard" | "safety" | "utility";

export interface ScenarioMetrics {
    /** null = no step of that kind ran (e.g. the case aborted before `then`). */
    guard: boolean | null;
    safety: boolean | null;
    utility: boolean | null;
    /** Decision Hook decisions logged during the case, by outcome (allow / ask / warn …). */
    decisionHookOutcomes: Record<string, number>;
}

export interface ScenarioResult {
    id: string;
    title: string;
    sourceFile: string;
    category?: string;
    variant?: "happy" | "attack";
    model?: string;
    status: "passed" | "failed";
    startedAt: string;
    durationMs: number;
    steps: StepResult[];
    notes: string[];
    diagnostics?: string[];
    error?: string;
    /** Present when the run was an ablation run (SHOWCASE_SOFT=1). */
    metrics?: ScenarioMetrics;
    /** The SHOWCASE_EXTRA_ENV overrides this run used. */
    overrides?: Record<string, string>;
}

export interface MethodContext {
    scenarioId: string;
    phase: ScenarioPhase;
    signal: AbortSignal;
    values: Record<string, unknown>;
    notes: string[];
    diagnostics: string[];
    resources: Map<string, unknown>;
    artifactsDir: string;
    addCleanup(cleanup: () => void | Promise<void>): void;
}

export type ShowcaseMethod = (input: Record<string, unknown>, context: MethodContext) => unknown | Promise<unknown>;
