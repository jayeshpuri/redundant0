#!/usr/bin/env bash
# Compatibility wrapper. `make demo` and `make demo-private` now run the same
# setup (wallet/scripts/devnet/devnet.py): a local Sepolia fork with the real
# Railgun engine, real ZK proofs and a fake local POI node. demo-private only
# adds Tor (DEMO_TOR=1). Node 22 / Foundry PATH handling lives in
# wallet/scripts/with-node22.sh; Tor bridges in wallet/scripts/tor.sh.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

case "${1:-start}" in
  start) exec make demo-private ;;
  stop) exec make demo-stop ;;
  status) exec bash wallet/scripts/with-node22.sh python3 wallet/scripts/devnet/devnet.py status ;;
  *) echo "usage: $0 start|stop|status" >&2; exit 2 ;;
esac
