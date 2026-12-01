#!/usr/bin/env bash
set -euo pipefail

if [[ ${1:-} == -- ]]; then shift; fi
if [[ $# -eq 0 ]]; then
  echo 'Usage: packages/cybertron/scripts/with-tor.sh -- COMMAND [ARG ...]' >&2
  exit 2
fi

tor_bin=${TOR_BIN:-$(command -v tor || true)}
if [[ -z $tor_bin ]]; then
  echo 'Tor is not installed. Install tor, then retry.' >&2
  exit 1
fi

tor_state=$(mktemp -d "${TMPDIR:-/tmp}/sandbox-tor.XXXXXXXX")
cleanup() {
  if [[ -n ${tor_pid:-} ]]; then
    kill "$tor_pid" 2>/dev/null || true
    wait "$tor_pid" 2>/dev/null || true
  fi
  rm -rf "$tor_state"
}
trap cleanup EXIT INT TERM

tor_port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')
"$tor_bin" -f /dev/null --ignore-missing-torrc \
  --DataDirectory "$tor_state" --SocksPort "127.0.0.1:$tor_port IsolateSOCKSAuth" \
  --Log "notice file $tor_state/tor.log" --RunAsDaemon 0 >"$tor_state/tor.stdout.log" 2>&1 &
tor_pid=$!

ready=false
for ((attempt=0; attempt<120; attempt++)); do
  if ! kill -0 "$tor_pid" 2>/dev/null; then
    echo 'Tor exited before its SOCKS listener became available.' >&2
    cat "$tor_state/tor.stdout.log" "$tor_state/tor.log" >&2 2>/dev/null || true
    exit 1
  fi
  if grep -q 'Bootstrapped 100%' "$tor_state/tor.log" 2>/dev/null; then
    ready=true
    break
  fi
  sleep 1
done
if [[ $ready != true ]]; then
  echo 'Tor did not finish bootstrapping within 120 seconds.' >&2
  cat "$tor_state/tor.stdout.log" "$tor_state/tor.log" >&2 2>/dev/null || true
  exit 1
fi

export SANDBOX_TOR_SOCKS_ENDPOINT="tor://127.0.0.1:$tor_port"
echo "Tor SOCKS endpoint: $SANDBOX_TOR_SOCKS_ENDPOINT" >&2
set +e
"$@"
command_status=$?
set -e
if [[ $command_status -ne 0 && ${TOR_DIAGNOSTICS:-0} == 1 ]]; then
  tail -n 80 "$tor_state/tor.log" >&2
fi
exit "$command_status"
