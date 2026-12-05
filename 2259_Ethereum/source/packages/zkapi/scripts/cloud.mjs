#!/usr/bin/env node
// Move our zkAPI operator to a cloud VM (plan Z9), in one command from this laptop.
//
//   node packages/zkapi/scripts/cloud.mjs deploy --host ubuntu@203.0.113.7 [--domain zkapi.example.org] [--yes]
//   node packages/zkapi/scripts/cloud.mjs status
//   node packages/zkapi/scripts/cloud.mjs files --host … [--domain …] --out DIR   (write the VM files, nothing sent)
//
// The VM (Ubuntu 24.04 x86_64, like this laptop: the binaries built here run
// there unchanged; ports 22, 80 and 443 open) gets:
//   zkapi-indexerd  127.0.0.1:3001   systemd unit zkapi-indexer
//   zkapi serverd   127.0.0.1:3000   systemd unit zkapi-server
//   Caddy           :443             HTTPS for <ip-with-dashes>.sslip.io (or --domain),
//                                    Let's Encrypt; OA's nginx routes (as the local gateway)
// A VM has a public IP, so no tunnel is needed. This laptop then runs only
// zkapi-clientd (operator/remote.json), reaching the operator through Tor.
//
// Secrets: the signing seeds and the OpenRouter management key go to the VM
// over SSH only (a tar stream, never argv), land in /etc/zkapi (root, 0600)
// and reach serverd through systemd credentials. The deployer key stays here.
// The server's state (server.db, the indexer cursor) is moved on the first
// deploy only; later deploys update binaries and configuration and keep the
// VM's state.

import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
    ZKAPI_SRC,
    CHAIN_ID,
    LEASE_TTL_SECONDS,
    PRICE_FEED,
    REPO,
    SETTLEMENT_DEADLINE_SECONDS,
    SETTLEMENT_GRACE_SECONDS,
    ask,
    fail,
    getViaTor,
    parseArgs,
    paths,
    redactUrl,
    resolveRpc,
    run,
    writePublic,
} from "./lib.mjs";
import { INDEXER_LOG_RANGE, deploymentFacts, resolveIndexerRpc } from "./operator.mjs";

const P = paths();
const SELF = fileURLToPath(import.meta.url);
const RELEASE = join(ZKAPI_SRC, "target", "release");
const SETUP_DIR = join(ZKAPI_SRC, "protocol", "setup", "v2-concession-dev");
/** Public profile for everyone else's client (make zkapi-join); committed. */
export const SHARED_PROFILE = join(REPO, "packages", "zkapi", "deployments", "sepolia-pi.json");

// VM layout.
const VM = {
    bin: "/opt/zkapi/bin",
    setup: "/opt/zkapi/setup/v2-concession-dev",
    state: "/var/lib/zkapi",
    etc: "/etc/zkapi",
};

// ------------------------------------------------------------- pure helpers

/** `ubuntu@203.0.113.7` → its host part, validated (no options smuggled into ssh). */
export function sshTarget(raw) {
    const match = /^(?:([a-z_][a-z0-9_.-]{0,31})@)?([A-Za-z0-9][A-Za-z0-9.-]{0,252}|\[[0-9a-fA-F:]+\])$/.exec(
        String(raw ?? ""),
    );
    if (!match || String(raw).startsWith("-"))
        throw new Error(`--host must look like user@203.0.113.7 or user@vm.example.org, got ${JSON.stringify(raw)}`);
    return { user: match[1], host: match[2].replace(/^\[|\]$/g, "") };
}

/** A hostname with a free HTTPS certificate for a public IPv4 address. */
export function sslipHost(ip) {
    if (isIP(ip) !== 4) throw new Error(`sslip.io needs a public IPv4 address, got ${ip}; pass --domain instead`);
    if (/^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.)/.test(ip))
        throw new Error(`${ip} is not a public address`);
    return `${ip.replaceAll(".", "-")}.sslip.io`;
}

export function checkDomain(domain) {
    if (!/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(domain))
        throw new Error(`not a hostname: ${domain}`);
    return domain.toLowerCase();
}

