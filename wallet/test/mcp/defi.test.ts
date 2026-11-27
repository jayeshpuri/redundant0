/**
 * Swap, earn and x402 end to end on a fresh Anvil with the real devnet
 * contracts (wallet/contracts) and the local x402 seller/facilitator.
 */
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Contract, JsonRpcProvider, Wallet, formatUnits, parseEther } from "ethers";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

import { loadConfig } from "../../src/mcp/config.ts";
import { initPolicy, savePolicy } from "../../src/mcp/policy.ts";
import { ANVIL_ADDR_0, ANVIL_KEY_0, call, connect, freePort, startAnvil, startFakeBridge, stopAnvil, type FakeBridge } from "./helpers/devchain.ts";

const CONTRACTS = new URL("../../contracts", import.meta.url).pathname;
const LP_KEY = "0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6"; // anvil #9
const MERCHANT = "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955"; // anvil #7
const FACILITATOR_KEY = "0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97"; // anvil #8

const temp = mkdtempSync(join(tmpdir(), "agent-defi-"));
let anvil: Awaited<ReturnType<typeof startAnvil>>;
let bridge: FakeBridge;
let client: Client;
let provider: JsonRpcProvider;
let sellerUrl = "";
let blogsUrl = "";
const sellers: ChildProcess[] = [];
const addr: Record<string, string> = {};
let walletConfig: ReturnType<typeof loadConfig>;
let walletPolicy: Parameters<typeof savePolicy>[1];
const ERC20 = ["function balanceOf(address) view returns (uint256)", "function approve(address,uint256) returns (bool)", "function mint(address,uint256)", "function deposit() payable"];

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

before(async () => {
  anvil = await startAnvil(31337, ["--hardfork", "prague"]);
  provider = new JsonRpcProvider(anvil.url, 31337);
  addr.usdc = forgeCreate("src/MockUSDC.sol:MockUSDC", "1000000");
  addr.weth = forgeCreate("src/WETH9.sol:WETH9");
  addr.factory = forgeCreate("src/LocalSwap.sol:LocalSwapFactory");
  addr.router = forgeCreate("src/LocalSwap.sol:LocalSwapRouter", addr.factory, addr.weth);
  addr.vault = forgeCreate("src/MockVault.sol:MockVault", addr.usdc, "Mock Vault USDC", "mvUSDC");

  // Pool and vault liquidity from account #9.
  const lp = new Wallet(LP_KEY, provider);
  const usdc = new Contract(addr.usdc, ERC20, lp);
  const weth = new Contract(addr.weth, ERC20, lp);
  await (await usdc.mint(lp.address, 300_000n * 10n ** 6n)).wait();
  await (await weth.deposit({ value: parseEther("100") })).wait();
  await (await usdc.approve(addr.router, 200_000n * 10n ** 6n)).wait();
  await (await weth.approve(addr.router, parseEther("100"))).wait();
  const router = new Contract(addr.router, ["function addLiquidity(address,address,uint256,uint256,uint256,uint256,address,uint256)"], lp);
  await (await router.addLiquidity(addr.usdc, addr.weth, 200_000n * 10n ** 6n, parseEther("100"), 0, 0, lp.address, 99_999_999_999n)).wait();

  // x402 seller/facilitator (apis/): one process and one port per API.
  const hnFixture = join(temp, "hn_front_page.json");
  writeFileSync(
    hnFixture,
    JSON.stringify({
      hits: [
        { objectID: "101", title: "First story", url: "https://example.com/1", points: 42, num_comments: 7, author: "alice" },
        { objectID: "102", title: "Ask HN: no url", url: null, points: 5, num_comments: 2, author: "bob" },
      ],
    }),
  );
  const startSeller = async (name: string, port: number) => {
    const child = spawn(process.execPath, [new URL("../../../apis/src/server.mjs", import.meta.url).pathname], {
      env: {
        ...process.env,
        X402_RPC_URL: anvil.url,
        X402_USDC: addr.usdc,
        X402_PAY_TO: MERCHANT,
        X402_FACILITATOR_KEY: FACILITATOR_KEY,
        X402_ENDPOINT: name,
        X402_PORT: String(port),
        X402_PRICE: "10000",
        X402_PRICE_BLOGS: "10000",
        X402_HN_FIXTURE: hnFixture,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    sellers.push(child);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`x402 ${name} seller did not start`)), 15_000);
      child!.stdout!.on("data", (chunk) => {
        if (String(chunk).includes(`${name} seller on`)) {
          clearTimeout(timer);
          resolve();
        }
      });
    });
  };
  const weatherPort = await freePort();
  let blogsPort = await freePort();
  while (blogsPort === weatherPort) blogsPort = await freePort();
  await startSeller("weather", weatherPort);
  await startSeller("blogs", blogsPort);
  sellerUrl = `http://127.0.0.1:${weatherPort}/`;
  blogsUrl = `http://127.0.0.1:${blogsPort}/`;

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
  walletConfig = config;
  walletPolicy = {
    ...base,
    perTxCapWei: parseEther("1").toString(),
    tokens: [
      { chainId: 31337, address: addr.usdc, symbol: "USDC", decimals: 6, maxPerTx: "1000000000", maxDaily: "10000000000" },
      { chainId: 31337, address: addr.weth, symbol: "WETH", decimals: 18, maxPerTx: parseEther("1").toString(), maxDaily: parseEther("5").toString() },
    ],
    agent: {
      mode: "guard",
      allowlists: { addresses: [], tokenRecipients: [MERCHANT] },
      outflow: { windowHours: 24, limitUsd: "1000" },
      prices: { ETH: "2000", WETH: "2000", USDC: "1" },
      venues: [
        { chainId: 31337, kind: "uniswap_v2", name: "LocalSwap", address: addr.router },
        { chainId: 31337, kind: "erc4626", name: "MockVault USDC", address: addr.vault },
      ],
    },
  };
  savePolicy(config, walletPolicy);
  client = await connect(env);
});

