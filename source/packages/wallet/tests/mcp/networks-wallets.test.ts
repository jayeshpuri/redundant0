/**
 * /networks and /wallets: the pickers, the fail-closed approvals around
 * switching, and the account store edits they drive - all offline, with a
 * scripted TUI. The real payment-path behavior they reuse (requestPermission
 * modal, account store) is covered by its own suites.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { default as networksWalletsCommands } from "../../networks-wallets-commands.ts";
import { askMaskedInput, askPassword } from "../../password-prompt.ts";
import { DEFAULT_SEPOLIA_RPC_URL } from "../../src/chains.ts";
import { AccountStore, accountPaths } from "../../src/mcp/agent/accounts.ts";
import { loadConfig } from "../../src/mcp/config.ts";

const temp = mkdtempSync(join(tmpdir(), "networks-wallets-"));
const saved = { ...process.env } as Record<string, string | undefined>;

function setWalletEnv(sub: string): string {
    const dir = join(temp, sub);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    process.env.WALLET_DIR = dir;
    process.env.WALLET_NETWORKS_FILE = join(dir, "networks.json");
    return dir;
}

function writeAccounts(dir: string, accounts: Array<Record<string, unknown>>, selected: string): void {
    writeFileSync(join(dir, "wallets.json"), `${JSON.stringify({ accounts, selected }, null, 2)}\n`, { mode: 0o600 });
}

function readAccounts(dir: string): { accounts: Array<Record<string, unknown>>; selected: string } {
    return JSON.parse(readFileSync(join(dir, "wallets.json"), "utf8")) as {
        accounts: Array<Record<string, unknown>>;
        selected: string;
    };
}

after(() => {
    for (const key of Object.keys(process.env)) {
        if (!(key in saved)) delete process.env[key];
        else process.env[key] = saved[key];
    }
    rmSync(temp, { recursive: true, force: true });
});

interface Keyed {
    /** One group of keystrokes per modal the handler opens, in order. */
    keys: string[][];
}

/** A fake TUI ctx: each custom() modal is driven by its scripted key group. */
function makeTuiCtx({ keys }: Keyed, inputs: string[] = []) {
    const queue = [...keys];
    const notes: Array<{ message: string; type?: string }> = [];
    const inputDefaults: Array<string | undefined> = [];
    const inputTitles: string[] = [];
    const rendered: string[][] = [];
    const customOptions: unknown[] = [];
    const ctx = {
        hasUI: true,
        mode: "tui",
        ui: {
            notify(message: string, type?: string) {
                notes.push({ message, type });
            },
            async input(title: string, placeholder?: string) {
                inputTitles.push(title);
                inputDefaults.push(placeholder);
                return inputs.shift();
            },
            async custom(
                // The fake host is intentionally untyped: it stands in for Pi's
                // TUI with only the members each modal touches.
                factory: (
                    tui: any,
                    theme: any,
                    keybindings: any,
                    done: (value?: unknown) => void,
                ) => { render?: (width: number) => string[]; handleInput?: (data: string) => void },
                options?: unknown,
            ) {
                customOptions.push(options);
                let settle: (value: unknown) => void = () => {};
                const settled = new Promise<unknown>((resolve) => {
                    settle = resolve;
                });
                let controller: { render?: (width: number) => string[]; handleInput?: (data: string) => void };
                // Assigned once, but requestRender() closes over the controller.
                // eslint-disable-next-line prefer-const
                controller = factory(
                    {
                        requestRender() {
                            rendered.push(controller.render?.(120) ?? []);
                        },
                    },
                    { fg: (_token: string, text: string) => text },
                    { matches: (data: string, binding: string) => data === binding },
                    (value?: unknown) => settle(value),
                );
                rendered.push(controller.render?.(120) ?? []);
                for (const key of queue.shift() ?? []) controller.handleInput?.(key);
                return settled;
            },
        },
    };
    return { ctx, notes, inputDefaults, inputTitles, rendered, customOptions };
}

