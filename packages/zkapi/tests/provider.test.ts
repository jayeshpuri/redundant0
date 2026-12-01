/**
 * Price-based budgeting and the zkAPI Pi provider, offline: a loopback fake
 * zkapi-clientd daemon, a fake Pi and a fake OpenAI-compatible streamer.
 */
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";

import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";

import { setZkapiEgressSink, type ZkapiEgressRecord } from "../src/audit-sink.ts";
import { SessionBudget, usd } from "../src/budget.ts";
import { loadConfig, parseModelPrices } from "../src/config.ts";
import { createZkapi } from "../src/index.ts";
import { delegationWorstCaseUsd, worstCaseUsd } from "../src/pricing.ts";
import { LOCAL_CREDENTIAL, PROVIDER_ID, providerModels, zkapiStream, type ProviderDeps } from "../src/provider.ts";
import {
    createPi,
    delegateCall,
    delegateResult,
    makeHome,
    profileFor,
    startDaemon,
    type FakeDaemon,
} from "./helpers.ts";

let daemon: FakeDaemon;
const homes: string[] = [];
const egress: ZkapiEgressRecord[] = [];

before(async () => {
    daemon = await startDaemon();
    setZkapiEgressSink((record) => egress.push(record));
});
after(async () => {
    setZkapiEgressSink(undefined);
    await daemon.close();
    for (const home of homes) rmSync(home, { recursive: true, force: true });
});
beforeEach(() => {
    daemon.mode = "ok";
    daemon.requests.length = 0;
    egress.length = 0;
});

/** cheap/model: 0.09 / 0.18 $/M; mid/model listed without prices (counted at its $1 cap). */
const MODELS_TXT =
    "# prices: input output (USD per million tokens)\ncheap/model   0.09 0.18   # default\nmid/model     # no price\nreason/model  0.25 2.00 R\n";

function setup(
    options: { models?: string | null; profile?: Record<string, unknown> | null; env?: Record<string, string> } = {},
) {
    const home = makeHome(options.profile === null ? undefined : (options.profile ?? profileFor(daemon.listen)));
    homes.push(home.root);
    if (options.models !== null) writeFileSync(join(home.root, "models.txt"), options.models ?? MODELS_TXT);
    const harness = createPi();
    const env = {
        HOME: home.root,
        ZKAPI_HOME: home.root,
        ZKAPI_SERVER_URL: "http://127.0.0.1:9",
        ZKAPI_INDEXER_URL: "http://127.0.0.1:9",
        ...options.env,
    };
    createZkapi(harness.pi as never, { env });
    return { ...harness, home, env };
}

async function startSession(options: Parameters<typeof setup>[0] = {}) {
    const harness = setup(options);
    await harness.emit("session_start", { type: "session_start", reason: "startup" });
    return harness;
}

function usage(total: number) {
    return {
        input: 100,
        output: 20,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 120,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total },
    };
}

function message(
    model: { id: string; api: string; provider: string },
    total: number,
    stopReason: "stop" | "error" = "stop",
): AssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "text", text: "zkapi ok" }],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: usage(total),
        stopReason,
        timestamp: Date.now(),
    } as AssistantMessage;
}

/** A streamer that answers like clientd would, or fails, without any network. */
function fakeStream(outcome: { cost?: number; error?: boolean; throws?: boolean }) {
    const calls: unknown[] = [];
    const fn = ((model: any, context: any, options: any) => {
        calls.push({ model, context, options });
        if (outcome.throws) throw new Error("boom");
        const out = createAssistantMessageEventStream();
        queueMicrotask(() => {
            if (outcome.error) out.push({ type: "error", reason: "error", error: message(model, 0, "error") });
            else out.push({ type: "done", reason: "stop", message: message(model, outcome.cost ?? 0) });
            out.end();
        });
        return out;
    }) as NonNullable<ProviderDeps["stream"]>;
    return { fn, calls };
}

function piModel(id: string) {
    return {
        id,
        name: id,
        api: "openai-completions",
        provider: PROVIDER_ID,
        baseUrl: `http://${daemon.listen}/v1`,
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128_000,
        maxTokens: 8_192,
    } as never;
}

const CONTEXT = { messages: [{ role: "user", content: "What is the worst case of quicksort?" }] } as never;

