import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isAddress, getAddress } from "ethers";

export interface Contact {
    id: string;
    name: string;
    address: string;
    chain: string;
    aliases: string[];
    notes: string;
    createdAt: string;
    updatedAt: string;
}

export type ResolutionSource = "contact_selector" | "contact_name" | "contact_alias" | "ens" | "raw_address" | "none";

export interface RecipientResolution {
    input: string;
    source: ResolutionSource;
    address?: string;
    contactName: string;
    candidates: Array<{ id: string; name: string; address: string }>;
    warnings: string[];
    /** Force the confirmation window even inside an auto-approve session. */
    requiresWindow: boolean;
    needsClarification: boolean;
}

export interface ResolveOptions {
    contacts: Contact[];
    chainId: number;
    resolveEns?: (name: string) => Promise<string | null>;
    /** Payment inputs accept only 0x/ENS; contact names are the contact-book tool's job. */
    allowNames?: boolean;
    /** Public payments must reject 0zk; the contact-book/shielded door may use it. */
    allowRailgun?: boolean;
    /**
     * Which kind of address the payment needs: "evm" (0x/ENS: public sends,
     * unshield) or "railgun" (0zk: shield to someone, private_transfer). Contacts
     * of the other kind never match; if only those match, the result asks the
     * user and offers same-named contacts of the right kind.
     */
    addressKind?: "evm" | "railgun";
    /**
     * Where the first resolution of each saved ENS contact is pinned. With pins,
     * a contact whose name later resolves elsewhere (a lying RPC, or a name that
     * changed hands) is refused instead of paid.
     */
    ensPins?: EnsPins;
}

/** The value of a `prefix:value` warning (`ens_pinned:0x…`), or "unknown". */
export function warningValue(warnings: string[], prefix: string): string {
    return warnings.find((warning) => warning.startsWith(`${prefix}:`))?.slice(prefix.length + 1) ?? "unknown";
}

/** First resolution of each saved ENS contact, keyed by `ensPinKey`. */
export interface EnsPins {
    get(key: string): string | undefined;
    set(key: string, address: string): void;
}

/**
 * The pin belongs to one saved version of the contact: editing or re-saving it
 * in /contacts changes `updatedAt`, so the next resolution is pinned afresh.
 */
export function ensPinKey(contact: Contact, chain: string): string {
    return [contact.id, contact.address.trim().toLowerCase(), chain, contact.updatedAt].join("|");
}

/**
 * Pins kept in a 0600 JSON file in the wallet directory, which the sandbox
 * hard-denies to the model. An unreadable pin file fails closed: `get` throws
 * and the resolution stops instead of trusting the RPC.
 */
export function fileEnsPins(file: string): EnsPins {
    const read = (): Record<string, string> => {
        if (!existsSync(file)) return {};
        const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            throw new ContactBookError(`ENS pin file ${file} is not a JSON object`);
        }
        return parsed as Record<string, string>;
    };
    return {
        get: (key) => {
            const value = read()[key];
            return typeof value === "string" ? value : undefined;
        },
        set: (key, address) => {
            const pins = { ...read(), [key]: address };
            const temp = `${file}.${process.pid}.tmp`;
            writeFileSync(temp, `${JSON.stringify(pins, null, 2)}\n`, { mode: 0o600 });
            chmodSync(temp, 0o600);
            renameSync(temp, file);
        },
    };
}

export class ContactBookError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ContactBookError";
    }
}

const ENS_RE = /^(?:[a-z0-9-]+\.)+eth$/i;
const EVM_RE = /^0x[0-9a-fA-F]{40}$/;
const RAILGUN_RE = /^0zk1[02-9ac-hj-np-z]{100,}$/;

export function loadContacts(file: string): Contact[] {
    if (!existsSync(file)) return [];
    let parsed: unknown;
    try {
        parsed = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
        throw new ContactBookError(
            `Contact book is unreadable: ${error instanceof Error ? error.message : String(error)}`,
        );
    }
    if (!Array.isArray(parsed)) throw new ContactBookError("Contact book must be a JSON array");
    return parsed.filter(isContact);
}

