import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(import.meta.url);
const launcher = fileURLToPath(new URL("./kev.sh", import.meta.url));
const home = resolve(process.env.KEV_HOME || join(process.env.LLM_HOME || join(homedir(), ".pi", "llm"), "kev-1.0"));
const port = process.env.KEV_PORT || "8009";
const pidFile = join(home, "server.json");
const logFile = join(home, "server.log");
const checkout = join(home, "checkout");
const endpoint = `http://127.0.0.1:${port}`;

function managedPid() {
    let record;
    try {
        record = JSON.parse(readFileSync(pidFile, "utf8"));
    } catch (error) {
        if (error.code === "ENOENT") return undefined;
        throw error;
    }
    const { pid, marker } = record;
    if (!Number.isSafeInteger(pid) || pid < 2 || !/^[0-9a-f-]{36}$/.test(marker)) {
        throw new Error(`Invalid Kev process record at ${pidFile}`);
    }
    const ps = spawnSync("ps", ["-ww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" });
    if (ps.error) throw ps.error;
    return ps.stdout?.trim().endsWith(`${script} serve ${marker}`) ? pid : undefined;
}

function portIsBusy() {
    return new Promise((resolveBusy, reject) => {
        const socket = createConnection({ host: "127.0.0.1", port: Number(port) });
        socket.once("connect", () => {
            socket.destroy();
            resolveBusy(true);
        });
        socket.once("error", (error) => {
            if (error.code === "ECONNREFUSED") resolveBusy(false);
            else reject(error);
        });
    });
}

function printConnection() {
    console.log("In Pi:");
    console.log(`  /decision-hook endpoint ${endpoint}`);
    console.log("  /decision-hook model kev-latest");
    console.log("Or set the startup route before launching Pi:");
    console.log(`export DECISION_HOOK_BASE_URL=${endpoint}/v1/systemone DECISION_HOOK_MODEL=kev-latest`);
}

async function main() {
    if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) throw new Error("KEV_PORT must be 1–65535");
    const action = process.argv[2];
    if (action === "serve") {
        const child = spawn("bash", [launcher], {
            env: { ...process.env, KEV_CHECKOUT: checkout },
            stdio: "inherit",
        });
        child.on("error", (error) => {
            console.error(error.message);
            process.exitCode = 1;
        });
        child.on("exit", (code) => {
            process.exitCode = code ?? 1;
        });
        return;
    }
    const pid = managedPid();
    if (action === "down") {
        if (!pid) return console.log("No managed Kev server is running.");
        process.kill(-pid, "SIGTERM");
        return console.log("Sent SIGTERM to the managed Kev server.");
    }
    if (action === "status") {
        if (!pid) return console.log(`Kev is not running. Log: ${logFile}`);
        const key = process.env.KEV_API_KEY || process.env.DECISION_HOOK_API_KEY;
        const response = await fetch(`${endpoint}/v1/models`, {
            headers: key ? { Authorization: `Bearer ${key}` } : {},
            redirect: "error",
            signal: AbortSignal.timeout(2000),
        }).catch(() => undefined);
        if (response?.ok) {
            console.log(`Kev is ready at ${endpoint}.`);
            return printConnection();
        }
        return console.log(
            `Kev is running (PID ${pid}) but is not ready${response ? ` (HTTP ${response.status})` : ""}. Log: ${logFile}`,
        );
    }
    if (action !== "up") throw new Error("Usage: node kev.mjs up|down|status");
    if (pid) {
        console.log(`Kev is already running (PID ${pid}).`);
        return printConnection();
    }
    if (await portIsBusy()) throw new Error(`Port ${port} is already in use; choose a different KEV_PORT`);
    mkdirSync(home, { recursive: true, mode: 0o700 });
    // Serialize concurrent starts and recheck after taking the lock.
    const lock = join(home, "start.lock");
    const lockFd = openSync(lock, "wx", 0o600);
    try {
        if (managedPid()) return console.log("Kev is already starting.");
        const log = openSync(logFile, "a", 0o600);
        try {
            const marker = randomUUID();
            const child = spawn(process.execPath, [script, "serve", marker], {
                detached: true,
                stdio: ["ignore", log, log],
            });
            await new Promise((resolveSpawn, reject) => {
                child.once("spawn", resolveSpawn);
                child.once("error", reject);
            });
            try {
                writeFileSync(pidFile, JSON.stringify({ pid: child.pid, marker }), { mode: 0o600 });
            } catch (error) {
                process.kill(-child.pid, "SIGTERM");
                throw error;
            } finally {
                child.unref();
            }
        } finally {
            closeSync(log);
        }
    } finally {
        closeSync(lockFd);
        rmSync(lock);
    }
    console.log(`Starting Kev. Check make kev-status for readiness. Log: ${logFile}`);
    printConnection();
}

main().catch((error) => {
    console.error(`kev: ${error.message}`);
    process.exitCode = 1;
});
