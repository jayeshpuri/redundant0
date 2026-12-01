import { test } from "node:test";
import assert from "node:assert/strict";
import { Interface, ZeroAddress, zeroPadValue, getAddress } from "ethers";
import { ABIRailgunSmartWallet, ABIRelayAdapt } from "@railgun-community/engine";
import { NETWORK_CONFIG, NetworkName } from "@railgun-community/shared-models";

import { decodeRailgunEffect, EffectDecodeError, type SdkBoundFields } from "../../src/shielded/wallet/effect.ts";
import { networkNameForChain } from "../../src/shielded/wallet/railgun.ts";

const SW = new Interface(ABIRailgunSmartWallet as never);
const RA = new Interface(ABIRelayAdapt as never);
const cfg = NETWORK_CONFIG[NetworkName.EthereumSepolia];
const CONTRACTS = {
    chainId: 11155111,
    proxy: cfg.proxyContract,
    relayAdapt: cfg.relayAdaptContract,
    wrappedBase: cfg.baseToken.wrappedAddress,
};
const USDC = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
const BOB = "0x2222222222222222222222222222222222222222";
const MALLORY = "0xBAD0000000000000000000000000000000000BAD";
const ZK = "0zk1" + "a".repeat(120);
const Z32 = "0x" + "00".repeat(32);
const N1 = "0x" + "11".repeat(32);

const token = (address: string) => ({ tokenType: 0, tokenAddress: address, tokenSubID: 0 });
const shieldRequest = (address: string, value: bigint) => ({
    preimage: { npk: N1, token: token(address), value },
    ciphertext: { encryptedBundle: [Z32, Z32, Z32], shieldKey: Z32 },
});
const proof = { a: { x: 0, y: 0 }, b: { x: [0, 0], y: [0, 0] }, c: { x: 0, y: 0 } };
function transaction(
    opts: {
        unshield?: number;
        npk?: string;
        token?: string;
        value?: bigint;
        chainId?: number;
        adapt?: string;
        nullifiers?: string[];
    } = {},
) {
    return {
        proof,
        merkleRoot: Z32,
        nullifiers: opts.nullifiers ?? [N1],
        commitments: [Z32],
        boundParams: {
            treeNumber: 0,
            minGasPrice: 0,
            unshield: opts.unshield ?? 0,
            chainID: opts.chainId ?? 11155111,
            adaptContract: opts.adapt ?? ZeroAddress,
            adaptParams: Z32,
            commitmentCiphertext: [],
        },
        unshieldPreimage: { npk: opts.npk ?? Z32, token: token(opts.token ?? ZeroAddress), value: opts.value ?? 0n },
    };
}
const bound = (over: Partial<SdkBoundFields> = {}): SdkBoundFields => ({
    action: "private_transfer",
    tokenAddress: USDC,
    amountBase: 20_000_000n,
    recipientAddress: ZK,
    native: false,
    ...over,
});
const tx = (to: string, data: string, value = 0n) => ({ to, data, value, gasLimit: 100n, maxFeePerGas: 3n });

test("networkNameForChain refuses chains without Railgun instead of defaulting to Sepolia", () => {
    assert.equal(networkNameForChain(11155111), NetworkName.EthereumSepolia);
    // Base (8453) gained a Railgun deployment in shared-models 8; Optimism and
    // Base Sepolia still have none.
    assert.throws(() => networkNameForChain(10), /no deployment for chain 10\b/);
    assert.throws(() => networkNameForChain(84532), /no deployment for chain 84532/);
});

test("ERC-20 shield: token, amount and target are decoded from calldata", () => {
    const data = SW.encodeFunctionData("shield", [[shieldRequest(USDC, 20_000_000n)]]);
    const e = decodeRailgunEffect(tx(CONTRACTS.proxy, data), CONTRACTS, bound({ action: "shield" }), 0n);
    assert.equal(e.action, "shield");
    assert.equal(e.tokenAddress, USDC.toLowerCase());
    assert.equal(e.amountBase, 20_000_000n);
    assert.equal(e.gasWei, 300n);
    assert.deepEqual(e.contractsTouched, ["railgun", USDC.toLowerCase()]);
    assert.deepEqual(e.verified, { target: true, token: true, amount: true, recipient: false });
});

test("ERC-20 shield with an inflated amount is visible in the decoded effect", () => {
    const data = SW.encodeFunctionData("shield", [[shieldRequest(USDC, 20_000_000_000_000_000_000n)]]);
    const e = decodeRailgunEffect(tx(CONTRACTS.proxy, data), CONTRACTS, bound({ action: "shield" }), 0n);
    assert.equal(e.amountBase, 20_000_000_000_000_000_000n);
});