type TestCommand = {
    description: string;
    getArgumentCompletions?: (prefix: string) => Array<{ value: string; label: string; description: string }> | null;
    handler: (args: string, ctx: unknown) => Promise<void>;
};

function createHarness(): Map<string, TestCommand> {
    const commands = new Map<string, TestCommand>();
    networksWalletsCommands({
        registerCommand(name: string, definition: TestCommand) {
            commands.set(name, definition);
        },
        registerTool() {},
        registerFlag() {},
        registerShortcut() {},
        on() {},
        getFlag() {
            return false;
        },
    } as never);
    return commands;
}

const CONFIRM = "tui.select.confirm";
const CANCEL = "tui.select.cancel";
const DOWN = "tui.select.down";
const ALLOW = ["\t", CONFIRM]; // the modal starts on Deny; Tab moves to Accept

const SEPOLIA = { name: "Sepolia", chainId: 11155111, rpcUrl: "https://sepolia.example" };
const BASE_SEPOLIA = { name: "Base Sepolia", chainId: 84532, rpcUrl: "http://127.0.0.1:9" };
const ETHEREUM = { name: "Ethereum", chainId: 1, rpcUrl: "https://mainnet.example" };
const PASSWORD = "wallet-password-123";
const PHRASE = "test test test test test test test test test test test junk";
const OTHER_PHRASE = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const PRIVATE_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";

function writeNetworks(dir: string, networks: Array<Record<string, unknown>>, activeChainId: number): void {
    writeFileSync(join(dir, "networks.json"), `${JSON.stringify({ activeChainId, networks }, null, 2)}\n`, {
        mode: 0o600,
    });
}

test("registers /networks, /wallets, and /tor", () => {
    const commands = createHarness();
    assert.ok(commands.has("networks"));
    assert.ok(commands.has("wallets"));
    assert.ok(commands.has("tor"));
});

test("/tor persists an approved choice and keeps a denied change", async () => {
    const dir = setWalletEnv("tor-choice");
    process.env.WALLET_TOR_SOCKS = "127.0.0.1:1";
    const commands = createHarness();
    const enabled = makeTuiCtx({ keys: [ALLOW] });
    await commands.get("tor")!.handler("on", enabled.ctx);
    const file = join(dir, "tor.json");
    assert.equal(JSON.parse(readFileSync(file, "utf8")).enabled, true);
    assert.ok(enabled.notes.some(({ message }) => message.includes("Restart Pi")));

    const denied = makeTuiCtx({ keys: [[CANCEL]] });
    await commands.get("tor")!.handler("off", denied.ctx);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).enabled, true);
    assert.ok(denied.notes.some(({ message }) => message.includes("unchanged")));
});

test("/wallets opens a help topic without changing wallet state", async () => {
    const { ctx, notes } = makeTuiCtx({
        keys: [
            [...Array(7).fill(DOWN), CONFIRM],
            [DOWN, DOWN, CONFIRM],
        ],
    });
    await createHarness().get("wallets")!.handler("", ctx);
    assert.ok(
        notes.some(({ message, type }) => type === "info" && message.includes("Create, import, and switch wallets")),
    );
});

test("/networks: an approved switch rewrites activeChainId and says to restart", async () => {
    const dir = setWalletEnv("switch");
    writeNetworks(dir, [SEPOLIA, BASE_SEPOLIA], SEPOLIA.chainId);
    const commands = createHarness();
    const { ctx, notes } = makeTuiCtx({ keys: [[DOWN, CONFIRM], ALLOW] });

    await commands.get("networks")!.handler("", ctx);

    const file = JSON.parse(readFileSync(join(dir, "networks.json"), "utf8")) as { activeChainId: number };
    assert.equal(file.activeChainId, BASE_SEPOLIA.chainId);
    assert.ok(notes.some((note) => note.message.includes("Active network is now Base Sepolia")));
    assert.ok(notes.some((note) => note.message.includes("picks it up within seconds")));
});

