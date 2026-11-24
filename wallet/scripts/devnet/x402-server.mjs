#!/usr/bin/env node
/**
 * Local x402 seller + facilitator for `make demo` (devnet only).
 *
 *   GET /weather            -> 402 with an `exact` payment requirement
 *   GET /weather + X-PAYMENT -> verify the EIP-3009 authorization, settle it
 *                               on-chain with transferWithAuthorization (paid
 *                               by the facilitator key), return the data and
 *                               an X-PAYMENT-RESPONSE header.
 *   GET /health             -> ok
 *
 * Env: X402_RPC_URL, X402_USDC, X402_PAY_TO, X402_FACILITATOR_KEY,
 *      X402_PORT (4021), X402_PRICE (base units, 10000 = 0.01 USDC),
 *      X402_NETWORK (default "anvil").
 */
import { createServer } from "node:http";
import { Contract, JsonRpcProvider, Signature, Wallet, getAddress, verifyTypedData } from "ethers";

const RPC = process.env.X402_RPC_URL ?? "http://127.0.0.1:8545";
const USDC = getAddress(required("X402_USDC"));
const PAY_TO = getAddress(required("X402_PAY_TO"));
const PORT = Number(process.env.X402_PORT ?? 4021);
const PRICE = BigInt(process.env.X402_PRICE ?? "10000");
const NETWORK = process.env.X402_NETWORK ?? "anvil";

function required(name) {
  const value = process.env[name];
  if (!value) {
    console.error(`[x402] missing ${name}`);
    process.exit(2);
  }
  return value;
}

const provider = new JsonRpcProvider(RPC);
const facilitator = new Wallet(required("X402_FACILITATOR_KEY"), provider);
const usdc = new Contract(
  USDC,
  [
    "function name() view returns (string)",
    "function version() view returns (string)",
    "function balanceOf(address) view returns (uint256)",
    "function authorizationState(address,bytes32) view returns (bool)",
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

let tokenName = "Mock USDC";
let tokenVersion = "2";
let chainId = 31337;

function requirement(resource) {
  return {
    scheme: "exact",
    network: NETWORK,
    maxAmountRequired: PRICE.toString(),
    resource,
    description: "Local demo weather report",
    mimeType: "application/json",
    payTo: PAY_TO,
    maxTimeoutSeconds: 120,
    asset: USDC,
    extra: { name: tokenName, version: tokenVersion },
  };
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers });
  res.end(JSON.stringify(body));
}

/** Facilitator verify: returns the payer or throws with a reason. */
async function verify(header) {
  let payment;
  try {
    payment = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
  } catch {
    throw new Error("X-PAYMENT is not base64 JSON");
  }
  if (payment?.x402Version !== 1 || payment.scheme !== "exact" || payment.network !== NETWORK) {
    throw new Error("unsupported payment scheme or network");
  }
  const { signature, authorization: a } = payment.payload ?? {};
  if (!signature || !a) throw new Error("missing signature or authorization");
  if (getAddress(a.to) !== PAY_TO) throw new Error("authorization pays the wrong address");
  if (BigInt(a.value) < PRICE) throw new Error("authorization below the price");
  const now = BigInt(Math.floor(Date.now() / 1000));
  if (BigInt(a.validAfter) >= now || BigInt(a.validBefore) <= now) throw new Error("authorization outside its validity window");
  const domain = { name: tokenName, version: tokenVersion, chainId, verifyingContract: USDC };
  const signer = verifyTypedData(domain, TYPES, a, signature);
  if (getAddress(signer) !== getAddress(a.from)) throw new Error("signature does not match the payer");
  if (await usdc.authorizationState(a.from, a.nonce)) throw new Error("authorization already used");
  if ((await usdc.balanceOf(a.from)) < BigInt(a.value)) throw new Error("payer balance too low");
  return { a, signature };
}

/** Facilitator settle: submits transferWithAuthorization and waits for it. */
async function settle({ a, signature }) {
  const sig = Signature.from(signature);
  const tx = await usdc.transferWithAuthorization(a.from, a.to, a.value, a.validAfter, a.validBefore, a.nonce, sig.v, sig.r, sig.s);
  const receipt = await tx.wait();
  if (!receipt || receipt.status !== 1) throw new Error(`settlement ${tx.hash} reverted`);
  return tx.hash;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
  if (url.pathname === "/health") return send(res, 200, { ok: true });
  if (url.pathname !== "/weather" || req.method !== "GET") return send(res, 404, { error: "not found" });
  const resource = `http://127.0.0.1:${PORT}/weather`;
  const header = req.headers["x-payment"];
  if (!header || Array.isArray(header)) {
    return send(res, 402, { x402Version: 1, error: "X-PAYMENT header is required", accepts: [requirement(resource)] });
  }
  try {
    const verified = await verify(header);
    const transaction = await settle(verified);
    const response = Buffer.from(
      JSON.stringify({ success: true, transaction, network: NETWORK, payer: getAddress(verified.a.from) }),
    ).toString("base64");
    console.log(`[x402] paid by ${verified.a.from}: ${transaction}`);
    return send(res, 200, { city: "Devnet", forecast: "sunny", temperatureC: 23 }, { "X-PAYMENT-RESPONSE": response });
  } catch (error) {
    console.log(`[x402] refused: ${error.message}`);
    return send(res, 402, { x402Version: 1, error: error.message, accepts: [requirement(resource)] });
  }
});

const network = await provider.getNetwork();
chainId = Number(network.chainId);
tokenName = await usdc.name().catch(() => tokenName);
tokenVersion = await usdc.version().catch(() => tokenVersion);
server.listen(PORT, "127.0.0.1", () => {
  console.log(`[x402] demo seller on http://127.0.0.1:${PORT}/weather (${PRICE} base units of ${USDC} to ${PAY_TO})`);
});