after(async () => {
  await client?.close().catch(() => undefined);
  for (const child of sellers) child.kill("SIGTERM");
  await bridge?.close();
  if (anvil) await stopAnvil(anvil.child);
  rmSync(temp, { recursive: true, force: true });
});

const usdcOf = async (who: string) => (await new Contract(addr.usdc, ERC20, provider).balanceOf(who)) as bigint;

test("swap USDC -> ETH: quote from the pool, one approval window for approve + swap", async () => {
  const quote = await call(client, "wallet_swap_quote", { from: "USDC", to: "ETH", amount: "50", slippagePct: 1 });
  assert.equal(quote.__isError, false, JSON.stringify(quote));
  const expected = Number(quote.expectedOut);
  assert.ok(expected > 0.0245 && expected < 0.025, `expected ~0.0249 ETH, got ${expected}`);
  assert.ok(Number(quote.minOut) < expected);

  const windows = bridge.seen.length;
  bridge.decisions.push(true);
  const executed = await call(client, "wallet_swap_execute", { quoteId: quote.quoteId, intent: "swap 50 USDC to ETH" });
  assert.equal(executed.state, "confirmed", JSON.stringify(executed));
  assert.equal((executed.txHashes as string[]).length, 2); // exact approve + swap
  assert.equal(bridge.seen.length, windows + 1); // one window for both calls
  const lines = bridge.seen.at(-1)!.actionLines as string[];
  assert.ok(lines.some((line) => line.includes("exact approval")));
  assert.ok(lines.some((line) => line.includes("Outflow: $50.00")));

  const again = await call(client, "wallet_swap_execute", { quoteId: quote.quoteId });
  assert.match(String(again.error), /already executed/);
  const status = await call(client, "wallet_swap_status", { id: String(quote.quoteId) });
  assert.equal((status.request as { state: string }).state, "confirmed");
});

test("swap ETH -> USDC needs no approval; a declined swap sends nothing", async () => {
  const quote = await call(client, "wallet_swap_quote", { from: "ETH", to: "USDC", amount: "0.01" });
  const before = await usdcOf(ANVIL_ADDR_0);
  bridge.decisions.push(true);
  const executed = await call(client, "wallet_swap_execute", { quoteId: quote.quoteId });
  assert.equal(executed.state, "confirmed", JSON.stringify(executed));
  assert.equal((executed.txHashes as string[]).length, 1);
  assert.ok((await usdcOf(ANVIL_ADDR_0)) - before > 19n * 10n ** 6n);

  const declinedQuote = await call(client, "wallet_swap_quote", { from: "USDC", to: "ETH", amount: "10" });
  const mid = await usdcOf(ANVIL_ADDR_0);
  bridge.decisions.push(false);
  const declined = await call(client, "wallet_swap_execute", { quoteId: declinedQuote.quoteId });
  assert.equal(declined.state, "declined");
  assert.equal(await usdcOf(ANVIL_ADDR_0), mid);
});

