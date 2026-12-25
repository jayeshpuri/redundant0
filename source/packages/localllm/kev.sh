#!/usr/bin/env bash
set -euo pipefail

revision=6b719c3c3f367295f6ef336f4f751cf5ff970abc # upstream kev-1.0
home="${KEV_HOME:-${LLM_HOME:-$HOME/.pi/llm}/kev-1.0}"
checkout="${KEV_CHECKOUT:-$home/checkout}"
model="${KEV_RUN:-jaredpalmer/kev-0.8b@v1.0}"
port="${KEV_PORT:-8009}"
device="${KEV_DEVICE:-auto}"

if [[ ! $port =~ ^[1-9][0-9]{0,4}$ ]] || (( port > 65535 )); then
    echo "KEV_PORT must be an integer from 1 to 65535" >&2
    exit 1
fi
case "$device" in
    auto)
        serve=(-m kev.serve)
        ;;
    cpu)
        # The pinned Kev release has no --device option. Override its
        # device selector and disable the automatic MLX backend on Macs.
        export KEV_BACKEND=torch
        serve=(-c 'import kev.serve as serve; serve.default_device = lambda: "cpu"; serve.main()')
        ;;
    *)
        echo "KEV_DEVICE must be auto or cpu with Kev 1.0" >&2
        exit 1
        ;;
esac
for tool in git uv; do
    if ! command -v "$tool" >/dev/null; then
        echo "Install $tool before running Kev." >&2
        exit 1
    fi
done

if [[ ! -d "$checkout/.git" ]]; then
    mkdir -p -- "$(dirname -- "$checkout")"
    git clone --depth 1 --branch kev-1.0 https://github.com/jaredpalmer/kev.git "$checkout"
fi
if [[ $(git -C "$checkout" rev-parse HEAD) != "$revision" ]]; then
    echo "Kev checkout is not at the pinned release. Set KEV_HOME to a fresh directory." >&2
    exit 1
fi

cd -- "$checkout"
echo "In the shell where you launch Pi, set:" >&2
echo "  export DECISION_HOOK_BASE_URL=http://127.0.0.1:$port/v1/systemone DECISION_HOOK_MODEL=kev-latest" >&2
if [[ -n ${KEV_API_KEY:-} ]]; then
    echo "  Set DECISION_HOOK_API_KEY to the same value as KEV_API_KEY." >&2
fi
exec uv run --locked --no-dev --extra serve python "${serve[@]}" \
    --run "$model" --host 127.0.0.1 --port "$port"
