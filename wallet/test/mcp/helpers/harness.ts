/** Shared helpers for MCP tests: a fake Pi approval bridge and an MCP client for the wallet server. */
import { writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { validApprovalRequest } from "../../../approval-bridge.ts";
import { ApprovedIdRegistry, startSecretBridge, type SecretBridge } from "../../../secret-bridge.ts";
import type { MaskedPromptCtx } from "../../../secret-prompt-ui.ts";

export { TEST_ADDR_0, TEST_ADDR_1, TEST_ADDR_2, TEST_ADDR_3, TEST_KEY_0, TEST_KEY_1 } from "./fake-chain.ts";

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

/** The password the fake Pi prompt types. Tests can change it per case. */
export const TEST_WALLET_PASSWORD = "test wallet password 7";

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
  /** Unix socket the wallet asks for the password on, as Pi would serve it. */
  secretSocket: string;
  /** What the fake prompt types. Set to a wrong value to test refusal. */
  password: string;
  /** Password prompts the wallet asked for, in order. Never holds a secret. */
  prompts: Array<{ title: string; lines: string[] }>;
  /** When set, the fake prompt cancels (Esc) instead of typing the password. */
  cancelPrompts: boolean;
  close(): Promise<void>;
}

/**
 * Fake Pi: the approval bridge AND the password prompt channel.
 *
 * The prompt side runs the real `startSecretBridge` against a fake TUI
 * context, so these tests exercise the actual approved-id registry, the
 * actual socket protocol and the actual masked component - the component is
 * driven by feeding it keystrokes, exactly as a terminal would.
 */
export async function startFakeBridge(dir: string): Promise<FakeBridge> {
  const token = "test-bridge-token";
  const approvedIds = new ApprovedIdRegistry();
  let secrets: SecretBridge | undefined;
  const bridge: FakeBridge = {
    file: join(dir, "approval-bridge.json"),
    seen: [],
    decisions: [],
    rejected: [],
    secretSocket: join(dir, "secret.sock"),
    password: TEST_WALLET_PASSWORD,
    prompts: [],
    cancelPrompts: false,
    close: async () => {},
  };

  /** A TUI that types `bridge.password` into whatever component is shown. */
  const fakeCtx: MaskedPromptCtx = {
    hasUI: true,
    mode: "tui",
    ui: {
      notify: () => {},
      custom: <T,>(
        render: (
          tui: unknown,
          theme: unknown,
          keybindings: unknown,
          done: (value?: T) => void,
        ) => object,
      ): Promise<T | undefined> =>
        new Promise<T | undefined>((resolve) => {
          const component = render(
            {},
            { fg: (_token: string, text: string) => text },
            { matches: () => false },
            (value?: T) => resolve(value),
          ) as {
            render(width: number): string[];
            handleInput(data: string): void;
            dispose?(): void;
          };
          // Read it once, the way a terminal would, so a component that
          // throws on render fails the test.
          const shown = component.render(80);
          bridge.prompts.push({ title: shown[0]?.trim() ?? "", lines: shown.slice(1).map((line) => line.trim()) });
          // Nothing rendered may contain the secret: it is typed after this.
          for (const line of shown) {
            if (line.includes(bridge.password)) throw new Error("the masked prompt echoed the secret");
          }
          if (bridge.cancelPrompts) {
            component.handleInput("\u001b");
            return;
          }
          for (const char of bridge.password) component.handleInput(char);
          component.handleInput("\r");
        }),
    },
  };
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
        .then(() => {
          const allowed = ok && (bridge.decisions.shift() ?? false);
          // Exactly what Pi does: remember the ids of an allowed card, so the
          // wallet may ask for the password that signs those payloads.
          if (allowed) {
            for (const id of (parsed.requestIds as string[] | undefined) ?? []) {
              approvedIds.remember(id, String(parsed.actionTitle ?? "approved action"));
            }
          }
          res.end(JSON.stringify({ allowed }));
        })
        .catch((error: unknown) => {
          res.statusCode = 500;
          res.end(JSON.stringify({ error: `beforeDecision failed: ${String(error)}` }));
        });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  writeFileSync(bridge.file, JSON.stringify({ url: `http://127.0.0.1:${port}`, token }), { mode: 0o600 });

  secrets = await startSecretBridge({
    registry: approvedIds,
    ctx: () => fakeCtx,
    socketPath: bridge.secretSocket,
  });

  bridge.close = async () => {
    secrets?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return bridge;
}

/**
 * Build the wallet a test will use: an encrypted vault with `privateKey`
 * imported as the selected account, locked, with no password anywhere on
 * disk. This goes through the test-only fixture API, never through a release
 * secret path - there is no longer any such path to go through.
 */
export async function setupTestWallet(
  walletDir: string,
  options: { privateKey?: string; password?: string; env?: Record<string, string | undefined> } = {},
): Promise<{ address: string; password: string; recoveryPhrase: string }> {
  const { createTestVault } = await import("../../../src/vault/testing.ts");
  const { VaultService } = await import("../../../src/vault/service.ts");
  const password = options.password ?? TEST_WALLET_PASSWORD;
  const env = { ...process.env, WALLET_VAULT_SCRYPT_N: "1024", ...(options.env ?? {}) } as NodeJS.ProcessEnv;
  const { recoveryPhrase } = await createTestVault({ walletDir, password, label: "main", env });
  const vault = new VaultService({ walletDir, env });
  if (options.privateKey) {
    const imported = await vault.importAccount(options.privateKey, password, { label: "test key" });
    return { address: imported.address, password, recoveryPhrase };
  }
  return { address: vault.selectedAccount()!.address, password, recoveryPhrase };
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