test("/networks: a denied approval changes nothing", async () => {
    const dir = setWalletEnv("deny");
    writeNetworks(dir, [SEPOLIA, BASE_SEPOLIA], SEPOLIA.chainId);
    const commands = createHarness();
    const { ctx, notes } = makeTuiCtx({ keys: [[DOWN, CONFIRM], [CANCEL]] });

    await commands.get("networks")!.handler("", ctx);

    const file = JSON.parse(readFileSync(join(dir, "networks.json"), "utf8")) as { activeChainId: number };
    assert.equal(file.activeChainId, SEPOLIA.chainId, "denied switch left the file untouched");
    assert.ok(notes.some((note) => note.message.includes("Network unchanged")));
});

test("/networks: a completed chain ID uses the same approval as the picker", async () => {
    const dir = setWalletEnv("completed-switch");
    writeNetworks(dir, [SEPOLIA, BASE_SEPOLIA], SEPOLIA.chainId);
    const command = createHarness().get("networks")!;
    const matches = command.getArgumentCompletions?.("switch 845");
    assert.deepEqual(
        matches?.map(({ value, description }) => [value, description]),
        [["switch 84532", "Base Sepolia"]],
    );
    const { ctx, notes } = makeTuiCtx({ keys: [[CANCEL]] });
    await command.handler(matches![0]!.value, ctx);
    const file = JSON.parse(readFileSync(join(dir, "networks.json"), "utf8")) as { activeChainId: number };
    assert.equal(file.activeChainId, SEPOLIA.chainId);
    assert.ok(notes.some((note) => note.message.includes("Network unchanged")));
});

test("/networks: switching to a mainnet is flagged loudly", async () => {
    const dir = setWalletEnv("mainnet");
    writeNetworks(dir, [SEPOLIA, ETHEREUM], SEPOLIA.chainId);
    const commands = createHarness();
    const { ctx, notes } = makeTuiCtx({ keys: [[DOWN, CONFIRM], ALLOW] });

    await commands.get("networks")!.handler("", ctx);

    const file = JSON.parse(readFileSync(join(dir, "networks.json"), "utf8")) as { activeChainId: number };
    assert.equal(file.activeChainId, ETHEREUM.chainId);
    assert.ok(
        notes.some((note) => note.message.includes("MAINNET")),
        "the success note says MAINNET",
    );
});

test("/wallets: List accounts shows complete public addresses", async () => {
    const dir = setWalletEnv("list-full-addresses");
    const address = "0x" + "1234567890abcdef".repeat(2) + "12345678";
    writeAccounts(dir, [{ address, label: "Alpha", source: "imported", createdAt: 1 }], address);
    const commands = createHarness();
    const { ctx, notes } = makeTuiCtx({ keys: [[CONFIRM]] });

    await commands.get("wallets")!.handler("", ctx);

    const list = notes.find((note) => note.type === "info")?.message ?? "";
    assert.ok(list.includes(address), "the complete public address is visible");
    assert.ok(!list.includes("…"), "the address is not shortened in the middle");
});

test("/wallets: an approved select switches the signing account", async () => {
    const dir = setWalletEnv("select");
    const A = { address: "0x" + "11".repeat(20), label: "Alpha", source: "imported", createdAt: 1 };
    const B = { address: "0x" + "22".repeat(20), label: "Beta", source: "imported", createdAt: 2 };
    writeAccounts(dir, [A, B], A.address);
    const commands = createHarness();
    // menu: 5 actions, "Select the signing account" is index 4.
    const { ctx, notes } = makeTuiCtx({ keys: [[DOWN, DOWN, DOWN, DOWN, CONFIRM], [DOWN, CONFIRM], ALLOW] });

    await commands.get("wallets")!.handler("", ctx);

    const file = readAccounts(dir);
    assert.equal(file.selected, B.address);
    assert.ok(notes.some((note) => note.message.includes("Signing account is now Beta")));
});

