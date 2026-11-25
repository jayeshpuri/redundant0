PYTHON ?= python3
PI ?= pi
TEST_MODEL ?= hy4-flash-free
PI_FLAGS ?=

.PHONY: demo-start demo demo-private test demo-stop

demo-start:
	$(PYTHON) wallet/scripts/devnet/devnet.py start

# Public demo: Anvil + MockUSDC + signed policy + contacts + accounts +
# project MCP config, then start Pi. Shielded tools are off
# (WALLET_SIGNER_ENABLED=0); there is no privacy claim and no Tor bypass.
demo:
	$(PYTHON) wallet/scripts/devnet/devnet.py start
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

test:
	$(PYTHON) wallet/scripts/devnet/devnet.py start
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
