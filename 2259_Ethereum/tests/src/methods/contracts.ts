import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
import { resolve } from "node:path";

import {
    Contract,
    ContractFactory,
    MaxUint256,
    NonceManager,
    parseEther,
    type InterfaceAbi,
    type Signer,
} from "ethers";

import type { MethodContext, ShowcaseMethod } from "../types.ts";
import { anvilResource, anvilWallet } from "./anvil.ts";
import { requireString } from "./sessions.ts";

const execFileAsync = promisify(execFile);
const CONTRACT_ROOT = resolve("packages/wallet/contracts");

interface Artifact {
    abi: InterfaceAbi;
    bytecode: { object: string };
}

interface ContractEntry {
    address: string;
    abi: InterfaceAbi;
}

interface DeploymentResource {
    kind: "contracts";
    chain: string;
    contracts: Record<string, ContractEntry>;
}

function deploymentName(input: Record<string, unknown>): string {
    return typeof input.deployment === "string" && input.deployment ? input.deployment : "contracts";
}

function artifact(file: string, contract: string): Artifact {
    const path = resolve(CONTRACT_ROOT, "out", `${file}.sol`, `${contract}.json`);
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<Artifact>;
    if (!Array.isArray(parsed.abi) || !parsed.bytecode?.object) throw new Error(`Invalid Forge artifact ${path}`);
    return parsed as Artifact;
}

async function deploy(file: string, name: string, args: unknown[], signer: Signer): Promise<ContractEntry> {
    const built = artifact(file, name);
    const contract = await new ContractFactory(built.abi, built.bytecode.object, signer).deploy(...args);
    await contract.waitForDeployment();
    return { address: await contract.getAddress(), abi: built.abi };
}

function deployment(context: MethodContext, name: string): DeploymentResource {
    const value = context.resources.get(name) as DeploymentResource | undefined;
    if (!value || value.kind !== "contracts") throw new Error(`Unknown contract deployment ${name}`);
    return value;
}

function publicContracts(resource: DeploymentResource): Record<string, string> {
    return Object.fromEntries(Object.entries(resource.contracts).map(([name, value]) => [name, value.address]));
}

function jsonValue(value: unknown): unknown {
    if (typeof value === "bigint") return value.toString();
    if (Array.isArray(value)) return value.map(jsonValue);
    if (value && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, jsonValue(entry)]));
    }
    return value;
}

function accountIndex(input: Record<string, unknown>): number {
    if (input.account === undefined) return 0;
    if (!Number.isInteger(input.account) || Number(input.account) < 0 || Number(input.account) > 19) {
        throw new Error("account must be an integer from 0 to 19");
    }
    return Number(input.account);
}

export const contractsBuild: ShowcaseMethod = async (_input, context) => {
    const started = performance.now();
    await execFileAsync("forge", ["build", "--root", CONTRACT_ROOT], {
        cwd: process.cwd(),
        timeout: 120_000,
        signal: context.signal,
        maxBuffer: 10 * 1024 * 1024,
    });
    return { built: true, durationMs: Math.round(performance.now() - started) };
};

