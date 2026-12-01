/**
 * Railgun broadcaster over Waku P2P.
 *
 * Used when WALLET_SIGNER_BROADCAST=waku (`make demo` sets it by default; the
 * library default stays `public_wallet`). A broadcaster found over Waku signs
 * and pays gas, and takes a fee in the sent token, so your 0x never appears on
 * the Railgun transaction. If no broadcaster answers, the send fails: there is
 * no fallback to self-signing, which would link your 0x.
 *
 * `@railgun-community/waku-broadcaster-client-node` is an optional
 * dependency (10.0.1, used with wallet 11.3.5 / shared-models 8.2.3 through
 * an npm override). It is loaded with a dynamic import so the default path
 * never starts libp2p. It imports `ethers` without declaring it and needs
 * 6.14+, while the repo pins 6.13.1; waku-ethers-hook.mjs points only the Waku
 * package at `ethers-waku` (npm:ethers@6.16.0).
 *
 * Fee quotes: WALLET_SIGNER_WAKU_FEE_SIGNER (trusted fee signer 0zk
 * address(es)) is optional, as no trusted fee signer is published for Sepolia.
 * Without it each quote is still signature-checked against its broadcaster's
 * own key, and the signer's approved fee cap bounds what can be charged.
 *
 * Waku is raw libp2p TCP/WebSocket: it does not go through the HTTP agents or
 * fetch that Tor routing (shielded/tor.ts) wraps, so Waku peers see your IP
 * address (not your 0x). While Tor routing is on, starting it is refused unless
 * WALLET_SIGNER_WAKU_DIRECT=1 opts in to that disclosure.
 */
import { register } from "node:module";

import {
    BroadcasterConnectionStatus,
    ChainType,
    type Chain,
    type PreTransactionPOIsPerTxidLeafPerList,
    type SelectedBroadcaster,
    type TXIDVersion,
} from "@railgun-community/shared-models";

import { torRoutingEndpoint } from "../tor.ts";
import { BroadcasterRefusedError, NoBroadcasterError } from "./backend.ts";

export interface BroadcasterQuote {
    railgunAddress: string;
    tokenAddress: string;
    feePerUnitGas: bigint;
    feesID: string;
    expiration: number;
    useRelayAdapt: boolean;
}

/** What `populateProved*` returns that the broadcaster needs. */
export interface BroadcasterPayload {
    to: string;
    data: string;
    nullifiers: string[];
    preTransactionPOIsPerTxidLeafPerList: PreTransactionPOIsPerTxidLeafPerList;
    overallBatchMinGasPrice: bigint;
    quote: BroadcasterQuote;
}

/** Private statics of WakuBroadcasterClient 10.0.1 that stop() has to reach (see stop()). */
interface ClientInternals {
    pollStatus: () => Promise<void>;
    isRestarting: boolean;
}

export type WakuModule = typeof import("@railgun-community/waku-broadcaster-client-node");

let ethersHookRegistered = false;

/** Points the Waku package's bare `ethers` import at ethers-waku (see waku-ethers-hook.mjs). */
function registerWakuEthersHook(): void {
    if (ethersHookRegistered) return;
    register("./waku-ethers-hook.mjs", import.meta.url);
    ethersHookRegistered = true;
}

export async function loadWaku(): Promise<WakuModule> {
    try {
        registerWakuEthersHook();
        return await import("@railgun-community/waku-broadcaster-client-node");
    } catch (error) {
        throw new Error(
            "WALLET_SIGNER_BROADCAST=waku needs the optional package @railgun-community/waku-broadcaster-client-node " +
                `(run npm ci without --omit=optional): ${(error as Error).message}`,
        );
    }
}

export class WakuBroadcaster {
    private waku: WakuModule | undefined;
    private status: BroadcasterConnectionStatus = BroadcasterConnectionStatus.Disconnected;
    private readonly chain: Chain;
    private readonly opts: {
        poiActiveListKeys?: string[];
        peerDiscoveryTimeoutMs: number;
        debug: boolean;
        trustedFeeSigners: string[];
        wakuDirect: boolean;
    };
    private readonly torActive: () => boolean;
    private readonly load: () => Promise<WakuModule>;
    /** Broadcasters that refused a transaction recently: railgun address -> skip until (ms). */
    private readonly refused = new Map<string, number>();
    private savedPollStatus: (() => Promise<void>) | undefined;