test("private transfer: no unshield, encrypted fields stay bound to the SDK input", () => {
    const data = SW.encodeFunctionData("transact", [[transaction()]]);
    const e = decodeRailgunEffect(tx(CONTRACTS.proxy, data), CONTRACTS, bound(), 7n);
    assert.equal(e.action, "private_transfer");
    assert.equal(e.chainId, 11155111);
    assert.equal(e.feeBase, 7n);
    assert.equal(e.recipientAddress, ZK);
    assert.equal(e.verified.recipient, false);
});

test("ERC-20 unshield: recipient, token and amount come from the unshield preimage", () => {
    const data = SW.encodeFunctionData("transact", [
        [transaction({ unshield: 1, npk: zeroPadValue(BOB, 32), token: USDC, value: 20_000_000n })],
    ]);
    const e = decodeRailgunEffect(
        tx(CONTRACTS.proxy, data),
        CONTRACTS,
        bound({ action: "unshield", recipientAddress: BOB }),
        0n,
    );
    assert.equal(e.action, "unshield");
    assert.equal(e.recipientAddress, getAddress(BOB));
    assert.equal(e.tokenAddress, USDC.toLowerCase());
    assert.equal(e.amountBase, 20_000_000n);
    assert.equal(e.verified.recipient, true);
});

test("tampered unshield recipient is decoded as the attacker, not echoed from the draft", () => {
    const data = SW.encodeFunctionData("transact", [
        [transaction({ unshield: 1, npk: zeroPadValue(MALLORY, 32), token: USDC, value: 20_000_000n })],
    ]);
    const e = decodeRailgunEffect(
        tx(CONTRACTS.proxy, data),
        CONTRACTS,
        bound({ action: "unshield", recipientAddress: BOB }),
        0n,
    );
    assert.equal(e.recipientAddress, getAddress(MALLORY));
});

test("native ETH shield: RelayAdapt multicall wrapBase + shield of the wrapped base token", () => {
    const amount = 10n ** 17n;
    const data = RA.encodeFunctionData("multicall", [
        true,
        [
            { to: CONTRACTS.relayAdapt, data: RA.encodeFunctionData("wrapBase", [amount]), value: 0 },
            {
                to: CONTRACTS.relayAdapt,
                data: RA.encodeFunctionData("shield", [[shieldRequest(CONTRACTS.wrappedBase, amount)]]),
                value: 0,
            },
        ],
    ]);
    const e = decodeRailgunEffect(
        tx(CONTRACTS.relayAdapt, data, amount),
        CONTRACTS,
        bound({ action: "shield", native: true }),
        0n,
    );
    assert.equal(e.action, "shield");
    assert.equal(e.native, true);
    assert.equal(e.nativeValueWei, amount);
    assert.equal(e.tokenAddress, CONTRACTS.wrappedBase.toLowerCase());
    assert.equal(e.amountBase, amount);
    assert.deepEqual(e.contractsTouched, ["railgun"]);
});

test("native ETH shield that wraps a different amount than it shields is flagged", () => {
    const data = RA.encodeFunctionData("multicall", [
        true,
        [
            { to: CONTRACTS.relayAdapt, data: RA.encodeFunctionData("wrapBase", [5n]), value: 0 },
            {
                to: CONTRACTS.relayAdapt,
                data: RA.encodeFunctionData("shield", [[shieldRequest(CONTRACTS.wrappedBase, 9n)]]),
                value: 0,
            },
        ],
    ]);
    const e = decodeRailgunEffect(
        tx(CONTRACTS.relayAdapt, data, 5n),
        CONTRACTS,
        bound({ action: "shield", native: true }),
        0n,
    );
    assert.ok(e.contractsTouched.includes("relay-call:wrap-amount-mismatch"));
});

test("native ETH unshield: relay unshields to RelayAdapt, then unwrap + transfer ETH to the recipient", () => {
    const amount = 10n ** 17n;
    const data = RA.encodeFunctionData("relay", [
        [
            transaction({
                unshield: 1,
                npk: zeroPadValue(CONTRACTS.relayAdapt, 32),
                token: CONTRACTS.wrappedBase,
                value: amount,
                adapt: CONTRACTS.relayAdapt,
            }),
        ],
        {
            random: "0x" + "ab".repeat(31),
            requireSuccess: true,
            minGasLimit: 0,
            calls: [
                { to: CONTRACTS.relayAdapt, data: RA.encodeFunctionData("unwrapBase", [0]), value: 0 },
                {
                    to: CONTRACTS.relayAdapt,
                    data: RA.encodeFunctionData("transfer", [[{ token: token(ZeroAddress), to: BOB, value: 0 }]]),
                    value: 0,
                },
            ],
        },
    ]);
    const e = decodeRailgunEffect(
        tx(CONTRACTS.relayAdapt, data),
        CONTRACTS,
        bound({ action: "unshield", native: true, recipientAddress: BOB }),
        0n,
    );
    assert.equal(e.action, "unshield");
    assert.equal(e.native, true);
    assert.equal(e.recipientAddress, getAddress(BOB));
    assert.equal(e.amountBase, amount);
    assert.deepEqual(e.contractsTouched, ["railgun"]);
});

