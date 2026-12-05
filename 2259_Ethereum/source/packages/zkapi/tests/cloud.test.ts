/**
 * Moving the operator to a cloud VM (cloud.mjs) and joining it from another
 * machine (join.mjs), offline: the generated VM files, input validation and
 * the client-only remote mode. Nothing here opens SSH or a network
 * connection beyond 127.0.0.1.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { loadConfig, remoteOperatorUrl } from "../src/config.ts";

const SCRIPTS = join(import.meta.dirname, "..", "scripts");
const OPERATOR = join(SCRIPTS, "operator.mjs");
const CLOUD = join(SCRIPTS, "cloud.mjs");

type Cloud = {
    sshTarget(raw: string): { user?: string; host: string };
    sslipHost(ip: string): string;
    checkDomain(domain: string): string;
    caddyfile(host: string, aliases?: string[]): string;
    sslipAliases(host: string, ip: string): string[];
    indexerUnit(facts: { vault: string; deployBlock: number; indexerRpc: string }): string;
    serverUnit(facts: { vault: string; requestChargeCap: string }): string;
    installScript(): string;
};
const cloud = (await import(CLOUD)) as Cloud;
const { operatorUrlOf } = (await import(join(SCRIPTS, "join.mjs"))) as { operatorUrlOf(profile: unknown): string };

const homes: string[] = [];
after(() => {
    for (const home of homes) rmSync(home, { recursive: true, force: true });
});
function tempHome(): string {
    const home = mkdtempSync(join(tmpdir(), "zkapi-cloud-"));
    homes.push(home);
    return home;
}

const VAULT = "0x4F711A7C11b451aBe17fC66Ba037DD5d9159d421";

test("ssh targets are validated: no options smuggled into ssh", () => {
    assert.deepEqual(cloud.sshTarget("ubuntu@203.0.113.7"), { user: "ubuntu", host: "203.0.113.7" });
    assert.deepEqual(cloud.sshTarget("vm.example.org"), { user: undefined, host: "vm.example.org" });
    for (const bad of ["-oProxyCommand=evil", "ubuntu@-oX", "a b@c", "ubuntu@host;rm", "", "ubuntu@host:22"]) {
        assert.throws(() => cloud.sshTarget(bad), /--host must look like/, bad);
    }
});

test("a public IPv4 address gets a free sslip.io hostname; private ones and bad domains are refused", () => {
    assert.equal(cloud.sslipHost("203.0.113.7"), "203-0-113-7.sslip.io");
    for (const bad of ["10.0.0.5", "192.168.1.2", "127.0.0.1", "172.20.0.1", "::1", "nope"])
        assert.throws(() => cloud.sslipHost(bad), bad);
    assert.equal(cloud.checkDomain("ZKAPI.Example.org"), "zkapi.example.org");
    for (const bad of ["localhost", "a..b", "x.y/z", "-a.com"]) assert.throws(() => cloud.checkDomain(bad), bad);
});

test("Caddy serves OA's routes on the hostname, 1 MB bodies, everything else 404", () => {
    const file = cloud.caddyfile("203-0-113-7.sslip.io");
    assert.match(file, /^203-0-113-7\.sslip\.io \{$/m);
    assert.match(file, /@server path \/health \/v1\/attestation \/v2\/\*/);
    assert.match(file, /handle @server \{\n\t\treverse_proxy 127\.0\.0\.1:3000/);
    assert.match(file, /handle \/v1\/tree\/\* \{\n\t\treverse_proxy 127\.0\.0\.1:3001/);
    assert.match(file, /handle \/indexer\/health \{\n\t\trewrite \* \/health/);
    assert.match(file, /max_size 1MB/);
    assert.match(file, /handle \{\n\t\trespond 404/);
});

test("a custom domain keeps the sslip.io name as an alias, so earlier clients keep working", () => {
    assert.deepEqual(cloud.sslipAliases("zkapi.example.org", "203.0.113.7"), ["203-0-113-7.sslip.io"]);
    assert.deepEqual(cloud.sslipAliases("203-0-113-7.sslip.io", "203.0.113.7"), []);
    assert.deepEqual(cloud.sslipAliases("zkapi.example.org", "10.0.0.5"), []);
    const file = cloud.caddyfile("zkapi.example.org", ["203-0-113-7.sslip.io"]);
    assert.match(file, /^zkapi\.example\.org, 203-0-113-7\.sslip\.io \{$/m);
});

test("the systemd units bind to loopback and never carry a secret", () => {
    const indexer = cloud.indexerUnit({
        vault: VAULT,
        deployBlock: 12242233,
        indexerRpc: "https://ethereum-sepolia-rpc.publicnode.com",
    });
    assert.match(indexer, /--listen 127\.0\.0\.1:3001 .*--contract-address 0x4F71.*--from-block 12242233/);
    assert.match(indexer, /^User=zkapi$/m);
    const server = cloud.serverUnit({ vault: VAULT, requestChargeCap: "1000000" });
    assert.match(server, /serverd --listen 127\.0\.0\.1:3000/);
    for (const name of ["state_seed", "clear_seed", "management_key", "billing_rpc"])
        assert.match(server, new RegExp(`LoadCredential=${name}:/etc/zkapi/`));
    // The shell reads the credentials into the environment; systemd needs $$ for a literal $.
    assert.match(
        server,
        /ExecStart=\/bin\/sh -c 'export ZKAPI_STATE_SEED="\$\$\(cat "\$\$CREDENTIALS_DIRECTORY\/state_seed"\)"/,
    );
    assert.doesNotMatch(server, /ExecStart=[^\n]*(?:--state-seed|--management-key|sk-or-)/);
    assert.doesNotMatch(server, /(?<!\$)\$(?!\$)\(cat/, "every $ in ExecStart is escaped");
});

test("the VM install script is valid bash, idempotent about state, and refuses other systems", () => {
    const dir = tempHome();
    writeFileSync(join(dir, "install.sh"), cloud.installScript());
    assert.equal(spawnSync("bash", ["-n", join(dir, "install.sh")]).status, 0);
    const script = cloud.installScript();
    assert.match(script, /uname -m\)" = x86_64/);
    assert.match(script, /Ubuntu 24\.04 or newer needed/);
    assert.match(script, /if \[ ! -f \/var\/lib\/zkapi\/server\.db \]/, "state moves on the first deploy only");
    assert.match(script, /install -m 600 -o root -g root "secrets\/\$f" "\/etc\/zkapi\/\$f"/);
});

test("cloud.mjs: no --host is refused before anything else happens", () => {
    const home = tempHome();
    const result = spawnSync(process.execPath, [CLOUD, "deploy"], {
        env: { ...process.env, ZKAPI_HOME: home, HOME: home },
        encoding: "utf8",
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /usage: make zkapi-cloud HOST=ubuntu@<vm ip>/);
    const status = spawnSync(process.execPath, [CLOUD, "status"], {
        env: { ...process.env, ZKAPI_HOME: home, HOME: home },
        encoding: "utf8",
    });
    assert.match(status.stdout, /the operator runs on this machine/);
});

test("join: only a deployed profile with a stable https operator URL is accepted", () => {
    const ok = { deployment_status: "deployed", protocol_server_url: "https://203-0-113-7.sslip.io/" };
    assert.equal(operatorUrlOf(ok), "https://203-0-113-7.sslip.io");
    assert.throws(() => operatorUrlOf({ ...ok, protocol_server_url: "http://x.example" }), /https/);
    assert.throws(() => operatorUrlOf({ ...ok, deployment_status: "draft" }), /deployed/);
    assert.throws(
        () => operatorUrlOf({ ...ok, protocol_server_url: "https://a-b-c.trycloudflare.com" }),
        /temporary tunnel.*make zkapi-cloud/,
    );
});

test("remote mode: operator.mjs runs only the client and reports the cloud operator", () => {
    const home = tempHome();
    mkdirSync(join(home, "operator"), { recursive: true });
    // An https URL nothing answers on (fails fast, stays on loopback).
    writeFileSync(
        join(home, "operator", "remote.json"),
        JSON.stringify({ url: "https://127.0.0.1:9", host: "ubuntu@203.0.113.7" }),
    );
    const env = { ...process.env, ZKAPI_HOME: home, HOME: home };
    const up = spawnSync(process.execPath, [OPERATOR, "up"], { env, encoding: "utf8" });
    assert.equal(up.status, 0, up.stderr);
    assert.match(up.stdout, /operator: https:\/\/127\.0\.0\.1:9 \/health unreachable/);
    assert.match(up.stdout, /clientd: +no client profile yet/);
    assert.doesNotMatch(up.stdout, /indexer|server: /, "no local operator in remote mode");
    const status = spawnSync(process.execPath, [OPERATOR, "status"], { env, encoding: "utf8" });
    assert.match(status.stdout, /operator +remote https:\/\/127\.0\.0\.1:9 \(ubuntu@203\.0\.113\.7\)/);
    assert.match(status.stdout, /indexer +\/health unreachable/);

    writeFileSync(join(home, "operator", "remote.json"), JSON.stringify({ url: "http://plain.example" }));
    const bad = spawnSync(process.execPath, [OPERATOR, "up"], { env, encoding: "utf8" });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /remote\.json is not \{"url": "https:\/\/…"\}/);
});

test("remote mode: Pi's /zkapi status checks the cloud operator", () => {
    const home = tempHome();
    assert.equal(remoteOperatorUrl(home), undefined);
    assert.equal(loadConfig({ ZKAPI_HOME: home }).serverUrl, "http://127.0.0.1:3000");
    mkdirSync(join(home, "operator"), { recursive: true });
    writeFileSync(join(home, "operator", "remote.json"), JSON.stringify({ url: "https://203-0-113-7.sslip.io/" }));
    const config = loadConfig({ ZKAPI_HOME: home });
    assert.equal(config.serverUrl, "https://203-0-113-7.sslip.io");
    assert.equal(config.indexerUrl, "https://203-0-113-7.sslip.io/indexer");
    writeFileSync(join(home, "operator", "remote.json"), JSON.stringify({ url: "http://203-0-113-7.sslip.io" }));
    assert.equal(remoteOperatorUrl(home), undefined, "plain http is ignored");
});

// ------------------------------------------------------------ testnet password

const DEPLOY = join(SCRIPTS, "deploy.mjs");

test("the testnet password is generated 0600, saved for our client, never printed unless asked", async () => {
    const { readFileSync, statSync } = await import("node:fs");
    const home = tempHome();
    const env = { ...process.env, ZKAPI_HOME: home, HOME: home };
    mkdirSync(join(home, "client"), { recursive: true });
    writeFileSync(join(home, "client", "config.json"), "{}");
    const first = spawnSync(process.execPath, [DEPLOY, "password"], { env, encoding: "utf8" });
    assert.equal(first.status, 0, first.stderr);
    const file = join(home, "operator", "testnet-password");
    const secret = readFileSync(file, "utf8");
    assert.match(secret, /^[A-Za-z0-9_-]{43}$/, "visible ASCII, 16–1024 characters, as serverd requires");
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(readFileSync(join(home, "client", "sepolia-password"), "utf8"), secret);
    assert.equal(statSync(join(home, "client", "sepolia-password")).mode & 0o777, 0o600);
    assert.match(first.stdout, /testnet password: created/);
    assert.ok(!first.stdout.includes(secret) && !first.stderr.includes(secret), "not printed");

    const again = spawnSync(process.execPath, [DEPLOY, "password"], { env, encoding: "utf8" });
    assert.match(again.stdout, /already set/);
    assert.equal(readFileSync(file, "utf8"), secret);

    const shown = spawnSync(process.execPath, [DEPLOY, "password", "--show"], { env, encoding: "utf8" });
    assert.equal(shown.stdout.trim(), secret, "--show is the only way to print it");

    const rotated = spawnSync(process.execPath, [DEPLOY, "password", "--rotate"], { env, encoding: "utf8" });
    assert.match(rotated.stdout, /rotated/);
    const next = readFileSync(file, "utf8");
    assert.notEqual(next, secret);
    assert.equal(readFileSync(join(home, "client", "sepolia-password"), "utf8"), next);
});

test("--show without a password says how to make one", () => {
    const home = tempHome();
    const result = spawnSync(process.execPath, [DEPLOY, "password", "--show"], {
        env: { ...process.env, ZKAPI_HOME: home, HOME: home },
        encoding: "utf8",
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /no testnet password yet; run: make zkapi-password/);
});

test("the cloud server unit loads the password as a credential only when there is one", () => {
    const off = cloud.serverUnit({ vault: VAULT, requestChargeCap: "1000000" });
    assert.doesNotMatch(off, /testnet/i);
    const on = (cloud.serverUnit as (facts: { vault: string; requestChargeCap: string; password: boolean }) => string)({
        vault: VAULT,
        requestChargeCap: "1000000",
        password: true,
    });
    assert.match(on, /^LoadCredential=testnet_password:\/etc\/zkapi\/testnet-password$/m);
    assert.match(on, /ZKAPI_TESTNET_PASSWORD="\$\$\(cat "\$\$CREDENTIALS_DIRECTORY\/testnet_password"\)"/);
    assert.match(
        cloud.installScript(),
        /if \[ -f secrets\/testnet-password \]; then install -m 600 -o root -g root secrets\/testnet-password \/etc\/zkapi\/testnet-password; else rm -f \/etc\/zkapi\/testnet-password; fi/,
    );
});

// ------------------------------------------------- make demo offers the join

const JOIN = join(SCRIPTS, "join.mjs");
type Decision = (state: {
    hasClient: boolean;
    hasProfile: boolean;
    isOperatorHere: boolean;
    declined: boolean;
    tty: boolean;
    force: boolean;
    never: boolean;
}) => string;
const { joinDecision } = (await import(JOIN)) as { joinDecision: Decision };

test("make demo's zkAPI offer: skip when set up, ask once in a terminal, otherwise a one-line hint", () => {
    const base = {
        hasClient: false,
        hasProfile: true,
        isOperatorHere: false,
        declined: false,
        tty: true,
        force: false,
        never: false,
    };
    assert.equal(joinDecision(base), "ask");
    assert.equal(joinDecision({ ...base, hasClient: true }), "skip", "already set up");
    assert.equal(joinDecision({ ...base, isOperatorHere: true }), "skip", "the operator's own machine");
    assert.equal(joinDecision({ ...base, hasProfile: false }), "skip", "no shared profile to join");
    assert.equal(joinDecision({ ...base, declined: true }), "hint", "said no before");
    assert.equal(joinDecision({ ...base, tty: false }), "hint", "no terminal to ask in");
    assert.equal(joinDecision({ ...base, never: true }), "hint", "ZKAPI_JOIN=0");
    assert.equal(joinDecision({ ...base, declined: true, tty: false, force: true }), "join", "ZKAPI_JOIN=1 wins");
    assert.equal(joinDecision({ ...base, hasClient: true, force: true }), "skip", "never re-joins a configured client");
});

test("join.mjs --ask without a terminal only prints the hint (no build, no prompt), and is silent when set up", () => {
    const home = tempHome();
    const env = { ...process.env, ZKAPI_HOME: home, HOME: home, ZKAPI_JOIN: "" };
    const fresh = spawnSync(process.execPath, [JOIN, "--ask"], {
        env,
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
    });
    assert.equal(fresh.status, 0, fresh.stderr);
    assert.match(fresh.stdout, /^zkAPI: not set up on this machine .*ZKAPI_JOIN=1 sets it up/m);
    assert.doesNotMatch(fresh.stdout, /building|Set up zkAPI now/);

    // A setup that stopped half-way (the operator was unreachable, so no
    // password was asked) left config.json behind: that is not "set up".
    mkdirSync(join(home, "client"), { recursive: true });
    writeFileSync(join(home, "client", "config.json"), "{}");
    const half = spawnSync(process.execPath, [JOIN, "--ask"], { env, encoding: "utf8" });
    assert.equal(half.status, 0);
    assert.match(half.stdout, /not set up on this machine/, "a half-finished setup is offered again");

    writeFileSync(join(home, "client-setup-complete"), "");
    const configured = spawnSync(process.execPath, [JOIN, "--ask"], { env, encoding: "utf8" });
    assert.equal(configured.status, 0);
    assert.equal(configured.stdout, "", "nothing to say when zkAPI is set up");
});

test("clientReady: config.json alone is a half-finished setup; the marker or a saved password finishes it", async () => {
    const { clientReady } = (await import(JOIN)) as { clientReady: (root: string, env?: NodeJS.ProcessEnv) => boolean };
    const home = tempHome();
    const clean: NodeJS.ProcessEnv = {};
    assert.equal(clientReady(home, clean), false, "nothing yet");
    mkdirSync(join(home, "client"), { recursive: true });
    writeFileSync(join(home, "client", "config.json"), "{}");
    assert.equal(clientReady(home, clean), false, "setup stopped before the password");
    assert.equal(clientReady(home, { OA_ZKAPI_TESTNET_PASSWORD: "from-env-123456" }), true, "env override");
    writeFileSync(join(home, "client", "sepolia-password"), "p".repeat(20));
    assert.equal(clientReady(home, clean), true, "password accepted and saved (older setups)");
    rmSync(join(home, "client", "sepolia-password"));
    writeFileSync(join(home, "client-setup-complete"), "");
    assert.equal(clientReady(home, clean), true, "make zkapi-client-config finished (password-less operators too)");
});
