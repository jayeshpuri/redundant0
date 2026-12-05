const PATH = String.raw`[A-Za-z][A-Za-z0-9_-]*(?:(?:\.[A-Za-z0-9_-]+)|(?:\[\d+\]))*`;
const EXACT_REFERENCE = new RegExp(`^\\$\\{(${PATH})\\}$`);
const REFERENCE = new RegExp(`\\$\\{(${PATH})\\}`, "g");

function lookup(values: Record<string, unknown>, path: string): unknown {
    let value: unknown = values;
    for (const part of path.match(/[A-Za-z][A-Za-z0-9_-]*|\d+/g) ?? []) {
        if (typeof value !== "object" || value === null || !(part in value)) {
            throw new Error(`Unknown test value \${${path}}`);
        }
        value = (value as Record<string, unknown>)[part];
    }
    return value;
}

export function interpolate(value: unknown, values: Record<string, unknown>): unknown {
    if (typeof value === "string") {
        const exact = EXACT_REFERENCE.exec(value);
        if (exact) return lookup(values, exact[1]!);
        return value.replace(REFERENCE, (_match, path: string) => String(lookup(values, path)));
    }
    if (Array.isArray(value)) return value.map((entry) => interpolate(entry, values));
    if (typeof value === "object" && value !== null) {
        return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, interpolate(entry, values)]));
    }
    return value;
}
