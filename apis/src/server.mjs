#!/usr/bin/env node
/**
 * Local x402 seller + facilitator for `make demo` (devnet only).
 *
 * One server, every registered paid API (see registry.mjs):
 *
 *   GET /health             -> ok
 *   GET <path>              -> 402 with an `exact` payment requirement
 *   GET <path> + X-PAYMENT  -> prepare the endpoint's data first, then
 *                              verify the EIP-3009 authorization and settle
 *                              it on-chain, then return the data and an
 *                              X-PAYMENT-RESPONSE header. If the endpoint
 *                              has no data (no cache, upstream down) the
 *                              payment is refused with 503 - money never
 *                              moves for an empty response.
 *
 * Env: X402_RPC_URL, X402_USDC, X402_PAY_TO, X402_FACILITATOR_KEY,
 *      X402_PORT (4021), X402_NETWORK (default "anvil"), plus the per-
 *      endpoint price envs (X402_PRICE, X402_PRICE_BLOGS, ...).
 */
import { createServer } from "node:http";

import { createFacilitator, send } from "./facilitator.mjs";
import { endpoints } from "./registry.mjs";
import { UnavailableError } from "./endpoints/hackernews.mjs";

const PORT = Number(process.env.X402_PORT ?? 4021);
const facilitator = createFacilitator(process.env);

function priceOf(endpoint) {
  return BigInt(process.env[endpoint.price.env] ?? endpoint.price.default);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
  if (url.pathname === "/health") return send(res, 200, { ok: true });
  const endpoint = endpoints.find((entry) => entry.path === url.pathname);
  if (!endpoint || req.method !== "GET") return send(res, 404, { error: "not found" });

  const price = priceOf(endpoint);
  const resource = `http://127.0.0.1:${PORT}${endpoint.path}`;
  const accepts = [facilitator.requirement({ resource, description: endpoint.description, price })];
  const header = req.headers["x-payment"];
  if (!header || Array.isArray(header)) {
    return send(res, 402, { x402Version: 1, error: "X-PAYMENT header is required", accepts });
  }
  try {
    const data = await endpoint.handler(process.env); // never charge without data
    const verified = await facilitator.verify(header, price);
    const transaction = await facilitator.settle(verified);
    const response = Buffer.from(
      JSON.stringify({ success: true, transaction, network: facilitator.network, payer: verified.a.from }),
    ).toString("base64");
    console.log(`[apis] paid by ${verified.a.from} for ${endpoint.path}: ${transaction}`);
    return send(res, 200, data, { "X-PAYMENT-RESPONSE": response });
  } catch (error) {
    if (error instanceof UnavailableError) {
      console.log(`[apis] refused ${endpoint.path}: ${error.message}`);
      return send(res, 503, { x402Version: 1, error: `no data available: ${error.message}`, accepts });
    }
    console.log(`[apis] refused ${endpoint.path}: ${error.message}`);
    return send(res, 402, { x402Version: 1, error: error.message, accepts });
  }
});

await facilitator.loadTokenMetadata();
server.listen(PORT, "127.0.0.1", () => {
  const paths = endpoints.map((endpoint) => `${endpoint.path} (${priceOf(endpoint)} base units)`).join(", ");
  console.log(`[apis] demo seller on http://127.0.0.1:${PORT} (${paths} of ${process.env.X402_USDC} to ${facilitator.payTo})`);
});
