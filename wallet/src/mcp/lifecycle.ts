export type DraftStatus =
  | "needs_clarification"
  | "pending_approval"
  | "sent"
  | "denied"
  | "declined"
  | "expired"
  | "failed"
  | "superseded";

export const TERMINAL_STATUSES: ReadonlySet<DraftStatus> = new Set<DraftStatus>([
  "sent",
  "denied",
  "declined",
  "expired",
  "failed",
  "superseded",
]);

/** Only a pending draft can move toward signature; everything else is replay. */
export function canApprove(status: DraftStatus): boolean {
  return status === "pending_approval";
}

export function isTerminal(status: DraftStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}

export function shouldPrune(
  status: DraftStatus,
  createdAt: number,
  now: number,
  maxAgeMs: number,
): boolean {
  return (
    (isTerminal(status) || status === "needs_clarification") &&
    now - createdAt > maxAgeMs
  );
}

export type ApprovalChannel = "session" | "window" | "none";

/** A session may only broadcast an unambiguous allow; a window covers clarify. */
/**
 * A draft may only be broadcast if the policy allows it AND a human approved
 * the exact payload in a window. There is no longer a "session" channel that
 * can broadcast on the policy's word alone: `autoApproveBelowWei` means the
 * policy raises no objection, not that the user is skipped.
 */
export function canBroadcast(
  decision: { action: "allow" | "clarify" | "deny" },
  channel: ApprovalChannel,
): boolean {
  if (decision.action === "deny") return false;
  return channel === "window";
}
