PYTHON ?= python3
PI ?= pi
NPM ?= npm
# Pi model for the demos and `make test`. Empty = Pi's own default (whatever
# provider you are logged in to; set it in Pi with /model). To pin one, pass
# TEST_MODEL=provider/model, e.g. make test TEST_MODEL=opencode/hy4-flash-free.
# Use provider/model: a bare name is ambiguous when several providers serve it.
TEST_MODEL ?=
MODEL_FLAG = $(if $(strip $(TEST_MODEL)),--model $(TEST_MODEL))
PI_FLAGS ?=
# Both demos run the same local fork of Sepolia with the real Railgun engine
# (real ZK proofs, fake local POI node) and the demo's swap pool, vault, x402
# seller and 7702 contracts on the fork. The only difference: demo-private
# routes the signer through Tor and fails closed without it.
# Needs internet (the fork reads Sepolia); SEPOLIA_UPSTREAM_RPC=<archive RPC>
# makes it much faster than the default public RPC.
# WALLET=ours (default): this repo's wallet (new seed, encrypted HD keystore,
# shielded Railgun wallet from the same seed). WALLET=anvil: Anvil test key #0
# with the shielded tools off.
WALLET ?= ours
# SHIELDED=railgun (default with WALLET=ours): the real Railgun wallet on the
# fork. SHIELDED=mock: in-process MockBackend, no chain (works with
# WALLET=anvil). SHIELDED=off: no shielded tools (default with WALLET=anvil).
# SHIELDED=devnet is accepted as an old name for railgun.
SHIELDED ?=
# WALLET_PHRASE=<0600 file>: on the first `make demo`, use this recovery phrase
# for the demo wallet instead of generating one (test funds only).
WALLET_PHRASE ?=

# Re-installs whenever package.json or package-lock.json changes, so a fresh
# clone (or a dependency bump) never needs a manual `npm install`.
STAMP := node_modules/.install-stamp

.PHONY: help setup deps demo-start demo demo-private test simple demo-stop demo-reset live-setup live-init live-deploy live-x402 live-stop live

setup: deps

# Every command at every level: make targets here, then the wallet CLI guide
# (also available under Wallet help in Pi's `/wallets` menu).
help:
	@echo "make targets:"
	@echo "  make setup                    install dependencies"
	@echo "  make demo                     Sepolia fork + real Railgun ZK + your own new wallet + Pi (no Tor)"
	@echo "  make demo SHIELDED=mock       same, zk tools on the in-process mock (no chain)"
	@echo "  make demo SHIELDED=off        same, zk/shielded tools disabled"
	@echo "  make demo WALLET_PHRASE=FILE  same, but import your recovery phrase (0600 file) on the first run"
	@echo "  make demo WALLET=anvil        Anvil test key #0, shielded tools off"
	@echo "  make demo-private             the same demo with Tor (fails closed without Tor)"
	@echo "  make simple                   reuse the last demo env, start Pi only (opencode/hy4-flash-free; SIMPLE_MODEL= to change)"
	@echo "  make demo-start [TOR=1]       set the demo up without opening Pi"
	@echo "  make demo-stop                stop the fork, POI node, x402 seller and Tor"
	@echo "  make demo-reset               stop and archive .demo (fresh wallet next time)"
	@echo "  make live-setup [RPC=URL]     live Sepolia (no fork): env, networks, signed policy in ~/.pi/wallet-sepolia"
	@echo "  make live-init                first time only: create the live Sepolia wallet (recovery phrase shown once)"
	@echo "  make live-deploy [SEED_VAULT=1]  vault + 7702 Delegation Framework on Sepolia from your wallet (asks first)"
	@echo "  make live-x402                x402 seller on this machine against live Sepolia (make live-stop stops it)"
	@echo "  make live                     start Pi on live Sepolia (make demo switches Pi back to the fork)"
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
DEMO_SETUP = DEMO_WALLET=$(WALLET) DEMO_WALLET_PHRASE_FILE="$(WALLET_PHRASE)" DEMO_SHIELDED=$(SHIELDED) $(WITH_NODE) $(PYTHON) wallet/scripts/devnet/devnet.py start
# The env file devnet.py writes: $DEMO_DIR/env.sh, else .demo/env.sh. The
# recipe shell resolves it (always inside double quotes) the same way devnet.py
# resolves DEMO_DIR, so setup and Pi agree even for a path with spaces, and a
# stale default .demo/env.sh is never picked up instead.
DEMO_ENV = $${DEMO_DIR:-$(CURDIR)/.demo}/env.sh
# Opens Pi on the demo env written by devnet.py (START_PI_ENV: any env file).
define START_PI
$(call START_PI_ENV,$(DEMO_ENV),$(1))
endef
define START_PI_ENV
	@set -a; . "$(1)"; set +a; \
		$(WITH_NODE) sh -c 'command -v "$$0" >/dev/null 2>&1 || { \
			echo "error: $$0 was not found on PATH."; \
			echo "The demo is set up; run: source $(1) && $$0 -e $(CURDIR)/index.ts"; \
			exit 1; }; exec "$$0" "$$@"' $(PI) $(PI_FLAGS) $(2) -e "$(CURDIR)/index.ts"
endef

TOR ?= 0
demo-start: deps
	DEMO_TOR=$(TOR) $(DEMO_SETUP)

# Sepolia fork + real Railgun ZK + our wallet (funded with test ETH/USDC) +
# signed policy + contacts + project MCP config, then start Pi. No Tor.
demo: deps
	DEMO_TOR=0 $(DEMO_SETUP)
	$(call START_PI,)

