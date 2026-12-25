/**
 * Local simulation: eth_call + gas estimate, and on nodes that support it
 * (geth, Erigon, most providers' debug APIs) a `debug_traceCall` callTracer with logs, turned into a list
 * of expected native and ERC-20/721 movements. No remote simulation service.
 */
import { AbiCoder, getAddress, type JsonRpcProvider } from "ethers";

import type { OutflowItem } from "./policy-agent.ts";

const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const APPROVAL = "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925";

export interface BalanceChange {
    asset: string; // "native" or token address
    from: string;
    to: string;
    amount: string; // base units (ERC-721: token id)
    kind: "native" | "erc20" | "erc721" | "approval";
}

export interface SimulationResult {
    ok: boolean;
    reason?: string;
    gasEstimate?: bigint;
    traced: boolean;
    changes: BalanceChange[];
}

interface Frame {
    from?: string;
    to?: string;
    value?: string;
    error?: string;
    calls?: Frame[];
    logs?: Array<{ address: string; topics: string[]; data: string }>;
}

const topicAddress = (topic: string) => getAddress(`0x${topic.slice(26)}`);

function collect(frame: Frame, out: BalanceChange[]) {
    if (frame.error) return; // reverted sub-calls move nothing
    const value = frame.value ? BigInt(frame.value) : 0n;
    if (value > 0n && frame.from && frame.to) {
        out.push({
            asset: "native",
            from: getAddress(frame.from),
            to: getAddress(frame.to),
            amount: value.toString(),
            kind: "native",
        });
    }
    for (const log of frame.logs ?? []) {
        const topic = log.topics[0]?.toLowerCase();
        if (topic === TRANSFER && log.topics.length === 3) {
            out.push({
                asset: getAddress(log.address),
                from: topicAddress(log.topics[1]),
                to: topicAddress(log.topics[2]),
                amount: BigInt(AbiCoder.defaultAbiCoder().decode(["uint256"], log.data)[0]).toString(),
                kind: "erc20",
            });
        } else if (topic === TRANSFER && log.topics.length === 4) {
            out.push({
                asset: getAddress(log.address),
                from: topicAddress(log.topics[1]),
                to: topicAddress(log.topics[2]),
                amount: BigInt(log.topics[3]).toString(),
                kind: "erc721",
            });
        } else if (topic === APPROVAL && log.topics.length === 3) {
            out.push({
                asset: getAddress(log.address),
                from: topicAddress(log.topics[1]),
                to: topicAddress(log.topics[2]),
                amount: BigInt(AbiCoder.defaultAbiCoder().decode(["uint256"], log.data)[0]).toString(),
                kind: "approval",
            });
        }
    }
    for (const child of frame.calls ?? []) collect(child, out);
}

export async function simulateCall(
    provider: JsonRpcProvider,
    tx: { from: string; to: string; data: string; value: bigint },
): Promise<SimulationResult> {
    const call = { from: tx.from, to: tx.to, data: tx.data, value: tx.value };
    try {
        await provider.call(call);
    } catch (error) {
        const err = error as { shortMessage?: string; message?: string };
        return { ok: false, reason: err.shortMessage ?? err.message ?? "revert", traced: false, changes: [] };
    }
    let gasEstimate: bigint | undefined;
    try {
        gasEstimate = await provider.estimateGas(call);
    } catch (error) {
        const err = error as { shortMessage?: string; message?: string };
        return {
            ok: false,
            reason: `gas estimate failed: ${err.shortMessage ?? err.message}`,
            traced: false,
            changes: [],
        };
    }
    try {
        const frame = (await provider.send("debug_traceCall", [
            { from: tx.from, to: tx.to, data: tx.data, value: `0x${tx.value.toString(16)}` },
            "latest",
            { tracer: "callTracer", tracerConfig: { withLog: true } },
        ])) as Frame;
        const changes: BalanceChange[] = [];
        collect(frame, changes);
        return { ok: true, gasEstimate, traced: true, changes };
    } catch {
        // Node without debug_traceCall: the caller falls back to decoded calldata.
        return { ok: true, gasEstimate, traced: false, changes: [] };
    }
}

/** One line per movement, for the approval window and tool output. */
export function describeChanges(changes: BalanceChange[], self: string, symbolOf: (asset: string) => string): string[] {
    const me = self.toLowerCase();
    return changes.map((change) => {
        const who = (address: string) => (address.toLowerCase() === me ? "you" : address);
        const asset = change.asset === "native" ? "native" : symbolOf(change.asset);
        if (change.kind === "approval")
            return `approval: ${who(change.from)} lets ${who(change.to)} spend ${change.amount} ${asset}`;
        return `${change.kind}: ${change.amount} ${asset} ${who(change.from)} -> ${who(change.to)}`;
    });
}

/** One asset leaving the account in a traced simulation (key: "native" or lowercase token address). */
export interface TracedOutflow {
    amount: bigint;
    nft: boolean;
    recipient: string;
}

/**
 * Union of the outflows read from calldata and the simulation trace: per asset
 * the larger amount wins, so the policy and the card never see less than either
 * source. Every disagreement becomes a card line and a warning.
 */
export function mergeTracedOutflows(
    declared: OutflowItem[],
    traced: Map<string, TracedOutflow>,
    info: (key: string) => { symbol: string; decimals: number },
): { outflows: OutflowItem[]; lines: string[]; warnings: string[] } {
    const lines: string[] = [];
    const warnings: string[] = [];
    const keyOf = (item: OutflowItem) => (item.asset === "native" ? "native" : item.asset?.toLowerCase());
    const label = (key: string) => (key === "native" ? "native value" : info(key).symbol);
    const outflows = declared.map((item) => ({ ...item }));
    for (const item of outflows) {
        const key = keyOf(item);
        if (!key) continue;
        const seen = traced.get(key)?.amount ?? 0n;
        if (seen === item.amount) continue;
        lines.push(
            `Calldata and simulation disagree on ${label(key)}: calldata ${item.amount}, simulation ${seen} base units; the larger is used.`,
        );
        warnings.push(`decode_trace_mismatch:${label(key)}`);
        if (seen > item.amount) item.amount = seen;
    }
    for (const [key, entry] of traced) {
        if (outflows.some((item) => keyOf(item) === key)) continue;
        const { symbol, decimals } = info(key);
        outflows.push({
            symbol: entry.nft ? `NFT:${key}` : symbol,
            amount: entry.amount,
            decimals: entry.nft ? 0 : decimals,
            asset: key === "native" ? "native" : getAddress(key),
            recipient: entry.recipient,
        });
        lines.push(
            `Simulation shows ${entry.amount} base units of ${label(key)} leaving that the calldata does not show.`,
        );
        warnings.push(`decode_trace_mismatch:${label(key)}`);
    }
    return { outflows, lines, warnings };
}
