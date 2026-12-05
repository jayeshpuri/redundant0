# Local TurboQuant llama.cpp for Pi

The llama.cpp server runs Pi's main model. For a local Decision Hook model,
see [Run Kev locally](#run-kev-locally).

Run from `source/`:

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
pi
# When finished: make kev-down
```

In Pi, run `/decision-hook endpoint http://127.0.0.1:8009` and
`/decision-hook model kev-latest`. `/decision-hook endpoint reset` restores the
startup route. To select Kev at startup instead, export
`DECISION_HOOK_BASE_URL=http://127.0.0.1:8009/v1/systemone` and
`DECISION_HOOK_MODEL=kev-latest` before launching Pi.

The wrapper pins Kev 1.0 and defaults to Kev-0.8B. Set `KEV_RUN` to a different
checkpoint (for example `jaredpalmer/kev-4b@v1.0`) or `KEV_DEVICE=cpu` to
override accelerator selection. `KEV_HOME` defaults to `~/.pi/llm/kev-1.0`
and contains the checkout and `server.log`. If you change `KEV_HOME` or
`KEV_PORT`, use the same settings for all lifecycle commands. For a foreground
server, run `bash packages/localllm/kev.sh` instead.

Kev binds to loopback and accepts unauthenticated requests by default. To
require authentication, set `KEV_API_KEY` at server start and set
`DECISION_HOOK_API_KEY` to the same value alongside `DECISION_HOOK_BASE_URL`
when launching Pi. No OpenRouter key
is used on this route. Decision Hook does not fall back to the cloud if Kev
is unavailable. Kev only changes the decision model; use `make llm-up` or a
self-hosted Pi provider to move the main model off the cloud too. Kev was
not part of the committed E2E evaluation.
