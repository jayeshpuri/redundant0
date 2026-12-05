import { execFile } from "node:child_process";
import http from "node:http";
import https from "node:https";
import { connect, isIPv4, isIPv6, type Socket } from "node:net";
import * as tls from "node:tls";
import { Readable } from "node:stream";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { FetchRequest } from "ethers";

import type { SignerConfig, TorMode } from "./config.ts";
import { recordWalletEgress } from "../mcp/egress.ts";

const run = promisify(execFile);

export interface TransportStatus {
    mode: TorMode;
    endpoint: string;
    proxy: "up" | "down" | "bypassed";
    exit: "tor" | "degraded" | "unchecked" | "bypassed";
    ready: boolean;
    detail: string;
}

/** Offline SOCKS5 greeting: proves the proxy is listening without leaving the machine. */
export function socksHandshake(endpoint: string, timeoutMs = 3000): Promise<{ ok: boolean; detail: string }> {
    const { host, port } = splitEndpoint(endpoint);
    return new Promise((resolve) => {
        const socket = connect({ host, port });
        let settled = false;
        let reply = Buffer.alloc(0);
        const done = (ok: boolean, detail: string) => {
            if (settled) return;
            settled = true;
            socket.destroy();
            resolve({ ok, detail });
        };

        socket.setTimeout(timeoutMs, () => done(false, "SOCKS5 handshake timed out"));
        socket.on("error", (error) => done(false, error.message));
        socket.on("connect", () => socket.write(Buffer.from([0x05, 0x01, 0x00])));
        socket.on("data", (chunk) => {
            reply = Buffer.concat([reply, chunk]);
            if (reply.length < 2) return;
            if (reply[0] !== 0x05) return done(false, "port is not a SOCKS5 proxy");
            if (reply[1] === 0x00 || reply[1] === 0x02) {
                return done(true, "SOCKS5 proxy accepted the greeting");
            }
            done(false, `SOCKS5 proxy rejected auth methods (0x${reply[1].toString(16)})`);
        });
    });
}

/**
 * Definitive public-Tor check. curl resolves the host through the proxy, so the
 * DNS lookup and the request both leave from a Tor exit.
 *
 * The check endpoint occasionally resets connections, so retry a few times
 * before refusing the transport.
 */
async function checkTorExit(endpoint: string, timeoutMs = 20_000): Promise<{ tor: boolean; detail: string }> {
    const attempts = Math.max(1, Number(process.env.WALLET_SIGNER_TOR_EXIT_ATTEMPTS ?? 3) || 3);
    let detail = "Tor exit was not checked";
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
        const result = await checkTorExitOnce(endpoint, timeoutMs);
        if (result.tor) {
            recordWalletEgress({
                ts: new Date().toISOString(),
                dest: "check.torproject.org",
                purpose: "tor:exit",
                status: "tor",
                detail: result.detail,
            });
            return result;
        }
        detail = result.detail;
        if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
    recordWalletEgress({
        ts: new Date().toISOString(),
        dest: "check.torproject.org",
        purpose: "tor:exit",
        status: "blocked",
        detail: detail.replace(/\s+/g, " ").slice(0, 120),
    });
    return { tor: false, detail };
}

async function checkTorExitOnce(endpoint: string, timeoutMs = 20_000): Promise<{ tor: boolean; detail: string }> {
    try {
        const { stdout } = await run(
            "curl",
            [
                "--disable", // Ignore .curlrc and NO_PROXY for the attestation request.
                "--noproxy",
                "",
                "--socks5-hostname",
                endpoint,
                "--silent",
                "--show-error",
                "--max-time",
                String(Math.ceil(timeoutMs / 1000)),
                "https://check.torproject.org/api/ip",
            ],
            { timeout: timeoutMs + 2_000 },
        );
        const body = JSON.parse(stdout) as { IsTor?: boolean; IP?: string };
        if (body.IsTor === true) return { tor: true, detail: "public Tor exit confirmed" };
        return { tor: false, detail: "checker did not identify a public Tor exit" };
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { tor: false, detail: `could not confirm a Tor exit: ${message}` };
    }
}

