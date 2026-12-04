#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import {
    closeSync,
    existsSync,
    mkdirSync,
    openSync,
    readFileSync,
    renameSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const fork = "https://github.com/TheTom/llama-cpp-turboquant.git";
// Pin builds so the flags and TurboQuant behavior do not silently change.
const revision = "f7c3638e83ff6ee2c8c1ccd7db642dbe2360eccf";
const presets = {
    small: {
        repo: "ggml-org/Qwen3.5-4B-GGUF",
        file: "Qwen3.5-4B-Q4_K_M.gguf",
        bytes: 3032091584,
        context: 8192,
        cpuMoe: 0,
    },
    original: {
        repo: "bartowski/Qwen_Qwen3.6-35B-A3B-GGUF",
        file: "Qwen_Qwen3.6-35B-A3B-Q4_K_M.gguf",
        bytes: 22285080192,
        context: 32768,
        cpuMoe: 41,
    },
};
const preset = process.env.LLM_PRESET || "small";
if (!Object.hasOwn(presets, preset)) throw new Error("LLM_PRESET must be small or original");
const model = presets[preset];
const port = Number(process.env.LLM_PORT || 8080);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("LLM_PORT must be 1024–65535");
const home = resolve(process.env.LLM_HOME || join(homedir(), ".pi", "llm"));
const checkout = join(home, "llama-cpp-turboquant");
const binary = join(checkout, "build-pi", "bin", "llama-server");
const modelPath = join(home, "models", model.file);
const pidFile = join(home, "server.pid");
const endpoint = `http://127.0.0.1:${port}`;
const modelId = model.file;

function run(command, args, cwd) {
    const result = spawnSync(command, args, { cwd, stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`${command} failed (${result.status ?? result.signal})`);
}

function pid() {
    try {
        const value = Number(readFileSync(pidFile, "utf8"));
        if (!Number.isSafeInteger(value) || value <= 0) return null;
        process.kill(value, 0);
        // Never kill an unrelated process after a PID is recycled.
        const args = readFileSync(`/proc/${value}/cmdline`, "utf8");
        return args.includes(binary) && args.includes(join(home, "models") + "/") ? value : null;
    } catch {
        return null;
    }
}

export async function activeModel() {
    try {
        const health = await fetch(`${endpoint}/health`, { signal: AbortSignal.timeout(1500) });
        if (!health.ok) return false;
        const response = await fetch(`${endpoint}/v1/models`, { signal: AbortSignal.timeout(1500) });
        if (!response.ok) return false;
        const data = await response.json();
        return Array.isArray(data.data) && data.data.some((entry) => entry.id === modelId);
    } catch {
        return false;
    }
}

function build() {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    if (!existsSync(join(checkout, ".git"))) {
        if (existsSync(checkout)) throw new Error(`${checkout} exists but is not a git checkout`);
        run("git", ["clone", "--filter=blob:none", fork, checkout]);
    }
    const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: checkout, encoding: "utf8" });
    if (head.status !== 0) throw new Error(`Cannot inspect ${checkout}`);
    if (head.stdout.trim() !== revision) {
        const dirty = spawnSync("git", ["status", "--porcelain"], { cwd: checkout, encoding: "utf8" });
        if (dirty.status !== 0 || dirty.stdout.trim())
            throw new Error(`${checkout} has local changes; refusing to overwrite`);
        run("git", ["fetch", "origin", revision], checkout);
        run("git", ["checkout", "--detach", revision], checkout);
    }
    // Only the localhost API is used. The optional embedded UI has its own
    // Node/npm build and can fail independently of a working CUDA toolchain.
    run(
        "cmake",
        [
            "-S",
            ".",
            "-B",
            "build-pi",
            "-DCMAKE_BUILD_TYPE=Release",
            "-DGGML_CUDA=ON",
            "-DLLAMA_BUILD_UI=OFF",
            "-DLLAMA_USE_PREBUILT_UI=OFF",
        ],
        checkout,
    );
    run("cmake", ["--build", "build-pi", "--config", "Release", "--target", "llama-server", "-j", "2"], checkout);
}

function download() {
    mkdirSync(dirname(modelPath), { recursive: true, mode: 0o700 });
    if (!existsSync(modelPath) || statSync(modelPath).size !== model.bytes) {
        run("hf", ["download", model.repo, model.file, "--local-dir", dirname(modelPath)]);
    }
    if (!existsSync(modelPath) || statSync(modelPath).size !== model.bytes) {
        throw new Error(`Model download is incomplete or not the expected size: ${modelPath}`);
    }
}

