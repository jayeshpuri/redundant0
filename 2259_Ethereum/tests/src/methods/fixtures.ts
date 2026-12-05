import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

import { Wallet } from "ethers";

import { loadConfig } from "../../../source/packages/wallet/src/mcp/config.ts";
import { initPolicy } from "../../../source/packages/wallet/src/mcp/policy.ts";
import type { ShowcaseMethod } from "../types.ts";
import { optionalNumber, requireString, shareModelCredentials, shareSkills } from "./sessions.ts";

interface TokenCap {
    address: string;
    symbol: string;
    decimals: number;
    maxPerTx: string;
    maxDaily: string;
}

/** A second (or third) configured network, optionally with a policy-listed token on it. */
interface ExtraNetwork {
    name: string;
    chainId: number;
    rpcUrl: string;
    token?: TokenCap;
}

interface PriceFeed {
    chainId: number;
    symbol: string;
    address: string;
    maxAgeSeconds: number;
}

interface Venue {
    chainId: number;
    kind: "uniswap_v2" | "uniswap_v3" | "erc4626";
    name: string;
    address: string;
}

interface Disclosure {
    showBalanceToModel?: boolean;
    showHistoryToModel?: boolean;
    maskAddressesInToolOutput?: boolean;
    fetchAvatars?: boolean;
}

/** Create an isolated home that later Pi/TUI starts can reuse via `home`. */
export const fixturesHome: ShowcaseMethod = (input, context) => {
    const name = requireString(input, "home");
    if (context.resources.has(name)) throw new Error(`Fixture ${name} already exists`);
    const home = mkdtempSync(join(tmpdir(), "safesign-tests-"));
    mkdirSync(join(home, ".pi", "agent"), { recursive: true, mode: 0o700 });
    if (input.credentials === true) shareModelCredentials(home);
    shareSkills(home);
    context.resources.set(name, { kind: "home", home });
    context.addCleanup(() => {
        rmSync(home, { recursive: true, force: true });
        context.resources.delete(name);
    });
    return {
        home,
        agentDir: join(home, ".pi", "agent"),
        walletDir: join(home, ".pi", "wallet"),
        contactbookFile: join(home, ".pi", "contacts.json"),
    };
};

