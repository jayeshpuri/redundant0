/**
 * Time parsing and trigger scheduling, with no runtime dependencies.
 *
 * `every` durations look like OpenCode's ("90 seconds", "2 hours", "30m").
 * `at` is either relative ("in 20 minutes") or an absolute wall-clock time;
 * absolute times without an offset are interpreted in `tz`. `cron` is the
 * usual five-field form (minute hour day-of-month month day-of-week); its own
 * `tz` wins over the caller's.
 *
 * Time zones: callers pass `defaultTimeZone()` (AUTOMATIONS_TZ, else the
 * machine's zone, else UTC) so "weekdays at 9" means 09:00 where the user is.
 * The functions themselves still fall back to UTC when `tz` is undefined, which
 * keeps them deterministic in tests.
 *
 * Interval rules (see `triggerProblem`): `every` is at least one minute and
 * at most 366 days, `at` must be in the future, and `cron` must parse, use a
 * known zone and match within the scan window. After downtime, `every` runs
 * once and keeps its phase (`nextEvery`), and `cron` skips missed slots.
 */

import type { Trigger } from "./types.ts";

const UNITS: Record<string, number> = {
    ms: 1,
    msec: 1,
    msecs: 1,
    millisecond: 1,
    milliseconds: 1,
    s: 1_000,
    sec: 1_000,
    secs: 1_000,
    second: 1_000,
    seconds: 1_000,
    m: 60_000,
    min: 60_000,
    mins: 60_000,
    minute: 60_000,
    minutes: 60_000,
    h: 3_600_000,
    hr: 3_600_000,
    hrs: 3_600_000,
    hour: 3_600_000,
    hours: 3_600_000,
    d: 86_400_000,
    day: 86_400_000,
    days: 86_400_000,
    w: 604_800_000,
    week: 604_800_000,
    weeks: 604_800_000,
};

/** Longest accepted duration; anything above is almost certainly a mistake. */
const MAX_DURATION_MS = 366 * 86_400_000;

/** Shortest accepted `every` interval. */
export const MIN_INTERVAL_MS = 60_000;

/** Parse "90 seconds" / "2 hours" / "30m" / "1.5h" into milliseconds (at most 366 days). */
export function parseDuration(input: string): number | null {
    const match = /^\s*(\d+(?:\.\d+)?)\s*([a-zA-Z]+)\s*$/.exec(input);
    if (!match) return null;
    const unit = UNITS[match[2]!.toLowerCase()];
    if (!unit) return null;
    const value = Number(match[1]) * unit;
    return Number.isFinite(value) && value >= 1 && value <= MAX_DURATION_MS ? Math.round(value) : null;
}

/** True when `tz` is an IANA zone (or alias) this runtime knows. */
export function isValidTimeZone(tz: string): boolean {
    try {
        new Intl.DateTimeFormat("en-US", { timeZone: tz });
        return true;
    } catch {
        return false;
    }
}

/** AUTOMATIONS_TZ if valid, else the machine's zone if valid, else UTC. */
export function defaultTimeZone(env: NodeJS.ProcessEnv = process.env): string {
    const configured = env.AUTOMATIONS_TZ?.trim();
    if (configured && isValidTimeZone(configured)) return configured;
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (local && isValidTimeZone(local)) return local;
    return "UTC";
}

