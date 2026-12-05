#!/usr/bin/env bash
# One-shot setup for re0: everything a new machine needs to run `make demo`.
#
#   bash setup.sh                 # from a checkout of this repository
#   RE0_REPO=<git url> bash setup.sh      # elsewhere: clones that repository into ~/re0
#
# What it does (each step is skipped when already done, so re-running is safe):
#   1. system packages: git, curl, make, a C++ compiler, python3, tor,
#      bubblewrap + socat (the Sandbox, Linux), libnotify (notifications)
#   2. Node.js 22.19+ through nvm (per user, no sudo), unless a new enough node exists
#   3. Pi, with its official installer (https://pi.dev/install.sh)
#   4. Tor: enables and starts the system service, then waits for a confirmed Tor exit
#   5. bubblewrap: checks that it can create a sandbox; on Ubuntu 24.04+ (AppArmor
#      blocks unprivileged user namespaces) it offers a narrow AppArmor profile for bwrap
#   6. the project: clones it if needed, `make setup` (npm ci from the lockfile)
#
# Options:
#   --yes            do not ask for confirmation (sudo may still ask for a password)
#   --no-tor         skip Tor (make demo will ask about it later)
#   --with-foundry   also install Foundry's forge (only needed for `npm test`)
#   --dir <path>     where to clone re0 when not run from a checkout (default ~/re0)
#
# Environment: RE0_REPO (git URL to clone), NVM_VERSION (nvm installer tag).
set -euo pipefail

# Everything runs inside main(), called on the last line, so that under
# `curl ... | bash` bash has read the whole script before anything runs and
# stdin can then be switched to the terminal for the questions below.
main() {
ORIG_PATH="$PATH"
if [ ! -t 0 ] && (: </dev/tty) 2>/dev/null; then exec </dev/tty; fi

RE0_REPO="${RE0_REPO:-}"
NVM_VERSION="${NVM_VERSION:-v0.40.3}"
NODE_MAJOR=22
ASSUME_YES=0
WITH_TOR=1
WITH_FOUNDRY=0
CLONE_DIR="$HOME/re0"

while [ $# -gt 0 ]; do
    case "$1" in
        --yes | -y) ASSUME_YES=1 ;;
        --no-tor) WITH_TOR=0 ;;
        --with-foundry) WITH_FOUNDRY=1 ;;
        --dir)
            [ $# -ge 2 ] || { echo "--dir needs a path" >&2; exit 2; }
            CLONE_DIR="$2"
            shift
            ;;
        -h | --help)
            echo "usage: bash setup.sh [--yes] [--no-tor] [--with-foundry] [--dir <path>]"
            echo "See the comment at the top of setup.sh for what each step does."
            exit 0
            ;;
        *)
            echo "unknown option: $1 (see --help)" >&2
            exit 2
            ;;
    esac
    shift
done

# ------------------------------------------------------------------ helpers
say() { printf '\033[1;34m[setup]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[setup]\033[0m %s\n' "$*" >&2; }
die() {
    printf '\033[1;31m[setup] error:\033[0m %s\n' "$*" >&2
    exit 1
}
have() { command -v "$1" >/dev/null 2>&1; }

# Questions read from the terminal, so they also work under `curl ... | bash`.
TTY=""
if (: </dev/tty) 2>/dev/null; then TTY=/dev/tty; fi
confirm() { # question, default (y|n)
    local answer="" default="${2:-y}"
    if [ "$ASSUME_YES" = 1 ]; then return 0; fi
    if [ -z "$TTY" ]; then [ "$default" = y ]; return; fi
    if [ "$default" = y ]; then printf '%s [Y/n] ' "$1" >/dev/tty; else printf '%s [y/N] ' "$1" >/dev/tty; fi
    IFS= read -r answer </dev/tty || answer=""
    answer="${answer:-$default}"
    case "$answer" in y | Y | yes | YES) return 0 ;; *) return 1 ;; esac
}

node_ok() { # Pi needs 22.19+, the project 22.18+
    have node && node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=19)?0:1)' 2>/dev/null
}

[ "$(id -u)" -ne 0 ] || die "run this as your normal user, not root: it uses sudo only for system packages"

OS="$(uname -s)"
case "$OS" in
    Linux | Darwin) ;;
    *) die "unsupported OS: $OS (Linux and macOS only)" ;;
esac

# ------------------------------------------------------------------ plan
PM=""
if [ "$OS" = Darwin ]; then
    have brew || die "Homebrew is required on macOS: https://brew.sh"
    PM=brew
else
    for candidate in apt-get dnf pacman zypper; do
        if have "$candidate"; then
            PM="$candidate"
            break
        fi
    done
    [ -n "$PM" ] || die "no supported package manager (apt-get, dnf, pacman, zypper); install git curl make g++ python3 tor bubblewrap socat yourself"
