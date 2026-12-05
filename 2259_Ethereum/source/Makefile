PYTHON ?= python3
# Use the Pi version installed by setup unless the caller selects another one.
PI ?= $(CURDIR)/node_modules/.bin/pi
NPM ?= npm
# Pi model for the demo. Empty = Pi's own default (whatever
# provider you are logged in to; set it in Pi with /model). To pin one, pass
# TEST_MODEL=provider/model, e.g. make demo TEST_MODEL=opencode/hy4-flash-free.
# Use provider/model: a bare name is ambiguous when several providers serve it.
TEST_MODEL ?=
MODEL_FLAG = $(if $(strip $(TEST_MODEL)),--model $(TEST_MODEL))
PI_FLAGS ?=
# The demo runs on live Sepolia (11155111): the wallet (created on the first
# run, fund it from a faucet), and the real Railgun engine and POI nodes.
# Wallet traffic uses Tor by default; a saved `/tor off` preference selects
# public-only direct mode.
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
# ZKAPI_JOIN=1: set zkAPI up without asking when it is not set up on this
# machine (make demo otherwise asks once, in a terminal); ZKAPI_JOIN=0: never ask.
ZKAPI_JOIN ?=
export ZKAPI_JOIN
# zkAPI is on by default: `make demo` also starts our zkAPI operator (when
# deployed), gives Pi the zkapi-clientd MCP server (zkapi_delegate,
# zkapi_list_models) and sends Decision Hook's Jev checks through it. Without a
# deployment or client profile the demo runs without it. ZKAPI=0 turns it off.
ZKAPI ?= 1
# ZKAPI_PUBLIC_URL=https://<name>: the public HTTPS origin in front of the
# operator gateway (127.0.0.1:8480); zkapi-clientd reaches the operator only there.
ZKAPI_PUBLIC_URL ?=
ZKAPI_HOME ?= $(HOME)/.pi/wallet/zkapi
# Seconds clientd reuses one zkAPI key (max 300): requests in the window share
# a key, so the provider can link them to each other (not to you). 0 = a fresh
# key per request (about a minute each, too slow for Decision Hook through zkAPI).
# Delegations always take a fresh key.
ZKAPI_KEY_REUSE ?= 300
DEMO_WALLET_DIR ?= $(HOME)/.pi/wallet
DEMO_ENV = $(DEMO_WALLET_DIR)/env.sh

# Re-installs whenever package.json or package-lock.json changes, so a fresh
# clone (or a dependency bump) never needs a manual `npm install`.
STAMP := node_modules/.install-stamp

.PHONY: setup demo llm-build llm-download llm-up llm-down llm-status kev-up kev-down kev-status zkapi-build zkapi-deploy zkapi-up zkapi-down zkapi-status zkapi-client-config zkapi-tunnel zkapi-cloud zkapi-cloud-status zkapi-join zkapi-password zkapi-password-show

setup: $(STAMP)

$(STAMP): package.json $(wildcard package-lock.json)
	@$(WITH_NODE) sh -c 'command -v "$$1" >/dev/null 2>&1 || { \
		echo "error: $$1 was not found on PATH; install Node.js with npm." >&2; exit 1; }; \
		if [ -f package-lock.json ]; then exec "$$1" ci --include=dev; else exec "$$1" install --include=dev; fi' sh "$(NPM)"
	@$(WITH_NODE) node packages/wallet/scripts/check-env.mjs --deps
	@touch $(STAMP)

