import assert from "node:assert/strict";
import { test } from "node:test";

import {
  canApprove,
  canBroadcast,
  isTerminal,
  shouldPrune,
  TERMINAL_STATUSES,
} from "../../src/mcp/lifecycle.ts";

test("only pending drafts are approvable", () => {
  assert.equal(canApprove("pending_approval"), true);
  for (const status of TERMINAL_STATUSES) {
    assert.equal(canApprove(status), false, status);
  }
  assert.equal(canApprove("needs_clarification"), false);
});

test("terminal statuses are recognized", () => {
  assert.equal(isTerminal("sent"), true);
  assert.equal(isTerminal("denied"), true);
  assert.equal(isTerminal("pending_approval"), false);
});

test("only old terminal or clarification drafts are pruned", () => {
  const now = 1_000_000;
  assert.equal(shouldPrune("sent", now - 10, now, 5), true);
  assert.equal(shouldPrune("sent", now - 1, now, 5), false);
  assert.equal(shouldPrune("pending_approval", now - 10, now, 5), false);
  assert.equal(shouldPrune("needs_clarification", now - 10, now, 5), true);
});

test("only a human-approved window can broadcast, whatever the policy says", () => {
  // A policy that raises no objection is not an approval: the user still has
  // to see the exact payload and enter the wallet password.
  assert.equal(canBroadcast({ action: "allow" }, "session"), false);
  assert.equal(canBroadcast({ action: "allow" }, "none"), false);
  assert.equal(canBroadcast({ action: "allow" }, "window"), true);
  assert.equal(canBroadcast({ action: "clarify" }, "session"), false);
  assert.equal(canBroadcast({ action: "clarify" }, "none"), false);
  assert.equal(canBroadcast({ action: "clarify" }, "window"), true);
  // Deny beats everything, including a window.
  assert.equal(canBroadcast({ action: "deny" }, "window"), false);
  assert.equal(canBroadcast({ action: "deny" }, "session"), false);
});
