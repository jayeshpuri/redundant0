/**
 * /policy — inspect and re-sign the wallet policy from the Pi host.
 *
 * The model cannot call this command. The host reads the edited body, asks for
 * a human permission prompt, and only then writes a fresh MAC with policy.key.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readFileSync } from "node:fs";

import { requestPermission } from "./contactbook/src/index.ts";
import { loadConfig } from "./megatron/src/mcp/config.ts";
import { loadPolicy, PolicyError, savePolicy } from "./megatron/src/mcp/policy.ts";
import { PolicySchema } from "./megatron/src/mcp/policy.schema.ts";

export default function policyCommand(pi: ExtensionAPI): void {
  pi.registerCommand("policy", {
    description: "Show, inspect, or re-sign the wallet policy (~/.pi/wallet/policy.json)",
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
              "Run /policy sign after editing the file.",
            ].join("\n"),
            "info",
          );
        } catch (error) {
          ctx.ui.notify(policyError(error), "error");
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
            `Allow unverified: ${String(parsed.data.contacts.allowUnverified)}`,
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
          "       /policy sign       re-sign the edited policy\n" +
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
