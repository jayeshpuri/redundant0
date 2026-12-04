/**
 * Persistence for automations, their signing key and the scheduler lease.
 *
 * State lives beside the wallet policy in `~/.pi/wallet/` so the HMAC key and
 * the signed payment authorizations share the one 0700 directory. Writes are
 * atomic (temp file + rename), serialized in-process by a promise queue and
 * across processes (two Pi windows) by a `<file>.lock` file.
 *
 * Nothing is wiped silently: a file that cannot be parsed is copied to
 * `<file>.corrupt-<time>` before it is treated as empty, and records that fail
 * validation are set aside in `<file>.rejected-<time>` before the next write
 * drops them. If a damaged file cannot be preserved, writes refuse to run.
 *
 * `automations.lease` names the one process allowed to run the scheduler.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
    closeSync,
    linkSync,
    mkdirSync,
    openSync,
    readFileSync,
    renameSync,
    statSync,
    unlinkSync,
    writeFileSync,
    writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import {
    authorizationFields,
    parseStore,
    type Automation,
    type AutomationStore,
    type PaymentAuthorization,
} from "./types.ts";

/** Where the automation file and key live. Override with AUTOMATIONS_DIR; WALLET_DIR wins for parity with wallet state. */
export function automationsDir(env: NodeJS.ProcessEnv = process.env): string {
    return env.AUTOMATIONS_DIR ?? env.WALLET_DIR ?? join(homedir(), ".pi", "wallet");
}

export function automationsFile(env: NodeJS.ProcessEnv = process.env): string {
    return join(automationsDir(env), "automations.json");
}

export function automationKeyFile(env: NodeJS.ProcessEnv = process.env): string {
    return join(automationsDir(env), "automations.key");
}

export function leaseFile(env: NodeJS.ProcessEnv = process.env): string {
    return join(automationsDir(env), "automations.lease");
}

function ensureDir(path: string): void {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
}

function errorCode(error: unknown): string | undefined {
    return (error as NodeJS.ErrnoException | null)?.code;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function timestamp(): string {
    return new Date().toISOString().replace(/:/g, "-");
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** False only when the pid certainly no longer exists (EPERM means it exists but is not ours). */
function pidAlive(pid: unknown): boolean {
    if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return errorCode(error) !== "ESRCH";
    }
}

// ---------------------------------------------------------------------------
// Reading without losing data

export interface StoreReadResult {
    store: AutomationStore;
    /** Human-readable description of anything that was wrong with the file. */
    problem?: string;
    /** Where the damaged file or the rejected records were preserved. */
    backup?: string;
}

/** Content hash -> backup path, so re-reading the same bad file does not create another backup. */
const backedUp = new Map<string, string>();

function preserve(text: string, backupPath: string, content: string): string | undefined {
    const hash = createHash("sha256").update(text).digest("hex");
    const existing = backedUp.get(hash);
    if (existing) return existing;
    try {
        writeFileSync(backupPath, content, { mode: 0o600, flag: "wx" });
    } catch {
        return undefined;
    }
    backedUp.set(hash, backupPath);
    return backupPath;
}

function emptyStore(): AutomationStore {
    return { version: 1, records: [] };
}

const INVALID_JSON = Symbol("invalid JSON");

function parseJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return INVALID_JSON;
    }
}

/** Why the whole file is unusable, or undefined if its top level is a version-1 store. */
function corruptReason(raw: unknown): string | undefined {
    if (raw === INVALID_JSON) return "is not valid JSON";
    if (!isPlainObject(raw)) return "is not a JSON object";
    if (raw.version !== 1) return `has unsupported version ${JSON.stringify(raw.version) ?? "undefined"}`;
    if (!Array.isArray(raw.records)) return "has no records array";
    return undefined;
}

