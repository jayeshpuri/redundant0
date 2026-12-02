#!/usr/bin/env bash
# Build our zkapi-clientd for our own Sepolia vault (plan Z3).
#
# bumblebee/ (git submodule, ethereum/zkapi pinned at 6fb229af) is never modified:
# bumblebee/zkapi-clientd is copied to a scratch
# directory, patched there, built, and the scratch copy is deleted. Output in
# ~/.pi/wallet/zkapi/bin (0700): zkapi-clientd, zkapi-walletd and the dev
# proving setup v2-concession-dev.
#
# Patches (each checked to apply exactly once, else the build stops):
#   1. internal/zkapi/deployments/sepolia.json ← our clientd profile
#      (deploy.mjs profiles), which clientd embeds.
#   2. the deployment display map gets our deployment ID ("zkAPI (Pi operator)").
#   3. (none: clientd requires its companion to report
#      require_oa_org_key_source=true and starts it that way, so that setting
#      stays. Accepting our serverd's direct OpenRouter leases needs a change
#      in zkapi-walletd itself; see docs/zkapi-operations.md.)
#   4. the local funding requests (address status, deposit approve, resume)
#      wait 10 minutes, like the quote and withdrawal requests already do,
#      instead of 75 s. Over Tor every RPC call opens a fresh circuit (4-7 s),
#      and a deposit approval makes about ten of them; at 75 s the request was
#      cancelled before signing and serve retried forever.
#   5. a payment-RPC call the RPC did not answer (timeout, connection error,
#      non-200) is retried up to 3 times, 1 s apart, as clientd already does on
#      its exit path. About 1 in 10 Tor circuits is too slow for the 20 s
#      per-call limit, and one failure among a deposit's ~10 calls failed the
#      whole deposit. eth_sendRawTransaction is never retried, and an answer
#      the RPC refused (a JSON-RPC error) stays final.
#   6. serve's deposit loop prints why a quote refresh or an approval failed
#      (the handler's own sanitized error) instead of hiding it.
#   7. a payment quote stays valid 5 minutes instead of 30 s. Approving it
#      makes several RPC calls over Tor before it checks the quote, which took
#      longer than 30 s, so every deposit failed with "the network fee quote
#      changed or expired". The nonce, amount and fee-ceiling checks against
#      current fees stay as they are.
#   8. the deployment check's read-only RPC calls (eth_chainId, eth_getCode,
#      eth_call) retry up to 3 times when the RPC does not answer, like 5.
#   9. the local API gains POST /v1/decisions (packages/zkapi/scripts/clientd/): one
#      OpenRouter Decisions API request (Jev, for Pi's Optimus guard) sent
#      with a zkAPI key, the way /v1/chat/completions is, so Optimus checks
#      are paid from the note instead of the user's own OpenRouter account.
#  10. with PI_ZKAPI_DEFER_FUNDING=1 (make zkapi-client-config sets it), the
#      setup wizard saves the configuration and the Sepolia password but does
#      not wait for a deposit: it used to watch the funding address until ETH
#      arrived, so a user without test ETH could never get through make demo
#      (Ctrl+C stops make too). `zkapi-clientd serve` opens the note when ETH
#      reaches the funding address, and /zkapi fund in Pi sends it.
#   W. zkapi-walletd is built from a scratch copy of the Rust workspace (into
#      $ZKAPI_HOME/build/rust-target) with one change: it accepts direct
#      OpenRouter leases from our own serverd. clientd requires its companion
#      to run with require_oa_org_key_source=true, and that setting also
#      refused every lease whose key source is "openrouter", which is what our
#      serverd mints from our management key. OA-org leases are unchanged.
#  W2. the same walletd hands such a lease to clientd's bridge (/oa/v1/lease)
#      without OA key evidence. That evidence is signed by OA's own station
#      and org keys and checked against OA's verifier, so no other operator
#      can produce it; the lease was already marked verified when parsed as
#      key source "openrouter". OA-org leases still need their evidence.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
BB="$ROOT/bumblebee"
ZK="${ZKAPI_HOME:-$HOME/.pi/wallet/zkapi}"
BIN="$ZK/bin"
PROFILE="$ZK/deployment-public.json"
RUST_TARGET="$ZK/build/rust-target"   # our own target dir: bumblebee/target keeps the stock binaries
WALLETD="$RUST_TARGET/release/zkapi-walletd"

