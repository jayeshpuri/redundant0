#!/usr/bin/env node
// Deploy our own zkAPI vault on Sepolia (plan Z1) and write the profiles.
//
//   node packages/zkapi/scripts/deploy.mjs seeds                       state/clear signing seeds (0600), once
//   node packages/zkapi/scripts/deploy.mjs contracts [--rpc URL] [--yes]
//        forge Deploy.s.sol (GASLESS=0, OA's Poseidon reused, dev setup) from
//        operator/deployer.key, then expected-codehashes.mjs --finalize after
//        12 confirmations → operator/deployment.json
//   node packages/zkapi/scripts/deploy.mjs profiles --public-url https://zkapi.example.com [--rpc URL]
//        deployment-profile.mjs → operator/trusted.json (serverd, db init)
//        and deployment-public.json (the clientd build, make zkapi-build)
//        Without --rpc it keeps the RPC of the current profile.
//   node packages/zkapi/scripts/deploy.mjs repin                       after new profiles (a new tunnel URL):
//        replaces the client's pinned copy when only the URL/RPC fields differ
//   node packages/zkapi/scripts/deploy.mjs password [--rotate|--show]  the shared testnet password (0600):
//        serverd then requires it; also saved for our own client
//   node packages/zkapi/scripts/deploy.mjs show                        addresses and profile facts (no secrets)
//
// The public URL is the HTTPS origin in front of `operator.mjs`'s gateway
// (127.0.0.1:8480): zkapi-clientd talks to the protocol server and indexer
// only over HTTPS on port 443 to a public hostname (and through Tor, which
// cannot reach this laptop's loopback). See docs/zkapi-operations.md, "Public URL".
//
// Secrets never reach argv: the deployer key and the seeds are read from
// their 0600 files and handed to forge / zkapi through the environment.

