#!/usr/bin/env bash
# Local chain for the signer: two Anvil forks of Sepolia, run with Docker.
#   :8545  chain       (fork of Sepolia; the signer reads and sends here)
#   :8546  simulation  (fork of :8545; the signer only calls eth_call here)
# Sepolia's Railgun contracts are on the fork, and the Anvil test accounts have free ETH.
#
# Usage: scripts/chain.sh up | fresh | down | restart | status | logs
#   fresh: start if down, restart only if stale (what demo-private.sh and the fork tests use)
#
# A fork reads untouched state from its upstream lazily. Public RPCs such as
# publicnode only serve recent blocks without a token, so a fork left running
# for a day or more starts failing with "Archive requests require a personal
# token". `up` detects that and tells you to `restart` (fresh fork, state reset)
# or to set SEPOLIA_UPSTREAM_RPC to an archive-capable RPC.
set -euo pipefail

IMAGE="${ANVIL_IMAGE:-ghcr.io/foundry-rs/foundry:stable}"
UPSTREAM="${SEPOLIA_UPSTREAM_RPC:-https://ethereum-sepolia-rpc.publicnode.com}"
CHAIN=signer-anvil-chain
FORK_STAMP="${FORK_STAMP:-$(cd "$(dirname "$0")/../.." && pwd)/.demo/fork-started-at}"
SIM=signer-anvil-sim

rpc_ready() {
  curl -s -m 2 -X POST "http://127.0.0.1:$1" -H 'content-type: application/json' \
    -d '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' | grep -q '"result"'
}

wait_for() {
  for _ in $(seq 1 60); do rpc_ready "$1" && return 0; sleep 1; done
  echo "anvil on :$1 did not come up; see: docker logs $2" >&2; exit 1
}

start() { # name port fork-url
  docker rm -f "$1" >/dev/null 2>&1 || true
  # Host networking keeps it simple; anvil binds 127.0.0.1 only by default.
  docker run -d --name "$1" --network host --entrypoint anvil "$IMAGE" \
    --port "$2" --fork-url "$3" --chain-id 11155111 >/dev/null
}

fork_stale() { # port: true when the fork can no longer read upstream state
  local probe
  probe="0x$(od -An -N20 -tx1 /dev/urandom | tr -d ' \n')"
  curl -s -m 10 -X POST "http://127.0.0.1:$1" -H 'content-type: application/json' \
    -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"eth_getBalance\",\"params\":[\"$probe\",\"latest\"]}" \
    | grep -q 'Archive requests\|failed to get account'
}

restart_fork() {
  docker rm -f "$CHAIN" "$SIM" >/dev/null 2>&1 || true
  start "$CHAIN" 8545 "$UPSTREAM"; wait_for 8545 "$CHAIN"
  start "$SIM" 8546 http://127.0.0.1:8545; wait_for 8546 "$SIM"
  # Marker so callers (demo-private.sh) know old fork state is gone.
  mkdir -p "$(dirname "$FORK_STAMP")" && date +%s > "$FORK_STAMP"
}

case "${1:-up}" in
  fresh)
    # Start the fork if it is down, restart it only if it is stale.
    if ! rpc_ready 8545; then
      restart_fork; echo "started a fresh Sepolia fork"
    elif fork_stale 8545; then
      restart_fork; echo "the fork was stale; restarted it at the current Sepolia block (old fork state is gone)"
    else
      rpc_ready 8546 || { start "$SIM" 8546 http://127.0.0.1:8545; wait_for 8546 "$SIM"; }
      echo "fork is fresh: http://127.0.0.1:8545"
    fi
    ;;
  restart)
    restart_fork
    echo "restarted: fresh Sepolia fork at the current block (previous fork state is gone)"
    ;;
  up)
    # Reuse a running chain: restarting it would reset state under a running signer.
    rpc_ready 8545 || { start "$CHAIN" 8545 "$UPSTREAM"; wait_for 8545 "$CHAIN"; }
    rpc_ready 8546 || { start "$SIM" 8546 http://127.0.0.1:8545; wait_for 8546 "$SIM"; }
    echo "chain: http://127.0.0.1:8545  sim: http://127.0.0.1:8546  (Sepolia fork, chainId 11155111)"
    if fork_stale 8545; then
      echo "warning: the fork on :8545 can no longer read upstream state (its block is too old for $UPSTREAM)." >&2
      echo "         Run 'bash wallet/scripts/chain.sh restart' (resets fork state) or set SEPOLIA_UPSTREAM_RPC to an archive RPC." >&2
    fi
    ;;
  down) docker rm -f "$CHAIN" "$SIM" >/dev/null 2>&1 || true; echo "stopped" ;;
  status)
    for p in 8545 8546; do rpc_ready $p && echo ":$p up" || echo ":$p down"; done
    if rpc_ready 8545 && fork_stale 8545; then echo ":8545 stale (run: chain.sh restart)"; fi ;;
  logs) docker logs -f "$CHAIN" ;;
  *) echo "usage: $0 up|fresh|down|restart|status|logs" >&2; exit 2 ;;
esac