/** Load the store, setting aside (never discarding) a damaged file or invalid records. */
export function readStoreDetailed(path: string = automationsFile()): StoreReadResult {
    let text: string;
    try {
        text = readFileSync(path, "utf8");
    } catch (error) {
        if (errorCode(error) === "ENOENT") return { store: emptyStore() };
        return { store: emptyStore(), problem: `${path} could not be read (${errorCode(error) ?? String(error)})` };
    }

    const raw = parseJson(text);
    const reason = corruptReason(raw);
    if (reason) {
        const backup = preserve(text, `${path}.corrupt-${timestamp()}`, text);
        const where = backup ? `; the original was copied to ${backup}` : "; it could not be backed up";
        return { store: emptyStore(), problem: `${path} ${reason}${where}`, ...(backup ? { backup } : {}) };
    }

    const rawRecords = (raw as { records: unknown[] }).records;
    const store = parseStore(raw);
    if (store.records.length === rawRecords.length) return { store };

    // Find exactly which raw entries parseStore dropped (invalid or duplicate id).
    const seen = new Set<string>();
    const rejected: unknown[] = [];
    for (const entry of rawRecords) {
        const parsed = parseStore({ version: 1, records: [entry] }).records[0];
        if (!parsed || seen.has(parsed.id)) rejected.push(entry);
        else seen.add(parsed.id);
    }
    const backup = preserve(text, `${path}.rejected-${timestamp()}`, `${JSON.stringify(rejected, null, 2)}\n`);
    const problem = backup
        ? `${rejected.length} invalid automation record(s) were set aside in ${backup}`
        : `${rejected.length} invalid automation record(s) could not be backed up`;
    return { store, problem, ...(backup ? { backup } : {}) };
}

export function readStore(path: string = automationsFile()): AutomationStore {
    return readStoreDetailed(path).store;
}

// ---------------------------------------------------------------------------
// Locking and atomic writes

let queue: Promise<unknown> = Promise.resolve();

function exclusive<T>(fn: () => T | Promise<T>): Promise<T> {
    const result = queue.then(fn, fn);
    queue = result.then(
        () => undefined,
        () => undefined,
    );
    return result;
}

const LOCK_TIMEOUT_MS = 5_000;
const LOCK_STALE_MS = 10_000;

function readOptional(path: string): string | undefined {
    try {
        return readFileSync(path, "utf8");
    } catch {
        return undefined;
    }
}

function lockIsStale(lockPath: string, content: string): boolean {
    let holder: unknown;
    try {
        holder = JSON.parse(content);
    } catch {
        holder = undefined;
    }
    if (!isPlainObject(holder) || typeof holder.at !== "number") {
        // Possibly mid-write by its creator: only stale once the file itself is old.
        try {
            return Date.now() - statSync(lockPath).mtimeMs > LOCK_STALE_MS;
        } catch {
            return false;
        }
    }
    return Date.now() - holder.at > LOCK_STALE_MS || !pidAlive(holder.pid);
}

function tryCreateLock(lockPath: string, content: string): boolean {
    let fd: number;
    try {
        fd = openSync(lockPath, "wx", 0o600);
    } catch (error) {
        if (errorCode(error) === "EEXIST") return false;
        throw error;
    }
    try {
        writeSync(fd, content);
    } finally {
        closeSync(fd);
    }
    return true;
}

/** Run `fn` while holding `lockPath`, an O_EXCL lock file shared by every process. */
async function withFileLock<T>(lockPath: string, fn: () => T | Promise<T>): Promise<T> {
    ensureDir(lockPath);
    const mine = JSON.stringify({ pid: process.pid, at: Date.now(), token: randomBytes(8).toString("hex") });
    const deadline = Date.now() + LOCK_TIMEOUT_MS;
    while (!tryCreateLock(lockPath, mine)) {
        const held = readOptional(lockPath);
        // Steal a stale lock only if it is still the same one we judged stale.
        if (held !== undefined && lockIsStale(lockPath, held) && readOptional(lockPath) === held) {
            try {
                unlinkSync(lockPath);
            } catch {
                /* someone else removed it first */
            }
            continue;
        }
        if (Date.now() >= deadline) throw new Error("automations store is locked by another process");
        await sleep(10 + Math.floor(Math.random() * 16));
    }
    try {
        return await fn();
    } finally {
        if (readOptional(lockPath) === mine) {
            try {
                unlinkSync(lockPath);
            } catch {
                /* already gone */
            }
        }
    }
}

function writeAtomic(path: string, value: unknown): void {
    ensureDir(path);
    const temp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    try {
        writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: "wx" });
        renameSync(temp, path);
    } catch (error) {
        try {
            unlinkSync(temp);
        } catch {
            /* nothing to clean up */
        }
        throw error;
    }
}

/**
 * Serialized read-modify-write so two scheduler ticks (or two Pi windows) cannot drop a record.
 * Returning `false` from `mutate` skips the write. Refuses to write over a damaged file it could not back up.
 */
