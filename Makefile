PYTHON ?= python3
PI ?= pi
NPM ?= npm
# Pi model for demo and demo-private. Empty = Pi's own default (whatever
# provider you are logged in to; set it in Pi with /model). To pin one, pass
# TEST_MODEL=provider/model, e.g. make demo-private TEST_MODEL=opencode/hy4-flash-free.
# Use provider/model: a bare name is ambiguous when several providers serve it.
TEST_MODEL ?=
MODEL_FLAG = $(if $(strip $(TEST_MODEL)),--model $(TEST_MODEL))
PI_FLAGS ?=
# Both demos run on live Sepolia (11155111): the wallet (created on the first
# run, fund it from a faucet), the real Railgun engine and POI nodes, and the
# x402 paid-API sellers on this machine. The only difference: demo-private
# routes the signer and wallet traffic through Tor and fails closed without it.
# State: one directory, ~/.pi/wallet (Railgun signer data in ~/.pi/wallet/signer);
# older ~/.pi/wallet-sepolia / wallet-signer(-sepolia) directories are moved in.
# On a terminal, setup first asks: create or import a wallet (first run), or
# continue / switch the signing account / add an account / import another.
# RPC=<url>: use this Sepolia RPC (saved to networks.json). Without it: the RPC
# set with /networks in Pi, else the built-in default.
RPC ?=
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

.PHONY: help setup deps demo-start demo demo-private demo-stop deploy

setup: deps

# Every command at every level: make targets here, then the wallet CLI guide
# (also available under Wallet help in Pi's `/wallets` menu).
help:
	@echo "make targets:"
	@echo "  make setup                    install dependencies"
	@echo "  make demo                     live Sepolia: your wallet + real Railgun ZK + x402 sellers + Pi (no Tor);"
	@echo "                               asks first: create / import a wallet, or continue / switch account"
	@echo "  make demo RPC=URL             same, with your own Sepolia RPC (also settable with /networks in Pi)"
	@echo "  make demo WALLET_PHRASE=FILE  same, but import your recovery phrase (0600 file) on the first run"
	@echo "  make demo-private             the same demo with Tor (fails closed without Tor)"
	@echo "  make demo-start [TOR=1]       set the demo up without opening Pi"
	@echo "  make demo-stop                stop the x402 sellers"
	@echo "  make deploy [SEED_VAULT=1]    vault + 7702 Delegation Framework on Sepolia from your wallet (asks first)"
	@echo "  make help                     this list"
	@echo ""
	@if [ -d node_modules ]; then $(NPM) run -s wallet -- help 2>/dev/null || \
		echo "Wallet commands: npm run wallet -- help (needs Node 22.18+, see .nvmrc)"; \
		else echo "Run 'make setup', then 'npm run wallet -- help' for wallet commands."; fi

deps: $(STAMP)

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
	$(if $(filter 1,$(REFRESH_POLICY)),--refresh-policy)
# Opens Pi on the env written by live.py.
define START_PI
	@set -a; . "$(DEMO_ENV)"; set +a; \
		$(WITH_NODE) sh -c 'command -v "$$0" >/dev/null 2>&1 || { \
			echo "error: $$0 was not found on PATH."; \
			echo "The demo is set up; run: source $(DEMO_ENV) && $$0 -e $(CURDIR)/index.ts"; \
			exit 1; }; exec "$$0" "$$@"' $(PI) $(PI_FLAGS) $(1) -e "$(CURDIR)/index.ts"
endef

TOR ?= 0
demo-start: deps
	$(DEMO_SETUP) $(if $(filter 1,$(TOR)),,--no-tor)

# Live Sepolia: wallet + real Railgun ZK + x402 sellers + signed policy +
# project MCP config, then start Pi. No Tor.
demo: deps
	$(DEMO_SETUP) --no-tor
	$(call START_PI,$(MODEL_FLAG))

# The same demo with the signer and wallet traffic behind Tor. Fails closed
# when Tor is not reachable.
demo-private: deps
	$(DEMO_SETUP)
	$(call START_PI,$(MODEL_FLAG))

# Stop the x402 sellers started by `make demo` or `make demo-private`.
demo-stop: deps
	@test -f "$(DEMO_ENV)" || { echo "nothing to stop: no demo setup yet."; exit 0; }
	@set -a; . "$(DEMO_ENV)"; set +a; $(WITH_NODE) npx tsx wallet/scripts/live/x402.ts stop

# Deploys the vault and the 7702 Delegation Framework to Sepolia from the wallet's
# selected account, after a y/N on the terminal. SEED_VAULT=1 also deposits 5 USDC
# + 1 USDC yield. Resumable; a second run deploys nothing. The next `make demo`
# signs them into the policy.
SEED_VAULT ?= 0
deploy: deps
	@test -f "$(DEMO_ENV)" || { echo "error: run 'make demo' (or make demo-start) first."; exit 1; }
	@test -f wallet/contracts/out/MockVault.sol/MockVault.json || $(WITH_NODE) forge build --root wallet/contracts
	@set -a; . "$(DEMO_ENV)"; set +a; \
		$(WITH_NODE) npx tsx wallet/scripts/live/deploy.ts $(if $(filter 1,$(SEED_VAULT)),--seed-vault)