/**
 * With a custom domain, the VM keeps answering on its sslip.io name too, so
 * clients set up before the domain existed keep working.
 */
export function sslipAliases(host, ip) {
    try {
        const sslip = sslipHost(ip);
        return sslip === host ? [] : [sslip];
    } catch {
        return [];
    }
}

/**
 * Caddy: HTTPS for `host` (and any `aliases`, each with its own certificate),
 * OA's nginx routes (operator.mjs gateway), 1 MiB bodies.
 */
export function caddyfile(host, aliases = []) {
    return `# zkAPI operator (packages/zkapi/scripts/cloud.mjs). OA's nginx routes:
# /health, /v1/attestation, /v2/* → serverd; /v1/tree/* → indexer; the rest 404.
${[host, ...aliases].join(", ")} {
\trequest_body {
\t\tmax_size 1MB
\t}
\theader -Server
\t@server path /health /v1/attestation /v2/*
\thandle @server {
\t\treverse_proxy 127.0.0.1:3000 {
\t\t\ttransport http {
\t\t\t\tresponse_header_timeout 180s
\t\t\t}
\t\t}
\t}
\thandle /v1/tree/* {
\t\treverse_proxy 127.0.0.1:3001
\t}
\t# For our status check only: the indexer's own /health.
\thandle /indexer/health {
\t\trewrite * /health
\t\treverse_proxy 127.0.0.1:3001
\t}
\thandle {
\t\trespond 404
\t}
\tlog {
\t\toutput discard
\t}
}
`;
}

/** systemd unit for zkapi-indexerd (no secrets). */
export function indexerUnit({ vault, deployBlock, indexerRpc }) {
    return `[Unit]
Description=zkAPI indexer (vault events to Merkle tree)
After=network-online.target
Wants=network-online.target

[Service]
User=zkapi
Group=zkapi
Environment=RUST_LOG=info
ExecStart=${VM.bin}/zkapi-indexerd --listen 127.0.0.1:3001 --rpc-url ${indexerRpc} --max-block-range ${INDEXER_LOG_RANGE} --contract-address ${vault} --from-block ${deployBlock} --chain-id ${CHAIN_ID} --confirmations 12 --max-head-age-secs 180 --cursor-path ${VM.state}/indexer/indexer.cursor --bootstrap-from-state
WorkingDirectory=${VM.state}
Restart=always
RestartSec=5
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
ReadWritePaths=${VM.state}

[Install]
WantedBy=multi-user.target
`;
}

/**
 * systemd unit for serverd. The seeds and the management key come from
 * systemd credentials (root-owned 0600 files in /etc/zkapi, copied into a
 * private directory only this service can read) and are exported into
 * serverd's environment by the shell, never put on its command line.
 */
