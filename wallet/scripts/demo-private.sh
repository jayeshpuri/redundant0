#!/usr/bin/env bash
# One-command private demo: Tor + Sepolia fork + fake POI + in-process shielded
# signer inside the wallet MCP server. No wallet UI; approval is Pi's modal Deny/Allow
# prompt, with /dev/tty as the fallback.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DEMO="$ROOT/.demo/private"
PIDFILE="$DEMO/pids"
PASSFILE="$DEMO/passphrase"
mkdir -p "$DEMO"
chmod 700 "$DEMO"

stop_processes() {
  if [ -f "$PIDFILE" ]; then
    while read -r pid; do
      [ -n "$pid" ] && kill "$pid" 2>/dev/null || true
    done < "$PIDFILE"
    rm -f "$PIDFILE"
  fi
}

stop() {
  stop_processes
  bash "$ROOT/wallet/scripts/tor.sh" down >/dev/null 2>&1 || true
  bash "$ROOT/wallet/scripts/chain.sh" down >/dev/null 2>&1 || true
  rm -f "$PASSFILE" "$DEMO/env.sh"
  if [ -f "$ROOT/.pi/mcp.json" ]; then
    ROOT="$ROOT" python3 - <<'PYEOF'
import json, os
from pathlib import Path
path = Path(os.environ["ROOT"]) / ".pi" / "mcp.json"
try:
    data = json.loads(path.read_text())
except Exception:
    raise SystemExit(0)
entry = data.get("mcpServers", {}).get("pi-wallet", {})
if entry.get("env", {}).get("WALLET_SIGNER_ENABLED") == "1":
    data["mcpServers"].pop("pi-wallet", None)
    path.write_text(json.dumps(data, indent=2) + "\n")
PYEOF
  fi
}

