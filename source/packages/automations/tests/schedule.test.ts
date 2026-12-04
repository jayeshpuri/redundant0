import assert from "node:assert/strict";
import { test } from "node:test";

import {
    MIN_INTERVAL_MS,
    defaultTimeZone,
    freezeAt,
    isValidTimeZone,
    nextAfterRun,
    nextCron,
    nextDue,
    nextEvery,
    parseAt,
    parseCron,
    parseDuration,
    parseExpiry,
    triggerProblem,
    zonedTimeToUtc,
} from "../src/schedule.ts";

const HOUR = 3_600_000;
const DAY = 86_400_000;

test("parseDuration accepts the OpenCode-style units", () => {
    assert.equal(parseDuration("90 seconds"), 90_000);
    assert.equal(parseDuration("2 hours"), 7_200_000);
    assert.equal(parseDuration("30m"), 1_800_000);
    assert.equal(parseDuration("1.5h"), 5_400_000);
    assert.equal(parseDuration("1 week"), 604_800_000);
    assert.equal(parseDuration("0 seconds"), null);
    assert.equal(parseDuration("soon"), null);
    assert.equal(parseDuration("-5m"), null);
});

test("parseDuration rejects absurdly long durations", () => {
    assert.equal(parseDuration("366 days"), 366 * DAY);
    assert.equal(parseDuration("400 days"), null);
    assert.equal(parseDuration("100 weeks"), null);
});

test("isValidTimeZone recognises IANA zones", () => {
    assert.equal(isValidTimeZone("Asia/Kolkata"), true);
    assert.equal(isValidTimeZone("UTC"), true);
    assert.equal(isValidTimeZone("Mars/Olympus"), false);
});

test("defaultTimeZone honours a valid AUTOMATIONS_TZ and falls back otherwise", () => {
    assert.equal(defaultTimeZone({ AUTOMATIONS_TZ: "Asia/Kolkata" }), "Asia/Kolkata");
    const fallback = defaultTimeZone({ AUTOMATIONS_TZ: "Mars/Olympus" });
    assert.notEqual(fallback, "Mars/Olympus");
    assert.ok(isValidTimeZone(fallback));
    assert.equal(defaultTimeZone({}), fallback);
});

test("triggerProblem enforces interval rules for every", () => {
    const now = Date.parse("2026-11-29T12:00:00.000Z");
    assert.equal(
        triggerProblem({ type: "every", every: "30 seconds" }, "UTC", now),
        "interval must be at least 1 minute",
    );
    assert.equal(triggerProblem({ type: "every", every: "1 minute" }, "UTC", now), undefined);
    assert.equal(parseDuration("1 minute"), MIN_INTERVAL_MS);
    assert.match(triggerProblem({ type: "every", every: "soon" }, "UTC", now) ?? "", /not a duration/);
});

test("triggerProblem rejects past or unparseable at times", () => {
    const now = Date.parse("2026-11-29T12:00:00.000Z");
    assert.equal(
        triggerProblem({ type: "at", at: "2026-11-29T11:00:00Z" }, "UTC", now),
        "time 2026-11-29T11:00:00.000Z is in the past",
    );
    assert.match(triggerProblem({ type: "at", at: "2026-11-29T12:00:00Z" }, "UTC", now) ?? "", /in the past/);
    assert.equal(triggerProblem({ type: "at", at: "in 5 minutes" }, "UTC", now), undefined);
    assert.equal(triggerProblem({ type: "at", at: "2026-12-01T09:00" }, "Asia/Kolkata", now), undefined);
    assert.match(triggerProblem({ type: "at", at: "whenever" }, "UTC", now) ?? "", /in 20 minutes/);
});

test("triggerProblem validates cron expressions and time zones", () => {
    const now = Date.parse("2026-11-29T12:00:00.000Z");
    assert.match(triggerProblem({ type: "cron", cron: "0 9 * *" }, "UTC", now) ?? "", /five-field/);
    assert.equal(
        triggerProblem({ type: "cron", cron: "0 9 * * 1-5", tz: "Mars/Olympus" }, "UTC", now),
        'unknown time zone "Mars/Olympus"',
    );
    assert.equal(triggerProblem({ type: "cron", cron: "0 9 * * 1-5", tz: "Asia/Kolkata" }, "UTC", now), undefined);
    assert.equal(triggerProblem({ type: "cron", cron: "0 9 * * 1-5" }, "Asia/Kolkata", now), undefined);
    assert.match(triggerProblem({ type: "cron", cron: "0 9 30 2 *" }, "UTC", now) ?? "", /never matches/);
});

test("triggerProblem ignores non-time triggers but rejects an unknown caller zone", () => {
    assert.equal(triggerProblem({ type: "event", server: "pi-wallet", event: "paid" }, "UTC"), undefined);
    assert.equal(triggerProblem({ type: "condition", statement: "CI green" }, undefined), undefined);
    assert.equal(
        triggerProblem({ type: "every", every: "1 hour" }, "Mars/Olympus"),
        'unknown time zone "Mars/Olympus"',
    );
});

test("nextEvery keeps the phase and collapses downtime into one run", () => {
    const every = HOUR;
    const due = Date.parse("2026-11-29T12:00:00.000Z");
    assert.equal(nextEvery(every, due, due - 1), due);
    assert.equal(nextEvery(every, due, due), due + every);
    const afterOutage = due + 10.5 * every;
    assert.equal(nextEvery(every, due, afterOutage), due + 11 * every);
    for (const now of [due, due + 1, due + every - 1, due + every, afterOutage, due + 1000 * every + 7]) {
        assert.ok(nextEvery(every, due, now) > now);
    }
});

