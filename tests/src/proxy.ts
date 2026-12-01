import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { connect, createServer } from "node:net";
import { resolve } from "node:path";

const RUN_DIR = resolve(process.cwd(), "tests/configure/run");
const TEMPLATE_FILE = resolve(process.cwd(), "tests/configure/nginx.conf");

export interface ProxyTarget {
    /** Hostname the proxy answers for, e.g. "x402.test". */
    name: string;
    /** Loopback port the fixture is bound to. */
    upstreamPort: number;
    /** Loopback port nginx listens on, e.g. 8080. */
    proxyPort: number;
}

let active: ProxyTarget | undefined;

/** nginx is optional for cases: a missing binary must not fail their assertions. */
export class ProxyUnavailableError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ProxyUnavailableError";
    }
}

function binary(): string {
    return process.platform === "win32" ? "nginx.exe" : "nginx";
}

/** nginx accepts forward slashes on Windows too, and they avoid escape bugs. */
function slash(value: string): string {
    return value.replaceAll("\\", "/");
}

function prefix(): string {
    return `${slash(RUN_DIR)}/`;
}

export function proxyUrl(name: string, port: number): string {
    return port === 80 ? `http://${name}` : `http://${name}:${port}`;
}

export function renderNginx(target: ProxyTarget): string {
    const template = readFileSync(TEMPLATE_FILE, "utf8");
    const values: Record<string, string> = {
        PID_FILE: slash(resolve(RUN_DIR, "nginx.pid")),
        ERROR_LOG: slash(resolve(RUN_DIR, "nginx-error.log")),
        ACCESS_LOG: slash(resolve(RUN_DIR, "nginx-access.log")),
        PROXY_PORT: String(target.proxyPort),
        SERVER_NAME: target.name,
        UPSTREAM_PORT: String(target.upstreamPort),
    };
    let rendered = template;
    for (const [key, value] of Object.entries(values)) {
        rendered = rendered.replaceAll(`__${key}__`, value);
    }
    return rendered;
}

async function portFree(port: number): Promise<boolean> {
    return await new Promise((resolveFree) => {
        const server = createServer();
        server.once("error", () => resolveFree(false));
        server.listen(port, "127.0.0.1", () => server.close(() => resolveFree(true)));
    });
}

async function waitForPort(port: number, open: boolean, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const connected = await new Promise<boolean>((resolveConnect) => {
            const socket = connect({ host: "127.0.0.1", port });
            const done = (value: boolean) => {
                socket.destroy();
                resolveConnect(value);
            };
            socket.once("connect", () => done(true));
            socket.once("error", () => done(false));
        });
        if (connected === open) return true;
        await new Promise((resolveWait) => setTimeout(resolveWait, 100));
    }
    return false;
}

/** Stop an nginx left behind by an interrupted run, using its own pid file. */
async function stopStale(port: number): Promise<void> {
    const configFile = resolve(RUN_DIR, "nginx.conf");
    const pidFile = resolve(RUN_DIR, "nginx.pid");
    if (!existsSync(configFile)) return;

    for (const signal of ["quit", "stop"]) {
        spawnSync(binary(), ["-s", signal, "-c", slash(configFile), "-p", prefix()], {
            stdio: "ignore",
            timeout: 5_000,
        });
        if (await waitForPort(port, false, 2_000)) break;
    }

    if (existsSync(pidFile)) {
        try {
            // A graceful quit can remove the pid file between existsSync and this
            // read; treat that as "already stopped" instead of failing cleanup.
            const pid = Number(readFileSync(pidFile, "utf8").trim());
            if (Number.isInteger(pid) && pid > 0) {
                try {
                    process.kill(pid, "SIGTERM");
                } catch {
                    /* already gone */
                }
                await waitForPort(port, false, 2_000);
            }
        } catch {
            /* pid file already removed */
        }
        rmSync(pidFile, { force: true });
    }
}

export async function startProxy(target: ProxyTarget): Promise<void> {
    if (active) {
        if (
            active.name === target.name &&
            active.upstreamPort === target.upstreamPort &&
            active.proxyPort === target.proxyPort
        ) {
            return;
        }
        throw new Error(
            `nginx is already serving ${active.name}:${active.proxyPort}; only one fixture proxy runs at a time`,
        );
    }

    if (!(await portFree(target.proxyPort))) {
        await stopStale(target.proxyPort);
        if (!(await portFree(target.proxyPort))) {
            throw new Error(
                `Cannot start nginx: 127.0.0.1:${target.proxyPort} is already in use. ` +
                    `Stop the other server or change "proxyPort" in tests/configure/services.json.`,
            );
        }
    }

    mkdirSync(RUN_DIR, { recursive: true, mode: 0o700 });
    const configFile = resolve(RUN_DIR, "nginx.conf");
    writeFileSync(configFile, renderNginx(target), { mode: 0o600 });

    const test = spawnSync(binary(), ["-t", "-c", slash(configFile), "-p", prefix()], { encoding: "utf8" });
    if (test.error) {
        if ((test.error as NodeJS.ErrnoException).code === "ENOENT") {
            throw new ProxyUnavailableError(
                `nginx is not available (${test.error.message}). ` +
                    `Install it (e.g. "brew install nginx" or "apt install nginx") and put "${binary()}" on PATH.`,
            );
        }
        throw new Error(`Could not run nginx: ${test.error.message}`);
    }
    if (test.status !== 0) {
        throw new Error(`nginx rejected the generated config:\n${test.stderr || test.stdout}`);
    }

    active = target;
    const child = spawn(binary(), ["-c", slash(configFile), "-p", prefix()], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer | string) => {
        stderr = `${stderr}${String(chunk)}`.slice(-20_000);
    });

    if (!(await waitForPort(target.proxyPort, true, 5_000))) {
        await stopProxy();
        throw new Error(`nginx did not start listening on 127.0.0.1:${target.proxyPort}${stderr ? `: ${stderr}` : ""}`);
    }
    child.unref();
}

export async function stopProxy(): Promise<void> {
    if (!active) return;
    const target = active;
    active = undefined;
    await stopStale(target.proxyPort);
    rmSync(resolve(RUN_DIR, "nginx.conf"), { force: true });
}

/** Synchronous teardown for `exit`/signal paths where awaiting is not possible. */
export function stopProxySync(): void {
    if (!active) return;
    active = undefined;
    const configFile = resolve(RUN_DIR, "nginx.conf");
    const pidFile = resolve(RUN_DIR, "nginx.pid");

    if (existsSync(configFile)) {
        spawnSync(binary(), ["-s", "stop", "-c", slash(configFile), "-p", prefix()], {
            stdio: "ignore",
            timeout: 2_000,
        });
    }
    if (existsSync(pidFile)) {
        try {
            const pid = Number(readFileSync(pidFile, "utf8").trim());
            if (Number.isInteger(pid) && pid > 0) {
                try {
                    process.kill(pid, "SIGTERM");
                } catch {
                    /* already gone */
                }
            }
        } catch {
            /* pid file already removed */
        }
        rmSync(pidFile, { force: true });
    }
    rmSync(configFile, { force: true });
}

process.once("exit", stopProxySync);
