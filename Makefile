PYTHON ?= python3
PI ?= pi

.PHONY: demo demo-stop

# Full local setup: Anvil + MockUSDC + signed policy + contacts + accounts +
# project MCP config, then start Pi with the generated demo environment.
demo:
	$(PYTHON) wallet/scripts/devnet/devnet.py start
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