    constructor(
        chainId: number,
        opts: {
            poiActiveListKeys?: string[];
            peerDiscoveryTimeoutMs?: number;
            debug?: boolean;
            trustedFeeSigners?: string[];
            /** WALLET_SIGNER_WAKU_DIRECT=1: allow Waku (direct, reveals your IP to peers) while Tor routes RPC. */
            wakuDirect?: boolean;
            torActive?: () => boolean;
            /** Test seam: replaces the dynamic import of the Waku package. */
            loadWaku?: () => Promise<WakuModule>;
        } = {},
    ) {
        this.torActive = opts.torActive ?? (() => Boolean(torRoutingEndpoint()));
        this.load = opts.loadWaku ?? loadWaku;
        this.chain = { type: ChainType.EVM, id: chainId };
        this.opts = {
            poiActiveListKeys: opts.poiActiveListKeys,
            peerDiscoveryTimeoutMs: opts.peerDiscoveryTimeoutMs ?? 60_000,
            debug: opts.debug ?? false,
            trustedFeeSigners: opts.trustedFeeSigners ?? [],
            wakuDirect: opts.wakuDirect ?? false,
        };
    }

    connectionStatus(): BroadcasterConnectionStatus {
        return this.status;
    }

    /** True when Waku connects directly while Tor routes RPC (WALLET_SIGNER_WAKU_DIRECT=1). */
    directUnderTor(): boolean {
        return this.opts.wakuDirect && this.torActive();
    }

    async start(): Promise<void> {
        if (this.torActive() && !this.opts.wakuDirect) {
            throw new Error(
                "WALLET_SIGNER_BROADCAST=waku is refused while Tor routing is on: Waku's libp2p connections do not go " +
                    "through Tor and would reveal your IP address to Waku peers. Set WALLET_SIGNER_WAKU_DIRECT=1 to accept " +
                    "that (peers see your IP, not your 0x), or use WALLET_SIGNER_BROADCAST=public_wallet.",
            );
        }
        this.waku = await this.load();
        if (this.savedPollStatus) {
            // A previous stop() ended the status poll (see stop()); bring it back.
            const internals = this.waku.WakuBroadcasterClient as unknown as ClientInternals;
            internals.pollStatus = this.savedPollStatus;
            internals.isRestarting = false;
            this.savedPollStatus = undefined;
        }
        const debug = this.opts.debug
            ? { log: (m: string) => console.log("[waku]", m), error: (e: Error) => console.error("[waku]", e.message) }
            : undefined;
        const signers = this.opts.trustedFeeSigners;
        await this.waku.WakuBroadcasterClient.start(
            this.chain,
            {
                // Unset means no trusted-fee filter (the client checks `if (trustedFeeSigner)`);
                // the signer's approved fee cap still bounds the fee.
                trustedFeeSigner: (signers.length === 0 ? undefined : signers.length === 1 ? signers[0]! : signers) as
                    string | string[],
                poiActiveListKeys: this.opts.poiActiveListKeys,
                peerDiscoveryTimeout: this.opts.peerDiscoveryTimeoutMs,
            },
            (_chain, status) => {
                this.status = status;
            },
            debug,
        );
    }

    async stop(): Promise<void> {
        const client = this.waku?.WakuBroadcasterClient;
        if (!client) return;
        // 10.0.1's status poll (pollStatus) never checks whether the client was
        // stopped: it keeps a 3 s timer alive forever and, on seeing Disconnected,
        // restart()s the client, reconnecting to Waku after stop. Mark it as
        // restarting (so stop's own status update does not restart it) and end the
        // loop; start() puts both back.
        const internals = client as unknown as ClientInternals;
        this.savedPollStatus ??= internals.pollStatus;
        internals.pollStatus = async () => undefined;
        internals.isRestarting = true;
        if (client.isStarted()) await client.stop();
    }

