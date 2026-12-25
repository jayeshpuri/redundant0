import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { z } from "zod";

export const WALLET_PASSWORD_METHOD = "safesign/wallet-password";
export const walletPasswordCapabilities = { experimental: { [WALLET_PASSWORD_METHOD]: {} } };

export const passwordCardSchema = z.strictObject({
    title: z.string().min(1).max(80),
    lines: z.array(z.string().max(300)).max(10),
    error: z.string().max(200).optional(),
});
export type PasswordCard = z.infer<typeof passwordCardSchema>;

export const passwordRequestSchema = z.object({
    method: z.literal(WALLET_PASSWORD_METHOD),
    params: passwordCardSchema,
});
export const passwordReplySchema = z.union([
    z.strictObject({ password: z.string().max(1024) }),
    z.strictObject({ cancelled: z.literal(true) }),
]);

/** Only install on the client attached to the wallet child, never on a network transport. */
export function onWalletPassword(
    client: Client,
    ask: (card: PasswordCard, signal: AbortSignal) => Promise<string | undefined>,
): void {
    client.setRequestHandler(passwordRequestSchema, async ({ params }, { signal }) => {
        const password = await ask(params, signal);
        return password === undefined || signal.aborted ? { cancelled: true } : { password };
    });
}
