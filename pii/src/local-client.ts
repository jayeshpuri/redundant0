/**
 * In-process replacement for the former Python sidecar client.
 *
 * Keeps the same request surface used by the guard and the runtime:
 * start / waitReady / request / stop / running / ready / status.
 */

import { RulesPiiEngine, OnnxPiiEngine } from "./engine/index.ts";
import type {
  AnonymizeResult,
  PiiEngine,
  PiiReady,
  SanitizeResult,
} from "./engine/types.ts";

class PiiTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PiiTimeoutError";
  }
}

export interface LocalPiiClientOptions {
  modelDir?: string;
  maxChars?: number;
  fake?: boolean;
  startTimeoutMs?: number;
  /** Called once when a loaded ONNX engine fails inference and rules take over. */
  onFallback?: (message: string) => void;
}

export class LocalPiiClient {
  private readonly options: LocalPiiClientOptions;
  private engine: PiiEngine | undefined;
  private startPromise: Promise<PiiReady> | undefined;
  private readyInfo: PiiReady | undefined;
  private runningFlag = false;

  constructor(options: LocalPiiClientOptions = {}) {
    this.options = options;
  }

  get running(): boolean {
    return this.runningFlag;
  }

  get ready(): boolean {
    return this.readyInfo?.ready === true;
  }

  get status(): PiiReady | undefined {
    return this.readyInfo;
  }

  start(): Promise<PiiReady> {
    if (this.runningFlag && this.startPromise) return this.startPromise;

    const fake =
      this.options.fake === true || process.env.PI_PII_FAKE === "1";
    const started = Date.now();
    this.runningFlag = true;

    this.startPromise = (async () => {
      let engine: PiiEngine;
      let warning: string | undefined;

      if (fake) {
        const rules = new RulesPiiEngine({ maxChars: this.options.maxChars });
        await this.loadWithTimeout(rules);
        engine = rules;
      } else {
        const onnx = new OnnxPiiEngine({
          maxChars: this.options.maxChars,
          modelDir: this.options.modelDir,
        });
        try {
          await this.loadWithTimeout(onnx);
          engine = onnx;
        } catch (error) {
          if (process.env.PI_PII_ALLOW_RULES_FALLBACK === "0") throw error;
          warning = error instanceof Error ? error.message : String(error);
          const rules = new RulesPiiEngine({ maxChars: this.options.maxChars });
          await this.loadWithTimeout(rules);
          engine = rules;
        }
      }

      this.engine = engine;
      this.readyInfo = {
        ready: true,
        degraded: false,
        fake: engine instanceof RulesPiiEngine,
        initSeconds: (Date.now() - started) / 1000,
        maxChars: this.options.maxChars,
        error: warning,
      };
      return this.readyInfo;
    })();

    this.startPromise.catch(() => {
      this.runningFlag = false;
      this.readyInfo = {
        ready: false,
        degraded: true,
        error: "PII engine failed to start",
      };
    });

    return this.startPromise;
  }

  private async loadWithTimeout(engine: PiiEngine): Promise<void> {
    if (this.ready) return;
    const timeoutMs = this.options.startTimeoutMs ?? 15 * 60_000;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new PiiTimeoutError("PII model did not load in time")),
        timeoutMs,
      );
      timer.unref?.();
    });
    try {
      await Promise.race([engine.load(), timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async waitReady(timeoutMs: number): Promise<PiiReady> {
    if (this.readyInfo?.ready) return this.readyInfo;
    if (!this.startPromise) throw new Error("PII engine was not started");
    const start = this.startPromise;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new PiiTimeoutError(
              `PII models are still loading (waited ${Math.round(timeoutMs / 1000)}s)`,
            ),
          ),
        timeoutMs,
      );
      timer.unref?.();
    });
    try {
      return await Promise.race([start, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async fallbackToRules(error: unknown): Promise<RulesPiiEngine | undefined> {
    if (process.env.PI_PII_ALLOW_RULES_FALLBACK === "0") return undefined;
    if (this.engine instanceof RulesPiiEngine) return this.engine;

    const message = error instanceof Error ? error.message : String(error);
    const rules = new RulesPiiEngine({ maxChars: this.options.maxChars });
    await rules.load();
    rules.importMapping(this.engine?.mapping ?? {});
    this.engine = rules;
    this.readyInfo = {
      ...(this.readyInfo ?? { ready: true, degraded: false }),
      fake: true,
      error: message,
    };
    this.options.onFallback?.(message);
    return rules;
  }

  async request<T>(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<T> {
    const engine = this.engine;
    if (!engine) throw new Error("PII engine is not running");

    const runOn = async (target: PiiEngine): Promise<T> => {
      if (method === "anonymize") {
        return (await target.anonymize(String(params.text ?? ""))) as T;
      }
      if (method === "sanitize") {
        return (await target.sanitize(params.value)) as T;
      }
      if (method === "reset") {
        await target.reset();
        return {} as T;
      }
      throw new Error(`Unknown PII method: ${method}`);
    };

    const runWithLimits = async (target: PiiEngine): Promise<T> => {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new PiiTimeoutError(`PII ${method} timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
        timer.unref?.();
      });

      let abortHandler: (() => void) | undefined;
      const aborted = new Promise<never>((_resolve, reject) => {
        if (!signal) return;
        if (signal.aborted) {
          reject(new Error(`PII ${method} cancelled`));
          return;
        }
        abortHandler = () => reject(new Error(`PII ${method} cancelled`));
        signal.addEventListener("abort", abortHandler, { once: true });
      });

      try {
        return await Promise.race([runOn(target), timeout, aborted]);
      } finally {
        if (timer) clearTimeout(timer);
        if (signal && abortHandler) signal.removeEventListener("abort", abortHandler);
      }
    };

    try {
      return await runWithLimits(engine);
    } catch (error) {
      if (error instanceof PiiTimeoutError || signal?.aborted) throw error;
      const rules = await this.fallbackToRules(error);
      if (!rules) throw error;
      return await runWithLimits(rules);
    }
  }

  async stop(): Promise<void> {
    const engine = this.engine;
    this.engine = undefined;
    this.runningFlag = false;
    this.startPromise = undefined;
    this.readyInfo = undefined;
    await engine?.dispose();
  }
}

export type { AnonymizeResult as PiiAnonymizeResult, SanitizeResult as PiiSanitizeResult };
