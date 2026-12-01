/**
 * Put the demo's vault and MetaMask's Delegation Framework
 * on Sepolia, deployed from the wallet's own selected account.
 *
 *   MockVault (ERC-4626 over Sepolia USDC)       packages/wallet/contracts/out (forge build)
 *   EntryPoint, DelegationManager, EIP7702StatelessDeleGator + 9 enforcers
 *                                                 pinned @metamask/delegation-abis bytecode
 *
 * The account key is decrypted in this process only (AccountStore.privateKeyFor)
 * and never printed or written. Deployments bypass the wallet's policy engine, so
 * the human confirms them on the terminal first (y/N, TTY only). Progress goes to
 * <WALLET_DIR>/deployments.json after every contract, so an interrupted run
 * resumes; a second run deploys nothing. The next `make demo` then signs the
 * vault venue and the delegation section into the policy.
 *
 *   npx tsx packages/wallet/scripts/live/deploy.ts [--seed-vault]
 *   (with the env sourced: ~/.pi/wallet/env.sh)
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import {
    Contract,
    ContractFactory,
    JsonRpcApiProvider,
    JsonRpcProvider,
    NonceManager,
    Wallet,
    formatEther,
    formatUnits,
    getAddress,
    isAddress,
    type Signer,
} from "ethers";

import { assertTestnetChain } from "../../src/testnet.ts";
import { bootProcessTor } from "../../src/shielded/tor.ts";
// @ts-expect-error -- plain ESM script without type declarations
import { DELEGATION_CONTRACTS, deployDelegation } from "./deploy-delegation.mjs";

export const SEPOLIA_USDC = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
const VAULT_ARTIFACT = fileURLToPath(new URL("../../contracts/out/MockVault.sol/MockVault.json", import.meta.url));
const SEED_DEPOSIT = 5_000_000n; // 5 USDC
const SEED_YIELD = 1_000_000n; // 1 USDC
const ERC20 = [
    "function balanceOf(address) view returns (uint256)",
    "function allowance(address,address) view returns (uint256)",
    "function approve(address,uint256) returns (bool)",
];
const VAULT = [
    "function deposit(uint256,address) returns (uint256)",
    "function addYield(uint256)",
    "function totalSupply() view returns (uint256)",
];

export interface Deployments {
    chainId: number;
    deployer: string;
    vault?: string;
    /** Contract name -> address, filled as each delegation contract is mined. */
    delegationProgress?: Record<string, string>;
    delegation?: {
        entryPoint: string;
        delegationManager: string;
        statelessDeleGator: string;
        enforcers: Record<string, string>;
    };
    vaultSeeded?: boolean;
    txs: Record<string, string>;
    updatedAt: string;
}

export interface LiveDeployOptions {
    signer: Signer;
    chainId: number;
    deploymentsFile: string;
    usdc?: string;
    seedVault?: boolean;
    /** Shown the plan; resolves true to go ahead. Nothing is sent before it does. */
    confirm: (summary: string) => Promise<boolean>;
    log?: (message: string) => void;
}

export function readDeployments(file: string): Deployments | undefined {
    if (!existsSync(file)) return undefined;
    const value = JSON.parse(readFileSync(file, "utf8")) as Deployments;
    if (!value || typeof value !== "object" || typeof value.chainId !== "number") {
        throw new Error(`${file} is not a deployments file`);
    }
    return value;
}

function writeDeployments(file: string, value: Deployments): void {
    value.updatedAt = new Date().toISOString();
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, file);
}

function vaultFactory(signer: Signer): ContractFactory {
    if (!existsSync(VAULT_ARTIFACT)) {
        throw new Error(
            `MockVault is not compiled (${VAULT_ARTIFACT}). Run: forge build --root packages/wallet/contracts`,
        );
    }
    const artifact = JSON.parse(readFileSync(VAULT_ARTIFACT, "utf8")) as {
        abi: unknown[];
        bytecode: { object: string };
    };
    return new ContractFactory(artifact.abi as never, artifact.bytecode.object, signer);
}

/** Rough upper bound for a CREATE: base + calldata + code deposit at 200 gas per byte. */
function deployGasBound(initcodeHex: string): bigint {
    const bytes = BigInt((initcodeHex.length - 2) / 2);
    return 53_000n + bytes * 16n + bytes * 200n;
}

