/**
 * `make live-x402` / `make live-stop`: the x402 demo seller on this machine,
 * settling real USDC payments on live Sepolia.
 *
 *   npx tsx wallet/scripts/live/x402.ts start [endpoint] | stop | status
 *   (with the live env sourced: ~/.pi/wallet-sepolia/env.sh)
 *
 * The seller (apis/src/server.mjs, the same paid APIs as `make demo`) listens
 * on 127.0.0.1 only. Since the per-endpoint split each process serves one
 * registry entry, selected by `X402_ENDPOINT`; this launcher defaults to
 * "weather" and accepts any registry name (`start blogs`, ...). Its payee and facilitator is the wallet's "x402 merchant"
 * account: the next HD account of the same recovery phrase, created on first
 * start and never selected, so payer (your main account) and payee differ.
 * The facilitator key is decrypted here and handed only to the child process
 * (test funds: the same OS user could read it from /proc). Settling costs the
 * merchant gas, so it needs a little Sepolia ETH; this script says how much
 * and does not move funds itself.
 *
 * State: <WALLET_DIR>/x402.json (pid, port, url, payTo); log: <WALLET_DIR>/x402.log.
 * `make live` reads x402.json: while the seller runs, WALLET_X402_DEMO_URL is set
 * and the payee is signed into the policy's token-recipient allowlist.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { JsonRpcProvider, formatEther, parseEther } from "ethers";

import { endpoints, type PaidEndpoint } from "../../../apis/src/registry.mjs";
import { assertTestnetChain } from "../../src/testnet.ts";
import { assertRpcChainId } from "../../src/rpc-chain.ts";

export const MERCHANT_LABEL = "x402 merchant";
const SEPOLIA_USDC = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
const SERVER = fileURLToPath(new URL("../../../apis/src/server.mjs", import.meta.url));
const MIN_GAS_ETH = parseEther("0.002");
const PRICE = "10000"; // 0.01 USDC
const DEFAULT_ENDPOINT = "weather";

export interface SellerState {
  pid: number;
  port: number;
  url: string;
  endpoint: string;
  payTo: string;
  chainId: number;
  startedAt: string;
}

/** One registry entry by name; fails fast on a typo instead of a dying child. */
export function resolveEndpoint(name: string): PaidEndpoint {
  const endpoint = endpoints.find((entry) => entry.name === name);
  if (!endpoint) {
    throw new Error(`unknown endpoint "${name}"; must be one of: ${endpoints.map((entry) => entry.name).join(", ")}`);
  }
  return endpoint;
}

/** The child seller's env: one process per paid API, so `X402_ENDPOINT` is required. */
export function sellerEnv(options: StartOptions, endpoint: PaidEndpoint, port: number): NodeJS.ProcessEnv {
  return {
    ...process.env,
    X402_RPC_URL: options.rpcUrl,
    X402_USDC: options.usdc ?? SEPOLIA_USDC,
    X402_PAY_TO: options.payTo,
    X402_FACILITATOR_KEY: options.facilitatorKey,
    X402_ENDPOINT: endpoint.name,
    X402_PORT: String(port),
    [endpoint.price.env]: PRICE,
    X402_NETWORK: "sepolia",
  };
}

function portAnswers(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    socket.setTimeout(1000);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
    socket.once("timeout", () => {
      socket.destroy();
      resolve(false);
    });
  });
}