start() {
  bash "$ROOT/wallet/scripts/tor.sh" up
  bash "$ROOT/wallet/scripts/chain.sh" up
  stop_processes

  export WALLET_SIGNER_ENABLED=1
  export WALLET_SIGNER_DIR="$DEMO/signer"
  export WALLET_SIGNER_PASSPHRASE_FILE="$PASSFILE"
  export WALLET_SIGNER_CHAIN_ID=11155111
  export WALLET_SIGNER_RPC_URLS="http://127.0.0.1:${SIGNER_CHAIN_PORT:-8555}"
  export WALLET_SIGNER_SIM_RPC="http://127.0.0.1:${SIGNER_SIM_PORT:-8556}"
  export WALLET_SIGNER_POI_NODES="http://127.0.0.1:8547"
  export WALLET_SIGNER_TOR_MODE=system
  export WALLET_APPROVAL_MODE="${WALLET_APPROVAL_MODE:-auto}"
  export WALLET_SIGNER_DEMO=1
  export WALLET_SHIELDED_BACKEND="${WALLET_SHIELDED_BACKEND:-railgun}"
  export EGRESS_ENABLED=1
  export EGRESS_LOG_FILE="$DEMO/egress.jsonl"
  export ROOT
  export DEV_POI_PORT=8547

  if [ ! -f "$PASSFILE" ]; then
    if [ -f "$WALLET_SIGNER_DIR/signer.db" ]; then
      echo "error: $WALLET_SIGNER_DIR exists but $PASSFILE is missing." >&2
      echo "Restore the demo passphrase file, or run 'bash wallet/scripts/demo-private.sh stop' and remove $WALLET_SIGNER_DIR." >&2
      exit 1
    fi
    openssl rand -hex 16 >"$PASSFILE"
    chmod 600 "$PASSFILE"
  fi

  ( cd "$ROOT" && npx tsx wallet/scripts/dev-poi.ts ) >"$DEMO/poi.log" 2>&1 &
  echo $! >> "$PIDFILE"
  trap stop_processes EXIT

  if ! npx tsx wallet/scripts/setup.ts status 2>/dev/null | grep -q '"hasWallet": true'; then
    echo "[demo-private] creating the shielded demo wallet; save the recovery phrase it prints."
    npx tsx wallet/scripts/setup.ts create
  fi

  cat >"$DEMO/env.sh" <<EOF
export WALLET_SIGNER_ENABLED=1
export WALLET_SIGNER_DIR="$WALLET_SIGNER_DIR"
export WALLET_SIGNER_PASSPHRASE_FILE="$WALLET_SIGNER_PASSPHRASE_FILE"
export WALLET_SIGNER_CHAIN_ID="$WALLET_SIGNER_CHAIN_ID"
export WALLET_SIGNER_RPC_URLS="$WALLET_SIGNER_RPC_URLS"
export WALLET_SIGNER_SIM_RPC="$WALLET_SIGNER_SIM_RPC"
export WALLET_SIGNER_POI_NODES="$WALLET_SIGNER_POI_NODES"
export WALLET_SIGNER_TOR_MODE="$WALLET_SIGNER_TOR_MODE"
export WALLET_SHIELDED_BACKEND="$WALLET_SHIELDED_BACKEND"
export WALLET_APPROVAL_MODE="$WALLET_APPROVAL_MODE"
export WALLET_SIGNER_DEMO=1
export EVM_CHAIN_ID="$WALLET_SIGNER_CHAIN_ID"
export EGRESS_ENABLED="$EGRESS_ENABLED"
export EGRESS_LOG_FILE="$EGRESS_LOG_FILE"
EOF

  # Point the project MCP entry at the in-process shielded wallet. `.pi/mcp.json`
  # is gitignored; this only changes the current demo checkout.
  python3 - <<'PYEOF'
import json, os
from pathlib import Path
root = Path(os.environ["ROOT"])
path = root / ".pi" / "mcp.json"
path.parent.mkdir(parents=True, exist_ok=True)
data = json.loads(path.read_text()) if path.exists() else {"mcpServers": {}}
entry = data.setdefault("mcpServers", {}).setdefault("pi-wallet", {})
entry.setdefault("command", "node")
entry.setdefault("args", [str(root / "wallet" / "src" / "mcp" / "server.ts")])
env = entry.setdefault("env", {})
env.update({
    "WALLET_SIGNER_ENABLED": "1",
    "WALLET_SIGNER_DIR": os.environ["WALLET_SIGNER_DIR"],
    "WALLET_SIGNER_PASSPHRASE_FILE": os.environ["WALLET_SIGNER_PASSPHRASE_FILE"],
    "WALLET_SIGNER_CHAIN_ID": os.environ["WALLET_SIGNER_CHAIN_ID"],
    "WALLET_SIGNER_RPC_URLS": os.environ["WALLET_SIGNER_RPC_URLS"],
    "WALLET_SIGNER_SIM_RPC": os.environ["WALLET_SIGNER_SIM_RPC"],
    "WALLET_SIGNER_POI_NODES": os.environ["WALLET_SIGNER_POI_NODES"],
    "WALLET_SIGNER_TOR_MODE": os.environ["WALLET_SIGNER_TOR_MODE"],
    "WALLET_SHIELDED_BACKEND": os.environ["WALLET_SHIELDED_BACKEND"],
    "WALLET_APPROVAL_MODE": os.environ["WALLET_APPROVAL_MODE"],
    "WALLET_SIGNER_DEMO": "1",
    "EVM_CHAIN_ID": os.environ["WALLET_SIGNER_CHAIN_ID"],
    "EGRESS_ENABLED": "1",
    "EGRESS_LOG_FILE": os.environ["EGRESS_LOG_FILE"],
})
path.write_text(json.dumps(data, indent=2) + "\n")
PYEOF

  echo "[demo-private] Tor: $(bash "$ROOT/wallet/scripts/tor.sh" status 2>/dev/null | grep '^\[tor\]' | head -1)"
  echo "[demo-private] chain: $(bash "$ROOT/wallet/scripts/chain.sh" status | tr '\n' ' ')"
  echo "[demo-private] logs: $DEMO/poi.log"
  echo "[demo-private] stop: bash wallet/scripts/demo-private.sh stop"

  set -a
  . "$DEMO/env.sh"
  set +a
  PI_BIN="${PI:-pi}"
  MODEL_FLAG=""
  if [ -n "${TEST_MODEL:-}" ]; then MODEL_FLAG="--model $TEST_MODEL"; fi
  EXTRA="$(printf '%s %s' "${PI_FLAGS:-}" "$MODEL_FLAG" | xargs)"
  if command -v "$PI_BIN" >/dev/null 2>&1; then
    # shellcheck disable=SC2086
    "$PI_BIN" $EXTRA -e "$ROOT/index.ts"
  else
    echo "[demo-private] '$PI_BIN' not found; run: source $DEMO/env.sh && $PI_BIN $EXTRA -e $ROOT/index.ts"
  fi
}

case "${1:-start}" in
  start) start ;;
  stop) stop ;;
  status)
    [ -f "$DEMO/env.sh" ] && . "$DEMO/env.sh"
    npx tsx wallet/scripts/setup.ts status
    ;;
  *) echo "usage: $0 start|stop|status" >&2; exit 2 ;;
esac
