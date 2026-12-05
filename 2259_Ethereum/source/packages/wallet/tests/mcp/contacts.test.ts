import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
    fileEnsPins,
    hasConfusableCharacters,
    resolveRecipient,
    type Contact,
    type EnsPins,
} from "../../src/mcp/contacts.ts";

const ALICE = "0x" + "11".repeat(20);
const BOB = "0x" + "22".repeat(20);
const LOOKALIKE = "0x" + "11".repeat(19) + "12";
const UNKNOWN = "0x" + "44".repeat(20);
const CHAIN = "eip155:11155111";

function contact(overrides: Partial<Contact> = {}): Contact {
    return {
        id: "c1",
        name: "Alice",
        address: ALICE,
        chain: CHAIN,
        aliases: ["ali"],
        notes: "",
        createdAt: "2026-11-01T00:00:00.000Z",
        updatedAt: "2026-11-02T00:00:00.000Z",
        ...overrides,
    };
}

test("resolves an exact contact name", async () => {
    const result = await resolveRecipient("Alice", { contacts: [contact()], chainId: 11155111 });
    assert.equal(result.source, "contact_name");
    assert.equal(result.address, ALICE);
    assert.equal(result.requiresWindow, false);
    assert.equal(result.needsClarification, false);
});

test("resolves an alias and a contact selector", async () => {
    const contacts = [contact(), contact({ id: "c2", name: "Bob", address: BOB, aliases: ["bobby"] })];
    const alias = await resolveRecipient("bobby", { contacts, chainId: 11155111 });
    assert.equal(alias.address, BOB);
    assert.equal(alias.source, "contact_alias");

    const selector = await resolveRecipient("contact:c2", { contacts, chainId: 11155111 });
    assert.equal(selector.address, BOB);
    assert.equal(selector.source, "contact_selector");
});

test("two Alices need clarification instead of guessing", async () => {
    const result = await resolveRecipient("Alice", {
        contacts: [contact(), contact({ id: "c2", address: BOB })],
        chainId: 11155111,
    });
    assert.equal(result.needsClarification, true);
    assert.equal(result.candidates.length, 2);
    assert.ok(result.warnings.includes("ambiguous_recipient"));
});

test("saved ENS contacts are resolved before payment", async () => {
    const ensContact = contact({ address: "alice.eth" });
    const resolved = await resolveRecipient("Alice", {
        contacts: [ensContact],
        chainId: 11155111,
        resolveEns: async () => ALICE,
    });
    assert.equal(resolved.address, ALICE);
    assert.equal(resolved.source, "contact_name");
    assert.equal(resolved.requiresWindow, true);
    assert.ok(resolved.warnings.includes("ens_resolved_contact"));

    const unresolved = await resolveRecipient("Alice", {
        contacts: [ensContact],
        chainId: 11155111,
        resolveEns: async () => null,
    });
    assert.equal(unresolved.needsClarification, true);
    assert.ok(unresolved.warnings.includes("contact_ens_unresolved"));

    const direct = await resolveRecipient("alice.eth", {
        contacts: [ensContact],
        chainId: 11155111,
        resolveEns: async () => ALICE,
    });
    assert.equal(direct.source, "ens");
    assert.equal(direct.address, ALICE);
    assert.equal(direct.requiresWindow, true);
    assert.ok(direct.warnings.includes("ens_resolved_contact"));
});

function memoryPins(): EnsPins & { map: Map<string, string> } {
    const map = new Map<string, string>();
    return { map, get: (key) => map.get(key), set: (key, address) => void map.set(key, address) };
}

test("ENS pins: the first resolution is pinned, a different later answer is refused, re-saving re-pins", async () => {
    const pins = memoryPins();
    const saved = contact({ address: "alice.eth" });
    const pay = (answer: string, entry = saved) =>
        resolveRecipient("Alice", {
            contacts: [entry],
            chainId: 11155111,
            resolveEns: async () => answer,
            ensPins: pins,
        });
    const first = await pay(ALICE);
    assert.equal(first.address, ALICE);
    assert.ok(first.warnings.includes("ens_pinned_first_use"));
    const again = await pay(ALICE);
    assert.equal(again.address, ALICE);
    assert.ok(!again.warnings.includes("ens_pinned_first_use"), "pinned once");
    const lied = await pay(UNKNOWN);
    assert.equal(lied.address, undefined);
    assert.equal(lied.needsClarification, true);
    assert.deepEqual(lied.warnings, ["contact_ens_changed", `ens_pinned:${ALICE}`, `ens_now:${UNKNOWN}`]);
    assert.equal(lied.contactName, "Alice");
    // The same lie through the ENS name itself.
    const direct = await resolveRecipient("alice.eth", {
        contacts: [saved],
        chainId: 11155111,
        resolveEns: async () => UNKNOWN,
        ensPins: pins,
    });
    assert.ok(direct.warnings.includes("contact_ens_changed"));
    // The user re-saves the contact (updatedAt changes): the new answer is accepted and pinned.
    const resaved = await pay(UNKNOWN, contact({ address: "alice.eth", updatedAt: "2026-12-04T00:00:00.000Z" }));
    assert.equal(resaved.address, UNKNOWN);
    assert.ok(resaved.warnings.includes("ens_pinned_first_use"));
    // Without a pin store (older callers), behaviour is unchanged.
    const unpinned = await resolveRecipient("Alice", {
        contacts: [saved],
        chainId: 11155111,
        resolveEns: async () => UNKNOWN,
    });
    assert.equal(unpinned.address, UNKNOWN);
});