export function serverUnit({ vault, requestChargeCap, password = false }) {
    const secrets =
        'export ZKAPI_STATE_SEED="$(cat "$CREDENTIALS_DIRECTORY/state_seed")" ' +
        'ZKAPI_CLEAR_SEED="$(cat "$CREDENTIALS_DIRECTORY/clear_seed")" ' +
        'ZKAPI_OPENROUTER_MANAGEMENT_KEY="$(cat "$CREDENTIALS_DIRECTORY/management_key")" ' +
        'ZKAPI_NATIVE_BILLING_RPC_URL="$(cat "$CREDENTIALS_DIRECTORY/billing_rpc")"' +
        (password ? ' ZKAPI_TESTNET_PASSWORD="$(cat "$CREDENTIALS_DIRECTORY/testnet_password")"' : "");
    const command =
        `${VM.bin}/zkapi --protocol-version 2 --chain-id ${CHAIN_ID} --contract-address ${vault} ` +
        `--request-charge-cap ${requestChargeCap} --proof-setup-dir ${VM.setup} serverd --listen 127.0.0.1:3000 ` +
        `--indexer-url http://127.0.0.1:3001 --root-poll-interval-ms 1000 --openrouter-lease-ttl-seconds ${LEASE_TTL_SECONDS} ` +
        `--openrouter-settlement-grace-seconds ${SETTLEMENT_GRACE_SECONDS} --db-path ${VM.state}/server.db`;
    return `[Unit]
Description=zkAPI protocol server (mints OpenRouter child keys)
After=network-online.target zkapi-indexer.service
Wants=network-online.target zkapi-indexer.service

[Service]
User=zkapi
Group=zkapi
Environment=RUST_LOG=info
Environment=ZKAPI_NATIVE_PRICE_FEED_ADDRESS=${PRICE_FEED}
Environment=ZKAPI_NATIVE_PRICE_FEED_DECIMALS=8
Environment=ZKAPI_NATIVE_PRICE_MAX_AGE_SECONDS=4500
Environment=ZKAPI_OPENROUTER_SETTLEMENT_DEADLINE_SECONDS=${SETTLEMENT_DEADLINE_SECONDS}
Environment=ZKAPI_DEPLOYMENT_MANIFEST=${VM.state}/trusted.json
LoadCredential=state_seed:${VM.etc}/state.seed
LoadCredential=clear_seed:${VM.etc}/clear.seed
LoadCredential=management_key:${VM.etc}/openrouter-management.key
LoadCredential=billing_rpc:${VM.etc}/billing-rpc.url
${password ? `LoadCredential=testnet_password:${VM.etc}/testnet-password\n` : ""}ExecStartPre=${VM.bin}/zkapi --proof-setup-dir ${VM.setup} db init --deployment ${VM.state}/trusted.json --db ${VM.state}/server.db
ExecStart=/bin/sh -c '${secrets.replaceAll("$", "$$$$")}; exec ${command}'
WorkingDirectory=${VM.state}
Restart=always
RestartSec=5
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
ReadWritePaths=${VM.state}

[Install]
WantedBy=multi-user.target
`;
}

/** Runs as root on the VM from the unpacked bundle directory. Idempotent. */
export function installScript() {
    return `#!/bin/bash
# zkAPI operator install (packages/zkapi/scripts/cloud.mjs). Runs as root in the bundle directory.
set -euo pipefail
cd "$(dirname "$0")"
. /etc/os-release
[ "$(uname -m)" = x86_64 ] || { echo "error: the VM must be x86_64"; exit 1; }
case "$VERSION_ID" in 24.04|24.10|25.04|25.10|26.04) ;; *) echo "error: Ubuntu 24.04 or newer needed (found $PRETTY_NAME)"; exit 1;; esac

export DEBIAN_FRONTEND=noninteractive
command -v caddy >/dev/null || { apt-get update -qq; apt-get install -y -qq caddy; }
if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then ufw allow 80/tcp; ufw allow 443/tcp; fi

id zkapi >/dev/null 2>&1 || useradd --system --home-dir ${VM.state} --shell /usr/sbin/nologin zkapi
install -d -m 755 ${VM.bin} /opt/zkapi/setup
install -d -m 700 -o zkapi -g zkapi ${VM.state} ${VM.state}/indexer
install -d -m 700 ${VM.etc}

systemctl stop zkapi-server zkapi-indexer 2>/dev/null || true
install -m 755 bin/zkapi bin/zkapi-indexerd ${VM.bin}/
rm -rf ${VM.setup}; cp -R setup/v2-concession-dev ${VM.setup}; chmod -R a+rX ${VM.setup}

for f in state.seed clear.seed openrouter-management.key billing-rpc.url; do install -m 600 -o root -g root "secrets/$f" "${VM.etc}/$f"; done
# The shared testnet password: present when the operator requires one.
if [ -f secrets/testnet-password ]; then install -m 600 -o root -g root secrets/testnet-password ${VM.etc}/testnet-password; else rm -f ${VM.etc}/testnet-password; fi

# State: moved on the first deploy only; later deploys keep the VM's own.
install -m 600 -o zkapi -g zkapi state/trusted.json ${VM.state}/trusted.json
if [ ! -f ${VM.state}/server.db ] && [ -f state/server.db ]; then
  for f in state/server.db*; do install -m 600 -o zkapi -g zkapi "$f" ${VM.state}/; done
  [ -d state/indexer ] && cp -R state/indexer/. ${VM.state}/indexer/ && chown -R zkapi:zkapi ${VM.state}/indexer && chmod -R go-rwx ${VM.state}/indexer
  echo "state: moved server.db and the indexer cursor to the VM"
else
  echo "state: kept the VM's server.db"
fi

install -m 644 etc/zkapi-indexer.service etc/zkapi-server.service /etc/systemd/system/
install -m 644 etc/Caddyfile /etc/caddy/Caddyfile
systemctl daemon-reload
systemctl enable --now zkapi-indexer
systemctl enable --now zkapi-server
systemctl enable caddy >/dev/null 2>&1 || true
systemctl reload caddy 2>/dev/null || systemctl restart caddy
sleep 3
systemctl --no-pager --lines=0 status zkapi-indexer zkapi-server caddy | grep -E "Loaded|Active" || true
echo "installed"
`;
}