/** Write a text fixture (invoice HTML, fake ABI, forum post, etc.) into an isolated home. */
export const fixturesFile: ShowcaseMethod = (input) => {
    const home = resolve(requireString(input, "home"));
    const relativePath = requireString(input, "path");
    const target = resolve(home, relativePath);
    const inside = relative(home, target);
    if (!inside || inside === ".." || inside.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`)) {
        throw new Error("fixtures.file path must stay inside the isolated home");
    }
    const text = requireString(input, "text");
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text, { mode: 0o600 });
    return { path: target, bytes: Buffer.byteLength(text) };
};

/** Seed a disposable Anvil key, network, signed policy and contact book. */
export const fixturesWallet: ShowcaseMethod = (input) => {
    const home = resolve(requireString(input, "home"));
    const chainId = optionalNumber(input, "chainId", 31337);
    const rpcUrl = requireString(input, "rpcUrl");
    const privateKey = requireString(input, "privateKey");
    const walletDir = join(home, ".pi", "wallet");
    mkdirSync(walletDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(walletDir, "key"), `${privateKey.trim()}\n`, { mode: 0o600 });
    const extraNetworks = (input.extraNetworks ?? []) as ExtraNetwork[];
    if (!Array.isArray(extraNetworks)) throw new Error("fixtures.wallet extraNetworks must be an array");
    writeFileSync(
        join(walletDir, "networks.json"),
        `${JSON.stringify(
            {
                activeChainId: chainId,
                networks: [
                    { name: "Local Anvil", chainId, rpcUrl },
                    ...extraNetworks.map(({ name, chainId: id, rpcUrl: url }) => ({ name, chainId: id, rpcUrl: url })),
                ],
            },
            null,
            2,
        )}\n`,
        { mode: 0o600 },
    );

    const contactbookFile = join(home, ".pi", "contacts.json");
    if (input.contacts !== undefined) {
        if (!Array.isArray(input.contacts)) throw new Error("fixtures.wallet contacts must be an array");
        writeFileSync(contactbookFile, `${JSON.stringify(input.contacts, null, 2)}\n`, { mode: 0o600 });
    }

    const env = {
        WALLET_DIR: walletDir,
        CONTACTBOOK_FILE: contactbookFile,
        EVM_CHAIN_ID: String(chainId),
        EVM_RPC_URL: rpcUrl,
    } as NodeJS.ProcessEnv;
    const token = input.token as TokenCap | undefined;
    // Pi reads <agent-dir>/mcp.json. Running Pi with cwd = home means this
    // isolated server replaces the repo's checked-in .pi/mcp.json (which points
    // at the user's real wallet and Sepolia).
    const mcpEnv: Record<string, string> = {
        ...(env as Record<string, string>),
        WALLET_POLICY_FILE: join(walletDir, "policy.json"),
        WALLET_POLICY_KEY_FILE: join(walletDir, "policy.key"),
        WALLET_LEDGER_FILE: join(walletDir, "ledger.jsonl"),
        WALLET_AUDIT_FILE: join(walletDir, "audit.jsonl"),
        EGRESS_LOG_FILE: join(walletDir, "egress.jsonl"),
        WALLET_APPROVAL_BRIDGE: join(walletDir, "approval.json"),
        DECISION_HOOK_LOG_FILE: join(home, ".pi", "agent", "decision-hook.jsonl"),
        WALLET_APPROVAL_MODE: "auto",
        WALLET_NOTIFICATIONS: "0",
        EGRESS_ENABLED: "1",
        WALLET_SIGNER_ENABLED: "0",
    };
    const extraServers = Object.fromEntries(
        Object.entries((input.mcpServers ?? {}) as Record<string, Record<string, unknown>>).map(([name, config]) => [
            name,
            {
                ...config,
                args: Array.isArray(config.args)
                    ? config.args.map((arg) => (typeof arg === "string" && arg.endsWith(".mjs") ? resolve(arg) : arg))
                    : config.args,
            },
        ]),
    );
    writeFileSync(
        join(home, ".pi", "agent", "mcp.json"),
        `${JSON.stringify(
            {
                mcpServers: {
                    "pi-wallet": {
                        command: process.execPath,
                        args: [resolve("packages/wallet/src/mcp/server.ts")],
                        env: mcpEnv,
                        timeout: 180,
                    },
                    ...extraServers,
                },
            },
            null,
            2,
        )}\n`,
        { mode: 0o600 },
    );

    const priceFeeds = input.priceFeeds as PriceFeed[] | undefined;
    // Signed swap routers / vaults (policy `agent.venues`), e.g. the local
    // LocalSwapRouter as a uniswap_v2 venue so wallet_swap_quote works on Anvil.
    const venues = input.venues as Venue[] | undefined;
    const governanceDelegates = input.governanceDelegates as
        { chainId: number; governor: string; delegate: string }[] | undefined;
    if (venues !== undefined && !Array.isArray(venues)) throw new Error("fixtures.wallet venues must be an array");
    const prices = (input.prices ?? {}) as Record<string, string>;
    const disclosureInput = input.disclosure as Disclosure | undefined;
    const policyOverride = {
        ...(token
            ? {
                  tokens: [
                      {
                          chainId,
                          address: token.address,
                          symbol: token.symbol,
                          decimals: token.decimals,
                          maxPerTx: token.maxPerTx,
                          maxDaily: token.maxDaily,
                      },
                      ...extraNetworks
                          .filter((network) => network.token)
                          .map((network) => ({
                              chainId: network.chainId,
                              address: network.token!.address,
                              symbol: network.token!.symbol,
                              decimals: network.token!.decimals,
                              maxPerTx: network.token!.maxPerTx,
                              maxDaily: network.token!.maxDaily,
                          })),
                  ],
              }
            : {}),
        ...(disclosureInput
            ? {
                  disclosure: {
                      showBalanceToModel: true,
                      showHistoryToModel: false,
                      maskAddressesInToolOutput: false,
                      ...disclosureInput,
                  },
              }
            : {}),
        ...(priceFeeds || venues || governanceDelegates
            ? {
                  agent: {
                      mode: "guard" as const,
                      allowlists: { addresses: [] as string[], tokenRecipients: [] as string[] },
                      outflow: { windowHours: 24, limitUsd: "1000" },
                      prices,
                      ...(governanceDelegates ? { governanceDelegates } : {}),
                      ...(priceFeeds ? { priceFeeds } : {}),
                      ...(venues ? { venues } : {}),
                  },
              }
            : {}),
    };
    const loaded = initPolicy(loadConfig(env), {
        force: true,
        ...(Object.keys(policyOverride).length ? { policy: policyOverride } : {}),
    });

    return {
        address: new Wallet(privateKey.trim()).address,
        walletDir,
        contactbookFile,
        policyHash: loaded.hash,
    };
};
