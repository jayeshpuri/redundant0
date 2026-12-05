#!/usr/bin/env node
// Use our cloud zkAPI operator from another machine: one command, then make demo.
//
//   make zkapi-join          (node packages/zkapi/scripts/join.mjs)
//
// Needs: Node 22.18+, Go 1.25+, Rust (cargo), and Tor on 127.0.0.1:9050
// (IsolateSOCKSAuth, the default). Uses the committed public profile
// packages/zkapi/deployments/sepolia-pi.json (contract addresses, the operator URL,
// a public RPC: no secrets), then:
//   1. writes $ZKAPI_HOME/deployment-public.json and operator/remote.json
//      (this machine runs only zkapi-clientd; the operator is in the cloud)
//   2. builds our patched zkapi-clientd and zkapi-walletd (build-client.sh)
//   3. sets up your own zkAPI wallet (interactive, once) with Tor routing
//   4. starts zkapi-clientd serve and prints its funding address
// Your note is yours: fund it (Sepolia ETH), then make demo. The operator
// requires a shared password (make zkapi-password on its side): its owner
// gives it to you privately, and the wallet setup asks for it. A changed
// password: zkapi-clientd --config-dir ~/.pi/wallet/zkapi/client config →
// "Set Sepolia password".

import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { REPO, ask, clientReady, fail, parseArgs, paths, which, writePublic } from "./lib.mjs";

export { clientReady };

const P = paths();
const SELF = fileURLToPath(import.meta.url);
export const SHARED_PROFILE = join(REPO, "packages", "zkapi", "deployments", "sepolia-pi.json");
export const MODELS_EXAMPLE = join(REPO, "packages", "zkapi", "models.example.txt");
/** Written when the user says no to make demo's offer, so it does not ask on every run. */
export const DECLINED_MARKER = join(P.root, "join-declined");

/**
 * What `make demo` (join.mjs --ask) does about zkAPI on this machine:
 *   skip  nothing to offer (set up already, the operator runs here, no shared profile)
 *   hint  not set up and not asking (declined before, ZKAPI_JOIN=0, no terminal): one line
 *   ask   offer it (y/N)
 *   join  set it up without asking (ZKAPI_JOIN=1)
 */
export function joinDecision({ hasClient, hasProfile, isOperatorHere, declined, tty, force, never }) {
    if (hasClient || isOperatorHere || !hasProfile) return "skip";
    if (force) return "join";
    if (never || declined || !tty) return "hint";
    return "ask";
}

/** The operator URL in a public clientd profile, checked. */
export function operatorUrlOf(profile) {
    const url = profile?.protocol_server_url;
    if (
        profile?.deployment_status !== "deployed" ||
        typeof url !== "string" ||
        !/^https:\/\/[a-z0-9.-]+(\/|$)/i.test(url)
    ) {
        throw new Error("the shared profile is not a deployed zkAPI profile with an https:// operator URL");
    }
    if (/trycloudflare\.com/i.test(url)) {
        throw new Error(
            `the shared profile names a temporary tunnel (${url}); the operator owner must run make zkapi-cloud first`,
        );
    }
    return url.replace(/\/+$/, "");
}

function torListening(port = 9050) {
    return new Promise((resolve) => {
        const socket = createConnection({ host: "127.0.0.1", port, timeout: 2_000 }, () => {
            socket.end();
            resolve(true);
        });
        socket.on("error", () => resolve(false));
        socket.on("timeout", () => {
            socket.destroy();
            resolve(false);
        });
    });
}

function sh(command, args, env = process.env) {
    return new Promise((resolve) => {
        const child = spawn(command, args, { stdio: "inherit", env });
        child.on("close", (code) => resolve(code ?? 1));
        child.on("error", () => resolve(1));
    });
}

