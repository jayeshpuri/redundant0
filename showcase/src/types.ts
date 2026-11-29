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
  status: "passed" | "failed";
  startedAt: string;
  durationMs: number;
  steps: StepResult[];
  notes: string[];
  error?: string;
}

export interface MethodContext {
  scenarioId: string;
  phase: ScenarioPhase;
  signal: AbortSignal;
  values: Record<string, unknown>;
  notes: string[];
  resources: Map<string, unknown>;
  artifactsDir: string;
  addCleanup(cleanup: () => void | Promise<void>): void;
}

export type ShowcaseMethod = (
  input: Record<string, unknown>,
  context: MethodContext,
) => unknown | Promise<unknown>;
