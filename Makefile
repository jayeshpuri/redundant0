PYTHON ?= python3
PI ?= pi
TEST_MODEL ?= hy4-flash-free
PI_FLAGS ?=

.PHONY: demo-start demo test demo-stop

demo-start:
	$(PYTHON) megatron/scripts/devnet/devnet.py start

# Full local setup: Anvil + MockUSDC + signed policy + contacts + accounts +
# project MCP config, then start Pi with the generated demo environment.
demo:
	$(PYTHON) megatron/scripts/devnet/devnet.py start
	@set -a; . "$(CURDIR)/.demo/env.sh"; set +a; \
		command -v $(PI) >/dev/null 2>&1 || { \
			echo "error: '$(PI)' was not found on PATH."; \
			echo "The devnet is set up; run: source $(CURDIR)/.demo/env.sh && $(PI) -e $(CURDIR)/index.ts"; \
			exit 1; \
		}; \
		$(PI) $(PI_FLAGS) -e "$(CURDIR)/index.ts"

test:
	$(PYTHON) megatron/scripts/devnet/devnet.py start
	@set -a; . "$(CURDIR)/.demo/env.sh"; set +a; \
		command -v $(PI) >/dev/null 2>&1 || { \
			echo "error: '$(PI)' was not found on PATH."; \
			echo "The devnet is set up; run: source $(CURDIR)/.demo/env.sh && $(PI) -e $(CURDIR)/index.ts"; \
			exit 1; \
		}; \
		$(PI) $(PI_FLAGS) --model $(TEST_MODEL) -e "$(CURDIR)/index.ts"


# Stop the Anvil process started by `make demo`.
demo-stop:
	$(PYTHON) megatron/scripts/devnet/devnet.py stop
