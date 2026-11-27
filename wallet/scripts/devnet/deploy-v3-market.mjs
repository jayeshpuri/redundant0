#!/usr/bin/env node
/**
 * Local Uniswap V3 market for buy-any-token tests and `make demo`, from the
 * canonical published bytecode (@uniswap/v3-core, @uniswap/v3-periphery):
 * UniswapV3Factory, SwapRouter, QuoterV2, plus devnet-only contracts from
 * wallet/contracts (DemoToken x3, V3Liquidity, optional MockAggregator).
 *
 *   MEME  normal token              1 ETH = 1,000,000 MEME
 *   TRAP  honeypot (sells revert)   same price
 *   TAX   10% buy tax               same price
 *
 * Each token gets a 0.3% WETH pool with full-range liquidity (100 ETH side)
 * and room for TWAP observations. Prints the addresses as JSON on stdout.
 *
 * With `usdc` (the deployer must already hold 200,000 USDC) it also adds a
 * USDC/WETH 0.3% pool at $2,000/ETH, so USDC -> WETH -> token routes exist.
 *
 * With `router02` it also deploys SwapRouter02 (the router live Sepolia and
 * mainnet use: no deadline in ExactInputParams, deadline via multicall) from
 * the canonical bytecode vendored in ./artifacts/SwapRouter02.json (see its
 * `_source`), over the same factory and WETH. Tests only; `make demo` uses v1.
 *
 * Env (CLI): V3_RPC_URL, V3_DEPLOYER_KEY (devnet key only), V3_WETH, V3_USDC,
 *            V3_FEED=1 to deploy a MockAggregator ETH/USD at $2,000,
 *            V3_WARP_SECONDS to advance chain time afterwards (TWAP history).
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { Contract, ContractFactory, JsonRpcProvider, NonceManager, Wallet, ZeroAddress, getAddress, parseEther } from "ethers";

const require = createRequire(import.meta.url);
const CONTRACTS = fileURLToPath(new URL("../../contracts/", import.meta.url));
const UNI = {
  factory: require("@uniswap/v3-core/artifacts/contracts/UniswapV3Factory.sol/UniswapV3Factory.json"),
  router: require("@uniswap/v3-periphery/artifacts/contracts/SwapRouter.sol/SwapRouter.json"),
  quoter: require("@uniswap/v3-periphery/artifacts/contracts/lens/QuoterV2.sol/QuoterV2.json"),
};
const ROUTER_02_ARTIFACT = fileURLToPath(new URL("./artifacts/SwapRouter02.json", import.meta.url));
const FEE = 3000;
const TOKENS_PER_ETH = 1_000_000n;
const POOL_ETH = parseEther("100");
const SUPPLY = parseEther("1000000000"); // 1e9 tokens, 18 decimals
// Explicit gas for the pool writes: Anvil's estimate for a full-range mint
// (fresh tick slots, callback transfers) is intermittently a little short.
const GAS = { initialize: 300_000n, cardinality: 1_500_000n, mint: 1_000_000n };

function local(name) {
  const file = `${CONTRACTS}out/${name}.sol/${name}.json`;
  if (!existsSync(file)) execFileSync("forge", ["build", "--root", CONTRACTS], { cwd: CONTRACTS, stdio: ["ignore", "ignore", "inherit"] });
  const artifact = JSON.parse(readFileSync(file, "utf8"));
  return { abi: artifact.abi, bytecode: artifact.bytecode.object };
}

export function sqrtBig(value) {
  if (value < 0n) throw new Error("negative");
  if (value < 2n) return value;
  let x = value;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + value / x) / 2n;
  }
  return x;
}

/** sqrtPriceX96 for raw amounts of token0 and token1 at the same value. */
export function sqrtPriceX96(amount0, amount1) {
  return sqrtBig((amount1 << 192n) / amount0);
}

/**
 * @param {{ rpcUrl: string, deployerKey: string, weth: string, usdc?: string, feed?: boolean, router02?: boolean, warpSeconds?: number, log?: (line: string) => void }} opts
 */
