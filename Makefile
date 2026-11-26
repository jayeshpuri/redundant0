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

.PHONY: help setup deps demo-start demo demo-private test simple demo-stop demo-reset

setup: deps

# Every command at every level: make targets here, then the wallet CLI guide
# (the same text as `/help` in Pi).
help:
	@echo "make targets:"
	@echo "  make setup                    install dependencies"
	@echo "  make demo                     Sepolia fork + real Railgun ZK + your own new wallet + Pi (no Tor)"
	@echo "  make demo SHIELDED=mock       same, zk tools on the in-process mock (no chain)"
	@echo "  make demo SHIELDED=off        same, zk/shielded tools disabled"
	@echo "  make demo WALLET_PHRASE=FILE  same, but import your recovery phrase (0600 file) on the first run"
	@echo "  make demo WALLET=anvil        Anvil test key #0, shielded tools off"
	@echo "  make demo-private             the same demo with Tor (fails closed without Tor)"
	@echo "  make simple                   reuse the last demo env, start Pi only (hy4-flash-free; SIMPLE_MODEL= to change)"
	@echo "  make demo-start [TOR=1]       set the demo up without opening Pi"
	@echo "  make demo-stop                stop the fork, POI node, x402 seller and Tor"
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

# with-node22.sh: Node 22.13+ (via nvm if needed) and Foundry on PATH, for the
# setup and for Pi, so the wallet MCP server Pi spawns gets the right node too.
WITH_NODE = bash "$(CURDIR)/wallet/scripts/with-node22.sh"
DEMO_SETUP = DEMO_WALLET=$(WALLET) DEMO_WALLET_PHRASE_FILE="$(WALLET_PHRASE)" DEMO_SHIELDED=$(SHIELDED) $(WITH_NODE) $(PYTHON) wallet/scripts/devnet/devnet.py start
# Opens Pi on the demo env written by devnet.py.
define START_PI
	@set -a; . "$(CURDIR)/.demo/env.sh"; set +a; \
		$(WITH_NODE) sh -c 'command -v "$$0" >/dev/null 2>&1 || { \
			echo "error: $$0 was not found on PATH."; \
			echo "The demo is set up; run: source $(CURDIR)/.demo/env.sh && $$0 -e $(CURDIR)/index.ts"; \
			exit 1; }; exec "$$0" "$$@"' $(PI) $(PI_FLAGS) $(1) -e "$(CURDIR)/index.ts"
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
SIMPLE_MODEL ?= $(if $(strip $(TEST_MODEL)),$(TEST_MODEL),hy4-flash-free)

# Fast UI iteration: reuse the last demo env and start Pi only. No fork,
# contracts, POI, Tor or wallet setup; run `make demo` once first.
simple: deps
	@test -f "$(CURDIR)/.demo/env.sh" || { \
		echo "error: no demo env yet. Run 'make demo' once first."; \
		exit 1; \
	}
	@set -a; . "$(CURDIR)/.demo/env.sh"; set +a; \
		if command -v curl >/dev/null 2>&1 && [ -n "$$EVM_RPC_URL" ]; then \
			curl -sf -m 1 -X POST "$$EVM_RPC_URL" -H 'content-type: application/json' \
				-d '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' >/dev/null \
				|| echo "warning: $$EVM_RPC_URL is not responding; wallet tools will fail (run make demo)."; \
		fi
	@set -a; . "$(CURDIR)/.demo/env.sh"; set +a; \
		if command -v curl >/dev/null 2>&1 && curl -sf -m 1 -X POST "$$EVM_RPC_URL" \
			-H 'content-type: application/json' \
			-d '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' >/dev/null; then \
			node wallet/scripts/mcp/probe.mjs 2>/dev/null \
			| node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{process.exit(JSON.parse(d).status?.policy?.available?0:1)}catch{process.exit(1)}})' \
			|| echo "warning: the demo policy is invalid or stale; run 'make demo-start' to re-sign it."; \
		fi
	$(call START_PI,--model $(SIMPLE_MODEL))


# Stop the fork, POI node, x402 seller and Tor started by `make demo` or `make demo-private`.
demo-stop:
	$(PYTHON) wallet/scripts/devnet/devnet.py stop

# Stop the demo and archive .demo to .demo.bak.<time>; the next `make demo`
# creates (or imports, with WALLET_PHRASE) a fresh wallet.
demo-reset:
	$(PYTHON) wallet/scripts/devnet/devnet.py reset
