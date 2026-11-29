const EXACT_REFERENCE = /^\$\{([A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*)\}$/;
const REFERENCE = /\$\{([A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*)\}/g;

function lookup(values: Record<string, unknown>, path: string): unknown {
  let value: unknown = values;
  for (const part of path.split(".")) {
    if (typeof value !== "object" || value === null || !(part in value)) {
      throw new Error(`Unknown showcase value \${${path}}`);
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
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, interpolate(entry, values)]),
    );
  }
  return value;
}
