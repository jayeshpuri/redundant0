import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const temp = mkdtempSync(join(tmpdir(), "contactbook-"));
const dbPath = join(temp, "contacts.json");
process.env.CONTACTBOOK_FILE = dbPath;

const { default: contactbook, addContactFlow, editContactFlow, requestPermission } = await import("../src/index.ts");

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
        createdAt: "2026-11-01T00:00:00.000Z",
        updatedAt: "2026-11-02T00:00:00.000Z",
        ...overrides,
    };
}

test("contact book registers its commands", () => {
    const commands = createHarness();
    for (const name of ["permission-test", "contacts"]) {
        assert.ok(commands.has(name), `missing command: ${name}`);
    }
    assert.equal(commands.has("contactbook"), false);
    assert.equal(commands.has("contact-add"), false);
    assert.equal(commands.has("contact-edit"), false);
});

test("add defaults to eip155:* and persists with 0600", async () => {
    writeDb([]);
    const { ctx, notes } = makeCtx({
        inputs: ["Alice", ALICE, "", "", "notes"],
        confirms: [true],
    });

    await addContactFlow(ctx);

    const rows = readDb();
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.chain, "eip155:*");
    assert.equal(statSync(dbPath).mode & 0o777, 0o600);
    assert.ok(notes.some((note) => note.message.includes("Added Alice")));
});

test("duplicate address on the same chain is rejected", async () => {
    writeDb([]);
    const first = makeCtx({
        inputs: ["Alice", ALICE, "eip155:*", "", ""],
        confirms: [true],
    });
    await addContactFlow(first.ctx);
    assert.equal(readDb().length, 1);

    const second = makeCtx({
        inputs: ["Other Alice", ALICE, "eip155:*", "", ""],
        confirms: [true],
    });
    await addContactFlow(second.ctx);
    assert.equal(readDb().length, 1);
    assert.ok(second.notes.some((note) => note.message.includes("Already saved")));
});

test("editing an address updates the saved contact", async () => {
    writeDb([contact()]);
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

    await editContactFlow(ctx);

    const rows = readDb();
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.address, CAROL);
});

test("contactbook manage adds a contact and reopens the picker", async () => {
    writeDb([]);
    const commands = createHarness();
    let pickerCalls = 0;
    const { ctx, getEditor } = makeCtx({
        inputs: ["Zed", ALICE, "", "", ""],
        confirms: [true],
        select: (title, items) => {
            if (title.includes("Choose a recipient")) {
                pickerCalls += 1;
                return pickerCalls === 1 ? "⚙ Manage contacts…" : items.find((item) => item.includes("Zed"));
            }
            if (title === "Manage contacts") return "＋ Add new contact";
            return undefined;
        },
    });

    await commands.get("contacts")!.handler("", ctx);

    const rows = readDb();
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.name, "Zed");
    assert.match(getEditor(), /^contact:/, "the new contact is selected after adding");
});

test("contactbook manage edits a contact and reopens the picker", async () => {
    writeDb([contact()]);
    const commands = createHarness();
    let pickerCalls = 0;
    const { ctx } = makeCtx({
        inputs: ["Alicia"],
        confirms: [true],
        select: (title, items) => {
            if (title.includes("Choose a recipient")) {
                pickerCalls += 1;
                return pickerCalls === 1 ? "⚙ Manage contacts…" : items.find((item) => item.includes("Alicia"));
            }
            if (title === "Manage contacts") return "✎ Edit a contact";
            if (title.includes("Edit which contact")) return items[0];
            if (title.includes("Choose field")) return "Name";
            return undefined;
        },
    });

    await commands.get("contacts")!.handler("", ctx);

    assert.equal(readDb()[0]!.name, "Alicia");
});

test("malformed records are ignored with a warning", async () => {
    writeDb([contact(), { id: "broken" }]);
    const commands = createHarness();
    const { ctx, notes } = makeCtx({
        select: (_title, items) => items[0],
    });
    await commands.get("contacts")!.handler("", ctx);
    assert.ok(notes.some((note) => note.message.includes("1 malformed record kept untouched on disk")));
});

