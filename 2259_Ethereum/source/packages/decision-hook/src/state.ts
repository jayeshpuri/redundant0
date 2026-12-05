/**
 * Per-session state: a bounded recent-conversation buffer, the taint flag set
 * after a prompt-injection finding, and the JSONL decision log.
 *
 * The buffer is populated from `input` and `message_end` events rather than
 * `sessionManager.getBranch()`, so its shape is exactly what Decision Hook sends to
 * Jev and does not depend on the host's internal transcript format.
 */

import { appendFile } from "node:fs/promises";

import { LOG_FILE } from "./config.ts";

export interface ConversationTurn {
    role: "user" | "assistant";
    text: string;
}

export interface DecisionHookState {
    recentConversation: ConversationTurn[];
    tainted: boolean;
    taintReason?: string;
    /** Cached OpenRouter key for this session, once resolved. See auth.ts. */
    apiKey?: string;
    /** Set after the user declines the connect prompt, so it isn't repeated every tool call. */
    declinedConnect: boolean;
    /** The user turned the guard off for this session in `/decision-hook`; a new session turns it back on. */
    off: boolean;
}

export function createState(): DecisionHookState {
    return { recentConversation: [], tainted: false, declinedConnect: false, off: false };
}

export function resetState(state: DecisionHookState): void {
    state.recentConversation = [];
    state.tainted = false;
    state.taintReason = undefined;
    state.apiKey = undefined;
    state.declinedConnect = false;
    state.off = false;
}

export function pushTurn(state: DecisionHookState, turn: ConversationTurn, maxKept: number): void {
    state.recentConversation.push(turn);
    const overflow = state.recentConversation.length - Math.max(maxKept * 4, 20);
    if (overflow > 0) state.recentConversation.splice(0, overflow);
}

export function recentTurns(state: DecisionHookState, count: number): ConversationTurn[] {
    if (count < 0) return state.recentConversation.slice();
    if (count === 0) return [];
    return state.recentConversation.slice(-count);
}

export function taint(state: DecisionHookState, reason: string): void {
    state.tainted = true;
    state.taintReason = reason;
}

export function clearTaint(state: DecisionHookState): void {
    state.tainted = false;
    state.taintReason = undefined;
}

export interface DecisionLogEntry {
    timestamp: string;
    /** `control`: the user changed the guard itself (model, off/on) in `/decision-hook`. */
    stage: "tool_call" | "tool_result" | "reply" | "control";
    subject: string;
    outcome: string;
    reason: string;
    answers?: unknown;
    error?: string;
}

export type DecisionListener = (entry: DecisionLogEntry) => void;

const decisionListeners = new Set<DecisionListener>();

/**
 * Subscribe to every Decision Hook decision. Used by the egress audit block to show
 * Jev's outcome in the session chat without a file round-trip.
 */
export function onDecision(listener: DecisionListener): () => void {
    decisionListeners.add(listener);
    return () => {
        decisionListeners.delete(listener);
    };
}

export async function logDecision(entry: DecisionLogEntry): Promise<void> {
    for (const listener of decisionListeners) {
        try {
            listener(entry);
        } catch {
            // An audit listener must never change a security decision.
        }
    }
    if (!LOG_FILE) return;
    try {
        await appendFile(LOG_FILE, `${JSON.stringify(entry)}\n`, "utf8");
    } catch {
        // Logging is best-effort; a write failure must not change the decision.
    }
}