export async function checkTransport(cfg: SignerConfig, options: ProbeOptions = {}): Promise<TransportStatus> {
    const status = await evaluateTransport(cfg, options);
    // The cheap per-draft probe runs often; log only full checks.
    if (options.probeExit !== false) {
        recordWalletEgress({
            ts: new Date().toISOString(),
            dest: "tor-proxy",
            purpose: "tor:transport",
            status: status.proxy === "bypassed" ? "bypassed" : status.ready ? "ready" : "blocked",
            detail: `${status.mode} ${status.endpoint} ${status.proxy}/${status.exit}`.slice(0, 120),
        });
    }
    return status;
}

interface ProbeOptions {
    probeExit?: boolean;
    exitCheck?: typeof checkTorExit;
}

async function evaluateTransport(cfg: SignerConfig, options: ProbeOptions = {}): Promise<TransportStatus> {
    const endpoint = cfg.torSocks;
    const base = { mode: cfg.torMode, endpoint } as const;

    if (cfg.torBreakglass) {
        if (cfg.explicitTor || routing?.explicit)
            throw new Error("WALLET_TOR=1 conflicts with signer break-glass; routing was not changed.");
        if (cfg.release) {
            throw new Error("WALLET_SIGNER_TOR_BREAKGLASS is refused in release builds. Start Tor.");
        }
        return {
            ...base,
            proxy: "bypassed",
            exit: "bypassed",
            ready: true,
            detail: "DEVELOPER BREAK-GLASS: direct RPC is in use and must be audited",
        };
    }

    const handshake = await socksHandshake(endpoint);
    if (!handshake.ok) {
        return {
            ...base,
            proxy: "down",
            exit: "unchecked",
            ready: false,
            detail: handshake.detail,
        };
    }

    if (options.probeExit === false) {
        return {
            ...base,
            proxy: "up",
            exit: "unchecked",
            ready: true,
            detail: "SOCKS connected; Tor exit unverified",
        };
    }

    const exit = await (options.exitCheck ?? checkTorExit)(endpoint);
    return {
        ...base,
        proxy: "up",
        exit: exit.tor ? "tor" : "degraded",
        ready: exit.tor,
        detail: exit.detail,
    };
}

/** Fail closed: a signer with no proven private transport does not start. */
export async function assertTransport(cfg: SignerConfig, options: ProbeOptions = {}): Promise<TransportStatus> {
    const status = await checkTransport(cfg, options);
    if (!status.ready) {
        throw new Error(
            `Tor is not ready (${status.proxy}/${status.exit}: ${status.detail}). ` +
                "Payments are blocked; start Tor or fix the SOCKS proxy. " +
                "The only bypass is WALLET_SIGNER_TOR_BREAKGLASS=1 and it is refused in release builds.",
        );
    }
    // Developer bypass must describe the route actually in use.
    if (status.proxy === "bypassed") {
        if (routing?.explicit) throw new Error("Signer break-glass conflicts with the installed explicit Tor route.");
        uninstallTorProcessRouting();
        installDirectEgressTap();
    } else {
        installTorProcessRouting(cfg.torSocks);
        if (routing) {
            routing.verified = status.exit === "tor";
            if (cfg.explicitTor) routing.explicit = true;
        }
    }
    return status;
}

/**
 * Establishes a SOCKS5 (SOCKS5h) connection through the Tor SOCKS proxy.
 * Resolves domain names (including .onion addresses) remotely in Tor.
 */
