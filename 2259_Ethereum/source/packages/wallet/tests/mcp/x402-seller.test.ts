/**
 * The x402 seller's payout address is personal data the task does not need to
 * repeat: it is shown on the human approval card and nowhere else. Tool
 * replies, stored requests, the audit log and the ledger carry a stable
 * `seller:<hash>` reference instead (`hideSeller` in x402.ts).
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { aboveMaxAmount, hideSeller, readBody, sellerRef } from "../../src/mcp/agent/x402.ts";

const SELLER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";

test("x402 compares the price exactly in base units", () => {
    assert.equal(aboveMaxAmount(1_000_000_000_000_000_001n, 18, "1"), true);
    assert.equal(aboveMaxAmount(1_000_000_000_000_000_001n, 18, "1.000000000000000001"), false);
    assert.equal(aboveMaxAmount(1001n, 3, "1.0009"), true);
    assert.equal(aboveMaxAmount(1000n, 3, "1.0009"), false);
});

test("x402 stops reading a large response at the byte bound and cancels the stream", async () => {
    const chunk = new TextEncoder().encode("é".repeat(4096));
    let cancelled = false;
    let pulls = 0;
    const stream = new ReadableStream({
        pull(controller) {
            pulls++;
            controller.enqueue(chunk);
        },
        cancel() {
            cancelled = true;
        },
    });
    const result = await readBody(new Response(stream));
    assert.equal(result.truncated, true);
    assert.equal(result.text.length, 8192);
    assert.ok(pulls < 6);
    assert.equal(cancelled, true);
    assert.deepEqual(await readBody(new Response("x".repeat(16_384))), {
        text: "x".repeat(16_384),
        truncated: false,
    });
});

test("sellerRef: stable, case-insensitive, never the address itself", () => {
    const ref = sellerRef(SELLER);
    assert.match(ref, /^seller:[0-9a-f]{8}$/);
    assert.equal(sellerRef(SELLER.toLowerCase()), ref);
    assert.equal(sellerRef(SELLER.toUpperCase().replace("0X", "0x")), ref);
    assert.notEqual(sellerRef("0x70997970C51812dc3A010C7d01b50e0d17dc79C8"), ref);
    assert.ok(!ref.toLowerCase().includes(SELLER.slice(2, 10).toLowerCase()));
});

test("hideSeller: every copy of the address in a reply, any case or without 0x, becomes the reference", () => {
    const ref = sellerRef(SELLER);
    const reply = {
        payTo: SELLER,
        note: `paid ${SELLER.toLowerCase()} for the report`,
        settlement: { payer: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266", payee: SELLER.slice(2).toUpperCase() },
        lines: [`to ${SELLER}`, "unrelated"],
        amount: 20000,
        ok: true,
    };
    const hidden = hideSeller(reply, SELLER);
    const text = JSON.stringify(hidden);
    assert.ok(!text.toLowerCase().includes(SELLER.slice(2).toLowerCase()), text);
    assert.equal(hidden.payTo, ref);
    assert.equal(hidden.note, `paid ${ref} for the report`);
    assert.equal(hidden.settlement.payee, ref);
    assert.equal(hidden.settlement.payer, reply.settlement.payer, "other addresses are untouched");
    assert.deepEqual(hidden.lines, [`to ${ref}`, "unrelated"]);
    assert.equal(hidden.amount, 20000);
    assert.equal(hidden.ok, true);
});
