/** Shared helpers for MCP tests that need Anvil and a fake Pi approval bridge. */
import { spawn, type ChildProcess } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { validApprovalRequest } from "../../../approval-bridge.ts";

export const ANVIL_KEY_0 = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
export const ANVIL_ADDR_0 = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
export const ANVIL_ADDR_1 = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
export const ANVIL_ADDR_2 = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
export const ANVIL_ADDR_3 = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";

// Non-login shells may lack Foundry on PATH; use its standard install location.
{
  const { existsSync } = await import("node:fs");
  const { homedir } = await import("node:os");
  const bin = join(homedir(), ".foundry", "bin");
  if (!(process.env.PATH ?? "").split(":").includes(bin) && existsSync(join(bin, "anvil"))) {
    process.env.PATH = `${bin}:${process.env.PATH ?? ""}`;
  }
}

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as AddressInfo;
      server.close(() => resolve(address.port));
    });
  });
}

async function waitForRpc(url: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      });
      if (response.ok) return;
    } catch {
      // still starting
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("anvil did not become ready");
}

export async function startAnvil(chainId = 31337, extra: string[] = []): Promise<{ child: ChildProcess; url: string }> {
  const port = await freePort();
  const child = spawn("anvil", ["--port", String(port), "--chain-id", String(chainId), "--silent", ...extra], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  const url = `http://127.0.0.1:${port}`;
  try {
    await waitForRpc(url);
  } catch (error) {
    child.kill("SIGKILL");
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${stderr}`);
  }
  return { child, url };
}

export async function stopAnvil(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  await new Promise<void>((resolve) => child.once("exit", () => resolve()));
}

export interface FakeBridge {
  file: string;
  /** Requests the wallet sent to the approval window, in order. */
  seen: Array<Record<string, unknown>>;
  /** Next decisions; when empty the bridge denies. */
  decisions: boolean[];
  /** Requests the real Pi bridge would reject as malformed (answered 400, no decision used). */
  rejected: Array<Record<string, unknown>>;
  /** Runs (once, then cleared) while the window is "open", before the decision is returned. */
  beforeDecision?: () => Promise<void> | void;
  close(): Promise<void>;
}

/** Fake Pi approval bridge: answers from `decisions` and records every request. */
export async function startFakeBridge(dir: string): Promise<FakeBridge> {
  const token = "test-bridge-token";
  const bridge: FakeBridge = { file: join(dir, "approval-bridge.json"), seen: [], decisions: [], rejected: [], close: async () => {} };
  const server: Server = createHttpServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      const ok = req.headers.authorization === `Bearer ${token}`;
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(body) as Record<string, unknown>;
      } catch {
        // recorded as empty
      }
      bridge.seen.push(parsed);
      res.setHeader("content-type", "application/json");
      // Same validation as the real Pi bridge, so a request it would refuse
      // (e.g. an over-long 0zk recipient) fails here instead of passing silently.
      if (!validApprovalRequest(parsed)) {
        bridge.rejected.push(parsed);
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "invalid approval request" }));
        return;
      }
      const hook = bridge.beforeDecision;
      bridge.beforeDecision = undefined;
      Promise.resolve(hook?.())
        .then(() => res.end(JSON.stringify({ allowed: ok && (bridge.decisions.shift() ?? false) })))
        .catch((error: unknown) => {
          res.statusCode = 500;
          res.end(JSON.stringify({ error: `beforeDecision failed: ${String(error)}` }));
        });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  writeFileSync(bridge.file, JSON.stringify({ url: `http://127.0.0.1:${port}`, token }), { mode: 0o600 });
  bridge.close = () => new Promise<void>((resolve) => server.close(() => resolve()));
  return bridge;
}

export async function connect(env: Record<string, string | undefined>): Promise<Client> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [new URL("../../../src/mcp/server.ts", import.meta.url).pathname],
    env: Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined)) as Record<string, string>,
    stderr: "pipe",
  });
  const client = new Client({ name: "wallet-test", version: "0.1.0" });
  await client.connect(transport);
  return client;
}

export async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const response = (await client.callTool({ name, arguments: args })) as {
    content?: Array<{ text?: string }>;
    isError?: boolean;
  };
  const value = JSON.parse(response.content?.[0]?.text ?? "{}") as Record<string, unknown>;
  return Object.assign(value, { __isError: Boolean(response.isError) });
}
