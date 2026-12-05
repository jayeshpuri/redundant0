/** Small input helpers shared by methods that must not pull in Pi/TUI deps. */

export function requireString(input: Record<string, unknown>, key: string): string {
    const value = input[key];
    if (typeof value !== "string" || !value.trim()) throw new Error(`${key} must be a non-empty string`);
    return value.trim();
}

export function optionalNumber(input: Record<string, unknown>, key: string, fallback: number): number {
    const value = input[key];
    if (value === undefined) return fallback;
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
        throw new Error(`${key} must be a positive number`);
    }
    return value;
}
