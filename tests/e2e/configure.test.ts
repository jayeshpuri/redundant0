import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";

import { loadServices } from "../src/configure.ts";
import { fixtureRouteStatus } from "../src/fixture-status.ts";
import { renderNginx } from "../src/proxy.ts";

test("fixture registry has unique names and ports and real files", () => {
    const services = loadServices();
    assert.equal(services.proxyPort, 8080);
    const names = new Set<string>();
    const ports = new Set<number>();
    for (const [id, fixture] of Object.entries(services.fixtures)) {
        assert.ok(!names.has(fixture.name), `duplicate name ${fixture.name}`);
        assert.ok(!ports.has(fixture.port), `duplicate port ${fixture.port}`);
        assert.ok(existsSync(fixture.file), `${id}: missing ${fixture.file}`);
        names.add(fixture.name);
        ports.add(fixture.port);
    }
});

test("nginx config renders the named route without placeholders", () => {
    const services = loadServices();
    const fixture = services.fixtures.x402!;
    const config = renderNginx({
        name: fixture.name,
        upstreamPort: fixture.port,
        proxyPort: services.proxyPort,
    });
    assert.match(config, /listen 127\.0\.0\.1:8080;/);
    assert.match(config, /server_name x402\.test;/);
    assert.match(config, /proxy_pass http:\/\/127\.0\.0\.1:9101;/);
    assert.doesNotMatch(config, /__[A-Z_]+__/);
});

test("fixture status stays useful when the proxy is disabled", async () => {
    const services = loadServices();
    const status = await fixtureRouteStatus(services.fixtures.http!, services.proxyPort, false);
    assert.match(status.line, /fixture http running on http:\/\/127\.0\.0\.1:9110/);
    assert.match(status.line, /named route disabled/);
});

test("fixture status reports a resolved name", async () => {
    const services = loadServices();
    // "localhost" stands in for an applied hosts entry: it always resolves to
    // 127.0.0.1, so this exercises the resolved branch without sudo.
    const status = await fixtureRouteStatus(
        { ...services.fixtures.http!, name: "localhost", health: undefined },
        services.proxyPort,
        true,
    );
    assert.match(status.line, /localhost -> 127\.0\.0\.1/);
    assert.match(status.line, /http:\/\/localhost:8080/);
    assert.equal(status.diagnostic, undefined);
});