test("a batch that fails after its first call was mined keeps that outflow counted", async () => {
  const usedUsd = async () => ((await call(client, "wallet_trading_mode", {})).outflow as { usedUsd: number }).usedUsd;
  const before = await usedUsd();
  const quote = await call(client, "wallet_swap_quote", { from: "USDC", to: "ETH", amount: "30", slippagePct: 0.5 });
  assert.equal(quote.__isError, false, JSON.stringify(quote));
  // While the approval window is open, someone dumps USDC into the pool, so the
  // approved swap's minOut can no longer be met: the exact approve (call 1)
  // goes through, the swap (call 2) fails.
  bridge.beforeDecision = async () => {
    const lp = new Wallet(LP_KEY, provider);
    const usdc = new Contract(addr.usdc, ERC20, lp);
    await (await usdc.mint(lp.address, 200_000n * 10n ** 6n)).wait();
    await (await usdc.approve(addr.router, 200_000n * 10n ** 6n)).wait();
    const router = new Contract(addr.router, ["function swapExactTokensForTokens(uint256,uint256,address[],address,uint256)"], lp);
    await (await router.swapExactTokensForTokens(200_000n * 10n ** 6n, 0, [addr.usdc, addr.weth], lp.address, 99_999_999_999n)).wait();
  };
  bridge.decisions.push(true);
  const executed = await call(client, "wallet_swap_execute", { quoteId: quote.quoteId });
  assert.equal(executed.state, "failed", JSON.stringify(executed));
  assert.equal((executed.txHashes as string[]).length, 1, "only the approve went out");
  const after = await usedUsd();
  assert.ok(after - before >= 29.99, `outflow must stay counted after a partial batch (before ${before}, after ${after})`);
});

test("malformed swaps: unknown token, zero amount, unknown quote", async () => {
  assert.match(String((await call(client, "wallet_swap_quote", { from: "DOGE", to: "ETH", amount: "1" })).error), /unknown token/);
  assert.match(String((await call(client, "wallet_swap_quote", { from: "USDC", to: "ETH", amount: "0" })).error), /greater than zero/);
  assert.match(String((await call(client, "wallet_swap_execute", { quoteId: "0".repeat(16) })).error), /unknown quoteId/);
});

test("earn: markets, supply, positions, withdraw all", async () => {
  const markets = await call(client, "wallet_earn_markets");
  assert.equal((markets.markets as Array<{ asset: string }>)[0]!.asset, "USDC");
  bridge.decisions.push(true);
  const supplied = await call(client, "wallet_earn_supply", { vault: "MockVault USDC", amount: "100" });
  assert.equal(supplied.state, "confirmed", JSON.stringify(supplied));
  const positions = await call(client, "wallet_earn_positions");
  assert.equal((positions.positions as Array<{ value: string }>)[0]!.value, "100.0");
  const before = await usdcOf(ANVIL_ADDR_0);
  bridge.decisions.push(true);
  const withdrawn = await call(client, "wallet_earn_withdraw", { vault: "MockVault USDC", amount: "all" });
  assert.equal(withdrawn.state, "confirmed", JSON.stringify(withdrawn));
  assert.equal(formatUnits((await usdcOf(ANVIL_ADDR_0)) - before, 6), "100.0");
  const unknown = await call(client, "wallet_earn_supply", { vault: "Nope", amount: "1" });
  assert.match(String(unknown.error), /not in the signed policy/);
});

test("x402: inspect shows the price; pay settles on-chain once; declined pays nothing", async () => {
  const inspect = await call(client, "wallet_x402_inspect", { url: sellerUrl });
  assert.equal(inspect.paymentRequired, true);
  const accept = (inspect.accepts as Array<{ amount: string; asset: string; supported: boolean }>)[0]!;
  assert.deepEqual([accept.amount, accept.asset, accept.supported], ["0.01", "USDC", true]);

  const merchantBefore = await usdcOf(MERCHANT);
  bridge.decisions.push(false);
  const declined = await call(client, "wallet_x402_pay", { url: sellerUrl });
  assert.equal(declined.state, "declined");
  assert.equal(await usdcOf(MERCHANT), merchantBefore);

  bridge.decisions.push(true);
  const paid = await call(client, "wallet_x402_pay", { url: sellerUrl, maxAmount: "0.05", intent: "get the weather" });
  assert.equal(paid.state, "confirmed", JSON.stringify(paid));
  assert.match(String(paid.body), /sunny/);
  assert.equal((paid.settlement as { success: boolean }).success, true);
  assert.equal((await usdcOf(MERCHANT)) - merchantBefore, 10_000n);

  const tooExpensive = await call(client, "wallet_x402_pay", { url: sellerUrl, maxAmount: "0.001" });
  assert.equal(tooExpensive.state, "denied");
  assert.ok((tooExpensive.reasons as string[]).some((r) => r.startsWith("price_above_max")));
  const remote = await call(client, "wallet_x402_inspect", { url: "http://example.com/paid" });
  assert.match(String(remote.error), /https/);
});

