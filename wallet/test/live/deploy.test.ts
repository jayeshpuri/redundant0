import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Contract, ContractFactory, JsonRpcProvider, Wallet } from "ethers";

import { runLiveDeploy, readDeployments } from "../../scripts/live/deploy.ts";
import { ANVIL_KEY_0, startAnvil, stopAnvil } from "../mcp/helpers/devchain.ts";
import { startFakeChainRpc } from "../mcp/helpers/fake-chain-rpc.ts";

const hasAnvil = (() => {
  try {
    execFileSync("anvil", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
const skip = hasAnvil ? false : "anvil (Foundry) is not installed";

let anvil: Awaited<ReturnType<typeof startAnvil>> | undefined;
let signer: Wallet;
let usdc: string;
const dir = mkdtempSync(join(tmpdir(), "live-deploy-"));
const file = join(dir, "deployments.json");

before(async () => {
  if (!hasAnvil) return;
  anvil = await startAnvil(31337, ["--hardfork", "prague"]);
  signer = new Wallet(ANVIL_KEY_0, new JsonRpcProvider(anvil.url, 31337, { staticNetwork: true, cacheTimeout: -1 }));
  const artifact = JSON.parse(
    readFileSync(new URL("../../contracts/out/MockUSDC.sol/MockUSDC.json", import.meta.url), "utf8"),
  ) as { abi: unknown[]; bytecode: { object: string } };
  const token = await new ContractFactory(artifact.abi as never, artifact.bytecode.object, signer).deploy(10_000_000_000n);
  await token.waitForDeployment();
  usdc = await token.getAddress();
});

after(async () => {
  if (anvil) await stopAnvil(anvil.child);
  rmSync(dir, { recursive: true, force: true });
});

test("declined confirmation deploys nothing and writes nothing", { skip }, async () => {
  let shown = "";
  const result = await runLiveDeploy({
    signer, chainId: 31337, deploymentsFile: file, usdc,
    confirm: async (summary) => {
      shown = summary;
      return false;
    },
    log: () => {},
  });
  assert.equal(result, undefined);
  assert.match(shown, /MockVault/);
  assert.match(shown, /Delegation Framework: 12 contract/);
  assert.equal(readDeployments(file), undefined);
  assert.equal(await signer.provider!.getTransactionCount(await signer.getAddress()), 1, "only the test's own USDC deploy");
});

test("deploys the vault and Delegation Framework, records them 0600, then a rerun deploys nothing", { skip }, async () => {
  const first = await runLiveDeploy({ signer, chainId: 31337, deploymentsFile: file, usdc, confirm: async () => true, log: () => {} });
  assert.ok(first?.vault && first.delegation);
  const provider = signer.provider!;
  for (const address of [first.vault, first.delegation.delegationManager, first.delegation.statelessDeleGator, ...Object.values(first.delegation.enforcers)]) {
    assert.notEqual(await provider.getCode(address), "0x", `${address} has no code`);
  }
  assert.equal(Object.keys(first.delegation.enforcers).length, 9);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(readDeployments(file)?.delegation, first.delegation);

  const nonce = await provider.getTransactionCount(await signer.getAddress());
  let asked = false;
  const again = await runLiveDeploy({
    signer, chainId: 31337, deploymentsFile: file, usdc,
    confirm: async () => {
      asked = true;
      return true;
    },
    log: () => {},
  });
  assert.equal(asked, false, "nothing to deploy, so no confirmation");
  assert.deepEqual(again?.delegation, first.delegation);
  assert.equal(await provider.getTransactionCount(await signer.getAddress()), nonce, "no transactions on rerun");
});

test("--seed-vault deposits and adds yield once", { skip }, async () => {
  const state = await runLiveDeploy({ signer, chainId: 31337, deploymentsFile: file, usdc, seedVault: true, confirm: async () => true, log: () => {} });
  assert.equal(state?.vaultSeeded, true);
  const vault = new Contract(state!.vault!, ["function totalAssets() view returns (uint256)"], signer);
  assert.equal(await vault.getFunction("totalAssets")(), 6_000_000n);
  const nonce = await signer.provider!.getTransactionCount(await signer.getAddress());
  await runLiveDeploy({ signer, chainId: 31337, deploymentsFile: file, usdc, seedVault: true, confirm: async () => true, log: () => {} });
  assert.equal(await signer.provider!.getTransactionCount(await signer.getAddress()), nonce, "seeded only once");
});

test("a chain other than the pinned one, or a mainnet chain, is refused before anything is sent", { skip }, async () => {
  await assert.rejects(
    runLiveDeploy({ signer, chainId: 11155111, deploymentsFile: join(dir, "other.json"), usdc, confirm: async () => true, log: () => {} }),
    /pinned to 11155111/,
  );
  const mainnet = await startAnvil(1);
  try {
    const wallet = new Wallet(ANVIL_KEY_0, new JsonRpcProvider(mainnet.url, 1, { staticNetwork: true }));
    await assert.rejects(
      runLiveDeploy({ signer: wallet, chainId: 1, deploymentsFile: join(dir, "mainnet.json"), usdc, confirm: async () => true, log: () => {} }),
      /not a test network/,
    );
  } finally {
    await stopAnvil(mainnet.child);
  }
});

test("a malformed deployments file is refused, not overwritten", { skip }, async () => {
  const bad = join(dir, "bad.json");
  execFileSync("sh", ["-c", `printf '[1,2]' > '${bad}'`]);
  await assert.rejects(
    runLiveDeploy({ signer, chainId: 31337, deploymentsFile: bad, usdc, confirm: async () => true, log: () => {} }),
    /not a deployments file/,
  );
  assert.equal(readFileSync(bad, "utf8"), "[1,2]");
});

test("resume is bound to the deployer: a file written by another account is refused before anything is sent", { skip }, async () => {
  const foreign = join(dir, "foreign.json");
  const content = `${JSON.stringify({ chainId: 31337, deployer: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", vault: "0x00000000000000000000000000000000000000aa", txs: {}, updatedAt: "" })}\n`;
  execFileSync("sh", ["-c", `cat > '${foreign}'`], { input: content });
  const sentBefore = await signer.provider!.getTransactionCount(await signer.getAddress());
  let asked = false;
  await assert.rejects(
    runLiveDeploy({ signer, chainId: 31337, deploymentsFile: foreign, usdc, confirm: async () => (asked = true), log: () => {} }),
    /written by 0x70997970C51812dc3A010C7d01b50e0d17dc79C8, not 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266/,
  );
  assert.equal(asked, false, "never asked to confirm");
  assert.equal(readFileSync(foreign, "utf8"), content, "file untouched");
  assert.equal(await signer.provider!.getTransactionCount(await signer.getAddress()), sentBefore, "nothing sent");

  const anonymous = join(dir, "anonymous.json");
  execFileSync("sh", ["-c", `printf '{"chainId":31337,"txs":{}}' > '${anonymous}'`]);
  await assert.rejects(
    runLiveDeploy({ signer, chainId: 31337, deploymentsFile: anonymous, usdc, confirm: async () => true, log: () => {} }),
    /written by an unknown deployer/,
  );
});

test("an RPC on another chain is refused before anything is deployed or written (#14)", async () => {
  // The CLI wiring: a staticNetwork provider pinned to the configured chain,
  // whose getNetwork() would echo 31337 back whatever the RPC really is.
  const stub = await startFakeChainRpc(11155111);
  const wrongFile = join(dir, "wrong-chain.json");
  const provider = new JsonRpcProvider(stub.url, 31337, { staticNetwork: true, cacheTimeout: -1 });
  let asked = false;
  try {
    await assert.rejects(
      runLiveDeploy({
        signer: new Wallet(ANVIL_KEY_0, provider),
        chainId: 31337,
        deploymentsFile: wrongFile,
        confirm: async () => {
          asked = true;
          return true;
        },
        log: () => {},
      }),
      /RPC is chain 11155111, but the live wallet is pinned to 31337/,
    );
    assert.equal(asked, false, "refused before the confirmation prompt");
    assert.equal(readDeployments(wrongFile), undefined, "no deployments file written");
    assert.deepEqual(stub.methods, ["eth_chainId"], "nothing but the chain ID was asked");
  } finally {
    provider.destroy();
    await stub.close();
  }
});
