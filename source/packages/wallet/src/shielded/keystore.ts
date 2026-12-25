import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { Store } from "./store.ts";

/**
 * Holds the keys ONLY while unlocked, ONLY in this process's memory.
 *
 * passphrase --scrypt(salt)--> 64 bytes
 *   first 32  = encryption key handed to the Railgun SDK (it encrypts the wallet + mnemonic in LevelDB)
 *   last 32   = MAC key that signs policy and contact rows, so edits made outside the signer are detected
 *
 * Nothing secret is written to disk: only the salt and a verifier (HMAC of a constant).
 */
export class Keystore {
    private encKey: Buffer | null = null;
    private macKey: Buffer | null = null;
    private timer: NodeJS.Timeout | undefined;
    onLock: () => void = () => {};

    private readonly store: Store;
    private readonly idleMs: number;

    constructor(store: Store, idleMs: number) {
        this.store = store;
        this.idleMs = idleMs;
    }

    isInitialised(): boolean {
        return this.store.getMeta("salt") !== undefined;
    }

    isUnlocked(): boolean {
        return this.encKey !== null;
    }

    /** First run: pick a passphrase. Returns nothing; the keystore is unlocked afterwards. */
    setup(passphrase: string): void {
        if (this.isInitialised()) throw new Error("already initialised");
        if (passphrase.length < 10) throw new Error("passphrase must be at least 10 characters");
        const salt = randomBytes(16).toString("hex");
        const { enc, mac } = derive(passphrase, salt);
        this.store.setMeta("salt", salt);
        this.store.setMeta("verifier", hmac(mac, "wallet-signer-verifier"));
        this.set(enc, mac);
    }

    unlock(passphrase: string): void {
        const salt = this.store.getMeta("salt");
        const verifier = this.store.getMeta("verifier");
        if (!salt || !verifier) throw new Error("signer not set up");
        const { enc, mac } = derive(passphrase, salt);
        const ok = timingSafeEqual(
            Buffer.from(hmac(mac, "wallet-signer-verifier"), "hex"),
            Buffer.from(verifier, "hex"),
        );
        if (!ok) {
            enc.fill(0);
            mac.fill(0);
            throw new Error("wrong passphrase");
        }
        this.set(enc, mac);
    }

    /**
     * Check a passphrase against the stored verifier without changing the lock
     * state (the user re-confirms their password before each private spend).
     */
    verify(passphrase: string): boolean {
        const salt = this.store.getMeta("salt");
        const verifier = this.store.getMeta("verifier");
        if (!salt || !verifier) return false;
        const { enc, mac } = derive(passphrase, salt);
        try {
            return timingSafeEqual(
                Buffer.from(hmac(mac, "wallet-signer-verifier"), "hex"),
                Buffer.from(verifier, "hex"),
            );
        } finally {
            enc.fill(0);
            mac.fill(0);
        }
    }

    lock(): void {
        this.encKey?.fill(0);
        this.macKey?.fill(0);
        this.encKey = this.macKey = null;
        clearTimeout(this.timer);
        this.onLock();
    }

    /** Railgun SDK wants a 32-byte hex string. JS strings cannot be wiped: keep the copy short-lived. */
    encryptionKeyHex(): string {
        if (!this.encKey) throw new Error("wallet locked");
        this.touch();
        return this.encKey.toString("hex");
    }

    mac(data: string): string {
        if (!this.macKey) throw new Error("wallet locked");
        return hmac(this.macKey, data);
    }

    verifyMac(data: string, mac: string): boolean {
        if (!this.macKey) return false;
        const a = Buffer.from(hmac(this.macKey, data), "hex");
        const b = Buffer.from(mac, "hex");
        return a.length === b.length && timingSafeEqual(a, b);
    }

    touch(): void {
        clearTimeout(this.timer);
        if (this.idleMs > 0) this.timer = setTimeout(() => this.lock(), this.idleMs).unref();
    }

    private set(enc: Buffer, mac: Buffer) {
        this.encKey = enc;
        this.macKey = mac;
        this.touch();
    }
}

function derive(passphrase: string, saltHex: string) {
    const out = scryptSync(passphrase.normalize("NFKC"), Buffer.from(saltHex, "hex"), 64, {
        N: 2 ** 15,
        r: 8,
        p: 1,
        maxmem: 64 * 1024 * 1024,
    });
    return { enc: Buffer.from(out.subarray(0, 32)), mac: Buffer.from(out.subarray(32)) };
}

function hmac(key: Buffer, data: string): string {
    return createHmac("sha256", key).update(data).digest("hex");
}
