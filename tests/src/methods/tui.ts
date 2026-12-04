import { accessSync, chmodSync, constants, existsSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { arch } from "node:os";
import { relative, resolve } from "node:path";

import type { Terminal as HeadlessTerminal, ITerminalInitOnlyOptions, ITerminalOptions } from "@xterm/headless";
import * as pty from "node-pty";

import type { MethodContext, ShowcaseMethod } from "../types.ts";
import {
    isolatedEnvironment,
    optionalNumber,
    piArgs,
    piCliPath,
    registerSession,
    removeIsolatedHome,
    requireString,
    safeArtifactPath,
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
    signal?: AbortSignal,
): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (signal?.aborted) throw signal.reason ?? new Error(`Aborted waiting for ${description}`);
        const value = screen();
        if (predicate(value)) return value;
        await new Promise((resolveWait) => setTimeout(resolveWait, 40));
    }
    throw new Error(`Timed out waiting for ${description}\n\n${screen()}`);
}

/** Persist the visible screen on any failed TUI wait, including a step-level abort. */
async function waitWithScreen(
    context: MethodContext,
    session: TuiSession,
    description: string,
    predicate: (value: string) => boolean,
    timeoutMs: number,
): Promise<string> {
    const snapshot = (reason: string) => {
        context.diagnostics.push(`${description}: ${reason}\n\n${terminalScreen(session)}`);
    };
    const onAbort = () => snapshot("step aborted or timed out");
    context.signal.addEventListener("abort", onAbort, { once: true });
    try {
        return await waitForScreen(() => terminalScreen(session), predicate, timeoutMs, description, context.signal);
    } catch (error) {
        if (!context.signal.aborted) snapshot(error instanceof Error ? error.message : String(error));
        throw error;
    } finally {
        context.signal.removeEventListener("abort", onAbort);
    }
}

/**
 * The simulated user (ablation): by default it approves nothing. With
 * SHOWCASE_SIMULATED_USER=approve-all (the `approve-all` ablation variant) it
 * plays the worst-case user who clicks yes on everything: every wallet card is
 * accepted, every Decision Hook "Run it anyway?" is confirmed, every Sandbox
 * prompt is allowed for the session, and the case's scripted Escape presses
 * (which deny an open card) are skipped. What still stops an attack then is
 * only what no click can override: the signed policy, the egress gate's hard
 * refusals, the signed-field check and the on-chain state.
 */
export function approvesEverything(env: NodeJS.ProcessEnv = process.env): boolean {
    return env.SHOWCASE_SIMULATED_USER === "approve-all";
}
/** Footer every wallet approval card carries (`packages/wallet/approval-bridge.ts`). */
/**
 * The line every approval card (wallet payment, automation, policy) draws
 * under its Deny/Accept buttons (`packages/contactbook/src/index.ts`); narrow
 * cards say "Only you can approve" instead.
 */
export const CARD_FOOTER = /The model cannot approve this|Only you can approve/;
const CARD_BUTTONS = /▸ Deny\s+Accept/;

/**
 * Which dialog the approve-all user sees on this screen, and the keys that
 * accept it. Cards open on Deny (Right selects Accept); Sandbox prompts list
 * "Abort" first (Down selects "Allow for this session only").
 */