test("notes are sanitized before persistence", async () => {
    writeDb([]);
    const { ctx } = makeCtx({
        inputs: ["Alice", ALICE, "eip155:*", "", "hello\u001b[31mred"],
        confirms: [true],
    });
    await addContactFlow(ctx);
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

/** Render the permission card once (fake TUI) and return its plain text. */
async function renderCard(request: Parameters<typeof requestPermission>[1], width = 110): Promise<string> {
    let text = "";
    await requestPermission(
        {
            mode: "tui",
            hasUI: true,
            ui: {
                custom: async (
                    factory: (
                        tui: unknown,
                        theme: unknown,
                        keys: unknown,
                        done: (v: boolean) => void,
                    ) => { render(w: number): string[] },
                ) => {
                    const component = factory({ requestRender() {}, terminal: { rows: 200 } }, undefined, {}, () => {});
                    text = component.render(width).join("\n");
                    return false;
                },
            },
        },
        request,
    );
    return text;
}

test("approval card: warnings come first even after a long action list, and the card says the model cannot approve", async () => {
    const { detailsFor } = await import("../../wallet/approval-bridge.ts");
    const details = detailsFor({
        kind: "agent_action",
        amount: "0",
        tokenSymbol: "ETH",
        contactName: "Uniswap",
        recipient: "0x" + "ab".repeat(20),
        chainId: 11155111,
        networkName: "Sepolia",
        feeEth: "0.001",
        feeSymbol: "ETH",
        payloadHash: "0x" + "11".repeat(32),
        policyReasons: ["above_auto_approve"],
        warnings: ["honeypot_suspected:MEME"],
        actionTitle: "Swap",
        actionLines: Array.from({ length: 12 }, (_, i) => `Step ${i}: ${"x".repeat(120)}`),
    } as never);
    assert.ok(details.length > 1500, "the details block is long");
    assert.ok(details.startsWith("Warnings: honeypot_suspected:MEME"));
    const card = await renderCard({
        title: "Swap",
        description: "Uniswap",
        details,
        approvalReasons: ["This payment exceeds your auto-approval limit."],
    });
    assert.match(card, /Warning\s+honeypot_suspected:MEME/);
    assert.ok(card.indexOf("honeypot_suspected") < card.indexOf("Step 0"), "the warning is above the action list");
    assert.match(card, /This payment exceeds your auto-approval limit/);
    assert.match(card, /The model cannot approve this/);
    assert.ok(card.split("\n").at(-2)!.includes("Esc to close"), "the approval card puts Esc in its lower-right row");
});

test("approval card: the full destination address and the check-address caveat are shown", async () => {
    const address = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
    const card = await renderCard({
        title: "Confirm token transfer",
        description: "20 USDC to Alice",
        payment: { amount: "20 USDC", recipient: "Alice", address, checkAddress: true },
        details: "Network: Sepolia (eip155:11155111)",
    });
    assert.ok(card.includes(address), card);
    assert.match(card, /Check the destination address before accepting/);
});

// ---------- issue #17: a save never destroys malformed records ----------

test("adding a contact preserves unrelated malformed records on disk (#17)", async () => {
    const broken = { id: "broken", note: "hand-edited, do not delete" };
    writeDb([contact(), broken]);
    const { ctx } = makeCtx({ inputs: ["Bob", BOB, "eip155:*", "", ""], confirms: [true] });
    await addContactFlow(ctx);
    const rows = readDb();
    assert.equal(rows.length, 3, "one valid added, one valid kept, one malformed kept");
    assert.ok(
        rows.some((row) => row.name === "Bob"),
        "the new contact was added",
    );
    const kept = rows.find((row) => row.id === "broken");
    assert.ok(kept, "the malformed record survives the save");
    assert.equal(kept!.note, "hand-edited, do not delete", "kept verbatim");
});

test("editing a contact preserves unrelated malformed records on disk (#17)", async () => {
    const broken = { id: "broken", note: "hand-edited, do not delete" };
    writeDb([contact(), broken]);
    const { ctx } = makeCtx({ inputs: ["Alicia"], confirms: [true] });
    ctx.ui.select = async (title: string, items: string[]) => {
        if (title.includes("Edit which contact")) return items[0];
        if (title.includes("Choose field")) return "Name";
        return undefined;
    };
    await editContactFlow(ctx);
    const rows = readDb();
    assert.equal(rows.length, 2);
    assert.ok(
        rows.some((row) => row.name === "Alicia"),
        "the edit was applied",
    );
    assert.ok(
        rows.some((row) => row.id === "broken"),
        "the malformed record survives the save",
    );
});

// ---------- issue #22: concurrent saves cannot lose an acknowledged addition ----------

test("a concurrent save waits for another process's lock, then persists (#22)", async () => {
    writeDb([]);
    // Simulate another process mid-save: a fresh lock it releases shortly.
    writeFileSync(`${dbPath}.lock`, `${process.pid} holding\n`, { mode: 0o600 });
    setTimeout(() => rmSync(`${dbPath}.lock`, { force: true }), 300);
    const { ctx } = makeCtx({ inputs: ["Alice", ALICE, "eip155:*", "", ""], confirms: [true] });
    await addContactFlow(ctx);
    assert.equal(readDb().length, 1, "the addition persisted after the holder released");
    assert.ok(!existsSync(`${dbPath}.lock`), "our own lock was cleaned up");
});

test("a stuck lock fails the save without touching the file (#22)", async () => {
    writeDb([contact()]);
    process.env.CONTACTBOOK_LOCK_WAIT_MS = "200";
    try {
        writeFileSync(`${dbPath}.lock`, "1 stuck\n", { mode: 0o600 });
        const { ctx, notes } = makeCtx({ inputs: ["Bob", BOB, "eip155:*", "", ""], confirms: [true] });
        await addContactFlow(ctx);
        assert.ok(
            notes.some((note) => note.message.includes("locked by another process")),
            "a clear, honest error",
        );
        assert.equal(readDb().length, 1, "nothing was added and nothing was overwritten");
        assert.ok(existsSync(`${dbPath}.lock`), "the holder's lock is left alone");
    } finally {
        delete process.env.CONTACTBOOK_LOCK_WAIT_MS;
        rmSync(`${dbPath}.lock`, { force: true });
    }
});

test("a stale lock from a crashed holder is stolen and the save proceeds (#22)", async () => {
    writeDb([]);
    const child = spawnSync(process.execPath, ["-e", ""]);
    writeFileSync(`${dbPath}.lock`, `${child.pid} ${Date.now() - 60_000}\n`, { mode: 0o600 });
    const { ctx } = makeCtx({ inputs: ["Alice", ALICE, "eip155:*", "", ""], confirms: [true] });
    await addContactFlow(ctx);
    assert.equal(readDb().length, 1, "the save proceeded after stealing the stale lock");
    assert.ok(!existsSync(`${dbPath}.lock`));
});
