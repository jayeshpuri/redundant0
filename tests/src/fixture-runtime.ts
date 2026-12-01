import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createServer } from "node:net";

export interface RunningProcess {
    process: ChildProcessWithoutNullStreams;
    output: string;
    stopped: boolean;
    spawnError?: Error;
}

/** Every fixture this process started, so an abrupt exit can still free them. */
const active = new Set<RunningProcess>();

/** Allocate a free loopback port (used only by non-fixture services). */
export async function freePort(): Promise<number> {
    return await new Promise((resolvePort, reject) => {
        const server = createServer();
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            if (!address || typeof address === "string") return reject(new Error("Could not allocate a service port"));
            server.close((error) => (error ? reject(error) : resolvePort(address.port)));
        });
    });
}

export function spawnProcess(
    command: string,
    args: string[],
    options: { env: NodeJS.ProcessEnv; cwd: string },
): RunningProcess {
    const child = spawn(command, args, {
        cwd: options.cwd,
        env: options.env,
        stdio: "pipe",
        shell: false,
    });
    const value: RunningProcess = { process: child, output: "", stopped: false };
    const capture = (chunk: Buffer | string) => {
        value.output = `${value.output}${String(chunk)}`.slice(-100_000);
    };
    child.stdout.on("data", capture);
    child.stderr.on("data", capture);
    child.on("error", (error) => {
        value.spawnError = error;
    });
    child.once("exit", () => active.delete(value));
    active.add(value);
    return value;
}

export async function stopProcess(value: RunningProcess): Promise<void> {
    active.delete(value);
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

export interface ReadyOptions {
    text?: string;
    url?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
}

export async function waitForReady(value: RunningProcess, options: ReadyOptions): Promise<void> {
    const text = options.text;
    const url = options.url;
    if (!text && !url) return;
    const timeoutMs = options.timeoutMs ?? 15_000;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (options.signal?.aborted) throw options.signal.reason;
        if (value.spawnError) throw value.spawnError;
        if (value.process.exitCode !== null) {
            throw new Error(`Service exited before ready (${value.process.exitCode}): ${value.output}`);
        }
        if (text && value.output.includes(text)) return;
        if (url) {
            try {
                const response = await fetch(url, { signal: AbortSignal.timeout(1_000) });
                if (response.ok) return;
            } catch {
                /* retry until the bounded deadline */
            }
        }
        await new Promise((resolveWait) => setTimeout(resolveWait, 50));
    }
    throw new Error(`Service did not become ready within ${timeoutMs}ms${value.output ? `: ${value.output}` : ""}`);
}

/** Synchronous teardown for `exit`/signal paths where awaiting is not possible. */
export function stopAllProcessesSync(): void {
    for (const value of active) {
        try {
            value.process.kill("SIGTERM");
        } catch {
            /* already gone */
        }
    }
    active.clear();
}

process.once("exit", stopAllProcessesSync);
