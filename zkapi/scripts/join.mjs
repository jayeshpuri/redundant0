#!/usr/bin/env node
// Use our cloud zkAPI operator from another machine: one command, then make demo.
//
//   make zkapi-join          (node zkapi/scripts/join.mjs)
//
// Needs: Node 22.18+, Go 1.25+, Rust (cargo), and Tor on 127.0.0.1:9050
// (IsolateSOCKSAuth, the default). Uses the committed public profile
// zkapi/deployments/sepolia-pi.json (contract addresses, the operator URL,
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

import { REPO, fail, paths, which, writePublic } from "./lib.mjs";

const P = paths();
const SELF = fileURLToPath(import.meta.url);
export const SHARED_PROFILE = join(REPO, "zkapi", "deployments", "sepolia-pi.json");
export const MODELS_EXAMPLE = join(REPO, "zkapi", "models.example.txt");

/** The operator URL in a public clientd profile, checked. */
export function operatorUrlOf(profile) {
  const url = profile?.protocol_server_url;
  if (profile?.deployment_status !== "deployed" || typeof url !== "string" || !/^https:\/\/[a-z0-9.-]+(\/|$)/i.test(url)) {
    throw new Error("the shared profile is not a deployed zkAPI profile with an https:// operator URL");
  }
  if (/trycloudflare\.com/i.test(url)) {
    throw new Error(`the shared profile names a temporary tunnel (${url}); the operator owner must run make zkapi-cloud first`);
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

async function join_() {
  // 0. Tools.
  const missing = [["go", "Go 1.25+ (https://go.dev/dl/)"], ["cargo", "Rust (https://rustup.rs)"]].filter(([bin]) => !which(bin));
  if (missing.length) fail(`missing: ${missing.map(([, what]) => what).join(", ")}`);
  if (!(await torListening())) fail("Tor is not listening on 127.0.0.1:9050 (Ubuntu: sudo apt install tor && sudo systemctl enable --now tor)");
  if (!existsSync(SHARED_PROFILE)) fail(`${SHARED_PROFILE} is missing: the operator owner commits it after make zkapi-cloud`);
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
  if ((await sh("bash", [join(REPO, "zkapi", "scripts", "build-client.sh")], env)) !== 0) fail("the client build failed (see above)");
  if ((await sh(process.execPath, [join(REPO, "zkapi", "scripts", "deploy.mjs"), "repin"], env)) !== 0) fail("repin failed");

  // 3. Your wallet (once; interactive).
  if (!existsSync(join(P.client, "config.json"))) {
    console.log("\nSetting up your own zkAPI wallet (zkapi-clientd config --setup). Answer its questions.");
    console.log("When it asks for the Sepolia password, enter the one the operator's owner gave you.");
    if ((await sh("make", ["--no-print-directory", "-C", REPO, "zkapi-client-config", `ZKAPI_HOME=${P.root}`], env)) !== 0) fail("the wallet setup failed (see above); run make zkapi-join again");
  }

  // 4. Serve.
  await sh(process.execPath, [join(REPO, "zkapi", "scripts", "operator.mjs"), "up"], env);
  console.log(`
done: this machine uses the zkAPI operator at ${url}.
Next:
  1. Fund your private note with Sepolia test ETH (0.005 is plenty):
     make demo, then in Pi: /zkapi fund 0.005          (private, from your Railgun balance)
                       or:  /zkapi fund 0.005 --public  (from your Pi wallet's 0x; links it)
     serve deposits it into the note (a few minutes; see /zkapi status).
  2. In Pi: /login → zkAPI (or /zkapi use), and chat.`);
}

if (process.argv[1] === SELF) await join_();