export async function runLiveDeploy(options: LiveDeployOptions): Promise<Deployments | undefined> {
    const log = options.log ?? ((message: string) => console.log(message));
    const provider = options.signer.provider;
    if (!provider) throw new Error("the deployer signer has no provider");
    // Ask the wire, not getNetwork(): the CLI's provider is pinned with
    // staticNetwork, which echoes the configured chain back even for an RPC on
    // another network or a closed port (#14). Nothing is read or sent before this.
    if (!(provider instanceof JsonRpcApiProvider)) {
        throw new Error("live deploy needs a JSON-RPC provider so it can verify the RPC's chain ID");
    }
    const rpcChainId = Number(BigInt(await provider.send("eth_chainId", [])));
    assertTestnetChain(rpcChainId, "live deploy");
    if (rpcChainId !== options.chainId) {
        throw new Error(`RPC is chain ${rpcChainId}, but the live wallet is pinned to ${options.chainId}`);
    }
    const deployer = await options.signer.getAddress();
    const usdcAddress = options.usdc ?? SEPOLIA_USDC;
    const hasCode = async (address: string) => (await provider.getCode(address)) !== "0x";

    const previous = readDeployments(options.deploymentsFile);
    if (previous && previous.chainId !== options.chainId) {
        throw new Error(`${options.deploymentsFile} is for chain ${previous.chainId}, not ${options.chainId}`);
    }
    // Resume only what this same account deployed: live.py signs these contracts
    // into the policy as trusted, so a file from another deployer must never be
    // extended (or reported as "already deployed") under this account's name.
    if (previous) {
        const recorded =
            typeof previous.deployer === "string" && isAddress(previous.deployer)
                ? getAddress(previous.deployer)
                : undefined;
        if (recorded !== getAddress(deployer)) {
            throw new Error(
                `${options.deploymentsFile} was written by ${recorded ?? "an unknown deployer"}, not ${deployer} (your selected account). ` +
                    "Select that account again, or move the file aside to deploy fresh contracts from this one.",
            );
        }
    }
    const state: Deployments = previous ?? { chainId: options.chainId, deployer, txs: {}, updatedAt: "" };

    const vaultMissing = !(state.vault && (await hasCode(state.vault)));
    const delegationMissing: string[] = [];
    for (const name of DELEGATION_CONTRACTS as string[]) {
        const address = state.delegationProgress?.[name];
        if (!(address && (await hasCode(address)))) delegationMissing.push(name);
    }
    const seed = Boolean(options.seedVault) && !state.vaultSeeded;
    if (!vaultMissing && delegationMissing.length === 0 && !seed) {
        log(`Everything is already deployed on chain ${options.chainId} (see ${options.deploymentsFile}).`);
        return state;
    }

    // Plan and cost, before anything is sent.
    let gas = 0n;
    if (vaultMissing)
        gas += deployGasBound(
            (await vaultFactory(options.signer).getDeployTransaction(usdcAddress, "Mock Vault USDC", "mvUSDC")).data,
        );
    const bytecode = (await import("@metamask/delegation-abis/bytecode")) as unknown as Record<string, string>;
    for (const name of delegationMissing) gas += deployGasBound(bytecode[name] ?? "0x");
    if (seed) gas += 250_000n;
    const fees = await provider.getFeeData();
    const pricePerGas = fees.maxFeePerGas ?? fees.gasPrice ?? 0n;
    const cost = gas * pricePerGas;
    const balance = await provider.getBalance(deployer);
    const usdc = new Contract(usdcAddress, ERC20, options.signer);
    if (seed) {
        const usdcBalance = (await usdc.getFunction("balanceOf")(deployer)) as bigint;
        if (usdcBalance < SEED_DEPOSIT + SEED_YIELD) {
            throw new Error(
                `--seed-vault needs ${formatUnits(SEED_DEPOSIT + SEED_YIELD, 6)} USDC; ${deployer} has ${formatUnits(usdcBalance, 6)}`,
            );
        }
    }
    const lines = [
        `Live deploy on chain ${options.chainId} from ${deployer} (your wallet's selected account)`,
        ...(vaultMissing ? ["  MockVault (ERC-4626 over Sepolia USDC)"] : []),
        ...(delegationMissing.length
            ? [`  Delegation Framework: ${delegationMissing.length} contract(s): ${delegationMissing.join(", ")}`]
            : []),
        ...(seed
            ? [
                  `  Seed the vault: deposit ${formatUnits(SEED_DEPOSIT, 6)} USDC + ${formatUnits(SEED_YIELD, 6)} USDC yield`,
              ]
            : []),
        `  Gas: at most ~${gas.toLocaleString("en-US")} at ${formatUnits(pricePerGas, "gwei")} gwei = ~${formatEther(cost)} ETH`,
        `  Balance: ${formatEther(balance)} ETH`,
    ];
    if (balance < cost)
        lines.push(
            "  WARNING: the balance is below the upper-bound cost; some deploys may fail. Top up from a faucet first.",
        );
    if (!(await options.confirm(lines.join("\n")))) {
        log("Declined: nothing was deployed.");
        return undefined;
    }

    const sender = new NonceManager(options.signer);
    if (vaultMissing) {
        const vault = await vaultFactory(sender).deploy(usdcAddress, "Mock Vault USDC", "mvUSDC");
        await vault.waitForDeployment();
        state.vault = await vault.getAddress();
        state.vaultSeeded = false;
        const hash = vault.deploymentTransaction()?.hash;
        if (hash) state.txs.MockVault = hash;
        writeDeployments(options.deploymentsFile, state);
        log(`MockVault ${state.vault}`);
    }
    if (delegationMissing.length) {
        state.delegationProgress ??= {};
        const deployed = await deployDelegation(sender, {
            existing: state.delegationProgress,
            hasCode,
            log,
            onDeployed: (name: string, address: string, txHash?: string) => {
                state.delegationProgress![name] = address;
                if (txHash) state.txs[name] = txHash;
                writeDeployments(options.deploymentsFile, state);
            },
        });
        state.delegation = deployed;
        writeDeployments(options.deploymentsFile, state);
    }
    if (Boolean(options.seedVault) && !state.vaultSeeded && state.vault) {
        const vault = new Contract(state.vault, VAULT, sender);
        await (await usdc.connect(sender).getFunction("approve")(state.vault, SEED_DEPOSIT + SEED_YIELD)).wait();
        await (await vault.getFunction("deposit")(SEED_DEPOSIT, deployer)).wait();
        await (await vault.getFunction("addYield")(SEED_YIELD)).wait();
        state.vaultSeeded = true;
        writeDeployments(options.deploymentsFile, state);
        log(`Seeded the vault with ${formatUnits(SEED_DEPOSIT, 6)} USDC + ${formatUnits(SEED_YIELD, 6)} USDC yield`);
    }
    log(`Saved ${options.deploymentsFile}. Run \`make demo\` to sign these into the policy.`);
    return state;
}

