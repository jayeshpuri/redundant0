/**
 * Railgun broadcaster over Waku P2P.
 *
 * DISABLED BY DEFAULT. It is used only when WALLET_SIGNER_BROADCAST=waku. The
 * default `public_wallet` mode self-signs, which works on a local Anvil fork
 * with no network services but links your 0x address to the transaction.
 * Turn this on when testing with real wallets on a real network: a
 * broadcaster then signs and pays gas, and takes a fee in the sent token.
 *
 * `@railgun-community/waku-broadcaster-client-node` is an optional
 * dependency (10.0.1, used with wallet 11.3.5 / shared-models 8.2.3 through
 * an npm override). It is loaded with a dynamic import so the default path
 * never starts libp2p. Since 10.x the client only accepts fee quotes signed by
 * a trusted fee signer, so WALLET_SIGNER_WAKU_FEE_SIGNER is required: there is
 * no built-in default, and starting without one fails closed.
 *
 * Waku is raw libp2p TCP/WebSocket: it does not go through the HTTP agents or
 * fetch that Tor routing (shielded/tor.ts) wraps, so it would reveal your IP to
 * Waku peers. While Tor routing is on, starting it is refused (fail closed).
 */
import {
  BroadcasterConnectionStatus,
  ChainType,
  type Chain,
  type PreTransactionPOIsPerTxidLeafPerList,
  type SelectedBroadcaster,
  type TXIDVersion,
} from "@railgun-community/shared-models";

import { torRoutingEndpoint } from "../tor.ts";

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

type WakuModule = typeof import("@railgun-community/waku-broadcaster-client-node");

async function loadWaku(): Promise<WakuModule> {
  try {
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
  private readonly opts: { poiActiveListKeys?: string[]; peerDiscoveryTimeoutMs: number; debug: boolean; trustedFeeSigners: string[] };
  private readonly torActive: () => boolean;

  constructor(
    chainId: number,
    opts: { poiActiveListKeys?: string[]; peerDiscoveryTimeoutMs?: number; debug?: boolean; trustedFeeSigners?: string[]; torActive?: () => boolean } = {},
  ) {
    this.torActive = opts.torActive ?? (() => Boolean(torRoutingEndpoint()));
    this.chain = { type: ChainType.EVM, id: chainId };
    this.opts = {
      poiActiveListKeys: opts.poiActiveListKeys,
      peerDiscoveryTimeoutMs: opts.peerDiscoveryTimeoutMs ?? 60_000,
      debug: opts.debug ?? false,
      trustedFeeSigners: opts.trustedFeeSigners ?? [],
    };
  }

  connectionStatus(): BroadcasterConnectionStatus {
    return this.status;
  }

  async start(): Promise<void> {
    if (this.torActive()) {
      throw new Error(
        "WALLET_SIGNER_BROADCAST=waku is refused while Tor routing is on: Waku's libp2p connections do not go " +
          "through Tor and would reveal your IP to Waku peers. Use the default public_wallet broadcast mode with Tor.",
      );
    }
    if (!this.opts.trustedFeeSigners.length) {
      throw new Error(
        "WALLET_SIGNER_BROADCAST=waku needs WALLET_SIGNER_WAKU_FEE_SIGNER (the trusted broadcaster fee signer's " +
          "0zk address, comma-separated for several). Without it fee quotes cannot be trusted, so the broadcaster stays off.",
      );
    }
    this.waku = await loadWaku();
    const debug = this.opts.debug
      ? { log: (m: string) => console.log("[waku]", m), error: (e: Error) => console.error("[waku]", e.message) }
      : undefined;
    await this.waku.WakuBroadcasterClient.start(
      this.chain,
      {
        trustedFeeSigner: this.opts.trustedFeeSigners.length === 1 ? this.opts.trustedFeeSigners[0]! : this.opts.trustedFeeSigners,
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
    if (this.waku?.WakuBroadcasterClient.isStarted()) await this.waku.WakuBroadcasterClient.stop();
  }

  /** Best broadcaster that takes `tokenAddress` as fee. Waits briefly for peers and fee messages. */
  async quote(tokenAddress: string, useRelayAdapt: boolean, waitMs = 30_000): Promise<BroadcasterQuote> {
    if (!this.waku) throw new Error("broadcaster not started");
    const deadline = Date.now() + waitMs;
    let selected: SelectedBroadcaster | undefined;
    while (!selected && Date.now() < deadline) {
      selected = this.waku.WakuBroadcasterClient.findBestBroadcaster(this.chain, tokenAddress, useRelayAdapt);
      if (!selected) await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    if (!selected) {
      throw new Error(`no Railgun broadcaster accepts ${tokenAddress} on chain ${this.chain.id} (status ${this.status})`);
    }
    if (selected.tokenFee.expiration < Date.now()) throw new Error("broadcaster fee quote already expired");
    return {
      railgunAddress: selected.railgunAddress,
      tokenAddress: selected.tokenAddress,
      feePerUnitGas: BigInt(selected.tokenFee.feePerUnitGas),
      feesID: selected.tokenFee.feesID,
      expiration: selected.tokenFee.expiration,
      useRelayAdapt,
    };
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
    return transaction.send();
  }
}