fi

TOR_PKG=""
[ "$WITH_TOR" = 1 ] && TOR_PKG=tor
case "$PM" in
    apt-get) PACKAGES="git curl ca-certificates make g++ python3 $TOR_PKG bubblewrap socat libnotify-bin" ;;
    dnf) PACKAGES="git curl make gcc-c++ python3 which $TOR_PKG bubblewrap socat libnotify" ;;
    pacman) PACKAGES="git curl make gcc python which $TOR_PKG bubblewrap socat libnotify" ;;
    zypper) PACKAGES="git curl make gcc-c++ python3 which $TOR_PKG bubblewrap socat libnotify-tools" ;;
    brew) PACKAGES="git $TOR_PKG" ;; # macOS sandboxes with sandbox-exec; no bubblewrap
esac

say "This sets up re0 (Pi + Tor + sandbox + the re0 extensions). It will:"
echo "  - install system packages with $PM: $PACKAGES"
node_ok || echo "  - install Node.js $NODE_MAJOR with nvm $NVM_VERSION (in your home directory)"
have pi || echo "  - install Pi with its official installer (pi.dev)"
[ "$WITH_TOR" = 1 ] && echo "  - enable and start the Tor service, then check that Tor works"
[ "$OS" = Linux ] && echo "  - check that bubblewrap can create a sandbox (and offer a fix if it cannot)"
[ "$WITH_FOUNDRY" = 1 ] && echo "  - install Foundry (forge) for the contract tests"
echo "  - install the project's npm dependencies (npm ci)"
confirm "Continue?" y || die "cancelled"

# ------------------------------------------------------------------ 1. packages
say "1/6 system packages"
# shellcheck disable=SC2086 # PACKAGES is a word list on purpose
case "$PM" in
    apt-get) sudo apt-get update && sudo apt-get install -y $PACKAGES ;;
    dnf) sudo dnf install -y $PACKAGES ;;
    pacman) sudo pacman -S --needed $PACKAGES ;;
    zypper) sudo zypper --non-interactive install $PACKAGES ;;
    brew) brew install $PACKAGES ;;
esac

# ------------------------------------------------------------------ 2. node
say "2/6 Node.js"
if node_ok; then
    say "using node $(node --version) ($(command -v node))"
else
    NVM_DIR="${NVM_DIR:-}"
    if [ -z "$NVM_DIR" ]; then
        if [ -s "${XDG_CONFIG_HOME:-$HOME/.config}/nvm/nvm.sh" ]; then
            NVM_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/nvm"
        else
            NVM_DIR="$HOME/.nvm"
        fi
    fi
    export NVM_DIR
    if [ ! -s "$NVM_DIR/nvm.sh" ]; then
        say "installing nvm $NVM_VERSION"
        curl -fsSL "https://raw.githubusercontent.com/nvm-sh/nvm/$NVM_VERSION/install.sh" | bash
    fi
    set +u
    # shellcheck disable=SC1091
    . "$NVM_DIR/nvm.sh"
    nvm install "$NODE_MAJOR"
    nvm alias default "$NODE_MAJOR" >/dev/null
    nvm use "$NODE_MAJOR" >/dev/null
    set -u
    node_ok || die "node $(node --version 2>/dev/null || echo none) is still older than 22.19"
    say "using node $(node --version) from nvm (new shells pick it up from your shell profile)"
fi

# ------------------------------------------------------------------ 3. pi
say "3/6 Pi"
case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) export PATH="$HOME/.local/bin:$PATH" ;; esac
if have pi; then
    say "using Pi $(pi --version 2>/dev/null || echo '?') ($(command -v pi))"
else
    # stdout through cat: the installer then skips its "Start pi now?" question.
    # Its own install menu still asks on the terminal (Enter installs).
    curl -fsSL https://pi.dev/install.sh | sh | cat
    hash -r
    have pi || die "Pi was installed but 'pi' is not on PATH; open a new shell and run this script again"
    say "installed Pi $(pi --version 2>/dev/null || echo '?')"
fi

# ------------------------------------------------------------------ 4. project
say "4/6 project"
SCRIPT_DIR=""
if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
    SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi
if [ -n "$SCRIPT_DIR" ] && [ -f "$SCRIPT_DIR/index.ts" ] && [ -d "$SCRIPT_DIR/packages/wallet" ]; then
    ROOT="$SCRIPT_DIR"
elif [ -f "$CLONE_DIR/index.ts" ] && [ -d "$CLONE_DIR/packages/wallet" ]; then
    ROOT="$CLONE_DIR"