test("/wallets: a denied select changes nothing", async () => {
    const dir = setWalletEnv("select-deny");
    const A = { address: "0x" + "11".repeat(20), label: "Alpha", source: "imported", createdAt: 1 };
    const B = { address: "0x" + "22".repeat(20), label: "Beta", source: "imported", createdAt: 2 };
    writeAccounts(dir, [A, B], A.address);
    const commands = createHarness();
    const { ctx } = makeTuiCtx({ keys: [[DOWN, DOWN, DOWN, DOWN, CONFIRM], [DOWN, CONFIRM], [CANCEL]] });

    await commands.get("wallets")!.handler("", ctx);

    assert.equal(readAccounts(dir).selected, A.address);
});

test("/wallets: Import opens a submenu and raw Esc closes it", async () => {
    setWalletEnv("import-submenu");
    const commands = createHarness();
    const { ctx, rendered } = makeTuiCtx({ keys: [[DOWN, DOWN, CONFIRM], ["\x1b"]] });

    await commands.get("wallets")!.handler("", ctx);

    assert.ok(rendered[0]!.some((line) => line.includes("Import the seed phrase/key")));
    assert.ok(rendered[0]!.some((line) => line.includes("Export the seed phrase/key")));
    assert.ok(rendered[1]!.some((line) => line.includes("Import a recovery phrase")));
    assert.ok(rendered[1]!.some((line) => line.includes("Import a private key")));
});

test("/wallets: importing a recovery phrase adds it and keeps main and merchant", async () => {
    setWalletEnv("import-additive");
    process.env.WALLET_KEYSTORE_SCRYPT_N = "1024";
    const config = loadConfig();
    const paths = { ...accountPaths(config), passwordFile: undefined };
    const store = new AccountStore(config, paths, { password: PASSWORD });
    const main = await store.importPhrase(PHRASE, { label: "main" });
    const merchant = await store.create("x402 merchant");
    const commands = createHarness();
    const { ctx, notes, rendered, inputTitles } = makeTuiCtx(
        {
            keys: [
                [DOWN, DOWN, CONFIRM], // Import the seed phrase/key
                [CONFIRM], // recovery phrase
                [PASSWORD, "\n"],
                [OTHER_PHRASE, "\n"],
                ALLOW,
            ],
        },
        ["metamask"],
    );

    await commands.get("wallets")!.handler("", ctx);

    const accounts = new AccountStore(config).list();
    assert.deepEqual(
        accounts.slice(0, 2).map(({ address }) => address),
        [main.address, merchant.address],
    );
    assert.equal(accounts[2]!.label, "metamask");
    assert.equal(accounts[2]!.source, "phrase");
    assert.equal(accounts[2]!.selected, true);
    assert.deepEqual(inputTitles, ["Label (optional)"], "the recovery phrase never uses a visible input");
    assert.ok(
        !rendered.some((screen) => screen.some((line) => line.includes(OTHER_PHRASE))),
        "the typed phrase is never rendered",
    );
    assert.ok(
        rendered.some((screen) => screen.some((line) => line.includes("Recovery phrase: •"))),
        "the phrase is rendered as bullets",
    );
    assert.ok(notes.some(({ message }) => message.includes("Imported")));
});

test("/wallets: importing a private key uses masked input", async () => {
    setWalletEnv("import-key-masked");
    process.env.WALLET_KEYSTORE_SCRYPT_N = "1024";
    const config = loadConfig();
    const paths = { ...accountPaths(config), passwordFile: undefined };
    await new AccountStore(config, paths, { password: PASSWORD }).importPhrase(PHRASE, { label: "main" });
    const commands = createHarness();
    const { ctx, rendered, inputTitles } = makeTuiCtx(
        {
            keys: [
                [DOWN, DOWN, CONFIRM], // Import the seed phrase/key
                [DOWN, CONFIRM], // private key
                [PASSWORD, "\n"],
                [PRIVATE_KEY, "\n"],
                ALLOW,
            ],
        },
        ["backup"],
    );

    await commands.get("wallets")!.handler("", ctx);

    const imported = new AccountStore(config).list().find((account) => account.label === "backup");
    assert.equal(imported?.source, "imported");
    assert.deepEqual(inputTitles, ["Label (optional)"], "the private key never uses a visible input");
    assert.ok(
        !rendered.some((screen) => screen.some((line) => line.includes(PRIVATE_KEY))),
        "the typed key is never rendered",
    );
    assert.ok(
        rendered.some((screen) => screen.some((line) => line.includes("Private key: •"))),
        "the key is rendered as bullets",
    );
});

