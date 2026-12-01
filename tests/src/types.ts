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