function freePort(start = 4021, end = 4121): Promise<number> {
  return new Promise((resolve, reject) => {
    const tryPort = (port: number) => {
      if (port >= end) return reject(new Error(`no free port for the x402 seller in ${start}-${end - 1}`));
      const server = createServer();
      server.once("error", () => tryPort(port + 1));
      server.listen(port, "127.0.0.1", () => server.close(() => resolve(port)));
    };
    tryPort(start);
  });
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The pid's command line: /proc on Linux, `ps` elsewhere; undefined when unknowable. */
function sellerCommand(pid: number): string | undefined {
  try {
    if (process.platform === "linux") return readFileSync(`/proc/${pid}/cmdline`, "utf8");
    // No /proc (macOS): ask the OS for the command instead of trusting liveness.
    const command = execFileSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8", timeout: 2_000 }).trim();
    return command.length ? command : undefined;
  } catch {
    return undefined; // unknown identity: fail closed, never signal
  }
}

/** Only signal a pid that is still our seller (pids get reused). Unknown = not ours. */
export function isOurSeller(pid: number, readCommand: (pid: number) => string | undefined = sellerCommand): boolean {
  const command = readCommand(pid);
  return typeof command === "string" && command.includes(SERVER);
}

export function readState(file: string): SellerState | undefined {
  if (!existsSync(file)) return undefined;
  try {
    const value = JSON.parse(readFileSync(file, "utf8")) as SellerState;
    return typeof value.pid === "number" && typeof value.port === "number" ? value : undefined;
  } catch {
    return undefined;
  }
}

export async function sellerRunning(state: SellerState | undefined): Promise<boolean> {
  return Boolean(state && pidAlive(state.pid) && isOurSeller(state.pid) && (await portAnswers(state.port)));
}

async function waitForExit(pid: number, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (pidAlive(pid) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
}

export function stopSeller(file: string, log: (message: string) => void = console.log): boolean {
  const state = readState(file);
  if (!state) {
    log("The live x402 seller is not running.");
    return false;
  }
  if (pidAlive(state.pid) && isOurSeller(state.pid)) {
    process.kill(state.pid, "SIGTERM");
    log(`Stopped the live x402 seller (pid ${state.pid}).`);
  } else {
    log("The live x402 seller had already exited.");
  }
  rmSync(file, { force: true });
  return true;
}

export interface StartOptions {
  rpcUrl: string;
  chainId: number;
  payTo: string;
  facilitatorKey: string;
  stateFile: string;
  logFile: string;
  /** Registry endpoint this seller serves; defaults to "weather". */
  endpoint?: string;
  usdc?: string;
  log?: (message: string) => void;
}

export async function startSeller(options: StartOptions): Promise<SellerState> {
  const log = options.log ?? console.log;
  assertTestnetChain(options.chainId, "live x402 seller");
  const endpoint = resolveEndpoint(options.endpoint ?? DEFAULT_ENDPOINT);
  const existing = readState(options.stateFile);
  const running = await sellerRunning(existing);
  // State written before the per-endpoint split has no endpoint: it was weather.
  const runningEndpoint = existing?.endpoint ?? DEFAULT_ENDPOINT;
  if (running && runningEndpoint === endpoint.name) {
    log(`The live x402 "${endpoint.name}" seller is already running on ${existing!.url}`);
    return existing!;
  }
  // Ask the wire before stopping, spawning or writing anything: a
  // staticNetwork provider's getNetwork() only echoes the configured chain (#14).
  await assertRpcChainId(options.rpcUrl, options.chainId, "the live x402 seller");
  if (running) {
    // One state file, one seller: a different endpoint replaces the running
    // one rather than being reported as started on the wrong API (#28).
    log(`Replacing the running live x402 "${runningEndpoint}" seller with "${endpoint.name}".`);
    stopSeller(options.stateFile, log);
    await waitForExit(existing!.pid);
  }
  const provider = new JsonRpcProvider(options.rpcUrl, options.chainId, { staticNetwork: true });
  const gas = await provider.getBalance(options.payTo);
  if (gas < MIN_GAS_ETH) {
    log(
      `Note: the merchant ${options.payTo} has ${formatEther(gas)} ETH; settling payments costs it gas. ` +
        `Fund it with: pi-wallet send --to ${options.payTo} --token ETH --amount 0.002`,
    );
  }
  const port = await freePort();
  const out = openSync(options.logFile, "a", 0o600);
  const child = spawn(process.execPath, [SERVER], {
    env: sellerEnv(options, endpoint, port),
    stdio: ["ignore", out, out],
    detached: true,
  });
  child.unref();
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`x402 "${endpoint.name}" seller exited with code ${child.exitCode}; see ${options.logFile}`);
    if (await portAnswers(port)) {
      const state: SellerState = {
        pid: child.pid!,
        port,
        url: `http://127.0.0.1:${port}${endpoint.path}`,
        endpoint: endpoint.name,
        payTo: options.payTo,
        chainId: options.chainId,
        startedAt: new Date().toISOString(),
      };
      const temp = `${options.stateFile}.${process.pid}.tmp`;
      writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
      renameSync(temp, options.stateFile);
      log(`Live x402 "${endpoint.name}" seller on ${state.url} (0.01 USDC per request, paid to ${options.payTo}); log ${options.logFile}`);
      return state;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  child.kill("SIGKILL");
  throw new Error(`x402 "${endpoint.name}" seller did not start within 15s; see ${options.logFile}`);
}

async function main(): Promise<void> {
  const command = process.argv[2] ?? "start";
  const { loadConfig } = await import("../../src/mcp/config.ts");
  const config = loadConfig();
  const stateFile = join(config.walletDir, "x402.json");
  if (command === "stop") {
    stopSeller(stateFile);
    return;
  }
  if (command === "status") {
    const state = readState(stateFile);
    console.log((await sellerRunning(state)) ? `running on ${state!.url} (pid ${state!.pid}, payee ${state!.payTo})` : "not running");
    return;
  }
  if (command !== "start") throw new Error(`usage: x402.ts start [endpoint] | stop | status (got "${command}")`);
  const endpointName = process.argv[3] ?? DEFAULT_ENDPOINT;
  resolveEndpoint(endpointName); // fail fast, before any account or state work

  const { openPublicStore } = await import("../../src/cli/accounts.ts");
  const { store } = await openPublicStore(false);
  const signing = store.selected();
  if (!signing) throw new Error("no wallet account yet: source the live environment and run `pi-wallet init` first");
  let merchant = store.list().find((account) => account.label === MERCHANT_LABEL && account.source === "hd");
  if (!merchant) {
    merchant = { ...(await store.create(MERCHANT_LABEL)), selected: false };
    console.log(`Created the "${MERCHANT_LABEL}" account ${merchant.address} (HD index ${merchant.index}); your signing account is unchanged.`);
  }
  if (merchant.address === signing.address) throw new Error("the merchant account must differ from the signing account");
  await startSeller({
    rpcUrl: config.rpcUrl,
    chainId: config.chainId,
    payTo: merchant.address,
    facilitatorKey: await store.privateKeyFor(merchant.address),
    stateFile,
    logFile: join(config.walletDir, "x402.log"),
    endpoint: endpointName,
  });
  console.log("Run `make live` (it re-reads x402.json) so the agent can pay this API.");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
