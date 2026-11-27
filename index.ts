/**
 * Single Pi plugin entry point.
 *
 * Bundles the contact book / permission UI, Jazz (native notifications),
 * Optimus (Jev agent guardrail), Cybertron (filesystem/network sandbox),
 * Megatron (wallet approval bridge), and the wallet policy command. Arcee
 * (PII guard) is currently disabled below.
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
// import arcee from "./pii/src/index.ts";
import policyCommand from "./policy-command.ts";
import cybertron from "./cybertron/index.ts";
import walletApprovalBridge from "./wallet/approval-bridge.ts";
import walletHelp from "./wallet/help-command.ts";
import walletStatusFooter from "./wallet/status-footer.ts";

export default function piIntegration(pi: ExtensionAPI): void {
  // Audit blocks ([egress], [pii], [optimus]). Registered first so its context
  // filter is in place before any other extension can add messages, and before
  // Optimus runs.
  audit(pi);
  // Restore PII placeholders before the sandbox inspects tool arguments.
  // arcee(pi);
  optimus(pi);
  cybertron(pi);
  contactbook(pi);
  walletApprovalBridge(pi, walletStatusFooter(pi));
  jazz(pi);
  policyCommand(pi);
  walletHelp(pi);
}