    /** Best broadcaster that takes `tokenAddress` as fee. Waits briefly for peers and fee messages. */
    async quote(tokenAddress: string, useRelayAdapt: boolean, waitMs = 30_000): Promise<BroadcasterQuote> {
        if (!this.waku) throw new Error("broadcaster not started");
        const deadline = Date.now() + waitMs;
        const find = (): SelectedBroadcaster | undefined => this.pick(tokenAddress, useRelayAdapt);
        let selected = find();
        while (!selected && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 1000));
            selected = find();
        }
        if (!selected && this.activeRefusals().size) {
            throw new NoBroadcasterError(
                `Every Railgun broadcaster on Waku that accepts ${tokenAddress} as fee on chain ${this.chain.id} refused ` +
                    "this wallet's transactions in the last 30 minutes. Nothing was sent, and the wallet does not fall back to " +
                    "self-signing (that would link your 0x). Try again later, or restart with `make demo BROADCAST=public_wallet` to self-sign.",
            );
        }
        if (!selected) {
            throw new NoBroadcasterError(
                `No Railgun broadcaster on Waku accepts ${tokenAddress} as fee on chain ${this.chain.id} ` +
                    `(waited ${Math.round(waitMs / 1000)}s, status ${this.status}). Nothing was sent, and the wallet does not ` +
                    "fall back to self-signing (that would link your 0x). Shield a token broadcasters take as fee " +
                    "(such as WETH) and send that, or restart with `make demo BROADCAST=public_wallet` to self-sign.",
            );
        }
        if (selected.tokenFee.expiration <= Date.now()) throw new Error("broadcaster fee quote already expired");
        if (!(BigInt(selected.tokenFee.feePerUnitGas) > 0n))
            throw new Error("broadcaster fee quote has no fee per unit gas");
        return {
            railgunAddress: selected.railgunAddress,
            tokenAddress: selected.tokenAddress,
            feePerUnitGas: BigInt(selected.tokenFee.feePerUnitGas),
            feesID: selected.tokenFee.feesID,
            expiration: selected.tokenFee.expiration,
            useRelayAdapt,
        };
    }

    /** Skip this broadcaster for `ms` (default 30 minutes) after it refused a transaction. */
    markRefused(railgunAddress: string, ms = 30 * 60_000): void {
        this.refused.set(railgunAddress, Date.now() + ms);
    }

    private activeRefusals(): Set<string> {
        const now = Date.now();
        for (const [address, until] of this.refused) if (until <= now) this.refused.delete(address);
        return new Set(this.refused.keys());
    }

    /** The client's best broadcaster, or, once some have refused, the cheapest live one that has not. */
    private pick(tokenAddress: string, useRelayAdapt: boolean): SelectedBroadcaster | undefined {
        const client = this.waku!.WakuBroadcasterClient;
        const skip = this.activeRefusals();
        if (!skip.size) return client.findBestBroadcaster(this.chain, tokenAddress, useRelayAdapt);
        const now = Date.now();
        const all: SelectedBroadcaster[] =
            client.findBroadcastersForToken(this.chain, tokenAddress, useRelayAdapt) ?? [];
        return all
            .filter(
                (b) =>
                    !skip.has(b.railgunAddress) && b.tokenFee.expiration > now && BigInt(b.tokenFee.feePerUnitGas) > 0n,
            )
            .sort((a, b) => {
                const fa = BigInt(a.tokenFee.feePerUnitGas);
                const fb = BigInt(b.tokenFee.feePerUnitGas);
                return fa < fb ? -1 : fa > fb ? 1 : 0;
            })[0];
    }

    async send(txidVersion: TXIDVersion, payload: BroadcasterPayload): Promise<string> {
        if (!this.waku) throw new Error("broadcaster not started");
        if (payload.quote.expiration < Date.now()) throw new Error("broadcaster fee quote expired before sending");
        const transaction = await this.waku.BroadcasterTransaction.create(
            txidVersion,
            payload.to,
            payload.data,
            payload.quote.railgunAddress,
            payload.quote.feesID,
            this.chain,
            payload.nullifiers,
            payload.overallBatchMinGasPrice,
            payload.quote.useRelayAdapt,
            payload.preTransactionPOIsPerTxidLeafPerList,
        );
        try {
            return await transaction.send();
        } catch (error) {
            // "Received response error from broadcaster." is an explicit refusal: the
            // broadcaster did not send it. Timeouts and transport errors are not, and
            // are passed on unchanged (the transaction may still land).
            const message = error instanceof Error ? error.message : String(error);
            if (/received response error from broadcaster/i.test(message)) {
                const cause =
                    error instanceof Error && error.cause instanceof Error ? error.cause.message : "no reason given";
                this.markRefused(payload.quote.railgunAddress);
                throw new BroadcasterRefusedError(`${message} (${cause})`, payload.quote.railgunAddress, cause);
            }
            throw error;
        }
    }
}
