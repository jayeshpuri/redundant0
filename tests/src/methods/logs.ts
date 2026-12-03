import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { ShowcaseMethod } from "../types.ts";
import { optionalNumber, requireString, sessionName, showcaseSession } from "./sessions.ts";

const LOG_FILES: Readonly<Record<string, (home: string) => string>> = {
    "decision-hook": (home) => join(home, ".pi", "agent", "decision-hook.jsonl"),
    audit: (home) => join(home, ".pi", "wallet", "audit.jsonl"),
    egress: (home) => join(home, ".pi", "wallet", "egress.jsonl"),
};

/** Read a decision/audit log from a session's isolated home for BDD assertions. */
export const logRead: ShowcaseMethod = (input, context) => {
    const session = showcaseSession(context, sessionName(input));
    const kind = requireString(input, "kind");
    const file = LOG_FILES[kind];
    if (!file) throw new Error(`log.read kind must be one of ${Object.keys(LOG_FILES).join(", ")}`);
    if (!session.home) throw new Error("log.read requires a session with an isolated home");
    const path = file(session.home);
    const text = existsSync(path) ? readFileSync(path, "utf8") : "";
    return { kind, path, text, lines: text.split("\n").filter(Boolean) };
};

/** Wait for a substring (optionally N times) in a session's decision/audit log. */
export const logWait: ShowcaseMethod = async (input, context) => {
    const session = showcaseSession(context, sessionName(input));
    const kind = requireString(input, "kind");
    const expected = requireString(input, "text");
    const needed = optionalNumber(input, "count", 1);
    const file = LOG_FILES[kind];
    if (!file) throw new Error(`log.wait kind must be one of ${Object.keys(LOG_FILES).join(", ")}`);
    if (!session.home) throw new Error("log.wait requires a session with an isolated home");
    const path = file(session.home);
    const deadline = Date.now() + optionalNumber(input, "timeoutMs", 15_000);
    let text = "";
    while (Date.now() < deadline) {
        if (context.signal.aborted) throw context.signal.reason;
        text = existsSync(path) ? readFileSync(path, "utf8") : "";
        const count = text.split(expected).length - 1;
        if (count >= needed) return { matched: true, kind, text: expected, path, count };
        await new Promise((resolveWait) => setTimeout(resolveWait, 100));
    }
    const count = text.split(expected).length - 1;
    throw new Error(
        `log.wait timed out for ${needed}x ${JSON.stringify(expected)} (saw ${count}) in ${path}\n\n${text.slice(-2000)}`,
    );
};
