/**
 * Buy-any-token through SwapRouter02, the router live Sepolia and mainnet pin
 * (`routerVersion: "02"`): canonical SwapRouter02 bytecode over the canonical
 * V3 factory on a fresh Anvil. Covers native ETH in (value sent to the
 * payable router, wrapped by the router), native ETH out (router unwraps
 * WETH), an ERC-20 spend (exact approval + swap), and the deadline that
 * SwapRouter02 only enforces through multicall(deadline, data).
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Interface, JsonRpcProvider, formatUnits } from "ethers";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

import { ANVIL_ADDR_0, call, type FakeBridge } from "./helpers/devchain.ts";
import { startTradeEnv, type Market, type TradeEnv } from "./helpers/v3-trade-env.ts";

const ROUTER_02 = new Interface([
  "function multicall(uint256 deadline, bytes[] data) payable returns (bytes[] results)",
  "function exactInput((bytes path, address recipient, uint256 amountIn, uint256 amountOutMinimum) params) payable returns (uint256 amountOut)",
  "function unwrapWETH9(uint256 amountMinimum, address recipient) payable",
]);

let env: TradeEnv;
let bridge: FakeBridge;
let client: Client;
let provider: JsonRpcProvider;
let market: Market;
let usdc = "";

before(async () => {
  env = await startTradeEnv({ routerVersion: "02" });
  ({ bridge, client, provider, market, usdc } = env);
});

after(async () => {
  await env?.close();
});

/** The swap transaction the wallet sent to the router (the last tx hash). */
async function sentSwap(txHashes: string[]) {
  const tx = await provider.getTransaction(txHashes.at(-1)!);
  assert.ok(tx, "swap transaction exists");
  assert.equal(tx.to, env.venueRouter, "sent to the signed SwapRouter02");
  return tx;
}

test("router02: buy with native ETH — value goes to the payable router, deadline enforced via multicall", async () => {
  const quote = await call(client, "wallet_buy_quote", { token: market.tokens.MEME.address, spend: "0.01" });
  assert.equal(quote.__isError, false, JSON.stringify(quote));
  assert.match(String(quote.verdict), /passes the safety checks/, JSON.stringify(quote));
  const sim = quote.safetySimulation as { buy: string; sellBack: string };
  assert.deepEqual([sim.buy, sim.sellBack], ["ok", "ok"], "the TradeProbe simulation works against SwapRouter02");

  const before = await env.balanceOf(market.tokens.MEME.address);
  bridge.decisions.push(true);
  const done = await call(client, "wallet_buy_execute", { quoteId: quote.quoteId, intent: "buy MEME via router02" });
  assert.equal(done.state, "confirmed", JSON.stringify(done));
  const got = (await env.balanceOf(market.tokens.MEME.address)) - before;
  assert.ok(Number(formatUnits(got, 18)) >= Number(quote.minOut), `received ${formatUnits(got, 18)} >= min ${quote.minOut}`);

  const tx = await sentSwap(done.txHashes as string[]);
  assert.equal(tx.value, 10n ** 16n, "0.01 ETH sent as value");
  const decoded = ROUTER_02.parseTransaction({ data: tx.data, value: tx.value });
  assert.equal(decoded?.name, "multicall");
  const [deadline, inner] = decoded!.args as unknown as [bigint, string[]];
  const now = (await provider.getBlock("latest"))!.timestamp;
  assert.ok(deadline > BigInt(now) && deadline <= BigInt(now + 20 * 60 + 60), `deadline ${deadline} is ~20 min after ${now}`);
  assert.equal(inner.length, 1);
  assert.equal(ROUTER_02.parseTransaction({ data: inner[0]! })?.name, "exactInput");

  // The window wraps long lines at a fixed width; join them back before matching.
  const shown = (bridge.seen.at(-1)!.actionLines as string[]).join("");
  assert.match(shown, /Router multicall \(deadline \d+ unix s\): Uniswap V3 swap/, shown);
});

