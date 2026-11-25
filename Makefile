PYTHON ?= python3
PI ?= pi
NPM ?= npm
TEST_MODEL ?= hy4-flash-free
PI_FLAGS ?=
# WALLET=ours (default): this repo's wallet (new seed, encrypted HD keystore,
# shielded wallet on a simulated local pool, no ZK proofs and no privacy
# claim). WALLET=anvil: Anvil test key #0 with the shielded tools off.
WALLET ?= ours

# Re-installs whenever package.json or package-lock.json changes, so a fresh
# clone (or a dependency bump) never needs a manual `npm install`.
STAMP := node_modules/.install-stamp

.PHONY: setup deps demo-start demo demo-private test demo-stop

setup: deps

deps: $(STAMP)

$(STAMP): package.json $(wildcard package-lock.json)
	@command -v $(NPM) >/dev/null 2>&1 || { echo "error: '$(NPM)' was not found on PATH; install Node 22.13+"; exit 1; }
	@if [ -f package-lock.json ]; then $(NPM) ci; else $(NPM) install; fi
	@touch $(STAMP)

demo-start: deps
	DEMO_WALLET=$(WALLET) $(PYTHON) wallet/scripts/devnet/devnet.py start

# Public demo: Anvil + contracts + our wallet (funded with test ETH/USDC) +
# signed policy + contacts + project MCP config, then start Pi.
demo: deps
	DEMO_WALLET=$(WALLET) $(PYTHON) wallet/scripts/devnet/devnet.py start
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
	DEMO_WALLET=$(WALLET) $(PYTHON) wallet/scripts/devnet/devnet.py start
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