export function socksConnect(
    endpoint: string,
    targetHost: string,
    targetPort: number,
    timeoutMs = 30_000,
): Promise<Socket> {
    const { host: socksHost, port: socksPort } = splitEndpoint(endpoint);

    return new Promise((resolve, reject) => {
        const socket = connect({ host: socksHost, port: socksPort });
        let settled = false;
        let stage: "greeting" | "connect" = "greeting";
        let buffer = Buffer.alloc(0);

        const fail = (err: Error) => {
            if (settled) return;
            settled = true;
            socket.destroy();
            reject(err);
        };

        socket.setTimeout(timeoutMs, () =>
            fail(new Error(`SOCKS5 connection to ${targetHost}:${targetPort} timed out`)),
        );
        socket.on("error", fail);

        socket.on("connect", () => {
            // SOCKS5 greeting: VER=0x05, NMETHODS=0x01, METHOD=0x00 (No Auth)
            socket.write(Buffer.from([0x05, 0x01, 0x00]));
        });

        socket.on("data", (chunk) => {
            buffer = Buffer.concat([buffer, chunk]);

            if (stage === "greeting") {
                if (buffer.length < 2) return;
                if (buffer[0] !== 0x05 || buffer[1] !== 0x00) {
                    return fail(new Error(`SOCKS5 greeting failed (auth rejected 0x${buffer[1].toString(16)})`));
                }
                buffer = buffer.subarray(2);
                stage = "connect";

                const hostBuf = Buffer.from(targetHost, "utf8");
                const portBuf = Buffer.alloc(2);
                portBuf.writeUInt16BE(targetPort, 0);

                let atypBuf: Buffer;
                if (isIPv4(targetHost)) {
                    atypBuf = Buffer.concat([Buffer.from([0x01]), Buffer.from(targetHost.split(".").map(Number))]);
                } else if (isIPv6(targetHost)) {
                    return fail(new Error("IPv6 SOCKS5 address not supported"));
                } else {
                    // ATYP 0x03: Domain name (used for .onion and DNS hostnames, resolved remotely by Tor)
                    atypBuf = Buffer.concat([Buffer.from([0x03, hostBuf.length]), hostBuf]);
                }

                const req = Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), atypBuf, portBuf]);
                socket.write(req);
                return;
            }

            if (stage === "connect") {
                if (buffer.length < 4) return;
                const rep = buffer[1];
                if (rep !== 0x00) {
                    return fail(
                        new Error(
                            `SOCKS5 connect to ${targetHost}:${targetPort} failed with code 0x${rep.toString(16)}`,
                        ),
                    );
                }

                const atyp = buffer[3];
                let boundAddrLen = 0;
                if (atyp === 0x01) boundAddrLen = 4 + 2;
                else if (atyp === 0x03) {
                    if (buffer.length < 5) return;
                    boundAddrLen = 1 + buffer[4] + 2;
                } else if (atyp === 0x04) boundAddrLen = 16 + 2;

                if (buffer.length < 4 + boundAddrLen) return;

                socket.removeAllListeners("data");
                socket.removeAllListeners("error");
                socket.setTimeout(0);
                settled = true;

                const remaining = buffer.subarray(4 + boundAddrLen);
                if (remaining.length > 0) {
                    socket.unshift(remaining);
                }
                resolve(socket);
            }
        });
    });
}

/**
 * True for hosts that never leave the machine (localhost, 127.0.0.0/8, ::1).
 * Tor exits refuse loopback anyway, and local services (the approval bridge, the
 * paid-API servers) must keep working with Tor on.
 */
export function isLoopbackHost(hostname: string): boolean {
    const host = hostname
        .toLowerCase()
        .replace(/^\[|\]$/g, "")
        .replace(/\.$/, "");
    if (host === "localhost" || host.endsWith(".localhost")) return true;
    if (isIPv4(host)) return host.startsWith("127.");
    if (isIPv6(host)) return host === "::1" || host === "0:0:0:0:0:0:0:1";
    return false;
}

/**
 * http/https agents that open every non-loopback connection through the SOCKS5
 * proxy (hostnames resolve inside Tor). A dead proxy is a connection error:
 * there is no direct fallback.
 */
export function createTorAgent(endpoint: string): { httpAgent: http.Agent; httpsAgent: https.Agent } {
    splitEndpoint(endpoint);
    type Callback<T> = (err: Error | null, stream?: T) => void;
    type Connector<O, T> = (options: O, callback: Callback<T>) => T | undefined;
    // Node's Agent ignores a `createConnection` passed in its constructor
    // options (that is a ClientRequest option): it must be set on the instance,
    // otherwise every request silently connects directly.
    const httpAgent = new http.Agent({ keepAlive: true });
    const httpConnect: Connector<http.ClientRequestArgs, Socket> = (options, callback) => {
        const host = options.hostname || options.host || "localhost";
        const port = Number(options.port) || 80;
        if (isLoopbackHost(host)) return connect({ host, port });
        noteEgress(`http://${host.includes(":") ? `[${host}]` : host}:${port}`, "connect", "tor");
        socksConnect(endpoint, host, port, options.timeout)
            .then((socket) => callback(null, socket))
            .catch((err: Error) => callback(err));
        return undefined;
    };
    (httpAgent as unknown as { createConnection: typeof httpConnect }).createConnection = httpConnect;

    const httpsAgent = new https.Agent({ keepAlive: true });
    const httpsConnect: Connector<https.RequestOptions, tls.TLSSocket> = (options, callback) => {
        const host = options.hostname || options.host || "localhost";
        const port = Number(options.port) || 443;
        const servername = options.servername || (isIPv4(host) || isIPv6(host) ? undefined : host);
        const tlsOptions: tls.ConnectionOptions = {
            ca: options.ca,
            cert: options.cert,
            key: options.key,
            rejectUnauthorized: options.rejectUnauthorized,
            servername,
        };
        if (isLoopbackHost(host)) return tls.connect({ ...tlsOptions, host, port });
        noteEgress(`https://${host.includes(":") ? `[${host}]` : host}:${port}`, "connect", "tor");
        socksConnect(endpoint, host, port, options.timeout)
            .then((socket) => {
                const tlsSocket = tls.connect({ ...tlsOptions, socket });
                tlsSocket.once("error", (err) => callback(err));
                tlsSocket.once("secureConnect", () => callback(null, tlsSocket));
            })
            .catch((err: Error) => callback(err));
        return undefined;
    };
    (httpsAgent as unknown as { createConnection: typeof httpsConnect }).createConnection = httpsConnect;

    return { httpAgent, httpsAgent };
}

