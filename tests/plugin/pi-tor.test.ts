/**
 * Pi's own traffic follows the same saved Tor preference as the wallet and the
 * sandbox. No network: routing installation and the resulting global hooks are
 * all that is asserted here (the SOCKS plumbing itself is covered in
 * packages/wallet/tests/shielded/tor-routing.test.ts).
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { configurePiTor } from "../../source/pi-tor.ts";
import {
    torRoutingEndpoint,
    uninstallDirectEgressTap,
    uninstallTorProcessRouting,
} from "../../source/packages/wallet/src/shielded/tor.ts";
import { saveTorPreference } from "../../source/packages/wallet/src/tor-preference.ts";

const nativeFetch = globalThis.fetch;
const dirs: string[] = [];

function tempEnv(): { dir: string; env: NodeJS.ProcessEnv } {
    const dir = mkdtempSync(join(tmpdir(), "pi-tor-"));
    dirs.push(dir);
    return { dir, env: { WALLET_DIR: dir } };
}

afterEach(() => {
    uninstallTorProcessRouting();
    uninstallDirectEgressTap();
    globalThis.fetch = nativeFetch;
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("Tor off leaves Pi's own fetch untouched", () => {
    const { env } = tempEnv();
    const lines: string[] = [];
    const { setting, plan } = configurePiTor(env, (line) => lines.push(line));
    assert.equal(setting.enabled, false);
    assert.equal(plan.enabled, false);
    assert.equal(globalThis.fetch, nativeFetch);
    assert.equal(torRoutingEndpoint(), undefined);
    assert.equal(env.SANDBOX_TOR_SOCKS_ENDPOINT, undefined);
    assert.deepEqual(lines, []);
});

test("saved /tor on routes Pi's LLM and Jev traffic through the same SOCKS proxy", () => {
    const { env } = tempEnv();
    saveTorPreference(true, env);
    const lines: string[] = [];
    const { setting, plan } = configurePiTor(env, (line) => lines.push(line));
    assert.equal(setting.source, "saved");
    assert.equal(plan.enabled, true);
    assert.equal(plan.socks, "127.0.0.1:9050");
    assert.equal(globalThis.fetch.name, "torFetch");
    assert.equal(torRoutingEndpoint(), "127.0.0.1:9050");
    assert.equal(env.WALLET_TOR, "1");
    assert.equal(env.SANDBOX_TOR_SOCKS_ENDPOINT, "tor://127.0.0.1:9050");
    assert.match(lines.join("\n"), /\[pi\] Tor:.*LLM provider and Jev.*127\.0\.0\.1:9050.*no direct fallback/);
});

test("an invalid saved Tor preference fails closed for Pi too", () => {
    const { dir, env } = tempEnv();
    writeFileSync(join(dir, "tor.json"), '{"version":1,"enabled":"no"}\n', { mode: 0o600 });
    const { setting, plan } = configurePiTor(env, () => {});
    assert.equal(setting.source, "invalid");
    assert.equal(plan.enabled, true);
    assert.equal(globalThis.fetch.name, "torFetch");
});

test("WALLET_TOR=1 with a custom proxy routes Pi through that proxy", () => {
    const { env } = tempEnv();
    env.WALLET_TOR = "1";
    env.WALLET_TOR_SOCKS = "127.0.0.1:19050";
    configurePiTor(env, () => {});
    assert.equal(torRoutingEndpoint(), "127.0.0.1:19050");
    assert.equal(env.SANDBOX_TOR_SOCKS_ENDPOINT, "tor://127.0.0.1:19050");
});

test("OpenRouter's OpenAI SDK picks up Pi's Tor fetch when no fetch is passed", async () => {
    const { env } = tempEnv();
    saveTorPreference(true, env);
    configurePiTor(env, () => {});
    const { default: OpenAI } = await import("openai");
    // Pi's pi-ai client does not pass `fetch`, so the SDK reads the live global.
    const client = new OpenAI({
        apiKey: "test",
        baseURL: "http://127.0.0.1:1/v1",
        dangerouslyAllowBrowser: true,
    });
    const sdkFetch = (client as unknown as { fetch: typeof fetch }).fetch;
    assert.equal(sdkFetch, globalThis.fetch);
    assert.equal(sdkFetch.name, "torFetch");
});