test("/wallets: the password popup closes on the configured cancel binding", async () => {
    const { ctx, rendered } = makeTuiCtx({ keys: [[CANCEL]] });
    assert.equal(await askPassword(ctx, { title: "Wallet password", lines: ["Export recovery phrase"] }), undefined);
    assert.ok(rendered[0]!.at(-2)!.includes("Esc to close"), "the password card puts Esc in its lower-right row");
});

test("/wallets: masked secret input keeps pasted text off screen", async () => {
    const { ctx, rendered } = makeTuiCtx({ keys: [[`${OTHER_PHRASE}\n`, "\n"]] });
    const answer = await askMaskedInput(ctx, {
        title: "Import recovery phrase",
        lines: ["Paste all words."],
        label: "Recovery phrase",
        secretName: "recovery phrase",
    });
    assert.equal(answer, `${OTHER_PHRASE} `, "a pasted trailing newline becomes harmless whitespace");
    assert.ok(!rendered.some((screen) => screen.some((line) => line.includes(OTHER_PHRASE))));
    assert.ok(rendered.some((screen) => screen.some((line) => line.includes("Recovery phrase: •"))));
});

test("/wallets: Export reveals the recovery phrase only in the TUI", async () => {
    const dir = setWalletEnv("export-phrase");
    process.env.WALLET_KEYSTORE_SCRYPT_N = "1024";
    const config = loadConfig();
    const paths = { ...accountPaths(config), passwordFile: undefined };
    await new AccountStore(config, paths, { password: PASSWORD }).importPhrase(PHRASE);
    const commands = createHarness();
    const { ctx, notes, rendered, customOptions } = makeTuiCtx({
        keys: [
            [DOWN, DOWN, DOWN, CONFIRM], // Export the seed phrase/key…
            [CONFIRM], // recovery phrase
            ALLOW,
            [PASSWORD, "\n"],
            ["\x1b"], // raw Esc closes the reveal view
        ],
    });

    await commands.get("wallets")!.handler("", ctx);

    assert.ok(
        !rendered.some((screen) => screen.some((line) => line.includes(PHRASE))),
        "the phrase is masked in the reveal view",
    );
    assert.deepEqual(customOptions.at(-1), {
        overlay: true,
        overlayOptions: { anchor: "center", width: "80%", minWidth: 50, margin: 2 },
    });
    const reveal = rendered.at(-1)!;
    assert.ok(
        reveal[0]!.includes("╭") && reveal.at(-1)!.includes("╰"),
        "the reveal popup uses the standard bordered card",
    );
    assert.ok(
        reveal.some((line) => line.includes("Copy")),
        "the reveal popup offers a Copy button",
    );
    assert.ok(
        reveal.some((line) => line.includes("Reveal")),
        "the reveal popup offers a Reveal button",
    );
    const maskedLine = reveal.find((line) => line.includes("••••"));
    assert.ok(maskedLine, "the reveal popup masks the phrase by default");
    assert.ok(maskedLine.indexOf("••••") > maskedLine.indexOf("│") + 10, "the masked phrase is centered");
    assert.ok(reveal.at(-2)!.includes("Esc to close"), "the close hint is in the lower-right row");
    assert.ok(!reveal.some((line) => line.includes("Enter reveal") || line.includes("Enter hide")));
    assert.ok(!notes.some(({ message }) => message.includes(PHRASE)), "the phrase never enters notifications");
    assert.equal(
        readFileSync(join(dir, "keystore.json"), "utf8").includes(PHRASE),
        false,
        "the phrase remains encrypted on disk",
    );
});