/** Repeats of the same (host, purpose, route) inside this window are folded into one row. */
const EGRESS_COALESCE_MS = 10_000;
const lastNoted = new Map<string, number>();

/**
 * One central egress row per outbound request (loopback is not egress). Every
 * wallet module's traffic (trades, quotes, prices, balances, x402, 7702,
 * receipts) goes through global fetch or ethers' getUrl, so it is recorded
 * here once rather than at each call site.
 */
export function noteEgress(rawUrl: string, purpose: string, via: "tor" | "direct", now = Date.now()): void {
    let host: string;
    try {
        const url = new URL(rawUrl);
        if (isLoopbackHost(url.hostname)) return;
        host = url.host;
    } catch {
        return;
    }
    const route = via === "tor" && installedRpcRoute() !== "tor" ? "SOCKS (Tor exit unverified)" : via;
    const key = `${host}|${purpose}|${route}`;
    const last = lastNoted.get(key);
    if (last !== undefined && now - last < EGRESS_COALESCE_MS) return;
    if (lastNoted.size > 1_000) lastNoted.clear();
    lastNoted.set(key, now);
    recordWalletEgress({ ts: new Date(now).toISOString(), dest: host, purpose, detail: `via ${route}` });
}

/** "rpc eth_call", "rpc batch(3)", or "http POST" for an ethers request. */
function rpcPurpose(req: FetchRequest): string {
    try {
        const body = req.body;
        if (body) {
            const parsed = JSON.parse(Buffer.from(body).toString("utf8")) as unknown;
            if (Array.isArray(parsed)) return `rpc batch(${parsed.length})`;
            const method = (parsed as { method?: unknown }).method;
            if (typeof method === "string" && /^[A-Za-z0-9_]{1,64}$/.test(method)) return `rpc ${method}`;
        }
    } catch {
        // Not JSON-RPC.
    }
    return `http ${req.method}`;
}