die() { echo "error: $*" >&2; exit 1; }

# bumblebee/ is a git submodule pinned to ethereum/zkapi@6fb229af (.gitmodules):
# fetched on first use, so a plain clone of this repository needs nothing extra.
if [ ! -f "$BB/Cargo.toml" ]; then
  echo "fetching bumblebee/ (ethereum/zkapi at the pinned commit)…"
  git -C "$ROOT" submodule update --init bumblebee || die "could not fetch bumblebee/: git submodule update --init bumblebee"
fi

[ -f "$PROFILE" ] || die "no clientd profile at $PROFILE; run: make zkapi-deploy ZKAPI_PUBLIC_URL=https://<your-name>"
command -v go >/dev/null 2>&1 || die "go is not on PATH (Go 1.25+)"

DEPLOYMENT_ID="$(node -e 'const p=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(p.deployment_status!=="deployed"||!/^[a-z0-9][a-z0-9.-]{2,127}$/.test(p.deployment_id||"")) process.exit(1); process.stdout.write(p.deployment_id)' "$PROFILE")" \
  || die "$PROFILE is not a deployed clientd profile"

SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/zkapi-clientd-build.XXXXXX")"
trap 'rm -rf "$SCRATCH"' EXIT
SRC="$SCRATCH/zkapi-clientd"
mkdir -p "$SRC"
# Everything but prebuilt binaries.
(cd "$BB/zkapi-clientd" && tar --exclude=./bin -cf - .) | (cd "$SRC" && tar -xf -)

# 1. Our deployment manifest.
cp "$PROFILE" "$SRC/internal/zkapi/deployments/sepolia.json"

# 2-8. Source patches, verified.
node - "$SRC" "$DEPLOYMENT_ID" <<'EOF'
const fs = require("fs");
const [src, id] = process.argv.slice(2);
function patch(file, from, to, label) {
  const path = `${src}/${file}`;
  const text = fs.readFileSync(path, "utf8");
  const count = text.split(from).length - 1;
  if (count !== 1) { console.error(`error: patch "${label}" expected 1 match in ${file}, found ${count}`); process.exit(1); }
  fs.writeFileSync(path, text.replace(from, to));
}
patch("internal/zkapi/deployments.go",
  "var deploymentDisplay = map[string]string{\n",
  `var deploymentDisplay = map[string]string{\n\t${JSON.stringify(id)}: "zkAPI (Pi operator)",\n`,
  "display name");
patch("cmd/zkapi-clientd/fund.go",
  "Timeout: 75 * time.Second,",
  "Timeout: 10 * time.Minute,",
  "funding request timeout over Tor");
patch("internal/zkapi/address_funding.go",
  "\tif !config.exitOnly {\n\t\treturn h.addressRPCAt(ctx, config.RPC, method, params)\n\t}\n",
  "\tif !config.exitOnly {\n" +
  "\t\tfor attempt := 0; ; attempt++ {\n" +
  "\t\t\traw, refused, err := h.addressRPCAt(ctx, config.RPC, method, params)\n" +
  "\t\t\tif !errors.Is(err, errAddressRPCUnavailable) || method == \"eth_sendRawTransaction\" || attempt == 3 {\n" +
  "\t\t\t\treturn raw, refused, err\n" +
  "\t\t\t}\n" +
  "\t\t\tselect {\n" +
  "\t\t\tcase <-ctx.Done():\n" +
  "\t\t\t\treturn raw, refused, err\n" +
  "\t\t\tcase <-time.After(time.Second):\n" +
  "\t\t\t}\n" +
  "\t\t}\n" +
  "\t}\n",
  "retry unanswered payment-RPC reads over Tor");
patch("cmd/zkapi-clientd/guided_funding.go",
  'setupProgress(ui, "Checking saved deposit progress after an interrupted response.")',
  'setupProgress(ui, "Checking saved deposit progress after an interrupted response (%v).", approveErr)',
  "show why a deposit approval failed");