// ------------------------------------------------------------------- bundle

function copyPrivate(from, to) {
    cpSync(from, to);
    chmodSync(to, 0o600);
}

/** Everything the VM needs, in a private temp directory. */
function writeBundle(dir, { publicUrl, host, aliases }) {
    const facts = deploymentFacts();
    const rpcUrl = resolveRpc(undefined);
    const indexerRpc = resolveIndexerRpc({}, rpcUrl);
    for (const sub of ["bin", "setup", "secrets", "state", "etc"])
        mkdirSync(join(dir, sub), { recursive: true, mode: 0o700 });
    for (const name of ["zkapi", "zkapi-indexerd"]) {
        const from = join(RELEASE, name);
        if (!existsSync(from)) fail(`${from} is missing; run make zkapi-build`);
        cpSync(from, join(dir, "bin", name));
    }
    cpSync(SETUP_DIR, join(dir, "setup", "v2-concession-dev"), { recursive: true });
    for (const [from, name] of [
        [P.stateSeed, "state.seed"],
        [P.clearSeed, "clear.seed"],
        [P.managementKey, "openrouter-management.key"],
    ]) {
        if (!existsSync(from)) fail(`${from} is missing`);
        copyPrivate(from, join(dir, "secrets", name));
    }
    const password = existsSync(P.testnetPassword);
    if (password) copyPrivate(P.testnetPassword, join(dir, "secrets", "testnet-password"));
    // The billing RPC may carry an API key (Alchemy): a credential, not a flag.
    writeFileSync(join(dir, "secrets", "billing-rpc.url"), rpcUrl, { mode: 0o600 });
    copyPrivate(P.trusted, join(dir, "state", "trusted.json"));
    for (const suffix of ["", "-wal", "-shm"]) {
        if (existsSync(`${P.serverDb}${suffix}`))
            copyPrivate(`${P.serverDb}${suffix}`, join(dir, "state", `server.db${suffix}`));
    }
    if (existsSync(P.indexerDir)) cpSync(P.indexerDir, join(dir, "state", "indexer"), { recursive: true });
    writeFileSync(join(dir, "etc", "zkapi-indexer.service"), indexerUnit({ ...facts, indexerRpc }));
    writeFileSync(join(dir, "etc", "zkapi-server.service"), serverUnit({ ...facts, password }));
    writeFileSync(join(dir, "etc", "Caddyfile"), caddyfile(host, aliases));
    writeFileSync(join(dir, "install.sh"), installScript(), { mode: 0o700 });
    return { rpcUrl, indexerRpc, publicUrl };
}

// ------------------------------------------------------------------ helpers

function sh(command, args, options = {}) {
    return new Promise((resolve) => {
        const child = spawn(command, args, { stdio: options.input ? ["pipe", "inherit", "inherit"] : "inherit" });
        if (options.input) options.input.pipe(child.stdin);
        child.on("close", (code) => resolve(code ?? 1));
    });
}

const SSH_OPTIONS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", "-o", "StrictHostKeyChecking=accept-new"];

async function sshCapture(target, script) {
    return run("ssh", [...SSH_OPTIONS, target, script], { capture: true });
}

