PYTHON ?= python3
PI ?= pi
NPM ?= npm
TEST_MODEL ?= hy4-flash-free
PI_FLAGS ?=
# WALLET=ours (default): this repo's wallet (new seed, encrypted HD keystore,
# shielded wallet on a simulated local pool, no ZK proofs and no privacy
# claim). WALLET=anvil: Anvil test key #0 with the shielded tools off.
WALLET ?= ours
# SHIELDED=devnet (default): the private demo's shielded tool flow on a
# simulated local pool (real token moves, no ZK proofs, no Tor). SHIELDED=mock:
# MockBackend, no chain at all. SHIELDED=off: no shielded tools. With
# WALLET=anvil use mock or off; devnet needs our wallet for the signer.
SHIELDED ?= devnet
# WALLET_PHRASE=<0600 file>: on the first `make demo`, use this recovery phrase
# for the demo wallet instead of generating one (test funds only).
WALLET_PHRASE ?=

# Re-installs whenever package.json or package-lock.json changes, so a fresh
# clone (or a dependency bump) never needs a manual `npm install`.
STAMP := node_modules/.install-stamp

.PHONY: help setup deps demo-start demo demo-private test demo-stop demo-reset

setup: deps

# Every command at every level: make targets here, then the wallet CLI guide
# (the same text as `/help` in Pi).
help:
	@echo "make targets:"
	@echo "  make setup                    install dependencies"
	@echo "  make demo                     local chain + your own new wallet + Pi"
	@echo "  make demo SHIELDED=mock       same, zk tools on the in-process mock (no chain)"
	@echo "  make demo SHIELDED=off        same, zk/shielded tools disabled"
	@echo "  make demo WALLET_PHRASE=FILE  same, but import your recovery phrase (0600 file) on the first run"
	@echo "  make demo WALLET=anvil        Anvil test key #0, shielded tools off"
	@echo "  make demo-private             real Railgun signer over Tor"
	@echo "  make demo-stop                stop the demo chain"
	@echo "  make demo-reset               stop and archive .demo (fresh wallet next time)"
	@echo "  make help                     this list"
	@echo ""
	@if [ -d node_modules ]; then $(NPM) run -s wallet -- help 2>/dev/null || \
		echo "Wallet commands: npm run wallet -- help (needs Node 22.13+, see .nvmrc)"; \
		else echo "Run 'make setup', then 'npm run wallet -- help' for wallet commands."; fi

deps: $(STAMP)

$(STAMP): package.json $(wildcard package-lock.json)
	@command -v $(NPM) >/dev/null 2>&1 || { echo "error: '$(NPM)' was not found on PATH; install Node 22.13+"; exit 1; }
	@if [ -f package-lock.json ]; then $(NPM) ci; else $(NPM) install; fi
	@touch $(STAMP)

demo-start: deps
	DEMO_WALLET=$(WALLET) DEMO_WALLET_PHRASE_FILE="$(WALLET_PHRASE)" DEMO_SHIELDED=$(SHIELDED) $(PYTHON) wallet/scripts/devnet/devnet.py start

# Public demo: Anvil + contracts + our wallet (funded with test ETH/USDC) +
# signed policy + contacts + project MCP config, then start Pi.
demo: deps
	DEMO_WALLET=$(WALLET) DEMO_WALLET_PHRASE_FILE="$(WALLET_PHRASE)" DEMO_SHIELDED=$(SHIELDED) $(PYTHON) wallet/scripts/devnet/devnet.py start
	@set -a; . "$(CURDIR)/.demo/env.sh"; set +a; \
		command -v $(PI) >/dev/null 2>&1 || { \
			echo "error: '$(PI)' was not found on PATH."; \
			echo "The devnet is set up; run: source $(CURDIR)/.demo/env.sh && $(PI) -e $(CURDIR)/index.ts"; \
			exit 1; \
		}; \
		$(PI) $(PI_FLAGS) -e "$(CURDIR)/index.ts"

# Private demo: shielded Railgun signer over a live Tor SOCKS proxy. Fails
# closed when Tor is not reachable; there is no direct-RPC fallback. Mirrors
# `make test` for PI/PI_FLAGS/TEST_MODEL and runs the same Pi model.
demo-private:
	PI="$(PI)" PI_FLAGS="$(PI_FLAGS)" TEST_MODEL="$(TEST_MODEL)" \
		bash "$(CURDIR)/wallet/scripts/demo-private.sh" start

test: deps
	DEMO_WALLET=$(WALLET) DEMO_WALLET_PHRASE_FILE="$(WALLET_PHRASE)" DEMO_SHIELDED=$(SHIELDED) $(PYTHON) wallet/scripts/devnet/devnet.py start
	@set -a; . "$(CURDIR)/.demo/env.sh"; set +a; \
		command -v $(PI) >/dev/null 2>&1 || { \
			echo "error: '$(PI)' was not found on PATH."; \
			echo "The devnet is set up; run: source $(CURDIR)/.demo/env.sh && $(PI) -e $(CURDIR)/index.ts"; \
			exit 1; \
		}; \
		$(PI) $(PI_FLAGS) --model $(TEST_MODEL) -e "$(CURDIR)/index.ts"


# Stop the Anvil process started by `make demo` or `make demo-private`.
demo-stop:
	$(PYTHON) wallet/scripts/devnet/devnet.py stop

# Stop the demo and archive .demo to .demo.bak.<time>; the next `make demo`
# creates (or imports, with WALLET_PHRASE) a fresh wallet.
demo-reset:
	$(PYTHON) wallet/scripts/devnet/devnet.py reset