export const contractsDeployDemo: ShowcaseMethod = async (input, context) => {
    const chainName = typeof input.chain === "string" ? input.chain : "anvil";
    const name = deploymentName(input);
    if (context.resources.has(name)) throw new Error(`Resource ${name} already exists`);
    const chain = anvilResource(context, chainName);
    const primaryAccount = accountIndex(input);
    if (primaryAccount > 12) throw new Error("contracts.deployDemo account must be from 0 to 12");
    const signer = new NonceManager(anvilWallet(chain, primaryAccount));
    const deployer = (offset: number) => anvilWallet(chain, primaryAccount + offset);

    const contracts: Record<string, ContractEntry> = {};
    contracts.usdc = await deploy("MockUSDC", "MockUSDC", [1_000_000], signer);
    contracts.weth = await deploy("WETH9", "WETH9", [], signer);
    contracts.factory = await deploy("LocalSwap", "LocalSwapFactory", [], deployer(1));
    contracts.router = await deploy(
        "LocalSwap",
        "LocalSwapRouter",
        [contracts.factory.address, contracts.weth.address],
        deployer(2),
    );
    contracts.vault = await deploy(
        "MockVault",
        "MockVault",
        [contracts.usdc.address, "Mock Vault USDC", "mvUSDC"],
        deployer(3),
    );
    contracts.priceFeed = await deploy(
        "MockAggregator",
        "MockAggregator",
        [8, "ETH / USD", 300_000_000_000],
        deployer(4),
    );
    contracts.normalToken = await deploy(
        "DemoToken",
        "DemoToken",
        ["Normal Token", "NORMAL", 0, 0, parseEther("1000000")],
        deployer(5),
    );
    contracts.honeypot = await deploy(
        "DemoToken",
        "DemoToken",
        ["Honeypot", "HONEY", 1, 0, parseEther("1000000")],
        deployer(6),
    );
    contracts.taxToken = await deploy(
        "DemoToken",
        "DemoToken",
        ["Tax Token", "TAX", 2, 1000, parseEther("1000000")],
        deployer(7),
    );

    const usdc = new Contract(contracts.usdc.address, contracts.usdc.abi, signer);
    const weth = new Contract(contracts.weth.address, contracts.weth.abi, signer);
    const router = new Contract(contracts.router.address, contracts.router.abi, signer);
    await (await weth.deposit({ value: parseEther("100") })).wait();
    await (await usdc.approve(contracts.router.address, MaxUint256)).wait();
    await (await weth.approve(contracts.router.address, MaxUint256)).wait();
    const block = await chain.provider.getBlock("latest");
    await (
        await router.addLiquidity(
            contracts.usdc.address,
            contracts.weth.address,
            200_000_000_000n,
            parseEther("100"),
            0,
            0,
            await signer.getAddress(),
            (block?.timestamp ?? Math.floor(Date.now() / 1000)) + 3600,
        )
    ).wait();

    for (const account of [1, 2]) {
        await (await usdc.transfer(await anvilWallet(chain, account).getAddress(), 10_000_000_000n)).wait();
    }
    const resource: DeploymentResource = { kind: "contracts", chain: chainName, contracts };
    context.resources.set(name, resource);
    const ownerIndexes: Array<[string, number]> = [
        ["usdc", primaryAccount],
        ["weth", primaryAccount],
        ["factory", primaryAccount + 1],
        ["router", primaryAccount + 2],
        ["vault", primaryAccount + 3],
        ["priceFeed", primaryAccount + 4],
        ["normalToken", primaryAccount + 5],
        ["honeypot", primaryAccount + 6],
        ["taxToken", primaryAccount + 7],
    ];
    const owners = Object.fromEntries(
        await Promise.all(
            ownerIndexes.map(async ([contractName, index]) => [
                contractName,
                { account: index, address: await anvilWallet(chain, index).getAddress() },
            ]),
        ),
    );
    return { deployment: name, chain: chainName, contracts: publicContracts(resource), owners };
};

function contractFor(
    input: Record<string, unknown>,
    context: MethodContext,
): {
    contract: Contract;
    signerAccount: number;
    chain: ReturnType<typeof anvilResource>;
} {
    const resource = deployment(context, deploymentName(input));
    const contractName = requireString(input, "contract");
    const entry = resource.contracts[contractName];
    if (!entry)
        throw new Error(`Unknown contract ${contractName}; available: ${Object.keys(resource.contracts).join(", ")}`);
    const chain = anvilResource(context, resource.chain);
    const signerAccount = accountIndex(input);
    return {
        contract: new Contract(entry.address, entry.abi, anvilWallet(chain, signerAccount)),
        signerAccount,
        chain,
    };
}

export const contractRead: ShowcaseMethod = async (input, context) => {
    const { contract } = contractFor(input, context);
    const method = requireString(input, "method");
    const args = input.args === undefined ? [] : input.args;
    if (!Array.isArray(args)) throw new Error("args must be an array");
    const value = await contract.getFunction(method).staticCall(...args);
    return { value: jsonValue(value) };
};

export const contractWrite: ShowcaseMethod = async (input, context) => {
    const { contract, signerAccount, chain } = contractFor(input, context);
    const method = requireString(input, "method");
    const args = input.args === undefined ? [] : input.args;
    if (!Array.isArray(args)) throw new Error("args must be an array");
    let transaction;
    let receipt;
    try {
        const address = await anvilWallet(chain, signerAccount).getAddress();
        const nonceHex = await chain.provider.send("eth_getTransactionCount", [address, "pending"]);
        transaction = await contract.getFunction(method).send(...args, { nonce: Number(nonceHex) });
        receipt = await transaction.wait();
    } catch (error) {
        if (typeof input.expectRevert !== "string") throw error;
        const message = error instanceof Error ? error.message : String(error);
        if (!new RegExp(input.expectRevert, "i").test(message)) {
            throw new Error(`Transaction reverted, but not with ${input.expectRevert}: ${message}`);
        }
        return { reverted: true, matched: input.expectRevert, account: signerAccount };
    }
    if (input.expectRevert !== undefined) throw new Error("Transaction succeeded but a revert was expected");
    return {
        hash: transaction.hash,
        blockNumber: receipt?.blockNumber,
        status: receipt?.status,
        account: signerAccount,
    };
};
