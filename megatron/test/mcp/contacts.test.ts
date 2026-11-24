import assert from "node:assert/strict";
import { test } from "node:test";

import {
  hasConfusableCharacters,
  resolveRecipient,
  type Contact,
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
    verification: "user_confirmed",
    verifiedAt: "2026-11-02T00:00:00.000Z",
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-02T00:00:00.000Z",
    ...overrides,
  };
}

test("resolves an exact contact name", async () => {
  const result = await resolveRecipient("Alice", { contacts: [contact()], chainId: 11155111 });
  assert.equal(result.source, "contact_name");
  assert.equal(result.address, ALICE);
  assert.equal(result.verification, "user_confirmed");
  assert.equal(result.requiresWindow, false);
  assert.equal(result.needsClarification, false);
});

test("resolves an alias and a contact selector", async () => {
  const contacts = [contact(), contact({ id: "c2", name: "Bob", address: BOB, aliases: ["bobby"], verification: "unverified" })];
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
  assert.equal(resolved.verification, "user_confirmed");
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
  assert.equal(direct.verification, "user_confirmed");
  assert.equal(direct.requiresWindow, true);
  assert.ok(direct.warnings.includes("ens_resolved_contact"));
});

test("a contact on another chain is not treated as confirmed here", async () => {
  const otherChain = await resolveRecipient("Alice", {
    contacts: [contact({ chain: "eip155:1" })],
    chainId: 11155111,
  });
  assert.equal(otherChain.needsClarification, true);
  assert.equal(otherChain.verification, "unverified");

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
  assert.equal(result.verification, "unverified");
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
  assert.equal(result.verification, "user_confirmed");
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

test("0zk recipients pass through as unverified and require a window", async () => {
  const address = "0zk1" + "q".repeat(120);
  const result = await resolveRecipient(address, { contacts: [], chainId: 11155111 });
  assert.equal(result.address, address);
  assert.equal(result.verification, "unverified");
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