test("native ETH unshield with an extra call to another contract is flagged", () => {
    const data = RA.encodeFunctionData("relay", [
        [
            transaction({
                unshield: 1,
                npk: zeroPadValue(CONTRACTS.relayAdapt, 32),
                token: CONTRACTS.wrappedBase,
                value: 1n,
                adapt: CONTRACTS.relayAdapt,
            }),
        ],
        {
            random: "0x" + "ab".repeat(31),
            requireSuccess: true,
            minGasLimit: 0,
            calls: [
                { to: CONTRACTS.relayAdapt, data: RA.encodeFunctionData("unwrapBase", [0]), value: 0 },
                {
                    to: CONTRACTS.relayAdapt,
                    data: RA.encodeFunctionData("transfer", [[{ token: token(ZeroAddress), to: BOB, value: 0 }]]),
                    value: 0,
                },
                { to: MALLORY, data: "0x", value: 1 },
            ],
        },
    ]);
    const e = decodeRailgunEffect(
        tx(CONTRACTS.relayAdapt, data),
        CONTRACTS,
        bound({ action: "unshield", native: true, recipientAddress: BOB }),
        0n,
    );
    assert.ok(e.contractsTouched.includes(MALLORY.toLowerCase()));
});

test("a transaction to a non-Railgun target reports the real target", () => {
    const data = SW.encodeFunctionData("transact", [[transaction()]]);
    const e = decodeRailgunEffect(tx(MALLORY, data), CONTRACTS, bound(), 0n);
    assert.equal(e.verified.target, false);
    assert.deepEqual(e.contractsTouched, [MALLORY.toLowerCase()]);
});

test("malformed or unknown calldata is refused", () => {
    assert.throws(
        () => decodeRailgunEffect(tx(CONTRACTS.proxy, "0xdeadbeef"), CONTRACTS, bound(), 0n),
        EffectDecodeError,
    );
    assert.throws(() => decodeRailgunEffect(tx(CONTRACTS.proxy, "0x"), CONTRACTS, bound(), 0n), EffectDecodeError);
    const fee = SW.encodeFunctionData("shieldFee", []);
    assert.throws(
        () => decodeRailgunEffect(tx(CONTRACTS.proxy, fee), CONTRACTS, bound(), 0n),
        /unexpected Railgun proxy call/,
    );
});

test("transactions that disagree on chain id, or spend nothing, are refused", () => {
    const mixed = SW.encodeFunctionData("transact", [[transaction(), transaction({ chainId: 1 })]]);
    assert.throws(() => decodeRailgunEffect(tx(CONTRACTS.proxy, mixed), CONTRACTS, bound(), 0n), /chain id/);
    const empty = SW.encodeFunctionData("transact", [[transaction({ nullifiers: [] })]]);
    assert.throws(() => decodeRailgunEffect(tx(CONTRACTS.proxy, empty), CONTRACTS, bound(), 0n), /spends no notes/);
});

test("two shield requests in one transaction are refused", () => {
    const data = SW.encodeFunctionData("shield", [[shieldRequest(USDC, 1n), shieldRequest(USDC, 2n)]]);
    assert.throws(
        () => decodeRailgunEffect(tx(CONTRACTS.proxy, data), CONTRACTS, bound({ action: "shield" }), 0n),
        /one shield request/,
    );
});

test("testnet lock: the Railgun engine and the signer refuse mainnet chains", async () => {
    const { RailgunBackend } = await import("../../src/shielded/wallet/railgun.ts");
    assert.throws(
        () =>
            new RailgunBackend({
                dir: "/nonexistent",
                chainId: 1,
                rpcUrls: [],
                poiNodes: [],
                poiMode: "off",
                broadcastMode: "public_wallet",
                debug: false,
            }),
        /not a test network/,
    );
    const { Signer } = await import("../../src/shielded/signer.ts");
    assert.throws(
        () =>
            new Signer(
                { chainId: 137 } as never,
                {} as never,
                { onLock: undefined } as never,
                {} as never,
                {} as never,
            ),
        /not a test network/,
    );
});

