PYTHON ?= python3
PI ?= pi
NPM ?= npm
# Pi model for the demo. Empty = Pi's own default (whatever
# provider you are logged in to; set it in Pi with /model). To pin one, pass
# TEST_MODEL=provider/model, e.g. make demo TEST_MODEL=opencode/hy4-flash-free.
# Use provider/model: a bare name is ambiguous when several providers serve it.
TEST_MODEL ?=
MODEL_FLAG = $(if $(strip $(TEST_MODEL)),--model $(TEST_MODEL))
PI_FLAGS ?=
# The demo runs on live Sepolia (11155111): the wallet (created on the first
# run, fund it from a faucet), the real Railgun engine and POI nodes, and the
# x402 paid-API sellers on this machine. Wallet traffic uses Tor by default;
# a saved `/tor off` preference selects public-only direct mode.
# State: one directory, ~/.pi/wallet (Railgun signer data in ~/.pi/wallet/signer);
# older ~/.pi/wallet-sepolia / wallet-signer(-sepolia) directories are moved in.
# On a terminal, setup first asks: create or import a wallet (first run), or
# continue / switch the signing account / add an account / import another.
# RPC=<url>: use this Sepolia RPC (saved to networks.json). Without it: the RPC
# set with /networks in Pi, else the built-in default.
RPC ?=
# BROADCAST=<mode>: how private transfers, unshields and private swaps leave.
# Empty = waku: a Railgun broadcaster found over Waku signs and pays gas for a
# fee in the sent token, so your 0x is not on them (Waku peers see your IP
# address; Waku cannot go through Tor). No broadcaster = the send fails.
# BROADCAST=public_wallet self-signs: your 0x pays gas and is linked to them.
BROADCAST ?=
# WALLET_PHRASE=<0600 file>: on the first run, import this recovery phrase
# instead of generating one (test funds only).
WALLET_PHRASE ?=
# REFRESH_POLICY=1 replaces a hand-edited policy with the generated one (backup kept).
REFRESH_POLICY ?= 0
DEMO_WALLET_DIR ?= $(HOME)/.pi/wallet
DEMO_ENV = $(DEMO_WALLET_DIR)/env.sh

# Re-installs whenever package.json or package-lock.json changes, so a fresh
# clone (or a dependency bump) never needs a manual `npm install`.
STAMP := node_modules/.install-stamp

.PHONY: setup demo demo-stop

setup: $(STAMP)

$(STAMP): package.json $(wildcard package-lock.json)
	@command -v $(NPM) >/dev/null 2>&1 || { echo "error: '$(NPM)' was not found on PATH; install Node 22.18+"; exit 1; }
	@if [ -f package-lock.json ]; then $(NPM) ci; else $(NPM) install; fi
	@node wallet/scripts/check-env.mjs --deps
	@touch $(STAMP)

# with-node22.sh: Node 22.18+ (via nvm if needed) and Foundry on PATH, for the
# setup and for Pi, so the wallet MCP server Pi spawns gets the right node too.
WITH_NODE = bash "$(CURDIR)/wallet/scripts/with-node22.sh"
# live.py: env, networks, wallet (first run), x402 sellers, signed policy, Pi MCP entry.
DEMO_SETUP = $(WITH_NODE) $(PYTHON) wallet/scripts/live/live.py setup --wallet-dir "$(DEMO_WALLET_DIR)" \
	$(if $(strip $(RPC)),--rpc "$(RPC)") $(if $(strip $(WALLET_PHRASE)),--wallet-phrase "$(WALLET_PHRASE)") \
	$(if $(strip $(BROADCAST)),--broadcast "$(BROADCAST)") \
	$(if $(filter 1,$(REFRESH_POLICY)),--refresh-policy)
# Opens Pi on the env written by live.py.
define START_PI
	@set -a; . "$(DEMO_ENV)"; set +a; \
		$(WITH_NODE) sh -c 'command -v "$$0" >/dev/null 2>&1 || { \
			echo "error: $$0 was not found on PATH."; \
			echo "The demo is set up; run: source $(DEMO_ENV) && $$0 -e $(CURDIR)/index.ts"; \
			exit 1; }; exec "$$0" "$$@"' $(PI) $(PI_FLAGS) $(1) -e "$(CURDIR)/index.ts"
endef

# Live Sepolia: wallet + real Railgun ZK + x402 sellers + signed policy and Pi.
# Wallet traffic uses Tor and fails closed unless the user saved `/tor off`.
demo: setup
	$(DEMO_SETUP)
	$(call START_PI,$(MODEL_FLAG))

# Stop the x402 sellers started by `make demo`.
demo-stop: setup
	@test -f "$(DEMO_ENV)" || { echo "nothing to stop: no demo setup yet."; exit 0; }
	@set -a; . "$(DEMO_ENV)"; set +a; $(WITH_NODE) npx tsx wallet/scripts/live/x402.ts stop