else
    [ ! -e "$CLONE_DIR" ] || die "$CLONE_DIR exists but is not a re0 checkout; pass --dir <path>"
    [ -n "$RE0_REPO" ] || die "not inside a re0 checkout: run setup.sh from your clone, or set RE0_REPO=<git url> to clone one"
    say "cloning $RE0_REPO into $CLONE_DIR"
    git clone "$RE0_REPO" "$CLONE_DIR"
    ROOT="$CLONE_DIR"
fi
say "project: $ROOT"
make -C "$ROOT" setup

# ------------------------------------------------------------------ 5. tor
say "5/6 Tor"
if [ "$WITH_TOR" = 0 ]; then
    say "skipped (--no-tor); make demo will ask whether to use Tor"
else
    if [ "$OS" = Darwin ]; then
        brew services start tor >/dev/null || warn "brew services could not start tor; tor.sh starts its own"
    elif have systemctl && systemctl list-unit-files tor.service 2>/dev/null | grep -q '^tor\.service'; then
        sudo systemctl enable --now tor || warn "could not start the tor service; tor.sh starts a user-level tor"
    fi
    # The project's own check: uses the running Tor (or starts a user-level
    # one), saves the Tor-on choice and waits for a confirmed Tor exit.
    TOR=1 bash "$ROOT/packages/wallet/scripts/with-node22.sh" bash "$ROOT/packages/wallet/scripts/ensure-tor.sh" ||
        die "Tor did not come up. Networks that block Tor need bridges: see the top of packages/wallet/scripts/tor.sh"
fi

# ------------------------------------------------------------------ 6. bubblewrap
say "6/6 sandbox"
# The same probe @carderne/sandbox-runtime runs before every sandboxed command.
bwrap_works() {
    bwrap --ro-bind / / --unshare-user --cap-drop ALL --unshare-pid --proc /proc -- "$(command -v true)" 2>/dev/null
}
if [ "$OS" = Darwin ]; then
    say "macOS uses the built-in sandbox-exec; nothing to set up"
elif bwrap_works; then
    say "bubblewrap $(bwrap --version | awk '{print $2}') can create sandboxes"
else
    USERNS_RESTRICT=/proc/sys/kernel/apparmor_restrict_unprivileged_userns
    PROFILE=/etc/apparmor.d/bwrap
    if [ "$(cat "$USERNS_RESTRICT" 2>/dev/null || echo 0)" = 1 ] && have apparmor_parser && [ ! -e "$PROFILE" ]; then
        warn "AppArmor blocks unprivileged user namespaces (Ubuntu 24.04+), so bubblewrap cannot sandbox."
        warn "Fix: an AppArmor profile that lets only $(command -v bwrap) create them ($PROFILE)."
        if confirm "Install this AppArmor profile?" y; then
            BWRAP_PATH="$(readlink -f "$(command -v bwrap)")"
            printf '%s\n' \
                'abi <abi/4.0>,' \
                'include <tunables/global>' \
                '' \
                '# Added by re0 setup.sh: lets bubblewrap create user namespaces for the Sandbox.' \
                "profile bwrap $BWRAP_PATH flags=(unconfined) {" \
                '  userns,' \
                '  include if exists <local/bwrap>' \
                '}' | sudo tee "$PROFILE" >/dev/null
            sudo apparmor_parser -r "$PROFILE"
        fi
    fi
    if bwrap_works; then
        say "bubblewrap can create sandboxes"
    else
        warn "bubblewrap still cannot create a sandbox. Pi will ask before running commands unsandboxed."
        warn "On Ubuntu, the broader fix is: sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0"
        warn "In a container, it needs namespace privileges. Details: docs/sandbox.md"
    fi
fi

# ------------------------------------------------------------------ foundry (optional)
if [ "$WITH_FOUNDRY" = 1 ]; then
    if have forge || [ -x "$HOME/.foundry/bin/forge" ]; then
        say "Foundry already installed"
    else
        say "installing Foundry"
        curl -fsSL https://foundry.paradigm.xyz | bash
        "$HOME/.foundry/bin/foundryup"
    fi
fi

# ------------------------------------------------------------------ done
echo
say "Done. Start re0 with:"
echo "    cd \"$ROOT\" && make demo"
echo
echo "  The first run creates or imports a test wallet (fund it from a Sepolia faucet)."
echo "  In Pi, log in to a model provider with /login and pick a model with /model."
echo "  Decision Hook (the guardrail) asks for an OpenRouter key if Pi has none."
echo "  zkAPI (private paid AI calls) also needs Go 1.25+ and Rust; make demo offers it."
case ":$ORIG_PATH:" in
    *":$HOME/.local/bin:"*) ;;
    *) echo "  If 'pi' is not found in a new shell, add ~/.local/bin to your PATH." ;;
esac
echo
if [ -n "$TTY" ] && [ "$ASSUME_YES" = 0 ] && confirm "Start the demo now?" n; then
    cd "$ROOT"
    exec make demo
fi
}

main "$@"
