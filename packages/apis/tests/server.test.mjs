/**
 * Seller wiring, offline: the registry contract every endpoint must satisfy,
 * the 402 requirement shape, and `X-PAYMENT` header parsing. The paid flow
 * end to end (real settlement on a fake Sepolia chain) lives in
 * packages/wallet/tests/mcp/x402-pay.test.ts.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

import { endpoints } from "../src/registry.mjs";
import { createFacilitator, parsePayment } from "../src/facilitator.mjs";

const DUMMY = {
    X402_RPC_URL: "http://127.0.0.1:1",
    X402_USDC: "0x0000000000000000000000000000000000000001",
    X402_PAY_TO: "0x0000000000000000000000000000000000000002",
    X402_FACILITATOR_KEY: "0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97",
    X402_NETWORK: "sepolia",
};

test("registry: unique names, legacy paths and ports, every entry is servable", () => {
    const names = endpoints.map((endpoint) => endpoint.name);
    const paths = endpoints.map((endpoint) => endpoint.path);
    const ports = endpoints.map((endpoint) => endpoint.port);
    assert.ok(names.includes("weather"));
    assert.ok(names.includes("blogs"));
    assert.equal(new Set(names).size, names.length, "endpoint names must be unique");
    assert.ok(paths.includes("/weather"), "weather keeps its legacy path");
    assert.ok(paths.includes("/blogs"));
    assert.equal(new Set(paths).size, paths.length);
    assert.equal(new Set(ports).size, ports.length, "each endpoint gets its own port");
    for (const endpoint of endpoints) {
        assert.match(endpoint.path, /^\/[a-z0-9-]+$/);
        assert.match(endpoint.name, /^[a-z0-9-]+$/);
        assert.ok(Number.isInteger(endpoint.port) && endpoint.port >= 4021 && endpoint.port < 4121);
        assert.ok(endpoint.description.length > 0);
        assert.match(endpoint.price.env, /^X402_PRICE(_[A-Z0-9]+)?$/);
        assert.ok(/^\d+$/.test(endpoint.price.default), `${endpoint.path} needs a numeric default price`);
        assert.equal(typeof endpoint.handler, "function");
    }
});

test("list.mjs exposes the same manifest the launcher reads", () => {
    const output = execFileSync(process.execPath, [new URL("../src/list.mjs", import.meta.url).pathname], {
        encoding: "utf8",
    });
    const manifest = JSON.parse(output);
    assert.deepEqual(
        manifest.map((entry) => [entry.name, entry.path, entry.port]),
        endpoints.map((endpoint) => [endpoint.name, endpoint.path, endpoint.port]),
    );
});

test("facilitator: the 402 requirement carries the exact x402 v1 shape the wallet expects", () => {
    const facilitator = createFacilitator(DUMMY);
    const requirement = facilitator.requirement({
        resource: "http://127.0.0.1:4022/",
        description: "Top Hacker News stories (Algolia front page)",
        price: "10000",
    });
    assert.deepEqual(
        Object.keys(requirement).sort(),
        [
            "asset",
            "description",
            "extra",
            "maxAmountRequired",
            "maxTimeoutSeconds",
            "mimeType",
            "network",
            "payTo",
            "resource",
            "scheme",
        ].sort(),
    );
    assert.equal(requirement.scheme, "exact");
    assert.equal(requirement.network, "sepolia");
    assert.equal(requirement.maxAmountRequired, "10000");
    assert.equal(requirement.payTo, DUMMY.X402_PAY_TO);
    assert.equal(requirement.asset, DUMMY.X402_USDC);
    assert.equal(requirement.mimeType, "application/json");
});

test("parsePayment: malformed and wrong-scheme headers are rejected with the seller's reasons", () => {
    const garbage = Buffer.from("not json").toString("base64");
    assert.throws(() => parsePayment(garbage, "sepolia"), /not base64 JSON/);

    const wrongNetwork = Buffer.from(
        JSON.stringify({ x402Version: 1, scheme: "exact", network: "base-sepolia", payload: {} }),
    ).toString("base64");
    assert.throws(() => parsePayment(wrongNetwork, "sepolia"), /unsupported payment scheme or network/);

    const noPayload = Buffer.from(JSON.stringify({ x402Version: 1, scheme: "exact", network: "sepolia" })).toString(
        "base64",
    );
    assert.throws(() => parsePayment(noPayload, "sepolia"), /missing signature or authorization/);

    const good = Buffer.from(
        JSON.stringify({
            x402Version: 1,
            scheme: "exact",
            network: "sepolia",
            payload: { signature: "0x", authorization: { from: DUMMY.X402_PAY_TO } },
        }),
    ).toString("base64");
    assert.deepEqual(parsePayment(good, "sepolia"), { signature: "0x", authorization: { from: DUMMY.X402_PAY_TO } });
});
