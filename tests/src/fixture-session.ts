import { resolve } from "node:path";

import { loadServices } from "./configure.ts";
import { spawnProcess, stopProcess, waitForReady } from "./fixture-runtime.ts";
import { fixtureRouteStatus } from "./fixture-status.ts";
import { proxyUrl, startProxy, stopProxy } from "./proxy.ts";

/**
 * `npm run showcase:run -- <fixture_id>`: start one fixture and its nginx
 * route, keep them up until Ctrl-C, then stop both. One fixture at a time.
 */
export async function runFixtureSession(id: string): Promise<void> {
    const { fixtures, proxyPort } = loadServices();
    const fixture = fixtures[id];
    if (!fixture) {
        throw new Error(`Unknown fixture "${id}". Available: ${Object.keys(fixtures).join(", ")}`);
    }

    const directUrl = `http://127.0.0.1:${fixture.port}`;
    const publicUrl = proxyUrl(fixture.name, proxyPort);
    const child = spawnProcess(process.execPath, [fixture.file], {
        cwd: resolve(process.cwd()),
        env: { ...process.env, PORT: String(fixture.port) },
    });

    try {
        await waitForReady(child, {
            text: fixture.readyText,
            url: fixture.health ? `${directUrl}${fixture.health}` : undefined,
            timeoutMs: 15_000,
        });
        await startProxy({ name: fixture.name, upstreamPort: fixture.port, proxyPort });

        console.log(`${fixture.id} (${fixture.name})`);
        console.log(`  direct: ${directUrl}${fixture.health ?? ""}`);
        console.log(`  named:  ${publicUrl}${fixture.health ?? ""}`);
        const status = await fixtureRouteStatus(fixture, proxyPort, true);
        console.log(`  ${status.line}`);
        if (status.diagnostic) console.warn(`  ${status.diagnostic}`);
        console.log("  Ctrl-C to stop.");

        await new Promise<void>((done) => {
            const stop = () => done();
            process.once("SIGINT", stop);
            process.once("SIGTERM", stop);
        });
    } finally {
        await stopProxy();
        await stopProcess(child);
    }
}
