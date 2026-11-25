#!/usr/bin/env bash
# Local chain for the signer: two Anvil forks of Sepolia, run with Docker.
#   :8545  chain       (fork of Sepolia; the signer reads and sends here)
#   :8546  simulation  (fork of :8545; the signer only calls eth_call here)
# Sepolia's Railgun contracts are on the fork, and the Anvil test accounts have free ETH.
#
# Usage: scripts/chain.sh up | down | status | logs
set -euo pipefail

IMAGE="${ANVIL_IMAGE:-ghcr.io/foundry-rs/foundry:stable}"
UPSTREAM="${SEPOLIA_UPSTREAM_RPC:-https://ethereum-sepolia-rpc.publicnode.com}"
CHAIN=signer-anvil-chain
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

case "${1:-up}" in
  up)
    # Reuse a running chain: restarting it would reset state under a running signer.
    rpc_ready 8545 || { start "$CHAIN" 8545 "$UPSTREAM"; wait_for 8545 "$CHAIN"; }
    rpc_ready 8546 || { start "$SIM" 8546 http://127.0.0.1:8545; wait_for 8546 "$SIM"; }
    echo "chain: http://127.0.0.1:8545  sim: http://127.0.0.1:8546  (Sepolia fork, chainId 11155111)"
    ;;
  down) docker rm -f "$CHAIN" "$SIM" >/dev/null 2>&1 || true; echo "stopped" ;;
  status)
    for p in 8545 8546; do rpc_ready $p && echo ":$p up" || echo ":$p down"; done ;;
  logs) docker logs -f "$CHAIN" ;;
  *) echo "usage: $0 up|down|status|logs" >&2; exit 2 ;;
esac
