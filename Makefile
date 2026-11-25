PYTHON ?= python3
PI ?= pi
NPM ?= npm
# WALLET=ours (default): this repo's wallet (new seed, encrypted HD keystore,
# shielded wallet on a simulated local pool). WALLET=anvil: Anvil test key #0.
WALLET ?= ours

# Re-installs whenever package.json or package-lock.json changes, so a fresh
# clone (or a dependency bump) never needs a manual `npm install`.
STAMP := node_modules/.install-stamp

.PHONY: setup deps demo demo-stop

setup: deps

deps: $(STAMP)

$(STAMP): package.json $(wildcard package-lock.json)
	@command -v $(NPM) >/dev/null 2>&1 || { echo "error: '$(NPM)' was not found on PATH; install Node 22.13+"; exit 1; }
	@if [ -f package-lock.json ]; then $(NPM) ci; else $(NPM) install; fi
	@touch $(STAMP)

# Full local setup: Anvil + contracts + our wallet (funded with test ETH/USDC)
# + signed policy + contacts + project MCP config, then start Pi.
demo: deps
	DEMO_WALLET=$(WALLET) $(PYTHON) wallet/scripts/devnet/devnet.py start
	@set -a; . "$(CURDIR)/.demo/env.sh"; set +a; \
		command -v $(PI) >/dev/null 2>&1 || { \
			echo "error: '$(PI)' was not found on PATH."; \
			echo "The devnet is set up; run: source $(CURDIR)/.demo/env.sh && $(PI) -e $(CURDIR)/index.ts"; \
			exit 1; \
		}; \
		$(PI) -e "$(CURDIR)/index.ts"

# Stop the Anvil process started by `make demo`.
demo-stop:
	$(PYTHON) wallet/scripts/devnet/devnet.py stop