test("/wallets: Export lets the user choose and reveal a private key only in the TUI", async () => {
    setWalletEnv("export-key");
    process.env.WALLET_KEYSTORE_SCRYPT_N = "1024";
    const config = loadConfig();
    const paths = { ...accountPaths(config), passwordFile: undefined };
    const store = new AccountStore(config, paths, { password: PASSWORD });
    await store.importKey(PRIVATE_KEY, { label: "backup" });
    const commands = createHarness();
    const { ctx, notes, rendered } = makeTuiCtx({
        keys: [
            [DOWN, DOWN, DOWN, CONFIRM], // Export the seed phrase/key…
            [DOWN, CONFIRM], // private key
            [CONFIRM], // backup account
            ALLOW,
            [PASSWORD, "\n"],
            ["\x1b"], // raw Esc closes the reveal view
        ],
    });

    await commands.get("wallets")!.handler("", ctx);

    assert.ok(
        !rendered.some((screen) => screen.some((line) => line.includes(PRIVATE_KEY))),
        "the private key is masked in the reveal view",
    );
    assert.ok(
        rendered.at(-1)!.some((line) => line.includes("Copy")),
        "the reveal popup offers a Copy button",
    );
    assert.ok(
        rendered.at(-1)!.some((line) => line.includes("Reveal")),
        "the reveal popup offers a Reveal button",
    );
    assert.ok(
        !notes.some(({ message }) => message.includes(PRIVATE_KEY)),
        "the private key never enters notifications",
    );
});

test("/wallets: an approved remove drops the account and keeps the signing one", async () => {
    const dir = setWalletEnv("remove");
    const A = { address: "0x" + "11".repeat(20), label: "Alpha", source: "imported", createdAt: 1 };
    const B = { address: "0x" + "22".repeat(20), label: "Beta", source: "imported", createdAt: 2 };
    writeAccounts(dir, [A, B], A.address);
    const commands = createHarness();
    // menu index 5 = "Remove an account"; the removable list is [Beta].
    const { ctx, notes } = makeTuiCtx({ keys: [[DOWN, DOWN, DOWN, DOWN, DOWN, CONFIRM], [CONFIRM], ALLOW] });

    await commands.get("wallets")!.handler("", ctx);

    const file = readAccounts(dir);
    assert.deepEqual(
        file.accounts.map((account) => account.label),
        ["Alpha"],
    );
    assert.equal(file.selected, A.address);
    assert.ok(notes.some((note) => note.message.includes("Removed Beta")));
});

test("/wallets: removing is refused when the selected account is the only one", async () => {
    const dir = setWalletEnv("remove-only");
    const A = { address: "0x" + "11".repeat(20), label: "Alpha", source: "imported", createdAt: 1 };
    writeAccounts(dir, [A], A.address);
    const commands = createHarness();
    const { ctx, notes } = makeTuiCtx({ keys: [[DOWN, DOWN, DOWN, DOWN, DOWN, CONFIRM]] });

    await commands.get("wallets")!.handler("", ctx);

    assert.ok(notes.some((note) => note.message.includes("Nothing to remove")));
    assert.ok(existsSync(join(dir, "wallets.json")), "the account file is untouched");
});

test("/wallets: outside the TUI both commands fail closed with guidance", async () => {
    const commands = createHarness();
    const { ctx, notes } = makeTuiCtx({ keys: [] });
    ctx.mode = "rpc";
    await commands.get("networks")!.handler("", ctx);
    await commands.get("wallets")!.handler("", ctx);
    assert.ok(notes.some((note) => note.message.includes("needs the interactive TUI")));
    assert.equal(notes.length, 2, "no picker or approval was attempted");
});

