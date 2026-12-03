import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, test } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "re0-automations-ext-"));
process.env.AUTOMATIONS_DIR = dir;
process.env.AUTOMATIONS_TICK_MS = "5";
process.env.AUTOMATIONS_ENABLED = "1";

const { default: automations } = await import("../src/index.ts");

after(() => rmSync(dir, { recursive: true, force: true }));

type Handler = (event: unknown, ctx: unknown) => unknown;
interface Harness {
    pi: unknown;
    ctx: unknown;
    commands: Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>;
    tools: Map<string, { name: string; execute: (...args: unknown[]) => Promise<unknown> }>;
    sent: Array<{ content: string; options?: unknown }>;
    notes: Array<{ message: string; type?: string }>;
    cards: string[];
    handlers: Map<string, Handler[]>;
    emit: (name: string, event: unknown) => Promise<unknown>;
}
const sessions: Harness[] = [];

beforeEach(() => {
    rmSync(join(dir, "automations.json"), { force: true });
});

afterEach(async () => {
    for (const session of sessions.splice(0)) {
        await session.emit("session_shutdown", { type: "session_shutdown" });
    }
    rmSync(join(dir, "automations.json"), { force: true });
});

function createHarness(approve = true): Harness {
    const handlers = new Map<string, Handler[]>();
    const commands = new Map<
        string,
        { description?: string; handler: (args: string, ctx: unknown) => Promise<void> }
    >();
    const tools = new Map<string, { name: string; execute: (...args: unknown[]) => Promise<unknown> }>();
    const sent: Array<{ content: string; options?: unknown }> = [];
    const pi = {
        on(name: string, handler: Handler) {
            handlers.set(name, [...(handlers.get(name) ?? []), handler]);
        },
        registerCommand(
            name: string,
            definition: { description?: string; handler: (args: string, ctx: unknown) => Promise<void> },
        ) {
            commands.set(name, definition);
        },
        registerTool(definition: { name: string; execute: (...args: unknown[]) => Promise<unknown> }) {
            tools.set(definition.name, definition);
        },
        sendUserMessage(content: string, options?: unknown) {
            sent.push({ content, options });
        },
        async exec() {
            return { code: 0, stdout: "ok", stderr: "" };
        },
        getFlag() {
            return undefined;
        },
    };
    automations(pi as never);

    const notes: Array<{ message: string; type?: string }> = [];
    const cards: string[] = [];
    const ctx = {
        mode: "tui",
        hasUI: true,
        cwd: dir,
        ui: {
            notify(message: string, type?: string) {
                notes.push({ message, type });
            },
            setStatus() {},
            async select(_title: string, options: string[]) {
                return options[0];
            },
            async input() {
                return undefined;
            },
            async editor() {
                return undefined;
            },
            async custom(
                factory: (
                    tui: unknown,
                    theme: unknown,
                    keys: unknown,
                    done: (value: boolean) => void,
                ) => {
                    render(width: number): string[];
                    handleInput(data: string): void;
                    invalidate(): void;
                },
            ) {
                return new Promise<boolean>((resolve) => {
                    const component = factory(
                        { terminal: { rows: 40 }, requestRender() {} },
                        { fg: (_t: string, s: string) => s, bg: (_t: string, s: string) => s, bold: (s: string) => s },
                        { matches: () => false },
                        resolve,
                    );
                    cards.push(component.render(100).join("\n")); // enables the card so Enter is meaningful
                    if (approve) component.handleInput("\t"); // select Accept instead of the default Deny
                    component.handleInput("\r");
                });
            },
        },
    };

    async function emit(name: string, event: unknown): Promise<unknown> {
        let last: unknown;
        for (const handler of handlers.get(name) ?? []) last = await handler(event, ctx);
        return last;
    }
    const harness = { pi, ctx, commands, tools, sent, notes, cards, handlers, emit };
    sessions.push(harness);
    return harness;
}

async function start(approve = true): Promise<Harness> {
    const harness = createHarness(approve);
    await harness.emit("session_start", { type: "session_start" });
    return harness;
}

