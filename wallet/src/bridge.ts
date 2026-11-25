import { homedir } from "node:os";
import { join } from "node:path";

export interface ApprovalBridgeInfo {
  url: string;
  token: string;
  pid?: number;
}

/** Where Pi writes the local approval bridge endpoint. Both sides read this. */
export function approvalBridgeFile(env: NodeJS.ProcessEnv = process.env): string {
  return (
    env.WALLET_APPROVAL_BRIDGE ??
    join(homedir(), ".pi", "wallet", "approval.json")
  );
}
