import { Agent, createServer as createHttpServer, request as httpRequest, type Server } from "node:http";
import { connect, type Socket } from "node:net";
import { randomBytes } from "node:crypto";

const CONNECT_TIMEOUT_MS = 5_000;

function torAddress(endpoint: string): { host: string; port: number } {
    const url = new URL(endpoint);
    if (
        !["tor:", "socks5:"].includes(url.protocol) ||
        !["127.0.0.1", "[::1]"].includes(url.hostname) ||
        !url.port ||
        url.username ||
        url.password ||
        url.pathname !== "" ||
        url.search ||
        url.hash
    ) {
        throw new Error("Tor SOCKS endpoint must be tor://127.0.0.1:PORT or tor://[::1]:PORT");
    }
    return { host: url.hostname.replace(/^\[|\]$/g, ""), port: Number(url.port) };
}

async function torSocket(
    endpoint: { host: string; port: number },
    host: string,
    port: number,
    identity: string,
): Promise<Socket> {
    const address = Buffer.from(host, "utf8");
    if (!address.length || address.length > 255 || !Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error("Invalid Tor destination");
    }
    const socket = connect(endpoint);
    socket.pause();
    socket.setTimeout(CONNECT_TIMEOUT_MS, () => socket.destroy(new Error("Tor SOCKS connection timed out")));
    let pending = Buffer.alloc(0);
    const read = (count: number): Promise<Buffer> => {
        if (pending.length >= count) {
            const result = pending.subarray(0, count);
            pending = pending.subarray(count);
            return Promise.resolve(result);
        }
        return new Promise((resolve, reject) => {
            const consume = (chunk: Buffer) => {
                pending = Buffer.concat([pending, chunk]);
                if (pending.length < count) return;
                socket.pause();
                cleanup();
                const result = pending.subarray(0, count);
                pending = pending.subarray(count);
                resolve(result);
            };
            const fail = (error: Error) => {
                cleanup();
                reject(error);
            };
            const ended = () => fail(new Error("Tor SOCKS connection closed"));
            const cleanup = () => {
                socket.off("data", consume);
                socket.off("error", fail);
                socket.off("close", ended);
            };
            socket.on("data", consume);
            socket.once("error", fail);
            socket.once("close", ended);
            socket.resume();
        });
    };
    try {
        await new Promise<void>((resolve, reject) => {
            socket.once("connect", () => resolve());
            socket.once("error", reject);
        });
        socket.write(Buffer.from([5, 1, 2]));
        const greeting = await read(2);
        if (greeting[0] !== 5 || greeting[1] !== 2) throw new Error("Tor SOCKS rejected isolated authentication");
        const credential = Buffer.from(identity, "utf8");
        socket.write(
            Buffer.concat([
                Buffer.from([1, credential.length]),
                credential,
                Buffer.from([credential.length]),
                credential,
            ]),
        );
        const authentication = await read(2);
        if (authentication[0] !== 1 || authentication[1] !== 0) throw new Error("Tor SOCKS authentication failed");
        socket.write(
            Buffer.concat([Buffer.from([5, 1, 0, 3, address.length]), address, Buffer.from([port >> 8, port & 255])]),
        );
        const reply = await read(4);
        if (reply[0] !== 5 || reply[1] !== 0) throw new Error(`Tor SOCKS rejected destination (${reply[1]})`);
        const size = reply[3] === 1 ? 4 : reply[3] === 4 ? 16 : reply[3] === 3 ? (await read(1))[0]! : 0;
        if (!size) throw new Error("Invalid Tor SOCKS reply");
        await read(size + 2);
        if (pending.length) socket.unshift(pending);
        socket.setTimeout(0);
        // Keep the tunnel paused until its caller attaches the HTTP parser or pipe.
        return socket;
    } catch (error) {
        socket.destroy();
        throw error;
    }
}

export interface TorBridge {
    url: string;
    close(): Promise<void>;
}

/** Host-side HTTP proxy for SRT's parent proxy. Only its SOCKS socket can reach a destination. */
export async function startTorBridge(endpoint: string): Promise<TorBridge> {
    const socks = torAddress(endpoint);
    const identity = randomBytes(16).toString("hex");
    // Probe the listener before giving the sandbox any network access.
    await new Promise<void>((resolve, reject) => {
        const probe = connect(socks);
        probe.setTimeout(CONNECT_TIMEOUT_MS, () => probe.destroy(new Error("Tor SOCKS listener timed out")));
        probe.once("connect", () => probe.write(Buffer.from([5, 1, 2])));
        probe.once("data", (answer) => {
            probe.destroy();
            if (answer.length >= 2 && answer[0] === 5 && answer[1] === 2) resolve();
            else reject(new Error("Tor SOCKS listener rejected the handshake"));
        });
        probe.once("error", reject);
    });
    const sockets = new Set<Socket>();
    const server: Server = createHttpServer(async (request, response) => {
        try {
            const target = new URL(request.url ?? "");
            if (target.protocol !== "http:") throw new Error("Only HTTP proxy requests are supported");
            const upstreamSocket = await torSocket(socks, target.hostname, Number(target.port || 80), identity);
            sockets.add(upstreamSocket);
            upstreamSocket.once("close", () => sockets.delete(upstreamSocket));
            const headers = { ...request.headers };
            delete headers["proxy-authorization"];
            delete headers["proxy-connection"];
            const agent = new Agent({ keepAlive: false });
            agent.createConnection = () => upstreamSocket;
            const upstream = httpRequest(
                {
                    hostname: target.hostname,
                    port: target.port || 80,
                    method: request.method,
                    path: target.pathname + target.search,
                    headers,
                    agent,
                },
                (reply) => {
                    response.writeHead(reply.statusCode ?? 502, reply.headers);
                    reply.pipe(response);
                },
            );
            upstream.once("error", () => {
                if (!response.headersSent) response.writeHead(502);
                response.end();
            });
            request.pipe(upstream);
            upstreamSocket.resume();
        } catch {
            response.writeHead(502);
            response.end();
        }
    });
    server.on("connect", async (request, client, head) => {
        try {
            const target = new URL(`http://${request.url}`);
            if (!target.port) throw new Error("CONNECT requires a port");
            const upstream = await torSocket(socks, target.hostname, Number(target.port), identity);
            sockets.add(upstream);
            upstream.once("close", () => sockets.delete(upstream));
            client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
            if (head.length) upstream.write(head);
            client.pipe(upstream);
            upstream.pipe(client);
            client.once("close", () => {
                upstream.destroy();
            });
            upstream.once("error", () => client.destroy());
            upstream.once("close", () => {
                if (!upstream.readableEnded) client.destroy();
            });
        } catch {
            client.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n");
        }
    });
    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
            server.off("error", reject);
            resolve();
        });
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Tor bridge has no TCP listener");
    return {
        url: `http://127.0.0.1:${address.port}`,
        close: async () => {
            for (const socket of sockets) socket.destroy();
            server.closeAllConnections();
            await new Promise<void>((resolve) => server.close(() => resolve()));
        },
    };
}
