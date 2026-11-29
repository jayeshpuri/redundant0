import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { Terminal } from "@xterm/headless";
import type { IPty } from "node-pty";
import type { JsonAgentSessionEvent, RpcClient } from "@earendil-works/pi-coding-agent";

import type { MethodContext } from "../types.ts";

export interface RpcSession {
  kind: "rpc";
  client: RpcClient;
  events: Array<JsonAgentSessionEvent | Record<string, unknown>>;
  pending?: Promise<void>;
  disposeEvents?: () => void;
  home?: string;
  stopped: boolean;
}

export interface TuiSession {
  kind: "tui";
  process: IPty;
  terminal: Terminal;
  raw: string;
  disposeData?: () => void;
  home?: string;
  stopped: boolean;
}

export type ShowcaseSession = RpcSession | TuiSession;

export function showcaseSession(context: MethodContext, name: string): ShowcaseSession {
  const session = context.resources.get(name) as ShowcaseSession | undefined;
  if (!session || (session.kind !== "rpc" && session.kind !== "tui")) {
    throw new Error(`Unknown showcase session ${name}`);
  }
  return session;
}

export function requireString(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  if (typeof value !== "string" || !value.trim()) throw new Error(`${key} must be a non-empty string`);
  return value.trim();
}

export function optionalNumber(input: Record<string, unknown>, key: string, fallback: number): number {
  const value = input[key];
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${key} must be a positive number`);
  }
  return value;
}

export function sessionName(input: Record<string, unknown>): string {
  return requireString(input, "session");
}

export function registerSession(context: MethodContext, name: string, session: ShowcaseSession): void {
  if (context.resources.has(name)) throw new Error(`Showcase session ${name} already exists`);
  context.resources.set(name, session);
}

export function rpcSession(context: MethodContext, name: string): RpcSession {
  const session = showcaseSession(context, name);
  if (session.kind !== "rpc") throw new Error(`Showcase session ${name} is not an RPC session`);
  return session;
}

export function tuiSession(context: MethodContext, name: string): TuiSession {
  const session = showcaseSession(context, name);
  if (session.kind !== "tui") throw new Error(`Showcase session ${name} is not a TUI session`);
  return session;
}

export function isolatedEnvironment(input: Record<string, unknown>): { env: Record<string, string>; home?: string } {
  const inheritHome = input.inheritHome === true;
  const home = inheritHome ? undefined : mkdtempSync(join(tmpdir(), "re0-showcase-"));
  if (home) mkdirSync(join(home, ".pi", "agent"), { recursive: true, mode: 0o700 });

  const configured = input.env;
  if (configured !== undefined && (typeof configured !== "object" || configured === null || Array.isArray(configured))) {
    throw new Error("env must be an object of string values");
  }
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries((configured ?? {}) as Record<string, unknown>)) {
    if (typeof value !== "string") throw new Error(`env.${key} must be a string`);
    env[key] = value;
  }
  // Showcase fixtures must not download helper binaries implicitly. A live
  // case may explicitly set PI_OFFLINE=0 in its one configuration file.
  env.PI_OFFLINE ??= "1";
  if (home) {
    Object.assign(env, {
      HOME: home,
      PI_CODING_AGENT_DIR: join(home, ".pi", "agent"),
      WALLET_DIR: join(home, ".pi", "wallet"),
      CONTACTBOOK_FILE: join(home, ".pi", "contacts.json"),
      WALLET_APPROVAL_BRIDGE: join(home, ".pi", "wallet", "approval.json"),
      EGRESS_LOG_FILE: join(home, ".pi", "wallet", "egress.jsonl"),
    });
  }
  return { env, home };
}

export function removeIsolatedHome(home: string | undefined): void {
  if (!home) return;
  rmSync(home, { recursive: true, force: true });
}

export function piCliPath(): string {
  const entry = fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"));
  return resolve(dirname(entry), "bundle", "cli.js");
}

export function piArgs(input: Record<string, unknown>, includeModelOptions = false): string[] {
  const args = ["--no-extensions", "--approve"];
  if (input.noSession === true) args.unshift("--no-session");
  if (input.loadExtension !== false) args.push("--extension", resolve("index.ts"));
  if (includeModelOptions) {
    if (typeof input.provider === "string" && input.provider.trim()) args.push("--provider", input.provider.trim());
    if (typeof input.model === "string" && input.model.trim()) args.push("--model", input.model.trim());
    if (typeof input.thinking === "string" && input.thinking.trim()) args.push("--thinking", input.thinking.trim());
  }
  const extra = input.args;
  if (extra !== undefined) {
    if (!Array.isArray(extra) || !extra.every((value) => typeof value === "string")) {
      throw new Error("args must be an array of strings");
    }
    args.push(...extra);
  }
  return args;
}

export function safeArtifactPath(context: MethodContext, requested: unknown, fallback: string): string {
  const relativePath = requested === undefined ? fallback : String(requested);
  if (isAbsolute(relativePath)) throw new Error("Artifact output must be relative to the showcase artifacts directory");
  const target = resolve(context.artifactsDir, relativePath);
  const rel = relative(resolve(context.artifactsDir), target);
  if (!rel || rel === ".." || rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`)) {
    throw new Error("Artifact output must stay inside the showcase artifacts directory");
  }
  mkdirSync(dirname(target), { recursive: true });
  return target;
}

export function terminalScreen(session: TuiSession): string {
  const buffer = session.terminal.buffer.active;
  const lines: string[] = [];
  for (let row = 0; row < session.terminal.rows; row += 1) {
    lines.push(buffer.getLine(buffer.viewportY + row)?.translateToString(true) ?? "");
  }
  return lines.join("\n");
}
