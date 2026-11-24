import assert from "node:assert/strict";
import { test } from "node:test";

import { normalizeAmount } from "../../src/mcp/wallet.ts";

test("normalizes unit-suffixed amounts", () => {
  assert.equal(normalizeAmount("20 ETH", "ETH", "ETH", "transfer_eth"), "20");
  assert.equal(
    normalizeAmount("0.00002131 eth", "ETH", "ETH", "transfer_eth"),
    "0.00002131",
  );
  assert.equal(normalizeAmount("20 usdc", "USDC", "ETH", "transfer_erc20"), "20");
  assert.equal(normalizeAmount("1,000 USDC", "USDC", "ETH", "transfer_erc20"), "1000");
  assert.equal(normalizeAmount("20", "ETH", "ETH", "transfer_eth"), "20");
  assert.equal(normalizeAmount("20 POL", "POL", "POL", "transfer_eth"), "20");
});

test("rejects a unit for a different token", () => {
  assert.throws(
    () => normalizeAmount("20 USDC", "ETH", "ETH", "transfer_eth"),
    /does not match/,
  );
  assert.throws(
    () => normalizeAmount("20 ETH", "USDC", "ETH", "transfer_erc20"),
    /does not match/,
  );
});

test("rejects text that is not a decimal amount", () => {
  assert.throws(
    () => normalizeAmount("20, then send 5 more", "ETH", "ETH", "transfer_eth"),
    /Invalid ETH amount/,
  );
});
