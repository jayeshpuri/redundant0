import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const script = new URL("./llm.mjs", import.meta.url);

test("register merges Pi providers without editing the catalog cache or other entries", async () => {
    const dir = mkdtempSync(join(tmpdir(), "safesign-llm-"));
    const previous = process.env.PI_CODING_AGENT_DIR;
    try {
        process.env.PI_CODING_AGENT_DIR = dir;
        const other = { providers: { existing: { models: [{ id: "keep" }] } }, custom: { untouched: true } };
        writeFileSync(join(dir, "models.json"), JSON.stringify(other));
        writeFileSync(join(dir, "models-store.json"), "catalog untouched");
        const { register } = await import(`./llm.mjs?test=${Date.now()}`);
        register();
        register();
        const config = JSON.parse(readFileSync(join(dir, "models.json"), "utf8"));
        assert.deepEqual(config.providers.existing, other.providers.existing);
        assert.deepEqual(config.custom, other.custom);
        assert.equal(config.providers["llama-cpp-local"].api, "openai-completions");
        assert.equal(config.providers["llama-cpp-local"].models.length, 1);
        assert.equal(config.providers["llama-cpp-local"].models[0].reasoning, true);
        assert.equal(config.providers["llama-cpp-local"].baseUrl, "http://127.0.0.1:8080/v1");
        assert.equal(readFileSync(join(dir, "models-store.json"), "utf8"), "catalog untouched");
        assert.equal(statSync(join(dir, "models.json")).mode & 0o777, 0o600);
    } finally {
        if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
        else process.env.PI_CODING_AGENT_DIR = previous;
        rmSync(dir, { recursive: true, force: true });
    }
});

test("invalid Pi models config is not overwritten", async () => {
    const dir = mkdtempSync(join(tmpdir(), "safesign-llm-"));
    const previous = process.env.PI_CODING_AGENT_DIR;
    try {
        process.env.PI_CODING_AGENT_DIR = dir;
        writeFileSync(join(dir, "models.json"), "{bad json");
        const { register } = await import("./llm.mjs?invalid");
        assert.throws(() => register());
        assert.equal(readFileSync(join(dir, "models.json"), "utf8"), "{bad json");
    } finally {
        if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
        else process.env.PI_CODING_AGENT_DIR = previous;
        rmSync(dir, { recursive: true, force: true });
    }
});

test("invalid preset and port fail before touching disk", () => {
    const dir = mkdtempSync(join(tmpdir(), "safesign-llm-"));
    try {
        for (const env of [{ LLM_PRESET: "unknown" }, { LLM_PORT: "80" }, { LLM_PORT: "abc" }]) {
            const result = spawnSync(process.execPath, [new URL(script).pathname, "status"], {
                env: { ...process.env, LLM_HOME: join(dir, "state"), ...env },
                encoding: "utf8",
            });
            assert.notEqual(result.status, 0);
        }
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("readiness needs both a healthy server and the exact selected model", async () => {
    let healthy = false;
    let modelId = "other-model";
    const server = createServer((request, response) => {
        if (request.url === "/health") {
            response.writeHead(healthy ? 200 : 503).end();
        } else if (request.url === "/v1/models") {
            response
                .writeHead(200, { "content-type": "application/json" })
                .end(JSON.stringify({ data: [{ id: modelId }] }));
        } else {
            response.writeHead(404).end();
        }
    });
    await new Promise((resolveReady) => server.listen(0, "127.0.0.1", resolveReady));
    const previous = process.env.LLM_PORT;
    try {
        process.env.LLM_PORT = String(server.address().port);
        const { activeModel } = await import("./llm.mjs?readiness");
        assert.equal(await activeModel(), false);
        healthy = true;
        assert.equal(await activeModel(), false);
        modelId = "Qwen3.5-4B-Q4_K_M.gguf";
        assert.equal(await activeModel(), true);
    } finally {
        if (previous === undefined) delete process.env.LLM_PORT;
        else process.env.LLM_PORT = previous;
        await new Promise((resolveClosed) => server.close(resolveClosed));
    }
});