function fetchMethod(input: string | URL | Request, init?: RequestInit): string {
    return (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
}

let directTap: { restore: () => void } | undefined;

/**
 * With Tor off, still record every fetch / ethers request (route "direct").
 * Replaced by the Tor hooks when Tor routing is installed later.
 */
export function installDirectEgressTap(): void {
    if (routing || directTap) return;
    const nativeFetch = globalThis.fetch;
    globalThis.fetch = async function egressFetch(input: string | URL | Request, init?: RequestInit) {
        try {
            noteEgress(requestUrl(input), `http ${fetchMethod(input, init)}`, "direct");
        } catch {
            // Recording never blocks a request.
        }
        return nativeFetch(input, init);
    } as typeof fetch;
    const defaultGetUrl = FetchRequest.createGetUrlFunc();
    FetchRequest.registerGetUrl(async (req, signal) => {
        noteEgress(req.url, rpcPurpose(req), "direct");
        return defaultGetUrl(req, signal);
    });
    directTap = {
        restore: () => {
            globalThis.fetch = nativeFetch;
            FetchRequest.registerGetUrl(defaultGetUrl);
        },
    };
}

export function uninstallDirectEgressTap(): void {
    directTap?.restore();
    directTap = undefined;
}

const NULL_BODY_STATUS = new Set([101, 204, 205, 304]);
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

function requestUrl(input: string | URL | Request): string {
    if (typeof input === "string") return input;
    if (input instanceof URL) return input.href;
    return input.url;
}

/** Minimal WHATWG fetch over node:http(s) with the Tor agents (no undici dependency). */
async function fetchThroughAgents(
    request: Request,
    agents: { httpAgent: http.Agent; httpsAgent: https.Agent },
    redirects = 0,
): Promise<Response> {
    const url = new URL(request.url);
    const secure = url.protocol === "https:";
    const body = request.body ? Buffer.from(await request.arrayBuffer()) : undefined;
    const headers: Record<string, string> = {};
    request.headers.forEach((value, key) => {
        headers[key] = value;
    });
    headers["accept-encoding"] ??= "gzip, deflate, br";
    if (body) headers["content-length"] = String(body.length);

    return new Promise<Response>((resolve, reject) => {
        const req = (secure ? https : http).request(
            url,
            {
                method: request.method,
                headers,
                agent: secure ? agents.httpsAgent : agents.httpAgent,
                signal: request.signal,
            },
            (res) => {
                const status = res.statusCode ?? 0;
                const location = res.headers.location;
                if (REDIRECT_STATUS.has(status) && location && request.redirect !== "manual") {
                    res.resume();
                    if (request.redirect === "error") {
                        reject(new TypeError(`fetch failed: redirect to ${location} refused (redirect: "error")`));
                        return;
                    }
                    if (redirects >= 20) {
                        reject(new TypeError("fetch failed: too many redirects"));
                        return;
                    }
                    const toGet = status === 303 || ((status === 301 || status === 302) && request.method === "POST");
                    const method = toGet ? "GET" : request.method;
                    const nextHeaders = new Headers(request.headers);
                    if (toGet) for (const name of ["content-type", "content-length"]) nextHeaders.delete(name);
                    const next = new URL(location, url);
                    // Never let an external response select a new authority,
                    // including loopback, private IPs or DNS aliases for them.
                    // DNS stays inside Tor; resolving here would leak DNS and
                    // still leave a rebinding race. Intentional loopback calls
                    // enter via the native-fetch path, not this redirect path.
                    if (next.origin !== url.origin) {
                        reject(new TypeError("fetch failed: cross-origin redirect refused"));
                        return;
                    }
                    const nextRequest = new Request(next, {
                        method,
                        headers: nextHeaders,
                        body: toGet || method === "HEAD" ? undefined : body,
                        redirect: request.redirect,
                        signal: request.signal,
                    });
                    fetchThroughAgents(nextRequest, agents, redirects + 1).then(resolve, reject);
                    return;
                }

                const responseHeaders = new Headers();
                for (const [name, value] of Object.entries(res.headers)) {
                    if (Array.isArray(value)) for (const item of value) responseHeaders.append(name, item);
                    else if (value !== undefined) responseHeaders.set(name, value);
                }
                let stream: Readable = res;
                const encoding = String(res.headers["content-encoding"] ?? "")
                    .trim()
                    .toLowerCase();
                const decoder =
                    encoding === "gzip" || encoding === "x-gzip"
                        ? zlib.createGunzip()
                        : encoding === "deflate"
                          ? zlib.createInflate()
                          : encoding === "br"
                            ? zlib.createBrotliDecompress()
                            : undefined;
                if (decoder) {
                    stream = res.pipe(decoder);
                    res.once("error", (err) => decoder.destroy(err));
                    responseHeaders.delete("content-encoding");
                    responseHeaders.delete("content-length");
                }
                const empty = request.method === "HEAD" || NULL_BODY_STATUS.has(status);
                if (empty) res.resume();
                const response = new Response(empty ? null : (Readable.toWeb(stream) as ReadableStream<Uint8Array>), {
                    status,
                    statusText: res.statusMessage,
                    headers: responseHeaders,
                });
                Object.defineProperty(response, "url", { value: url.href });
                if (redirects > 0) Object.defineProperty(response, "redirected", { value: true });
                resolve(response);
            },
        );
        req.once("error", (err) => reject(new TypeError("fetch failed", { cause: err })));
        req.end(body);
    });
}

interface TorRouting {
    endpoint: string;
    explicit?: boolean;
    verified?: boolean;
    restore: () => void;
}

let routing: TorRouting | undefined;

export function installedRpcRoute(): "direct" | "tor" | "socks" {
    return routing ? (routing.verified ? "tor" : "socks") : "direct";
}

/** Verify the route used by the signer, not merely a reachable configured proxy. */
export async function verifySigningRoute(
    cfg: SignerConfig,
    options: Pick<ProbeOptions, "exitCheck"> = {},
): Promise<TransportStatus> {
    const installed = routing;
    if (cfg.torBreakglass && !installed) return checkTransport(cfg);
    if (!installed || installed.endpoint !== cfg.torSocks || cfg.torBreakglass)
        throw new Error("Signing transport does not match the installed route.");
    installed.verified = false;
    const status = await checkTransport(cfg, options);
    if (routing !== installed || status.exit !== "tor") throw new Error(`Tor exit unverified: ${status.detail}`);
    installed.verified = true;
    return status;
}

let processExitCheck: { routing: TorRouting; promise: Promise<boolean>; failed?: string } | undefined;

/**
 * Confirm, once, that the whole-process route really leaves through a Tor
 * exit. Boot installs routing before any network client exists but does not
 * probe the exit (that would block startup), so until this runs the route is
 * "socks" and status reads would wrongly report Tor as off. A signing path
 * still re-verifies with verifySigningRoute; this only settles the status.
 */
export function verifyProcessTorExit(exitCheck: typeof checkTorExit = checkTorExit): Promise<boolean> {
    const installed = routing;
    if (!installed) return Promise.resolve(false);
    if (installed.verified) return Promise.resolve(true);
    if (processExitCheck?.routing === installed && !processExitCheck.failed) return processExitCheck.promise;
    const check: { routing: TorRouting; promise: Promise<boolean>; failed?: string } = {
        routing: installed,
        promise: Promise.resolve(false),
    };
    check.promise = exitCheck(installed.endpoint).then(
        (result) => {
            if (routing !== installed) return false;
            if (result.tor) installed.verified = true;
            else check.failed = result.detail;
            return result.tor;
        },
        (error: unknown) => {
            check.failed = error instanceof Error ? error.message : String(error);
            return false;
        },
    );
    processExitCheck = check;
    return check.promise;
}

/** "verified", "checking" (verifyProcessTorExit pending), "failed" (exit not confirmed), or "unchecked". */
export function processTorExitState(): { state: "verified" | "checking" | "failed" | "unchecked"; detail?: string } {
    if (!routing) return { state: "unchecked" };
    if (routing.verified) return { state: "verified" };
    if (processExitCheck?.routing !== routing) return { state: "unchecked" };
    return processExitCheck.failed ? { state: "failed", detail: processExitCheck.failed } : { state: "checking" };
}

/** The SOCKS endpoint the whole process is routed through, if routing is on. */
export function torRoutingEndpoint(): string | undefined {
    return routing?.endpoint;
}

/**
 * Route every outbound HTTP(S) request this process makes through Tor:
 * ethers JSON-RPC (wallet, Uniswap quotes/swaps, Railgun engine), global
 * fetch (x402 paid APIs, POI checks) and the default http/https agents
 * (axios and @whatwg-node fetch inside the Railgun SDK: POI node, quick-sync,
 * artifact downloads). Loopback stays direct. Fails closed: when the proxy is
 * down requests error, they are never retried without Tor.
 *
 * Idempotent for the same endpoint. A conflicting endpoint fails closed.
 */
export function installTorProcessRouting(endpoint: string): void {
    // Validate even repeated calls so malformed configuration never hides
    // behind an earlier installation.
    splitEndpoint(endpoint);
    if (routing) {
        if (routing.endpoint !== endpoint) {
            throw new Error(
                `Tor SOCKS endpoint mismatch: process routing uses ${routing.endpoint}, but ${endpoint} was requested`,
            );
        }
        return;
    }
    uninstallDirectEgressTap();
    const agents = createTorAgent(endpoint);
    const previous = {
        httpAgent: http.globalAgent,
        httpsAgent: https.globalAgent,
        fetch: globalThis.fetch,
    };

    http.globalAgent = agents.httpAgent;
    https.globalAgent = agents.httpsAgent;

    const nativeFetch = previous.fetch;
    globalThis.fetch = async function torFetch(input: string | URL | Request, init?: RequestInit) {
        let target: URL;
        try {
            target = new URL(requestUrl(input));
        } catch {
            return nativeFetch(input, init);
        }
        if (isLoopbackHost(target.hostname)) return nativeFetch(input, init);
        if (target.protocol !== "http:" && target.protocol !== "https:") {
            throw new TypeError(`fetch refused: ${target.protocol} cannot be routed through Tor`);
        }
        noteEgress(target.href, `http ${fetchMethod(input, init)}`, "tor");
        return fetchThroughAgents(new Request(input, init), agents);
    } as typeof fetch;

    const defaultGetUrl = FetchRequest.createGetUrlFunc();
    const torHttpGetUrl = FetchRequest.createGetUrlFunc({ agent: agents.httpAgent });
    const torHttpsGetUrl = FetchRequest.createGetUrlFunc({ agent: agents.httpsAgent });
    FetchRequest.registerGetUrl(async (req, signal) => {
        let url: URL;
        try {
            url = new URL(req.url);
        } catch {
            return defaultGetUrl(req, signal);
        }
        if (isLoopbackHost(url.hostname)) return defaultGetUrl(req, signal);
        noteEgress(req.url, rpcPurpose(req), "tor");
        // No try/catch: a Tor failure must surface, never fall back to direct.
        return (url.protocol === "https:" ? torHttpsGetUrl : torHttpGetUrl)(req, signal);
    });

    routing = {
        endpoint,
        restore: () => {
            http.globalAgent = previous.httpAgent;
            https.globalAgent = previous.httpsAgent;
            globalThis.fetch = previous.fetch;
            FetchRequest.registerGetUrl(defaultGetUrl);
            agents.httpAgent.destroy();
            agents.httpsAgent.destroy();
        },
    };
}

/** Test helper: undo installTorProcessRouting. */
export function uninstallTorProcessRouting(): void {
    routing?.restore();
    routing = undefined;
}

/** @deprecated Use installTorProcessRouting (it covers fetch and http agents too). */
export const installTorEthersGateway = installTorProcessRouting;

/** Who asked for whole-process Tor routing, and through which proxy. */
export interface ProcessTorPlan {
    enabled: boolean;
    socks: string;
    reason: string;
}

/**
 * Whole-process Tor for the wallet (public 0x tools too, not just the signer).
 * On when WALLET_TOR=1, or when the real Railgun signer is enabled without
 * break-glass (that signer requires Tor anyway; routing from startup keeps
 * the public RPC, Uniswap and x402 traffic from leaking before it boots).
 * WALLET_TOR=0 selects direct public-wallet routing. The CLI and MCP refuse
 * to start Railgun while it is set, so shielded traffic never falls back to
 * direct networking.
 */
export function processTorPlan(env: NodeJS.ProcessEnv = process.env): ProcessTorPlan {
    const socks = env.WALLET_TOR_SOCKS?.trim() || env.WALLET_SIGNER_TOR_SOCKS?.trim() || "127.0.0.1:9050";
    if (env.WALLET_TOR === "1") return { enabled: true, socks, reason: "WALLET_TOR=1" };
    if (env.WALLET_TOR === "0") return { enabled: false, socks, reason: "WALLET_TOR=0" };
    const backend = env.WALLET_SHIELDED_BACKEND ?? "railgun";
    if (env.WALLET_SIGNER_ENABLED === "1" && backend !== "mock" && env.WALLET_SIGNER_TOR_BREAKGLASS !== "1") {
        return { enabled: true, socks, reason: "Railgun signer requires Tor" };
    }
    return { enabled: false, socks, reason: "off (set WALLET_TOR=1 to route public wallet traffic through Tor)" };
}

/** Apply processTorPlan at process start, before any network client is created. */
export function bootProcessTor(
    env: NodeJS.ProcessEnv = process.env,
    log = (line: string) => console.error(line),
): ProcessTorPlan {
    const plan = processTorPlan(env);
    if (plan.enabled) {
        installTorProcessRouting(plan.socks);
        if (routing && env.WALLET_TOR === "1") routing.explicit = true;
        log(
            `[pi-wallet] Tor: all non-local traffic goes through SOCKS5 ${plan.socks} (${plan.reason}); no direct fallback`,
        );
    } else {
        installDirectEgressTap();
    }
    return plan;
}

export function splitEndpoint(endpoint: string): { host: string; port: number } {
    const at = endpoint.lastIndexOf(":");
    if (at <= 0) throw new Error(`invalid SOCKS endpoint "${endpoint}" (use host:port)`);
    // "[::1]:9050" -> host "::1" (net.connect wants the bare IPv6 address).
    const host = endpoint.slice(0, at).replace(/^\[(.*)\]$/, "$1");
    const port = Number(endpoint.slice(at + 1));
    if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
        throw new Error(`invalid SOCKS port in "${endpoint}"`);
    }
    return { host, port };
}
