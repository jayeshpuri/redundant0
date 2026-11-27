import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { isOurSeller, readState, sellerRunning, startSeller, stopSeller } from "../../scripts/live/x402.ts";
import { ANVIL_ADDR_1, startAnvil, stopAnvil } from "../mcp/helpers/devchain.ts";

const hasAnvil = (() => {
  try {
    execFileSync("anvil", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
const skip = hasAnvil ? false : "anvil (Foundry) is not installed";

// Anvil account #8: a funded facilitator on a throwaway chain.
const FACILITATOR_KEY = "0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97";
const USDC = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238"; // no code on plain Anvil; the seller only reads it lazily

let anvil: Awaited<ReturnType<typeof startAnvil>> | undefined;
const dir = mkdtempSync(join(tmpdir(), "live-x402-"));
const stateFile = join(dir, "x402.json");
const logFile = join(dir, "x402.log");
const quiet = () => {};

before(async () => {
  if (hasAnvil) anvil = await startAnvil(31337);
});

after(async () => {
  stopSeller(stateFile, quiet);
  if (anvil) await stopAnvil(anvil.child);
  rmSync(dir, { recursive: true, force: true });
});

test("start runs the seller on 127.0.0.1, records 0600 state, and a second start reuses it", { skip }, async () => {
  const state = await startSeller({ rpcUrl: anvil!.url, chainId: 31337, payTo: ANVIL_ADDR_1, facilitatorKey: FACILITATOR_KEY, stateFile, logFile, usdc: USDC, log: quiet });
  assert.match(state.url, /^http:\/\/127\.0\.0\.1:\d+\/weather$/);
  assert.equal(state.payTo, ANVIL_ADDR_1);
  assert.equal(statSync(stateFile).mode & 0o777, 0o600);
  assert.equal(await sellerRunning(readState(stateFile)), true);
  const health = await fetch(state.url.replace("/weather", "/health"));
  assert.equal(health.status, 200);
  const unpaid = await fetch(state.url);
  assert.equal(unpaid.status, 402, "an unpaid request gets the 402 payment requirement");

  const again = await startSeller({ rpcUrl: anvil!.url, chainId: 31337, payTo: ANVIL_ADDR_1, facilitatorKey: FACILITATOR_KEY, stateFile, logFile, usdc: USDC, log: quiet });
  assert.equal(again.pid, state.pid, "reused, not a second seller");
});

test("stop ends the seller and removes the state; stopping again is harmless", { skip }, async () => {
  const state = readState(stateFile);
  assert.ok(state);
  assert.equal(stopSeller(stateFile, quiet), true);
  assert.equal(existsSync(stateFile), false);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(await sellerRunning(state), false);
  assert.equal(stopSeller(stateFile, quiet), false);
});

test("a stale state file pointing at someone else's pid is never signalled", { skip }, () => {
  execFileSync("sh", ["-c", `printf '{"pid":${process.pid},"port":1,"url":"x","payTo":"x","chainId":31337}' > '${stateFile}'`]);
  // process.pid is this test runner, not an x402 seller: stop must not kill it.
  assert.equal(stopSeller(stateFile, quiet), true);
  assert.equal(existsSync(stateFile), false);
});

test("the seller check never trusts a pid it cannot identify (macOS has no /proc)", () => {
  assert.equal(isOurSeller(process.pid), false, "this test runner is not the seller");
  assert.equal(isOurSeller(process.pid, () => undefined), false, "an unreadable command line is not ours");
  assert.equal(isOurSeller(process.pid, () => "node /somewhere/else.mjs"), false);
  assert.equal(isOurSeller(process.pid, () => `node ${new URL("../../../apis/src/server.mjs", import.meta.url).pathname}`), true);
});

test("a stale state file with this runner's pid is never signalled, with or without anvil", () => {
  const file = join(dir, "stale.json");
  execFileSync("sh", ["-c", `printf '{"pid":${process.pid},"port":1,"url":"x","payTo":"x","chainId":31337}' > '${file}'`]);
  assert.equal(stopSeller(file, quiet), true);
  assert.equal(existsSync(file), false);
});

test("a mainnet chain id is refused before anything starts", async () => {
  await assert.rejects(
    startSeller({ rpcUrl: "http://127.0.0.1:1", chainId: 1, payTo: ANVIL_ADDR_1, facilitatorKey: FACILITATOR_KEY, stateFile: join(dir, "m.json"), logFile, log: quiet }),
    /not a test network/,
  );
  assert.equal(existsSync(join(dir, "m.json")), false);
});
