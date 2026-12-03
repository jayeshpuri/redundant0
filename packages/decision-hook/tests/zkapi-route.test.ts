/**
 * Decision Hook via zkAPI (DECISION_HOOK_VIA_ZKAPI=1): Jev requests go to the local
 * zkapi-clientd's /v1/decisions, never to OpenRouter, and no OpenRouter key
 * is looked up, asked for or sent. Offline: fetch is mocked, the clientd
 * profile is a temp file.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, test } from "node:test";

import {
    askDecisionHook,
    DecisionHookApiError,
    setDecisionHookEgressSink,
    type DecisionHookEgressRecord,
} from "../src/client.ts";
import { resolveApiKey } from "../src/auth.ts";
import { createState } from "../src/state.ts";
import { ZKAPI_LOCAL_CREDENTIAL, viaZkapi, zkapiDecisions } from "../src/zkapi-route.ts";

const home = mkdtempSync(join(tmpdir(), "decision-hook-zkapi-"));
const originalFetch = globalThis.fetch;
const saved = {
    via: process.env.DECISION_HOOK_VIA_ZKAPI,
    zkHome: process.env.ZKAPI_HOME,
    clientDir: process.env.ZKAPI_CLIENT_DIR,
};
const egress: DecisionHookEgressRecord[] = [];
const QUESTIONS = { safe: { type: "noul" as const, instructions: "x" } };

function writeProfile(profile: Record<string, unknown> | undefined): void {
    const dir = join(home, "client");
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    if (profile) writeFileSync(join(dir, "config.json"), JSON.stringify(profile));
}

beforeEach(() => {
    process.env.DECISION_HOOK_VIA_ZKAPI = "1";
    process.env.ZKAPI_HOME = home;
    delete process.env.ZKAPI_CLIENT_DIR;
    writeProfile({
        listen: "127.0.0.1:8787",
        relay_url: "tor://127.0.0.1:9050",
        require_api_key: false,
        api_key: "never-sent-unless-required",
    });
    egress.length = 0;
    setDecisionHookEgressSink((record) => egress.push(record));
});
afterEach(() => {
    globalThis.fetch = originalFetch;
    setDecisionHookEgressSink(undefined);
    for (const [key, value] of [
        ["DECISION_HOOK_VIA_ZKAPI", saved.via],
        ["ZKAPI_HOME", saved.zkHome],
        ["ZKAPI_CLIENT_DIR", saved.clientDir],
    ] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
});
after(() => rmSync(home, { recursive: true, force: true }));

test("DECISION_HOOK_VIA_ZKAPI turns the mode on; off by default", () => {
    assert.equal(viaZkapi({}), false);
    assert.equal(viaZkapi({ DECISION_HOOK_VIA_ZKAPI: "0" }), false);
    assert.equal(viaZkapi({ DECISION_HOOK_VIA_ZKAPI: "false" }), false);
    assert.equal(viaZkapi({ DECISION_HOOK_VIA_ZKAPI: "1" }), true);
});

test("Jev requests go to zkapi-clientd's /v1/decisions with the local credential", async () => {
    const calls: Array<{ url: string; auth: string | null; body: string }> = [];
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({
            url: String(url),
            auth: new Headers(init?.headers).get("authorization"),
            body: String(init?.body),
        });
        return new Response(
            JSON.stringify({ model: "typesafe/jev-1.13", answers: { safe: { type: "noul", noul: 0.8 } }, usage: {} }),
            { status: 200 },
        );
    }) as typeof fetch;
    const answers = await askDecisionHook({ tool: "read" }, QUESTIONS, ZKAPI_LOCAL_CREDENTIAL);
    assert.equal((answers.safe as { noul: number }).noul, 0.8);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, "http://127.0.0.1:8787/v1/decisions");
    assert.equal(calls[0]!.auth, `Bearer ${ZKAPI_LOCAL_CREDENTIAL}`);
    assert.match(calls[0]!.body, /"model":"typesafe\/jev-1\.13"/);
    assert.equal(egress.at(-1)?.dest, "zkapi/jev (Tor)");
});

test("a profile that requires a local key sends that key, only to loopback", () => {
    writeProfile({
        listen: "127.0.0.1:8787",
        relay_url: "tor://127.0.0.1:9050",
        require_api_key: true,
        api_key: "local-key",
    });
    assert.deepEqual(zkapiDecisions(), {
        ok: true,
        url: "http://127.0.0.1:8787/v1/decisions",
        credential: "local-key",
    });
    writeProfile({ listen: "10.0.0.5:8787", relay_url: "tor://127.0.0.1:9050" });
    const remote = zkapiDecisions();
    assert.equal(remote.ok, false);
    assert.match(remote.ok ? "" : remote.reason, /loopback/);
});

test("no profile or no Tor routing: the request fails closed and nothing is sent", async () => {
    let sent = 0;
    globalThis.fetch = (async () => {
        sent += 1;
        return new Response("{}", { status: 200 });
    }) as typeof fetch;
    writeProfile(undefined);
    await assert.rejects(
        () => askDecisionHook({}, QUESTIONS, ZKAPI_LOCAL_CREDENTIAL),
        (error: unknown) => error instanceof DecisionHookApiError && /no zkapi-clientd profile/.test(error.message),
    );
    writeProfile({ listen: "127.0.0.1:8787", relay_url: "" });
    await assert.rejects(() => askDecisionHook({}, QUESTIONS, ZKAPI_LOCAL_CREDENTIAL), /not on Tor routing/);
    assert.equal(sent, 0);
});

test("resolveApiKey never looks up, asks for or returns an OpenRouter key in zkAPI mode", async () => {
    let lookedUp = false;
    const notes: string[] = [];
    const ctx = {
        hasUI: true,
        modelRegistry: {
            getApiKeyForProvider: async () => {
                lookedUp = true;
                return "sk-or-v1-real-account-key";
            },
        },
        ui: {
            confirm: async () => {
                throw new Error("must not prompt");
            },
            input: async () => {
                throw new Error("must not prompt");
            },
            notify: (message: string) => notes.push(message),
        },
    } as never;
    const state = createState();
    state.apiKey = "sk-or-v1-real-account-key";
    assert.equal(await resolveApiKey(ctx, state), ZKAPI_LOCAL_CREDENTIAL);
    assert.equal(state.apiKey, ZKAPI_LOCAL_CREDENTIAL, "an OpenRouter key in state is replaced");
    assert.equal(lookedUp, false);

    writeProfile(undefined);
    assert.equal(await resolveApiKey(ctx, state), undefined);
    assert.equal(state.apiKey, undefined);
    assert.match(notes.at(-1) ?? "", /Decision Hook via zkAPI: no zkapi-clientd profile.*ask for approval/);
});
