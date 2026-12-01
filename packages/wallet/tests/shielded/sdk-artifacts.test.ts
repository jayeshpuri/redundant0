import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { loadConfig } from "../../src/shielded/config.ts";
import { WakuBroadcaster } from "../../src/shielded/wallet/broadcaster.ts";
import { COMMON_ARTIFACT_VARIANTS, sdkArtifactVariant } from "../../src/shielded/wallet/railgun.ts";

const require = createRequire(import.meta.url);
const walletDist = dirname(require.resolve("@railgun-community/wallet"));

// Railgun rotated its transaction circuit keys on-chain. Wallet SDK 10.4.0
// still proved with the old set, so every private send and unshield reverted
// with "RailgunSmartWallet: Invalid Snark Proof" (on Sepolia).
// SDK 11.x pins the current set: these are its hashes for the 1x2 circuit, and
// the matching verification key equals the one stored on the Sepolia and
// mainnet Railgun contracts.
const CURRENT_01X02_ZKEY = "8ef8e7abcfb5e60fb593d4d961657465f498435a0835adef05acc09534d7557b";
// 10.4.0's 1x2 zkey: proofs from it fail the on-chain verifier.
const OUTDATED_1X2_ZKEY = "8a5b05ab224a2e86a6e580fd25e7a971860fc60d80992a9245cc08737cb5dc45";

function pinnedHashes(): Record<string, Record<string, string>> {
    const file = join(walletDist, "services", "artifacts", "json", "artifact-v2-hashes.json");
    return JSON.parse(readFileSync(file, "utf8")) as Record<string, Record<string, string>>;
}

test("installed Railgun SDK pins the current circuit set (zero-padded 01x02 variants)", () => {
    const hashes = pinnedHashes();
    assert.ok(
        hashes["01x02"],
        "SDK has no 01x02 artifacts: it predates the circuit rotation (Invalid Snark Proof on-chain)",
    );
    assert.equal(hashes["1x2"], undefined, "old-style 1x2 entry means the outdated artifact set");
    assert.equal(
        hashes["01x02"].zkey,
        CURRENT_01X02_ZKEY,
        "01x02 zkey changed: re-check it against the on-chain verification key",
    );
    assert.notEqual(hashes["01x02"].zkey, OUTDATED_1X2_ZKEY);
    for (const variant of COMMON_ARTIFACT_VARIANTS) {
        assert.ok(hashes[sdkArtifactVariant(variant)], `no pinned artifacts for ${variant}`);
    }
});

test("artifact variants: user syntax 1x2 maps to the SDK's 01x02; junk is refused", () => {
    assert.equal(sdkArtifactVariant("1x2"), "01x02");
    assert.equal(sdkArtifactVariant("2x3"), "02x03");
    assert.equal(sdkArtifactVariant("10x4"), "10x04");
    assert.equal(sdkArtifactVariant("01x02"), "01x02");
    for (const bad of ["", "1x", "x2", "1x2x3", "123x1", "1 x 2", "../1x2"]) {
        assert.throws(() => sdkArtifactVariant(bad), /bad artifact variant/);
    }
});

test("the backend turns off the SDK's RelayAdapt7702 routing so native-ETH unshields keep the classic path", async () => {
    const { NETWORK_CONFIG, NetworkName, TXIDVersion } = await import("@railgun-community/shared-models");
    const { RailgunBackend } = await import("../../src/shielded/wallet/railgun.ts");
    const { supportsRelayAdapt7702UnshieldBaseToken } = require(
        join(walletDist, "services", "transactions", "tx-unshield-base-token-7702.js"),
    ) as { supportsRelayAdapt7702UnshieldBaseToken: (txid: string, network: string) => boolean };
    const routes7702 = () =>
        supportsRelayAdapt7702UnshieldBaseToken(TXIDVersion.V2_PoseidonMerkle, NetworkName.EthereumSepolia);
    const cfg = NETWORK_CONFIG[NetworkName.EthereumSepolia] as { supports7702?: boolean; relayAdaptContract?: string };
    assert.ok(cfg.relayAdaptContract, "Sepolia still has a classic RelayAdapt");
    assert.equal(routes7702(), true, "the SDK would take the 7702 path by default");

    const backend = new RailgunBackend({
        dir: ":memory:",
        chainId: 11155111,
        rpcUrls: ["http://127.0.0.1:1"],
        poiNodes: [],
        poiMode: "off",
        broadcastMode: "public_wallet",
        debug: false,
    });
    (backend as unknown as { useClassicRelayAdapt(): void }).useClassicRelayAdapt();
    assert.equal(routes7702(), false);
});

test("waku broadcaster starts without a trusted fee signer (none is published for Sepolia)", async () => {
    const started: unknown[] = [];
    const fake = {
        WakuBroadcasterClient: {
            start: async (_chain: unknown, options: unknown) => {
                started.push(options);
            },
            isStarted: () => true,
            stop: async () => undefined,
        },
    };
    const broadcaster = new WakuBroadcaster(11155111, {
        trustedFeeSigners: [],
        torActive: () => false,
        loadWaku: async () => fake as never,
    });
    await broadcaster.start();
    assert.equal(started.length, 1);
    assert.equal((started[0] as { trustedFeeSigner?: unknown }).trustedFeeSigner, undefined);
});

test("WALLET_SIGNER_WAKU_FEE_SIGNER parses a comma-separated list", () => {
    assert.deepEqual(loadConfig({}).wakuFeeSigners, []);
    assert.deepEqual(loadConfig({ WALLET_SIGNER_WAKU_FEE_SIGNER: " 0zk1a , ,0zk1b " }).wakuFeeSigners, [
        "0zk1a",
        "0zk1b",
    ]);
});