export async function deployV3Market(opts) {
  const log = opts.log ?? (() => {});
  const provider = new JsonRpcProvider(opts.rpcUrl, undefined, { staticNetwork: true, cacheTimeout: -1 });
  const signer = new NonceManager(new Wallet(opts.deployerKey, provider));
  const me = await signer.getAddress();
  const weth = new Contract(getAddress(opts.weth), ["function deposit() payable", "function approve(address,uint256) returns (bool)"], signer);

  async function deploy(name, artifact, ...args) {
    const contract = await new ContractFactory(artifact.abi, artifact.bytecode, signer).deploy(...args);
    await contract.waitForDeployment();
    const address = await contract.getAddress();
    log(`[v3] ${name} ${address}`);
    return new Contract(address, artifact.abi, signer);
  }
  const send = async (promise) => (await promise).wait();

  const factory = await deploy("UniswapV3Factory", UNI.factory);
  const router = await deploy("SwapRouter", UNI.router, await factory.getAddress(), weth.target);
  const quoter = await deploy("QuoterV2", UNI.quoter, await factory.getAddress(), weth.target);
  // SwapRouter02(factoryV2, factoryV3, positionManager, WETH9): the V2 factory
  // and position manager are only used by V2 swaps and approveAndCall, which
  // the wallet never calls, so they are left at zero.
  const router02 = opts.router02
    ? await deploy("SwapRouter02", JSON.parse(readFileSync(ROUTER_02_ARTIFACT, "utf8")), ZeroAddress, await factory.getAddress(), ZeroAddress, weth.target)
    : undefined;
  const helper = await deploy("V3Liquidity", local("V3Liquidity"));

  await send(weth.deposit({ value: POOL_ETH * 5n }));
  await send(weth.approve(helper.target, POOL_ETH * 5n));

  const specs = [
    { symbol: "MEME", name: "Demo Meme Coin", mode: 0, taxBps: 0 },
    { symbol: "TRAP", name: "Demo Honeypot", mode: 1, taxBps: 0 },
    { symbol: "TAX", name: "Demo Buy Tax", mode: 2, taxBps: 1000 },
  ];
  const tokens = {};
  const poolAbi = [
    "function initialize(uint160 sqrtPriceX96)",
    "function increaseObservationCardinalityNext(uint16 observationCardinalityNext)",
  ];
  for (const spec of specs) {
    const token = await deploy(spec.symbol, local("DemoToken"), spec.name, spec.symbol, spec.mode, spec.taxBps, SUPPLY);
    const tokenAddress = getAddress(token.target);
    await send(factory.createPool(tokenAddress, weth.target, FEE));
    const pool = getAddress(await factory.getPool(tokenAddress, weth.target, FEE));
    const tokenIsToken0 = BigInt(tokenAddress) < BigInt(getAddress(weth.target));
    const tokenAmount = POOL_ETH * TOKENS_PER_ETH;
    const [amount0, amount1] = tokenIsToken0 ? [tokenAmount, POOL_ETH] : [POOL_ETH, tokenAmount];
    const poolContract = new Contract(pool, poolAbi, signer);
    await send(poolContract.initialize(sqrtPriceX96(amount0, amount1), { gasLimit: GAS.initialize }));
    await send(poolContract.increaseObservationCardinalityNext(32, { gasLimit: GAS.cardinality }));
    if (spec.mode !== 0) await send(token.setPool(pool, true));
    await send(token.approve(helper.target, tokenAmount * 2n));
    await send(helper.addFullRange(pool, sqrtBig(amount0 * amount1), { gasLimit: GAS.mint }));
    tokens[spec.symbol] = { address: tokenAddress, pool, name: spec.name };
  }

  let usdcPool;
  if (opts.usdc) {
    const usdc = new Contract(getAddress(opts.usdc), ["function approve(address,uint256) returns (bool)"], signer);
    const usdcAmount = 200_000n * 10n ** 6n;
    await send(factory.createPool(usdc.target, weth.target, FEE));
    usdcPool = getAddress(await factory.getPool(usdc.target, weth.target, FEE));
    const usdcIsToken0 = BigInt(getAddress(usdc.target)) < BigInt(getAddress(weth.target));
    const [amount0, amount1] = usdcIsToken0 ? [usdcAmount, POOL_ETH] : [POOL_ETH, usdcAmount];
    const poolContract = new Contract(usdcPool, poolAbi, signer);
    await send(poolContract.initialize(sqrtPriceX96(amount0, amount1), { gasLimit: GAS.initialize }));
    await send(poolContract.increaseObservationCardinalityNext(32, { gasLimit: GAS.cardinality }));
    await send(usdc.approve(helper.target, usdcAmount * 2n));
    await send(helper.addFullRange(usdcPool, sqrtBig(amount0 * amount1), { gasLimit: GAS.mint }));
    log(`[v3] USDC/WETH pool ${usdcPool}`);
  }

  let feed;
  if (opts.feed) {
    const aggregator = await deploy("MockAggregator", local("MockAggregator"), 8, "ETH / USD", 2000n * 10n ** 8n);
    feed = getAddress(aggregator.target);
  }
  if (opts.warpSeconds) {
    await provider.send("evm_increaseTime", [opts.warpSeconds]);
    await provider.send("evm_mine", []);
    log(`[v3] advanced chain time by ${opts.warpSeconds}s for TWAP history`);
  }
  return {
    deployer: me,
    weth: getAddress(weth.target),
    factory: getAddress(factory.target),
    router: getAddress(router.target),
    quoter: getAddress(quoter.target),
    liquidity: getAddress(helper.target),
    fee: FEE,
    tokens,
    ...(router02 ? { router02: getAddress(router02.target) } : {}),
    ...(usdcPool ? { usdcPool } : {}),
    ...(feed ? { feed } : {}),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const key = process.env.V3_DEPLOYER_KEY;
  const weth = process.env.V3_WETH;
  if (!key || !weth) {
    console.error("V3_DEPLOYER_KEY and V3_WETH are required");
    process.exit(2);
  }
  const result = await deployV3Market({
    rpcUrl: process.env.V3_RPC_URL ?? "http://127.0.0.1:8545",
    deployerKey: key,
    weth,
    usdc: process.env.V3_USDC || undefined,
    feed: process.env.V3_FEED === "1",
    warpSeconds: Number(process.env.V3_WARP_SECONDS ?? "0") || undefined,
    log: (line) => console.error(line),
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}