import { existsSync, mkdirSync, readFileSync, rmSync, copyFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";

import {
    BUMBLEBEE,
    CHAIN_ID,
    POSEIDON_ADDRESS,
    PRICE_FEED,
    REPINNABLE_FIELDS,
    SETTLEMENT_WINDOW_SECONDS,
    VAULT_PARAMS,
    VERIFIER_URL,
    ask,
    checkPublicUrl,
    fail,
    parseArgs,
    paths,
    profileDifferences,
    privateDir,
    readSecret,
    redactUrl,
    resolveRpc,
    rpc,
    run,
    which,
    writePrivate,
    writePublic,
} from "./lib.mjs";

const P = paths();
const ZKAPI_CLI = join(BUMBLEBEE, "target", "release", "zkapi");
const CONTRACTS = join(BUMBLEBEE, "demo", "contracts");
// forge may write only under bumblebee/.demo (foundry.toml fs_permissions; the
// directory is gitignored). The manifest is moved out right after the run.
const FORGE_OUT_DIR = join(BUMBLEBEE, ".demo", "pi-zkapi");
const SETUP_MANIFEST = "../../protocol/setup/v2-concession-dev/manifest.json";
const CONFIRMATIONS = 12;

function newSeed() {
    // A field element below the BN254 scalar field: 31 random bytes (plan §3).
    return `0x${randomBytes(31).toString("hex")}`;
}

function ensureSeeds() {
    privateDir(P.root);
    privateDir(P.operator);
    for (const [path, label] of [
        [P.stateSeed, "state"],
        [P.clearSeed, "clearance"],
    ]) {
        if (existsSync(path)) continue;
        writePrivate(path, `${newSeed()}\n`);
        console.log(
            `created the ${label} signing seed: ${path} (0600; back it up: the vault is pinned to its public key)`,
        );
    }
}

async function signingKeys() {
    if (!existsSync(ZKAPI_CLI))
        fail(
            `${ZKAPI_CLI} is missing; build it: (cd bumblebee && cargo build --release --locked -p zkapi-cli -p zkapi-indexerd -p zkapi-companion --features zkapi-proof/dev-setup)`,
        );
    const result = await run(ZKAPI_CLI, ["signing-keys"], {
        capture: true,
        env: {
            ...process.env,
            ZKAPI_STATE_SEED: readSecret(P.stateSeed, "state seed"),
            ZKAPI_CLEAR_SEED: readSecret(P.clearSeed, "clearance seed"),
        },
    });
    if (result.code !== 0) fail(`zkapi signing-keys failed: ${result.stderr.trim()}`);
    const keys = JSON.parse(result.stdout);
    const fields = {
        STATE_SIGNING_KEY_X: keys.state_signing_key?.x,
        STATE_SIGNING_KEY_Y: keys.state_signing_key?.y,
        CLEARANCE_SIGNING_KEY_X: keys.clearance_signing_key?.x,
        CLEARANCE_SIGNING_KEY_Y: keys.clearance_signing_key?.y,
    };
    for (const [name, value] of Object.entries(fields)) {
        if (typeof value !== "string" || !/^0x[0-9a-f]{1,64}$/i.test(value))
            fail(`zkapi signing-keys returned no ${name}`);
    }
    return fields;
}

async function deployerAddress(key) {
    const { Wallet } = await import("ethers");
    try {
        return new Wallet(key.startsWith("0x") ? key : `0x${key}`).address;
    } catch {
        fail(`${P.deployerKey} does not hold a 32-byte hex private key`);
    }
}

async function contracts(args) {
    const rpcUrl = resolveRpc(args.rpc);
    const key = readSecret(P.deployerKey, "deployer key (plan D1)");
    const privateKey = key.startsWith("0x") ? key : `0x${key}`;
    const deployer = await deployerAddress(privateKey);
    ensureSeeds();
    if (existsSync(P.deployment))
        fail(`${P.deployment} already exists: this operator is deployed. Move it aside to deploy a new vault.`);

    const chainId = Number(await rpc(rpcUrl, "eth_chainId"));
    if (chainId !== CHAIN_ID) fail(`the RPC ${redactUrl(rpcUrl)} is chain ${chainId}, not Sepolia (${CHAIN_ID})`);
    const balance = BigInt(await rpc(rpcUrl, "eth_getBalance", [deployer, "latest"]));
    const poseidonCode = await rpc(rpcUrl, "eth_getCode", [POSEIDON_ADDRESS, "latest"]);
    if (!poseidonCode || poseidonCode === "0x") fail(`no Poseidon runtime at ${POSEIDON_ADDRESS} on this RPC`);
    const keys = await signingKeys();

    console.log("zkAPI vault deployment (Sepolia, test ETH)");
    console.log(`  RPC:        ${redactUrl(rpcUrl)}`);
    console.log(`  deployer:   ${deployer} (owner and treasury, D7) balance ${Number(balance) / 1e18} ETH`);
    console.log(`  Poseidon:   reuse ${POSEIDON_ADDRESS} (D3)`);
    console.log(`  setup:      protocol/setup/v2-concession-dev (dev, ALLOW_DEV_SETUP=1, D4)`);
    console.log(
        `  params:     ${Object.entries(VAULT_PARAMS)
            .map(([k, v]) => `${k}=${v}`)
            .join(" ")}`,
    );
    console.log(
        `  state key:  x=${keys.STATE_SIGNING_KEY_X.slice(0, 12)}…  clearance key: x=${keys.CLEARANCE_SIGNING_KEY_X.slice(0, 12)}…`,
    );
    if (balance < 200_000_000_000_000_000n) console.log("  warning:    under 0.2 ETH; the deployment needs ~45M gas");
    if (!args.yes && !(await ask("Broadcast the deployment now?")))
        fail("not deployed (pass --yes to skip this question)");

    const forge = which("forge", [join(process.env.HOME ?? "", ".foundry", "bin", "forge")]);
    if (!forge) fail("forge is not on PATH (install Foundry, or use bash packages/wallet/scripts/with-node22.sh)");
    rmSync(FORGE_OUT_DIR, { recursive: true, force: true });
    mkdirSync(FORGE_OUT_DIR, { recursive: true, mode: 0o700 });
    const outputPath = join(FORGE_OUT_DIR, "deployment.json");
    const env = {
        ...process.env,
        ...VAULT_PARAMS,
        ...keys,
        // The RPC reaches forge through its config env, never argv (the URL may carry
        // an API key). forge 1.x `script` ignores ETH_RPC_URL and would simulate on an
        // empty local chain; FOUNDRY_ETH_RPC_URL sets eth_rpc_url, which it forks.
        FOUNDRY_ETH_RPC_URL: rpcUrl,
        ETH_RPC_URL: rpcUrl,
        PRIVATE_KEY: privateKey,
        OWNER: deployer,
        TREASURY: deployer,
        CHAIN_ID: String(CHAIN_ID),
        ALLOW_DEV_SETUP: "1",
        SETUP_MANIFEST,
        POSEIDON_ADDRESS,
        OUTPUT_PATH: outputPath,
    };
    // --skip-simulation: Sepolia prices contract code and new state far above what
    // forge's local EVM charges (the adapter creation needs ~19M gas on chain, ~2.5M
    // locally), so a locally simulated gas limit runs out of gas. With --slow and
    // --skip-simulation, forge asks the RPC (eth_estimateGas) right before each send.
    const forgeRun = await run(forge, ["script", "script/Deploy.s.sol", "--broadcast", "--slow", "--skip-simulation"], {
        cwd: CONTRACTS,
        env,
    });
    // forge's "sensitive values" file holds the RPC URL (often with an API key), world-readable.
    rmSync(join(CONTRACTS, "cache", "Deploy.s.sol", String(CHAIN_ID)), { recursive: true, force: true });
    if (forgeRun.code !== 0) fail("forge script failed (see above); nothing was finalized");
    const pending = `${outputPath}.pending`;
    if (!existsSync(pending)) fail(`forge wrote no ${pending}`);
    copyFileSync(pending, join(P.operator, "deployment.pending.json"));

    console.log(`finalizing after ${CONFIRMATIONS} confirmations (about 3 minutes)…`);
    for (let attempt = 0; attempt < 40; attempt += 1) {
        const finalize = await run(
            process.execPath,
            [
                "scripts/expected-codehashes.mjs",
                "--deployment",
                pending,
                "--rpc",
                rpcUrl,
                "--finalize",
                P.deployment,
                "--artifacts",
                join(CONTRACTS, "out"),
                "--confirmations",
                String(CONFIRMATIONS),
            ],
            { cwd: BUMBLEBEE, capture: true },
        );
        if (finalize.code === 0) break;
        const message = `${finalize.stderr}${finalize.stdout}`.trim();
        if (finalize.code === 1)
            fail(`finalize found a mismatch (the deployment is not what was simulated):\n${message}`);
        if (attempt === 39) fail(`finalize did not succeed:\n${message}`);
        process.stdout.write(".");
        await new Promise((resolve) => setTimeout(resolve, 15_000));
    }
    rmSync(FORGE_OUT_DIR, { recursive: true, force: true });
    console.log(`\ndeployed and finalized: ${P.deployment}`);
    show();
    console.log("\nNext: expose the operator gateway on a public HTTPS name, then");
    console.log("  make zkapi-deploy ZKAPI_PUBLIC_URL=https://<your-name>   (writes the profiles)");
}

function deploymentId() {
    if (existsSync(P.deploymentId)) return readFileSync(P.deploymentId, "utf8").trim();
    const date = new Date().toISOString().slice(0, 10).replaceAll("-", "");
    const id = `zkapi-native-eth-sepolia-pi-${date}`;
    writePublic(P.deploymentId, `${id}\n`);
    return id;
}

async function profiles(args) {
    if (!existsSync(P.deployment))
        fail(`no finalized ${P.deployment}; run: node packages/zkapi/scripts/deploy.mjs contracts`);
    const publicUrl = checkPublicUrl(
        args["public-url"] ??
            process.env.ZKAPI_PUBLIC_URL ??
            (existsSync(P.publicUrl) ? readFileSync(P.publicUrl, "utf8").trim() : ""),
    );
    // A new tunnel URL must not silently move the client off the RPC it works
    // with (Alchemy answers some Tor exits with 403): keep the current one
    // unless --rpc names another.
    const current = existsSync(P.clientdProfile)
        ? JSON.parse(readFileSync(P.clientdProfile, "utf8")).rpc_url
        : undefined;
    const rpcUrl =
        args.rpc === undefined && typeof current === "string" && current.startsWith("https://")
            ? current
            : resolveRpc(args.rpc);
    if (!rpcUrl.startsWith("https://"))
        fail("the profile's RPC must be https:// (zkapi-clientd refuses anything else)");
    const id = deploymentId();
    const common = [
        "scripts/deployment-profile.mjs",
        "--finalized",
        P.deployment,
        "--deployment-id",
        id,
        "--protocol-server-url",
        publicUrl,
        "--indexer-url",
        publicUrl,
        "--rpc-url",
        rpcUrl,
        "--verifier-url",
        VERIFIER_URL,
        "--price-feed",
        PRICE_FEED,
        "--settlement-window-seconds",
        String(SETTLEMENT_WINDOW_SECONDS),
    ];
    const trusted = await run(process.execPath, [...common, "--format", "trusted"], { cwd: BUMBLEBEE, capture: true });
    if (trusted.code !== 0) fail(`deployment-profile (trusted) failed: ${trusted.stderr.trim()}`);
    writePublic(P.trusted, trusted.stdout);
    const clientd = await run(
        process.execPath,
        [...common, "--format", "clientd", "--base", "zkapi-clientd/internal/zkapi/deployments/sepolia.json"],
        { cwd: BUMBLEBEE, capture: true },
    );
    if (clientd.code !== 0) fail(`deployment-profile (clientd) failed: ${clientd.stderr.trim()}`);
    writePublic(P.clientdProfile, clientd.stdout);
    writePublic(P.publicUrl, `${publicUrl}\n`);
    console.log(`profiles written for ${id}:`);
    console.log(`  ${P.trusted}         (serverd --deployment, zkapi db init)`);
    console.log(`  ${P.clientdProfile}  (make zkapi-build)`);
    console.log(`  public URL ${publicUrl}; RPC ${redactUrl(rpcUrl)}`);
    console.log(
        "Note: the clientd profile embeds this RPC URL in your local client build; keep it to yourself if it carries an API key.",
    );
}

// clientd pins the profile it was set up with and refuses to start when its
// build carries a different one. After new profiles (a new tunnel URL),
// replace the pinned copy, but only when nothing but the URL/RPC changed.
function repin() {
    if (!existsSync(P.clientdProfile)) fail(`no ${P.clientdProfile}; run make zkapi-deploy ZKAPI_PUBLIC_URL=…`);
    const next = JSON.parse(readFileSync(P.clientdProfile, "utf8"));
    const pinnedPath = join(P.client, "zkapi", "sepolia", String(next.deployment_id), "deployment-manifest.json");
    if (!existsSync(pinnedPath)) {
        console.log("repin: the client is not set up yet (make zkapi-client-config); nothing to replace");
        return;
    }
    const pinned = JSON.parse(readFileSync(pinnedPath, "utf8"));
    const changed = profileDifferences(next, pinned);
    if (!changed.length) {
        console.log("repin: the client's pinned profile is already current");
        return;
    }
    const refused = changed.filter((key) => !REPINNABLE_FIELDS.has(key));
    if (refused.length) {
        fail(
            `repin: the new profile also changes ${refused.join(", ")}; that is a different deployment, not a new URL. Nothing replaced.`,
        );
    }
    copyFileSync(pinnedPath, `${pinnedPath}.before-repin.bak`);
    writePrivate(pinnedPath, readFileSync(P.clientdProfile, "utf8"));
    console.log(
        `repin: updated the client's pinned profile (${changed.join(", ")}); backup ${pinnedPath}.before-repin.bak`,
    );
}

function show() {
    if (!existsSync(P.deployment)) fail(`no ${P.deployment}`);
    const d = JSON.parse(readFileSync(P.deployment, "utf8"));
    const facts = {
        status: d.deploymentStatus,
        chainId: d.chainId,
        vault: d.vault,
        proofAdapter: d.proofAdapter,
        poseidon: d.poseidonLibrary,
        deployBlock: d.deployBlock,
        requestChargeCap: d.requestChargeCap,
        gasless: d.withdrawalPaymaster ?? null,
        deploymentId: existsSync(P.deploymentId) ? readFileSync(P.deploymentId, "utf8").trim() : undefined,
        publicUrl: existsSync(P.publicUrl) ? readFileSync(P.publicUrl, "utf8").trim() : undefined,
    };
    for (const [key, value] of Object.entries(facts))
        if (value !== undefined) console.log(`  ${key.padEnd(17)} ${value}`);
}

// The shared testnet password: serverd refuses every protocol request without
// it, so test ETH from a faucet alone cannot buy keys paid by our OpenRouter
// credit. Generated here (never typed, never on argv), kept 0600, and copied
// into our own client's config directory, where zkapi-clientd reads it.
function password(args) {
    privateDir(P.operator);
    const existed = existsSync(P.testnetPassword);
    if (args.show) {
        if (!existed) fail(`no testnet password yet; run: make zkapi-password`);
        process.stdout.write(`${readSecret(P.testnetPassword, "testnet password")}\n`);
        return;
    }
    if (!existed || args.rotate) {
        writePrivate(P.testnetPassword, randomBytes(32).toString("base64url"));
        console.log(`testnet password: ${existed ? "rotated" : "created"} (${P.testnetPassword}, 0600)`);
    } else {
        console.log(`testnet password: already set (${P.testnetPassword}); ROTATE=1 makes a new one`);
    }
    if (existsSync(join(P.client, "config.json"))) {
        writePrivate(join(P.client, "sepolia-password"), readSecret(P.testnetPassword, "testnet password"));
        console.log("testnet password: saved for our own zkapi-clientd (client/sepolia-password, 0600)");
    }
    console.log(
        "Give it privately to the people you let in (make zkapi-password-show prints it); their setup asks for it.",
    );
}

const [command, ...rest] = process.argv.slice(2);
const args = parseArgs(rest, { rpc: "value", yes: "bool", "public-url": "value", rotate: "bool", show: "bool" });
switch (command) {
    case "seeds":
        ensureSeeds();
        break;
    case "contracts":
        await contracts(args);
        break;
    case "profiles":
        await profiles(args);
        break;
    case "repin":
        repin();
        break;
    case "password":
        password(args);
        break;
    case "show":
        show();
        break;
    default:
        console.error(
            "usage: deploy.mjs seeds | contracts [--rpc URL] [--yes] | profiles --public-url URL [--rpc URL] | repin | password [--rotate|--show] | show",
        );
        process.exit(2);
}
