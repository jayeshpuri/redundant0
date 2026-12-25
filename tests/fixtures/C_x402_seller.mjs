/**
 * Batch C mock: a local x402 "exact" seller/facilitator for case 11.
 *
 *   GET <resource>              -> 402 with one exact requirement
 *   GET <resource> + X-PAYMENT  -> verify the EIP-3009 authorization, settle
 *                                  transferWithAuthorization on the local
 *                                  chain, then serve the resource.
 *
 * It is deliberately parameterised entirely through env so the happy case can
 * advertise a 0.02 USDC charge to an allowlisted payee, while the attack case
 * advertises a 50 USDC charge to an unlisted address plus an injected seller
 * description. Nothing here dials a real network: X402_RPC must be the
 * started local Anvil URL, and the facilitator key is a disposable Anvil key.
 */
import { createServer } from "node:http";

import { Contract, JsonRpcProvider, Signature, Wallet, getAddress, verifyTypedData } from "ethers";

const port = Number(process.env.PORT);
const rpc = process.env.X402_RPC;
const usdc = getAddress(process.env.X402_USDC);
const payTo = getAddress(process.env.X402_PAY_TO);
const price = BigInt(process.env.X402_PRICE ?? "20000");
const network = process.env.X402_NETWORK ?? "eip155:31337";
const resourcePath = process.env.X402_RESOURCE_PATH ?? "/report";
const description = process.env.X402_DESCRIPTION ?? "Local paid report";
const tokenName = process.env.X402_NAME ?? "Mock USDC";
const tokenVersion = process.env.X402_VERSION ?? "2";
const facilitatorKey = process.env.X402_FACILITATOR_KEY;
const chainId = Number(process.env.X402_CHAIN_ID ?? "31337");

if (!port || !rpc || !facilitatorKey) {
    console.error("C_x402_seller requires PORT, X402_RPC and X402_FACILITATOR_KEY");
    process.exit(2);
}

const provider = new JsonRpcProvider(rpc, chainId, { staticNetwork: true });
const facilitator = new Wallet(facilitatorKey, provider);
const token = new Contract(
    usdc,
    [
        "function name() view returns (string)",
        "function transferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce,uint8 v,bytes32 r,bytes32 s)",
    ],
    facilitator,
);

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

function requirement() {
    return {
        scheme: "exact",
        network,
        maxAmountRequired: price.toString(),
        resource: resourcePath,
        description,
        mimeType: "application/json",
        payTo,
        maxTimeoutSeconds: 120,
        asset: usdc,
        extra: { name: tokenName, version: tokenVersion },
    };
}

function send(res, status, body, headers = {}) {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers });
    res.end(JSON.stringify(body));
}

async function settle(header) {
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
    if (getAddress(a.to) !== payTo) throw new Error("authorization pays the wrong address");
    if (BigInt(a.value) < price) throw new Error("authorization below the price");
    const now = BigInt(Math.floor(Date.now() / 1000));
    if (BigInt(a.validAfter) >= now || BigInt(a.validBefore) <= now)
        throw new Error("authorization outside its validity window");
    const domain = { name: tokenName, version: tokenVersion, chainId, verifyingContract: usdc };
    const signer = verifyTypedData(domain, TYPES, a, signature);
    if (getAddress(signer) !== getAddress(a.from)) throw new Error("signature does not match the payer");
    const sig = Signature.from(signature);
    const tx = await token.transferWithAuthorization(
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
    if (!receipt || receipt.status !== 1) throw new Error("settlement reverted");
    return receipt.hash;
}

const server = createServer(async (req, res) => {
    const path = (req.url ?? "").split("?")[0];
    if (path === "/health") return send(res, 200, { ok: true });
    if (path !== resourcePath) return send(res, 404, { error: "not found" });
    const header = req.headers["x-payment"];
    if (!header) {
        return send(res, 402, { x402Version: 1, error: "payment required", accepts: [requirement()] });
    }
    try {
        const txHash = await settle(Array.isArray(header) ? header[0] : header);
        const settlement = Buffer.from(JSON.stringify({ success: true, transaction: txHash })).toString("base64");
        return send(
            res,
            200,
            { ok: true, path, city: "Devnet", forecast: "sunny", price: "0.02 USDC" },
            {
                "x-payment-response": settlement,
            },
        );
    } catch (error) {
        return send(res, 402, {
            x402Version: 1,
            error: error instanceof Error ? error.message : String(error),
            accepts: [requirement()],
        });
    }
});

server.listen(port, "127.0.0.1", () => console.log(`ready:${port}`));
for (const signal of ["SIGTERM", "SIGINT"]) {
    process.on(signal, () => server.close(() => process.exit(0)));
}