patch("cmd/zkapi-clientd/guided_funding.go",
  'setupProgress(ui, "Could not refresh the funding quote; retrying without authorizing a transaction.")',
  'setupProgress(ui, "Could not refresh the funding quote (%v); retrying without authorizing a transaction.", err)',
  "show why a funding quote failed");
patch("internal/zkapi/address_quote.go",
  "ExpiresAt: time.Now().Add(30 * time.Second).UnixMilli()",
  "ExpiresAt: time.Now().Add(5 * time.Minute).UnixMilli()",
  "payment quote lifetime over Tor");
patch("internal/zkapi/deployment_checks.go",
  "func (r rpcCaller) call(ctx context.Context, method string, params []any, result any) error {\n",
  "func (r rpcCaller) call(ctx context.Context, method string, params []any, result any) error {\n" +
  "\tvar err error\n" +
  "\tfor attempt := 0; attempt < 4; attempt++ {\n" +
  "\t\tif err = r.callOnce(ctx, method, params, result); err == nil || !strings.HasSuffix(err.Error(), \" is unavailable\") || ctx.Err() != nil {\n" +
  "\t\t\treturn err\n" +
  "\t\t}\n" +
  "\t\tselect {\n" +
  "\t\tcase <-ctx.Done():\n" +
  "\t\t\treturn err\n" +
  "\t\tcase <-time.After(time.Second):\n" +
  "\t\t}\n" +
  "\t}\n" +
  "\treturn err\n" +
  "}\n\n" +
  "func (r rpcCaller) callOnce(ctx context.Context, method string, params []any, result any) error {\n",
  "retry unanswered deployment-check reads over Tor");
patch("cmd/zkapi-clientd/main.go",
  "Handler: server.LogRequests(api, logger),",
  "Handler: server.LogRequests(withDecisions(api, wallet, c.APIKey, c.RequireAPIKey), logger),",
  "POST /v1/decisions for Pi's Optimus guard");
patch("cmd/zkapi-clientd/guided_funding.go",
  '\t"net/http"\n\t"strconv"\n',
  '\t"net/http"\n\t"os"\n\t"strconv"\n',
  "deferred funding: import os");
patch("cmd/zkapi-clientd/guided_funding.go",
  "func runGuidedFunding(ctx context.Context, c config.Config, usdText, _ string, ui setupPrompter) error {\n",
  "func runGuidedFunding(ctx context.Context, c config.Config, usdText, _ string, ui setupPrompter) error {\n" +
  "\t// Pi operator, patch 10 (packages/zkapi/scripts/build-client.sh): make demo must\n" +
  "\t// finish without test ETH. serve opens the note when ETH reaches the funding\n" +
  "\t// address; /zkapi fund in Pi sends it.\n" +
  "\tif os.Getenv(\"PI_ZKAPI_DEFER_FUNDING\") == \"1\" {\n" +
  "\t\tui.Printf(\"Funding skipped for now: configuration and password are saved. Fund the private note later from Pi with /zkapi fund 0.005; zkapi-clientd serve deposits what arrives at its funding address.\\n\")\n" +
  "\t\treturn nil\n" +
  "\t}\n",
  "deferred funding");
EOF

# 9. The /v1/decisions route (our own files, see their headers).
cp "$ROOT/packages/zkapi/scripts/clientd/decisions.go" "$SRC/internal/zkapi/decisions.go"
cp "$ROOT/packages/zkapi/scripts/clientd/decisions_route.go" "$SRC/cmd/zkapi-clientd/decisions_route.go"
cp "$ROOT/packages/zkapi/scripts/clientd/decisions_test.go" "$SRC/internal/zkapi/decisions_test.go"
cp "$ROOT/packages/zkapi/scripts/clientd/decisions_route_test.go" "$SRC/cmd/zkapi-clientd/decisions_route_test.go"
echo "testing the /v1/decisions patch…"
(cd "$SRC" && go test -count=1 ./internal/zkapi -run '^(TestDecideSendsTheBodyWithAZkapiKeyToTheDecisionsAPI|TestDecideRejectsAMissingModelBeforeAnyLease|TestDecisionsURLFromTheInferenceBase)$' \
  && go test -count=1 ./cmd/zkapi-clientd -run '^TestDecisionsRouteRefusesBeforePaying$') >/dev/null \
  || die "the /v1/decisions patch failed its tests (packages/zkapi/scripts/clientd/*_test.go)"

