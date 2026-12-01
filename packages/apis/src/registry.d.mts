/**
 * Type declarations for `apis/src/registry.mjs`, the cumulative paid-API
 * registry. Imported by the wallet's live seller launcher and its tests so
 * TypeScript and JavaScript agree on one list of endpoints.
 */
export interface PaidEndpoint {
    /** Registry name: selects the process via `X402_ENDPOINT`. */
    name: string;
    /** Legacy path on the same port (`/weather`, `/blogs`). */
    path: string;
    /** Default port when `X402_PORT` is unset; the launcher moves it if busy. */
    port?: number;
    description: string;
    /** Per-endpoint price in base units: `env` overrides `default`. */
    price: { env: string; default: string };
    mimeType: string;
    handler(env?: NodeJS.ProcessEnv, fetchImpl?: typeof fetch): Promise<unknown>;
}

export declare const endpoints: PaidEndpoint[];
