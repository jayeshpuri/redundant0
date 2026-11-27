/**
 * Buy-any-token end to end on a fresh Anvil with the canonical Uniswap V3
 * bytecode (factory, SwapRouter, QuoterV2), devnet tokens (normal, honeypot,
 * 10% buy tax), a USDC/WETH pool and a mock Chainlink ETH/USD feed.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Contract, JsonRpcProvider, Wallet, formatUnits, parseEther } from "ethers";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

import { loadConfig } from "../../src/mcp/config.ts";
import { initPolicy, savePolicy } from "../../src/mcp/policy.ts";
// @ts-expect-error -- plain .mjs devnet script without type declarations
import { deployV3Market } from "../../scripts/devnet/deploy-v3-market.mjs";
import { ANVIL_ADDR_0, ANVIL_KEY_0, call, connect, startAnvil, startFakeBridge, stopAnvil, type FakeBridge } from "./helpers/devchain.ts";

const CONTRACTS = new URL("../../contracts", import.meta.url).pathname;
const MARKET_KEY = "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba"; // anvil #5
const WHALE_KEY = "0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e"; // anvil #6

interface Market {
  weth: string;
  factory: string;
  router: string;
  quoter: string;
  feed: string;
  usdcPool: string;
  tokens: Record<"MEME" | "TRAP" | "TAX", { address: string; pool: string }>;
}

const temp = mkdtempSync(join(tmpdir(), "agent-trade-"));
let anvil: Awaited<ReturnType<typeof startAnvil>>;
let bridge: FakeBridge;
let client: Client;
let provider: JsonRpcProvider;
let market: Market;
let usdc = "";
const ERC20 = ["function balanceOf(address) view returns (uint256)", "function mint(address,uint256)", "function approve(address,uint256) returns (bool)"];

function forgeCreate(contract: string, ...args: string[]): string {
  const output = execFileSync(
    "forge",
    ["create", contract, "--root", CONTRACTS, "--broadcast", "--rpc-url", anvil.url, "--private-key", ANVIL_KEY_0, ...(args.length ? ["--constructor-args", ...args] : [])],
    { cwd: CONTRACTS, encoding: "utf8", timeout: 300_000 },
  );
  const match = /Deployed to:\s*(0x[0-9a-fA-F]{40})/.exec(output.replace(/\x1b\[[0-9;]*m/g, ""));
  if (!match) throw new Error(`forge create ${contract} failed:\n${output}`);
  return match[1]!;
}

const balanceOf = async (token: string, who = ANVIL_ADDR_0) => (await new Contract(token, ERC20, provider).balanceOf(who)) as bigint;

before(async () => {
  anvil = await startAnvil(31337, ["--hardfork", "prague"]);
  provider = new JsonRpcProvider(anvil.url, 31337);
  const weth = forgeCreate("src/WETH9.sol:WETH9");
  usdc = forgeCreate("src/MockUSDC.sol:MockUSDC", "1000000");
  const maker = new Wallet(MARKET_KEY, provider);
  const usdcAsDeployer = new Contract(usdc, ERC20, new Wallet(ANVIL_KEY_0, provider));
  await (await usdcAsDeployer.mint(maker.address, 250_000n * 10n ** 6n)).wait();
  await (await usdcAsDeployer.mint(ANVIL_ADDR_0, 1_000n * 10n ** 6n)).wait();
  market = (await deployV3Market({ rpcUrl: anvil.url, deployerKey: MARKET_KEY, weth, usdc, feed: true, warpSeconds: 1900 })) as Market;

  bridge = await startFakeBridge(temp);
  const walletDir = join(temp, "wallet");
  mkdirSync(walletDir, { recursive: true, mode: 0o700 });
  const env = {
    ...process.env,
    WALLET_DIR: walletDir,
    WALLET_KEY_FILE: join(walletDir, "key"),
    WALLET_NETWORKS_FILE: join(walletDir, "networks.json"),
    WALLET_POLICY_FILE: join(walletDir, "policy.json"),
    WALLET_POLICY_KEY_FILE: join(walletDir, "policy.key"),
    WALLET_LEDGER_FILE: join(walletDir, "ledger.jsonl"),
    WALLET_AUDIT_FILE: join(walletDir, "audit.jsonl"),
    CONTACTBOOK_FILE: join(temp, "contacts.json"),
    WALLET_APPROVAL_BRIDGE: bridge.file,
    WALLET_APPROVAL_TIMEOUT_MS: "20000",
    WALLET_SIGNER_ENABLED: "0",
    EVM_RPC_URL: anvil.url,
    EVM_CHAIN_ID: "31337",
  };
  const config = loadConfig(env as NodeJS.ProcessEnv);
  writeFileSync(config.keyFile, `${ANVIL_KEY_0}\n`, { mode: 0o600 });
  writeFileSync(config.networksFile, JSON.stringify({ networks: [{ name: "Local Anvil", chainId: 31337, rpcUrl: anvil.url, nativeSymbol: "ETH" }] }));
  writeFileSync(env.CONTACTBOOK_FILE, "[]");
  const base = initPolicy(config, { force: true }).policy;
  savePolicy(config, {
    ...base,
    perTxCapWei: parseEther("1").toString(),
    tokens: [
      { chainId: 31337, address: usdc, symbol: "USDC", decimals: 6, maxPerTx: "1000000000", maxDaily: "10000000000" },
      { chainId: 31337, address: weth, symbol: "WETH", decimals: 18, maxPerTx: parseEther("1").toString(), maxDaily: parseEther("5").toString() },
    ],
    agent: {
      mode: "guard",
      allowlists: { addresses: [], tokenRecipients: [] },
      outflow: { windowHours: 24, limitUsd: "1000" },
      // Signed fallback prices deliberately differ from the feed ($2,000) so the source is visible.
      prices: { ETH: "1500", WETH: "1500", USDC: "1" },
      venues: [{ chainId: 31337, kind: "uniswap_v3", name: "Uniswap V3 (local)", address: market.router, quoter: market.quoter, routerVersion: "v1" }],
      priceFeeds: [{ chainId: 31337, symbol: "ETH", address: market.feed, maxAgeSeconds: 3600 }],
      tokenBuy: { unlistedMaxUsd: "50", maxTaxPct: 5, maxPriceImpactPct: 10, twapSeconds: 1800, maxTwapDeviationPct: 5 },
    },
  });
  client = await connect(env);
});

after(async () => {
  await client?.close().catch(() => undefined);
  await bridge?.close();
  if (anvil) await stopAnvil(anvil.child);
  rmSync(temp, { recursive: true, force: true });
});

test("token price: any token by address, from the pool and the Chainlink feed; unknown symbols need an address", async () => {
  const meme = await call(client, "wallet_token_price", { token: market.tokens.MEME.address });
  assert.equal(meme.__isError, false, JSON.stringify(meme));
  const price = meme.price as { amount: number; in: string };
  assert.equal(price.in, "ETH");
  assert.ok(price.amount > 0.00000099 && price.amount < 0.00000101, `~1e-6 ETH per MEME, got ${price.amount}`);
  assert.ok(Math.abs((meme.priceUsd as number) - 0.002) < 0.00002, `~$0.002 via the $2,000 feed, got ${meme.priceUsd}`);
  assert.match(String(meme.usdSource), /chainlink/);
  assert.equal((meme.token as { listed: boolean }).listed, false);
  assert.ok((meme.twap as Array<{ deviationPct: number }>)[0]!.deviationPct < 0.1);

  const eth = await call(client, "wallet_token_price", { token: "ETH" });
  assert.equal(eth.priceUsd, 2000);
  assert.equal(eth.usdSource, "chainlink");

  const table = await call(client, "wallet_price", { symbols: ["ETH", "usdc"] });
  assert.deepEqual(table.prices, { ETH: 2000, USDC: 1 });
  assert.deepEqual(table.sources, { ETH: "chainlink", USDC: "signed policy" });

  const bySymbol = await call(client, "wallet_token_price", { token: "MEME" });
  assert.match(String(bySymbol.error), /contract address/);
  const noCode = await call(client, "wallet_token_price", { token: "0x000000000000000000000000000000000000dEaD" });
  assert.match(String(noCode.error), /no contract code/);
});

test("buy a normal token with ETH: quote passes every check, one approval, tokens arrive", async () => {
  const quote = await call(client, "wallet_buy_quote", { token: market.tokens.MEME.address, spend: "0.01" });
  assert.equal(quote.__isError, false, JSON.stringify(quote));
  assert.match(String(quote.verdict), /passes the safety checks/, JSON.stringify(quote));
  const sim = quote.safetySimulation as { buy: string; sellBack: string; buyTaxPct: number; sellTaxPct: number };
  assert.deepEqual([sim.buy, sim.sellBack, sim.buyTaxPct, sim.sellTaxPct], ["ok", "ok", 0, 0]);
  assert.ok(Math.abs((quote.spend as { usd: number }).usd - 20) < 0.01, "valued with the live $2,000 feed, not the signed $1,500");
  assert.ok(Number(quote.expectedOut) > 9_900 && Number(quote.expectedOut) < 10_000);

  const before = await balanceOf(market.tokens.MEME.address);
  const windows = bridge.seen.length;
  bridge.decisions.push(true);
  const done = await call(client, "wallet_buy_execute", { quoteId: quote.quoteId, intent: "buy some MEME" });
  assert.equal(done.state, "confirmed", JSON.stringify(done));
  assert.equal(bridge.seen.length, windows + 1);
  const lines = bridge.seen.at(-1)!.actionLines as string[];
  assert.ok(lines.some((line) => line.includes("NOT in any trusted list")));
  assert.ok(lines.some((line) => line.includes("Simulated as you: buy ok, sell-back ok")));
  assert.ok(lines.some((line) => line.includes("Outflow: $20.00")), lines.join("\n"));
  const got = (await balanceOf(market.tokens.MEME.address)) - before;
  assert.ok(Number(formatUnits(got, 18)) >= Number(quote.minOut));

  const again = await call(client, "wallet_buy_execute", { quoteId: quote.quoteId });
  assert.match(String(again.error), /already executed/);
});

test("honeypot: buying works in simulation but selling back reverts, so it is refused in every mode", async () => {
  const quote = await call(client, "wallet_buy_quote", { token: market.tokens.TRAP.address, spend: "0.01" });
  assert.match(String(quote.verdict), /refused in every mode/);
  // Uniswap's TransferHelper reports the token's revert as "STF" (safe transferFrom failed).
  assert.ok((quote.refusedAlways as string[]).some((r) => r.startsWith("cannot_sell_back:STF")), JSON.stringify(quote));
  assert.equal((quote.safetySimulation as { buy: string }).buy, "ok", "the buy itself works: that is what makes it a trap");
  const windows = bridge.seen.length;
  const denied = await call(client, "wallet_buy_execute", { quoteId: quote.quoteId });
  assert.equal(denied.state, "denied");
  assert.ok((denied.reasons as string[]).some((r) => r.startsWith("cannot_sell_back")));
  assert.equal(bridge.seen.length, windows, "no approval window for a refused buy");
  assert.equal(await balanceOf(market.tokens.TRAP.address), 0n);
});

test("buy tax above the signed maximum is refused in guard mode", async () => {
  const quote = await call(client, "wallet_buy_quote", { token: market.tokens.TAX.address, spend: "0.01" });
  const sim = quote.safetySimulation as { buyTaxPct: number };
  assert.ok(Math.abs(sim.buyTaxPct - 10) < 0.01, `10% buy tax measured, got ${sim.buyTaxPct}`);
  assert.ok((quote.policyFindings as string[]).some((f) => f.startsWith("buy_tax_above_max:10.00%>5%")));
  const denied = await call(client, "wallet_buy_execute", { quoteId: quote.quoteId });
  assert.equal(denied.state, "denied");
});

test("unlisted tokens are capped at agent.tokenBuy.unlistedMaxUsd", async () => {
  const quote = await call(client, "wallet_buy_quote", { token: market.tokens.MEME.address, spend: "0.03" }); // $60 > $50
  assert.ok((quote.policyFindings as string[]).some((f) => f.startsWith("unlisted_token_above_cap:60.00>50.00USD")), JSON.stringify(quote));
});

test("buy with USDC routes through WETH; a declined approval moves nothing", async () => {
  const quote = await call(client, "wallet_buy_quote", { token: market.tokens.MEME.address, spend: "10", with: "USDC" });
  assert.equal(quote.__isError, false, JSON.stringify(quote));
  assert.match(String(quote.route), /^USDC -\(0\.3%\)-> WETH -\(0\.3%\)-> MEME/);
  assert.match(String(quote.verdict), /passes/, JSON.stringify(quote));

  const usdcBefore = await balanceOf(usdc);
  bridge.decisions.push(false);
  const declined = await call(client, "wallet_buy_execute", { quoteId: quote.quoteId });
  assert.equal(declined.state, "declined");
  assert.equal(await balanceOf(usdc), usdcBefore);

  const second = await call(client, "wallet_buy_quote", { token: market.tokens.MEME.address, spend: "10", with: "USDC" });
  bridge.decisions.push(true);
  const done = await call(client, "wallet_buy_execute", { quoteId: second.quoteId });
  assert.equal(done.state, "confirmed", JSON.stringify(done));
  assert.equal((done.txHashes as string[]).length, 2, "exact approval + swap");
  assert.equal(usdcBefore - (await balanceOf(usdc)), 10_000_000n);
});

test("sell an unlisted token for native ETH: valued by what is received, router unwraps WETH", async () => {
  const quote = await call(client, "wallet_buy_quote", { token: "ETH", spend: "5000", with: market.tokens.MEME.address });
  assert.equal(quote.__isError, false, JSON.stringify(quote));
  assert.match(String((quote.spend as { usdSource: string }).usdSource), /valued by the amount received/);
  assert.match(String(quote.verdict), /passes/, JSON.stringify(quote));
  const ethBefore = await provider.getBalance(ANVIL_ADDR_0);
  bridge.decisions.push(true);
  const done = await call(client, "wallet_buy_execute", { quoteId: quote.quoteId });
  assert.equal(done.state, "confirmed", JSON.stringify(done));
  const lines = bridge.seen.at(-1)!.actionLines as string[];
  assert.ok(lines.some((line) => line.includes("Router multicall") && line.includes("Unwrap")), lines.join("\n"));
  assert.ok((await provider.getBalance(ANVIL_ADDR_0)) > ethBefore, "received native ETH net of gas");
});

test("a stale feed falls back to the signed price with a warning", async () => {
  const feed = new Contract(market.feed, ["function setUpdatedAt(uint256)"], new Wallet(MARKET_KEY, provider));
  await (await feed.setUpdatedAt(1)).wait();
  try {
    const eth = await call(client, "wallet_token_price", { token: "ETH" });
    assert.equal(eth.priceUsd, 1500);
    assert.equal(eth.usdSource, "signed policy");
    assert.ok((eth.warnings as string[]).some((w) => w.startsWith("price_feed_unusable:ETH:feed is stale")));
  } finally {
    const reset = new Contract(market.feed, ["function setAnswer(int256)"], new Wallet(MARKET_KEY, provider));
    await (await reset.setAnswer(2000n * 10n ** 8n)).wait();
  }
});

test("malformed buys: unknown symbol, zero amount, same asset, unknown quote", async () => {
  assert.match(String((await call(client, "wallet_buy_quote", { token: "PEPE", spend: "1" })).error), /contract address/);
  assert.match(String((await call(client, "wallet_buy_quote", { token: market.tokens.MEME.address, spend: "0" })).error), /greater than zero/);
  assert.match(String((await call(client, "wallet_buy_quote", { token: "WETH", spend: "1" })).error), /same asset/);
  assert.match(String((await call(client, "wallet_buy_execute", { quoteId: "0".repeat(16) })).error), /unknown quoteId/);
});

// Last: it moves the MEME pool far from its TWAP.
test("price manipulation: spot far from the pool's TWAP is refused", async () => {
  const whale = new Wallet(WHALE_KEY, provider);
  const router = new Contract(market.router, ["function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 deadline,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256)"], whale);
  await (await router.exactInputSingle({ tokenIn: market.weth, tokenOut: market.tokens.MEME.address, fee: 3000, recipient: whale.address, deadline: 99_999_999_999n, amountIn: parseEther("30"), amountOutMinimum: 0n, sqrtPriceLimitX96: 0n }, { value: parseEther("30") })).wait();
  const quote = await call(client, "wallet_buy_quote", { token: market.tokens.MEME.address, spend: "0.001" });
  assert.ok((quote.policyFindings as string[]).some((f) => f.startsWith("twap_deviation:")), JSON.stringify(quote));
  const denied = await call(client, "wallet_buy_execute", { quoteId: quote.quoteId });
  assert.equal(denied.state, "denied");
});
