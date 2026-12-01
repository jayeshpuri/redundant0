/**
 * Persistence for automations and their signing key.
 *
 * State lives beside the wallet policy in `~/.pi/wallet/` so the HMAC key and
 * the signed payment authorizations share the one 0700 directory. Writes are
 * atomic (temp file + rename) and serialized in-process. On load, invalid
 * records are dropped rather than trusting a hand-edited or corrupt file.
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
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

function ensureDir(path: string): void {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
}

export function readStore(path: string = automationsFile()): AutomationStore {
    try {
        return parseStore(JSON.parse(readFileSync(path, "utf8")));
    } catch {
        return { version: 1, records: [] };
    }
}

let queue: Promise<unknown> = Promise.resolve();

function exclusive<T>(fn: () => T): Promise<T> {
    const result = queue.then(fn, fn);
    queue = result.then(
        () => undefined,
        () => undefined,
    );
    return result;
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

/** Serialized read-modify-write so two scheduler ticks cannot drop a record. */
export function mutateStore(
    mutate: (store: AutomationStore) => void,
    path: string = automationsFile(),
): Promise<AutomationStore> {
    return exclusive(() => {
        const store = readStore(path);
        mutate(store);
        writeAtomic(path, store);
        return store;
    });
}

export function saveStore(store: AutomationStore, path: string = automationsFile()): Promise<void> {
    return exclusive(() => {
        writeAtomic(path, store);
    });
}

function loadOrCreateKey(path: string = automationKeyFile()): Buffer {
    try {
        const key = readFileSync(path);
        if (key.length === 32) return key;
    } catch {
        /* create below */
    }
    ensureDir(path);
    const key = randomBytes(32);
    writeFileSync(path, key, { mode: 0o600, flag: "wx" });
    return key;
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
