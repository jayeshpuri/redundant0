import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { lookup } from "node:dns/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadServices } from "./configure.ts";

const BEGIN = "# >>> safesign fixtures >>>";
const END = "# <<< safesign fixtures <<<";

export function hostsPath(): string {
    return process.platform === "win32" ? "C:\\Windows\\System32\\drivers\\etc\\hosts" : "/etc/hosts";
}

function names(): string[] {
    return Object.values(loadServices().fixtures).map((fixture) => fixture.name);
}

function block(): string {
    return `${BEGIN}\n127.0.0.1 ${names().join(" ")}\n${END}\n`;
}

function strip(existing: string): string {
    for (const [begin, end] of [
        [BEGIN, END],
        ["# >>> re0 fixtures >>>", "# <<< re0 fixtures <<<"],
    ] as const) {
        const from = existing.indexOf(begin);
        const to = existing.indexOf(end, from + begin.length);
        if (from !== -1 && to !== -1) existing = existing.slice(0, from) + existing.slice(to + end.length);
    }
    return existing;
}

export function renderHosts(): string {
    return block();
}

export function applyHosts(): { file: string; names: string[] } {
    return writeBlock(`${strip(readHostsFile()).replace(/\s*$/, "")}\n\n${block()}`, "--apply");
}

export function removeHosts(): { file: string } {
    const file = hostsPath();
    if (!existsSync(file)) return { file };
    writeBlock(`${strip(readFileSync(file, "utf8")).replace(/\s*$/, "")}\n`, "--remove");
    return { file };
}

function readHostsFile(): string {
    const file = hostsPath();
    return existsSync(file) ? readFileSync(file, "utf8") : "";
}

function writeBlock(contents: string, flag: "--apply" | "--remove"): { file: string; names: string[] } {
    const file = hostsPath();
    let elevated = false;
    try {
        writeFileSync(file, contents);
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if ((code === "EACCES" || code === "EPERM") && canElevate()) {
            elevateWrite(file, contents, flag);
            elevated = true;
        } else {
            throw new Error(permissionMessage(file, flag, error));
        }
    }
    // elevateWrite flushes under the same sudo, so there is only one prompt.
    if (!elevated) flushDns();
    return { file, names: names() };
}

/** Only try sudo from an interactive terminal; never hang a CI or piped run. */
function canElevate(): boolean {
    return (
        process.platform !== "win32" &&
        Boolean(process.stdin.isTTY) &&
        !process.env.CI &&
        (process.getuid?.() ?? 0) !== 0
    );
}

function elevateWrite(file: string, contents: string, flag: "--apply" | "--remove"): void {
    const dir = mkdtempSync(join(tmpdir(), "safesign-hosts-"));
    const temp = join(dir, "hosts");
    try {
        writeFileSync(temp, contents, { mode: 0o600 });
        const flush =
            process.platform === "darwin"
                ? "dscacheutil -flushcache; killall -HUP mDNSResponder"
                : process.platform === "linux"
                  ? "resolvectl flush-caches 2>/dev/null || true"
                  : "true";
        const script = `cp ${shellQuote(temp)} ${shellQuote(file)} && ${flush}`;
        console.log(`${file} needs administrator access; asking sudo to update it...`);
        const copy = spawnSync("sudo", ["sh", "-c", script], { stdio: "inherit" });
        if (copy.error) throw new Error(permissionMessage(file, flag, copy.error));
        if (copy.status !== 0)
            throw new Error(permissionMessage(file, flag, new Error(`sudo exited with ${copy.status}`)));
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

function shellQuote(value: string): string {
    return `'${value.replaceAll("'", `'\\''`)}'`;
}

function permissionMessage(file: string, flag: string, error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    const hint =
        process.platform === "win32"
            ? `Open an elevated terminal ("Run as administrator") and run:\n  npm run showcase:hosts -- ${flag}`
            : `Run once with administrator access:\n  sudo env "PATH=$PATH" npm run showcase:hosts -- ${flag}`;
    return `Could not write ${file}: ${message}\n${hint}`;
}

function flushDns(): void {
    if (process.platform === "darwin") {
        spawnSync("dscacheutil", ["-flushcache"], { stdio: "ignore" });
        spawnSync("killall", ["-HUP", "mDNSResponder"], { stdio: "ignore" });
    } else if (process.platform === "win32") {
        spawnSync("ipconfig", ["/flushdns"], { stdio: "ignore" });
    } else {
        spawnSync("resolvectl", ["flush-caches"], { stdio: "ignore" });
    }
}

export async function nameResolves(name: string): Promise<boolean> {
    try {
        const result = await lookup(name, { family: 4 });
        return result.address === "127.0.0.1";
    } catch {
        return false;
    }
}
