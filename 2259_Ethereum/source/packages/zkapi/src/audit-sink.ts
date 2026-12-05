/**
 * Egress rows for zkAPI delegations. The audit extension installs the sink
 * (as it does for Decision Hook) and shows the rows in its `[egress]` block, which
 * its context filter keeps out of every LLM request. Rows never carry prompt
 * or answer text: destination, model, cap/status and token counts only.
 */

export interface ZkapiEgressRecord {
    ts?: string;
    dest: string;
    purpose: string;
    status: string;
    detail?: string;
}

type Sink = (record: ZkapiEgressRecord) => void;

let sink: Sink | undefined;

export function setZkapiEgressSink(next: Sink | undefined): void {
    sink = next;
}

export function recordZkapiEgress(record: ZkapiEgressRecord): void {
    try {
        sink?.({ ts: new Date().toISOString(), ...record });
    } catch {
        // Auditing must never break a tool call.
    }
}