/** Direct first; then through Tor (the client's real path), for networks that block the hostname. */
async function waitForHealth(url, seconds) {
    const deadline = Date.now() + seconds * 1000;
    while (Date.now() < deadline) {
        try {
            const response = await fetch(`${url}/health`, { signal: AbortSignal.timeout(8_000), redirect: "error" });
            if (response.ok) return `${response.status}`;
        } catch {
            // not yet, or blocked here
        }
        const tor = await getViaTor(`${url}/health`, 40_000);
        if (tor.ok)
            return `${tor.status} (through Tor: this network blocks the address directly, the client uses Tor anyway)`;
        await new Promise((resolve) => setTimeout(resolve, 5_000));
    }
    return "";
}

const NODE = process.execPath;
const node = (script, args) => sh(NODE, [join(REPO, "packages", "zkapi", "scripts", script), ...args]);

// ----------------------------------------------------------------- commands

async function resolveHost(args) {
    const target = sshTarget(args.host);
    let ip = target.host;
    if (!isIP(ip)) ip = (await lookup(target.host, { family: 4 })).address;
    const host = args.domain ? checkDomain(args.domain) : sslipHost(ip);
    return { target: String(args.host), ip, host, aliases: sslipAliases(host, ip), publicUrl: `https://${host}` };
}

async function deploy(args) {
    if (!args.host) fail("usage: make zkapi-cloud HOST=ubuntu@<vm ip> [DOMAIN=zkapi.example.org]");
    let where;
    try {
        where = await resolveHost(args);
    } catch (error) {
        fail(error.message);
    }
    const first = !existsSync(P.remote);
    console.log(`zkAPI operator → ${where.target} (${where.ip}), public URL ${where.publicUrl}`);
    console.log("  copies: the zkapi and zkapi-indexerd binaries, the dev proving setup, trusted.json,");
    console.log(
        "          the signing seeds, the OpenRouter management key, the billing RPC URL and the testnet password if set (over SSH, root 0600)",
    );
    if (!existsSync(P.testnetPassword))
        console.log(
            "  WARNING: no testnet password: anyone with the URL and faucet ETH can buy keys on our credit (make zkapi-password first)",
        );
    if (first)
        console.log(
            "          and, the first time, server.db and the indexer cursor (the local operator stops for good)",
        );
    console.log("  then:   this laptop runs only zkapi-clientd (rebuilt for the new URL); no tunnel needed");
    if (!args.yes && !(await ask("Continue?"))) fail("cancelled");

    // 1. The VM answers over SSH and has passwordless sudo.
    const probe = await sshCapture(
        where.target,
        'uname -m; . /etc/os-release; echo "$VERSION_ID"; sudo -n true && echo sudo-ok',
    );
    if (probe.code !== 0)
        fail(
            `ssh ${where.target} failed: ${probe.stderr.trim() || "no answer"} (key-based SSH login needed; check port 22)`,
        );
    if (!/x86_64/.test(probe.stdout) || !/sudo-ok/.test(probe.stdout))
        fail(`the VM must be x86_64 Ubuntu 24.04+ with passwordless sudo; it said:\n${probe.stdout}`);

    // 2. Local operator off (its state moves), profiles for the new URL.
    if (first) await node("operator.mjs", ["down"]);
    if ((await node("deploy.mjs", ["profiles", "--public-url", where.publicUrl])) !== 0) fail("profiles failed");

    // 3. Bundle → VM → install (secrets only in the private temp dir and the SSH stream).
    const dir = mkdtempSync(join(tmpdir(), "zkapi-cloud-"));
    try {
        const bundle = writeBundle(dir, where);
        console.log(`bundle:   indexer RPC ${redactUrl(bundle.indexerRpc)}, billing RPC ${redactUrl(bundle.rpcUrl)}`);
        const tar = spawn("tar", ["-C", dir, "-czf", "-", "."], { stdio: ["ignore", "pipe", "inherit"] });
        const code = await sh(
            "ssh",
            [
                ...SSH_OPTIONS,
                where.target,
                'set -e; d=$(mktemp -d); trap \'rm -rf "$d"\' EXIT; tar -xzf - -C "$d"; sudo bash "$d/install.sh"',
            ],
            { input: tar.stdout },
        );
        if (code !== 0)
            fail(
                "the VM install failed (see above); the local operator stays stopped: make zkapi-up starts it again after deleting operator/remote.json",
            );
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }

    // 4. Public HTTPS answers (Caddy fetches its certificate on first use).
    console.log(`waiting for ${where.publicUrl}/health (Caddy is getting its certificate)…`);
    const status = await waitForHealth(where.publicUrl, 180);
    if (!status)
        fail(
            `${where.publicUrl}/health does not answer: open ports 80 and 443 in the cloud firewall, then run this again`,
        );
    console.log(`operator: ${where.publicUrl}/health ${status}`);

    // 5. This laptop: client only, rebuilt and re-pinned for the new URL.
    writeFileSync(P.remote, `${JSON.stringify({ url: where.publicUrl, host: where.target }, null, 2)}\n`, {
        mode: 0o600,
    });
    mkdirSync(join(REPO, "packages", "zkapi", "deployments"), { recursive: true });
    writePublic(SHARED_PROFILE, readFileSync(P.clientdProfile, "utf8"));
    await node("operator.mjs", ["down"]);
    if ((await sh("bash", [join(REPO, "packages", "zkapi", "scripts", "build-client.sh")])) !== 0)
        fail("client build failed");
    if ((await node("deploy.mjs", ["repin"])) !== 0) fail("repin failed");
    await node("operator.mjs", ["up"]);
    console.log("");
    console.log(`done: the operator runs on ${where.target} at ${where.publicUrl}; this laptop runs only the client.`);
    console.log("      No tunnel is needed any more (stop cloudflared). Start Pi with: make demo");
    console.log(`      Others: commit ${SHARED_PROFILE.replace(`${REPO}/`, "")}; they run make zkapi-join.`);
}

