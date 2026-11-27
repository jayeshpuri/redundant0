#!/usr/bin/env node
/**
 * Deploy MetaMask's Delegation Framework from the pinned, published bytecode
 * in @metamask/delegation-abis (no viem, no bundler): EntryPoint,
 * DelegationManager, EIP7702StatelessDeleGator and the caveat enforcers the
 * wallet uses.
 *
 * CLI (the fork demo): prints the addresses as JSON on stdout.
 *   Env: DELEGATION_RPC_URL, DELEGATION_DEPLOYER_KEY (devnet key only).
 * Module (wallet/scripts/live/deploy.ts): `deployDelegation(signer, options)`.
 */
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as abis from "@metamask/delegation-abis";
import * as bytecode from "@metamask/delegation-abis/bytecode";
import { ContractFactory, JsonRpcProvider, NonceManager, Wallet } from "ethers";

export const ENFORCERS = [
  "AllowedTargetsEnforcer",
  "AllowedMethodsEnforcer",
  "ValueLteEnforcer",
  "ERC20TransferAmountEnforcer",
  "ERC20PeriodTransferEnforcer",
  "NativeTokenTransferAmountEnforcer",
  "NativeTokenPeriodTransferEnforcer",
  "TimestampEnforcer",
  "LimitedCallsEnforcer",
];

/** Every contract deployDelegation creates, in order. */
export const DELEGATION_CONTRACTS = ["EntryPoint", "DelegationManager", "EIP7702StatelessDeleGator", ...ENFORCERS];

/**
 * Deploys the framework with `signer` (an ethers Signer; wrap it in a
 * NonceManager for back-to-back deploys).
 *
 * options.existing: { [contractName]: address } already deployed earlier; each
 *   one is reused when options.hasCode(address) says it has code, so an
 *   interrupted live deploy resumes instead of starting over.
 * options.onDeployed(name, address, txHash): called after each new contract is
 *   mined, so the caller can persist progress.
 * options.log(message): progress lines (default: stderr).
 */
export async function deployDelegation(signer, options = {}) {
  const existing = options.existing ?? {};
  const hasCode = options.hasCode ?? (async () => false);
  const log = options.log ?? ((message) => console.error(message));
  const onDeployed = options.onDeployed ?? (() => {});
  const done = {};

  async function deploy(name, ...args) {
    const previous = existing[name];
    if (previous && (await hasCode(previous))) {
      log(`[delegation] ${name} ${previous} (already deployed)`);
      done[name] = previous;
      return previous;
    }
    if (!bytecode[name] || !abis[name]) throw new Error(`no bytecode/ABI for ${name} in @metamask/delegation-abis`);
    const factory = new ContractFactory(abis[name], bytecode[name], signer);
    const contract = await factory.deploy(...args);
    await contract.waitForDeployment();
    const address = await contract.getAddress();
    done[name] = address;
    log(`[delegation] ${name} ${address}`);
    await onDeployed(name, address, contract.deploymentTransaction()?.hash);
    return address;
  }

  const deployer = await signer.getAddress();
  const entryPoint = await deploy("EntryPoint");
  const delegationManager = await deploy("DelegationManager", deployer);
  const statelessDeleGator = await deploy("EIP7702StatelessDeleGator", delegationManager, entryPoint);
  const enforcers = {};
  for (const name of ENFORCERS) enforcers[name] = await deploy(name);
  return { entryPoint, delegationManager, statelessDeleGator, enforcers };
}

function isMain() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  const rpc = process.env.DELEGATION_RPC_URL ?? "http://127.0.0.1:8545";
  const key = process.env.DELEGATION_DEPLOYER_KEY;
  if (!key) {
    console.error("DELEGATION_DEPLOYER_KEY is required");
    process.exit(2);
  }
  const signer = new NonceManager(new Wallet(key, new JsonRpcProvider(rpc)));
  const deployed = await deployDelegation(signer);
  process.stdout.write(`${JSON.stringify(deployed)}\n`);
}
