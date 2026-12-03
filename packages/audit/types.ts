/** Shared shapes for the audit blocks shown in the session chat. */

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

export interface DecisionHookDecisionRow {
    ts: string;
    stage: string;
    subject: string;
    outcome: string;
    reason: string;
}
