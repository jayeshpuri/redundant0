export interface DetectedSpan {
  start: number;
  end: number;
  category: string;
  score: number;
  source: "model" | "rule";
}

export interface AnonymizeResult {
  text: string;
  mapping: Record<string, string>;
  count: number;
  categories: Record<string, number>;
}

export interface SanitizeResult {
  value: unknown;
  mapping: Record<string, string>;
  truncated: boolean;
  scannedChars: number;
  omittedChars: number;
  count: number;
  categories: Record<string, number>;
  cacheHits: number;
  elapsedMs: number;
}

export interface EngineStatus {
  ready: boolean;
  fake?: boolean;
  maxChars?: number;
  error?: string;
  model?: string;
}

export interface PiiEngine {
  readonly ready: boolean;
  readonly status: EngineStatus;
  readonly mapping: Record<string, string>;
  load(): Promise<void>;
  anonymize(text: string): Promise<AnonymizeResult>;
  sanitize(value: unknown): Promise<SanitizeResult>;
  reset(): Promise<void>;
  dispose(): Promise<void>;
  importMapping(mapping: Record<string, string>): void;
}

export interface PiiReady {
  ready: boolean;
  degraded: boolean;
  fake?: boolean;
  initSeconds?: number;
  maxChars?: number;
  error?: string;
}
