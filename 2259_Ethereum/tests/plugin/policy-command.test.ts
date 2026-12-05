/** /policy edit: nested TUI editor with one confirmation and an automatic re-sign. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { parseEther } from "ethers";

const home = mkdtempSync(join(tmpdir(), "policy-command-"));
process.env.HOME = home;
for (const name of ["WALLET_DIR", "WALLET_POLICY_FILE", "WALLET_POLICY_KEY_FILE", "WALLET_APPROVAL_BRIDGE"]) {
    delete process.env[name];
}

const { default: policyCommand } = await import("../../source/policy-command.ts");
const { __policyEditorTest } = await import("../../source/policy-editor.ts");
const { loadConfig } = await import("../../source/packages/wallet/src/mcp/config.ts");
const { initPolicy, loadPolicy } = await import("../../source/packages/wallet/src/mcp/policy.ts");

after(() => rmSync(home, { recursive: true, force: true }));

type Handler = (args: string, ctx: unknown) => Promise<void>;

function createCommand() {
    let handler: Handler | undefined;
    const pi = {
        registerCommand(name: string, options: { handler: Handler }) {
            if (name === "policy") handler = options.handler;
        },
    };
    policyCommand(pi as never);
    return { run: (args: string, ctx: unknown) => handler!(args, ctx) };
}

interface Card {
    render(width: number): string[];
    handleInput(data: string): void;
}

interface FakeCtxOptions {
    /** Index chosen in each nested menu, in the order the menus open. */
    menuChoices?: number[];
    /** Answers to the value-entry dialogs, in order. */
    answers?: string[];
    allow?: boolean;
}

function createCtx(options: FakeCtxOptions = {}) {
    const notes: string[] = [];
    const menus: string[] = [];
    const cards: string[] = [];
    let menuIndex = 0;
    let answerIndex = 0;
    const ctx = {
        mode: "tui",
        hasUI: true,
        ui: {
            notify: (message: string, type?: string) => notes.push(`${type ?? "info"}: ${message}`),
            input: async (_title: string, _placeholder?: string) => options.answers?.[answerIndex++],
            custom: async (
                factory: (
                    tui: unknown,
                    theme: unknown,
                    keybindings: unknown,
                    done: (value: number | undefined) => void,
                ) => Card,
            ) => {
                let answer: number | undefined;
                const tui = { terminal: { rows: 40 }, requestRender() {} };
                const keybindings = {
                    matches: (data: string, key: string) =>
                        (data === "down" && key === "tui.select.down") ||
                        (data === "up" && key === "tui.select.up") ||
                        (data === "confirm" && key === "tui.select.confirm") ||
                        (data === "cancel" && key === "tui.select.cancel"),
                };
                const card = factory(tui, {}, keybindings, (value) => {
                    answer = value;
                });
                const text = card.render(100).join("\n");
                if (/\bDeny\b/.test(text) && /\bAccept\b/.test(text)) {
                    cards.push(text);
                    if (options.allow === false) card.handleInput("\x1b");
                    else {
                        card.handleInput("\t");
                        card.handleInput("\r");
                    }
                    return answer;
                }
                menus.push(text);
                const choice = options.menuChoices?.[menuIndex++];
                if (choice === undefined) card.handleInput("cancel");
                else {
                    for (let i = 0; i < choice; i += 1) card.handleInput("down");
                    card.handleInput("confirm");
                }
                return answer;
            },
        },
    };
    return { ctx, notes, menus, cards };
}

function freshPolicy() {
    const config = loadConfig();
    initPolicy(config, { force: true, policy: { perTxCapWei: "1000" } });
    return config;
}

test("nested menus edit an ETH cap and the signed policy is re-signed on approval", async () => {
    const config = freshPolicy();
    const before = loadPolicy(config);
    const { run } = createCommand();
    // root: Limits → Per-tx cap → Back → Done
    const ui = createCtx({ menuChoices: [0, 0, 4, 6], answers: ["0.2"] });

    await run("edit", ui.ctx);

    assert.equal(ui.menus.length, 4, "each level is a separate menu");
    assert.match(ui.menus[0]!, /Limits ·/);
    assert.match(ui.menus[1]!, /Per-tx cap:/);
    assert.equal(ui.cards.length, 1, "one human confirmation");
    assert.equal(loadPolicy(config).policy.perTxCapWei, parseEther("0.2").toString());
    assert.notEqual(loadPolicy(config).hash, before.hash);
    assert.ok(
        ui.notes.some((note) => /saved and signed/.test(note)),
        ui.notes.join("\n"),
    );
});

test("cancelling from the root menu leaves the signed policy untouched", async () => {
    const config = freshPolicy();
    const before = loadPolicy(config);
    const { run } = createCommand();
    const ui = createCtx({ menuChoices: [7] });

    await run("edit", ui.ctx);

    assert.equal(ui.cards.length, 0);
    assert.equal(loadPolicy(config).hash, before.hash);
    assert.ok(ui.notes.some((note) => /edit cancelled/.test(note)));
});

test("denying the final card leaves the edited values unsigned", async () => {
    const config = freshPolicy();
    const before = loadPolicy(config);
    const { run } = createCommand();
    const ui = createCtx({ menuChoices: [0, 0, 4, 6], answers: ["3"], allow: false });

    await run("edit", ui.ctx);

    assert.equal(ui.cards.length, 1);
    assert.equal(loadPolicy(config).hash, before.hash);
    assert.ok(ui.notes.some((note) => /Policy unchanged/.test(note)));
});

test("a chain can be added from the nested menu and is signed", async () => {
    const config = freshPolicy();
    const { run } = createCommand();
    // root: Chains → Add a known chain → first available → Back → Done
    const ui = createCtx({ menuChoices: [1, 1, 0, 3, 6] });

    await run("edit", ui.ctx);

    const chains = loadPolicy(config).policy.chains;
    assert.deepEqual(
        chains.sort((a, b) => a - b),
        [84532, 11155111].sort((a, b) => a - b),
    );
    assert.equal(ui.cards.length, 1);
});

test("value parsers accept ETH and exact wei, and reject nonsense", () => {
    assert.deepEqual(__policyEditorTest.parseEthCap("0.2"), { ok: true, value: parseEther("0.2").toString() });
    assert.deepEqual(__policyEditorTest.parseEthCap("500wei"), { ok: true, value: "500" });
    assert.equal(__policyEditorTest.parseEthCap("lots").ok, false);
    assert.deepEqual(__policyEditorTest.parseTokenCap("20", 6), { ok: true, value: "20000000" });
    assert.deepEqual(__policyEditorTest.parseTokenCap("7base", 6), { ok: true, value: "7" });
});
