import { spawnSync, type ChildProcess } from "node:child_process";

import { IS_WINDOWS } from "./platform.ts";

const liveChildren = new Set<ChildProcess>();

export function killAllSandboxes(): void {
    for (const child of liveChildren) {
        killProcessGroup(child);
    }
    liveChildren.clear();
}

export function killProcessGroup(child: ChildProcess): void {
    if (child.pid === undefined) return;
    if (IS_WINDOWS) {
        try {
            spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
                stdio: "ignore",
                windowsHide: true,
                timeout: 5_000,
            });
        } catch {
            // Already gone.
        }
        return;
    }
    try {
        process.kill(-child.pid, "SIGKILL");
    } catch {
        try {
            child.kill("SIGKILL");
        } catch {
            // Already gone.
        }
    }
}

export function trackChild(child: ChildProcess): void {
    liveChildren.add(child);
}

export function untrackChild(child: ChildProcess): void {
    liveChildren.delete(child);
}

export function waitForExit(child: ChildProcess): Promise<number | null> {
    return new Promise((resolvePromise) => {
        let settled = false;
        let exitCode: number | null = null;
        let graceTimer: NodeJS.Timeout | undefined;

        const finish = () => {
            if (settled) return;
            settled = true;
            if (graceTimer) clearTimeout(graceTimer);
            resolvePromise(exitCode);
        };

        child.once("error", () => {
            exitCode = 127;
            finish();
        });
        child.once("exit", (code, signal) => {
            exitCode =
                code ??
                (signal ? 128 + (({ SIGKILL: 9, SIGTERM: 15, SIGINT: 2 } as Record<string, number>)[signal] ?? 1) : 1);
            graceTimer = setTimeout(() => {
                child.stdout?.destroy();
                child.stderr?.destroy();
                finish();
            }, 100);
        });
        child.once("close", finish);
    });
}