test("/networks: '＋ Add a network' adds a known chain after approval, then offers it in the picker", async () => {
    const dir = setWalletEnv("add");
    writeNetworks(dir, [SEPOLIA], SEPOLIA.chainId);
    const commands = createHarness();
    // picker: [Sepolia, ＋ Add…]; add flow: chain picker, then the RPC input
    // (scripted), then the approval, then Esc out of the reopened picker. The add
    // list starts with Sepolia (configured, index 0), then Base Sepolia (84532).
    const { ctx, notes } = makeTuiCtx({ keys: [[DOWN, CONFIRM], [DOWN, CONFIRM], ALLOW, [CANCEL]] }, [
        "http://127.0.0.1:9",
    ]);

    await commands.get("networks")!.handler("", ctx);

    const file = JSON.parse(readFileSync(join(dir, "networks.json"), "utf8")) as {
        activeChainId: number;
        networks: Array<Record<string, unknown>>;
    };
    assert.equal(file.activeChainId, SEPOLIA.chainId, "adding does not switch");
    assert.deepEqual(
        file.networks.map((network) => network.chainId),
        [SEPOLIA.chainId, 84532],
    );
    assert.ok(notes.some((note) => note.message.includes("Added Base Sepolia")));
});

test("/networks: adding is refused when the approval is denied", async () => {
    const dir = setWalletEnv("add-deny");
    writeNetworks(dir, [SEPOLIA], SEPOLIA.chainId);
    const commands = createHarness();
    // A denied add loops back to the picker; the last group Escs out of it.
    const { ctx, notes } = makeTuiCtx({ keys: [[DOWN, CONFIRM], [DOWN, CONFIRM], [CANCEL], [CANCEL]] }, [
        "http://127.0.0.1:9",
    ]);

    await commands.get("networks")!.handler("", ctx);

    const file = JSON.parse(readFileSync(join(dir, "networks.json"), "utf8")) as {
        networks: Array<Record<string, unknown>>;
    };
    assert.deepEqual(
        file.networks.map((network) => network.chainId),
        [SEPOLIA.chainId],
    );
    assert.ok(notes.some((note) => note.message.includes("Nothing was added")));
});
test("/networks: '＋ Add or edit' also replaces the RPC of an already-configured chain", async () => {
    const dir = setWalletEnv("edit-rpc");
    writeNetworks(dir, [SEPOLIA], SEPOLIA.chainId);
    const commands = createHarness();
    // The add list starts with Sepolia (11155111, index 0), configured and
    // shown as "[configured]".
    const { ctx, notes } = makeTuiCtx({ keys: [[DOWN, CONFIRM], [CONFIRM], ALLOW, [CANCEL]] }, [
        "https://ethereum-sepolia-rpc.example/v3",
    ]);

    await commands.get("networks")!.handler("", ctx);

    const file = JSON.parse(readFileSync(join(dir, "networks.json"), "utf8")) as {
        activeChainId: number;
        networks: Array<{ chainId: number; rpcUrl: string }>;
    };
    assert.equal(file.activeChainId, SEPOLIA.chainId, "editing an RPC never switches");
    assert.equal(file.networks[0]!.rpcUrl, "https://ethereum-sepolia-rpc.example/v3");
    assert.ok(notes.some((note) => note.message.includes("RPC of Sepolia")));
});

test("/networks: editing Sepolia's RPC offers the built-in default endpoint", async () => {
    const dir = setWalletEnv("edit-default");
    writeNetworks(dir, [SEPOLIA], SEPOLIA.chainId);
    const commands = createHarness();
    const { ctx, inputDefaults } = makeTuiCtx({ keys: [[DOWN, CONFIRM], [CONFIRM], [CANCEL], [CANCEL]] }, [
        DEFAULT_SEPOLIA_RPC_URL,
    ]);

    await commands.get("networks")!.handler("", ctx);

    assert.equal(inputDefaults[0], DEFAULT_SEPOLIA_RPC_URL, "the default Sepolia RPC is prefilled");
});