async function drain(stream: AsyncIterable<any>) {
    const events: any[] = [];
    for await (const event of stream) events.push(event);
    return events;
}

function providerDeps(
    s: ReturnType<typeof setup>,
    budget: SessionBudget,
    stream: NonNullable<ProviderDeps["stream"]>,
): ProviderDeps {
    return {
        config: () => loadConfig(s.env),
        budget,
        healthy: async () => daemon.mode !== "garbage",
        capFor: async (_profile, id) => (id === "mid/model" ? 1 : undefined),
        record: (entry) => egress.push(entry),
        changed: () => {},
        stream,
    };
}

// ------------------------------------------------------------------ pricing

describe("pricing", () => {
    test("models.txt price columns parse; lines without two prices are skipped", () => {
        const prices = parseModelPrices(MODELS_TXT + "bad/model 1\nx/y abc 1\ncheap/model 9 9\n");
        assert.deepEqual([...prices.keys()], ["cheap/model", "reason/model"]);
        assert.deepEqual(prices.get("cheap/model"), { inputPerM: 0.09, outputPerM: 0.18, reasoning: false });
        assert.equal(prices.get("reason/model")?.reasoning, true);
    });

    test("the worst case counts all input and the full output allowance, with a margin, never above the cap", () => {
        const price = { inputPerM: 0.09, outputPerM: 0.18, reasoning: false };
        assert.ok(Math.abs(worstCaseUsd(price, 3_000, 1_500) - ((3_000 * 0.09 + 1_500 * 0.18) / 1e6) * 1.25) < 1e-12);
        assert.equal(worstCaseUsd({ inputPerM: 100, outputPerM: 100, reasoning: false }, 1e6, 1e6, 1), 1, "capped");
        const delegation = delegationWorstCaseUsd(price, { task: "x".repeat(300), max_output_tokens: 512 }, 1);
        assert.ok(delegation > 0 && delegation < 0.001, `${delegation}`);
    });

    test("usd shows tiny amounts without rounding them to zero", () => {
        assert.equal(usd(0), "$0.00");
        assert.equal(usd(1.5), "$1.50");
        assert.equal(usd(0.0015), "$0.0015");
        assert.equal(usd(0.0000027), "$0.000003");
    });

    test("budget.adjust replaces a reservation with the real cost", () => {
        const budget = new SessionBudget(0.1);
        assert.ok(budget.charge("a", 0.05));
        budget.adjust("a", 0.000003);
        assert.equal(budget.snapshot().spentUsd, 0.000003);
        budget.adjust("a", 1);
        assert.equal(budget.snapshot().spentUsd, 0.000003, "only once per call");
    });
});

// ---------------------------------------------------- guard with real prices

describe("delegation budget with prices", () => {
    test("a $0.10 budget allows a cheap priced model (the cap of $0.20 alone would not fit twice)", async () => {
        const s = await startSession();
        await s.command("zkapi", "budget 0.10");
        for (let i = 0; i < 5; i += 1) {
            const call = delegateCall({
                task: "What is quicksort's worst case? 2-4 sentences.",
                max_output_tokens: 512,
            });
            assert.equal(await s.emit("tool_call", call), undefined, `call ${i + 1} allowed`);
            await s.emit("tool_result", delegateResult(call, { text: "O(n^2) …", usage: 120 }));
        }
        assert.match(s.status.get("zkapi") ?? "", /^zkAPI \$0\.00\d+\/\$0\.10$/);
        assert.match(egress.at(-1)?.detail ?? "", /^at most \$0\.000\d+, 120 tokens$/);
    });

    test("a model without a price is still counted at its cap, and the block says why", async () => {
        const s = await startSession();
        await s.command("zkapi", "budget 0.10");
        const blocked = await s.emit("tool_call", delegateCall({ task: "hi", model: "mid/model" }));
        assert.equal(blocked?.block, true);
        assert.match(
            blocked.reason,
            /mid\/model may cost up to \$1\.00 per call \(its cap: models\.txt has no price for it\)/,
        );
    });

    test("a priced call that cannot fit is blocked with its worst case, not the cap", async () => {
        const s = await startSession();
        await s.command("zkapi", "budget 0");
        const blocked = await s.emit("tool_call", delegateCall({ task: "hi", max_output_tokens: 32768 }));
        assert.equal(blocked?.block, true);
        assert.match(
            blocked.reason,
            /cheap\/model may cost at most \$0\.00\d+ for this call \(from its models\.txt price and max_output_tokens 32768\)/,
        );
    });
});