test("nextAfterRun schedules every, cron and one-shot at triggers", () => {
    const due = Date.parse("2026-11-29T12:00:00.000Z");
    const every = { type: "every", every: "1 hour" } as const;
    assert.equal(nextAfterRun(every, due, due + 5_000), due + HOUR);
    assert.equal(nextAfterRun(every, undefined, due + 5_000), due + 5_000 + HOUR);
    assert.equal(nextAfterRun(every, due, due + 3.2 * HOUR), due + 4 * HOUR);
    assert.equal(nextAfterRun({ type: "at", at: "2026-11-29T12:00:00Z" }, due, due), null);
    assert.equal(nextAfterRun({ type: "event", server: "pi-wallet", event: "paid" }, due, due), null);
    assert.equal(
        nextAfterRun({ type: "cron", cron: "0 * * * *" }, due, due + 5_000, "UTC"),
        Date.parse("2026-11-29T13:00:00.000Z"),
    );
});

test("nextAfterRun skips cron slots missed during a week offline in Asia/Kolkata", () => {
    const cron = { type: "cron", cron: "0 9 * * 1-5" } as const;
    const due = Date.parse("2026-11-30T03:30:00.000Z"); // Monday 09:00 IST
    const now = Date.parse("2026-12-07T04:30:00.000Z"); // next Monday 10:00 IST
    assert.equal(nextAfterRun(cron, due, now, "Asia/Kolkata"), Date.parse("2026-12-08T03:30:00.000Z"));
    // The trigger's own tz wins over the caller's.
    assert.equal(
        nextAfterRun({ ...cron, tz: "Asia/Kolkata" }, due, now, "UTC"),
        Date.parse("2026-12-08T03:30:00.000Z"),
    );
});

test("parseExpiry accepts bare durations, relative and absolute times", () => {
    const now = Date.parse("2026-11-29T12:00:00.000Z");
    assert.equal(parseExpiry("7 days", "UTC", now), now + 7 * DAY);
    assert.equal(parseExpiry("in 2 hours", "UTC", now), now + 2 * HOUR);
    assert.equal(parseExpiry("2026-12-10T00:00:00Z", "UTC", now), Date.parse("2026-12-10T00:00:00Z"));
    assert.equal(parseExpiry("2026-12-01T09:00", "Asia/Kolkata", now), Date.parse("2026-12-01T03:30:00Z"));
    assert.equal(parseExpiry("2026-11-01T00:00:00Z", "UTC", now), null);
    assert.equal(parseExpiry("eventually", "UTC", now), null);
});

test("parseAt resolves relative and absolute wall-clock times", () => {
    const now = Date.parse("2026-11-29T12:00:00.000Z");
    assert.equal(parseAt("in 20 minutes", "UTC", now), now + 1_200_000);
    assert.equal(parseAt("2026-11-29T12:00:00Z", "UTC", now), now);
    assert.equal(parseAt("2026-11-30T09:00", "UTC", now), Date.parse("2026-11-30T09:00:00Z"));
    assert.equal(parseAt("2026-02-30T09:00", "UTC", now), null);
    assert.equal(parseAt("not a time", "UTC", now), null);
});

test("zonedTimeToUtc honours a named time zone", () => {
    const summer = zonedTimeToUtc(2026, 7, 1, 12, 0, "America/New_York");
    assert.equal(new Date(summer).toISOString(), "2026-07-01T16:00:00.000Z");
    const winter = zonedTimeToUtc(2026, 1, 1, 12, 0, "America/New_York");
    assert.equal(new Date(winter).toISOString(), "2026-01-01T17:00:00.000Z");
});

test("cron parsing rejects malformed expressions and finds the next run", () => {
    assert.ok(parseCron("0 9 * * 1-5"));
    assert.ok(parseCron("*/15 * * * *"));
    assert.equal(parseCron("0 9 * *"), null);
    assert.equal(parseCron("99 9 * * *"), null);
    assert.equal(parseCron("0 9 * * MON-FRI"), null); // three-letter names are not accepted

    const after = Date.parse("2026-11-29T09:00:00.000Z"); // Sunday
    const next = nextCron("0 9 * * 1-5", after, "UTC");
    assert.equal(next, Date.parse("2026-11-30T09:00:00.000Z")); // Monday
    assert.equal(
        nextCron("*/15 * * * *", Date.parse("2026-11-29T09:01:00Z"), "UTC"),
        Date.parse("2026-11-29T09:15:00Z"),
    );
});

test("cron honours DST in a named time zone", () => {
    assert.equal(
        nextCron("0 9 * * *", Date.parse("2026-07-01T00:00:00Z"), "America/New_York"),
        Date.parse("2026-07-01T13:00:00Z"), // EDT
    );
    assert.equal(
        nextCron("0 9 * * *", Date.parse("2026-01-01T00:00:00Z"), "America/New_York"),
        Date.parse("2026-01-01T14:00:00Z"), // EST
    );
});

test("nextDue computes intervals and freezes relative at times once", () => {
    const now = Date.parse("2026-11-29T12:00:00.000Z");
    assert.equal(nextDue({ type: "every", every: "2 hours" }, now), now + 7_200_000);
    assert.equal(nextDue({ type: "event", server: "pi-wallet", event: "paid" }, now), null);
    assert.equal(nextDue({ type: "condition", statement: "CI green" }, now), null);

    const frozen = freezeAt({ type: "at", at: "in 20 minutes" }, "UTC", now);
    assert.deepEqual(frozen, { type: "at", at: "2026-11-29T12:20:00.000Z" });
    // A frozen `at` keeps its absolute time instead of sliding with now.
    assert.equal(nextDue(frozen, now + 60_000), Date.parse("2026-11-29T12:20:00.000Z"));
});