test("ENS pins on disk: persist across instances at 0600, and an unreadable file fails closed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ens-pins-"));
    try {
        const file = join(dir, "ens-pins.json");
        const saved = contact({ address: "alice.eth" });
        const options = (answer: string) => ({
            contacts: [saved],
            chainId: 11155111,
            resolveEns: async () => answer,
            ensPins: fileEnsPins(file),
        });
        assert.equal((await resolveRecipient("Alice", options(ALICE))).address, ALICE);
        const later = await resolveRecipient("Alice", options(UNKNOWN));
        assert.ok(later.warnings.includes("contact_ens_changed"), "a new process reads the same pin");
        writeFileSync(file, "[not json");
        const broken = await resolveRecipient("Alice", options(ALICE));
        assert.equal(broken.address, undefined);
        assert.deepEqual(broken.warnings, ["ens_pins_unreadable"]);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("a contact on another chain is not treated as confirmed here", async () => {
    const otherChain = await resolveRecipient("Alice", {
        contacts: [contact({ chain: "eip155:1" })],
        chainId: 11155111,
    });
    assert.equal(otherChain.needsClarification, true);

    const selector = await resolveRecipient("contact:c1", {
        contacts: [contact({ chain: "eip155:1" })],
        chainId: 11155111,
    });
    assert.equal(selector.needsClarification, true);
    assert.ok(selector.warnings.includes("contact_chain_mismatch"));
});

test("a raw address outside the contact book always requires a window", async () => {
    const result = await resolveRecipient(UNKNOWN, { contacts: [contact()], chainId: 11155111 });
    assert.equal(result.source, "raw_address");
    assert.equal(result.requiresWindow, true);
    assert.equal(result.needsClarification, false);
});

test("a near-miss address is flagged as a lookalike", async () => {
    const result = await resolveRecipient(LOOKALIKE, { contacts: [contact()], chainId: 11155111 });
    assert.equal(result.source, "raw_address");
    assert.ok(result.warnings.some((warning) => warning.startsWith("lookalike_of:")));
    assert.equal(result.requiresWindow, true);
});

test("a vanity address with the same prefix and suffix is flagged", async () => {
    const vanity = "0x" + "1111" + "22".repeat(16) + "1111";
    const result = await resolveRecipient(vanity, {
        contacts: [contact()],
        chainId: 11155111,
    });
    assert.equal(result.source, "raw_address");
    assert.ok(result.warnings.some((warning) => warning.startsWith("lookalike_of:")));
    assert.equal(result.requiresWindow, true);
});

test("confusable contact names carry a warning", async () => {
    const cyrillicAlice = "Аlice"; // Cyrillic А, not Latin A.
    const result = await resolveRecipient(cyrillicAlice, {
        contacts: [contact({ name: cyrillicAlice })],
        chainId: 11155111,
    });
    assert.ok(result.warnings.includes("confusable_name"));
    assert.equal(hasConfusableCharacters(cyrillicAlice), true);
    assert.equal(hasConfusableCharacters("Alice"), false);
});

test("ENS resolves to an address, never to text records", async () => {
    const confirmed = await resolveRecipient("alice.eth", {
        contacts: [contact()],
        chainId: 11155111,
        resolveEns: async () => ALICE,
    });
    assert.equal(confirmed.source, "ens");
    assert.equal(confirmed.address, ALICE);
    assert.equal("text" in confirmed, false);
    assert.equal("records" in confirmed, false);

    const unconfirmed = await resolveRecipient("alice.eth", {
        contacts: [],
        chainId: 11155111,
        resolveEns: async () => ALICE,
    });
    assert.equal(unconfirmed.source, "ens");
    assert.ok(unconfirmed.warnings.includes("ens_unconfirmed"));
    assert.equal(unconfirmed.requiresWindow, true);
});

test("an unresolved ENS name and an unknown name need clarification", async () => {
    const ens = await resolveRecipient("nobody.eth", {
        contacts: [],
        chainId: 11155111,
        resolveEns: async () => null,
    });
    assert.equal(ens.needsClarification, true);
    assert.ok(ens.warnings.includes("ens_unresolved"));

    const unknown = await resolveRecipient("Mallory", { contacts: [contact()], chainId: 11155111 });
    assert.equal(unknown.needsClarification, true);
    assert.equal(unknown.source, "none");
});

test("0zk recipients not in the contact book still require a window", async () => {
    const address = "0zk1" + "q".repeat(120);
    const result = await resolveRecipient(address, { contacts: [], chainId: 11155111 });
    assert.equal(result.address, address);
    assert.equal(result.requiresWindow, true);
    assert.equal(result.needsClarification, false);
});

test("public payment resolution refuses a 0zk recipient", async () => {
    const result = await resolveRecipient("0zk1" + "q".repeat(120), {
        contacts: [],
        chainId: 11155111,
        allowNames: false,
        allowRailgun: false,
    });
    assert.equal(result.address, undefined);
    assert.ok(result.warnings.includes("recipient_must_be_address_or_ens"));
});

// ---- address kind: public 0x routes vs private 0zk routes ----
const ZK_ALICE = "0zk1" + "q".repeat(120);
const ZK_CAROL = "0zk1" + "p".repeat(120);
const zkAlice = () =>
    contact({ id: "alice-private", name: "Alice Private", address: ZK_ALICE, aliases: ["alice 0zk"] });

test("private sends match only 0zk contacts; public sends match only 0x contacts", async () => {
    const contacts = [contact(), zkAlice()];
    const privateSend = await resolveRecipient("Alice Private", {
        contacts,
        chainId: 11155111,
        addressKind: "railgun",
    });
    assert.equal(privateSend.address, ZK_ALICE);
    assert.equal(privateSend.needsClarification, false);

    const publicSend = await resolveRecipient("Alice", { contacts, chainId: 11155111, addressKind: "evm" });
    assert.equal(publicSend.address, ALICE);

    const zkAlias = await resolveRecipient("alice 0zk", { contacts, chainId: 11155111, addressKind: "evm" });
    assert.equal(zkAlias.address, undefined, "a 0zk alias never resolves for a public send");
    assert.ok(zkAlias.warnings.includes("contact_has_no_0x_address"));
});

test("a private send to a name that only has a 0x asks and offers the 0zk contact", async () => {
    const result = await resolveRecipient("Alice", {
        contacts: [contact(), zkAlice()],
        chainId: 11155111,
        addressKind: "railgun",
    });
    assert.equal(result.address, undefined, "never switches recipient silently");
    assert.equal(result.needsClarification, true);
    assert.ok(result.warnings.includes("contact_has_no_0zk_address"));
    assert.deepEqual(
        result.candidates.map((c) => c.address),
        [ZK_ALICE],
    );
});

test("a private send to a 0x-only name with no 0zk lookalike asks with no offers", async () => {
    const result = await resolveRecipient("Bob", {
        contacts: [contact({ id: "bob", name: "Bob", address: BOB, aliases: [] }), zkAlice()],
        chainId: 11155111,
        addressKind: "railgun",
    });
    assert.equal(result.address, undefined);
    assert.ok(result.warnings.includes("contact_has_no_0zk_address"));
    assert.deepEqual(result.candidates, []);
});

test("raw addresses of the wrong kind are refused with the route to use", async () => {
    const zkForPublic = await resolveRecipient(ZK_CAROL, {
        contacts: [],
        chainId: 11155111,
        allowNames: false,
        allowRailgun: false,
        addressKind: "evm",
    });
    assert.equal(zkForPublic.address, undefined);
    assert.ok(zkForPublic.warnings.includes("railgun_address_needs_shield_or_private_transfer"));

    for (const publicInput of [BOB, "bob.eth"]) {
        const result = await resolveRecipient(publicInput, { contacts: [], chainId: 11155111, addressKind: "railgun" });
        assert.equal(result.address, undefined, publicInput);
        assert.ok(result.warnings.includes("public_address_needs_unshield"), publicInput);
    }
});

test("contact: selectors respect the address kind", async () => {
    const contacts = [contact(), zkAlice()];
    const wrong = await resolveRecipient("contact:c1", { contacts, chainId: 11155111, addressKind: "railgun" });
    assert.equal(wrong.address, undefined);
    assert.ok(wrong.warnings.includes("contact_has_no_0zk_address"));
    const right = await resolveRecipient("contact:alice-private", {
        contacts,
        chainId: 11155111,
        addressKind: "railgun",
    });
    assert.equal(right.address, ZK_ALICE);
});

test("without addressKind, resolution is unchanged (0x and 0zk contacts both match)", async () => {
    const contacts = [contact(), zkAlice()];
    assert.equal((await resolveRecipient("Alice", { contacts, chainId: 11155111 })).address, ALICE);
    assert.equal((await resolveRecipient("Alice Private", { contacts, chainId: 11155111 })).address, ZK_ALICE);
});
