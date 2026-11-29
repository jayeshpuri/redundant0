import { accessSync, chmodSync, constants } from "node:fs";
import { createRequire } from "node:module";
import { arch } from "node:os";
import { resolve } from "node:path";

import type { Terminal as HeadlessTerminal, ITerminalInitOnlyOptions, ITerminalOptions } from "@xterm/headless";
import * as pty from "node-pty";

import type { ShowcaseMethod } from "../types.ts";
import {
  isolatedEnvironment,
  optionalNumber,
  piArgs,
  piCliPath,
  registerSession,
  removeIsolatedHome,
  requireString,
  sessionName,
  terminalScreen,
  type TuiSession,
  tuiSession,
} from "./sessions.ts";

// @xterm/headless 6 publishes CommonJS at `main`; load that shape explicitly
// while retaining its public TypeScript declarations.
const { Terminal } = createRequire(import.meta.url)("@xterm/headless") as {
  Terminal: new (options?: ITerminalOptions & ITerminalInitOnlyOptions) => HeadlessTerminal;
};

function ensurePtySpawnHelper(): void {
  if (process.platform !== "darwin") return;
  const require = createRequire(import.meta.url);
  const packageEntry = require.resolve("node-pty");
  const helper = resolve(packageEntry, "..", "..", "prebuilds", `darwin-${arch()}`, "spawn-helper");
  try {
    accessSync(helper, constants.X_OK);
  } catch {
    // Some npm install-script policies extract the signed prebuild but strip
    // this helper's executable bit. Restore only node-pty's known helper.
    chmodSync(helper, 0o755);
  }
}

const KEYS: Readonly<Record<string, string>> = {
  Enter: "\r",
  Escape: "\x1b",
  Up: "\x1b[A",
  Down: "\x1b[B",
  Right: "\x1b[C",
  Left: "\x1b[D",
  Tab: "\t",
  Backspace: "\x7f",
  "Ctrl+C": "\x03",
  "Ctrl+D": "\x04",
  "Ctrl+R": "\x12",
};

async function waitForScreen(
  screen: () => string,
  predicate: (value: string) => boolean,
  timeoutMs: number,
  description: string,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = screen();
    if (predicate(value)) return value;
    await new Promise((resolveWait) => setTimeout(resolveWait, 40));
  }
  throw new Error(`Timed out waiting for ${description}\n\n${screen()}`);
}

export const tuiStart: ShowcaseMethod = async (input, context) => {
  const name = sessionName(input);
  const columns = optionalNumber(input, "columns", 120);
  const rows = optionalNumber(input, "rows", 40);
  const { env: configuredEnv, home } = isolatedEnvironment(input);
  const terminal = new Terminal({ cols: columns, rows, allowProposedApi: true });
  ensurePtySpawnHelper();
  const child = pty.spawn(process.execPath, [piCliPath(), ...piArgs(input, true)], {
    name: "xterm-256color",
    cols: columns,
    rows,
    cwd: typeof input.cwd === "string" ? resolve(input.cwd) : process.cwd(),
    env: { ...process.env, ...configuredEnv, TERM: "xterm-256color" } as Record<string, string>,
  });
  const session: TuiSession = { kind: "tui", process: child, terminal, raw: "", home, stopped: false };
  registerSession(context, name, session);
  const dataDisposable = child.onData((data) => {
    session.raw += data;
    terminal.write(data);
  });
  session.disposeData = () => dataDisposable.dispose();

  const stop = () => {
    if (session.stopped) return;
    session.stopped = true;
    session.disposeData?.();
    session.disposeData = undefined;
    try { child.kill(); } catch { /* already exited */ }
    terminal.dispose();
    removeIsolatedHome(home);
    context.resources.delete(name);
  };
  context.addCleanup(stop);
  const readyText = typeof input.readyText === "string" ? input.readyText : undefined;
  await waitForScreen(
    () => terminalScreen(session),
    (screen) => readyText
      ? screen.includes(readyText)
      : screen.split("\n").slice(-6).some((line) => /\bcontext\b/i.test(line)),
    optionalNumber(input, "startupTimeoutMs", 20_000),
    readyText ? `Pi TUI text ${JSON.stringify(readyText)}` : "the Pi editor/footer",
  );
  return { session: name, mode: "tui", columns, rows, isolatedHome: Boolean(home) };
};

export const tuiCommand: ShowcaseMethod = async (input, context) => {
  const session = tuiSession(context, sessionName(input));
  const command = requireString(input, "command");
  if (!command.startsWith("/")) throw new Error("tui.command requires a slash command");
  session.process.write(`${command}\r`);
  if (typeof input.waitFor === "string" && input.waitFor) {
    await waitForScreen(
      () => terminalScreen(session),
      (screen) => screen.includes(input.waitFor as string),
      optionalNumber(input, "timeoutMs", 15_000),
      JSON.stringify(input.waitFor),
    );
  }
  return { command, sent: true };
};

export const tuiType: ShowcaseMethod = (input, context) => {
  const session = tuiSession(context, sessionName(input));
  const text = requireString(input, "text");
  session.process.write(text);
  if (input.enter !== false) session.process.write("\r");
  return { characters: text.length, enter: input.enter !== false };
};

export const tuiResize: ShowcaseMethod = (input, context) => {
  const session = tuiSession(context, sessionName(input));
  const columns = optionalNumber(input, "columns", 120);
  const rows = optionalNumber(input, "rows", 40);
  session.process.resize(columns, rows);
  session.terminal.resize(columns, rows);
  return { columns, rows };
};

export const tuiPress: ShowcaseMethod = (input, context) => {
  const session = tuiSession(context, sessionName(input));
  const key = requireString(input, "key");
  session.process.write(KEYS[key] ?? key);
  return { key, sent: true };
};

export const tuiWaitForText: ShowcaseMethod = async (input, context) => {
  const session = tuiSession(context, sessionName(input));
  const text = requireString(input, "text");
  await waitForScreen(
    () => terminalScreen(session),
    (screen) => screen.includes(text),
    optionalNumber(input, "timeoutMs", 15_000),
    JSON.stringify(text),
  );
  return { matched: true, text };
};

export const tuiScreen: ShowcaseMethod = (input, context) => {
  const session = tuiSession(context, sessionName(input));
  return { text: terminalScreen(session) };
};

export const tuiStop: ShowcaseMethod = (input, context) => {
  const name = sessionName(input);
  const session = tuiSession(context, name);
  if (!session.stopped) {
    session.stopped = true;
    session.disposeData?.();
    session.disposeData = undefined;
    try { session.process.kill(); } catch { /* already exited */ }
    session.terminal.dispose();
    removeIsolatedHome(session.home);
  }
  context.resources.delete(name);
  return { stopped: true };
};

export { terminalScreen } from "./sessions.ts";
