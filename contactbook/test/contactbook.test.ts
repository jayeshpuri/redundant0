import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const temp = mkdtempSync(join(tmpdir(), "contactbook-"));
const dbPath = join(temp, "contacts.json");
process.env.CONTACTBOOK_FILE = dbPath;

const { default: contactbook, normalizeVerification, requestPermission } = await import("../src/index.ts");

test("verification parsing accepts canonical and legacy spellings", () => {
  assert.equal(normalizeVerification("user_confirmed"), "user_confirmed");
  assert.equal(normalizeVerification("user-confirmed"), "user_confirmed");
  assert.equal(normalizeVerification("User Confirmed"), "user_confirmed");
  assert.equal(normalizeVerification("unverified"), "unverified");
  assert.equal(normalizeVerification("anything"), "unverified");
});

after(() => {
  delete process.env.CONTACTBOOK_FILE;
  rmSync(temp, { recursive: true, force: true });
});

const ALICE = "0x" + "11".repeat(20);
const BOB = "0x" + "22".repeat(20);
const CAROL = "0x" + "33".repeat(20);

interface CtxOptions {
  inputs?: string[];
  confirms?: boolean[];
  select?: (title: string, options: string[]) => string | undefined;
}

function createHarness() {
  const commands = new Map<string, { handler: (args: string, ctx: any) => Promise<void> }>();
  const pi = {
    registerCommand(name: string, definition: { handler: (args: string, ctx: any) => Promise<void> }) {
      commands.set(name, definition);
    },
    registerTool() {},
    registerFlag() {},
    registerShortcut() {},
    on() {},
    getFlag() {
      return false;
    },
  };
  contactbook(pi as never);
  return commands;
}

function makeCtx(options: CtxOptions = {}) {
  const notes: Array<{ message: string; type?: string }> = [];
  const inputs = [...(options.inputs ?? [])];
  const confirms = [...(options.confirms ?? [])];
  let editor = "";
  const ctx = {
    hasUI: true,
    mode: "tui",
    ui: {
      notify(message: string, type?: string) {
        notes.push({ message, type });
      },
      async input() {
        return inputs.shift();
      },
      async confirm() {
        return confirms.shift() ?? true;
      },
      async select(title: string, items: string[]) {
        return options.select ? options.select(title, items) : items[0];
      },
      getEditorText() {
        return editor;
      },
      setEditorText(value: string) {
        editor = value;
      },
      async custom() {
        return false;
      },
    },
  };
  return { ctx, notes, getEditor: () => editor };
}

function writeDb(contacts: unknown[]): void {
  writeFileSync(dbPath, `${JSON.stringify(contacts, null, 2)}\n`, { mode: 0o600 });
}

function readDb(): Array<Record<string, unknown>> {
  return JSON.parse(readFileSync(dbPath, "utf8")) as Array<Record<string, unknown>>;
}

function contact(overrides: Record<string, unknown> = {}) {
  return {
    id: "c1",
    name: "Alice",
    address: ALICE,
    chain: "eip155:*",
    aliases: [],
    notes: "",
    verification: "user_confirmed",
    verifiedAt: "2026-11-02T00:00:00.000Z",
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-02T00:00:00.000Z",
    ...overrides,
  };
}

test("contact book registers its commands", () => {
  const commands = createHarness();
  for (const name of [
    "permission-test",
    "contactbook",
    "contact-add",
    "contact-edit",
    "contact-verify",
  ]) {
    assert.ok(commands.has(name), `missing command: ${name}`);
  }
});

test("add defaults to eip155:* and persists with 0600", async () => {
  writeDb([]);
  const commands = createHarness();
  const { ctx, notes } = makeCtx({
    inputs: ["Alice", ALICE, "", "", "notes"],
    confirms: [true],
  });

  await commands.get("contact-add")!.handler("", ctx);

  const rows = readDb();
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.chain, "eip155:*");
  assert.equal(rows[0]!.verification, "unverified");
  assert.equal(statSync(dbPath).mode & 0o777, 0o600);
  assert.ok(notes.some((note) => note.message.includes("Added Alice")));
});

test("duplicate address on the same chain is rejected", async () => {
  writeDb([]);
  const commands = createHarness();
  const first = makeCtx({
    inputs: ["Alice", ALICE, "eip155:*", "", ""],
    confirms: [true],
  });
  await commands.get("contact-add")!.handler("", first.ctx);
  assert.equal(readDb().length, 1);

  const second = makeCtx({
    inputs: ["Other Alice", ALICE, "eip155:*", "", ""],
    confirms: [true],
  });
  await commands.get("contact-add")!.handler("", second.ctx);
  assert.equal(readDb().length, 1);
  assert.ok(second.notes.some((note) => note.message.includes("Already saved")));
});

test("editing an address resets verification to unverified", async () => {
  writeDb([contact()]);
  const commands = createHarness();
  const { ctx } = makeCtx({
    inputs: [CAROL],
    confirms: [true],
    select: (title) => {
      if (title.includes("Edit which contact")) return undefined;
      if (title.includes("Choose field")) return "Address";
      return undefined;
    },
  });
  // chooseContact needs the first option; implement title-specific selection.
  ctx.ui.select = async (title: string, items: string[]) => {
    if (title.includes("Edit which contact")) return items[0];
    if (title.includes("Choose field")) return "Address";
    return undefined;
  };

  await commands.get("contact-edit")!.handler("", ctx);

  const rows = readDb();
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.address, CAROL);
  assert.equal(rows[0]!.verification, "unverified");
  assert.equal(rows[0]!.verifiedAt, null);
});

test("malformed records are ignored with a warning", async () => {
  writeDb([contact(), { id: "broken" }]);
  const commands = createHarness();
  const { ctx, notes } = makeCtx({
    select: (_title, items) => items[0],
  });
  await commands.get("contactbook")!.handler("", ctx);
  assert.ok(notes.some((note) => note.message.includes("ignored 1 malformed record")));
});

test("notes are sanitized before persistence", async () => {
  writeDb([]);
  const commands = createHarness();
  const { ctx } = makeCtx({
    inputs: ["Alice", ALICE, "eip155:*", "", "hello\u001b[31mred"],
    confirms: [true],
  });
  await commands.get("contact-add")!.handler("", ctx);
  const rows = readDb();
  assert.equal(rows[0]!.notes, "hello [31mred");
});

test("requestPermission fails closed without a TUI", async () => {
  const allowed = await requestPermission(
    { mode: "rpc", hasUI: false },
    { title: "Test", description: "Should not prompt" },
  );
  assert.equal(allowed, false);
});
