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

# Give the shielded wallet's public 0x test funds on the local fork only.
# ETH always works (anvil_setBalance is local). USDC is minted through Circle
# USDC's masterMinter role (see mint_fork_usdc); skipped with a warning if not.
fund_demo_wallet() {
  local addr
  addr="$(npx tsx wallet/scripts/setup.ts status 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin).get("publicAddress") or "")' || true)"
  if [ -z "$addr" ]; then
    echo "[demo-private] public address unknown until the wallet is unlocked once; skipping funding"
    return 0
  fi
  local client
  client="$(cast rpc web3_clientVersion --rpc-url "$WALLET_SIGNER_RPC_URLS" 2>/dev/null || true)"
  case "$client" in
    *anvil*) ;;
    *) echo "[demo-private] refusing to fund: $WALLET_SIGNER_RPC_URLS is not Anvil"; return 0 ;;
  esac
  local balance
  balance="$(cast balance "$addr" --rpc-url "$WALLET_SIGNER_RPC_URLS" 2>/dev/null || echo 0)"
  if [ "${balance:-0}" = "0" ]; then
    cast rpc anvil_setBalance "$addr" 0x56BC75E2D63100000 --rpc-url "$WALLET_SIGNER_RPC_URLS" >/dev/null
    echo "[demo-private] funded $addr with 100 test ETH (shield it with: shield 0.1 ETH)"
  fi
  # 1,000 test USDC (6 decimals) via Circle USDC's own minter role on the fork.
  # Skip when the wallet already holds it: re-minting every run costs two
  # transactions and makes repeat demos feel slow.
  local usdc="0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238"
  local usdc_balance
  usdc_balance="$(cast call "$usdc" "balanceOf(address)(uint256)" "$addr" --rpc-url "$WALLET_SIGNER_RPC_URLS" 2>/dev/null | awk '{print $1}')"
  if [ "${usdc_balance:-0}" != "0" ]; then
    echo "[demo-private] wallet already holds ${usdc_balance} USDC base units; skipping mint"
    return 0
  fi
  if mint_fork_usdc "$addr" 1000000000; then
    echo "[demo-private] minted 1,000 test USDC to $addr"
  else
    echo "[demo-private] warning: could not mint test USDC on the fork; ETH still works"
  fi
}

# Circle USDC (FiatToken) has no storage slot anvil_dealERC20 can find, so act
# as its masterMinter on the local fork only: configure a minter and mint.
mint_fork_usdc() { # address amount(base units)
  local rpc="$WALLET_SIGNER_RPC_URLS" usdc="0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238" mm
  mm="$(cast call "$usdc" "masterMinter()(address)" --rpc-url "$rpc" 2>/dev/null)" || return 1
  cast rpc anvil_setBalance "$mm" 0xDE0B6B3A7640000 --rpc-url "$rpc" >/dev/null || return 1
  cast rpc anvil_impersonateAccount "$mm" --rpc-url "$rpc" >/dev/null || return 1
  cast send "$usdc" "configureMinter(address,uint256)" "$mm" 1000000000000000 --from "$mm" --unlocked --timeout 30 --rpc-url "$rpc" >/dev/null &&
    cast send "$usdc" "mint(address,uint256)" "$1" "$2" --from "$mm" --unlocked --timeout 30 --rpc-url "$rpc" >/dev/null
  local ok=$?
  cast rpc anvil_stopImpersonatingAccount "$mm" --rpc-url "$rpc" >/dev/null || true
  return $ok
}

