/**
 * Buy-any-token end to end on a fresh Anvil with the canonical Uniswap V3
 * bytecode (factory, SwapRouter, QuoterV2), devnet tokens (normal, honeypot,
 * 10% buy tax), a USDC/WETH pool and a mock Chainlink ETH/USD feed.
 * SwapRouter02 (the router live Sepolia uses) runs in trade-router02.test.ts.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Contract, JsonRpcProvider, Wallet, formatUnits, parseEther } from "ethers";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

import { ANVIL_ADDR_0, call, type FakeBridge } from "./helpers/devchain.ts";
import { MARKET_KEY, WHALE_KEY, startTradeEnv, type Market, type TradeEnv } from "./helpers/v3-trade-env.ts";

let env: TradeEnv;
let bridge: FakeBridge;
let client: Client;
let provider: JsonRpcProvider;
let market: Market;
let usdc = "";
const balanceOf = (token: string, who = ANVIL_ADDR_0) => env.balanceOf(token, who);

before(async () => {
  env = await startTradeEnv({ routerVersion: "v1" });
  ({ bridge, client, provider, market, usdc } = env);
});

after(async () => {
  await env?.close();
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

test("a feed move between quote and execute is re-priced: the unlisted cap is checked at the new price", async () => {
  const quote = await call(client, "wallet_buy_quote", { token: market.tokens.MEME.address, spend: "0.02" }); // $40 at $2,000
  assert.match(String(quote.verdict), /passes the safety checks/, JSON.stringify(quote));
  assert.ok(Math.abs((quote.spend as { usd: number }).usd - 40) < 0.01);
  const windows = bridge.seen.length;
  const before = await balanceOf(market.tokens.MEME.address);
  await env.setEthUsd(3000n); // the same 0.02 ETH is now $60 > the $50 unlisted cap
  try {
    const denied = await call(client, "wallet_buy_execute", { quoteId: quote.quoteId });
    assert.equal(denied.state, "denied", JSON.stringify(denied));
    assert.ok((denied.reasons as string[]).some((r) => r.startsWith("unlisted_token_above_cap:60.00>50.00USD")), JSON.stringify(denied));
    assert.equal(bridge.seen.length, windows, "refused before any approval window");
    assert.equal(await balanceOf(market.tokens.MEME.address), before);
  } finally {
    await env.setEthUsd(2000n);
  }
});

test("a feed move while the approval window is open is caught by the send-time re-check", async () => {
  const quote = await call(client, "wallet_buy_quote", { token: market.tokens.MEME.address, spend: "0.02" }); // $40
  assert.match(String(quote.verdict), /passes the safety checks/, JSON.stringify(quote));
  const before = await balanceOf(market.tokens.MEME.address);
  bridge.decisions.push(true);
  bridge.beforeDecision = () => env.setEthUsd(3000n); // moves while the human is looking at $40
  try {
    const done = await call(client, "wallet_buy_execute", { quoteId: quote.quoteId });
    assert.ok((bridge.seen.at(-1)!.actionLines as string[]).some((line) => line.includes("Outflow: $40.00")), "the window showed the price at approval");
    assert.equal(done.state, "denied", JSON.stringify(done));
    assert.match(String(done.error), /re-check at send time/);
    assert.ok((done.reasons as string[]).some((r) => r.startsWith("unlisted_token_above_cap:60.00>50.00USD")), JSON.stringify(done));
    assert.equal(await balanceOf(market.tokens.MEME.address), before, "nothing was sent");
  } finally {
    bridge.beforeDecision = undefined;
    await env.setEthUsd(2000n);
  }
});

test("the outflow ledger records the value at send time, not the approval-time value", async () => {
  const quote = await call(client, "wallet_buy_quote", { token: market.tokens.MEME.address, spend: "0.01" }); // $20
  assert.match(String(quote.verdict), /passes the safety checks/, JSON.stringify(quote));
  bridge.decisions.push(true);
  bridge.beforeDecision = () => env.setEthUsd(2200n); // within every cap: $22
  try {
    const done = await call(client, "wallet_buy_execute", { quoteId: quote.quoteId });
    assert.equal(done.state, "confirmed", JSON.stringify(done));
    assert.ok((bridge.seen.at(-1)!.actionLines as string[]).some((line) => line.includes("Outflow: $20.00")));
    const entries = readFileSync(join(env.walletDir, "outflow.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { usd: number; id: string });
    const recorded = entries.find((entry) => entry.id === done.pollingId);
    assert.ok(recorded, `ledger entry for ${String(done.pollingId)}`);
    assert.ok(Math.abs(recorded.usd - 22) < 0.01, `recorded $${recorded.usd}, expected the send-time $22`);
  } finally {
    bridge.beforeDecision = undefined;
    await env.setEthUsd(2000n);
  }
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