export async function resolveRecipient(input: string, options: ResolveOptions): Promise<RecipientResolution> {
    const value = input.trim();
    const chain = `eip155:${options.chainId}`;

    if (options.addressKind === "railgun" && (isAddress(value) || ENS_RE.test(value))) {
        return notFound(value, ["public_address_needs_unshield"]);
    }
    if (options.addressKind === "evm" && RAILGUN_RE.test(value)) {
        return notFound(value, ["railgun_address_needs_shield_or_private_transfer"]);
    }

    if (
        options.allowNames === false &&
        !isAddress(value) &&
        !ENS_RE.test(value) &&
        !(options.allowRailgun !== false && RAILGUN_RE.test(value))
    ) {
        return notFound(value, ["recipient_must_be_address_or_ens"]);
    }

    if (value.toLowerCase().startsWith("contact:")) {
        const id = value.slice("contact:".length);
        const contact = options.contacts.find((entry) => entry.id === id);
        if (contact && onChain(contact, chain) && !kindOk(contact, options.addressKind)) {
            return notFound(value, [wrongKindWarning(options.addressKind!)]);
        }
        if (contact && onChain(contact, chain)) {
            return fromContact(value, contact, "contact_selector", [], options);
        }
        return notFound(value, [contact ? "contact_chain_mismatch" : "contact_selector_not_found"]);
    }

    const nameMatches = options.contacts.filter(
        (entry) => onChain(entry, chain) && kindOk(entry, options.addressKind) && matchesName(entry, value),
    );
    const uniqueNames = uniqueByAddress(nameMatches);
    if (uniqueNames.length === 1) {
        return fromContact(value, uniqueNames[0]!, "contact_name", nameWarnings(uniqueNames[0]!), options);
    }
    if (uniqueNames.length > 1) return ambiguous(value, uniqueNames);

    const aliasMatches = uniqueByAddress(
        options.contacts.filter(
            (entry) =>
                onChain(entry, chain) &&
                kindOk(entry, options.addressKind) &&
                entry.aliases.some((alias) => normalizeLabel(alias) === normalizeLabel(value)),
        ),
    );
    if (aliasMatches.length === 1) {
        return fromContact(value, aliasMatches[0]!, "contact_alias", nameWarnings(aliasMatches[0]!), options);
    }
    if (aliasMatches.length > 1) return ambiguous(value, aliasMatches);

    // The name exists, but only with the other kind of address (e.g. "Alice" is
    // a 0x contact and this is a private send). Never switch silently: ask, and
    // offer contacts of the right kind whose name or alias contains the word.
    if (options.addressKind && !value.toLowerCase().startsWith("contact:")) {
        const otherKind = options.contacts.some(
            (entry) =>
                onChain(entry, chain) &&
                !kindOk(entry, options.addressKind) &&
                (matchesName(entry, value) ||
                    entry.aliases.some((alias) => normalizeLabel(alias) === normalizeLabel(value))),
        );
        if (otherKind) {
            const word = normalizeLabel(value);
            const offers = uniqueByAddress(
                options.contacts.filter(
                    (entry) =>
                        onChain(entry, chain) &&
                        kindOk(entry, options.addressKind) &&
                        word.length > 0 &&
                        [entry.name, ...entry.aliases].some((label) => normalizeLabel(label).includes(word)),
                ),
            );
            return {
                ...ambiguous(value, offers),
                contactName: "Recipient has no address of this kind",
                warnings: [wrongKindWarning(options.addressKind)],
            };
        }
    }

    if (ENS_RE.test(value)) {
        let resolved: string | null = null;
        try {
            resolved = options.resolveEns ? await options.resolveEns(value) : null;
        } catch {
            resolved = null;
        }
        if (resolved && isAddress(resolved)) {
            const address = getAddress(resolved);
            const savedByName = options.contacts.find(
                (entry) => onChain(entry, chain) && normalizeLabel(entry.address) === normalizeLabel(value),
            );
            if (savedByName) {
                return fromContact(value, savedByName, "ens", nameWarnings(savedByName), options);
            }
            const contact = findContactByAddress(options.contacts, address, chain);
            if (contact) {
                return fromContact(value, contact, "ens", nameWarnings(contact), options);
            }
            return rawResolution(value, address, options.contacts, chain, ["ens_unconfirmed"], "ens");
        }
        return notFound(value, ["ens_unresolved"]);
    }

    if (isAddress(value)) {
        const address = getAddress(value);
        const contact = findContactByAddress(options.contacts, address, chain);
        if (contact) {
            return fromContact(value, contact, "raw_address", nameWarnings(contact), options);
        }
        return rawResolution(value, address, options.contacts, chain, []);
    }

    if (RAILGUN_RE.test(value)) {
        if (options.allowRailgun === false) return notFound(value, ["railgun_address_not_valid_here"]);
        return {
            input: value,
            source: "raw_address",
            address: value,
            contactName: "Unknown recipient",
            candidates: [],
            warnings: [],
            requiresWindow: true,
            needsClarification: false,
        };
    }

    return notFound(value, ["no_recipient_match"]);
}

