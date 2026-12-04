import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
    applyTorPreferenceToProcess,
    saveTorPreference,
    torPreferenceFile,
    torSetting,
} from "../../src/tor-preference.ts";

test("saved Tor preference overrides launch defaults and configures the sandbox", () => {
    const dir = mkdtempSync(join(tmpdir(), "tor-preference-"));
    try {
        const env: NodeJS.ProcessEnv = {
            WALLET_DIR: dir,
            WALLET_TOR: "0",
            WALLET_TOR_SOCKS: "127.0.0.1:19050",
        };
        assert.equal(torSetting(env).enabled, false);
        assert.equal(torSetting(env).source, "environment");

        const file = saveTorPreference(true, env);
        assert.equal(file, join(dir, "tor.json"));
        assert.equal(JSON.parse(readFileSync(file, "utf8")).enabled, true);
        if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);

        const applied = applyTorPreferenceToProcess(env);
        assert.equal(applied.source, "saved");
        assert.equal(env.WALLET_TOR, "1");
        assert.equal(env.SANDBOX_TOR_SOCKS_ENDPOINT, "tor://127.0.0.1:19050");

        saveTorPreference(false, env);
        applyTorPreferenceToProcess(env);
        assert.equal(env.WALLET_TOR, "0");
        assert.equal(env.SANDBOX_TOR_SOCKS_ENDPOINT, undefined);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("invalid Tor preference fails closed to enabled", () => {
    const dir = mkdtempSync(join(tmpdir(), "tor-preference-invalid-"));
    try {
        const env: NodeJS.ProcessEnv = { WALLET_DIR: dir, WALLET_TOR: "0" };
        const file = torPreferenceFile(env);
        writeFileSync(file, '{"version":1,"enabled":"no"}\n', { mode: 0o600 });
        const setting = torSetting(env);
        assert.equal(setting.enabled, true);
        assert.equal(setting.source, "invalid");
        assert.match(setting.error ?? "", /not a valid Tor preference/);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
