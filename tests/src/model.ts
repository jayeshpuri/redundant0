import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface ModelRef {
    provider: string;
    model: string;
}

function agentDir(): string {
    return process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
}

export function parseModelRef(value: string): ModelRef {
    const slash = value.indexOf("/");
    if (slash <= 0 || slash === value.length - 1) {
        throw new Error(`model must be provider/model-id, got ${JSON.stringify(value)}`);
    }
    return { provider: value.slice(0, slash), model: value.slice(slash + 1) };
}

/**
 * Fail before a scenario starts if its pinned model is not in Pi's cached
 * catalog or its provider has no saved credential. Nothing is read from the
 * network, and credential values are never surfaced.
 */
export function assertModelAvailable(value: string): ModelRef {
    const ref = parseModelRef(value);
    const dir = agentDir();
    const catalogPath = join(dir, "models-store.json");
    if (!existsSync(catalogPath)) {
        throw new Error(`Model catalog ${catalogPath} is missing; run Pi /login once to populate it`);
    }
    const catalog = JSON.parse(readFileSync(catalogPath, "utf8")) as Record<
        string,
        { models?: Array<{ id?: string }> }
    >;
    const available = catalog[ref.provider]?.models?.some((entry) => entry.id === ref.model);
    if (!available) {
        throw new Error(`Model ${value} is not available in the cached Pi catalog (${catalogPath})`);
    }
    const authPath = join(dir, "auth.json");
    if (!existsSync(authPath)) {
        throw new Error(`No Pi credentials found at ${authPath}; run Pi /login first`);
    }
    const auth = JSON.parse(readFileSync(authPath, "utf8")) as Record<string, unknown>;
    if (!auth[ref.provider]) {
        throw new Error(`No saved credential for provider ${ref.provider}; run Pi /login ${ref.provider} first`);
    }
    return ref;
}