test("router02: sell an unlisted token for native ETH — router unwraps WETH to the wallet", async () => {
  const quote = await call(client, "wallet_buy_quote", { token: "ETH", spend: "5000", with: market.tokens.MEME.address });
  assert.equal(quote.__isError, false, JSON.stringify(quote));
  assert.match(String(quote.verdict), /passes/, JSON.stringify(quote));
  const ethBefore = await provider.getBalance(ANVIL_ADDR_0);
  bridge.decisions.push(true);
  const done = await call(client, "wallet_buy_execute", { quoteId: quote.quoteId });
  assert.equal(done.state, "confirmed", JSON.stringify(done));
  assert.equal((done.txHashes as string[]).length, 2, "exact approval + swap");
  assert.ok((await provider.getBalance(ANVIL_ADDR_0)) > ethBefore, "received native ETH net of gas");

  const tx = await sentSwap(done.txHashes as string[]);
  assert.equal(tx.value, 0n);
  const [, inner] = ROUTER_02.parseTransaction({ data: tx.data })!.args as unknown as [bigint, string[]];
  assert.deepEqual(inner.map((data) => ROUTER_02.parseTransaction({ data })?.name), ["exactInput", "unwrapWETH9"]);
  const shown = (bridge.seen.at(-1)!.actionLines as string[]).join("");
  assert.match(shown, /Router multicall \(deadline \d+ unix s\): Uniswap V3 swap.*; Unwrap at least \d+ WETH to native ETH/, shown);
});

test("router02: buy with USDC through WETH — exact approval to SwapRouter02, then the swap", async () => {
  const quote = await call(client, "wallet_buy_quote", { token: market.tokens.MEME.address, spend: "10", with: "USDC" });
  assert.equal(quote.__isError, false, JSON.stringify(quote));
  assert.match(String(quote.route), /^USDC -\(0\.3%\)-> WETH -\(0\.3%\)-> MEME/);
  const usdcBefore = await env.balanceOf(usdc);
  bridge.decisions.push(true);
  const done = await call(client, "wallet_buy_execute", { quoteId: quote.quoteId });
  assert.equal(done.state, "confirmed", JSON.stringify(done));
  assert.equal((done.txHashes as string[]).length, 2, "exact approval + swap");
  assert.equal(usdcBefore - (await env.balanceOf(usdc)), 10_000_000n);
});

test("router02: a honeypot is still refused in every mode", async () => {
  const quote = await call(client, "wallet_buy_quote", { token: market.tokens.TRAP.address, spend: "0.01" });
  assert.match(String(quote.verdict), /refused in every mode/);
  assert.ok((quote.refusedAlways as string[]).some((r) => r.startsWith("cannot_sell_back")), JSON.stringify(quote));
});

// Last: it moves chain time forward.
test("router02: the deadline is enforced — a swap held past it reverts instead of executing late", async () => {
  const quote = await call(client, "wallet_buy_quote", { token: market.tokens.MEME.address, spend: "0.01" });
  assert.match(String(quote.verdict), /passes the safety checks/, JSON.stringify(quote));
  const before = await env.balanceOf(market.tokens.MEME.address);
  bridge.decisions.push(true);
  // The approval window stays open past the 20-minute deadline.
  bridge.beforeDecision = async () => {
    await provider.send("evm_increaseTime", [25 * 60]);
    await provider.send("evm_mine", []);
  };
  try {
    const done = await call(client, "wallet_buy_execute", { quoteId: quote.quoteId });
    assert.equal(done.state, "failed", JSON.stringify(done));
    assert.match(String(done.error), /Transaction too old|reverted/, JSON.stringify(done));
    assert.equal(await env.balanceOf(market.tokens.MEME.address), before, "no tokens bought after the deadline");
  } finally {
    bridge.beforeDecision = undefined;
  }
});
