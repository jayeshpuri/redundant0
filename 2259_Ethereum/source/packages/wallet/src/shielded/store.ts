import { DatabaseSync } from "node:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";

/**
 * The signer's own SQLite file. Policy rows carry a MAC made with a key derived
 * from the user's passphrase (see Keystore). The model, Pi tools, or anyone
 * editing this file directly cannot raise a limit without the MAC check failing.
 */
export interface AuditRow {
    at: number;
    draft_id: string;
    event: string;
    proposed: string;
    authorised: string;
    signed: string;
    disclosed: string;
}

export class Store {
    readonly db: DatabaseSync;

    constructor(dir: string, file = "signer.db") {
        if (dir !== ":memory:") {
            mkdirSync(dir, { recursive: true, mode: 0o700 });
            chmodSync(dir, 0o700);
        }
        this.db = new DatabaseSync(dir === ":memory:" ? ":memory:" : join(dir, file));
        if (dir !== ":memory:") chmodSync(join(dir, file), 0o600);
        this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS policy (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL, mac TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS ledger (draft_id TEXT PRIMARY KEY, token TEXT NOT NULL, amount TEXT NOT NULL, status TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS drafts (id TEXT PRIMARY KEY, json TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, draft_id TEXT, event TEXT NOT NULL,
        proposed TEXT, authorised TEXT, signed TEXT, disclosed TEXT);
    `);
    }

    getMeta(k: string): string | undefined {
        const r = this.db.prepare("SELECT v FROM meta WHERE k = ?").get(k) as { v: string } | undefined;
        return r?.v;
    }
    setMeta(k: string, v: string) {
        this.db.prepare("INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(k, v);
    }

    getPolicyRow(): { json: string; mac: string } | undefined {
        return this.db.prepare("SELECT json, mac FROM policy WHERE id = 1").get() as
            { json: string; mac: string } | undefined;
    }
    putPolicyRow(json: string, mac: string) {
        this.db
            .prepare(
                "INSERT INTO policy (id, json, mac) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json, mac = excluded.mac",
            )
            .run(json, mac);
    }

    /** Reserved + spent amount for a token since `since` (ms). Reservations count, so parallel sends cannot slip past the daily cap. */
    committed(token: string, since: number): bigint {
        const rows = this.db
            .prepare("SELECT amount FROM ledger WHERE token = ? AND status IN ('reserved','spent') AND at >= ?")
            .all(token, since) as { amount: string }[];
        return rows.reduce((s, r) => s + BigInt(r.amount), 0n);
    }
    countSends(since: number): number {
        const r = this.db
            .prepare("SELECT COUNT(*) AS n FROM ledger WHERE status IN ('reserved','spent') AND at >= ?")
            .get(since) as { n: number };
        return Number(r.n);
    }
    reserve(draftId: string, token: string, amount: bigint) {
        this.db
            .prepare("INSERT INTO ledger (draft_id, token, amount, status, at) VALUES (?, ?, ?, 'reserved', ?)")
            .run(draftId, token, amount.toString(), Date.now());
    }
    settle(draftId: string, status: "spent" | "released") {
        this.db.prepare("UPDATE ledger SET status = ? WHERE draft_id = ? AND status = 'reserved'").run(status, draftId);
    }

    saveDraft(id: string, json: string, status: string) {
        this.db
            .prepare(
                "INSERT INTO drafts (id, json, status, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json, status = excluded.status",
            )
            .run(id, json, status, Date.now());
    }
    getDraft(id: string): { json: string; status: string } | undefined {
        return this.db.prepare("SELECT json, status FROM drafts WHERE id = ?").get(id) as
            { json: string; status: string } | undefined;
    }

    audit(row: Omit<AuditRow, "at">) {
        this.db
            .prepare(
                "INSERT INTO audit (at, draft_id, event, proposed, authorised, signed, disclosed) VALUES (?, ?, ?, ?, ?, ?, ?)",
            )
            .run(Date.now(), row.draft_id, row.event, row.proposed, row.authorised, row.signed, row.disclosed);
    }
    auditFor(draftId: string): AuditRow[] {
        return this.db
            .prepare(
                "SELECT at, draft_id, event, proposed, authorised, signed, disclosed FROM audit WHERE draft_id = ? ORDER BY id",
            )
            .all(draftId) as unknown as AuditRow[];
    }

    recentAudit(limit: number): AuditRow[] {
        return this.db
            .prepare(
                "SELECT at, draft_id, event, proposed, authorised, signed, disclosed FROM audit ORDER BY id DESC LIMIT ?",
            )
            .all(limit) as unknown as AuditRow[];
    }

    listDrafts(limit: number): Array<{ id: string; status: string; created_at: number }> {
        return this.db
            .prepare("SELECT id, status, created_at FROM drafts ORDER BY created_at DESC LIMIT ?")
            .all(limit) as Array<{ id: string; status: string; created_at: number }>;
    }
}
