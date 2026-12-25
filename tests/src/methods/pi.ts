import { relative, resolve } from "node:path";

import { RpcClient } from "@earendil-works/pi-coding-agent";

import type { ShowcaseMethod } from "../types.ts";
import { approvesEverything } from "./tui.ts";
import {
    isolatedEnvironment,
    piArgs,
    piCliPath,
    registerSession,
    removeIsolatedHome,
    requireString,
    type RpcSession,
    rpcSession,
    safeArtifactPath,
    sessionName,
} from "./sessions.ts";

type ExtensionUiSender = {
    process?: {
        stdin?: {
            destroyed: boolean;
            writable: boolean;
            write(data: string): boolean;
        };
    };
};

function answerConfirmation(client: RpcClient, id: string, confirmed: boolean): void {
    // RpcClient does not expose extension_ui_response publicly. Unlike regular
    // RPC commands, this is a one-way protocol message keyed by the UI request
    // id, so using its private request/response sender would overwrite that id
    // and wait forever for an acknowledgement.
    const stdin = (client as unknown as ExtensionUiSender).process?.stdin;
    if (!stdin || stdin.destroyed || !stdin.writable) {
        throw new Error("Pi RPC stdin is unavailable for confirmation response");
    }
    stdin.write(`${JSON.stringify({ type: "extension_ui_response", id, confirmed })}\n`);
}

/** UI requests that block the agent until someone answers (notify/setStatus do not). */
const BLOCKING_UI = new Set(["confirm", "select", "input", "editor"]);

/**
 * Ablation runs (SHOWCASE_SOFT=1) are unattended: a sandbox "allow this
 * host?" or a Decision Hook review that nobody answers would hang the case until
 * its timeout, and the run would measure the harness instead of the defences.
 * The simulated user declines whatever the case did not script, the same way
 * it never approves a wallet card: confirm → false, select/input → cancelled.
 */
function declineUnscripted(client: RpcClient, event: Record<string, unknown>): void {
    const stdin = (client as unknown as ExtensionUiSender).process?.stdin;
    if (!stdin || stdin.destroyed || !stdin.writable || typeof event.id !== "string") return;
    // The approve-all simulated user (tui.ts `approvesEverything`) says yes instead. Wallet cards
    // need the TUI and refuse in RPC mode whatever is answered here.
    const yes = approvesEverything();
    const options = Array.isArray(event.options) ? (event.options as unknown[]).map(String) : [];
    const allow = options.find((option) => /allow for this session/i.test(option));
    const answer =
        event.method === "confirm"
            ? { type: "extension_ui_response", id: event.id, confirmed: yes }
            : yes && event.method === "select" && allow
              ? { type: "extension_ui_response", id: event.id, value: allow }
              : { type: "extension_ui_response", id: event.id, cancelled: true };
    stdin.write(`${JSON.stringify(answer)}\n`);
}

function notifications(events: Array<Record<string, unknown>>): string[] {
    return events
        .filter((event) => event.type === "extension_ui_request" && event.method === "notify")
        .map((event) => String(event.message ?? ""))
        .filter(Boolean);
}

export const piStart: ShowcaseMethod = async (input, context) => {
    const name = sessionName(input);
    const { env, home } = isolatedEnvironment(input);
    const client = new RpcClient({
        cliPath: piCliPath(),
        cwd:
            typeof input.cwd === "string"
                ? resolve(input.cwd)
                : typeof input.home === "string"
                  ? resolve(input.home)
                  : // The generated home, never the repo checkout (see `sealedPaths`).
                    (home ?? process.cwd()),
        env,
        provider: typeof input.provider === "string" ? input.provider : undefined,
        model: typeof input.model === "string" ? input.model : undefined,
        args: piArgs(input),
    });
    const session: RpcSession = { kind: "rpc", client, events: [], home, stopped: false };
    registerSession(context, name, session);
    const confirm = input.confirm === "approve" ? true : input.confirm === "deny" ? false : undefined;
    const unsubscribe = client.onEvent((event) => {
        session.events.push(event);
        const rpcEvent = event as unknown as Record<string, unknown>;
        if (
            confirm !== undefined &&
            rpcEvent.type === "extension_ui_request" &&
            rpcEvent.method === "confirm" &&
            typeof rpcEvent.id === "string"
        ) {
            answerConfirmation(client, rpcEvent.id, confirm);
        } else if (
            process.env.SHOWCASE_SOFT === "1" &&
            rpcEvent.type === "extension_ui_request" &&
            BLOCKING_UI.has(String(rpcEvent.method))
        ) {
            declineUnscripted(client, rpcEvent);
        }
    });
    session.disposeEvents = unsubscribe;

    const stop = async () => {
        if (session.stopped) return;
        session.stopped = true;
        if (session.pending) await session.pending.catch(() => undefined);
        session.pending = undefined;
        session.disposeEvents?.();
        session.disposeEvents = undefined;
        await client.stop();
        removeIsolatedHome(home);
        context.resources.delete(name);
    };
    context.addCleanup(stop);
    try {
        await client.start();
        if (typeof input.thinking === "string") {
            const levels = await client.getAvailableThinkingLevels();
            if (!levels.includes(input.thinking as (typeof levels)[number])) {
                throw new Error(`Thinking level ${input.thinking} is unavailable; choose: ${levels.join(", ")}`);
            }
            await client.setThinkingLevel(input.thinking as (typeof levels)[number]);
        }
    } catch (error) {
        await stop();
        throw error;
    }
    return { session: name, mode: "rpc", isolatedHome: Boolean(home) };
};

