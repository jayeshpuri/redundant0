/**
 * The wallet MCP server's status endpoint (bridge port + token), shared
 * between the status footer (which discovers it over stdio or the Linux bridge)
 * and the /wallets balances action (which needs it on demand). Also carries
 * a refresh hook so /networks and /wallets can ask the footer to re-read
 * immediately instead of waiting for the 20s poll.
 */
import type { WalletStatusSource } from "./bridge.ts";

let current: WalletStatusSource | undefined;
let refreshHook: (() => void) | undefined;

export function setStatusSource(next: WalletStatusSource | undefined): void {
    current = next;
}

export function statusSource(): WalletStatusSource | undefined {
    return current;
}

export function setFooterRefresh(hook: (() => void) | undefined): void {
    refreshHook = hook;
}

export function requestFooterRefresh(): void {
    try {
        refreshHook?.();
    } catch {
        // Rendering is best-effort; never fail a command over it.
    }
}
