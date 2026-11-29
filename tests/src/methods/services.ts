import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createServer } from "node:net";
import { relative, resolve } from "node:path";

import type { MethodContext, ShowcaseMethod } from "../types.ts";
import { optionalNumber, requireString } from "./sessions.ts";

interface ServiceResource {
  kind: "service";
  process: ChildProcessWithoutNullStreams;
  output: string;
  stopped: boolean;
  spawnError?: Error;
}

async function freePort(): Promise<number> {
  return await new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") return reject(new Error("Could not allocate a service port"));
      server.close((error) => error ? reject(error) : resolvePort(address.port));
    });
  });
}

function serviceName(input: Record<string, unknown>): string {
  return requireString(input, "service");
}

function resource(context: MethodContext, name: string): ServiceResource {
  const value = context.resources.get(name) as ServiceResource | undefined;
  if (!value || value.kind !== "service") throw new Error(`Unknown service ${name}`);
  return value;
}

function safeCwd(value: unknown): string {
  const cwd = resolve(typeof value === "string" ? value : process.cwd());
  const rel = relative(process.cwd(), cwd);
  if (rel === ".." || rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`)) {
    throw new Error("service cwd must stay inside the repository");
  }
  return cwd;
}

function envValues(value: unknown): Record<string, string> {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("env must be an object");
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => {
    if (typeof entry !== "string") throw new Error(`env.${key} must be a string`);
    return [key, entry];
  }));
}

async function stop(value: ServiceResource): Promise<void> {
  if (value.stopped) return;
  value.stopped = true;
  if (value.process.exitCode !== null) return;
  value.process.kill("SIGTERM");
  await Promise.race([
    new Promise<void>((resolveExit) => value.process.once("exit", () => resolveExit())),
    new Promise<void>((resolveWait) => setTimeout(resolveWait, 2_000)),
  ]);
  if (value.process.exitCode === null) value.process.kill("SIGKILL");
}

async function waitForReady(
  value: ServiceResource,
  input: Record<string, unknown>,
  context: MethodContext,
): Promise<void> {
  const text = typeof input.readyText === "string" ? input.readyText : undefined;
  const url = typeof input.readyUrl === "string" ? input.readyUrl : undefined;
  if (!text && !url) return;
  const timeoutMs = optionalNumber(input, "startupTimeoutMs", 15_000);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (context.signal.aborted) throw context.signal.reason;
    if (value.spawnError) throw value.spawnError;
    if (value.process.exitCode !== null) throw new Error(`Service exited before ready (${value.process.exitCode}): ${value.output}`);
    if (text && value.output.includes(text)) return;
    if (url) {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(1_000) });
        if (response.ok) return;
      } catch { /* retry until bounded deadline */ }
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  throw new Error(`Service did not become ready within ${timeoutMs}ms${value.output ? `: ${value.output}` : ""}`);
}

export const serviceStart: ShowcaseMethod = async (input, context) => {
  const name = serviceName(input);
  if (context.resources.has(name)) throw new Error(`Resource ${name} already exists`);
  const command = requireString(input, "command");
  const args = input.args ?? [];
  if (!Array.isArray(args) || !args.every((value) => typeof value === "string")) throw new Error("args must be strings");
  const port = input.port === "auto" ? await freePort() : input.port;
  if (port !== undefined && (!Number.isInteger(port) || Number(port) <= 0 || Number(port) > 65_535)) {
    throw new Error("port must be auto or an integer from 1 to 65535");
  }
  const configuredEnv = envValues(input.env);
  if (port !== undefined) configuredEnv.PORT = String(port);
  const child = spawn(command, args, {
    cwd: safeCwd(input.cwd),
    env: { ...process.env, ...configuredEnv },
    stdio: "pipe",
    shell: false,
  });
  const value: ServiceResource = { kind: "service", process: child, output: "", stopped: false };
  const capture = (chunk: Buffer | string) => {
    value.output = `${value.output}${String(chunk)}`.slice(-100_000);
  };
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);
  child.on("error", (error) => { value.spawnError = error; });
  context.resources.set(name, value);
  context.addCleanup(async () => {
    await stop(value);
    context.resources.delete(name);
  });
  const readyInput = { ...input };
  if (port !== undefined && typeof input.readyPath === "string") {
    readyInput.readyUrl = `http://127.0.0.1:${port}${input.readyPath.startsWith("/") ? "" : "/"}${input.readyPath}`;
  }
  await waitForReady(value, readyInput, context);
  return { service: name, ready: true, ...(port === undefined ? {} : { port, url: `http://127.0.0.1:${port}` }) };
};

export const serviceWaitForOutput: ShowcaseMethod = async (input, context) => {
  const value = resource(context, serviceName(input));
  const text = requireString(input, "text");
  const timeoutMs = optionalNumber(input, "timeoutMs", 10_000);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (context.signal.aborted) throw context.signal.reason;
    if (value.output.includes(text)) return { matched: true, text };
    if (value.process.exitCode !== null) throw new Error(`Service exited while waiting for output: ${value.output}`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  throw new Error(`Service output did not contain ${JSON.stringify(text)} within ${timeoutMs}ms`);
};

export const serviceStop: ShowcaseMethod = async (input, context) => {
  const name = serviceName(input);
  await stop(resource(context, name));
  context.resources.delete(name);
  return { stopped: true };
};

export const httpRequest: ShowcaseMethod = async (input, context) => {
  const url = requireString(input, "url");
  const method = typeof input.method === "string" ? input.method.toUpperCase() : "GET";
  const headers = envValues(input.headers);
  const body = input.json === undefined ? undefined : JSON.stringify(input.json);
  if (body !== undefined) headers["content-type"] ??= "application/json";
  const response = await fetch(url, { method, headers, body, signal: context.signal });
  const text = await response.text();
  let parsed: unknown = text;
  try { parsed = JSON.parse(text); } catch { /* retain text */ }
  return {
    status: response.status,
    ok: response.ok,
    contentType: response.headers.get("content-type"),
    body: parsed,
  };
};