async function fromContact(
    input: string,
    contact: Contact,
    source: ResolutionSource,
    warnings: string[],
    options: ResolveOptions,
): Promise<RecipientResolution> {
    const { resolveEns, ensPins } = options;
    let address = contact.address;
    let ensResolved = false;
    const extra: string[] = [];
    if (ENS_RE.test(address)) {
        if (!resolveEns) return notFound(input, ["contact_ens_unresolved"]);
        try {
            const resolved = await resolveEns(address);
            if (!resolved || !isAddress(resolved)) {
                return notFound(input, ["contact_ens_unresolved"]);
            }
            address = getAddress(resolved);
            ensResolved = true;
        } catch {
            return notFound(input, ["contact_ens_unresolved"]);
        }
        if (ensPins) {
            const key = ensPinKey(contact, `eip155:${options.chainId}`);
            let pinned: string | undefined;
            try {
                pinned = ensPins.get(key);
            } catch {
                return notFound(input, ["ens_pins_unreadable"]);
            }
            if (pinned && pinned.toLowerCase() !== address.toLowerCase()) {
                // Never pay the new address: the RPC may be lying. The user re-saves the contact to accept a change.
                return {
                    ...notFound(input, ["contact_ens_changed", `ens_pinned:${pinned}`, `ens_now:${address}`]),
                    contactName: contact.name,
                };
            }
            if (!pinned) {
                try {
                    ensPins.set(key, address);
                } catch {
                    return notFound(input, ["ens_pins_unreadable"]);
                }
                extra.push("ens_pinned_first_use");
            }
        }
    }
    return {
        input,
        source,
        address: safeChecksum(address),
        contactName: contact.name,
        candidates: [],
        warnings: ensResolved ? [...warnings, "ens_resolved_contact", ...extra] : warnings,
        // The user confirmed the name, but the signed address is resolved fresh.
        // Always show the resolved address before paying, even inside a session.
        requiresWindow: ensResolved,
        needsClarification: false,
    };
}

function rawResolution(
    input: string,
    address: string,
    contacts: Contact[],
    chain: string,
    warnings: string[],
    source: "raw_address" | "ens" = "raw_address",
): RecipientResolution {
    const lookalike = findLookalike(contacts, address, chain);
    const allWarnings = [...warnings];
    if (lookalike) allWarnings.push(`lookalike_of:${lookalike.name}`);
    return {
        input,
        source,
        address,
        contactName: "Unknown recipient",
        candidates: [],
        warnings: allWarnings,
        // A new address, or one that almost matches a saved contact, always gets a
        // human window even inside an auto-approve session.
        requiresWindow: true,
        needsClarification: false,
    };
}