interface ZonedParts {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
    second: number;
    weekday: number;
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const MONTHS: Record<string, number> = {
    Jan: 1,
    Feb: 2,
    Mar: 3,
    Apr: 4,
    May: 5,
    Jun: 6,
    Jul: 7,
    Aug: 8,
    Sep: 9,
    Oct: 10,
    Nov: 11,
    Dec: 12,
};

/** Civil date/time in a IANA time zone, or UTC for an unknown zone. */
export function zonedParts(epochMs: number, tz?: string): ZonedParts {
    const zone = tz || "UTC";
    let formatter: Intl.DateTimeFormat;
    try {
        formatter = new Intl.DateTimeFormat("en-US", {
            timeZone: zone,
            year: "numeric",
            month: "short",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            hourCycle: "h23",
            weekday: "short",
        });
    } catch {
        formatter = new Intl.DateTimeFormat("en-US", {
            timeZone: "UTC",
            year: "numeric",
            month: "short",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            hourCycle: "h23",
            weekday: "short",
        });
    }
    const parts = new Map<string, string>();
    for (const part of formatter.formatToParts(new Date(epochMs))) {
        if (part.type !== "literal") parts.set(part.type, part.value);
    }
    return {
        year: Number(parts.get("year")),
        month: MONTHS[parts.get("month") ?? ""] ?? Number(parts.get("month") ?? 0),
        day: Number(parts.get("day")),
        hour: Number(parts.get("hour")),
        minute: Number(parts.get("minute")),
        second: Number(parts.get("second")),
        weekday: WEEKDAYS[parts.get("weekday") ?? ""] ?? 0,
    };
}

/**
 * UTC epoch for a wall-clock date/time in `tz`. Iterative offset resolution
 * handles fixed offsets and DST transitions; a nonexistent local time (the
 * spring-forward gap) resolves to the closest valid instant.
 */
export function zonedTimeToUtc(
    year: number,
    month: number,
    day: number,
    hour: number,
    minute: number,
    tz?: string,
    second = 0,
): number {
    const target = Date.UTC(year, month - 1, day, hour, minute, second);
    let guess = target;
    for (let attempt = 0; attempt < 4; attempt++) {
        const parts = zonedParts(guess, tz);
        const seen = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
        const delta = target - seen;
        if (delta === 0) break;
        guess += delta;
    }
    return guess;
}

/** Resolve a relative or absolute `at` trigger into an absolute epoch. */
export function parseAt(input: string, tz?: string, now: number = Date.now()): number | null {
    const value = input.trim();
    const relative = /^in\s+(.+)$/i.exec(value);
    if (relative) {
        const duration = parseDuration(relative[1]!);
        return duration === null ? null : now + duration;
    }
    if (/Z$|[+-]\d{2}:?\d{2}$/.test(value)) {
        const parsed = Date.parse(value);
        return Number.isFinite(parsed) ? parsed : null;
    }
    const wall = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value);
    if (!wall) {
        const parsed = Date.parse(value);
        return Number.isFinite(parsed) ? parsed : null;
    }
    const year = Number(wall[1]);
    const month = Number(wall[2]);
    const day = Number(wall[3]);
    const hour = Number(wall[4]);
    const minute = Number(wall[5]);
    const second = Number(wall[6] ?? 0);
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
    const utc = zonedTimeToUtc(year, month, day, hour, minute, tz, second);
    // Reject dates that rolled over (e.g. 2026-02-30).
    const back = zonedParts(utc, tz);
    if (back.year !== year || back.month !== month || back.day !== day) return null;
    return utc;
}

// ---------------------------------------------------------------- cron

interface CronField {
    values: Set<number>;
    any: boolean;
}

interface CronSpec {
    minute: CronField;
    hour: CronField;
    dom: CronField;
    month: CronField;
    dow: CronField;
}

function parseField(raw: string, min: number, max: number, names?: Record<string, number>): CronField | null {
    const values = new Set<number>();
    const any = raw === "*" || raw === "?";
    for (const piece of raw.split(",")) {
        if (!piece) return null;
        const [rangeText, stepText, ...extra] = piece.split("/");
        if (extra.length) return null;
        let start: number;
        let end: number;
        if (rangeText === "*" || rangeText === "?") {
            start = min;
            end = max;
        } else {
            const named = names?.[rangeText ?? ""];
            if (named !== undefined) {
                start = named;
                end = named;
            } else {
                const parts = rangeText!.split("-");
                if (parts.length > 2) return null;
                const first = Number(parts[0]);
                start = first;
                end = parts.length === 2 ? Number(parts[1]) : first;
            }
        }
        if (!Number.isInteger(start) || !Number.isInteger(end) || start < min || end > max || end < start) return null;
        const step = stepText === undefined ? 1 : Number(stepText);
        if (!Number.isInteger(step) || step < 1 || step > max) return null;
        for (let value = start; value <= end; value += step) values.add(value);
    }
    if (!values.size) return null;
    if (names === WEEKDAYS && values.has(7)) {
        values.add(0);
        values.delete(7);
    }
    return { values, any };
}

export function parseCron(expression: string): CronSpec | null {
    const fields = expression.trim().split(/\s+/);
    if (fields.length !== 5) return null;
    const minute = parseField(fields[0]!, 0, 59);
    const hour = parseField(fields[1]!, 0, 23);
    const dom = parseField(fields[2]!, 1, 31);
    const month = parseField(fields[3]!, 1, 12, MONTHS);
    const dow = parseField(fields[4]!, 0, 7, WEEKDAYS);
    if (!minute || !hour || !dom || !month || !dow) return null;
    return { minute, hour, dom, month, dow };
}

function cronMatches(spec: CronSpec, epochMs: number, tz?: string): boolean {
    const parts = zonedParts(epochMs, tz);
    if (
        !spec.minute.values.has(parts.minute) ||
        !spec.hour.values.has(parts.hour) ||
        !spec.month.values.has(parts.month)
    )
        return false;
    const dayMatch = spec.dom.values.has(parts.day);
    const weekMatch = spec.dow.values.has(parts.weekday);
    // Standard cron: when both day fields are restricted, either one matches.
    if (!spec.dom.any && !spec.dow.any) return dayMatch || weekMatch;
    return dayMatch && weekMatch;
}

/**
 * Next fire after `afterMs`. Scans at most eight years of candidate days and
 * only materialises instants for (hour, minute) pairs the expression allows,
 * so even rare dates such as Feb 29 are found without a minute-by-minute loop.
 */
