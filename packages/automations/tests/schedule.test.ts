import assert from "node:assert/strict";
import { test } from "node:test";

import { freezeAt, nextCron, nextDue, parseAt, parseCron, parseDuration, zonedTimeToUtc } from "../src/schedule.ts";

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