// ------------------------------------------------------------------ provider

describe("provider registration and login", () => {
    test("zkAPI registers as a provider with the priced models of models.txt", async () => {
        const s = setup();
        const provider = s.providers.get(PROVIDER_ID);
        assert.ok(provider, "registered");
        assert.equal(provider.api, "openai-completions");
        assert.equal(provider.baseUrl, `http://${daemon.listen}/v1`);
        assert.deepEqual(
            provider.models.map((m: any) => m.id),
            ["cheap/model", "mid/model", "reason/model"],
        );
        const cheap = provider.models[0];
        assert.deepEqual(cheap.cost, { input: 0.09, output: 0.18, cacheRead: 0, cacheWrite: 0 });
        assert.equal(cheap.compat.sendSessionAffinityHeaders, false, "no stable session ID across unlinkable keys");
        assert.equal(provider.models[2].reasoning, true);
        assert.match(provider.models[1].name, /no price/);
        assert.equal(provider.oauth.getApiKey({}), LOCAL_CREDENTIAL, "no key needed on loopback");
    });

    test("without models.txt it lists the profile's default model", () => {
        const models = providerModels({ ...loadConfig({ ZKAPI_HOME: "/nonexistent" }) }, "cheap/model");
        assert.deepEqual(
            models.map((m) => m.id),
            ["cheap/model"],
        );
    });

    test("login checks the daemon and saves a placeholder credential", async () => {
        const s = setup();
        const progress: string[] = [];
        const credentials = await s.providers
            .get(PROVIDER_ID)
            .oauth.login({ onProgress: (m: string) => progress.push(m) });
        assert.equal(credentials.access, LOCAL_CREDENTIAL);
        assert.ok(credentials.expires > Date.now() + 300 * 24 * 3600_000);
        assert.match(progress.at(-1) ?? "", /ready/);
    });

    test("login fails clearly without a profile, off Tor, or with serve down", async () => {
        await assert.rejects(
            setup({ profile: null }).providers.get(PROVIDER_ID).oauth.login({}),
            /no zkapi-clientd profile/,
        );
        await assert.rejects(
            setup({ profile: profileFor(daemon.listen, { relay_url: "" }) })
                .providers.get(PROVIDER_ID)
                .oauth.login({}),
            /not on Tor routing/,
        );
        await assert.rejects(
            setup({ profile: profileFor("127.0.0.1:9") })
                .providers.get(PROVIDER_ID)
                .oauth.login({}),
            /serve is not answering.*make zkapi-up/,
        );
    });
});

