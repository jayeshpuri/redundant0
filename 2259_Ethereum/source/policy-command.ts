/**
 * /policy — inspect, edit, and re-sign the wallet policy from the Pi host.
 *
 * The model cannot call this command. The host edits the body, shows one
 * human permission card with a field-level diff, and only then writes a fresh
 * MAC with policy.key. A denied payment can also offer the same one-card flow
 * through the approval bridge (see wallet/approval-bridge.ts).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readFileSync } from "node:fs";

import { argumentChoices } from "./command-completions.ts";
import { requestPermission } from "./packages/contactbook/src/index.ts";
import { editPolicy } from "./policy-editor.ts";
import { confirmAndSignPolicy } from "./policy-ui.ts";
import { loadConfig } from "./packages/wallet/src/mcp/config.ts";
import { loadPolicy, PolicyError, savePolicy } from "./packages/wallet/src/mcp/policy.ts";
import { PolicySchema } from "./packages/wallet/src/mcp/policy.schema.ts";

export default function policyCommand(pi: ExtensionAPI): void {
    pi.registerCommand("policy", {
        getArgumentCompletions: (prefix) =>
            argumentChoices(prefix, {
                show: "Show signed policy",
                edit: "Edit policy",
                sign: "Sign policy",
                path: "Show policy path",
            }),
        description: "Show, edit, or re-sign the wallet policy (~/.pi/wallet/policy.json)",
        handler: async (args, ctx) => {
            if (!ctx.hasUI) return;
            const config = loadConfig();
            const action = (args ?? "").trim().toLowerCase();

            if (action === "" || action === "show") {
                try {
                    const loaded = loadPolicy(config);
                    ctx.ui.notify(
                        [
                            `Policy v${loaded.policy.version} · ${loaded.hash.slice(0, 16)}…`,
                            `chains: ${loaded.policy.chains.join(", ")}`,
                            `per-tx: ${loaded.policy.perTxCapWei} wei`,
                            `daily: ${loaded.policy.dailyCapWei} wei`,
                            `fee cap: ${loaded.policy.feeCapWei} wei`,
                            `file: ${loaded.path}`,
                            "/policy edit opens the policy in Pi and signs it on save.",
                        ].join("\n"),
                        "info",
                    );
                } catch (error) {
                    ctx.ui.notify(policyError(error), "error");
                }
                return;
            }

            if (action === "edit") {
                let loaded;
                try {
                    loaded = loadPolicy(config);
                } catch (error) {
                    ctx.ui.notify(policyError(error), "error");
                    return;
                }

                const edited = await editPolicy(ctx, loaded.policy);
                if (edited === undefined) {
                    ctx.ui.notify("Policy edit cancelled", "warning");
                    return;
                }

                // Re-read in case the policy changed while the menus were open: the
                // diff on the confirmation card is always against the signed policy.
                let current;
                try {
                    current = loadPolicy(config);
                } catch (error) {
                    ctx.ui.notify(policyError(error), "error");
                    return;
                }
                const result = await confirmAndSignPolicy(ctx, {
                    config,
                    current: current.policy,
                    next: edited,
                    title: "Save and sign the edited policy?",
                    description: "Your edit becomes authoritative when you allow.",
                    context: [
                        `File: ${config.policyFile}`,
                        `Previous policy: ${current.hash.slice(0, 16)}…`,
                        "The MAC is written automatically on save.",
                    ],
                });
                if (result.applied) {
                    ctx.ui.notify(`Policy saved and signed · ${result.hash?.slice(0, 16)}…`, "info");
                } else if (result.reason === "declined" || result.reason === "no_change") {
                    ctx.ui.notify("Policy unchanged", "warning");
                } else {
                    ctx.ui.notify(result.reason ?? "Policy not saved", "error");
                }
                return;
            }

            if (action === "sign") {
                let body: unknown;
                try {
                    const wrapper = JSON.parse(readFileSync(config.policyFile, "utf8")) as {
                        policy?: unknown;
                    };
                    body = wrapper.policy;
                } catch (error) {
                    ctx.ui.notify(
                        `Cannot read ${config.policyFile}: ${error instanceof Error ? error.message : String(error)}`,
                        "error",
                    );
                    return;
                }

                const parsed = PolicySchema.safeParse(body);
                if (!parsed.success) {
                    ctx.ui.notify(
                        `Policy schema rejected:\n${parsed.error.issues
                            .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
                            .join("\n")}`,
                        "error",
                    );
                    return;
                }

                const allowed = await requestPermission(ctx, {
                    title: "Re-sign the wallet policy?",
                    description:
                        "This writes a new MAC over the current policy body. The model cannot run this command.",
                    details: [
                        `File: ${config.policyFile}`,
                        `Chains: ${parsed.data.chains.join(", ")}`,
                        `Per-tx: ${parsed.data.perTxCapWei} wei`,
                        `Daily: ${parsed.data.dailyCapWei} wei`,
                        `Fee cap: ${parsed.data.feeCapWei} wei`,
                        `Fetch avatars: ${String(parsed.data.disclosure.fetchAvatars ?? false)}`,
                        `Sessions: ${parsed.data.sessions.length}`,
                        "",
                        JSON.stringify(parsed.data, null, 2).slice(0, 900),
                    ].join("\n"),
                });
                if (!allowed) {
                    ctx.ui.notify("Policy re-sign cancelled", "warning");
                    return;
                }

                try {
                    const loaded = savePolicy(config, parsed.data);
                    ctx.ui.notify(`Policy re-signed · ${loaded.hash.slice(0, 16)}…`, "info");
                } catch (error) {
                    ctx.ui.notify(policyError(error), "error");
                }
                return;
            }

            if (action === "path") {
                ctx.ui.notify(
                    `policy: ${config.policyFile}\nnetworks: ${config.networksFile}\nkey: ${config.policyKeyFile}\nledger: ${config.ledgerFile}\naudit: ${config.auditFile}`,
                    "info",
                );
                return;
            }

            ctx.ui.notify(
                "Usage: /policy            show the signed policy\n" +
                    "       /policy edit       open the policy in Pi; signed on save\n" +
                    "       /policy sign       re-sign an edited policy file\n" +
                    "       /policy path       show file paths",
                "info",
            );
        },
    });
}

function policyError(error: unknown): string {
    if (error instanceof PolicyError) return `${error.code}: ${error.message}`;
    return error instanceof Error ? error.message : String(error);
}
