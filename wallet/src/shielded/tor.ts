import { execFile } from "node:child_process";
import * as http from "node:http";
import * as https from "node:https";
import { connect, isIPv4, isIPv6, type Socket } from "node:net";
import * as tls from "node:tls";
import { promisify } from "node:util";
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
export function socksHandshake(
  endpoint: string,
  timeoutMs = 3000,
): Promise<{ ok: boolean; detail: string }> {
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
async function checkTorExit(
  endpoint: string,
  timeoutMs = 20_000,
): Promise<{ tor: boolean; detail: string }> {
  const attempts = Math.max(
    1,
    Number(process.env.WALLET_SIGNER_TOR_EXIT_ATTEMPTS ?? 3) || 3,
  );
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

async function checkTorExitOnce(
  endpoint: string,
  timeoutMs = 20_000,
): Promise<{ tor: boolean; detail: string }> {
  try {
    const { stdout } = await run(
      "curl",
      [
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
    return { tor: false, detail: `proxy exits directly (${body.IP ?? "unknown IP"})` };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { tor: false, detail: `could not confirm a Tor exit: ${message}` };
  }
}

export async function checkTransport(
  cfg: SignerConfig,
  options: { probeExit?: boolean } = {},
): Promise<TransportStatus> {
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

async function evaluateTransport(
  cfg: SignerConfig,
  options: { probeExit?: boolean } = {},
): Promise<TransportStatus> {
  const endpoint = cfg.torSocks;
  const base = { mode: cfg.torMode, endpoint } as const;

  if (cfg.torBreakglass) {
    if (cfg.release) {
      throw new Error(
        "WALLET_SIGNER_TOR_BREAKGLASS is refused in release builds. Start Tor.",
      );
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
      detail: handshake.detail,
    };
  }

  const exit = await checkTorExit(endpoint);
  return {
    ...base,
    proxy: "up",
    exit: exit.tor ? "tor" : "degraded",
    ready: exit.tor,
    detail: exit.detail,
  };
}

/** Fail closed: a signer with no proven private transport does not start. */
export async function assertTransport(
  cfg: SignerConfig,
  options: { probeExit?: boolean } = {},
): Promise<TransportStatus> {
  const status = await checkTransport(cfg, options);
  if (!status.ready) {
    throw new Error(
      `Tor is not ready (${status.proxy}/${status.exit}: ${status.detail}). ` +
        "Payments are blocked; start Tor or fix the SOCKS proxy. " +
        "The only bypass is WALLET_SIGNER_TOR_BREAKGLASS=1 and it is refused in release builds.",
    );
  }
  // Ensure ethers JSON-RPC requests to .onion endpoints or over Tor are routed through SOCKS5
  installTorEthersGateway(cfg.torSocks);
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
          return fail(
            new Error(
              `SOCKS5 greeting failed (auth rejected 0x${buffer[1].toString(16)})`,
            ),
          );
        }
        buffer = buffer.subarray(2);
        stage = "connect";

        const hostBuf = Buffer.from(targetHost, "utf8");
        const portBuf = Buffer.alloc(2);
        portBuf.writeUInt16BE(targetPort, 0);

        let atypBuf: Buffer;
        if (isIPv4(targetHost)) {
          atypBuf = Buffer.concat([
            Buffer.from([0x01]),
            Buffer.from(targetHost.split(".").map(Number)),
          ]);
        } else if (isIPv6(targetHost)) {
          return fail(new Error("IPv6 SOCKS5 address not supported"));
        } else {
          // ATYP 0x03: Domain name (used for .onion and DNS hostnames, resolved remotely by Tor)
          atypBuf = Buffer.concat([Buffer.from([0x03, hostBuf.length]), hostBuf]);
        }

        const req = Buffer.concat([
          Buffer.from([0x05, 0x01, 0x00]),
          atypBuf,
          portBuf,
        ]);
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

export function createTorAgent(endpoint: string): { httpAgent: http.Agent; httpsAgent: https.Agent } {
  const httpAgent = new http.Agent({
    keepAlive: true,
    // @ts-expect-error createConnection override
    createConnection(options: http.ClientRequestArgs, callback: (err: Error | null, stream?: Socket) => void) {
      const host = options.host || "localhost";
      const port = Number(options.port) || 80;
      socksConnect(endpoint, host, port, options.timeout)
        .then((socket) => callback(null, socket))
        .catch((err) => callback(err));
    },
  });

  const httpsAgent = new https.Agent({
    keepAlive: true,
    // @ts-expect-error createConnection override
    createConnection(options: https.RequestOptions, callback: (err: Error | null, stream?: tls.TLSSocket) => void) {
      const host = options.host || "localhost";
      const port = Number(options.port) || 443;
      socksConnect(endpoint, host, port, options.timeout)
        .then((socket) => {
          const tlsSocket = tls.connect({
            socket,
            servername: options.servername || host,
          });
          tlsSocket.on("error", (err) => callback(err));
          tlsSocket.on("secureConnect", () => callback(null, tlsSocket));
        })
        .catch((err) => callback(err));
    },
  });

  return { httpAgent, httpsAgent };
}

let ethersTorGatewayInstalled = false;

/** Configures ethers.FetchRequest to tunnel .onion RPC calls through the Tor SOCKS proxy. */
export function installTorEthersGateway(torSocksEndpoint: string): void {
  if (ethersTorGatewayInstalled) return;
  ethersTorGatewayInstalled = true;

  const { httpAgent, httpsAgent } = createTorAgent(torSocksEndpoint);
  const defaultGetUrl = FetchRequest.createGetUrlFunc();
  const torHttpGetUrl = FetchRequest.createGetUrlFunc({ agent: httpAgent });
  const torHttpsGetUrl = FetchRequest.createGetUrlFunc({ agent: httpsAgent });

  FetchRequest.registerGetUrl(async (req, signal) => {
    try {
      const url = new URL(req.url);
      const isLocal = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "::1";
      if (url.hostname.endsWith(".onion") || !isLocal) {
        const fn = url.protocol === "https:" ? torHttpsGetUrl : torHttpGetUrl;
        return await fn(req, signal);
      }
    } catch {
      // Pass-through if URL parsing fails
    }
    return defaultGetUrl(req, signal);
  });
}

function splitEndpoint(endpoint: string): { host: string; port: number } {
  const at = endpoint.lastIndexOf(":");
  if (at <= 0) throw new Error(`invalid SOCKS endpoint "${endpoint}" (use host:port)`);
  const host = endpoint.slice(0, at);
  const port = Number(endpoint.slice(at + 1));
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
    throw new Error(`invalid SOCKS port in "${endpoint}"`);
  }
  return { host, port };
}
