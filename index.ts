/**
 * Single Pi plugin entry point.
 *
 * Bundles the contact book / permission UI, Jazz (native notifications),
 * Optimus (Jev agent guardrail), Cybertron
 * (filesystem/network sandbox), Megatron (wallet approval bridge), and the
 * wallet policy command.
 *
 * Run the whole plugin with:
 *
 *   pi -e /path/to/this/repo/index.ts
 *
 * or install the package and let `pi.extensions` load this file.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import contactbook from "./contactbook/src/index.ts";
import audit from "./audit/index.ts";
import jazz from "./notifications/src/index.ts";
import optimus from "./optimus/src/index.ts";
import policyCommand from "./policy-command.ts";
import cybertron from "./cybertron/index.ts";
import walletApprovalBridge from "./wallet/approval-bridge.ts";
import walletStatusFooter from "./wallet/status-footer.ts";
import networksWalletsCommands from "./wallet/networks-wallets-commands.ts";
import automations from "./automations/src/index.ts";
import { configurePiTor } from "./pi-tor.ts";

export default function piIntegration(pi: ExtensionAPI): void {
  // Apply the user's saved Tor choice before Cybertron reads its proxy config,
  // and route Pi's own LLM/Jev traffic through the same SOCKS5 proxy. The wallet
  // MCP applies the same file independently at its own startup.
  configurePiTor();
  // Audit blocks ([egress], [optimus]). Registered first so its context
  // filter is in place before any other extension can add messages, and before
  // Optimus runs.
  audit(pi);
  optimus(pi);
  cybertron(pi);
  contactbook(pi);
  walletApprovalBridge(pi, walletStatusFooter(pi));
  networksWalletsCommands(pi);
  jazz(pi);
  policyCommand(pi);
  // Registered last: it emits wallet-bound prompts and can be driven by the
  // agent through codemode tools, so every other extension is already in place.
  automations(pi);
}