function ambiguous(input: string, contacts: Contact[]): RecipientResolution {
    return {
        input,
        source: "contact_name",
        contactName: "Ambiguous recipient",
        candidates: contacts.map((contact) => ({
            id: contact.id,
            name: contact.name,
            address: contact.address,
        })),
        warnings: ["ambiguous_recipient"],
        requiresWindow: true,
        needsClarification: true,
    };
}

function notFound(input: string, warnings: string[]): RecipientResolution {
    return {
        input,
        source: "none",
        contactName: "Unknown recipient",
        candidates: [],
        warnings,
        requiresWindow: true,
        needsClarification: true,
    };
}

function isRailgunContact(contact: Contact): boolean {
    return RAILGUN_RE.test(contact.address);
}

function kindOk(contact: Contact, kind: ResolveOptions["addressKind"]): boolean {
    if (!kind) return true;
    return kind === "railgun" ? isRailgunContact(contact) : !isRailgunContact(contact);
}

function wrongKindWarning(kind: "evm" | "railgun"): string {
    return kind === "railgun" ? "contact_has_no_0zk_address" : "contact_has_no_0x_address";
}

function matchesName(contact: Contact, value: string): boolean {
    return normalizeLabel(contact.name) === normalizeLabel(value);
}

function uniqueByAddress(contacts: Contact[]): Contact[] {
    const seen = new Set<string>();
    return contacts.filter((contact) => {
        const key = normalizeAddress(contact.address);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

function findContactByAddress(contacts: Contact[], address: string, chain: string): Contact | undefined {
    const key = normalizeAddress(address);
    return contacts.find((contact) => normalizeAddress(contact.address) === key && onChain(contact, chain));
}

function onChain(contact: Contact, chain: string): boolean {
    return contact.chain === chain || contact.chain === "eip155:*";
}

/** Normalized hex Hamming distance ≤ 4 is treated as a lookalike. */
function findLookalike(contacts: Contact[], address: string, chain: string): Contact | undefined {
    const target = address.toLowerCase().replace(/^0x/, "");
    return contacts.find((contact) => {
        if (!onChain(contact, chain)) return false;
        if (!EVM_RE.test(contact.address)) return false;
        const candidate = contact.address.toLowerCase().replace(/^0x/, "");
        if (candidate === target) return false;
        const sameEnds = target.slice(0, 4) === candidate.slice(0, 4) && target.slice(-4) === candidate.slice(-4);
        return sameEnds || hammingHex(target, candidate) <= 4;
    });
}

function hammingHex(a: string, b: string): number {
    if (a.length !== b.length) return Number.POSITIVE_INFINITY;
    let distance = 0;
    for (let index = 0; index < a.length; index += 1) {
        if (a[index] !== b[index]) distance += 1;
    }
    return distance;
}

function nameWarnings(contact: Contact): string[] {
    return hasConfusableCharacters(contact.name) ? ["confusable_name"] : [];
}

/** Cyrillic/Greek, fullwidth, or non-NFKC labels are confusable risks. */
export function hasConfusableCharacters(value: string): boolean {
    if (value.normalize("NFKC") !== value) return true;
    if (/[\u0400-\u04ff\u0370-\u03ff\u1f00-\u1fff]/.test(value)) return true;
    if (/[\uff01-\uff5e]/.test(value)) return true;
    return false;
}

export function normalizeLabel(value: string): string {
    return value.normalize("NFKC").trim().toLowerCase();
}

function normalizeAddress(value: string): string {
    return value.trim().toLowerCase();
}

function safeChecksum(value: string): string {
    try {
        return getAddress(value);
    } catch {
        return value;
    }
}

function isContact(value: unknown): value is Contact {
    if (typeof value !== "object" || value === null) return false;
    const contact = value as Record<string, unknown>;
    return (
        typeof contact.id === "string" &&
        typeof contact.name === "string" &&
        typeof contact.address === "string" &&
        typeof contact.chain === "string" &&
        Array.isArray(contact.aliases) &&
        contact.aliases.every((alias) => typeof alias === "string") &&
        typeof contact.notes === "string" &&
        typeof contact.createdAt === "string" &&
        typeof contact.updatedAt === "string"
    );
}
