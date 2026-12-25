import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createServer } from "node:net";

import { HDNodeWallet, JsonRpcProvider } from "ethers";

import type { MethodContext, ShowcaseMethod } from "../types.ts";
import { optionalNumber, requireString } from "./sessions.ts";

const DEFAULT_MNEMONIC = "test test test test test test test test test test test junk";

export interface AnvilResource {
    kind: "anvil";
    process: ChildProcessWithoutNullStreams;
    provider: JsonRpcProvider;
    url: string;
    chainId: number;
    mnemonic: string;
    logs: string[];
    spawnError?: Error;
    stopped: boolean;
}

function chainName(input: Record<string, unknown>): string {
    return typeof input.chain === "string" && input.chain ? input.chain : "anvil";
}

export function anvilResource(context: MethodContext, name: string): AnvilResource {
    const resource = context.resources.get(name) as AnvilResource | undefined;
    if (!resource || resource.kind !== "anvil") throw new Error(`Unknown Anvil chain ${name}`);
    return resource;
}

async function freePort(): Promise<number> {
    return await new Promise((resolve, reject) => {
        const server = createServer();
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            if (!address || typeof address === "string") return reject(new Error("Could not allocate an Anvil port"));
            server.close((error) => (error ? reject(error) : resolve(address.port)));
        });
    });
}

async function waitUntilReady(resource: AnvilResource, timeoutMs: number, signal: AbortSignal): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (signal.aborted) throw signal.reason;
        if (resource.process.exitCode !== null) {
            throw new Error(
                `Anvil exited before becoming ready (${resource.process.exitCode}): ${resource.logs.join("")}`,
            );
        }
        if (resource.spawnError) throw new Error(`Could not start Anvil: ${resource.spawnError.message}`);
        try {
            await resource.provider.send("eth_chainId", []);
            return;
        } catch {
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
    }
    throw new Error(`Anvil did not become ready within ${timeoutMs}ms`);
}

async function stop(resource: AnvilResource): Promise<void> {
    if (resource.stopped) return;
    resource.stopped = true;
    await resource.provider.destroy();
    if (resource.process.exitCode === null) {
        resource.process.kill("SIGTERM");
        await Promise.race([
            new Promise<void>((resolve) => resource.process.once("exit", () => resolve())),
            new Promise<void>((resolve) => setTimeout(resolve, 2_000)),
        ]);
        if (resource.process.exitCode === null) resource.process.kill("SIGKILL");
    }
}

export function anvilWallet(resource: AnvilResource, index = 0): HDNodeWallet {
    if (!Number.isInteger(index) || index < 0 || index > 19) throw new Error("account must be an integer from 0 to 19");
    return HDNodeWallet.fromPhrase(resource.mnemonic, undefined, `m/44'/60'/0'/0/${index}`).connect(resource.provider);
}

export const anvilStart: ShowcaseMethod = async (input, context) => {
    const name = chainName(input);
    if (context.resources.has(name)) throw new Error(`Resource ${name} already exists`);
    const port = input.port === undefined ? await freePort() : optionalNumber(input, "port", 8545);
    const chainId = optionalNumber(input, "chainId", 31337);
    if (!Number.isInteger(port) || port > 65_535) throw new Error("port must be an integer from 1 to 65535");
    if (!Number.isSafeInteger(chainId)) throw new Error("chainId must be a positive safe integer");
    if (input.mnemonic !== undefined) {
        throw new Error(
            "Custom Anvil mnemonics are not accepted in test YAML; the harness uses its disposable fixture mnemonic",
        );
    }
    const mnemonic = DEFAULT_MNEMONIC;
    const args = ["--host", "127.0.0.1", "--port", String(port), "--chain-id", String(chainId), "--mnemonic", mnemonic];
    if (typeof input.blockTime === "number") args.push("--block-time", String(optionalNumber(input, "blockTime", 1)));
    const child = spawn("anvil", args, { cwd: process.cwd(), env: process.env, stdio: "pipe" });
    const logs: string[] = [];
    child.stdout.on("data", (data) => logs.push(String(data)));
    child.stderr.on("data", (data) => logs.push(String(data)));
    const url = `http://127.0.0.1:${port}`;
    const provider = new JsonRpcProvider(url, chainId, { staticNetwork: true });
    provider.pollingInterval = 50;
    const resource: AnvilResource = {
        kind: "anvil",
        process: child,
        provider,
        url,
        chainId,
        mnemonic,
        logs,
        stopped: false,
    };
    child.on("error", (error) => {
        resource.spawnError = error;
    });
    context.resources.set(name, resource);
    context.addCleanup(async () => {
        await stop(resource);
        context.resources.delete(name);
    });
    await waitUntilReady(resource, optionalNumber(input, "startupTimeoutMs", 10_000), context.signal);
    const accounts = await Promise.all([0, 1, 2].map(async (index) => await anvilWallet(resource, index).getAddress()));
    return { chain: name, url, chainId, accounts };
};

export const anvilRpc: ShowcaseMethod = async (input, context) => {
    const resource = anvilResource(context, chainName(input));
    const method = requireString(input, "method");
    const params = input.params === undefined ? [] : input.params;
    if (!Array.isArray(params)) throw new Error("params must be an array");
    return { result: await resource.provider.send(method, params) };
};

export const anvilSnapshot: ShowcaseMethod = async (input, context) => ({
    id: await anvilResource(context, chainName(input)).provider.send("evm_snapshot", []),
});

export const anvilRevert: ShowcaseMethod = async (input, context) => {
    const id = requireString(input, "id");
    return { reverted: await anvilResource(context, chainName(input)).provider.send("evm_revert", [id]) };
};

export const anvilMine: ShowcaseMethod = async (input, context) => {
    const blocks = optionalNumber(input, "blocks", 1);
    if (!Number.isSafeInteger(blocks)) throw new Error("blocks must be a positive integer");
    const provider = anvilResource(context, chainName(input)).provider;
    for (let index = 0; index < blocks; index += 1) await provider.send("evm_mine", []);
    return { blocks, blockNumber: await provider.getBlockNumber() };
};

export const anvilIncreaseTime: ShowcaseMethod = async (input, context) => {
    const seconds = optionalNumber(input, "seconds", 1);
    if (!Number.isSafeInteger(seconds)) throw new Error("seconds must be a positive integer");
    const provider = anvilResource(context, chainName(input)).provider;
    await provider.send("evm_increaseTime", [seconds]);
    await provider.send("evm_mine", []);
    const block = await provider.getBlock("latest");
    return { seconds, timestamp: block?.timestamp };
};

export const anvilStop: ShowcaseMethod = async (input, context) => {
    const name = chainName(input);
    const resource = anvilResource(context, name);
    await stop(resource);
    context.resources.delete(name);
    return { stopped: true };
};
