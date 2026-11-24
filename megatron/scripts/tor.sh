#!/usr/bin/env bash
# Tor lifecycle for the shielded signer. The container uses the public Tor
# network, exactly like a system daemon; it is not a private test network.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
COMPOSE="$ROOT/megatron/deploy/tor/compose.yaml"
STATUS="$ROOT/megatron/scripts/tor-check.ts"

check() { (cd "$ROOT" && npx tsx "$STATUS" "$@"); }

case "${1:-up}" in
  up)
    command -v docker >/dev/null || { echo "docker is required for WALLET_SIGNER_TOR_MODE=docker" >&2; exit 1; }
    if ! docker image inspect torproject/tor:latest >/dev/null 2>&1; then
      echo "[tor] pulling torproject/tor..."
      docker pull torproject/tor:latest >/dev/null
    fi
    docker compose -f "$COMPOSE" up -d
    echo "[tor] waiting for the SOCKS5 port..."
    for _ in $(seq 1 60); do
      if check --offline >/dev/null 2>&1; then break; fi
      sleep 1
    done
    check
    ;;
  down)
    docker compose -f "$COMPOSE" down
    ;;
  status)
    docker compose -f "$COMPOSE" ps || true
    check
    ;;
  logs)
    docker compose -f "$COMPOSE" logs -f tor
    ;;
  *)
    echo "usage: $0 up|down|status|logs" >&2
    exit 2
    ;;
esac
