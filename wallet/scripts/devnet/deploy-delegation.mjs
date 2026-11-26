#!/usr/bin/env node
/**
 * Deploy MetaMask's Delegation Framework to the local devnet from the pinned,
 * published bytecode in @metamask/delegation-abis (no viem, no bundler):
 * EntryPoint, DelegationManager, EIP7702StatelessDeleGator and the caveat
 * enforcers the wallet uses. Prints the addresses as JSON on stdout.
 *
 * Env: DELEGATION_RPC_URL, DELEGATION_DEPLOYER_KEY (devnet key only).
 */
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

const rpc = process.env.DELEGATION_RPC_URL ?? "http://127.0.0.1:8545";
const key = process.env.DELEGATION_DEPLOYER_KEY;
if (!key) {
  console.error("DELEGATION_DEPLOYER_KEY is required");
  process.exit(2);
}
const provider = new JsonRpcProvider(rpc);
const signer = new NonceManager(new Wallet(key, provider));

async function deploy(name, ...args) {
  if (!bytecode[name] || !abis[name]) throw new Error(`no bytecode/ABI for ${name} in @metamask/delegation-abis`);
  const factory = new ContractFactory(abis[name], bytecode[name], signer);
  const contract = await factory.deploy(...args);
  await contract.waitForDeployment();
  const address = await contract.getAddress();
  console.error(`[delegation] ${name} ${address}`);
  return address;
}

const deployer = await signer.getAddress();
const entryPoint = await deploy("EntryPoint");
const delegationManager = await deploy("DelegationManager", deployer);
const statelessDeleGator = await deploy("EIP7702StatelessDeleGator", delegationManager, entryPoint);
const enforcers = {};
for (const name of ENFORCERS) enforcers[name] = await deploy(name);
process.stdout.write(`${JSON.stringify({ entryPoint, delegationManager, statelessDeleGator, enforcers })}\n`);