test("/networks: the custom path adds any chain ID with any RPC", async () => {
    const dir = setWalletEnv("custom");
    writeNetworks(dir, [SEPOLIA], SEPOLIA.chainId);
    const commands = createHarness();
    // The add list: 15 public/test chains, the local Anvil chain (31337), then
    // "＋ Custom…" at index 16.
    const customIndex = 16;
    const down = Array.from({ length: customIndex }, () => DOWN);
    const { ctx, notes } = makeTuiCtx(
        { keys: [[DOWN, CONFIRM], [...down, CONFIRM], ALLOW, [CANCEL]] },
        // The custom flow asks: RPC URL, (chain ID when detection fails), name.
        ["http://127.0.0.1:9", "42220", ""],
    );

    await commands.get("networks")!.handler("", ctx);

    const file = JSON.parse(readFileSync(join(dir, "networks.json"), "utf8")) as {
        networks: Array<{ chainId: number; name: string }>;
    };
    assert.ok(file.networks.some((network) => network.chainId === 42220 && network.name === "Chain 42220"));
    assert.ok(
        notes.some((note) => note.message.includes("Could not ask")),
        "the dead RPC could not be probed for its chain",
    );
    assert.ok(notes.some((note) => note.message.includes("Added Chain 42220")));
});

test("/wallets: live balances without a registered status source says so", async () => {
    const dir = setWalletEnv("balances");
    const A = { address: "0x" + "11".repeat(20), label: "Alpha", source: "imported", createdAt: 1 };
    writeAccounts(dir, [A], A.address);
    const commands = createHarness();
    // menu index 6 = "Show address and balances (live wallet server)".
    const { ctx, notes } = makeTuiCtx({ keys: [[DOWN, DOWN, DOWN, DOWN, DOWN, DOWN, CONFIRM]] });

    await commands.get("wallets")!.handler("", ctx);

    assert.ok(notes.some((note) => note.message.includes("No wallet status source is registered")));
    assert.ok(notes.some((note) => note.message.includes("ask for wallet_status")));
});

test("/networks: a wrong-chain RPC is refused before it can misdirect funds", async () => {
    const dir = setWalletEnv("wrong-chain");
    writeNetworks(dir, [SEPOLIA], SEPOLIA.chainId);
    const { startFakeChainRpc } = await import("./helpers/fake-chain-rpc.ts");
    const fake = await startFakeChainRpc(84532); // claims to be Base, not Sepolia
    try {
        const commands = createHarness();
        // Add-list index 2 = Sepolia "[configured - edits its RPC]".
        const { ctx, notes } = makeTuiCtx({ keys: [[DOWN, CONFIRM], [DOWN, DOWN, CONFIRM], [CANCEL]] }, [fake.url]);
        await commands.get("networks")!.handler("", ctx);
        assert.ok(
            notes.some((note) => note.message.includes("reports chain 84532")),
            "the refusal names both chains",
        );
        const file = JSON.parse(readFileSync(join(dir, "networks.json"), "utf8")) as {
            networks: Array<{ chainId: number; rpcUrl: string }>;
        };
        assert.equal(file.networks[0]!.rpcUrl, "https://sepolia.example", "nothing was saved");
    } finally {
        await fake.close();
    }
});

test("/networks and /wallets ask the footer to re-read immediately after a change", async () => {
    const { setFooterRefresh } = await import("../../src/status-source.ts");
    let refreshed = 0;
    setFooterRefresh(() => {
        refreshed += 1;
    });
    try {
        const dir = setWalletEnv("footer-hook");
        writeNetworks(dir, [SEPOLIA, BASE_SEPOLIA], SEPOLIA.chainId);
        const commands = createHarness();
        const { ctx } = makeTuiCtx({ keys: [[DOWN, CONFIRM], ALLOW] });
        await commands.get("networks")!.handler("", ctx);
        assert.equal(refreshed, 1, "an approved switch refreshes the footer");
        const dir2 = setWalletEnv("footer-hook-w");
        const A = { address: "0x" + "11".repeat(20), label: "Alpha", source: "imported", createdAt: 1 };
        const B = { address: "0x" + "22".repeat(20), label: "Beta", source: "imported", createdAt: 2 };
        writeAccounts(dir2, [A, B], A.address);
        const walletsCtx = makeTuiCtx({ keys: [[DOWN, DOWN, DOWN, DOWN, CONFIRM], [DOWN, CONFIRM], ALLOW] });
        await commands.get("wallets")!.handler("", walletsCtx.ctx);
        assert.ok(refreshed >= 2, "an approved account switch refreshes the footer");
    } finally {
        setFooterRefresh(undefined);
    }
});
