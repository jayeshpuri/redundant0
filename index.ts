/**
 * Single Pi plugin entry point.
 *
 * Bundles the contact book / permission UI, native notifications, the PII
 * guard, the filesystem/network sandbox, and the wallet policy command.
 *
 * Run the whole plugin with:
 *
 *   pi -e /path/to/pi-integration/index.ts
 *
 * or install the package and let `pi.extensions` load this file.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import contactbook from "./contactbook/src/index.ts";
import notifications from "./notifications/src/index.ts";
import optimus from "./optimus/src/index.ts";
// import piiGuard from "./pii/src/index.ts";
import policyCommand from "./policy-command.ts";
import cybertron from "./cybertron/index.ts";
import transactionMode from "./transaction-mode/extension.ts";
import walletApprovalBridge from "./wallet/approval-bridge.ts";

export default function piIntegration(pi: ExtensionAPI): void {
  // Restore PII placeholders before the sandbox inspects tool arguments.
  // piiGuard(pi);
  optimus(pi);
  transactionMode(pi);
  cybertron(pi);
  contactbook(pi);
  walletApprovalBridge(pi);
  notifications(pi);
  policyCommand(pi);
}
