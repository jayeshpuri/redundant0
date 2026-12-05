import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { z } from "zod";

export const APPROVE = "safesign/wallet-approve";
export const UPDATE_POLICY = "safesign/wallet-policy-update";
export const approvalCapabilities = { [APPROVE]: {}, [UPDATE_POLICY]: {} };

export const approvalReply = z.strictObject({ allowed: z.boolean() });
export const policyReply = z.strictObject({
    applied: z.boolean(),
    hash: z.string().max(128).optional(),
    reason: z.string().max(1000).optional(),
});

let connection: Server | undefined;
export function setPrivateWalletConnection(server: Server): void {
    connection = server;
}

export function privateWalletConnection(method: string): Server | undefined {
    return connection?.getClientCapabilities()?.experimental?.[method] ? connection : undefined;
}

export type ApprovalHandlers = {
    approve: (body: unknown, signal: AbortSignal) => Promise<z.infer<typeof approvalReply>>;
    updatePolicy: (body: unknown, signal: AbortSignal) => Promise<z.infer<typeof policyReply>>;
};

export function onWalletApprovals(client: Client, handlers: ApprovalHandlers): void {
    const request = <T extends string>(method: T) =>
        z.object({ method: z.literal(method), params: z.record(z.string(), z.unknown()) });
    client.setRequestHandler(request(APPROVE), ({ params }, { signal }) => handlers.approve(params, signal));
    client.setRequestHandler(request(UPDATE_POLICY), ({ params }, { signal }) => handlers.updatePolicy(params, signal));
}
