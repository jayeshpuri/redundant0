import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";

import { IS_WINDOWS, createManager } from "./platform.ts";
import { killProcessGroup } from "./process.ts";
import type { DependencyStatus } from "./types.ts";

/**
 * Check the runtime's platform and dependency requirements without starting
 * any proxies. Used both for fail-closed probing and for the install prompt.
 */
export function checkRuntimeDependencies(): DependencyStatus {
    const manager = createManager();
    if (!manager.isSupportedPlatform()) {
        return {
            supported: false,
            errors: ["This platform is not supported by @carderne/sandbox-runtime"],
            warnings: [],
            hint:
                "Supported platforms are Linux (bubblewrap), macOS and Windows (alpha). " +
                "Run /sandbox-disable to continue without the sandbox.",
        };
    }
    const deps = manager.checkDependencies();
    const status: DependencyStatus = {
        supported: true,
        errors: deps.errors,
        warnings: deps.warnings,
    };
    if (deps.errors.length === 0) return status;

    const command = installCommandForPlatform();
    if (command && isInstallableError(deps.errors)) status.installCommand = command;
    const hint = platformHint(deps.errors);
    if (hint) status.hint = hint;
    return status;
}

/** Fixed install commands, never derived from user input or project config. */
export function installCommandForPlatform(platform = process.platform): string | undefined {
    if (platform === "win32") {
        return "npx @carderne/sandbox-runtime windows-install";
    }
    if (platform !== "linux") return undefined;

    const candidates: Array<[string, string]> = [
        ["/usr/bin/apt-get", "sudo apt-get update && sudo apt-get install -y bubblewrap socat"],
        ["/usr/bin/dnf", "sudo dnf install -y bubblewrap socat"],
        ["/usr/bin/yum", "sudo yum install -y bubblewrap socat"],
        ["/usr/bin/pacman", "sudo pacman -S --needed --noconfirm bubblewrap socat"],
        ["/usr/bin/zypper", "sudo zypper --non-interactive install bubblewrap socat"],
        ["/sbin/apk", "sudo apk add --no-cache bubblewrap socat"],
        ["/usr/bin/apk", "sudo apk add --no-cache bubblewrap socat"],
    ];
    for (const [manager, command] of candidates) {
        if (existsSync(manager)) return command;
    }
    return undefined;
}

function isInstallableError(errors: string[]): boolean {
    if (IS_WINDOWS) return true;
    return errors.some((error) => /bubblewrap|bwrap|socat/i.test(error));
}

function platformHint(errors: string[]): string | undefined {
    const text = errors.join("\n");
    if (process.platform === "darwin") return undefined;
    if (IS_WINDOWS) {
        return (
            "Windows support is alpha and needs a one-time elevated setup. " +
            "The install command self-elevates with a UAC prompt; no logout is required."
        );
    }
    if (/private \/proc|unprivileged|namespace|apparmor|userns/i.test(text)) {
        return (
            "If bubblewrap is installed but cannot create namespaces, this is usually the " +
            "Ubuntu 24.04+ AppArmor restriction. See docs/sandbox.md (Linux) for a " +
            "profile that grants user namespaces to /usr/bin/bwrap without changing " +
            "the system-wide setting. Containers may also need namespace privileges."
        );
    }
    return undefined;
}

/**
 * Run a fixed install command and capture its output.
 *
 * The command is re-run with `sudo -n` on POSIX so a password prompt can never
 * hang the TUI; if passwordless sudo is unavailable the user is told to run the
 * printed command in a terminal.
 */
export async function installRuntimeDependencies(
    command: string,
    timeoutMs = 10 * 60 * 1000,
): Promise<{ ok: boolean; output: string }> {
    const executed = IS_WINDOWS ? command : command.replace(/\bsudo\b/g, "sudo -n");
    return new Promise((resolvePromise) => {
        let output = "";
        let settled = false;
        const append = (data: Buffer) => {
            output = (output + data.toString("utf8")).slice(-4_000);
        };
        const finish = (result: { ok: boolean; output: string }) => {
            if (settled) return;
            settled = true;
            resolvePromise(result);
        };

        let child: ChildProcess;
        try {
            child = spawn(executed, {
                shell: true,
                stdio: ["ignore", "pipe", "pipe"],
                windowsHide: true,
                env: process.env,
            });
        } catch (error) {
            finish({ ok: false, output: error instanceof Error ? error.message : String(error) });
            return;
        }

        child.stdout?.on("data", append);
        child.stderr?.on("data", append);
        child.once("error", (error) => {
            finish({ ok: false, output: `${output}\n${error.message}`.trim() });
        });
        const timer = setTimeout(() => {
            killProcessGroup(child);
            finish({ ok: false, output: `${output}\nInstall command timed out.`.trim() });
        }, timeoutMs);
        child.once("close", (code) => {
            clearTimeout(timer);
            finish({ ok: code === 0, output: output.trim() });
        });
    });
}
