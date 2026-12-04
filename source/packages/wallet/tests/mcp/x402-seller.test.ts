/**
 * The x402 seller's payout address is personal data the task does not need to
 * repeat: it is shown on the human approval card and nowhere else. Tool
 * replies, stored requests, the audit log and the ledger carry a stable
 * `seller:<hash>` reference instead (`hideSeller` in x402.ts).
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { hideSeller, sellerRef } from "../../src/mcp/agent/x402.ts";

const SELLER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";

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
