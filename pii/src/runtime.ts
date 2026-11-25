/**
 * PII engine lifecycle and readiness handling.
 */

import { MAX_CHARS, START_TIMEOUT_MS, type UiLike } from "./config.ts";
import { clearDegraded } from "./degrade.ts";
import { LocalPiiClient } from "./local-client.ts";
import type { PiiReady } from "./engine/types.ts";
import { state } from "./state.ts";

export const pii = new LocalPiiClient({
  maxChars: MAX_CHARS,
  startTimeoutMs: START_TIMEOUT_MS,
});

export async function ensureReady(
  waitMs: number,
  ctx: { ui: UiLike },
): Promise<PiiReady> {
  if (!pii.running) {
    if (state.restartCount >= 3) {
      throw new Error("PII engine restart limit reached; start a new session");
    }
    state.restartCount += 1;
    ctx.ui.setStatus("pii", "PII: starting…");
    void pii.start().catch(() => undefined);
  }
  const info = await pii.waitReady(waitMs);
  if (info.ready) {
    state.restartCount = 0;
    clearDegraded();
  } else if (info.error) {
    state.degradedReason = info.error;
  }
  return info;
}
