# Local models for safesign

llama.cpp runs Pi's main model and Kev runs the Decision Hook classifier.
You can replace either independently, or [run both locally](#run-both-models-locally).

## Run the main model locally

Run from `2259_Ethereum/source/`:

```sh
make llm-up              # build fork, download GGUF, start localhost server, register in Pi
make llm-status
make llm-down
```

`llm-up` requires `git`, CMake, a working CUDA compiler/toolkit, and the
[Hugging Face `hf` CLI](https://huggingface.co/docs/huggingface_hub/guides/cli)
on PATH. It checks out
[`TheTom/llama-cpp-turboquant`](https://github.com/TheTom/llama-cpp-turboquant)
at pinned commit `f7c3638e` and builds `llama-server` with `GGML_CUDA=ON`.
Both the npm and prebuilt embedded web-UI paths are disabled
(`LLAMA_BUILD_UI=OFF`, `LLAMA_USE_PREBUILT_UI=OFF`); Pi only needs the
localhost API. The build uses a separate `build-pi/` directory so stale
UI assets from an earlier build cannot be embedded.
The first build and model download take time. State, logs, binaries and GGUF
stay outside the repository under `~/.pi/llm/` (override with `LLM_HOME=…`).
`make llm-build` and `make llm-download` run those stages separately.

The default is `ggml-org/Qwen3.5-4B-GGUF` Q4_K_M (~3 GB), with an 8192-token
context, suitable for smaller machines. For the Qwen3.6-35B-A3B Q4_K_M
model, use `make llm-up LLM_PRESET=original`. **That GGUF is 22.3 GB**;
TurboQuant reduces *KV cache*, not model weights, so it needs considerably
more system RAM than an 11 GB laptop. The original recipe's `--n-cpu-moe 41`,
`--cache-type-k/v turbo2`, flash attention, GPU layers and reasoning flags
are passed to the server; the default context is capped at 32768 rather than
262144 to avoid excessive memory use. No Open WebUI or public listener is
started. Override the port with `LLM_PORT=8080` (same value for up/down/status).

Once the server responds with the expected model at `/v1/models`, `llm-up`
merges `llama-cpp-local` into Pi's `<agent-dir>/models.json` (by default
`~/.pi/agent/models.json`, or `PI_CODING_AGENT_DIR`). Other providers and
settings are preserved. It never edits Pi's `models-store.json` catalog cache
or changes your default model. In a running Pi session open `/model` to reload,
then choose `llama-cpp-local/<GGUF filename>`, or launch with
`pi --model llama-cpp-local/<GGUF filename>`. `make demo TEST_MODEL=llama-cpp-local/<GGUF filename>`
selects it for the demo. `llm-down` stops only the managed process; the Pi
entry remains, but requests require the server to be up. Inspect startup
errors in `~/.pi/llm/server.log`. Local inference has no cloud model fee,
 but running the rest of the demo may still use network services.

## Run Kev locally

[Kev](https://github.com/jaredpalmer/kev) is a decision model that can run on
your own machine. Install `git`, `uv`, and Python 3.12 or 3.13. From `source/`:

```sh
make kev-up       # starts in the background; first run downloads dependencies and weights
make kev-status   # wait until this reports ready before launching Pi
pi -e ./packages/decision-hook/src/index.ts
# When finished: make kev-down
```

In Pi, run `/decision-hook endpoint http://127.0.0.1:8009` and
`/decision-hook model kev-latest`. `/decision-hook endpoint reset` restores the
startup route. To select Kev at startup instead, export
`DECISION_HOOK_BASE_URL=http://127.0.0.1:8009/v1/systemone` and
`DECISION_HOOK_MODEL=kev-latest` before launching Pi.

The wrapper pins Kev 1.0 and defaults to Kev-0.8B. `KEV_DEVICE=auto` uses Kev's
normal accelerator selection; `KEV_DEVICE=cpu make kev-up` forces the PyTorch
CPU backend. Set `KEV_RUN` to select a larger checkpoint, such as
`jaredpalmer/kev-4b@v1.0`, if your machine has enough memory. If you already have
Python 3.12 and want `uv` to use it, run `UV_PYTHON=3.12 make kev-up`.
`KEV_HOME` defaults to `~/.pi/llm/kev-1.0` and contains the checkout and
`server.log`. Use the same `KEV_HOME` and `KEV_PORT` for start, status, and
stop. For a foreground server, run `bash packages/localllm/kev.sh`.

Kev binds to loopback and accepts unauthenticated requests by default. To
require authentication, set `KEV_API_KEY` at server start and set
`DECISION_HOOK_API_KEY` to the same value alongside `DECISION_HOOK_BASE_URL`
when launching Pi. This route does not use an OpenRouter key and does not
fall back to the cloud if Kev is unavailable.

## Run both models locally

From `2259_Ethereum/source/`, with Pi on your `PATH` and both sets of prerequisites installed:

```sh
make setup
make llm-up
KEV_DEVICE=cpu make kev-up  # leaves GPU memory for llama.cpp
make llm-status kev-status  # wait for both to report ready

export DECISION_HOOK_BASE_URL=http://127.0.0.1:8009/v1/systemone
export DECISION_HOOK_MODEL=kev-latest
pi --offline --no-session --no-mcp --no-tools --no-extensions \
  -e ./packages/decision-hook/src/index.ts \
  --model llama-cpp-local/Qwen3.5-4B-Q4_K_M.gguf
```

The last command is a conversation-only smoke setup. Ask a simple question,
then use `/decision-hook status` to confirm the route. To try the full wallet
demo with the same two model endpoints, leave the exports set and run:

```sh
make demo ZKAPI=0 TEST_MODEL=llama-cpp-local/Qwen3.5-4B-Q4_K_M.gguf
```

The demo still uses live Sepolia and other wallet network services. Local
inference does not make the wallet offline or turn off approval checks.
When finished, run `make kev-down llm-down`.

For an existing self-hosted main model, add a custom provider to Pi's
`models.json` with its `baseUrl`, API protocol, and model ID, then choose it
with `/model` or `--model`. For an existing Decisions API server, set
`DECISION_HOOK_BASE_URL` and `DECISION_HOOK_MODEL` independently. Non-loopback
decision endpoints require HTTPS.

## Privacy and performance trade-offs

With both endpoints on loopback, neither model sends prompts or decision
context to a hosted inference provider. The first setup still downloads
software and weights. Because both services use the same machine, GPU memory,
RAM, and compute are shared: running Kev on CPU frees GPU memory for the main
model, but checks can take longer. Longer contexts make input processing and
cache memory more expensive. The smaller local presets fit more machines,
but may complete fewer tasks or disagree with a larger hosted decision model.
In a local smoke check, Kev-0.8B marked a benign reply as harmful and Decision
Hook withheld it. Hosted inference trades sending model context off-device
for access to larger models and separate compute.