export function nextCron(expression: string, afterMs: number, tz?: string): number | null {
    const spec = parseCron(expression);
    if (!spec) return null;
    const hours = [...spec.hour.values].sort((a, b) => a - b);
    const minutes = [...spec.minute.values].sort((a, b) => a - b);
    const localNoon = zonedTimeToUtc(1970, 1, 1, 12, 0, tz);
    const probe = afterMs + localNoon - Date.UTC(1970, 0, 1, 12, 0);
    for (let day = 0; day <= 8 * 366; day++) {
        const parts = zonedParts(probe + day * 86_400_000, tz);
        if (!spec.month.values.has(parts.month)) continue;
        const dayMatch = spec.dom.values.has(parts.day);
        const weekMatch = spec.dow.values.has(parts.weekday);
        if (!spec.dom.any && !spec.dow.any) {
            if (!dayMatch && !weekMatch) continue;
        } else if (!dayMatch || !weekMatch) {
            continue;
        }
        for (const hour of hours) {
            for (const minute of minutes) {
                const instant = zonedTimeToUtc(parts.year, parts.month, parts.day, hour, minute, tz);
                if (instant > afterMs && cronMatches(spec, instant, tz)) return instant;
            }
        }
    }
    return null;
}

/** Compute the absolute next run for a time-based trigger. */
export function nextDue(trigger: Trigger, afterMs: number, tz?: string): number | null {
    switch (trigger.type) {
        case "at": {
            const parsed = parseAt(trigger.at, tz, afterMs);
            return parsed !== null && parsed > afterMs ? parsed : null;
        }
        case "every": {
            const duration = parseDuration(trigger.every);
            return duration === null ? null : afterMs + duration;
        }
        case "cron": {
            return nextCron(trigger.cron, afterMs, trigger.tz ?? tz);
        }
        default:
            return null;
    }
}

/** Normalize a relative `at` ("in 20 minutes") to an absolute ISO string at creation. */
export function freezeAt(trigger: Trigger, tz?: string, now: number = Date.now()): Trigger {
    if (trigger.type !== "at") return trigger;
    const parsed = parseAt(trigger.at, tz, now);
    return parsed === null ? trigger : { type: "at", at: new Date(parsed).toISOString() };
}

/** Why a time trigger cannot be scheduled, or undefined when it can. */
export function triggerProblem(trigger: Trigger, tz: string | undefined, now: number = Date.now()): string | undefined {
    if (tz !== undefined && !isValidTimeZone(tz)) return `unknown time zone "${tz}"`;
    switch (trigger.type) {
        case "every": {
            const duration = parseDuration(trigger.every);
            if (duration === null)
                return `interval "${trigger.every}" is not a duration like "90 seconds" or "2 hours"`;
            if (duration < MIN_INTERVAL_MS) return "interval must be at least 1 minute";
            return undefined;
        }
        case "at": {
            const parsed = parseAt(trigger.at, tz, now);
            if (parsed === null) {
                return (
                    `time "${trigger.at}" is not understood; use "in 20 minutes", a wall-clock time like ` +
                    `2026-12-01T09:00 (in ${tz ?? "UTC"}), or ISO with an offset like 2026-12-01T09:00:00Z`
                );
            }
            if (parsed <= now) return `time ${new Date(parsed).toISOString()} is in the past`;
            return undefined;
        }
        case "cron": {
            if (!parseCron(trigger.cron)) {
                return `cron "${trigger.cron}" is not a five-field expression (minute hour day-of-month month day-of-week)`;
            }
            if (trigger.tz !== undefined && !isValidTimeZone(trigger.tz)) return `unknown time zone "${trigger.tz}"`;
            if (nextCron(trigger.cron, now, trigger.tz ?? tz) === null) {
                return `cron "${trigger.cron}" never matches in the next 8 years`;
            }
            return undefined;
        }
        default:
            return undefined;
    }
}

/**
 * Next `every` slot strictly after `nowMs`, keeping the phase of `dueMs`.
 * Downtime produces one run, not a burst of catch-up runs.
 */
export function nextEvery(everyMs: number, dueMs: number, nowMs: number): number {
    if (nowMs < dueMs) return dueMs;
    return dueMs + (Math.floor((nowMs - dueMs) / everyMs) + 1) * everyMs;
}

/** Next slot after a run that was due at `dueMs` and executed at `nowMs`; null for one-shot triggers. */
export function nextAfterRun(trigger: Trigger, dueMs: number | undefined, nowMs: number, tz?: string): number | null {
    switch (trigger.type) {
        case "every": {
            const duration = parseDuration(trigger.every);
            if (duration === null) return null;
            return dueMs === undefined ? nowMs + duration : nextEvery(duration, dueMs, nowMs);
        }
        case "cron":
            // Slots missed while offline are skipped; the next one is after now.
            return nextCron(trigger.cron, nowMs, trigger.tz ?? tz);
        default:
            return null;
    }
}

/**
 * Parse an expiry: anything `parseAt` accepts, or a bare duration ("7 days")
 * meaning now + duration. Null when unparseable or not strictly in the future.
 */
export function parseExpiry(input: string, tz?: string, now: number = Date.now()): number | null {
    const duration = parseDuration(input);
    const parsed = duration !== null ? now + duration : parseAt(input, tz, now);
    return parsed !== null && parsed > now ? parsed : null;
}