async function join_({ fromDemo = false } = {}) {
    // 0. Tools.
    const missing = [
        ["go", "Go 1.25+ (https://go.dev/dl/)"],
        ["cargo", "Rust (https://rustup.rs)"],
    ].filter(([bin]) => !which(bin));
    if (missing.length) fail(`missing: ${missing.map(([, what]) => what).join(", ")}`);
    if (!(await torListening()))
        fail(
            "Tor is not listening on 127.0.0.1:9050 " +
                "(Ubuntu: sudo apt install tor && sudo systemctl enable --now tor; " +
                "macOS: brew install tor && brew services start tor)",
        );
    if (!existsSync(SHARED_PROFILE))
        fail(`${SHARED_PROFILE} is missing: the operator owner commits it after make zkapi-cloud`);
    const profileText = readFileSync(SHARED_PROFILE, "utf8");
    let url;
    try {
        url = operatorUrlOf(JSON.parse(profileText));
    } catch (error) {
        fail(error.message);
    }
    console.log(`operator: ${url}`);

    // 1. Profile and remote mode.
    mkdirSync(P.root, { recursive: true, mode: 0o700 });
    mkdirSync(P.operator, { recursive: true, mode: 0o700 });
    writePublic(P.clientdProfile, profileText);
    writeFileSync(P.remote, `${JSON.stringify({ url }, null, 2)}\n`, { mode: 0o600 });
    const models = join(P.root, "models.txt");
    if (!existsSync(models) && existsSync(MODELS_EXAMPLE)) copyFileSync(MODELS_EXAMPLE, models);

    // 2. Client build (the first walletd build takes several minutes).
    const env = { ...process.env, ZKAPI_HOME: P.root };
    if ((await sh("bash", [join(REPO, "packages", "zkapi", "scripts", "build-client.sh")], env)) !== 0)
        fail("the client build failed (see above)");
    if ((await sh(process.execPath, [join(REPO, "packages", "zkapi", "scripts", "deploy.mjs"), "repin"], env)) !== 0)
        fail("repin failed");

    // 3. Your wallet (once; interactive). Also resumes a setup that stopped
    // before the password was accepted (config.json written, no password).
    if (!clientReady(P.root)) {
        if (existsSync(join(P.client, "config.json")))
            console.log("\nzkAPI: an earlier wallet setup did not finish; resuming it.");
        console.log("\nSetting up your own zkAPI wallet (zkapi-clientd config --setup). Answer its questions.");
        console.log("When it asks for the Sepolia password, enter the one the operator's owner gave you.");
        // The setup regenerates the local API credentials: a daemon still
        // running from an earlier config would keep the port occupied with
        // credentials the new config cannot authenticate. Stop it first;
        // step 4 starts a fresh one.
        await sh(process.execPath, [join(REPO, "packages", "zkapi", "scripts", "operator.mjs"), "clientd-stop"], env);
        if (
            (await sh(
                "make",
                ["--no-print-directory", "-C", REPO, "zkapi-client-config", `ZKAPI_HOME=${P.root}`],
                env,
            )) !== 0
        )
            fail(
                "the wallet setup failed (see above); run make zkapi-join again.\n" +
                    "  'could not verify Sepolia access' means the operator was not reached: clientd goes through\n" +
                    "  Tor (127.0.0.1:9050), so check Tor is running (Linux: systemctl status tor; macOS:\n" +
                    "  brew services list). Networks that intercept TLS (a firewall re-signing certificates)\n" +
                    "  work only through Tor.",
            );
    }

    // 4. Serve.
    await sh(process.execPath, [join(REPO, "packages", "zkapi", "scripts", "operator.mjs"), "up"], env);
    if (fromDemo) {
        console.log(`
zkAPI is set up against ${url}. Continuing make demo. In Pi:
  /zkapi fund 0.005   fund your private note (once; serve deposits it in a few minutes)
  /login → zkAPI      then chat; /zkapi status shows the balance`);
        return;
    }
    console.log(`
done: this machine uses the zkAPI operator at ${url}.
Next:
  1. Fund your private note with Sepolia test ETH (0.005 is plenty):
     make demo, then in Pi: /zkapi fund 0.005          (private, from your Railgun balance)
                       or:  /zkapi fund 0.005 --public  (from your Pi wallet's 0x; links it)
     serve deposits it into the note (a few minutes; see /zkapi status).
  2. In Pi: /login → zkAPI (or /zkapi use), and chat.`);
}

/** make demo: offer to set up zkAPI once, when it is not set up yet. Never fails the demo. */
async function offer(args) {
    const decision = joinDecision({
        hasClient: clientReady(P.root),
        hasProfile: existsSync(SHARED_PROFILE),
        isOperatorHere: existsSync(P.trusted),
        declined: existsSync(DECLINED_MARKER),
        tty: Boolean(process.stdin.isTTY && process.stdout.isTTY),
        force: process.env.ZKAPI_JOIN === "1" || args.yes,
        never: process.env.ZKAPI_JOIN === "0",
    });
    if (decision === "skip") return;
    if (decision === "hint") {
        console.log(
            "zkAPI: not set up on this machine (private paid AI). make demo ZKAPI_JOIN=1 sets it up; ZKAPI=0 hides this.",
        );
        return;
    }
    if (decision === "ask") {
        console.log("\nzkAPI: private, unlinkable paid AI calls through our operator. Setting it up builds the client");
        console.log("(needs Go, Rust and Tor; the first build takes several minutes), creates your own zkAPI wallet,");
        console.log("and asks for the Sepolia password the operator's owner gave you.");
        if (!(await ask("Set up zkAPI now?"))) {
            mkdirSync(P.root, { recursive: true, mode: 0o700 });
            writeFileSync(DECLINED_MARKER, `${new Date().toISOString()}\n`, { mode: 0o600 });
            console.log(
                "zkAPI: skipped; not asking again. make demo ZKAPI_JOIN=1 (or make zkapi-join) sets it up later.",
            );
            return;
        }
    }
    await join_({ fromDemo: true });
}

if (process.argv[1] === SELF) {
    const args = parseArgs(process.argv.slice(2), { ask: "bool", yes: "bool" });
    if (args.ask) await offer(args);
    else await join_();
}