describe("switching to zkAPI", () => {
    test("a successful /login switches the session to the zkAPI default model", async () => {
        const s = await startSession();
        await s.providers.get(PROVIDER_ID).oauth.login({ onProgress: () => {} });
        for (let i = 0; i < 20 && !s.models.length; i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
        assert.deepEqual(
            s.models,
            [{ provider: PROVIDER_ID, id: "cheap/model" }],
            "clientd's default, which models.txt lists",
        );
        assert.match(s.notes.at(-1)?.message ?? "", /this session now uses zkapi\/cheap\/model/);
    });

    test("/zkapi use switches to the default or a named zkAPI model", async () => {
        const s = await startSession();
        await s.command("zkapi", "use");
        await s.command("zkapi", "use reason/model");
        assert.deepEqual(
            s.models.map((m) => m.id),
            ["cheap/model", "reason/model"],
        );
        await s.command("zkapi", "use big/model");
        assert.match(
            s.notes.at(-1)?.message ?? "",
            /big\/model is not a zkAPI model; use one of: cheap\/model, mid\/model, reason\/model/,
        );
        assert.equal(s.models.length, 2);
    });

    test("/zkapi use before /login says to log in", async () => {
        const s = await startSession();
        s.auth.loggedIn = false;
        await s.command("zkapi", "use");
        assert.match(s.notes.at(-1)?.message ?? "", /not logged in: run \/login and choose zkAPI/);
        assert.equal(s.models.length, 0);
    });

    test("login with serve down does not switch anything", async () => {
        const s = await startSession({ profile: profileFor("127.0.0.1:9") });
        await assert.rejects(s.providers.get(PROVIDER_ID).oauth.login({}));
        await new Promise((resolve) => setTimeout(resolve, 500));
        assert.equal(s.models.length, 0);
    });
});

describe("provider turns", () => {
    test("a turn runs through clientd and is charged its reported cost", async () => {
        const s = setup();
        const budget = new SessionBudget(0.1);
        const stream = fakeStream({ cost: 0.0000027 });
        const events = await drain(
            zkapiStream(providerDeps(s, budget, stream.fn))(piModel("cheap/model"), CONTEXT, {
                maxTokens: 512,
            } as never),
        );
        assert.equal(events.at(-1).type, "done");
        assert.equal(stream.calls.length, 1);
        assert.equal(budget.snapshot().spentUsd, 0.000003, "the reservation became the real cost");
        assert.equal(egress.at(-1)?.status, "ok");
        assert.match(egress.at(-1)?.detail ?? "", /120 tokens, \$0\.000003/);
    });

    test("a turn that does not fit the budget is refused before anything is sent", async () => {
        const s = setup();
        const budget = new SessionBudget(0);
        const stream = fakeStream({ cost: 0.001 });
        const events = await drain(
            zkapiStream(providerDeps(s, budget, stream.fn))(piModel("cheap/model"), CONTEXT, {} as never),
        );
        assert.equal(events.length, 1);
        assert.equal(events[0].type, "error");
        assert.match(
            events[0].error.errorMessage,
            /^zkAPI: this turn may cost up to \$0\.00\d+ and the session zkAPI budget has \$0\.00 of \$0\.00 left; raise it with \/zkapi budget/,
        );
        assert.equal(stream.calls.length, 0);
        assert.equal(egress.at(-1)?.status, "blocked");
    });

    test("models outside models.txt, a dead daemon or a missing profile are refused", async () => {
        const budget = new SessionBudget(1);
        const stream = fakeStream({ cost: 0 });
        const s = setup();
        let events = await drain(
            zkapiStream(providerDeps(s, budget, stream.fn))(piModel("big/model"), CONTEXT, {} as never),
        );
        assert.match(events[0].error.errorMessage, /big\/model is not in your allowed zkAPI models/);
        daemon.mode = "garbage";
        events = await drain(
            zkapiStream(providerDeps(s, budget, stream.fn))(piModel("cheap/model"), CONTEXT, {} as never),
        );
        assert.match(events[0].error.errorMessage, /serve is not answering/);
        daemon.mode = "ok";
        events = await drain(
            zkapiStream(providerDeps(setup({ profile: null }), budget, stream.fn))(
                piModel("cheap/model"),
                CONTEXT,
                {} as never,
            ),
        );
        assert.match(events[0].error.errorMessage, /no zkapi-clientd profile/);
        assert.equal(stream.calls.length, 0);
        assert.equal(budget.snapshot().spentUsd, 0);
    });

    test("an unpriced model reserves its cap; a failed turn keeps its reservation", async () => {
        const s = setup();
        const budget = new SessionBudget(2);
        const events = await drain(
            zkapiStream(providerDeps(s, budget, fakeStream({ error: true }).fn))(
                piModel("mid/model"),
                CONTEXT,
                {} as never,
            ),
        );
        assert.equal(events.at(-1).type, "error");
        assert.equal(budget.snapshot().spentUsd, 1, "may have been charged: stays spent");
        assert.equal(egress.at(-1)?.status, "error, may be charged");
    });

    test("a streamer that throws ends the turn with an error", async () => {
        const s = setup();
        const budget = new SessionBudget(1);
        const events = await drain(
            zkapiStream(providerDeps(s, budget, fakeStream({ throws: true }).fn))(
                piModel("cheap/model"),
                CONTEXT,
                {} as never,
            ),
        );
        assert.equal(events.at(-1).type, "error");
        assert.match(events.at(-1).error.errorMessage, /zkAPI: boom/);
    });
});