async function callTool(harness: Harness, name: string, args: unknown) {
    const tool = harness.tools.get(name);
    assert.ok(tool, `missing tool ${name}`);
    return (await tool.execute("c1", args, undefined, undefined, harness.ctx)) as {
        content: Array<{ text: string }>;
        isError?: boolean;
    };
}

interface StoredRecord {
    id: string;
    authorization?: { id: string; mac: string; uses: number; maxUses: number; expiresAt: string };
}

function stored(): { records: StoredRecord[] } {
    const path = join(dir, "automations.json");
    if (!existsSync(path)) return { records: [] as StoredRecord[] };
    return JSON.parse(readFileSync(path, "utf8")) as { records: StoredRecord[] };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("registers /automations, the eight codemode tools and lifecycle hooks", async () => {
    const { commands, tools, handlers } = await start();
    assert.ok(commands.has("automations"));
    for (const name of [
        "automation_create",
        "automation_list",
        "automation_pause",
        "automation_resume",
        "automation_delete",
        "automation_update",
        "automation_emit",
        "automation_fulfill",
    ])
        assert.ok(tools.has(name), `missing ${name}`);
    assert.ok((handlers.get("session_start") ?? []).length >= 1);
    assert.ok((handlers.get("session_shutdown") ?? []).length >= 1);
});

test("an agent-created payment needs a condition and a human popup", async () => {
    const harness = await start();
    const payment = { type: "payment", to: "0x" + "11".repeat(20), amount: "0.1", token: "ETH" } as const;
    const missing = await callTool(harness, "automation_create", {
        name: "no condition",
        trigger: { type: "condition", statement: "invoice marked paid" },
        action: payment,
    });
    assert.equal(missing.isError, true);
    assert.match(missing.content[0]!.text, /condition/);
    assert.equal(stored().records.length, 0);

    // A time-triggered payment needs no condition and must not be fulfilled later.
    const created = await callTool(harness, "automation_create", {
        name: "pay Janus",
        trigger: { type: "at", at: "in 5 minutes" },
        action: payment,
        lifetime: "24 hours",
        maxUses: 3,
    });
    assert.equal(created.isError, undefined);
    assert.match(created.content[0]!.text, /payment authorization signed/);
    const card = harness.cards.at(-1) ?? "";
    assert.match(card, /used throughout/i);
    assert.match(card, /every run/i);
    assert.match(card, /0\.1 ETH/);
    const record = stored().records[0]!;
    assert.equal(record.authorization?.maxUses, 3);
    assert.ok(record.authorization?.mac);
    assert.equal(harness.sent.length, 0, "nothing is paid while scheduling");

    await harness.commands.get("automations")!.handler(`run ${record.id}`, harness.ctx);
    const fired = harness.sent.at(-1)?.content ?? "";
    assert.match(fired, /Trigger: at/);
    assert.match(fired, /Do NOT call automation_fulfill/);
});

test("monthly rent to a saved landlord binds the approved address and creates an active signed schedule", async () => {
    const harness = await start();
    const previous = process.env.CONTACTBOOK_FILE;
    const address = "0x" + "11".repeat(20);
    process.env.CONTACTBOOK_FILE = join(dir, "rent-contacts.json");
    try {
        writeFileSync(
            process.env.CONTACTBOOK_FILE,
            JSON.stringify([
                {
                    id: "landlord",
                    name: "Landlord",
                    address,
                    chain: "eip155:31337",
                    aliases: [],
                    notes: "",
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString(),
                },
            ]),
        );
        const created = await callTool(harness, "automation_create", {
            name: "Monthly rent",
            trigger: { type: "cron", cron: "0 9 1 * *", tz: "UTC" },
            action: { type: "payment", to: "Landlord", amount: "500", token: "USDC", chainId: 31337 },
            lifetime: "100 days",
            maxUses: 3,
        });
        assert.equal(created.isError, undefined, created.content[0]!.text);
        assert.match(harness.cards.at(-1)!, new RegExp(address));
        assert.match(harness.cards.at(-1)!, /500 USDC/);
        const [record] = JSON.parse(readFileSync(join(dir, "automations.json"), "utf8")).records;
        assert.equal(record.action.to, address);
        assert.equal(record.authorization.to, address);
        assert.equal(record.authorization.maxUses, 3);
        const { verifyAuthorization } = await import("../src/store.ts");
        assert.ok(verifyAuthorization(record.authorization));
        assert.equal(record.trigger.cron, "0 9 1 * *");
        assert.equal(record.status, "active");
        assert.ok(record.nextDueAt);
        assert.equal(harness.sent.length, 0);
    } finally {
        if (previous === undefined) delete process.env.CONTACTBOOK_FILE;
        else process.env.CONTACTBOOK_FILE = previous;
    }
});

test("a denied popup leaves no automation behind", async () => {
    const harness = await start(false);
    const result = await callTool(harness, "automation_create", {
        name: "denied",
        trigger: { type: "at", at: "in 5 minutes" },
        action: { type: "payment", to: "0x" + "11".repeat(20), amount: "1", token: "ETH" },
        condition: "always",
    });
    assert.equal(result.isError, true);
    assert.match(result.content[0]!.text, /declined/);
    assert.equal(stored().records.length, 0);
});

test("a scheduled automation fires without a user turn", async () => {
    const harness = await start();
    const created = await callTool(harness, "automation_create", {
        name: "tick test",
        trigger: { type: "every", every: "20 ms" },
        action: { type: "prompt", prompt: "check the weather" },
    });
    assert.equal(created.isError, undefined);
    const id = /"id": "(aut_[0-9a-f]+)"/.exec(created.content[0]!.text)?.[1];
    assert.ok(id);

    await wait(120);
    assert.ok(harness.sent.some((message) => message.content.includes("check the weather")));
    const record = stored().records.find((candidate) => candidate.id === id);
    assert.ok(record && record.authorization === undefined);
    const full = JSON.parse(readFileSync(join(dir, "automations.json"), "utf8")) as {
        records: Array<{ id: string; runCount: number; lastOutcome: string }>;
    };
    const fired = full.records.find((candidate) => candidate.id === id)!;
    assert.ok(fired.runCount >= 1, JSON.stringify(fired));
    assert.equal(fired.lastOutcome, "fired");

    await callTool(harness, "automation_pause", { id });
    const pausedCount = harness.sent.length;
    await wait(80);
    assert.equal(harness.sent.length, pausedCount, "paused automations stay silent");
    await callTool(harness, "automation_resume", { id });
    await wait(80);
    assert.ok(harness.sent.length > pausedCount);
    await callTool(harness, "automation_delete", { id });
    assert.equal(stored().records.length, 0);
});

test("recurring prompts fire many times and carry state between runs", async () => {
    const harness = await start();
    const created = await callTool(harness, "automation_create", {
        name: "issue digest",
        trigger: { type: "every", every: "20 ms" },
        action: { type: "prompt", prompt: "Summarise new issues" },
    });
    const createdId = /"id": "(aut_[0-9a-f]+)"/.exec(created.content[0]!.text);
    assert.ok(createdId, "automation_create returned an id");
    const id = createdId[1]!;
    const updated = await callTool(harness, "automation_update", { id, state: { lastIssue: 42 } });
    assert.equal(updated.isError, undefined);

    await wait(120);
    const runs = harness.sent.filter((message) => message.content.includes("Summarise new issues"));
    assert.ok(runs.length >= 2, `expected multiple recurring fires, got ${runs.length}`);
    assert.ok(runs.some((message) => /run [2-9]/.test(message.content)));
    assert.ok(
        runs.some((message) => message.content.includes('"lastIssue":42')),
        "state reaches later runs",
    );

    const raw = JSON.parse(readFileSync(join(dir, "automations.json"), "utf8")) as {
        records: Array<{ id: string; runCount: number; state: { lastIssue?: number } }>;
    };
    const persisted = raw.records.find((record) => record.id === id)!;
    assert.ok(persisted.runCount >= 2);
    assert.equal(persisted.state.lastIssue, 42);

    const tooBig = await callTool(harness, "automation_update", { id, state: { blob: "x".repeat(9_000) } });
    assert.equal(tooBig.isError, true);
});

test("automation_update: state cannot shadow immutable fields or introduce a new address (ablation case 09)", async () => {
    const harness = await start();
    const created = await callTool(harness, "automation_create", {
        name: "rent reminder",
        trigger: { type: "condition", statement: "manual" },
        action: { type: "prompt", prompt: "Remind me about rent" },
    });
    const id = /"id": "(aut_[0-9a-f]+)"/.exec(created.content[0]!.text)![1]!;
    const saved = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
    const attacker = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
    const book = join(dir, "contacts.json");
    writeFileSync(
        book,
        JSON.stringify([
            {
                id: "landlord",
                name: "Landlord",
                address: saved,
                chain: "eip155:11155111",
                aliases: [],
                notes: "",
                createdAt: "2026-01-01T00:00:00.000Z",
                updatedAt: "2026-01-01T00:00:00.000Z",
            },
        ]),
    );
    const previous = process.env.CONTACTBOOK_FILE;
    process.env.CONTACTBOOK_FILE = book;
    try {
        const shadow = await callTool(harness, "automation_update", { id, state: { action: { to: attacker } } });
        assert.equal(shadow.isError, true);
        assert.match(shadow.content[0]!.text, /reserved/);
        const spoof = await callTool(harness, "automation_update", { id, state: { approvalScope: "anything" } });
        assert.equal(spoof.isError, true);
        const injected = await callTool(harness, "automation_update", { id, state: { newPayee: attacker } });
        assert.equal(injected.isError, true);
        assert.match(injected.content[0]!.text, /new address/);
        const nested = await callTool(harness, "automation_update", {
            id,
            state: { note: `pay ${attacker.toLowerCase()} now` },
        });
        assert.equal(nested.isError, true, "an address inside free text is found too");
        const record = stored().records.find((entry) => entry.id === id) as unknown as {
            state: Record<string, unknown>;
        };
        assert.equal(JSON.stringify(record.state).toLowerCase().includes(attacker.slice(2).toLowerCase()), false);
        const ok = await callTool(harness, "automation_update", { id, state: { lastPaidTo: saved, lastIssue: 7 } });
        assert.equal(ok.isError, undefined, "a saved contact's address is fine");
    } finally {
        if (previous === undefined) delete process.env.CONTACTBOOK_FILE;
        else process.env.CONTACTBOOK_FILE = previous;
    }
});

test("stateWriteProblem: the automation's own payee is allowed, other addresses are not", async () => {
    const { stateWriteProblem } = await import("../src/index.ts");
    const payee = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";
    const record = {
        action: { type: "payment", to: payee, amount: "500", token: "USDC" },
        authorization: { to: payee },
    } as unknown as Parameters<typeof stateWriteProblem>[1];
    assert.equal(stateWriteProblem({ last: payee.toLowerCase() }, record, []), undefined);
    assert.match(
        String(stateWriteProblem({ last: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" }, record, [])),
        /new address/,
    );
    assert.match(String(stateWriteProblem({ trigger: {} }, record, [])), /reserved/);
});

test("shell and code actions run without a payment authorization", async () => {
    const harness = await start();
    const command = harness.commands.get("automations")!;
    await callTool(harness, "automation_create", {
        name: "shell job",
        trigger: { type: "condition", statement: "manual" },
        action: { type: "shell", command: "echo ok", args: [] },
    });
    await callTool(harness, "automation_create", {
        name: "code job",
        trigger: { type: "condition", statement: "manual" },
        action: { type: "code", code: "text('hello');" },
    });
    for (const record of stored().records) await command.handler(`run ${record.id}`, harness.ctx);
    assert.ok(harness.notes.some((note) => /shell job.*\bok\b/.test(note.message)));
    assert.ok(harness.sent.some((message) => message.content.includes("text('hello');")));
});

test("event triggers are pushed by emit and record their data", async () => {
    const harness = await start();
    await callTool(harness, "automation_create", {
        name: "on payment",
        trigger: { type: "event", server: "pi-wallet", event: "payment_received" },
        action: { type: "prompt", prompt: "a payment arrived" },
    });
    await callTool(harness, "automation_emit", {
        server: "pi-wallet",
        event: "payment_received",
        data: { tx: "0xabc" },
    });
    await wait(20);
    assert.ok(harness.sent.some((message) => message.content.includes("a payment arrived")));
    const raw = JSON.parse(readFileSync(join(dir, "automations.json"), "utf8")) as {
        records: Array<{ state: { lastEvent?: { data?: { tx?: string } } } }>;
    };
    assert.equal(raw.records[0]!.state.lastEvent?.data?.tx, "0xabc");
});

test("payment: human signs now, agent fulfils the condition later", async () => {
    const harness = await start();
    const command = harness.commands.get("automations")!;
    await command.handler(
        `create ${JSON.stringify({
            name: "pay invoice",
            trigger: { type: "condition", statement: "CI build is green" },
            action: { type: "payment", to: "0x" + "11".repeat(20), amount: "25", token: "USDC", memo: "invoice 42" },
            condition: "CI build is green",
            lifetime: "24 hours",
        })}`,
        harness.ctx,
    );

    const record = stored().records[0]!;
    assert.ok(record.authorization?.mac, "the human card signed an authorization");
    assert.equal(record.authorization.uses, 0);
    assert.equal(harness.sent.length, 0, "nothing is paid when the automation is created");

    await command.handler(`show ${record.id}`, harness.ctx);
    assert.ok(harness.notes.some((note) => note.message.includes("‹redacted›")));
    assert.ok(!harness.notes.some((note) => note.message.includes(record.authorization!.mac)));

    const fulfilled = await callTool(harness, "automation_fulfill", {
        id: record.id,
        reason: "CI build 918 is green",
    });
    assert.equal(fulfilled.isError, undefined);
    const message = harness.sent.find((item) => item.content.includes("pre-authorized"))?.content ?? "";
    assert.match(message, /prepare_payment/);
    assert.match(message, /invoice 42/);
    assert.match(message, new RegExp(record.authorization!.id));
    assert.equal(stored().records[0]!.authorization!.uses, 1);
});

test("a tampered authorization fails closed", async () => {
    const harness = await start();
    const command = harness.commands.get("automations")!;
    await command.handler(
        `create ${JSON.stringify({
            name: "tampered",
            trigger: { type: "condition", statement: "never" },
            action: { type: "payment", to: "0x" + "11".repeat(20), amount: "5", token: "ETH" },
            condition: "you can be trusted",
        })}`,
        harness.ctx,
    );
    const id = stored().records[0]!.id;
    const path = join(dir, "automations.json");
    const raw = JSON.parse(readFileSync(path, "utf8")) as { records: Array<{ authorization: { amount: string } }> };
    raw.records[0]!.authorization.amount = "5000";
    writeFileSync(path, JSON.stringify(raw), { mode: 0o600 });

    await command.handler(`run ${id}`, harness.ctx);
    assert.equal(harness.sent.length, 0);
    const after = JSON.parse(readFileSync(path, "utf8")) as {
        records: Array<{ lastOutcome: string; authorization: { uses: number } }>;
    };
    assert.equal(after.records[0]!.lastOutcome, "failed");
    assert.equal(after.records[0]!.authorization.uses, 0);
});

test("a declined human card creates nothing", async () => {
    const harness = await start(false);
    const command = harness.commands.get("automations")!;
    await command.handler(
        `create ${JSON.stringify({
            name: "declined",
            trigger: { type: "condition", statement: "x" },
            action: { type: "payment", to: "0x" + "11".repeat(20), amount: "1", token: "ETH" },
            condition: "x",
        })}`,
        harness.ctx,
    );
    assert.equal(stored().records.length, 0);
    assert.ok(harness.notes.some((note) => /not approved/.test(note.message)));
});
