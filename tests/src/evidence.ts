import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import type { RpcSession, TuiSession } from "./methods/sessions.ts";
import { terminalScreen } from "./methods/sessions.ts";

export interface SessionEvidence {
    rpc: Array<{ session: string; events: unknown[]; entries: unknown[] }>;
    tui: Array<{ session: string; screen: string; entries: unknown[] }>;
}

/**
 * Read every record from Pi's session JSONL: user/assistant messages, tool
 * calls, tool results, hidden/custom audit rows and session metadata. Nothing
 * is filtered so the artifact matches the full /export transcript.
 */
function sessionEntries(home: string | undefined): unknown[] {
    if (!home) return [];
    const root = join(home, ".pi", "agent", "sessions");
    if (!existsSync(root)) return [];
    const files: string[] = [];
    for (const entry of readdirSync(root, { withFileTypes: true })) {
        const path = join(root, entry.name);
        if (entry.isDirectory()) {
            for (const file of readdirSync(path)) {
                if (file.endsWith(".jsonl")) files.push(join(path, file));
            }
        } else if (entry.name.endsWith(".jsonl")) {
            files.push(path);
        }
    }
    const entries: unknown[] = [];
    for (const file of files.sort()) {
        for (const line of readFileSync(file, "utf8").split("\n")) {
            if (!line.trim()) continue;
            try {
                entries.push(JSON.parse(line));
            } catch {
                entries.push({ type: "unparsed", line });
            }
        }
    }
    return entries;
}

/** Keep the last snapshot of each session, even after a stop step removes it. */
export function mergeEvidence(previous: SessionEvidence, fresh: SessionEvidence): SessionEvidence {
    const rpc = new Map(previous.rpc.map((item) => [item.session, item]));
    for (const item of fresh.rpc) rpc.set(item.session, item);
    const tui = new Map(previous.tui.map((item) => [item.session, item]));
    for (const item of fresh.tui) tui.set(item.session, item);
    return { rpc: [...rpc.values()], tui: [...tui.values()] };
}

/**
 * Capture session evidence while processes are still alive; the runner calls
 * this before cleanup tears the sessions down.
 */
export function collectEvidence(resources: Map<string, unknown>): SessionEvidence {
    const evidence: SessionEvidence = { rpc: [], tui: [] };
    for (const [name, resource] of resources) {
        const kind = (resource as { kind?: string } | undefined)?.kind;
        if (kind === "rpc") {
            const session = resource as RpcSession;
            evidence.rpc.push({ session: name, events: [...session.events], entries: sessionEntries(session.home) });
        } else if (kind === "tui") {
            const session = resource as TuiSession;
            evidence.tui.push({
                session: name,
                screen: terminalScreen(session),
                entries: sessionEntries(session.home),
            });
        }
    }
    return evidence;
}
