/**
 * Single Pi plugin entry point.
 *
 * Bundles the contact book / permission UI, Jazz (native notifications),
 * Optimus (Jev agent guardrail), Arcee (rules-based PII guard), Cybertron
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
import arcee from "./pii/src/index.ts";
import policyCommand from "./policy-command.ts";
import cybertron from "./cybertron/index.ts";
import walletApprovalBridge from "./wallet/approval-bridge.ts";
import walletStatusFooter from "./wallet/status-footer.ts";
import networksWalletsCommands from "./wallet/networks-wallets-commands.ts";

export default function piIntegration(pi: ExtensionAPI): void {
  // Audit blocks ([egress], [pii], [optimus]). Registered first so its context
  // filter is in place before any other extension can add messages, and before
  // Optimus runs.
  audit(pi);
  // Optimus before Arcee: Jev judges tool calls with PII placeholders, not
  // the raw values Arcee restores for the wallet tools.
  optimus(pi);
  // Restore PII placeholders before the sandbox inspects tool arguments.
  arcee(pi);
  cybertron(pi);
  contactbook(pi);
  walletApprovalBridge(pi, walletStatusFooter(pi));
  networksWalletsCommands(pi);
  jazz(pi);
  policyCommand(pi);
}
