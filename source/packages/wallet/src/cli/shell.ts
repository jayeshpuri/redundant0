import { createInterface } from "node:readline/promises";

import { renderCommand } from "../help.ts";
import { approveDraft } from "./approve.ts";
import { applyPolicySet, policySetSummary } from "./policy-set.ts";
import { isBroadcast } from "../shielded/signer.ts";
import { wakuPeerNotice } from "../shielded/config.ts";
import { CliError, EXIT, ask, confirm, option, print, type Globals } from "./io.ts";
import { openRuntime, requireTransport, unlock, type CliRuntime } from "./runtime.ts";

const SHELL_COMMANDS = [
    "status",
    "whoami",
    "balance",
    "shield",
    "send",
    "unshield",
    "drafts",
    "policy",
    "audit",
    "inspect",
    "export",
    "restore-guide",
];

export async function startShell(globals: Globals): Promise<number> {
    const runtime = await openRuntime(globals, "shell");
    try {
        await unlock(runtime.signer, runtime.keys);
        print("pi-wallet shell. Type `help`; keys stay in memory until `exit`.", false);
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        try {
            for (;;) {
                const line = (await rl.question("wallet> ")).trim();
                if (!line) continue;
                if (line === "exit" || line === "quit") break;
                if (line === "help" || line.startsWith("help ")) {
                    const name = line.slice(4).trim();
                    const detail = name ? renderCommand(name) : undefined;
                    print(
                        detail ??
                            [
                                ...(name ? [`No help for "${name}".`] : []),
                                `Shell commands: ${SHELL_COMMANDS.join(" | ")} | exit`,
                                "help <command> shows usage and examples (same as pi-wallet <command> --help).",
                            ].join("\n"),
                        false,
                    );
                    continue;
                }
                try {
                    const code = await shellCommand(runtime, line.split(/\s+/), globals);
                    process.exitCode = code;
                } catch (error) {
                    print({ error: error instanceof Error ? error.message : String(error) }, globals.json);
                }
            }
        } finally {
            rl.close();
        }
        return EXIT.ok;
    } finally {
        runtime.signer.lock();
        await runtime.backend.stop().catch(() => undefined);
        runtime.release();
    }
}

