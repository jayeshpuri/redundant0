#!/usr/bin/env node
/**
 * One local x402 seller for one registered paid API (Sepolia test funds).
 *
 * Each endpoint runs as its own process on its own port, so it maps cleanly to
 * a subdomain (`http://host:4021/`, `http://host:4022/`, ...). The legacy
 * `/<name>` path keeps working on the same port for older links and tests.
 *
 * Env: X402_ENDPOINT (required: endpoint name), X402_RPC_URL, X402_USDC,
 *      X402_PAY_TO, X402_FACILITATOR_KEY, X402_PORT (endpoint default),
 *      X402_NETWORK, plus the endpoint's price env (X402_PRICE, ...).
 *
 * Routes:
 *   GET /health             -> { ok, endpoint }
 *   GET /  (or /<name>)     -> 402 with an `exact` payment requirement
 *   GET + X-PAYMENT         -> prepare the data first, then verify and settle;
 *                              refuse with 503 when there is no data.
 */
import { createServer } from "node:http";

import { createFacilitator, send } from "./facilitator.mjs";
import { endpoints } from "./registry.mjs";
import { UnavailableError } from "./endpoints/hackernews.mjs";

const requested = process.env.X402_ENDPOINT ?? "";
const endpoint = endpoints.find(
    (entry) => entry.name === requested || entry.path === requested || entry.path === `/${requested}`,
);
if (!endpoint) {
    console.error(`[apis] X402_ENDPOINT must be one of: ${endpoints.map((entry) => entry.name).join(", ")}`);
    process.exit(1);
}

const PORT = Number(process.env.X402_PORT ?? endpoint.port ?? 4021);
const facilitator = createFacilitator(process.env);

function price() {
    return BigInt(process.env[endpoint.price.env] ?? endpoint.price.default);
}

const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
    if (url.pathname === "/health") {
        return send(res, 200, { ok: true, endpoint: endpoint.name });
    }
    const matches = url.pathname === "/" || url.pathname === endpoint.path;
    if (!matches || req.method !== "GET") return send(res, 404, { error: "not found" });

    const amount = price();
    // Subdomain-style resource: the approval payload shows the host, not the path.
    const resource = `http://127.0.0.1:${PORT}/`;
    const accepts = [facilitator.requirement({ resource, description: endpoint.description, price: amount })];
    const header = req.headers["x-payment"];
    if (!header || Array.isArray(header)) {
        return send(res, 402, { x402Version: 1, error: "X-PAYMENT header is required", accepts });
    }
    try {
        const data = await endpoint.handler(process.env); // never charge without data
        const verified = await facilitator.verify(header, amount);
        const transaction = await facilitator.settle(verified);
        const response = Buffer.from(
            JSON.stringify({ success: true, transaction, network: facilitator.network, payer: verified.a.from }),
        ).toString("base64");
        console.log(`[apis] ${endpoint.name} paid by ${verified.a.from}: ${transaction}`);
        return send(res, 200, data, { "X-PAYMENT-RESPONSE": response });
    } catch (error) {
        if (error instanceof UnavailableError) {
            console.log(`[apis] ${endpoint.name} refused: ${error.message}`);
            return send(res, 503, {
                x402Version: 1,
                error: `no data available: ${error.message}`,
                accepts,
            });
        }
        console.log(`[apis] ${endpoint.name} refused: ${error.message}`);
        return send(res, 402, { x402Version: 1, error: error.message, accepts });
    }
});

await facilitator.loadTokenMetadata();
server.listen(PORT, "127.0.0.1", () => {
    console.log(
        `[apis] ${endpoint.name} seller on http://127.0.0.1:${PORT}/ ` +
            `(${price()} base units of ${process.env.X402_USDC} to ${facilitator.payTo}; ` +
            `legacy ${endpoint.path})`,
    );
});