# with-node22.sh: Node 22.18+ (via nvm if needed) and Foundry on PATH, for the
# setup and for Pi, so the wallet MCP server Pi spawns gets the right node too.
WITH_NODE = bash "$(CURDIR)/packages/wallet/scripts/with-node22.sh"
# live.py: env, networks, wallet (first run), signed policy, zkAPI MCP entry.
DEMO_SETUP = $(WITH_NODE) $(PYTHON) packages/wallet/scripts/live/live.py setup --wallet-dir "$(DEMO_WALLET_DIR)" \
	$(if $(strip $(RPC)),--rpc "$(RPC)") $(if $(strip $(WALLET_PHRASE)),--wallet-phrase "$(WALLET_PHRASE)") \
	$(if $(strip $(BROADCAST)),--broadcast "$(BROADCAST)") \
	$(if $(filter 1,$(REFRESH_POLICY)),--refresh-policy) \
	$(if $(filter 1,$(ZKAPI)),--zkapi --zkapi-home "$(ZKAPI_HOME)")
# With zkAPI on and a configured client, Decision Hook (Jev) also goes through
# zkAPI: its checks are paid from the private note instead of your OpenRouter
# account. Without a client profile Decision Hook stays on your OpenRouter key (it
# would otherwise ask for approval on every tool call). DECISION_HOOK_ZKAPI=0 keeps
# Decision Hook on your own OpenRouter key.
# OPTIMUS_ZKAPI is the pre-rename name of the same switch; still honoured.
DECISION_HOOK_ZKAPI ?= $(if $(OPTIMUS_ZKAPI),$(OPTIMUS_ZKAPI),1)
# A finished client setup (packages/zkapi/scripts/join.mjs clientReady): config.json
# plus the setup marker or a saved Sepolia password. A setup that stopped
# half-way must not route Decision Hook to a clientd that cannot start.
ZKAPI_CLIENT_READY = [ -f "$(ZKAPI_HOME)/client/config.json" ] && { [ -f "$(ZKAPI_HOME)/client-setup-complete" ] || [ -f "$(ZKAPI_HOME)/client/sepolia-password" ]; }
# A saved `/tor off` (make demo's Tor question, or /tor off in Pi): zkAPI only
# works over Tor, so make demo then skips it.
TOR_OFF = python3 -c 'import json,sys; v=json.load(open(sys.argv[1])); sys.exit(0 if v.get("enabled") is False else 1)' "$(DEMO_WALLET_DIR)/tor.json" 2>/dev/null
DECISION_HOOK_ZKAPI_ENV = $(if $(filter 1,$(ZKAPI)),$(if $(filter 1,$(DECISION_HOOK_ZKAPI)),if $(ZKAPI_CLIENT_READY) && ! $(TOR_OFF) && [ "$${ZKAPI_NOTE_FUNDED:-0}" = 1 ]; then export DECISION_HOOK_VIA_ZKAPI=1 ZKAPI_HOME="$(ZKAPI_HOME)"; fi;))
# Opens Pi on the env written by live.py.
# Pi starts in the user's home directory, not in this repository: the agent
# works where the user's files are, and never sees the code, tests or results
# as its project. The plugin and its skills are loaded by absolute path; the
# zkAPI MCP server comes from PI_ZKAPI_MCP in env.sh (packages/zkapi/src/mcp-server.ts).
PI_BIN = $(if $(filter /%,$(PI)),$(PI),$(if $(findstring /,$(PI)),$(CURDIR)/$(PI),$(PI)))
define START_PI
	@set -a; . "$(DEMO_ENV)"; set +a; $(DECISION_HOOK_ZKAPI_ENV) \
		cd "$$HOME" && $(WITH_NODE) sh -c 'command -v "$$0" >/dev/null 2>&1 || { \
			echo "error: cannot run Pi at $$0; rerun make setup after removing node_modules/.install-stamp, or set PI=/path/to/pi." >&2; \
			exit 1; }; exec "$$0" "$$@"' "$(PI_BIN)" $(PI_FLAGS) $(1) -e "$(CURDIR)/index.ts" --skill "$(CURDIR)/.pi/skills"
endef

