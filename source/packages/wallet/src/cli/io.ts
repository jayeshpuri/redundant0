import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";

export const EXIT = {
    ok: 0,
    error: 1,
    usage: 2,
    locked: 3,
    denied: 4,
    transport: 5,
    declined: 6,
    insufficient: 7,
    busy: 8,
    unknown: 9,
    sendFailed: 10,
} as const;

export class CliError extends Error {
    readonly code: number;
    constructor(code: number, message: string) {
        super(message);
        this.code = code;
        this.name = "CliError";
    }
}

export interface Globals {
    dir?: string;
    chain?: number;
    json: boolean;
    debug: boolean;
}

const GLOBAL_FLAGS = new Set(["--dir", "--chain", "--json", "--debug"]);

export function parseArgs(argv: string[]): {
    globals: Globals;
    command: string;
    args: string[];
} {
    const globals: Globals = { json: false, debug: false };
    const rest: string[] = [];
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index]!;
        if (!GLOBAL_FLAGS.has(arg)) {
            rest.push(arg);
            continue;
        }
        const take = () => {
            const value = argv[index + 1];
            if (value === undefined) throw new CliError(EXIT.usage, `${arg} needs a value`);
            index += 1;
            return value;
        };
        if (arg === "--dir") globals.dir = take();
        else if (arg === "--chain") globals.chain = Number(take());
        else if (arg === "--json") globals.json = true;
        else if (arg === "--debug") globals.debug = true;
    }
    const first = rest[0];
    // `pi-wallet --help` / `-h` is top-level help; `shell --help` must not open
    // the shell (which unlocks keys and needs Tor) just to print usage.
    if (first === undefined || first === "--help" || first === "-h") {
        return { globals, command: "help", args: rest.slice(1) };
    }
    if (first === "shell" && (rest.includes("--help") || rest.includes("-h"))) {
        return { globals, command: "help", args: ["shell"] };
    }
    return { globals, command: first, args: rest.slice(1) };
}

export function print(value: unknown, json: boolean): void {
    if (json) {
        stdout.write(`${JSON.stringify(value)}\n`);
        return;
    }
    if (typeof value === "string") {
        stdout.write(`${value}\n`);
        return;
    }
    stdout.write(`${formatHuman(value)}\n`);
}

function formatHuman(value: unknown): string {
    if (Array.isArray(value)) return value.map(formatHuman).join("\n");
    if (value && typeof value === "object") {
        return Object.entries(value as Record<string, unknown>)
            .map(([key, item]) => {
                const rendered = item && typeof item === "object" ? JSON.stringify(item) : String(item);
                return `${key}: ${rendered}`;
            })
            .join("\n");
    }
    return String(value);
}

export async function ask(question: string, output: NodeJS.WriteStream = stdout): Promise<string> {
    const rl = createInterface({ input: stdin, output });
    try {
        return (await rl.question(question)).trim();
    } finally {
        rl.close();
    }
}

/** Hide passphrase input using the terminal's own raw mode. Prompts go to `output` (stdout by default). */
export async function askSecret(question: string, output: NodeJS.WriteStream = stdout): Promise<string> {
    if (!stdin.isTTY || !output.isTTY) {
        throw new CliError(EXIT.usage, "Passphrase input needs an interactive terminal.");
    }
    return new Promise<string>((resolve, reject) => {
        let value = "";
        let settled = false;
        const finish = (fn: () => void) => {
            if (settled) return;
            settled = true;
            stdin.off("data", onData);
            stdin.off("end", onEnd);
            stdin.setRawMode(false);
            stdin.pause();
            fn();
        };
        const onData = (chunk: string) => {
            for (const char of chunk) {
                if (char === "\r" || char === "\n") {
                    finish(() => {
                        output.write("\n");
                        resolve(value);
                    });
                    return;
                }
                if (char === "\u0003" || char === "\u0004") {
                    finish(() => {
                        output.write("\n");
                        reject(new CliError(EXIT.locked, "Cancelled."));
                    });
                    return;
                }
                if (char === "\u007f" || char === "\b") {
                    if (value) {
                        value = value.slice(0, -1);
                        output.write("\b \b");
                    }
                    continue;
                }
                if (char >= " ") {
                    value += char;
                    output.write("*");
                }
            }
        };
        const onEnd = () => {
            finish(() => reject(new CliError(EXIT.locked, "Input closed before a passphrase was entered.")));
        };
        output.write(question);
        stdin.setRawMode(true);
        stdin.resume();
        stdin.setEncoding("utf8");
        stdin.on("data", onData);
        stdin.once("end", onEnd);
    });
}

export async function confirm(question: string, defaultYes = false): Promise<boolean> {
    const answer = (await ask(`${question} [${defaultYes ? "Y/n" : "y/N"}] `)).toLowerCase();
    if (!answer) return defaultYes;
    return answer === "y" || answer === "yes";
}

export function requireTty(): void {
    if (!process.stdout.isTTY) {
        throw new CliError(EXIT.usage, "This command needs an interactive terminal.");
    }
}

export function option(args: string[], name: string): string | undefined {
    const index = args.indexOf(name);
    if (index === -1) return undefined;
    return args[index + 1];
}

export function flag(args: string[], name: string): boolean {
    return args.includes(name);
}