async function main(): Promise<void> {
    const args = process.argv.slice(2);
    const unknown = args.filter((arg) => arg !== "--seed-vault");
    if (unknown.length) throw new Error(`unknown argument(s): ${unknown.join(" ")} (only --seed-vault)`);
    if (!process.stdin.isTTY)
        throw new Error("live deploy asks for confirmation on a terminal; run it from an interactive shell");

    const { loadConfig } = await import("../../src/mcp/config.ts");
    const { openPublicStore } = await import("../../src/cli/accounts.ts");
    const config = loadConfig();
    const { store } = await openPublicStore(false);
    const account = store.selected();
    if (!account) throw new Error("no wallet account yet: source the live environment and run `pi-wallet init` first");
    const provider = new JsonRpcProvider(config.rpcUrl, config.chainId, { staticNetwork: true, cacheTimeout: -1 });
    const signer = new Wallet(await store.privateKeyFor(account.address), provider);

    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
        await runLiveDeploy({
            signer,
            chainId: config.chainId,
            deploymentsFile: join(config.walletDir, "deployments.json"),
            seedVault: args.includes("--seed-vault"),
            confirm: async (summary) => {
                console.log(summary);
                const answer = await rl.question("Deploy these to Sepolia now? [y/N] ");
                return /^y(es)?$/i.test(answer.trim());
            },
        });
    } finally {
        rl.close();
    }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    // As a script (not when tests import it): the same whole-process Tor
    // routing as the wallet server and CLI, before any connection opens. With
    // make demo's env (WALLET_TOR=1) every RPC call goes through Tor or fails.
    bootProcessTor();
    main().catch((error) => {
        console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
    });
}
