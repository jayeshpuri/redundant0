/** Shared shapes for the egress/PII audit blocks shown in the session chat. */

export interface EgressEvent {
  /** ISO timestamp. */
  ts: string;
  /** Destination host or surface, never a full URL with credentials. */
  dest: string;
  /** What the traffic was for. */
  purpose: string;
  /** Request or response size in bytes, when known. */
  bytes?: number;
  /** HTTP status or a short outcome such as "sent", "error", "requested". */
  status?: string;
  /** Short, non-secret detail. */
  detail?: string;
}

export interface PiiPair {
  ts: string;
  /** Where the text went: the LLM prompt, Jev, the public chain, … */
  surface: string;
  /** What the user wrote (or a short summary of it). */
  userText: string;
  /** What was sent, or would be sent, after redaction/publication. */
  redactedText: string;
  categories: string[];
  count: number;
  /** `rules-only` while the PII guard is disabled; the row is a preview. */
  engine: "rules-only" | "guard";
}

export interface OptimusDecisionRow {
  ts: string;
  stage: string;
  subject: string;
  outcome: string;
  reason: string;
}