async function shellCommand(runtime: CliRuntime, [command, ...args]: string[], globals: Globals): Promise<number> {
    switch (command) {
        case "status":
            print(
                {
                    dir: runtime.cfg.dir,
                    chainId: runtime.cfg.chainId,
                    hasWallet: runtime.signer.hasWallet(),
                    unlocked: runtime.signer.isUnlocked(),
                    transport: runtime.transport,
                },
                globals.json,
            );
            return EXIT.ok;
        case "whoami":
            print(runtime.signer.walletInfo(), globals.json);
            return EXIT.ok;
        case "balance":
            await requireTransport(runtime);
            print(await runtime.signer.balances(), globals.json);
            return EXIT.ok;
        case "shield":
        case "send":
        case "unshield": {
            const action = command === "send" ? "private_transfer" : command;
            const token = option(args, "--token");
            const amount = option(args, "--amount");
            const recipient = option(args, "--to") ?? (action === "shield" ? "self" : undefined);
            if (!token || !amount || !recipient) {
                throw new CliError(EXIT.usage, "use --token SYM --amount N --to <0x|0zk|ens>");
            }
            await requireTransport(runtime);
            const reply = await runtime.signer.submit({
                action,
                token,
                amount,
                recipient,
                chainId: runtime.cfg.chainId,
            });
            const result =
                reply.status === "pending_approval" ? await approveDraft(runtime.signer, reply.id!, globals) : reply;
            print(result, globals.json);
            return isBroadcast(result.status) ? EXIT.ok : EXIT.error;
        }
        case "drafts": {
            const sub = args[0] ?? "list";
            if (sub === "list") {
                print(runtime.signer.recentDrafts(20), globals.json);
                return EXIT.ok;
            }
            const id = args[1];
            if (!id) throw new CliError(EXIT.usage, "drafts show|approve|decline <id>");
            if (sub === "show") {
                print(runtime.signer.describe(id) ?? { error: "unknown draft" }, globals.json);
                return EXIT.ok;
            }
            if (sub === "approve") {
                const result = await approveDraft(runtime.signer, id, globals);
                print(result, globals.json);
                return EXIT.ok;
            }
            if (sub === "decline") {
                print(runtime.signer.decline(id), globals.json);
                return EXIT.ok;
            }
            throw new CliError(EXIT.usage, "drafts [list|show|approve|decline] [id]");
        }
        case "policy": {
            if ((args[0] ?? "show") === "show") {
                print(runtime.signer.getPolicy(), globals.json);
                return EXIT.ok;
            }
            if (args[0] === "kill" && (args[1] === "on" || args[1] === "off")) {
                runtime.signer.setKillSwitch(args[1] === "on");
                print({ ok: true, killSwitch: args[1] === "on" }, globals.json);
                return EXIT.ok;
            }
            if (args[0] === "set") {
                const current = runtime.signer.getPolicy();
                const { policy: next, token } = applyPolicySet(current, args);
                print({ before: policySetSummary(current, token), after: policySetSummary(next, token) }, globals.json);
                if (!(await confirm(token ? `Save policy for ${token}?` : "Save policy?", false))) return EXIT.declined;
                runtime.signer.setPolicy(next);
                print({ ok: true, policy: next }, globals.json);
                return EXIT.ok;
            }
            throw new CliError(EXIT.usage, "policy [show|set|kill on|off]");
        }
        case "audit":
            print(runtime.signer.auditTail(Number(option(args, "--limit") ?? 20)), globals.json);
            return EXIT.ok;
        case "inspect": {
            const id = args[0] === "--last" || !args[0] ? runtime.signer.recentDrafts(1)[0]?.id : args[0];
            if (!id) throw new CliError(EXIT.unknown, "No drafts yet.");
            const draft = runtime.signer.describe(id);
            if (!draft) throw new CliError(EXIT.unknown, `Unknown draft ${id}.`);
            print(
                {
                    draft,
                    transport: runtime.transport,
                    broadcastMode: runtime.backend.broadcastMode,
                    selfSign:
                        runtime.backend.broadcastMode === "public_wallet"
                            ? "public 0x pays gas and is linked to the private transaction"
                            : false,
                    wakuPeers: wakuPeerNotice(runtime.backend.broadcastMode),
                },
                globals.json,
            );
            return EXIT.ok;
        }
        case "export": {
            if (args[0] !== "mnemonic") throw new CliError(EXIT.usage, "export mnemonic");
            if (globals.json) throw new CliError(EXIT.usage, "export mnemonic refuses --json.");
            const info = runtime.signer.walletInfo()!;
            const expected = info.railgunAddress.slice(0, 6);
            const typed = await ask(`Type the first 6 characters of ${info.railgunAddress} to continue: `);
            if (typed !== expected) return EXIT.declined;
            print(await runtime.signer.exportMnemonic(), false);
            return EXIT.ok;
        }
        case "restore-guide": {
            const info = runtime.signer.walletInfo()!;
            print(
                {
                    chainId: runtime.cfg.chainId,
                    railgunAddress: info.railgunAddress,
                    publicAddress: info.publicAddress,
                    steps: [
                        "Recover the phrase from your own offline backup; never paste it into chat.",
                        "Import into Railway wallet (desktop) or Ender.",
                        `Confirm the restored 0zk matches: ${info.railgunAddress}`,
                        "Send only test funds until the separate-signer design is in place.",
                    ],
                },
                globals.json,
            );
            return EXIT.ok;
        }
        default:
            throw new CliError(EXIT.usage, `Unknown shell command "${command}".`);
    }
}