export function register() {
    const agentDir = resolve(process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"));
    const file = join(agentDir, "models.json");
    mkdirSync(agentDir, { recursive: true, mode: 0o700 });
    const config = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
    if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error(`Invalid ${file}`);
    if (
        config.providers !== undefined &&
        (!config.providers || typeof config.providers !== "object" || Array.isArray(config.providers))
    ) {
        throw new Error(`Invalid providers in ${file}`);
    }
    config.providers ??= {};
    config.providers["llama-cpp-local"] = {
        baseUrl: `${endpoint}/v1`,
        api: "openai-completions",
        apiKey: "none",
        models: [
            {
                id: modelId,
                name: `${preset === "small" ? "Qwen3.5 4B" : "Qwen3.6 35B A3B"} (TurboQuant local)`,
                reasoning: true,
                contextWindow: model.context,
                maxTokens: 4096,
            },
        ],
    };
    const temp = `${file}.${process.pid}.tmp`;
    const fd = openSync(temp, "wx", 0o600);
    try {
        writeFileSync(fd, `${JSON.stringify(config, null, 2)}\n`);
    } finally {
        closeSync(fd);
    }
    renameSync(temp, file);
    console.log(`Registered llama-cpp-local/${modelId} in ${file} (other providers preserved).`);
}

async function main() {
    const action = process.argv[2];
    if (action === "build") return build();
    if (action === "download") return download();
    if (action === "down") {
        const own = pid();
        if (!own) throw new Error("No managed llama-server is running; refusing to stop an unknown process");
        process.kill(own, "SIGTERM");
        rmSync(pidFile, { force: true });
        return console.log("Stopped local llama-server");
    }
    if (action === "status")
        return console.log((await activeModel()) ? `Ready: llama-cpp-local/${modelId} at ${endpoint}` : "Not ready");
    if (action !== "up") throw new Error("Usage: node llm.mjs build|download|up|down|status");
    if ((await activeModel()) && !pid())
        throw new Error(`Port ${port} serves this model but is not our managed process; refusing to register it`);
    if (!(await activeModel())) {
        if (pid())
            throw new Error(
                `Managed llama-server is starting or serving a different model; see ${join(home, "server.log")} or run make llm-down`,
            );
        if (existsSync(binary)) {
            const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: checkout, encoding: "utf8" });
            if (head.status !== 0 || head.stdout.trim() !== revision)
                throw new Error("Local fork revision differs; run make llm-build");
        } else build();
        download();
        const log = openSync(join(home, "server.log"), "a", 0o600);
        const child = spawn(
            binary,
            [
                "--model",
                modelPath,
                "--alias",
                modelId,
                "--host",
                "127.0.0.1",
                "--port",
                String(port),
                "--ctx-size",
                String(model.context),
                "--cache-type-k",
                "turbo2",
                "--cache-type-v",
                "turbo2",
                "--n-gpu-layers",
                "999",
                ...(model.cpuMoe ? ["--n-cpu-moe", String(model.cpuMoe)] : []),
                "--reasoning",
                "on",
                "--reasoning-format",
                "deepseek",
                "--reasoning-budget",
                "-1",
                "--parallel",
                "1",
                "--flash-attn",
                "on",
            ],
            { detached: true, stdio: ["ignore", log, log] },
        );
        closeSync(log);
        child.unref();
        writeFileSync(pidFile, `${child.pid}\n`, { mode: 0o600 });
        console.log(`Starting local llama-server; log: ${join(home, "server.log")}`);
        for (let i = 0; i < 120; i++) {
            if (await activeModel()) break;
            if (!pid()) throw new Error(`llama-server exited; see ${join(home, "server.log")}`);
            await new Promise((resolveWait) => setTimeout(resolveWait, 1000));
        }
    }
    if (!(await activeModel())) throw new Error(`llama-server did not become ready; see ${join(home, "server.log")}`);
    await register();
    console.log(`Select in Pi: /model llama-cpp-local/${modelId} (or pi --model llama-cpp-local/${modelId})`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch((error) => {
        console.error(`llm: ${error.message}`);
        process.exitCode = 1;
    });
}