// ---------- private swap (RelayAdapt cross-contract calls) ----------

const ROUTER = "0xeE567Fe1712Faf6149d80dA1E6934E354124CfE3";
const LEGS = new Interface([
    "function approve(address spender, uint256 amount)",
    "function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] path, address to, uint256 deadline)",
]);

function swapRelay(
    opts: {
        swapTo?: string;
        approveSpender?: string;
        reshield?: string;
        extra?: { to: string; data: string }[];
        approveAmount?: bigint;
    } = {},
) {
    const amount = 10_000_000n; // 10 USDC unshielded
    const swapIn = 9_975_000n; // after the 0.25% unshield fee
    return RA.encodeFunctionData("relay", [
        [
            transaction({
                unshield: 1,
                npk: zeroPadValue(CONTRACTS.relayAdapt, 32),
                token: USDC,
                value: amount,
                adapt: CONTRACTS.relayAdapt,
            }),
        ],
        {
            random: "0x" + "cd".repeat(31),
            requireSuccess: true,
            minGasLimit: 0,
            calls: [
                {
                    to: USDC,
                    data: LEGS.encodeFunctionData("approve", [
                        opts.approveSpender ?? ROUTER,
                        opts.approveAmount ?? swapIn,
                    ]),
                    value: 0,
                },
                {
                    to: ROUTER,
                    data: LEGS.encodeFunctionData("swapExactTokensForTokens", [
                        swapIn,
                        1_000n,
                        [USDC, CONTRACTS.wrappedBase],
                        opts.swapTo ?? CONTRACTS.relayAdapt,
                        9_999_999_999n,
                    ]),
                    value: 0,
                },
                ...(opts.extra ?? []).map((c) => ({ ...c, value: 0 })),
                {
                    to: CONTRACTS.relayAdapt,
                    data: RA.encodeFunctionData("shield", [
                        [shieldRequest(opts.reshield ?? CONTRACTS.wrappedBase, 0n)],
                    ]),
                    value: 0,
                },
            ],
        },
    ]);
}

test("private swap: unshield, approve, router swap to RelayAdapt and reshield are decoded", () => {
    const e = decodeRailgunEffect(
        tx(CONTRACTS.relayAdapt, swapRelay()),
        CONTRACTS,
        bound({ action: "private_swap" }),
        0n,
    );
    assert.equal(e.action, "private_swap");
    assert.equal(e.tokenAddress, USDC.toLowerCase());
    assert.equal(e.amountBase, 10_000_000n);
    assert.equal(e.swap!.router, ROUTER.toLowerCase());
    assert.deepEqual(e.swap!.path, [USDC.toLowerCase(), CONTRACTS.wrappedBase.toLowerCase()]);
    assert.equal(e.swap!.amountIn, 9_975_000n);
    assert.equal(e.swap!.approveAmount, 9_975_000n);
    assert.equal(e.swap!.minOut, 1_000n);
    assert.deepEqual(e.swap!.reshieldTokens, [CONTRACTS.wrappedBase.toLowerCase()]);
    assert.deepEqual(e.contractsTouched.sort(), ["railgun", ROUTER.toLowerCase(), USDC.toLowerCase()].sort());
});

test("private swap tampering is visible: output to an attacker, no reshield, extra calls", () => {
    const stolen = decodeRailgunEffect(
        tx(CONTRACTS.relayAdapt, swapRelay({ swapTo: MALLORY })),
        CONTRACTS,
        bound({ action: "private_swap" }),
        0n,
    );
    assert.ok(stolen.contractsTouched.includes("relay-call:swap-output-not-to-relay-adapt"));
    const noReshield = decodeRailgunEffect(
        tx(CONTRACTS.relayAdapt, swapRelay({ reshield: USDC })),
        CONTRACTS,
        bound({ action: "private_swap" }),
        0n,
    );
    assert.ok(noReshield.contractsTouched.includes("relay-call:swap-output-not-reshielded"));
    const extra = decodeRailgunEffect(
        tx(
            CONTRACTS.relayAdapt,
            swapRelay({ extra: [{ to: USDC, data: LEGS.encodeFunctionData("approve", [MALLORY, 1n]) }] }),
        ),
        CONTRACTS,
        bound({ action: "private_swap" }),
        0n,
    );
    assert.ok(extra.contractsTouched.includes("relay-call:extra-approve"));
    const spender = decodeRailgunEffect(
        tx(CONTRACTS.relayAdapt, swapRelay({ approveSpender: MALLORY })),
        CONTRACTS,
        bound({ action: "private_swap" }),
        0n,
    );
    assert.equal(spender.swap!.approveSpender, MALLORY.toLowerCase());
});