export function mutateStore(
    mutate: (store: AutomationStore) => void | false,
    path: string = automationsFile(),
): Promise<AutomationStore> {
    return exclusive(() =>
        withFileLock(`${path}.lock`, () => {
            const { store, problem, backup } = readStoreDetailed(path);
            if (problem && !backup) throw new Error(`refusing to overwrite automations store: ${problem}`);
            if (mutate(store) === false) return store;
            writeAtomic(path, store);
            return store;
        }),
    );
}

export function saveStore(store: AutomationStore, path: string = automationsFile()): Promise<void> {
    return exclusive(() =>
        withFileLock(`${path}.lock`, () => {
            writeAtomic(path, store);
        }),
    );
}

// ---------------------------------------------------------------------------
// Scheduler lease

interface Lease {
    owner: string;
    pid: number;
    expiresAt: number;
}

function readLease(path: string): Lease | undefined {
    const text = readOptional(path);
    if (text === undefined) return undefined;
    try {
        const value: unknown = JSON.parse(text);
        if (
            isPlainObject(value) &&
            typeof value.owner === "string" &&
            typeof value.pid === "number" &&
            typeof value.expiresAt === "number"
        ) {
            return { owner: value.owner, pid: value.pid, expiresAt: value.expiresAt };
        }
    } catch {
        /* unparseable: treated as free */
    }
    return undefined;
}

/** Take or renew the scheduler lease. Resolves true if `owner` holds it afterwards. */
export async function acquireLease(owner: string, ttlMs = 60_000, path: string = leaseFile()): Promise<boolean> {
    return withFileLock(`${path}.lock`, () => {
        const current = readLease(path);
        const free = !current || current.owner === owner || current.expiresAt <= Date.now() || !pidAlive(current.pid);
        if (!free) return false;
        writeAtomic(path, { owner, pid: process.pid, expiresAt: Date.now() + ttlMs } satisfies Lease);
        return true;
    });
}

/** Give the lease up, but only if `owner` still holds it. */
export async function releaseLease(owner: string, path: string = leaseFile()): Promise<void> {
    await withFileLock(`${path}.lock`, () => {
        if (readLease(path)?.owner !== owner) return;
        try {
            unlinkSync(path);
        } catch {
            /* already gone */
        }
    });
}

// ---------------------------------------------------------------------------
// Payment authorization key

const DAMAGED_KEY = "automations.key is damaged (expected 32 bytes); payment authorizations cannot be verified";

function readKey(path: string): Buffer | undefined {
    try {
        return readFileSync(path);
    } catch (error) {
        if (errorCode(error) === "ENOENT") return undefined;
        throw error;
    }
}

/**
 * Load the 32-byte HMAC key, creating it on first use. The key is written to a
 * temp file and hard-linked into place, so a concurrent reader never sees a
 * partial key and two processes racing to create it agree on one. A key of the
 * wrong size fails closed instead of being replaced.
 */
function loadOrCreateKey(path: string = automationKeyFile()): Buffer {
    const existing = readKey(path);
    if (existing) {
        if (existing.length !== 32) throw new Error(DAMAGED_KEY);
        return existing;
    }
    ensureDir(path);
    const key = randomBytes(32);
    const temp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(temp, key, { mode: 0o600, flag: "wx" });
    try {
        linkSync(temp, path);
        return key;
    } catch (error) {
        if (errorCode(error) !== "EEXIST") throw error;
        const winner = readKey(path);
        if (winner?.length !== 32) throw new Error(DAMAGED_KEY);
        return winner;
    } finally {
        unlinkSync(temp);
    }
}

/** HMAC-SHA256 over the canonical, field-sorted authorization body. */
export function signAuthorization(auth: PaymentAuthorization, path?: string): string {
    const key = loadOrCreateKey(path);
    const body = JSON.stringify(authorizationFields(auth));
    return createHmac("sha256", key).update(body).digest("hex");
}

/** Constant-time MAC check; a missing or malformed record never passes. */
export function verifyAuthorization(auth: PaymentAuthorization, path?: string): boolean {
    if (!/^[0-9a-f]{64}$/.test(auth.mac)) return false;
    const expected = signAuthorization(auth, path);
    const left = Buffer.from(auth.mac, "hex");
    const right = Buffer.from(expected, "hex");
    return left.length === right.length && timingSafeEqual(left, right);
}

export function upsert(store: AutomationStore, record: Automation): void {
    const index = store.records.findIndex((candidate) => candidate.id === record.id);
    if (index === -1) store.records.push(record);
    else store.records[index] = record;
}

export function findAutomation(store: AutomationStore, id: string): Automation | undefined {
    return store.records.find((record) => record.id === id);
}
