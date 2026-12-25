import { notify } from "node-notifier";

/** Best-effort terminal-state notification; opt in with WALLET_NOTIFICATIONS=1. */
export function notifyTerminal(title: string, message: string): void {
    if (process.env.WALLET_NOTIFICATIONS !== "1") return;
    try {
        const result = notify({ title, message, timeout: 5 }) as unknown as {
            on?: (event: string, listener: () => void) => void;
        };
        result.on?.("error", () => undefined);
    } catch {
        // Notification failures must never affect a payment.
    }
}
