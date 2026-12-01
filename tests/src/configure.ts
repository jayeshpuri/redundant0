import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export interface FixtureService {
    /** Stable id used on the command line, e.g. "x402". */
    id: string;
    /** Hostname the proxy answers for, e.g. "x402.test". */
    name: string;
    /** Fixed loopback port the fixture binds. */
    port: number;
    /** Absolute path to the fixture entry point. */
    file: string;
    /** Path exactly as written in services.json. */
    relativeFile: string;
    /** Readiness probe path (fixtures with an HTTP /health). */
    health?: string;
    /** Readiness marker printed on stdout (fixtures without /health). */
    readyText?: string;
}

export interface Services {
    proxyPort: number;
    fixtures: Record<string, FixtureService>;
    byFile: Map<string, FixtureService>;
}

interface FixtureEntry {
    name: string;
    port: number;
    file: string;
    health?: string;
    readyText?: string;
}

interface ServicesFile {
    proxyPort: number;
    fixtures: Record<string, FixtureEntry>;
}

const SERVICES_FILE = resolve(process.cwd(), "tests/configure/services.json");
const HOSTNAME = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

export function loadServices(file = SERVICES_FILE): Services {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as ServicesFile;
    if (!Number.isInteger(parsed.proxyPort) || parsed.proxyPort < 1 || parsed.proxyPort > 65_535) {
        throw new Error(`${file}: proxyPort must be an integer from 1 to 65535`);
    }

    const fixtures: Record<string, FixtureService> = {};
    const byFile = new Map<string, FixtureService>();
    const names = new Set<string>();
    const ports = new Set<number>();

    for (const [id, entry] of Object.entries(parsed.fixtures ?? {})) {
        if (!HOSTNAME.test(entry.name)) {
            throw new Error(`${file}: fixture "${id}" has an invalid name "${entry.name}"`);
        }
        if (!Number.isInteger(entry.port) || entry.port < 1 || entry.port > 65_535) {
            throw new Error(`${file}: fixture "${id}" has an invalid port`);
        }
        if (entry.port === parsed.proxyPort) {
            throw new Error(`${file}: fixture "${id}" cannot use the proxy port ${parsed.proxyPort}`);
        }
        if (names.has(entry.name)) throw new Error(`${file}: duplicate fixture name "${entry.name}"`);
        if (ports.has(entry.port)) throw new Error(`${file}: duplicate fixture port ${entry.port}`);

        const fixture: FixtureService = {
            id,
            name: entry.name,
            port: entry.port,
            file: resolve(entry.file),
            relativeFile: entry.file,
            ...(entry.health ? { health: entry.health } : {}),
            ...(entry.readyText ? { readyText: entry.readyText } : {}),
        };
        fixtures[id] = fixture;
        byFile.set(fixture.file, fixture);
        names.add(entry.name);
        ports.add(entry.port);
    }

    return { proxyPort: parsed.proxyPort, fixtures, byFile };
}

/** Resolve a `service.start` args entry such as `tests/fixtures/G_dust-pricing.mjs`. */
export function findFixtureByArg(arg: string, services: Services, base = process.cwd()): FixtureService | undefined {
    return services.byFile.get(resolve(base, arg));
}