# Live Sepolia: wallet + real Railgun ZK + signed policy and Pi.
# Wallet traffic uses Tor and fails closed unless the user saved `/tor off`.
# First step, ensure-tor.sh: a running Tor is used as it is; otherwise it asks
# whether to set Tor up (sudo may ask) or continue without it (saved as /tor
# off; zkAPI is then skipped). TOR=1 / TOR=0 answer without asking.
demo: setup
	@ZKAPI="$(ZKAPI)" TOR="$(TOR)" DEMO_WALLET_DIR="$(DEMO_WALLET_DIR)" $(WITH_NODE) bash packages/wallet/scripts/ensure-tor.sh
	$(if $(filter 1,$(ZKAPI)),@if $(TOR_OFF); then echo "zkAPI: skipped (Tor is off and zkAPI only works over Tor; /tor on in Pi or make demo TOR=1)"; else $(ZKAPI_NODE) packages/zkapi/scripts/join.mjs --ask || echo "zkAPI: setup did not finish (see above); the demo continues without it. make zkapi-join retries."; fi)
	$(if $(filter 1,$(ZKAPI)),@if ! $(TOR_OFF); then { test -f "$(ZKAPI_HOME)/operator/trusted.json" || test -f "$(ZKAPI_HOME)/operator/remote.json"; } && $(ZKAPI_NODE) packages/zkapi/scripts/operator.mjs up $(ZKAPI_RPC) $(ZKAPI_INDEXER_RPC) || echo "zkAPI: operator not deployed or not started (make zkapi-deploy, make zkapi-status); the demo continues without it"; fi)
	@$(DEMO_SETUP)
	$(call START_PI,$(MODEL_FLAG))
# Graceful closure: the demo started zkapi-clientd serve for this Pi session;
# when Pi exits, stop it (TERM, then KILL after a wait) so the local API port
# is released instead of surviving with credentials a later setup cannot
# authenticate. make demo starts it again.
	$(if $(filter 1,$(ZKAPI)),@if ! $(TOR_OFF); then $(ZKAPI_NODE) packages/zkapi/scripts/operator.mjs clientd-stop || true; fi)

# Local TurboQuant llama.cpp server; see packages/localllm/README.md.
# The 4B default fits smaller laptops. LLM_PRESET=original selects the
# localllm recipe's 35B MoE model (22.3 GB model file; needs ample RAM).
LLM_PRESET ?= small
LLM_PORT ?= 8080
LLM_HOME ?= $(HOME)/.pi/llm
LLM_ENV = LLM_PRESET="$(LLM_PRESET)" LLM_PORT="$(LLM_PORT)" LLM_HOME="$(LLM_HOME)"
LLM_CMD = $(LLM_ENV) $(WITH_NODE) node packages/localllm/llm.mjs
llm-build:
	$(LLM_CMD) build
llm-download:
	$(LLM_CMD) download
llm-up:
	$(LLM_CMD) up
llm-down:
	$(LLM_CMD) down
llm-status:
	$(LLM_CMD) status

KEV_PORT ?= 8009
KEV_HOME ?= $(LLM_HOME)/kev-1.0
KEV_CMD = KEV_PORT="$(KEV_PORT)" KEV_HOME="$(KEV_HOME)" $(WITH_NODE) node packages/localllm/kev.mjs
kev-up:
	$(KEV_CMD) up
kev-down:
	$(KEV_CMD) down
kev-status:
	$(KEV_CMD) status

# ---------------------------------------------------------------- zkAPI
# Our own zkAPI vault + operator on Sepolia (docs/zkapi-operations.md). State and
# secrets live in $(ZKAPI_HOME) (0700), never in this repository.
ZKAPI_NODE = ZKAPI_HOME="$(ZKAPI_HOME)" $(WITH_NODE) node
ZKAPI_RPC = $(if $(strip $(RPC)),--rpc "$(RPC)")
ZKAPI_INDEXER_RPC = $(if $(strip $(INDEXER_RPC)),--indexer-rpc "$(INDEXER_RPC)")
ZKAPI_BIN = $(ZKAPI_HOME)/bin

