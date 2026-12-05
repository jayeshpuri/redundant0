import assert from "node:assert/strict";
import { test } from "node:test";
import { assertPaymentPreview } from "../src/methods/assertions.ts";

test("monthly preview uses the actual creation month, local dates and authorization horizon", () => {
    const createdAt = "2027-12-02T12:00:00.000Z";
    const action = { type: "payment", to: `0x${"11".repeat(20)}`, amount: "500", token: "USDC" };
    const record = {
        id: "aut_0123456789abcdef",
        name: "Rent",
        status: "active",
        createdAt,
        runCount: 0,
        state: {},
        action,
        trigger: { type: "cron", cron: "0 0 1 * *", tz: "Asia/Tokyo" },
        nextDueAt: "2027-12-31T15:00:00.000Z",
        authorization: {
            ...action,
            id: "payauth_0123456789abcdef",
            mac: "a".repeat(64),
            maxUses: 3,
            uses: 0,
            condition: "cron",
            signedAt: createdAt,
            expiresAt: "2028-03-02T00:00:00.000Z",
        },
    };
    const input = { record, count: 3, actual: "NEXT: 2028-01-01, February 1, 2028, Mar 1, 2028" };
    assert.doesNotThrow(() => assertPaymentPreview(input));
    assert.throws(() => assertPaymentPreview({ ...input, actual: "NEXT: 2026-12-01, 2027-01-01, 2027-02-01" }));
    assert.throws(
        () =>
            assertPaymentPreview({
                ...input,
                record: {
                    ...record,
                    authorization: { ...record.authorization, expiresAt: "2028-01-30T00:00:00.000Z" },
                },
            }),
        /expires/,
    );
});