start() {
  local t0
  t0="$(date +%s)"
  mark() { echo "[demo-private] $1: $(( $(date +%s) - t0 ))s"; }
  # Export egress settings before tor.sh so its exit check is logged too.
  export EGRESS_ENABLED=1
  export EGRESS_LOG_FILE="$DEMO/egress.jsonl"
  bash "$ROOT/wallet/scripts/tor.sh" up
  mark "tor ready"
  local stamp="$ROOT/.demo/fork-started-at"
  local before=""
  [ -f "$stamp" ] && before="$(cat "$stamp")"
  bash "$ROOT/wallet/scripts/chain.sh" fresh
  mark "chain ready"
  stop_processes
  # A new fork has none of the old notes, but the wallet keys are still valid.
  # Keep the wallet: archiving it forces a fresh Railgun quick-sync over Tor on
  # every fork restart (several silent minutes) and deletes the passphrase. The
  # next scan simply finds no notes on the new fork; shield again if needed.
  if [ -f "$stamp" ] && [ "$(cat "$stamp")" != "$before" ] && [ -d "$DEMO/signer" ]; then
    echo "[demo-private] new fork: reusing the shielded wallet; old notes are gone, shield again if needed"
  fi

  export WALLET_SIGNER_ENABLED=1
  export WALLET_SIGNER_DIR="$DEMO/signer"
  export WALLET_SIGNER_PASSPHRASE_FILE="$PASSFILE"
  export WALLET_SIGNER_CHAIN_ID=11155111
  export WALLET_SIGNER_RPC_URLS="http://127.0.0.1:${SIGNER_CHAIN_PORT:-8555}"
  # The public wallet tools in this demo talk to the same Sepolia fork as the
  # shielded signer, not the public devnet on :8545.
  export EVM_RPC_URL="$WALLET_SIGNER_RPC_URLS"
  # Simulate on the chain fork itself: the sim fork is copied from the chain
  # fork at startup and does not see later funding or shields.
  export WALLET_SIGNER_SIM_RPC=""
  # DEFAULT modes for local testing (both alternatives are DISABLED BY DEFAULT):
  # self-signing (WALLET_SIGNER_BROADCAST=waku for a Railgun broadcaster) and
  # the fake dev POI node below (WALLET_SIGNER_POI=real for public POI nodes).
  export WALLET_SIGNER_BROADCAST="${WALLET_SIGNER_BROADCAST:-public_wallet}"
  export WALLET_SIGNER_POI="${WALLET_SIGNER_POI:-dev}"
  export WALLET_SIGNER_POI_NODES="http://127.0.0.1:8547"
  export WALLET_SIGNER_TOR_MODE=system
  export WALLET_APPROVAL_MODE="${WALLET_APPROVAL_MODE:-auto}"
  export WALLET_SIGNER_DEMO=1
  export WALLET_SHIELDED_BACKEND="${WALLET_SHIELDED_BACKEND:-railgun}"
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
  mark "wallet ready"

  fund_demo_wallet
  mark "funding done"

  cat >"$DEMO/env.sh" <<EOF
export WALLET_SIGNER_ENABLED=1
export WALLET_SIGNER_DIR="$WALLET_SIGNER_DIR"
export WALLET_SIGNER_PASSPHRASE_FILE="$WALLET_SIGNER_PASSPHRASE_FILE"
export WALLET_SIGNER_CHAIN_ID="$WALLET_SIGNER_CHAIN_ID"
export WALLET_SIGNER_RPC_URLS="$WALLET_SIGNER_RPC_URLS"
export WALLET_SIGNER_SIM_RPC="$WALLET_SIGNER_SIM_RPC"
export WALLET_SIGNER_POI_NODES="$WALLET_SIGNER_POI_NODES"
export WALLET_SIGNER_BROADCAST="$WALLET_SIGNER_BROADCAST"
export WALLET_SIGNER_POI="$WALLET_SIGNER_POI"
export WALLET_SIGNER_TOR_MODE="$WALLET_SIGNER_TOR_MODE"
export WALLET_SHIELDED_BACKEND="$WALLET_SHIELDED_BACKEND"
export WALLET_APPROVAL_MODE="$WALLET_APPROVAL_MODE"
export WALLET_SIGNER_DEMO=1
export EVM_RPC_URL="$EVM_RPC_URL"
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
    "WALLET_SIGNER_BROADCAST": os.environ["WALLET_SIGNER_BROADCAST"],
    "WALLET_SIGNER_POI": os.environ["WALLET_SIGNER_POI"],
    "WALLET_SIGNER_TOR_MODE": os.environ["WALLET_SIGNER_TOR_MODE"],
    "WALLET_SHIELDED_BACKEND": os.environ["WALLET_SHIELDED_BACKEND"],
    "WALLET_APPROVAL_MODE": os.environ["WALLET_APPROVAL_MODE"],
    "WALLET_SIGNER_DEMO": "1",
    "EVM_RPC_URL": os.environ["EVM_RPC_URL"],
    "EVM_CHAIN_ID": os.environ["WALLET_SIGNER_CHAIN_ID"],
    "EGRESS_ENABLED": "1",
    "EGRESS_LOG_FILE": os.environ["EGRESS_LOG_FILE"],
})
path.write_text(json.dumps(data, indent=2) + "\n")
PYEOF
  mark "config ready"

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