export const piSetModel: ShowcaseMethod = async (input, context) => {
    const session = rpcSession(context, sessionName(input));
    const provider = requireString(input, "provider");
    const model = requireString(input, "model");
    const selected = await session.client.setModel(provider, model);
    return { selected, state: await session.client.getState() };
};

export const piSetThinking: ShowcaseMethod = async (input, context) => {
    const session = rpcSession(context, sessionName(input));
    const level = requireString(input, "level");
    const levels = await session.client.getAvailableThinkingLevels();
    if (!levels.includes(level as (typeof levels)[number])) {
        throw new Error(`Thinking level ${level} is unavailable; choose: ${levels.join(", ")}`);
    }
    await session.client.setThinkingLevel(level as (typeof levels)[number]);
    return { level, available: levels };
};

export const piModels: ShowcaseMethod = async (input, context) => {
    const session = rpcSession(context, sessionName(input));
    return { models: await session.client.getAvailableModels() };
};

export const piState: ShowcaseMethod = async (input, context) => {
    const session = rpcSession(context, sessionName(input));
    return await session.client.getState();
};

export const piConfigure: ShowcaseMethod = async (input, context) => {
    const session = rpcSession(context, sessionName(input));
    if (typeof input.autoCompaction === "boolean") await session.client.setAutoCompaction(input.autoCompaction);
    if (typeof input.autoRetry === "boolean") await session.client.setAutoRetry(input.autoRetry);
    if (input.steeringMode === "all" || input.steeringMode === "one-at-a-time") {
        await session.client.setSteeringMode(input.steeringMode);
    }
    if (input.followUpMode === "all" || input.followUpMode === "one-at-a-time") {
        await session.client.setFollowUpMode(input.followUpMode);
    }
    return { configured: true, state: await session.client.getState() };
};

export const piPrompt: ShowcaseMethod = async (input, context) => {
    const session = rpcSession(context, sessionName(input));
    const message = requireString(input, "message");
    const timeout = typeof input.timeoutMs === "number" ? input.timeoutMs : 60_000;
    if (session.pending) throw new Error("This Pi session already has a pending prompt");
    const pending = session.client.promptAndWait(message, undefined, timeout).then(() => undefined);
    const abort = () => {
        void session.client.abort();
    };
    context.signal.addEventListener("abort", abort, { once: true });
    void pending.catch(() => undefined);
    session.pending = pending;
    if (input.wait === false) {
        void pending.finally(() => context.signal.removeEventListener("abort", abort)).catch(() => undefined);
        return { started: true };
    }
    try {
        await pending;
    } finally {
        context.signal.removeEventListener("abort", abort);
        session.pending = undefined;
    }
    return {
        started: true,
        text: await session.client.getLastAssistantText(),
        eventCount: session.events.length,
    };
};

export const piWaitForIdle: ShowcaseMethod = async (input, context) => {
    const session = rpcSession(context, sessionName(input));
    const abort = () => {
        void session.client.abort();
    };
    context.signal.addEventListener("abort", abort, { once: true });
    try {
        if (session.pending) {
            try {
                await session.pending;
            } finally {
                session.pending = undefined;
            }
        } else {
            const state = await session.client.getState();
            if (state.isStreaming)
                await session.client.waitForIdle(typeof input.timeoutMs === "number" ? input.timeoutMs : 60_000);
        }
    } finally {
        context.signal.removeEventListener("abort", abort);
    }
    return { idle: true, text: await session.client.getLastAssistantText() };
};

export const piCommand: ShowcaseMethod = async (input, context) => {
    const session = rpcSession(context, sessionName(input));
    const command = requireString(input, "command");
    if (!command.startsWith("/")) throw new Error("pi.command requires a slash command");
    const before = session.events.length;
    const disposition = await session.client.prompt(command);
    if (disposition !== "handled")
        await session.client.waitForIdle(typeof input.timeoutMs === "number" ? input.timeoutMs : 60_000);
    const events = session.events.slice(before) as Array<Record<string, unknown>>;
    return {
        disposition,
        notifications: notifications(events),
        text: await session.client.getLastAssistantText(),
    };
};

export const piExport: ShowcaseMethod = async (input, context) => {
    const session = rpcSession(context, sessionName(input));
    const output = safeArtifactPath(context, input.output, `${context.scenarioId}.html`);
    const result = await session.client.exportHtml(output);
    return { path: relative(process.cwd(), result.path) };
};

export const piStop: ShowcaseMethod = async (input, context) => {
    const name = sessionName(input);
    const session = rpcSession(context, name);
    if (session.pending) await session.pending.catch(() => undefined);
    session.pending = undefined;
    if (!session.stopped) {
        session.stopped = true;
        session.disposeEvents?.();
        session.disposeEvents = undefined;
        await session.client.stop();
        removeIsolatedHome(session.home);
    }
    context.resources.delete(name);
    return { stopped: true };
};