test("x402 blogs: same paywall on its own port; malformed X-PAYMENT never settles; unknown paths 404", async () => {
  const inspect = await call(client, "wallet_x402_inspect", { url: blogsUrl });
  assert.equal(inspect.paymentRequired, true);
  const accept = (inspect.accepts as Array<{ amount: string; supported: boolean }>)[0]!;
  assert.deepEqual([accept.amount, accept.supported], ["0.01", true]);
  // The legacy /blogs path still answers on the same port.
  const legacy = await fetch(`${new URL(blogsUrl).origin}/blogs`);
  assert.equal(legacy.status, 402);

  const merchantBefore = await usdcOf(MERCHANT);
  bridge.decisions.push(true);
  const paid = await call(client, "wallet_x402_pay", { url: blogsUrl, maxAmount: "0.05", intent: "read the Hacker News digest" });
  assert.equal(paid.state, "confirmed", JSON.stringify(paid));
  const digest = JSON.parse(String(paid.body)) as { stories: Array<{ title: string; url: string }>; stale: boolean };
  assert.equal(digest.stories.length, 2);
  assert.equal(digest.stories[0]!.title, "First story");
  assert.equal(digest.stories[1]!.url, "https://news.ycombinator.com/item?id=102");
  assert.equal((paid.settlement as { success: boolean }).success, true);
  assert.equal((await usdcOf(MERCHANT)) - merchantBefore, 10_000n);

  // Malformed X-PAYMENT: the seller refuses with 402 and nothing settles.
  const malformed = await fetch(blogsUrl, { headers: { "X-PAYMENT": Buffer.from("not json").toString("base64") } });
  assert.equal(malformed.status, 402);
  assert.match(String((await malformed.json() as { error?: string }).error), /not base64 JSON/);
  assert.equal(await usdcOf(MERCHANT), merchantBefore + 10_000n);

  // Unknown path stays a plain 404, no payment requirement advertised.
  const missing = await fetch(`${new URL(blogsUrl).origin}/nope`);
  assert.equal(missing.status, 404);
});

/** The policy with USDC's 24h cap set to `maxDaily` base units. */
const withUsdcDailyCap = (maxDaily: string) => ({
  ...walletPolicy,
  tokens: walletPolicy.tokens.map((t) => (t.symbol === "USDC" ? { ...t, maxDaily } : t)),
});

test("x402 pay counts against the token's signed 24h cap (shared with prepare_payment)", async () => {
  const merchantBefore = await usdcOf(MERCHANT);
  savePolicy(walletConfig, withUsdcDailyCap("1"));
  try {
    const capped = await call(client, "wallet_x402_pay", { url: sellerUrl, maxAmount: "0.05" });
    assert.equal(capped.state, "denied", JSON.stringify(capped));
    assert.ok((capped.reasons as string[]).includes("token_daily_cap:USDC"), JSON.stringify(capped));
  } finally {
    savePolicy(walletConfig, walletPolicy);
  }
  assert.equal(await usdcOf(MERCHANT), merchantBefore);
});

test("x402 pay re-checks the policy after approval: a cap lowered meanwhile means nothing is signed", async () => {
  const merchantBefore = await usdcOf(MERCHANT);
  bridge.beforeDecision = () => {
    savePolicy(walletConfig, withUsdcDailyCap("1"));
  };
  bridge.decisions.push(true);
  try {
    const paid = await call(client, "wallet_x402_pay", { url: sellerUrl, maxAmount: "0.05" });
    assert.equal(paid.state, "denied", JSON.stringify(paid));
    assert.match(String(paid.error), /re-check after approval; nothing was signed/);
    assert.ok((paid.reasons as string[]).includes("token_daily_cap:USDC"));
  } finally {
    savePolicy(walletConfig, walletPolicy);
  }
  assert.equal(await usdcOf(MERCHANT), merchantBefore, "the seller was never paid");
});
