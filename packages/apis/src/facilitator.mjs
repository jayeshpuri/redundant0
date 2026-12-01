/**
 * Shared x402 seller/facilitator for the local paid APIs (Sepolia test funds).
 *
 * Extracted from the original single-endpoint `x402-server.mjs` so every
 * registered API in `packages/apis/src/registry.mjs` shares one payment contract:
 *
 *   GET <path>            -> 402 with an `exact` payment requirement
 *   GET <path> + X-PAYMENT -> verify the EIP-3009 authorization, settle it
 *                             on-chain with transferWithAuthorization (paid
 *                             by the facilitator key), let the endpoint serve.
 *
 * The factory keeps this module importable offline (tests construct it with
 * dummy env; nothing dials the RPC until verify/settle).
 */
import { Contract, JsonRpcProvider, Signature, Wallet, getAddress, verifyTypedData } from "ethers";

// Mirrors DEFAULT_SEPOLIA_RPC_URL in packages/wallet/src/chains.ts (X402_RPC_URL overrides it).
export const DEFAULT_SEPOLIA_RPC_URL = "https://eth-sepolia.g.alchemy.com/v2/qNkPWtpPRHTWTmsFdCvbQ";

const TYPES = {
    TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
    ],
};

export function requiredEnv(env, name) {
    const value = env[name];
    if (!value) {
        console.error(`[apis] missing ${name}`);
        process.exit(2);
    }
    return value;
}

/** Decode and shape-check the base64 `X-PAYMENT` header; throws on garbage. */
export function parsePayment(header, network) {
    let payment;
    try {
        payment = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
    } catch {
        throw new Error("X-PAYMENT is not base64 JSON");
    }
    if (payment?.x402Version !== 1 || payment.scheme !== "exact" || payment.network !== network) {
        throw new Error("unsupported payment scheme or network");
    }
    const { signature, authorization: a } = payment.payload ?? {};
    if (!signature || !a) throw new Error("missing signature or authorization");
    return { signature, authorization: a };
}

export function createFacilitator(env) {
    const rpc = env.X402_RPC_URL || DEFAULT_SEPOLIA_RPC_URL;
    const usdcAddress = getAddress(requiredEnv(env, "X402_USDC"));
    const payTo = getAddress(requiredEnv(env, "X402_PAY_TO"));
    const network = env.X402_NETWORK ?? "sepolia";

    const provider = new JsonRpcProvider(rpc);
    const facilitator = new Wallet(requiredEnv(env, "X402_FACILITATOR_KEY"), provider);
    const usdc = new Contract(
        usdcAddress,
        [
            "function name() view returns (string)",
            "function version() view returns (string)",
            "function balanceOf(address) view returns (uint256)",
            "function authorizationState(address,bytes32) view returns (bool)",
            "function transferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce,uint8 v,bytes32 r,bytes32 s)",
        ],
        facilitator,
    );

    let tokenName = "USDC";
    let tokenVersion = "2";
    let chainId = 11155111;

    function requirement({ resource, description, price }) {
        return {
            scheme: "exact",
            network,
            maxAmountRequired: BigInt(price).toString(),
            resource,
            description,
            mimeType: "application/json",
            payTo,
            maxTimeoutSeconds: 120,
            asset: usdcAddress,
            extra: { name: tokenName, version: tokenVersion },
        };
    }

    /** Facilitator verify: returns the payer or throws with a reason. */
    async function verify(header, price) {
        const { signature, authorization: a } = parsePayment(header, network);
        if (getAddress(a.to) !== payTo) throw new Error("authorization pays the wrong address");
        if (BigInt(a.value) < BigInt(price)) throw new Error("authorization below the price");
        const now = BigInt(Math.floor(Date.now() / 1000));
        if (BigInt(a.validAfter) >= now || BigInt(a.validBefore) <= now)
            throw new Error("authorization outside its validity window");
        const domain = { name: tokenName, version: tokenVersion, chainId, verifyingContract: usdcAddress };
        const signer = verifyTypedData(domain, TYPES, a, signature);
        if (getAddress(signer) !== getAddress(a.from)) throw new Error("signature does not match the payer");
        if (await usdc.authorizationState(a.from, a.nonce)) throw new Error("authorization already used");
        if ((await usdc.balanceOf(a.from)) < BigInt(a.value)) throw new Error("payer balance too low");
        return { a, signature };
    }

    /** Facilitator settle: submits transferWithAuthorization and waits for it. */
    async function settle({ a, signature }) {
        const sig = Signature.from(signature);
        const tx = await usdc.transferWithAuthorization(
            a.from,
            a.to,
            a.value,
            a.validAfter,
            a.validBefore,
            a.nonce,
            sig.v,
            sig.r,
            sig.s,
        );
        const receipt = await tx.wait();
        if (!receipt || receipt.status !== 1) throw new Error(`settlement ${tx.hash} reverted`);
        return tx.hash;
    }

    async function loadTokenMetadata() {
        chainId = Number((await provider.getNetwork()).chainId);
        tokenName = await usdc.name().catch(() => tokenName);
        tokenVersion = await usdc.version().catch(() => tokenVersion);
    }

    return { payTo, network, requirement, verify, settle, loadTokenMetadata };
}

export function send(res, status, body, headers = {}) {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers });
    res.end(JSON.stringify(body));
}
