#!/usr/bin/env bash
# make demo, first step: Tor, or a deliberate choice not to use it.
#
#   - Tor already answering on 127.0.0.1:9050 -> used as it is (nothing to do).
#   - Tor not running and no choice saved yet -> ask:
#       1) set Tor up now (install it with apt if missing, start the system
#          service; sudo may ask for your password; else a user-level tor), or
#       2) continue without Tor: saved as `/tor off` (the same switch as in Pi),
#          less privacy, and zkAPI is skipped because it only works over Tor.
#   - A saved `/tor off` -> no Tor, no question (`/tor on` in Pi, or
#     `make demo TOR=1`, turns it back on).
#
# Non-interactive choices: TOR=1 (use Tor, set it up if needed) and TOR=0 (no
# Tor, saved as /tor off). TOR_BRIDGES_FILE: tor.sh's own bridged tor on 9150.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
WALLET_DIR="${DEMO_WALLET_DIR:-$HOME/.pi/wallet}"
PREF="${WALLET_TOR_PREFERENCE_FILE:-$WALLET_DIR/tor.json}"
SOCKS="127.0.0.1:9050"
export WALLET_SIGNER_TOR_SOCKS="${WALLET_SIGNER_TOR_SOCKS:-$SOCKS}"
export TOR_STATE_DIR="${TOR_STATE_DIR:-$WALLET_DIR/tor}"
CHOICE="${TOR:-}"

say() { echo "[tor] $*"; }
interactive() { [ -t 0 ] && [ -t 1 ]; }
listening() { (cd "$ROOT" && npx tsx packages/wallet/scripts/tor-check.ts --offline) >/dev/null 2>&1; }

# The saved preference: on, off or none (the format Pi's /tor writes).
saved() {
  [ -f "$PREF" ] || { echo none; return; }
  python3 - "$PREF" <<'PY'
import json, sys
try:
    value = json.load(open(sys.argv[1]))
    print({True: "on", False: "off"}.get(value.get("enabled") if value.get("version") == 1 else None, "none"))
except Exception:
    print("none")
PY
}
save() { # on|off
  mkdir -p "$(dirname "$PREF")"
  chmod 700 "$(dirname "$PREF")" 2>/dev/null || true
  local enabled=false
  [ "$1" = on ] && enabled=true
  (umask 077 && printf '{\n  "version": 1,\n  "enabled": %s\n}\n' "$enabled" >"$PREF.tmp" && mv "$PREF.tmp" "$PREF")
}
without_tor() {
  save off
  say "continuing WITHOUT Tor (saved as /tor off in $PREF)."
  say "  The RPC, model providers and other services will see your IP address."
  say "  zkAPI is skipped: it only works over Tor. Private Railgun sends are off."
  say "  Turn Tor back on any time: /tor on in Pi, or make demo TOR=1."
  exit 0
}

start_tor() {
  if [ -n "${TOR_BRIDGES_FILE:-}" ]; then
    exec bash "$ROOT/packages/wallet/scripts/tor.sh" up
  fi
  if ! command -v tor >/dev/null 2>&1; then
    if command -v apt-get >/dev/null 2>&1 && interactive; then
      say "Tor is not installed; installing it (sudo apt-get install tor; sudo may ask for your password)..."
      sudo apt-get install -y tor || { say "could not install Tor. Install it yourself, or run: make demo TOR=0"; exit 1; }
    else
      say "Tor is not installed. Install it (Ubuntu: sudo apt-get install tor; macOS: brew install tor),"
      say "then run make demo again, or run make demo TOR=0 to continue without Tor."
      exit 1
    fi
  fi
  if ! listening && command -v systemctl >/dev/null 2>&1 &&
    systemctl list-unit-files tor.service 2>/dev/null | grep -q '^tor\.service'; then
    say "starting the system Tor service (sudo may ask for your password)..."
    # Without a terminal sudo cannot ask: -n fails at once instead of hanging.
    local sudo_args=()
    interactive || sudo_args=(-n)
    if sudo "${sudo_args[@]}" systemctl start tor; then
      for _ in $(seq 1 30); do
        listening && break
        sleep 1
      done
    else
      say "could not start the system service; starting a user-level Tor instead"
    fi
  fi
  # Reuses the proxy if it is up (else starts a user-level tor, no sudo) and
  # waits for a confirmed Tor exit: nothing later runs on a half-started Tor.
  exec bash "$ROOT/packages/wallet/scripts/tor.sh" up
}

case "$CHOICE" in
  0 | off | no) without_tor ;;
  1 | on | yes)
    [ "$(saved)" = off ] && { save on; say "Tor turned back on (saved in $PREF)"; }
    start_tor
    ;;
  "") ;;
  *)
    say "TOR must be 1 (use Tor) or 0 (no Tor), not '$CHOICE'"
    exit 2
    ;;
esac

PREFERENCE="$(saved)"
if [ "$PREFERENCE" = off ]; then
  say "Tor is off (your saved choice). /tor on in Pi or make demo TOR=1 turns it back on."
  exit 0
fi
if listening; then
  say "using the Tor already running on $SOCKS"
  exec bash "$ROOT/packages/wallet/scripts/tor.sh" up
fi
if [ "$PREFERENCE" = on ]; then
  say "Tor is not running; you chose Tor before, so starting it."
  start_tor
fi

if ! interactive; then
  say "Tor is not running on $SOCKS and there is no terminal to ask in."
  say "Run make demo TOR=1 (set Tor up) or make demo TOR=0 (continue without Tor)."
  exit 1
fi
echo
say "Tor is not running on this machine. Tor hides your IP address from the RPC, the AI model"
say "providers and the zkAPI operator; without it they can link your requests to your network."
echo "  1) Set up Tor now (recommended; installs/starts it, sudo may ask for your password)"
echo "  2) Continue without Tor (less privacy; zkAPI is skipped, it only works over Tor)"
answer=""
read -r -p "Choose [1]: " answer || answer=2
case "${answer:-1}" in
  1) start_tor ;;
  2) without_tor ;;
  *)
    say "not a choice: $answer. Run make demo again (or TOR=1 / TOR=0)."
    exit 2
    ;;
esac