async function status() {
    if (!existsSync(P.remote)) {
        console.log("the operator runs on this machine (no operator/remote.json); make zkapi-cloud HOST=… moves it");
        return;
    }
    const remote = JSON.parse(readFileSync(P.remote, "utf8"));
    console.log(`remote operator ${remote.url}${remote.host ? ` (${remote.host})` : ""}`);
    if (remote.host) {
        const result = await sshCapture(
            remote.host,
            "systemctl is-active zkapi-indexer zkapi-server caddy | paste -sd' '",
        );
        console.log(
            `services: ${result.code === 0 ? result.stdout.trim() : `ssh failed: ${result.stderr.trim()}`} (indexer, server, caddy)`,
        );
    }
    console.log(`/health: ${(await waitForHealth(remote.url, 5)) || "unreachable"}`);
}

async function files(args) {
    if (!args.out) fail("usage: cloud.mjs files --host … [--domain …] --out DIR");
    const where = await resolveHost(args);
    mkdirSync(args.out, { recursive: true, mode: 0o700 });
    writeFileSync(join(args.out, "Caddyfile"), caddyfile(where.host, where.aliases));
    const facts = deploymentFacts();
    const indexerRpc = resolveIndexerRpc({}, resolveRpc(undefined));
    writeFileSync(join(args.out, "zkapi-indexer.service"), indexerUnit({ ...facts, indexerRpc }));
    writeFileSync(
        join(args.out, "zkapi-server.service"),
        serverUnit({ ...facts, password: existsSync(P.testnetPassword) }),
    );
    writeFileSync(join(args.out, "install.sh"), installScript(), { mode: 0o700 });
    console.log(`wrote the VM files for ${where.publicUrl} to ${args.out} (no secrets)`);
}

if (process.argv[1] === SELF) {
    const [command, ...rest] = process.argv.slice(2);
    const args = parseArgs(rest, { host: "value", domain: "value", yes: "bool", out: "value" });
    switch (command) {
        case "deploy":
            await deploy(args);
            break;
        case "status":
            await status();
            break;
        case "files":
            await files(args);
            break;
        default:
            console.error(
                "usage: cloud.mjs deploy --host user@ip [--domain name] [--yes] | status | files --host … --out DIR",
            );
            process.exit(2);
    }
}
