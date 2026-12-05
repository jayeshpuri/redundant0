/**
 * Offline fakes for the zkAPI tests: a loopback fake zkapi-clientd daemon,
 * a fake clientd CLI runner, a temp client profile and a fake Pi.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { RunResult, Runner } from "../src/clientd.ts";

export const FUNDING = "0x" + "fa".repeat(20);
export const WALLET = "0x" + "ab".repeat(20);
export const QUOTE_ID = "c".repeat(64);
export const QUOTE_ID_2 = "d".repeat(64);

export type DaemonMode = "ok" | "garbage" | "models-500" | "models-500-once";

export interface FakeDaemon {
    server: Server;
    listen: string;
    mode: DaemonMode;
    requests: Array<{ path: string; auth?: string }>;
    catalog: Array<{ id: string; oa_request_limit_micro_usd: number }>;
    close(): Promise<void>;
}

export async function startDaemon(): Promise<FakeDaemon> {
    const daemon = {
        mode: "ok" as DaemonMode,
        requests: [] as Array<{ path: string; auth?: string }>,
        catalog: [
            { id: "cheap/model", oa_request_limit_micro_usd: 200_000 },
            { id: "mid/model", oa_request_limit_micro_usd: 1_000_000 },
            { id: "big/model", oa_request_limit_micro_usd: 6_000_000 },
            { id: "cheap/model:online", oa_request_limit_micro_usd: 200_000 },
            { id: "no cap", oa_request_limit_micro_usd: 1 },
        ],
    } as FakeDaemon;
    const server = createServer((req, res) => {
        daemon.requests.push({
            path: req.url ?? "",
            ...(req.headers.authorization ? { auth: req.headers.authorization } : {}),
        });
        if (req.url === "/healthz") {
            res.writeHead(200, { "content-type": "application/json" }).end(
                daemon.mode === "garbage" ? "not json" : '{"status":"ok"}',
            );
            return;
        }
        if (req.url === "/v1/models") {
            if (daemon.mode === "models-500")
                return void res.writeHead(500).end('{"error":{"code":"models_unavailable"}}');
            if (daemon.mode === "models-500-once") {
                daemon.mode = "ok";
                return void res.writeHead(502).end("");
            }
            if (daemon.mode === "garbage") return void res.writeHead(200).end("<html>nope</html>");
            res.writeHead(200, { "content-type": "application/json" }).end(
                JSON.stringify({ object: "list", data: daemon.catalog }),
            );
            return;
        }
        res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    daemon.server = server;
    daemon.listen = `127.0.0.1:${port}`;
    daemon.close = () => new Promise((resolve) => server.close(() => resolve()));
    return daemon;
}

export function makeHome(profile: Record<string, unknown> | undefined): { root: string; clientDir: string } {
    const root = mkdtempSync(join(tmpdir(), "zkapi-test-"));
    const clientDir = join(root, "client");
    mkdirSync(clientDir, { recursive: true, mode: 0o700 });
    if (profile) writeFileSync(join(clientDir, "config.json"), JSON.stringify(profile), { mode: 0o600 });
    return { root, clientDir };
}

export function profileFor(listen: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        listen,
        api_key: "local-inference-key-that-should-stay-local-000",
        require_api_key: false,
        relay_url: "tor://127.0.0.1:9050",
        default_model: "cheap/model",
        ...extra,
    };
}

export const STATUS_OUT = [
    "Sepolia withdrawal",
    "Private balance: 0.004812 ETH",
    `Local signing address: ${FUNDING}`,
    "Available for network fees: 0.0001 ETH",
    "ready: The private balance is ready to withdraw.",
    "To quote withdrawal of the full remaining balance, run zkapi-clientd withdraw --to ADDRESS, replacing ADDRESS with your Ethereum destination (keep the same --config-dir if used).",
    "Showing this status does not authorize a transaction.",
].join("\n");

export function quoteOut(id: string, destination = WALLET): string {
    return [
        STATUS_OUT,
        "",
        "Sepolia withdrawal quote",
        "Fixed amount: 0.004812 ETH",
        `Destination: ${destination}`,
        "Local signing address: " + FUNDING,
        "Estimated network fee: 0.00002 ETH",
        "Quote expires: 2026-11-29T18:00:00Z",
        `To authorize this exact quote: zkapi-clientd withdraw --approve ${id}`,
        "Keep the same --config-dir if used. Quoting does not sign or broadcast.",
    ].join("\n");
}

export interface FakeCli {
    runner: Runner;
    calls: string[][];
    respond: (args: string[]) => RunResult;
}

export function fakeCli(respond: (args: string[]) => RunResult): FakeCli {
    const cli: FakeCli = {
        calls: [],
        respond,
        runner: async (_command, args) => {
            cli.calls.push(args);
            return cli.respond(args);
        },
    };
    return cli;
}

export const ok = (stdout: string): RunResult => ({ code: 0, stdout, stderr: "" });
export const fail = (stderr: string, stdout = ""): RunResult => ({ code: 1, stdout, stderr });

type Handler = (event: any, ctx: any) => unknown;

export function createPi(
    options: {
        confirm?: (title: string, message: string) => boolean | Promise<boolean>;
        hasUI?: boolean;
        input?: string;
    } = {},
) {
    const handlers = new Map<string, Handler[]>();
    const commands = new Map<string, { handler: (args: string, ctx: any) => Promise<void> }>();
    const sent: Array<{ content: unknown; options?: unknown }> = [];
    const blocks: Array<{ customType: string; content: string; display: boolean }> = [];
    const notes: Array<{ message: string; type?: string }> = [];
    const confirms: Array<{ title: string; message: string }> = [];
    const status = new Map<string, string | undefined>();
    const providers = new Map<string, any>();
    const mcpServers = new Map<string, unknown>();
    const models: Array<{ provider: string; id: string }> = [];
    const auth = { loggedIn: true };
    const pi = {
        registerProvider(name: string, config: unknown) {
            providers.set(name, config);
        },
        registerMcpServer(name: string, config: unknown) {
            mcpServers.set(name, config);
        },
        async setModel(model: { provider: string; id: string }) {
            if (!auth.loggedIn) return false;
            models.push(model);
            return true;
        },
        on(name: string, handler: Handler) {
            handlers.set(name, [...(handlers.get(name) ?? []), handler]);
        },
        registerCommand(name: string, command: { handler: (args: string, ctx: any) => Promise<void> }) {
            commands.set(name, command);
        },
        sendUserMessage(content: unknown, opts?: unknown) {
            sent.push({ content, options: opts });
        },
        sendMessage(message: { customType: string; content: string; display: boolean }) {
            blocks.push(message);
        },
    };
    const ctx = {
        modelRegistry: {
            find: (provider: string, id: string) =>
                (providers.get(provider)?.models ?? []).some((m: { id: string }) => m.id === id)
                    ? { provider, id }
                    : undefined,
        },
        hasUI: options.hasUI ?? true,
        ui: {
            notify: (message: string, type?: string) => notes.push({ message, type }),
            setStatus: (key: string, text: string | undefined) => status.set(key, text),
            confirm: async (title: string, message: string) => {
                confirms.push({ title, message });
                return options.confirm ? options.confirm(title, message) : true;
            },
            input: async () => options.input,
        },
    };
    async function emit(name: string, event: any): Promise<any> {
        let last: any;
        for (const handler of handlers.get(name) ?? []) {
            const result = await handler(event, ctx);
            if (result !== undefined) last = result;
        }
        return last;
    }
    async function command(name: string, args: string): Promise<void> {
        const entry = commands.get(name);
        if (!entry) throw new Error(`no /${name}`);
        await entry.handler(args, ctx);
    }
    return {
        pi,
        handlers,
        commands,
        sent,
        blocks,
        notes,
        confirms,
        status,
        providers,
        mcpServers,
        models,
        auth,
        ctx,
        emit,
        command,
    };
}

let callCounter = 0;
export function delegateCall(input: Record<string, unknown>, toolName = "mcp__zkapi__zkapi_delegate") {
    callCounter += 1;
    return { type: "tool_call", toolCallId: `call-${callCounter}`, toolName, input };
}

export function delegateResult(
    call: { toolCallId: string; toolName: string; input: unknown },
    result: { text: string; isError?: boolean; usage?: number },
) {
    return {
        type: "tool_result",
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        input: call.input,
        content: [{ type: "text", text: result.text }],
        isError: result.isError ?? false,
        ...(result.usage !== undefined
            ? { structuredContent: { answer: result.text, usage: { total_tokens: result.usage } } }
            : {}),
    };
}
