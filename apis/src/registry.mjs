/**
 * The cumulative registry of local x402 paywalled APIs. Every future test
 * API (AI or otherwise) is one module in `endpoints/` plus one line here.
 */
import { weather } from "./endpoints/weather.mjs";
import { hackernews } from "./endpoints/hackernews.mjs";

export const endpoints = [weather, hackernews];
