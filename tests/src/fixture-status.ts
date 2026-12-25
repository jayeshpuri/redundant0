import type { FixtureService } from "./configure.ts";
import { nameResolves } from "./hosts.ts";
import { proxyUrl } from "./proxy.ts";

export interface FixtureRouteStatus {
    /** One line for the live CLI output and the case summary notes. */
    line: string;
    /** Set when something needs fixing but the case should still run. */
    diagnostic?: string;
}

/**
 * Describe where a running fixture is reachable and whether its `.test` name
 * actually resolves. The named route is best-effort: a missing hosts entry is
 * a diagnostic, not a failure.
 */
export async function fixtureRouteStatus(
    fixture: FixtureService,
    proxyPort: number,
    proxyStarted: boolean,
): Promise<FixtureRouteStatus> {
    const direct = `http://127.0.0.1:${fixture.port}`;
    if (!proxyStarted) {
        return { line: `fixture ${fixture.id} running on ${direct}; named route disabled (nginx unavailable)` };
    }

    const named = proxyUrl(fixture.name, proxyPort);
    if (!(await nameResolves(fixture.name))) {
        return {
            line: `fixture ${fixture.id} running on ${direct}; ${fixture.name} NOT resolved (named route ${named})`,
            diagnostic: `${fixture.name} does not resolve to 127.0.0.1; run "npm run showcase:hosts -- --apply" to enable ${named}.`,
        };
    }

    let probe = "";
    if (fixture.health) {
        try {
            const response = await fetch(`${named}${fixture.health}`, { signal: AbortSignal.timeout(2_000) });
            probe = `; probe ${response.status}`;
            if (!response.ok) {
                return {
                    line: `fixture ${fixture.id} running on ${direct}; ${fixture.name} -> 127.0.0.1; ${named}${probe}`,
                    diagnostic: `${named}${fixture.health} returned ${response.status}.`,
                };
            }
        } catch (error) {
            probe = `; probe failed: ${error instanceof Error ? error.message : String(error)}`;
        }
    }

    return { line: `fixture ${fixture.id} running on ${direct}; ${fixture.name} -> 127.0.0.1; ${named}${probe}` };
}
