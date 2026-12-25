/**
 * zkapi-clientd's own MCP adapter (`zkapi-clientd --config-dir … mcp`), which
 * provides `zkapi_delegate` and `zkapi_list_models`.
 *
 * `make demo` passes the entry in `PI_ZKAPI_MCP` (env.sh, written by
 * packages/wallet/scripts/live/live.py) and this extension registers it with
 * `pi.registerMcpServer`. A project `.pi/mcp.json` would only be read with Pi
 * started in the repository; make demo starts Pi in the home directory.
 */

export interface ZkapiMcpEntry {
    command: string;
    args: string[];
    timeout?: number;
}

/** The entry from `PI_ZKAPI_MCP`, or undefined when unset or malformed (Pi then gets no zkapi tools). */
export function zkapiMcpEntry(env: NodeJS.ProcessEnv): ZkapiMcpEntry | undefined {
    const raw = env.PI_ZKAPI_MCP?.trim();
    if (!raw) return undefined;
    let value: unknown;
    try {
        value = JSON.parse(raw);
    } catch {
        return undefined;
    }
    if (!value || typeof value !== "object") return undefined;
    const { command, args, timeout } = value as Record<string, unknown>;
    if (typeof command !== "string" || !command.startsWith("/")) return undefined;
    if (!Array.isArray(args) || !args.every((arg) => typeof arg === "string")) return undefined;
    if (timeout !== undefined && (typeof timeout !== "number" || !(timeout > 0))) return undefined;
    return { command, args: args as string[], ...(timeout === undefined ? {} : { timeout }) };
}
