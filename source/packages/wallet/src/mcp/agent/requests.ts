/**
 * Persisted request queue (MetaMask `mm wallet requests` equivalent).
 *
 * Every agent action (signature, raw transaction, swap, x402, delegation,
 * mode or account change) gets a `pollingId`. Records are appended as JSONL
 * snapshots; the last snapshot per id wins. Signatures and keys are never
 * stored here: a signature is returned once in the tool reply.
 */
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

export type RequestKind =
    | "sign_message"
    | "sign_typed_data"
    | "send_transaction"
    | "mode_change"
    | "account_create"
    | "account_select"
    | "swap"
    | "earn"
    | "x402"
    | "delegation"
    | "smart_account";

export type RequestState =
    | "pending_approval"
    | "denied"
    | "declined"
    | "expired"
    | "signed"
    | "applied"
    | "submitted"
    | "confirmed"
    | "failed";

export const TERMINAL_REQUEST_STATES: ReadonlySet<RequestState> = new Set([
    "denied",
    "declined",
    "expired",
    "signed",
    "applied",
    "confirmed",
    "failed",
]);

export interface AgentRequest {
    pollingId: string;
    kind: RequestKind;
    state: RequestState;
    chainId: number;
    account: string;
    intent?: string;
    summary: string;
    reasons: string[];
    warnings: string[];
    txHashes: string[];
    createdAt: number;
    updatedAt: number;
    error?: string;
    /** Non-secret result data (quote ids, amounts, block numbers). */
    result?: Record<string, unknown>;
}

export class RequestStore {
    private readonly file: string;
    private readonly records = new Map<string, AgentRequest>();
    private loaded = false;

    constructor(file: string) {
        this.file = file;
    }

    private load(): void {
        if (this.loaded) return;
        this.loaded = true;
        if (!existsSync(this.file)) return;
        for (const line of readFileSync(this.file, "utf8").split("\n")) {
            if (!line.trim()) continue;
            try {
                const record = JSON.parse(line) as AgentRequest;
                if (typeof record.pollingId === "string") this.records.set(record.pollingId, record);
            } catch {
                // A torn final line from a crash is skipped.
            }
        }
        // An approval window cannot survive a restart: pending requests from a
        // previous process are expired, never silently resumed.
        for (const record of this.records.values()) {
            if (record.state === "pending_approval") {
                this.write({
                    ...record,
                    state: "expired",
                    error: "wallet restarted before approval",
                    updatedAt: Date.now(),
                });
            }
        }
    }

    private write(record: AgentRequest): AgentRequest {
        this.records.set(record.pollingId, record);
        mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
        appendFileSync(this.file, `${JSON.stringify(record)}\n`, { mode: 0o600 });
        return record;
    }

    create(
        input: Omit<AgentRequest, "pollingId" | "createdAt" | "updatedAt" | "txHashes" | "state"> & {
            state?: RequestState;
        },
    ): AgentRequest {
        this.load();
        const now = Date.now();
        return this.write({
            pollingId: randomBytes(12).toString("hex"),
            txHashes: [],
            createdAt: now,
            updatedAt: now,
            state: input.state ?? "pending_approval",
            ...input,
        });
    }

    update(pollingId: string, patch: Partial<Omit<AgentRequest, "pollingId" | "createdAt">>): AgentRequest {
        this.load();
        const current = this.records.get(pollingId);
        if (!current) throw new Error(`unknown request ${pollingId}`);
        if (TERMINAL_REQUEST_STATES.has(current.state) && patch.state && patch.state !== current.state) {
            // Terminal states are final, except submitted -> confirmed/failed handled before terminal.
            throw new Error(`request ${pollingId} is already ${current.state}`);
        }
        return this.write({ ...current, ...patch, updatedAt: Date.now() });
    }

    get(pollingId: string): AgentRequest | undefined {
        this.load();
        return this.records.get(pollingId);
    }

    list(options: { limit?: number; kind?: RequestKind; pendingOnly?: boolean } = {}): AgentRequest[] {
        this.load();
        return [...this.records.values()]
            .filter((record) => !options.kind || record.kind === options.kind)
            .filter((record) => !options.pendingOnly || !TERMINAL_REQUEST_STATES.has(record.state))
            .sort((a, b) => b.createdAt - a.createdAt)
            .slice(0, options.limit ?? 20);
    }
}
