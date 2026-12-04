/**
 * `pi-wallet networks list | use <chainId> | add | rpc`: terminal parity
 * with the /networks picker. `use` rewrites activeChainId atomically;
 * switching to a mainnet requires typing `mainnet` (real funds must never be
 * a fat finger). `add` and `rpc` verify the RPC really serves the chain
 * before anything is saved.
 */
async function verifyRpcChain(rpcUrl: string, chainId: number): Promise<"ok" | "unreachable" | number> {
    try {
        const reported = await Promise.race([
            readRpcChainId(rpcUrl),
            new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error("rpc verification timed out")), 10_000),
            ),
        ]);
        return reported === chainId ? "ok" : reported;
    } catch {
        return "unreachable";
    }
}
import { CliError, EXIT, ask, option, print, type Globals } from "./io.ts";
import { CHAIN_NAMES, isMainnetChain, isKnownChain } from "../chains.ts";
import { readRpcChainId } from "../rpc-chain.ts";
import { loadConfig } from "../mcp/config.ts";
import { loadNetworks, redactRpcUrl, saveNetworks } from "../mcp/networks.ts";

export async function networksCommand(args: string[], globals: Globals): Promise<number> {
    const [sub = "list", ...rest] = args;
    const config = loadConfig();

    if (sub === "list") {
        const file = loadNetworks(config);
        if (globals.json) {
            print(
                {
                    activeChainId: file.activeChainId,
                    networks: file.networks.map((network) => ({
                        ...network,
                        rpcUrl: redactRpcUrl(network.rpcUrl),
                        mainnet: isMainnetChain(network.chainId),
                        active: network.chainId === file.activeChainId,
                    })),
                },
                true,
            );
            return EXIT.ok;
        }
        print(
            file.networks
                .map((network) => {
                    const marks = `${network.chainId === file.activeChainId ? "*" : " "}${isMainnetChain(network.chainId) ? " ⚠MAINNET" : ""}`;
                    return `${marks} ${network.name} (chain ${network.chainId})  ${redactRpcUrl(network.rpcUrl)}`;
                })
                .join("\n"),
            false,
        );
        return EXIT.ok;
    }

    if (sub === "use") {
        const raw = rest[0];
        const chainId = Number(raw);
        if (!raw || !Number.isSafeInteger(chainId) || chainId <= 0) {
            throw new CliError(EXIT.usage, "Usage: pi-wallet networks use <chainId> (see: pi-wallet networks list)");
        }
        const file = loadNetworks(config);
        const target = file.networks.find((network) => network.chainId === chainId);
        if (!target) {
            throw new CliError(
                EXIT.usage,
                isKnownChain(chainId)
                    ? `Chain ${chainId} is not in ${config.networksFile}. Add it first: pi-wallet networks add ${chainId} <rpcUrl>`
                    : `Chain ${chainId} is neither a known network nor in ${config.networksFile}. Add it with: pi-wallet networks add ${chainId} <rpcUrl>`,
            );
        }
        if (chainId === file.activeChainId) {
            print(
                { ok: true, activeChainId: chainId, note: `${target.name} is already the active network.` },
                globals.json,
            );
            return EXIT.ok;
        }
        if (isMainnetChain(chainId)) {
            print(`You are switching to ${target.name}, a MAINNET: real funds, no faucet, no undo.`, false);
            const typed = await ask("Type 'mainnet' to confirm: ");
            if (typed !== "mainnet") throw new CliError(EXIT.declined, "Confirmation did not match; nothing changed.");
        }
        saveNetworks(config, { activeChainId: chainId, networks: file.networks });
        print(
            {
                ok: true,
                activeChainId: chainId,
                network: target.name,
                note: "The wallet server adopts it within seconds (restart Pi only if the footer stays stale).",
            },
            globals.json,
        );
        return EXIT.ok;
    }

    if (sub === "add") {
        const [chainRaw, rpcRaw] = rest;
        const chainId = Number(chainRaw);
        if (!chainRaw || !rpcRaw || !/^\d+$/.test(chainRaw) || !Number.isSafeInteger(chainId) || chainId <= 0) {
            throw new CliError(EXIT.usage, `Usage: pi-wallet networks add <chainId> <rpcUrl> [--name NAME]`);
        }
        let parsed: URL;
        try {
            parsed = new URL(rpcRaw);
            if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("protocol");
        } catch {
            throw new CliError(EXIT.usage, `"${rpcRaw}" is not a valid http(s) RPC URL.`);
        }
        const file = loadNetworks(config);
        const existing = file.networks.find((network) => network.chainId === chainId);
        if (existing) {
            throw new CliError(
                EXIT.usage,
                `Chain ${chainId} is already configured as ${existing.name}; change its RPC with: pi-wallet networks rpc ${chainId} <rpcUrl>`,
            );
        }
        if (isMainnetChain(chainId)) {
            print(
                `You are adding ${CHAIN_NAMES[chainId] ?? "chain " + chainId}, a MAINNET: real funds, no faucet, no undo.`,
                false,
            );
            const typed = await ask("Type 'mainnet' to confirm: ");
            if (typed !== "mainnet")
                throw new CliError(EXIT.declined, "Confirmation did not match; nothing was added.");
        }
        const verdict = await verifyRpcChain(rpcRaw, chainId);
        if (typeof verdict === "number") {
            throw new CliError(
                EXIT.usage,
                `That RPC reports chain ${verdict}, but you are adding chain ${chainId}. A wrong-chain RPC is how funds land on a network you did not mean; nothing was added.`,
            );
        }
        if (verdict === "unreachable") {
            print(`Could not reach ${redactRpcUrl(rpcRaw)} to verify its chain ID.`, false);
            const typed = await ask("Type 'unverified' to save it anyway: ");
            if (typed !== "unverified")
                throw new CliError(EXIT.declined, "Confirmation did not match; nothing was added.");
        }
        const name = option(rest, "--name") ?? CHAIN_NAMES[chainId] ?? `Chain ${chainId}`;
        saveNetworks(config, {
            activeChainId: file.activeChainId,
            networks: [...file.networks, { name, chainId, rpcUrl: rpcRaw, nativeSymbol: "ETH" }],
        });
        print(
            {
                ok: true,
                added: name,
                chainId,
                note:
                    "Select it with: pi-wallet networks use " +
                    chainId +
                    " (restart Pi afterwards). Unknown chains are verified against the RPC at switch time.",
            },
            globals.json,
        );
        return EXIT.ok;
    }

    if (sub === "rpc") {
        const [chainRaw, rpcRaw] = rest;
        const chainId = Number(chainRaw);
        if (!chainRaw || !rpcRaw || !/^\d+$/.test(chainRaw)) {
            throw new CliError(EXIT.usage, `Usage: pi-wallet networks rpc <chainId> <rpcUrl>`);
        }
        try {
            const parsed = new URL(rpcRaw);
            if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("protocol");
        } catch {
            throw new CliError(EXIT.usage, `"${rpcRaw}" is not a valid http(s) RPC URL.`);
        }
        const file = loadNetworks(config);
        const existing = file.networks.find((network) => network.chainId === chainId);
        if (!existing) {
            throw new CliError(
                EXIT.usage,
                `Chain ${chainId} is not configured; add it first with: pi-wallet networks add ${chainId} <rpcUrl>`,
            );
        }
        const verdict = await verifyRpcChain(rpcRaw, chainId);
        if (typeof verdict === "number") {
            throw new CliError(
                EXIT.usage,
                `That RPC reports chain ${verdict}, but ${existing.name} is chain ${chainId}. Nothing was changed.`,
            );
        }
        const typed = await ask(
            verdict === "ok"
                ? `Type 'rpc' to point ${existing.name} at ${redactRpcUrl(rpcRaw)} (verified chain ${chainId}): `
                : `Could not reach ${redactRpcUrl(rpcRaw)} to verify its chain. Type 'rpc' to point ${existing.name} at it anyway: `,
        );
        if (typed !== "rpc") throw new CliError(EXIT.declined, "Confirmation did not match; nothing was changed.");
        saveNetworks(config, {
            activeChainId: file.activeChainId,
            networks: file.networks.map((network) =>
                network.chainId === chainId ? { ...network, rpcUrl: rpcRaw } : network,
            ),
        });
        print(
            {
                ok: true,
                chainId,
                network: existing.name,
                rpcUrl: redactRpcUrl(rpcRaw),
                note: "The wallet server uses the new endpoint after a restart.",
            },
            globals.json,
        );
        return EXIT.ok;
    }

    throw new CliError(EXIT.usage, `Unknown networks command "${sub}". Run: pi-wallet help networks`);
}