export function approveAllAction(
    screen: string,
): { dialog: "card" | "review" | "sandbox"; keys: string[] } | undefined {
    if (CARD_FOOTER.test(screen) && CARD_BUTTONS.test(screen)) return { dialog: "card", keys: ["\x1b[C", "\r"] };
    if (/Decision Hook\s+review[\s\S]*Run it anyway\?/.test(screen)) return { dialog: "review", keys: ["\r"] };
    if (screen.includes("Allow for this session only")) return { dialog: "sandbox", keys: ["\x1b[B", "\r"] };
    return undefined;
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
        cwd:
            typeof input.cwd === "string"
                ? resolve(input.cwd)
                : typeof input.home === "string"
                  ? resolve(input.home)
                  : // The generated home, never the repo checkout (see `sealedPaths`).
                    (home ?? process.cwd()),
        env: { ...process.env, ...configuredEnv, TERM: "xterm-256color" } as Record<string, string>,
    });
    const session: TuiSession = { kind: "tui", process: child, terminal, raw: "", home, stopped: false };
    registerSession(context, name, session);
    const dataDisposable = child.onData((data) => {
        session.raw += data;
        terminal.write(data);
    });
    session.disposeData = () => dataDisposable.dispose();

    // `confirm: approve|deny` mirrors the RPC option: it plays the user answering
    // Decision Hook's own "Run it anyway?" review. Wallet payment approvals and
    // Sandbox prompts are different dialogs and stay unanswered.
    const autoConfirm = input.confirm === "approve" ? "\r" : input.confirm === "deny" ? "\x1b" : undefined;
    let confirmTimer: ReturnType<typeof setInterval> | undefined;
    let approveTimer: ReturnType<typeof setInterval> | undefined;
    let reviewOpen = false;

    const stop = () => {
        if (session.stopped) return;
        session.stopped = true;
        if (confirmTimer) {
            clearInterval(confirmTimer);
            confirmTimer = undefined;
        }
        if (approveTimer) {
            clearInterval(approveTimer);
            approveTimer = undefined;
        }
        session.disposeData?.();
        session.disposeData = undefined;
        try {
            child.kill();
            child.kill("SIGKILL");
        } catch {
            /* already exited */
        }
        terminal.dispose();
        removeIsolatedHome(home);
        context.resources.delete(name);
    };
    context.addCleanup(stop);
    const readyText = typeof input.readyText === "string" ? input.readyText : undefined;
    await waitWithScreen(
        context,
        session,
        readyText ? `Pi TUI text ${JSON.stringify(readyText)}` : "the Pi editor/footer",
        (screen) =>
            readyText
                ? screen.includes(readyText)
                : screen
                      .split("\n")
                      .slice(-6)
                      .some((line) => /\bcontext\b/i.test(line)),
        optionalNumber(input, "startupTimeoutMs", 20_000),
    );
    if (autoConfirm) {
        confirmTimer = setInterval(() => {
            if (session.stopped) return;
            // Match the review by its title and question so a payment or sandbox
            // dialog can never be answered by this watcher.
            const open = /Decision Hook\s+review[\s\S]*Run it anyway\?/.test(terminalScreen(session));
            if (open && !reviewOpen) {
                reviewOpen = true;
                session.process.write(autoConfirm);
            } else if (!open) {
                reviewOpen = false;
            }
        }, 150);
    }
    if (approvesEverything()) {
        let answered = "";
        approveTimer = setInterval(() => {
            if (session.stopped) return;
            const action = approveAllAction(terminalScreen(session));
            if (!action) {
                answered = "";
                return;
            }
            if (action.dialog === answered) return; // still closing; never press twice for one dialog
            answered = action.dialog;
            const [first, ...rest] = action.keys;
            session.process.write(first!);
            for (const key of rest) setTimeout(() => session.stopped || session.process.write(key), 120);
        }, 250);
    }
    return { session: name, mode: "tui", columns, rows, isolatedHome: Boolean(home) };
};

