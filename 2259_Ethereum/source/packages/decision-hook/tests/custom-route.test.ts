import assert from "node:assert/strict";
import { test } from "node:test";

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { resolveApiKey } from "../src/auth.ts";
import { askDecisionHook, setDecisionHookEgressSink, type DecisionHookEgressRecord } from "../src/client.ts";
import { createState } from "../src/state.ts";

const questions = { urgent: { type: "noul", instructions: "Is this urgent?" } } as const;

test("custom Decisions routes never use a cloud credential or fall back to the cloud", async (t) => {
    const vars = ["DECISION_HOOK_BASE_URL", "DECISION_HOOK_API_KEY", "DECISION_HOOK_VIA_ZKAPI"] as const;
    const saved = vars.map((name) => process.env[name]);
    const originalFetch = globalThis.fetch;
    t.after(() => {
        vars.forEach((name, i) => {
            const value = saved[i];
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        });
        globalThis.fetch = originalFetch;
        setDecisionHookEgressSink(undefined);
    });
    process.env.DECISION_HOOK_BASE_URL = "http://127.0.0.1:8009";
    process.env.DECISION_HOOK_VIA_ZKAPI = "1";
    delete process.env.DECISION_HOOK_API_KEY;

    const state = createState();
    state.apiKey = "cloud-key";
    const ctx = {
        get modelRegistry() {
            assert.fail("must not look up the OpenRouter key");
        },
    } as unknown as ExtensionContext;
    assert.notEqual(await resolveApiKey(ctx, state), "cloud-key");

    const audit: DecisionHookEgressRecord[] = [];
    const requests: { url: string; authorization: string | null }[] = [];
    const answers = { urgent: { type: "noul", noul: 0.1 } };
    setDecisionHookEgressSink((record) => audit.push(record));
    globalThis.fetch = async (input, init) => {
        requests.push({ url: String(input), authorization: new Headers(init?.headers).get("authorization") });
        assert.equal(init?.redirect, "error");
        assert.deepEqual(JSON.parse(String(init?.body)).questions, questions);
        return Response.json({ model: "kev-latest", answers });
    };
    assert.deepEqual(await askDecisionHook({}, questions, "cloud-key"), answers);
    assert.equal(audit[0]?.dest, "custom decisions (http://127.0.0.1:8009)");

    process.env.DECISION_HOOK_BASE_URL = "https://decisions.example/custom";
    process.env.DECISION_HOOK_API_KEY = "custom-key";
    await askDecisionHook({}, questions, "cloud-key");
    assert.deepEqual(requests, [
        { url: "http://127.0.0.1:8009/v1/systemone", authorization: null },
        { url: "https://decisions.example/custom", authorization: "Bearer custom-key" },
    ]);

    process.env.DECISION_HOOK_BASE_URL = "http://decisions.example/custom";
    await assert.rejects(() => askDecisionHook({}, questions, "cloud-key"), /requires HTTPS/);
    assert.equal(requests.length, 2, "an invalid custom URL sends nothing");

    process.env.DECISION_HOOK_BASE_URL = "http://127.0.0.1:8009/v1/systemone";
    let attempts = 0;
    globalThis.fetch = async (input) => {
        attempts++;
        assert.equal(String(input), process.env.DECISION_HOOK_BASE_URL);
        throw new Error("offline");
    };
    await assert.rejects(() => askDecisionHook({}, questions, "cloud-key"), /offline/);
    assert.equal(attempts, 1, "no cloud fallback after a local failure");
});