# The same demo with the signer behind Tor. Fails closed when Tor is not
# reachable. Uses Pi's default model unless TEST_MODEL=provider/model is given.
demo-private: deps
	DEMO_TOR=1 $(DEMO_SETUP)
	$(call START_PI,$(MODEL_FLAG))

test: deps
	DEMO_TOR=$(TOR) $(DEMO_SETUP)
	$(call START_PI,$(MODEL_FLAG))

# `make simple` defaults to this model; override with SIMPLE_MODEL=provider/model
# or TEST_MODEL=provider/model.
SIMPLE_MODEL ?= $(if $(strip $(TEST_MODEL)),$(TEST_MODEL),opencode/hy4-flash-free)

# Fast UI iteration: reuse the last demo env and start Pi only. No fork,
# contracts, POI, Tor or wallet setup; run `make demo` once first.
simple: deps
	@if [ ! -f "$(DEMO_ENV)" ]; then \
		echo "[simple] no demo env yet; setting one up..."; \
		$(MAKE) --no-print-directory demo-start || exit 1; \
	fi
	@set -a; . "$(DEMO_ENV)"; set +a; \
		if ! curl -sf -m 1 -X POST "$$EVM_RPC_URL" -H 'content-type: application/json' \
			-d '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' >/dev/null; then \
			echo "[simple] demo RPC is down; starting it (this takes a little longer)..."; \
			$(MAKE) --no-print-directory demo-start || exit 1; \
		fi
	@set -a; . "$(DEMO_ENV)"; set +a; \
		node wallet/scripts/mcp/probe.mjs 2>/dev/null \
		| node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{process.exit(JSON.parse(d).status?.policy?.available?0:1)}catch{process.exit(1)}})' \
		|| echo "warning: the demo policy is invalid or stale; run 'make demo-start' to re-sign it."
	$(call START_PI,--model $(SIMPLE_MODEL))


# Stop the fork, POI node, x402 seller and Tor started by `make demo` or `make demo-private`.
demo-stop:
	$(PYTHON) wallet/scripts/devnet/devnet.py stop

# Stop the demo and archive .demo to .demo.bak.<time>; the next `make demo`
# creates (or imports, with WALLET_PHRASE) a fresh wallet.
demo-reset:
	$(PYTHON) wallet/scripts/devnet/devnet.py reset

# Live Sepolia (11155111): the real test network, no fork. State lives in
# ~/.pi/wallet-sepolia and ~/.pi/wallet-signer-sepolia. RPC= is your Sepolia
# RPC URL (asked for, hidden, when not given; reused afterwards). NO_TOR=1 is
# developer break-glass: the signer reaches the RPC without Tor.
LIVE_DIR ?= $(HOME)/.pi/wallet-sepolia
LIVE_ENV = $(LIVE_DIR)/env.sh
NO_TOR ?= 0
# REFRESH_POLICY=1 replaces a hand-edited live policy with the generated one (backup kept).
REFRESH_POLICY ?= 0
live-setup: deps
	@$(PYTHON) wallet/scripts/live/live.py setup --wallet-dir "$(LIVE_DIR)" \
		$(if $(strip $(RPC)),--rpc "$(RPC)") $(if $(filter 1,$(NO_TOR)),--no-tor) \
		$(if $(filter 1,$(REFRESH_POLICY)),--refresh-policy)

# Creates the shielded signer wallet and the public account from one recovery phrase.
live-init: deps
	@test -f "$(LIVE_ENV)" || { echo "error: run 'make live-setup' first."; exit 1; }
	@set -a; . "$(LIVE_ENV)"; set +a; \
		WALLET_SIGNER_PASSPHRASE="$$(cat "$$WALLET_SIGNER_PASSPHRASE_FILE")" \
		$(WITH_NODE) node wallet/scripts/pi-wallet.mjs init

# Deploys the vault and the 7702 Delegation Framework to Sepolia from the wallet's
# selected account, after a y/N on the terminal. SEED_VAULT=1 also deposits 5 USDC
# + 1 USDC yield. Resumable; a second run deploys nothing.
SEED_VAULT ?= 0
live-deploy: deps
	@test -f "$(LIVE_ENV)" || { echo "error: run 'make live-setup' and 'make live-init' first."; exit 1; }
	@test -f wallet/contracts/out/MockVault.sol/MockVault.json || $(WITH_NODE) forge build --root wallet/contracts
	@set -a; . "$(LIVE_ENV)"; set +a; \
		$(WITH_NODE) npx tsx wallet/scripts/live/deploy.ts $(if $(filter 1,$(SEED_VAULT)),--seed-vault)

# The x402 seller on this machine (127.0.0.1), settling on live Sepolia; payee is
# the wallet's "x402 merchant" account. `make live` picks it up while it runs.
live-x402: deps
	@test -f "$(LIVE_ENV)" || { echo "error: run 'make live-setup' and 'make live-init' first."; exit 1; }
	@set -a; . "$(LIVE_ENV)"; set +a; $(WITH_NODE) npx tsx wallet/scripts/live/x402.ts start

live-stop:
	@test -f "$(LIVE_ENV)" || { echo "nothing to stop: no live setup yet."; exit 0; }
	@set -a; . "$(LIVE_ENV)"; set +a; $(WITH_NODE) npx tsx wallet/scripts/live/x402.ts stop

# Re-runs live-setup (refreshes the Pi MCP entry and the signed policy from
# deployments.json / x402.json, checks RPC and Tor) and starts Pi.
live: live-setup
	$(call START_PI_ENV,$(LIVE_ENV),$(MODEL_FLAG))
