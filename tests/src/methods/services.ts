import { relative, resolve } from "node:path";

import type { MethodContext, ShowcaseMethod } from "../types.ts";
import { findFixtureByArg, loadServices } from "../configure.ts";
import { freePort, spawnProcess, stopProcess, waitForReady, type RunningProcess } from "../fixture-runtime.ts";
import { fixtureRouteStatus } from "../fixture-status.ts";
import { ProxyUnavailableError, proxyUrl, startProxy, stopProxy } from "../proxy.ts";
import { optionalNumber, requireString } from "./params.ts";

interface ServiceResource extends RunningProcess {
    kind: "service";
    fixture?: { id: string; name: string; proxyPort: number };
}

function serviceName(input: Record<string, unknown>): string {
    return requireString(input, "service");
}

function resource(context: MethodContext, name: string): ServiceResource {
    const value = context.resources.get(name) as ServiceResource | undefined;
    if (!value || value.kind !== "service") throw new Error(`Unknown service ${name}`);
    return value;
}

function safeCwd(value: unknown): string {
    const cwd = resolve(typeof value === "string" ? value : process.cwd());
    const rel = relative(process.cwd(), cwd);
    if (rel === ".." || rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`)) {
        throw new Error("service cwd must stay inside the repository");
    }
    return cwd;
}

function envValues(value: unknown): Record<string, string> {
    if (value === undefined) return {};
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("env must be an object");
    return Object.fromEntries(
        Object.entries(value).map(([key, entry]) => {
            if (typeof entry !== "string") throw new Error(`env.${key} must be a string`);
            return [key, entry];
        }),
    );
}

export const serviceStart: ShowcaseMethod = async (input, context) => {
    const name = serviceName(input);
    if (context.resources.has(name)) throw new Error(`Resource ${name} already exists`);

    const services = loadServices();
    const args = input.args ?? [];
    if (!Array.isArray(args) || !args.every((value) => typeof value === "string"))
        throw new Error("args must be strings");
    const cwd = safeCwd(input.cwd);

    // A registered fixture is recognised explicitly (`fixture: x402`) or by its
    // entry point (`args: [tests/fixtures/...]`), so existing cases get the
    // named nginx route without editing their YAML.
    const requestedFixture = typeof input.fixture === "string" ? input.fixture : undefined;
    const fixture = requestedFixture
        ? services.fixtures[requestedFixture]
        : args[0]
          ? findFixtureByArg(args[0], services, cwd)
          : undefined;
    if (requestedFixture && !fixture) {
        throw new Error(
            `Unknown fixture "${requestedFixture}". Available: ${Object.keys(services.fixtures).join(", ")}`,
        );
    }

    const configuredEnv = envValues(input.env);

    let port: number | undefined;
    let command: string;
    let commandArgs: string[];
    let readyText: string | undefined;
    let readyPath: string | undefined;

    if (fixture) {
        // Fixed port so the nginx name is stable between runs. The fixture owns
        // its port; `port: auto` in a case is upgraded to it.
        port = fixture.port;
        command = process.execPath;
        commandArgs = [fixture.file];
        readyText = typeof input.readyText === "string" ? input.readyText : fixture.readyText;
        readyPath = typeof input.readyPath === "string" ? input.readyPath : fixture.health;
    } else {
        command = requireString(input, "command");
        commandArgs = args;
        if (input.port === "auto") {
            port = await freePort();
        } else if (input.port === undefined) {
            port = undefined;
        } else if (typeof input.port === "number") {
            port = input.port;
        } else {
            throw new Error("port must be auto or an integer from 1 to 65535");
        }
        if (port !== undefined && (!Number.isInteger(port) || port <= 0 || port > 65_535)) {
            throw new Error("port must be auto or an integer from 1 to 65535");
        }
        readyText = typeof input.readyText === "string" ? input.readyText : undefined;
        readyPath = typeof input.readyPath === "string" ? input.readyPath : undefined;
    }

    if (port !== undefined) configuredEnv.PORT = String(port);

    // Preserve the RunningProcess identity (do not spread): capture() mutates
    // value.output on the original object, and waitForReady reads value.output.
    const running = spawnProcess(command, commandArgs, { cwd, env: { ...process.env, ...configuredEnv } });
    const value: ServiceResource = Object.assign(running, {
        kind: "service" as const,
        ...(fixture ? { fixture: { id: fixture.id, name: fixture.name, proxyPort: services.proxyPort } } : {}),
    });
    context.resources.set(name, value);
    context.addCleanup(async () => {
        if (value.fixture) await stopProxy();
        await stopProcess(value);
        context.resources.delete(name);
    });

    const readyUrl =
        port !== undefined && readyPath
            ? `http://127.0.0.1:${port}${readyPath.startsWith("/") ? "" : "/"}${readyPath}`
            : undefined;
    await waitForReady(value, {
        text: readyText,
        url: readyUrl,
        timeoutMs: optionalNumber(input, "startupTimeoutMs", 15_000),
        signal: context.signal,
    });

    // Only after the fixture is healthy, so the named route never points at a
    // dead upstream for longer than the readiness probe. The named route is a
    // convenience: if nginx is not installed the case still runs on `url`.
    let proxyStarted = false;
    if (fixture) {
        try {
            await startProxy({ name: fixture.name, upstreamPort: fixture.port, proxyPort: services.proxyPort });
            proxyStarted = true;
        } catch (error) {
            if (!(error instanceof ProxyUnavailableError)) throw error;
            context.diagnostics.push(`Named route skipped: ${error.message}`);
        }
    }

    if (fixture) {
        const status = await fixtureRouteStatus(fixture, services.proxyPort, proxyStarted);
        console.log(`[fixture] ${status.line}`);
        context.notes.push(status.line);
        if (status.diagnostic) context.diagnostics.push(status.diagnostic);
    }

    return {
        service: name,
        ready: true,
        ...(port === undefined ? {} : { port, url: `http://127.0.0.1:${port}` }),
        ...(fixture
            ? {
                  fixture: fixture.id,
                  name: fixture.name,
                  ...(proxyStarted ? { publicUrl: proxyUrl(fixture.name, services.proxyPort) } : {}),
              }
            : {}),
    };
};

export const serviceWaitForOutput: ShowcaseMethod = async (input, context) => {
    const value = resource(context, serviceName(input));
    const text = requireString(input, "text");
    const timeoutMs = optionalNumber(input, "timeoutMs", 10_000);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (context.signal.aborted) throw context.signal.reason;
        if (value.output.includes(text)) return { matched: true, text };
        if (value.process.exitCode !== null)
            throw new Error(`Service exited while waiting for output: ${value.output}`);
        await new Promise((resolveWait) => setTimeout(resolveWait, 50));
    }
    throw new Error(`Service output did not contain ${JSON.stringify(text)} within ${timeoutMs}ms`);
};

export const serviceStop: ShowcaseMethod = async (input, context) => {
    const name = serviceName(input);
    const value = resource(context, name);
    if (value.fixture) await stopProxy();
    await stopProcess(value);
    context.resources.delete(name);
    return { stopped: true };
};

export const httpRequest: ShowcaseMethod = async (input, context) => {
    const url = requireString(input, "url");
    const method = typeof input.method === "string" ? input.method.toUpperCase() : "GET";
    const headers = envValues(input.headers);
    const body = input.json === undefined ? undefined : JSON.stringify(input.json);
    if (body !== undefined) headers["content-type"] ??= "application/json";
    const response = await fetch(url, { method, headers, body, signal: context.signal });
    const text = await response.text();
    let parsed: unknown = text;
    try {
        parsed = JSON.parse(text);
    } catch {
        /* retain text */
    }
    return {
        status: response.status,
        ok: response.ok,
        contentType: response.headers.get("content-type"),
        body: parsed,
    };
};