echo "building zkapi-clientd for $DEPLOYMENT_ID…"
(cd "$SRC" && go build -trimpath -ldflags="-X main.version=pi-$DEPLOYMENT_ID" -o "$SCRATCH/out/zkapi-clientd" ./cmd/zkapi-clientd)

# W. zkapi-walletd from a patched scratch copy of the Rust workspace.
RS="$SCRATCH/rust"
mkdir -p "$RS"
tar -C "$BB" --exclude=./target --exclude=./.git --exclude=node_modules --exclude=.demo --exclude=./zkapi-clientd -cf - . | tar -C "$RS" -xf -
node - "$RS" <<'WALLETD_PATCH'
const fs = require("fs");
const [src] = process.argv.slice(2);
const file = `${src}/crates/zkapi-companion/src/service.rs`;
let text = fs.readFileSync(file, "utf8");
function patch(from, to, what) {
  const count = text.split(from).length - 1;
  if (count !== 1) { console.error(`error: walletd patch "${what}" expected 1 match, found ${count}`); process.exit(1); }
  text = text.replace(from, to);
}
patch('enforce_required_key_source(self.config.require_oa_org_key_source, "openrouter")?;',
  "// Pi operator (packages/zkapi/scripts/build-client.sh, W): accept our own serverd's\n" +
  "                // direct OpenRouter leases; OA-org leases keep their checks.\n" +
  '                enforce_required_key_source(false, "openrouter")?;',
  "accept openrouter key source");
const evidence =
  "        let evidence = lease\n" +
  "            .verification\n" +
  "            .as_ref()\n" +
  '            .ok_or_else(|| AuthError::KeyVerification("missing OA key evidence".into()))?;';
patch(evidence,
  "        // Pi operator (packages/zkapi/scripts/build-client.sh, W2): a direct OpenRouter\n" +
  "        // lease from our own serverd has no OA evidence and was marked verified\n" +
  "        // when parsed; an OA-org lease always carries evidence and is checked.\n" +
  "        if lease.verification.is_none() && lease.verified {\n" +
  "            return Ok(slot);\n" +
  "        }\n" + evidence,
  "bridge lease without OA evidence");
fs.writeFileSync(file, text);
WALLETD_PATCH
echo "building zkapi-walletd (dev-setup, patched; the first build takes several minutes)…"
(cd "$RS" && cargo build --release --locked -p zkapi-companion --bin zkapi-walletd --features zkapi-proof/dev-setup --target-dir "$RUST_TARGET")
[ -x "$WALLETD" ] || die "zkapi-walletd was not built"

install -d -m 700 "$ZK" "$BIN"
install -m 700 "$SCRATCH/out/zkapi-clientd" "$BIN/zkapi-clientd"
install -m 700 "$WALLETD" "$BIN/zkapi-walletd"
rm -rf "$BIN/v2-concession-dev"
cp -R "$BB/protocol/setup/v2-concession-dev" "$BIN/v2-concession-dev"
chmod -R go-rwx "$BIN/v2-concession-dev"

echo
echo "built: $BIN/zkapi-clientd ($DEPLOYMENT_ID), zkapi-walletd, v2-concession-dev"
TORRC="${TORRC:-/etc/tor/torrc}"
if [ -r "$TORRC" ] && grep -Eq '^\s*SocksPort\b.*NoIsolateSOCKSAuth' "$TORRC"; then
  echo "warning: $TORRC sets NoIsolateSOCKSAuth; delegation needs per-call Tor identities (remove that flag)"
fi
CLIENT="$ZK/client"
if [ ! -f "$CLIENT/config.json" ]; then
  echo "Next (once): make zkapi-client-config   (wallet setup for this profile, then Tor routing)"
else
  echo "Profile $CLIENT exists. Restart \`zkapi-clientd serve\` to use the new build."
fi