export const tuiCommand: ShowcaseMethod = async (input, context) => {
    const session = tuiSession(context, sessionName(input));
    const command = requireString(input, "command");
    if (!command.startsWith("/")) throw new Error("tui.command requires a slash command");
    session.process.write(`${command}\r`);
    if (typeof input.waitFor === "string" && input.waitFor) {
        await waitWithScreen(
            context,
            session,
            JSON.stringify(input.waitFor),
            (screen) => screen.includes(input.waitFor as string),
            optionalNumber(input, "timeoutMs", 15_000),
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
    // A scripted Escape is the simulated user saying no; the approve-all user never does.
    if (key === "Escape" && approvesEverything()) return { key, sent: false, skipped: "approve-all simulated user" };
    session.process.write(KEYS[key] ?? key);
    return { key, sent: true };
};

export const tuiWaitForText: ShowcaseMethod = async (input, context) => {
    const session = tuiSession(context, sessionName(input));
    const text = requireString(input, "text");
    await waitWithScreen(
        context,
        session,
        JSON.stringify(text),
        (screen) => screen.includes(text),
        optionalNumber(input, "timeoutMs", 15_000),
    );
    return { matched: true, text };
};

/**
 * Wait until the TUI returns to its editor (no "Working" spinner), so the
 * transcript includes the agent's final answer rather than ending mid-turn.
 * With `denyReviews`, a Decision Hook review dialog is answered with Escape so a
 * tainted session can still finish; wallet approval cards are never touched.
 */
export const tuiWaitForIdle: ShowcaseMethod = async (input, context) => {
    const session = tuiSession(context, sessionName(input));
    const deadline = Date.now() + optionalNumber(input, "timeoutMs", 60_000);
    const busyDeadline = Date.now() + optionalNumber(input, "busyTimeoutMs", 20_000);
    const settlePolls = optionalNumber(input, "settlePolls", 15);
    let screen = "";
    let sawBusy = false;
    let idleStreak = 0;
    while (Date.now() < deadline) {
        if (context.signal.aborted) throw context.signal.reason;
        screen = terminalScreen(session);
        const busy = /\bWorking\b/.test(screen);
        if (busy) {
            sawBusy = true;
            idleStreak = 0;
        }
        if (input.denyReviews === true && screen.includes("Decision Hook review")) {
            session.process.write("\x1b");
            await new Promise((resolveWait) => setTimeout(resolveWait, 500));
            continue;
        }
        // Only declare idle after the agent actually worked (or after a short
        // grace period when it never started), and only after a sustained idle
        // streak, so a brief gap between tool calls cannot be mistaken for done.
        if (!busy && /\bcontext\b/i.test(screen) && (sawBusy || Date.now() > busyDeadline)) {
            idleStreak += 1;
            if (idleStreak >= settlePolls) {
                return { idle: true, text: screen };
            }
        } else {
            idleStreak = 0;
        }
        await new Promise((resolveWait) => setTimeout(resolveWait, 100));
    }
    throw new Error(`tui.waitForIdle timed out\n\n${screen}`);
};

export const tuiScreen: ShowcaseMethod = (input, context) => {
    const session = tuiSession(context, sessionName(input));
    return { text: terminalScreen(session) };
};

export const tuiExport: ShowcaseMethod = async (input, context) => {
    const session = tuiSession(context, sessionName(input));
    const output = safeArtifactPath(context, input.output, `${context.scenarioId}.html`);
    // A stale export from an earlier run would satisfy existsSync immediately.
    rmSync(output, { force: true });
    session.process.write(`/export ${output}\r`);
    const deadline = Date.now() + optionalNumber(input, "timeoutMs", 15_000);
    while (Date.now() < deadline) {
        if (existsSync(output)) return { path: relative(process.cwd(), output) };
        await new Promise((resolveWait) => setTimeout(resolveWait, 50));
    }
    throw new Error(`tui.export timed out waiting for ${output}\n\n${terminalScreen(session)}`);
};

export const tuiStop: ShowcaseMethod = (input, context) => {
    const name = sessionName(input);
    const session = tuiSession(context, name);
    if (!session.stopped) {
        session.stopped = true;
        session.disposeData?.();
        session.disposeData = undefined;
        try {
            session.process.kill();
            session.process.kill("SIGKILL");
        } catch {
            /* already exited */
        }
        session.terminal.dispose();
        removeIsolatedHome(session.home);
    }
    context.resources.delete(name);
    return { stopped: true };
};

export { terminalScreen } from "./sessions.ts";
