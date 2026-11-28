#!/usr/bin/env bash
# Run a command with Node 22.18+ (runs .ts natively; node:sqlite) and Foundry on PATH.
# If the active node is older and nvm is installed, switch to the .nvmrc
# version for this command only. Used by `make demo` / `make demo-private`, so
# Pi and the wallet MCP server it spawns get the right node too.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"

# foundryup installs forge to ~/.foundry/bin but only adds it to PATH in the
# shell rc of the shell that ran it; make the demo and tests find it regardless.
FOUNDRY_BIN="${FOUNDRY_DIR:-$HOME/.foundry}/bin"
if [ -d "$FOUNDRY_BIN" ]; then
  case ":$PATH:" in *":$FOUNDRY_BIN:"*) ;; *) export PATH="$PATH:$FOUNDRY_BIN" ;; esac
fi

node_ok() {
  node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)' 2>/dev/null
}
if ! node_ok; then
  NVM_SH="${NVM_DIR:-$HOME/.nvm}/nvm.sh"
  if [ -s "$NVM_SH" ]; then
    set +u
    # shellcheck disable=SC1090
    . "$NVM_SH" --no-use
    (cd "$ROOT" && nvm use --silent >/dev/null 2>&1) && nvm use --silent "$(cat "$ROOT/.nvmrc")" >/dev/null 2>&1 || true
    set -u
  fi
  if ! node_ok; then
    echo "error: the demo needs Node 22.18+ (found $(node --version 2>/dev/null || echo none))." >&2
    echo "Run: nvm install && nvm use   (in $ROOT)" >&2
    exit 1
  fi
  echo "[demo] using node $(node --version) from nvm"
fi

exec "$@"
