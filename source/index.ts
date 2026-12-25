/**
 * Single Pi plugin entry point.
 *
 * Bundles the contact book / permission UI, native notifications, Decision Hook
 * (Jev agent guardrail), the Sandbox (filesystem/network), the wallet
 * approval bridge, wallet policy commands, and zkAPI (spending guard for
 * private paid AI calls).
 *
 * Run the whole plugin with:
 *
 *   pi -e /path/to/this/repo/index.ts
 *
 * or install the package and let `pi.extensions` load this file.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// First: map pre-rename OPTIMUS_* settings to DECISION_HOOK_* before any package reads them.
import "./packages/decision-hook/src/legacy-env.ts";
import { completeSafesignArgumentsOnTab } from "./command-completions.ts";
import { SafesignCommandEditor } from "./command-editor.ts";
import contactbook from "./packages/contactbook/src/index.ts";
import audit from "./packages/audit/index.ts";
import notifications from "./packages/notifications/src/index.ts";
import decisionHook from "./packages/decision-hook/src/index.ts";
import policyCommand from "./policy-command.ts";
import sandbox from "./packages/sandbox/index.ts";
import walletApprovalBridge from "./packages/wallet/approval-bridge.ts";
import walletStatusFooter from "./packages/wallet/status-footer.ts";
import networksWalletsCommands from "./packages/wallet/networks-wallets-commands.ts";
import automations from "./packages/automations/src/index.ts";
import zkapi from "./packages/zkapi/src/index.ts";
import { configurePiTor } from "./pi-tor.ts";

export default function piIntegration(pi: ExtensionAPI): void {
    // Apply the user's saved Tor choice before Sandbox reads its proxy config,
    // and route Pi's own LLM/Jev traffic through the same SOCKS5 proxy. The wallet
    // MCP applies the same file independently at its own startup.
    configurePiTor();
    // Audit blocks ([egress], [decision-hook]). Registered first so its context
    // filter is in place before any other extension can add messages, and before
    // Decision Hook runs.
    audit(pi);
    decisionHook(pi);
    sandbox(pi);
    contactbook(pi);
    walletApprovalBridge(pi, walletStatusFooter(pi));
    networksWalletsCommands(pi);
    notifications(pi);
    policyCommand(pi);
    // zkAPI spending guard for zkapi_delegate (from zkapi-clientd's MCP server):
    // after Decision Hook and Sandbox, so a call they block never charges the budget.
    zkapi(pi);
    // Registered last: it emits wallet-bound prompts and can be driven by the
    // agent through codemode tools, so every other extension is already in place.
    automations(pi);
    pi.on("session_start", (_event, ctx) => {
        if (!ctx.hasUI) return;
        ctx.ui.addAutocompleteProvider?.(completeSafesignArgumentsOnTab);
        if (!ctx.ui.getEditorComponent?.()) {
            ctx.ui.setEditorComponent?.(
                (tui, theme, keybindings) => new SafesignCommandEditor(tui, theme, keybindings),
            );
        }
    });
}
