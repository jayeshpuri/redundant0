#!/usr/bin/env bash
# Local chain for the signer: two native Anvil forks of Sepolia.
#   :8555  chain       (fork of Sepolia; the signer reads and sends here)
#   :8556  simulation  (fork of :8555; the signer only calls eth_call here)
# Separate ports from the public devnet (:8545) so both demos can coexist.
# Sepolia's Railgun contracts are on the fork, and the Anvil test accounts have free ETH.
#
# Usage: scripts/chain.sh up | fresh | down | restart | status | logs
#   fresh: start if down, restart only if stale (what demo-private.sh and the fork tests use)
#
# A fork reads untouched state from its upstream lazily. Public RPCs such as
# publicnode only serve recent blocks without a token, so a fork left running
# for about an hour (often less) starts failing with "Archive requests require
# a personal token". `up` detects that and tells you to `restart` (fresh fork,
# state reset) or to set SEPOLIA_UPSTREAM_RPC to an archive-capable RPC.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
STATE="${CHAIN_STATE_DIR:-$ROOT/.demo/private/chain}"
UPSTREAM="${SEPOLIA_UPSTREAM_RPC:-https://ethereum-sepolia-rpc.publicnode.com}"
CHAIN_ID=11155111
CHAIN_PORT="${SIGNER_CHAIN_PORT:-8555}"
SIM_PORT="${SIGNER_SIM_PORT:-8556}"
CHAIN_PID="$STATE/chain.pid"
SIM_PID="$STATE/sim.pid"
# Marker so callers (demo-private.sh) know when old fork state is gone.
FORK_STAMP="${FORK_STAMP:-$ROOT/.demo/fork-started-at}"

rpc_chain_id() { # port -> decimal chain id or empty
  local hex
  hex="$(curl -s -m 2 -X POST "http://127.0.0.1:$1" -H 'content-type: application/json' \
    -d '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' 2>/dev/null \
    | sed -n 's/.*"result"[[:space:]]*:[[:space:]]*"\(0x[0-9a-fA-F]*\)".*/\1/p')"
  if [ -n "$hex" ]; then printf '%d' "$hex"; fi
  return 0
}

running_pid() {
  [ -f "$1" ] || return 1
  local pid
  pid="$(cat "$1" 2>/dev/null || true)"
  [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null
}

start() { # name pidfile port fork-url
  mkdir -p "$STATE"
  echo "[chain] starting $1 on :$3..."
  anvil --port "$3" --fork-url "$4" --chain-id "$CHAIN_ID" >"$STATE/$1.log" 2>&1 &
  echo $! >"$2"
}

wait_for() { # port name
  for _ in $(seq 1 60); do
    [ "$(rpc_chain_id "$1")" = "$CHAIN_ID" ] && return 0
    sleep 1
  done
  echo "[chain] anvil on :$1 did not come up; see: $STATE/$2.log" >&2
  return 1
}

stop_legacy_containers() {
  command -v docker >/dev/null 2>&1 || return 0
  docker rm -f signer-anvil-chain signer-anvil-sim >/dev/null 2>&1 || true
}

require_port() { # port label
  local current
  current="$(rpc_chain_id "$1")"
  [ -z "$current" ] && return 0
  if [ "$current" != "$CHAIN_ID" ]; then
    echo "error: port $1 is serving chain $current, not the Sepolia fork ($CHAIN_ID)." >&2
    echo "Free the port or set SIGNER_CHAIN_PORT/SIGNER_SIM_PORT to unused ports." >&2
    exit 1
  fi
  echo "[chain] reusing $2 on :$1"
}

up() {
  command -v anvil >/dev/null || {
    echo "anvil (Foundry) is required for the private demo: brew install foundry" >&2
    exit 1
  }
  stop_legacy_containers

  require_port "$CHAIN_PORT" "the fork"
  if [ -z "$(rpc_chain_id "$CHAIN_PORT")" ]; then
    running_pid "$CHAIN_PID" || start chain "$CHAIN_PID" "$CHAIN_PORT" "$UPSTREAM"
    wait_for "$CHAIN_PORT" chain
  fi

  require_port "$SIM_PORT" "the simulation fork"
  if [ -z "$(rpc_chain_id "$SIM_PORT")" ]; then
    running_pid "$SIM_PID" ||
      start sim "$SIM_PID" "$SIM_PORT" "http://127.0.0.1:$CHAIN_PORT"
    wait_for "$SIM_PORT" sim
  fi

  echo "chain: http://127.0.0.1:$CHAIN_PORT  sim: http://127.0.0.1:$SIM_PORT  (Sepolia fork, chainId $CHAIN_ID)"
}

down() {
  local pidfile pid
  for pidfile in "$CHAIN_PID" "$SIM_PID"; do
    if running_pid "$pidfile"; then
      pid="$(cat "$pidfile")"
      kill "$pid" 2>/dev/null || true
      for _ in $(seq 1 20); do running_pid "$pidfile" || break; sleep 0.2; done
    fi
    rm -f "$pidfile"
  done
  stop_legacy_containers
  echo "stopped"
}

status() {
  local current
  for port in "$CHAIN_PORT" "$SIM_PORT"; do
    current="$(rpc_chain_id "$port")"
    if [ -n "$current" ]; then echo ":$port up (chain $current)"; else echo ":$port down"; fi
  done
}

fork_stale() { # port: true when the fork can no longer read upstream state
  local probe
  probe="0x$(od -An -N20 -tx1 /dev/urandom | tr -d ' \n')"
  curl -s -m 10 -X POST "http://127.0.0.1:$1" -H 'content-type: application/json' \
    -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"eth_getBalance\",\"params\":[\"$probe\",\"latest\"]}" \
    | grep -q 'Archive requests\|failed to get account'
}

restart_fork() {
  down >/dev/null
  up
  # Marker so callers (demo-private.sh) know old fork state is gone.
  mkdir -p "$(dirname "$FORK_STAMP")" && date +%s > "$FORK_STAMP"
}

case "${1:-up}" in
  fresh)
    # Start the fork if it is down, restart it only if it is stale.
    if [ -z "$(rpc_chain_id "$CHAIN_PORT")" ]; then
      restart_fork; echo "started a fresh Sepolia fork"
    elif fork_stale "$CHAIN_PORT"; then
      restart_fork; echo "the fork was stale; restarted it at the current Sepolia block (old fork state is gone)"
    else
      up
    fi
    ;;
  restart)
    restart_fork
    echo "restarted: fresh Sepolia fork at the current block (previous fork state is gone)"
    ;;
  up)
    up
    if fork_stale "$CHAIN_PORT"; then
      echo "warning: the fork on :$CHAIN_PORT can no longer read upstream state (its block is too old for $UPSTREAM)." >&2
      echo "         Run 'bash wallet/scripts/chain.sh restart' (resets fork state) or set SEPOLIA_UPSTREAM_RPC to an archive RPC." >&2
    fi
    ;;
  down) down ;;
  status)
    status
    if [ -n "$(rpc_chain_id "$CHAIN_PORT")" ] && fork_stale "$CHAIN_PORT"; then echo ":$CHAIN_PORT stale (run: chain.sh restart)"; fi
    ;;
  logs)
    tail -n 50 "$STATE/chain.log" "$STATE/sim.log" 2>/dev/null || true
    ;;
  *)
    echo "usage: $0 up|fresh|down|restart|status|logs" >&2
    exit 2
    ;;
esac