# Rust operator binaries (dev proving setup) and, once the profiles exist,
# our patched zkapi-clientd (scratch copy; zkapi/ stays unmodified).
zkapi-build: setup
	@test -f zkapi/Cargo.toml || git submodule update --init zkapi
	cd zkapi && cargo build --release --locked -p zkapi-cli -p zkapi-indexerd -p zkapi-companion --features zkapi-proof/dev-setup
	@if [ -f "$(ZKAPI_HOME)/deployment-public.json" ]; then ZKAPI_HOME="$(ZKAPI_HOME)" bash packages/zkapi/scripts/build-client.sh; \
	else echo "zkapi-clientd: not built yet: needs the profiles from make zkapi-deploy ZKAPI_PUBLIC_URL=https://<name>"; fi

# One time: the contracts (needs $(ZKAPI_HOME)/operator/deployer.key, ~0.5
# test ETH), then the profiles once ZKAPI_PUBLIC_URL is known.
zkapi-deploy: setup
	@test -f "$(ZKAPI_HOME)/operator/deployment.json" || $(ZKAPI_NODE) packages/zkapi/scripts/deploy.mjs contracts $(ZKAPI_RPC)
	@if [ -n "$(strip $(ZKAPI_PUBLIC_URL))" ] || [ -f "$(ZKAPI_HOME)/operator/public-url.txt" ]; then \
		$(ZKAPI_NODE) packages/zkapi/scripts/deploy.mjs profiles $(if $(strip $(ZKAPI_PUBLIC_URL)),--public-url "$(ZKAPI_PUBLIC_URL)") $(ZKAPI_RPC); \
	else echo "profiles: pass ZKAPI_PUBLIC_URL=https://<name> (the HTTPS origin in front of the gateway)"; fi

# Indexer + server (server needs openrouter-management.key) + gateway.
zkapi-up: setup
	$(ZKAPI_NODE) packages/zkapi/scripts/operator.mjs up $(ZKAPI_RPC) $(ZKAPI_INDEXER_RPC)

zkapi-down:
	@$(ZKAPI_NODE) packages/zkapi/scripts/operator.mjs down

# A new public URL (a Cloudflare quick tunnel gets a new one every start):
# stop, new profiles (same contracts, same client RPC), rebuild the client,
# re-pin its profile (only URL/RPC may differ), start, check.
#   make zkapi-tunnel URL=https://<words>.trycloudflare.com
# RPC= is the operator's RPC as for zkapi-up; CLIENT_RPC= changes the
# client's (default: keep the current profile's).
# Require a shared testnet password on our operator (only people we give it
# to can buy keys with test ETH): creates it (0600) or ROTATE=1 makes a new
# one, saves it for our own client, restarts. A cloud operator gets it with
# the next make zkapi-cloud.
zkapi-password: setup
	$(ZKAPI_NODE) packages/zkapi/scripts/deploy.mjs password $(if $(filter 1,$(ROTATE)),--rotate)
	@$(ZKAPI_NODE) packages/zkapi/scripts/operator.mjs down
	@$(ZKAPI_NODE) packages/zkapi/scripts/operator.mjs up $(ZKAPI_RPC) $(ZKAPI_INDEXER_RPC)
	@if [ -f "$(ZKAPI_HOME)/operator/remote.json" ]; then echo "cloud operator: run make zkapi-cloud HOST=… again to send the password to the VM"; fi

# Prints the password, for you to hand to the people you let in.
zkapi-password-show:
	@$(ZKAPI_NODE) packages/zkapi/scripts/deploy.mjs password --show

