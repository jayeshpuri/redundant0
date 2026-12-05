import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { z } from "zod";

export const STATUS_SOURCE_METHOD = "safesign/wallet-status-source";

/**
 * The wallet server advertises this capability. Pi's extension — the only
 * client that spawns the wallet through `startPiWallet` — may then ask for
 * the read-only status endpoint over its private stdio connection. The pipe
 * itself is the attestation: a local impostor process cannot insert itself
 * between the extension and the child it spawned, so no /proc socket check is
 * needed and registration works on every platform. The endpoint exposes only
 * what `wallet_status` already returns, token-gated on loopback.
 */
export const statusSourceServerCapabilities = { experimental: { [STATUS_SOURCE_METHOD]: {} } };

export interface StatusSourceInfo {
    port: number;
    token: string;
}

export const statusSourceReplySchema = z.union([
    z.strictObject({ port: z.number().int().min(1).max(65_535), token: z.string().regex(/^[a-f0-9]{64}$/) }),
    z.strictObject({ unavailable: z.literal(true) }),
]);
export type StatusSourceReply = z.infer<typeof statusSourceReplySchema>;

const statusSourceRequestSchema = z.object({
    method: z.literal(STATUS_SOURCE_METHOD),
    params: z.record(z.string(), z.unknown()).optional(),
});

/** Server side: answer from the live read-only status endpoint, never a stored secret. */
export function onStatusSourceRequest(
    server: Server,
    current: () => StatusSourceInfo | undefined | Promise<StatusSourceInfo | undefined>,
): void {
    server.setRequestHandler(statusSourceRequestSchema, async () => {
        const source = await current();
        return source ? { port: source.port, token: source.token } : { unavailable: true };
    });
}

/**
 * Client side: ask the wallet child for its read-only status endpoint. Returns
 * undefined when this server does not advertise the capability, so an older
 * wallet or a plain MCP client simply never registers a source.
 */
export async function requestStatusSource(client: Client, timeoutMs = 5_000): Promise<StatusSourceReply | undefined> {
    if (!client.getServerCapabilities()?.experimental?.[STATUS_SOURCE_METHOD]) return undefined;
    return client.request({ method: STATUS_SOURCE_METHOD, params: {} }, statusSourceReplySchema, {
        timeout: timeoutMs,
    });
}
