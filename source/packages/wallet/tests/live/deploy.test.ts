import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { JsonRpcProvider, Wallet } from "ethers";

import { runLiveDeploy, readDeployments } from "../../scripts/live/deploy.ts";
import {
    SEPOLIA,
    SEPOLIA_USDC,
    TEST_ADDR_0,
    TEST_KEY_0,
    startFakeChain,
    startFundedChain,
    type FakeChain,
} from "../mcp/helpers/fake-chain.ts";
import { startFakeChainRpc } from "../mcp/helpers/fake-chain-rpc.ts";

// Offline: an in-process fake Sepolia chain. It records deployments (code at
// the CREATE address) but runs no contract code, so vault seeding, which needs
// the vault to execute, is covered against live Sepolia by the deployment helper.
let chain: FakeChain;
let signer: Wallet;
const usdc = SEPOLIA_USDC;
const dir = mkdtempSync(join(tmpdir(), "live-deploy-"));
const file = join(dir, "deployments.json");

before(async () => {
    if (!existsSync(new URL("../../contracts/out/MockVault.sol/MockVault.json", import.meta.url))) {
        execFileSync("forge", ["build", "--root", new URL("../../contracts", import.meta.url).pathname], {
            stdio: "ignore",
            timeout: 300_000,
        });
    }
    chain = await startFundedChain();
    chain.addToken({ address: SEPOLIA_USDC, symbol: "USDC", decimals: 6 });
    chain.setTokenBalance(SEPOLIA_USDC, TEST_ADDR_0, 10_000n * 10n ** 6n);
    signer = new Wallet(TEST_KEY_0, new JsonRpcProvider(chain.url, SEPOLIA, { staticNetwork: true, cacheTimeout: -1 }));
});

after(async () => {
    signer?.provider?.destroy();
    await chain?.close();
    rmSync(dir, { recursive: true, force: true });
});

test("declined confirmation deploys nothing and writes nothing", async () => {
    let shown = "";
    const result = await runLiveDeploy({
        signer,
        chainId: SEPOLIA,
        deploymentsFile: file,
        usdc,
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
    assert.equal(await signer.provider!.getTransactionCount(await signer.getAddress()), 0, "nothing was sent");
});

test("deploys the vault and Delegation Framework, records them 0600, then a rerun deploys nothing", async () => {
    const first = await runLiveDeploy({
        signer,
        chainId: SEPOLIA,
        deploymentsFile: file,
        usdc,
        confirm: async () => true,
        log: () => {},
    });
    assert.ok(first?.vault && first.delegation);
    const provider = signer.provider!;
    for (const address of [
        first.vault,
        first.delegation.delegationManager,
        first.delegation.statelessDeleGator,
        ...Object.values(first.delegation.enforcers),
    ]) {
        assert.notEqual(await provider.getCode(address), "0x", `${address} has no code`);
    }
    assert.equal(Object.keys(first.delegation.enforcers).length, 9);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(readDeployments(file)?.delegation, first.delegation);

    const nonce = await provider.getTransactionCount(await signer.getAddress());
    let asked = false;
    const again = await runLiveDeploy({
        signer,
        chainId: SEPOLIA,
        deploymentsFile: file,
        usdc,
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

test("a chain other than the pinned one, or a mainnet chain, is refused before anything is sent", async () => {
    await assert.rejects(
        runLiveDeploy({
            signer,
            chainId: 84532,
            deploymentsFile: join(dir, "other.json"),
            usdc,
            confirm: async () => true,
            log: () => {},
        }),
        /pinned to 84532/,
    );
    const mainnet = await startFakeChain({ chainId: 1 });
    const wallet = new Wallet(TEST_KEY_0, new JsonRpcProvider(mainnet.url, 1, { staticNetwork: true }));
    try {
        await assert.rejects(
            runLiveDeploy({
                signer: wallet,
                chainId: 1,
                deploymentsFile: join(dir, "mainnet.json"),
                usdc,
                confirm: async () => true,
                log: () => {},
            }),
            /not a test network/,
        );
        assert.equal(mainnet.txs.length, 0);
    } finally {
        wallet.provider?.destroy();
        await mainnet.close();
    }
});

test("a malformed deployments file is refused, not overwritten", async () => {
    const bad = join(dir, "bad.json");
    execFileSync("sh", ["-c", `printf '[1,2]' > '${bad}'`]);
    await assert.rejects(
        runLiveDeploy({
            signer,
            chainId: SEPOLIA,
            deploymentsFile: bad,
            usdc,
            confirm: async () => true,
            log: () => {},
        }),
        /not a deployments file/,
    );
    assert.equal(readFileSync(bad, "utf8"), "[1,2]");
});

test("resume is bound to the deployer: a file written by another account is refused before anything is sent", async () => {
    const foreign = join(dir, "foreign.json");
    const content = `${JSON.stringify({ chainId: SEPOLIA, deployer: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", vault: "0x00000000000000000000000000000000000000aa", txs: {}, updatedAt: "" })}\n`;
    execFileSync("sh", ["-c", `cat > '${foreign}'`], { input: content });
    const sentBefore = await signer.provider!.getTransactionCount(await signer.getAddress());
    let asked = false;
    await assert.rejects(
        runLiveDeploy({
            signer,
            chainId: SEPOLIA,
            deploymentsFile: foreign,
            usdc,
            confirm: async () => (asked = true),
            log: () => {},
        }),
        /written by 0x70997970C51812dc3A010C7d01b50e0d17dc79C8, not 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266/,
    );
    assert.equal(asked, false, "never asked to confirm");
    assert.equal(readFileSync(foreign, "utf8"), content, "file untouched");
    assert.equal(await signer.provider!.getTransactionCount(await signer.getAddress()), sentBefore, "nothing sent");

    const anonymous = join(dir, "anonymous.json");
    execFileSync("sh", ["-c", `printf '{"chainId":11155111,"txs":{}}' > '${anonymous}'`]);
    await assert.rejects(
        runLiveDeploy({
            signer,
            chainId: SEPOLIA,
            deploymentsFile: anonymous,
            usdc,
            confirm: async () => true,
            log: () => {},
        }),
        /written by an unknown deployer/,
    );
});

test("an RPC on another chain is refused before anything is deployed or written (#14)", async () => {
    // The CLI wiring: a staticNetwork provider pinned to the configured chain,
    // whose getNetwork() would echo 11155111 back whatever the RPC really is.
    const stub = await startFakeChainRpc(84532);
    const wrongFile = join(dir, "wrong-chain.json");
    const provider = new JsonRpcProvider(stub.url, SEPOLIA, { staticNetwork: true, cacheTimeout: -1 });
    let asked = false;
    try {
        await assert.rejects(
            runLiveDeploy({
                signer: new Wallet(TEST_KEY_0, provider),
                chainId: SEPOLIA,
                deploymentsFile: wrongFile,
                confirm: async () => {
                    asked = true;
                    return true;
                },
                log: () => {},
            }),
            /RPC is chain 84532, but the live wallet is pinned to 11155111/,
        );
        assert.equal(asked, false, "refused before the confirmation prompt");
        assert.equal(readDeployments(wrongFile), undefined, "no deployments file written");
        assert.deepEqual(stub.methods, ["eth_chainId"], "nothing but the chain ID was asked");
    } finally {
        provider.destroy();
        await stub.close();
    }
});