# Move the operator to a cloud VM (Ubuntu 24.04 x86_64, ports 22/80/443 open,
# key-based SSH with passwordless sudo). HTTPS on <ip>.sslip.io (or DOMAIN=),
# no tunnel. This laptop then runs only zkapi-clientd. Run again to update.
#   make zkapi-cloud HOST=ubuntu@203.0.113.7 [DOMAIN=zkapi.example.org]
zkapi-cloud: setup
	@test -n "$(strip $(HOST))" || { echo "usage: make zkapi-cloud HOST=ubuntu@<vm ip> [DOMAIN=zkapi.example.org]"; exit 2; }
	$(ZKAPI_NODE) packages/zkapi/scripts/cloud.mjs deploy --host "$(HOST)" $(if $(strip $(DOMAIN)),--domain "$(DOMAIN)") $(if $(filter 1,$(YES)),--yes)

zkapi-cloud-status:
	@$(ZKAPI_NODE) packages/zkapi/scripts/cloud.mjs status

# Anyone else, against our cloud operator (packages/zkapi/deployments/sepolia-pi.json):
# builds the client, sets up their own zkAPI wallet, starts it. Then make demo.
zkapi-join: setup
	$(ZKAPI_NODE) packages/zkapi/scripts/join.mjs

zkapi-tunnel: setup
	@test -n "$(strip $(URL))" || { echo "usage: make zkapi-tunnel URL=https://<name>.trycloudflare.com (the URL cloudflared printed)"; exit 2; }
	@$(ZKAPI_NODE) packages/zkapi/scripts/operator.mjs down
	$(ZKAPI_NODE) packages/zkapi/scripts/deploy.mjs profiles --public-url "$(URL)" $(if $(strip $(CLIENT_RPC)),--rpc "$(CLIENT_RPC)")
	ZKAPI_HOME="$(ZKAPI_HOME)" bash packages/zkapi/scripts/build-client.sh
	$(ZKAPI_NODE) packages/zkapi/scripts/deploy.mjs repin
	$(ZKAPI_NODE) packages/zkapi/scripts/operator.mjs up $(ZKAPI_RPC) $(ZKAPI_INDEXER_RPC)
	@$(MAKE) --no-print-directory zkapi-status

zkapi-status:
	@$(ZKAPI_NODE) packages/zkapi/scripts/operator.mjs status
	@if [ -x "$(ZKAPI_BIN)/zkapi-clientd" ] && [ -f "$(ZKAPI_HOME)/client/config.json" ]; then \
		"$(ZKAPI_BIN)/zkapi-clientd" --config-dir "$(ZKAPI_HOME)/client" withdraw --allow-expensive-gas=false 2>/dev/null | sed -n '1,5p' | sed 's/^/note      /'; \
	else echo "note      no zkapi-clientd profile yet (make zkapi-client-config)"; fi

# Once, interactive: wallet setup for our deployment, with Tor routing from the
# start (delegation refuses to run without tor://; Tor must not set
# NoIsolateSOCKSAuth). The route must be set before setup: its first step
# checks the Sepolia password with the operator, and on a network that
# intercepts TLS (a firewall re-signing certificates) a direct HTTPS check
# fails before the password is ever asked. Re-running it resumes a setup that
# stopped half-way (the existing config is updated, then setup continues).
zkapi-client-config:
	@test -x "$(ZKAPI_BIN)/zkapi-clientd" || { echo "error: run make zkapi-build first"; exit 1; }
	install -d -m 700 "$(ZKAPI_HOME)/client"
	PI_ZKAPI_DEFER_FUNDING=1 "$(ZKAPI_BIN)/zkapi-clientd" --config-dir "$(ZKAPI_HOME)/client" config --setup --network sepolia \
		--zkapi-binary "$(ZKAPI_BIN)/zkapi-walletd" --proof-setup-dir "$(ZKAPI_BIN)/v2-concession-dev" \
		--relay-url tor://127.0.0.1:9050 --web-search=false --key-reuse-window-seconds $(ZKAPI_KEY_REUSE)
	@touch "$(ZKAPI_HOME)/client-setup-complete"
