# What is still missing

Open items after the review fixes (judge verdict on `b45a853`, fixed in the
commits of 2026-11-27). Each says why it is open and what would close it.
Remove a line when it is done.

## Deliverables

- **Demo video not recorded.** The shot list is ready in
  [`demo-video.md`](demo-video.md). Record it, then save it as `docs/demo.mp4`
  or link it here.
- **Railgun proof timings not measured.** They need the Sepolia fork:
  `RAILGUN_FORK_TEST=1 npx tsx --test --test-reporter=spec wallet/test/shielded/railgun-fork.test.ts`.
  Then add the numbers to [`../wallet/docs/benchmarks.md`](../wallet/docs/benchmarks.md).
- **CI has not run yet.** `.github/workflows/ci.yml` runs on the next push.
  Check the first macOS run: the macOS-only paths (the `ps` seller check,
  BSD `script(1)` for the TTY test) were tested on Linux with stubs only.

## Not verified end to end

- **`make demo-private` was not run after these changes.** Not exercised
  with a real demo: the "Anvil honors the Tor proxy" probe
  (`assert_anvil_honors_proxy` in `wallet/scripts/devnet/devnet_lib/anvil.py`)
  and the sandbox picking up `SANDBOX_TOR_SOCKS_ENDPOINT` from `.demo/env.sh`.
  The wallet's Tor routing itself was measured working
  ([`benchmarks.md`](../wallet/docs/benchmarks.md), direct vs Tor rows).
- **Live Sepolia (`make live`)** with the new x402 domain, daily-cap and
  post-approval checks was not run against the real network. It was only run
  on Anvil.

## Known limitations (by design for now)

- **Waku broadcaster under Tor is refused, not proxied.** Its libp2p
  connections bypass the HTTP agents. Closing this needs a SOCKS transport
  for libp2p. Until then, private sends under Tor use `public_wallet` mode,
  which links your 0x address as the gas payer.
- **Optimus has no local classifier.** It needs OpenRouter (Jev). With
  `OPTIMUS_ENABLED=0` nothing is sent, and the signed policy, human approval
  and Cybertron still apply. A local Decisions-compatible endpoint
  (`OPTIMUS_BASE_URL`) would remove the third party.
- **With the PII guard on, Optimus sees placeholders.** Its "recipient named
  in the request" shortcut therefore cannot match a placeholder address to a
  contact name, and those calls fall back to Jev's own judgment. Safe
  direction, but more "ask" prompts.
- **Bash can read the project folder.** Builds, tests and git need it, and
  the OS sandbox cannot prompt per file. Hard-denied secrets inside the
  project are masked for bash by exact path. The deny scan has a size and
  depth budget, and warns when it stops early.
- **The egress hash chain is per file, not cross-process atomic.** Two
  wallet processes (MCP server + CLI) appending at the same instant can
  interleave lines. `verifyEgressFile` then reports the break rather than
  hiding it. Identical requests within 10 s are folded into one row.
- **The local policy is not an on-chain mandate.** A compromised host can
  read the key and re-sign the policy. See
  [`../wallet/docs/mcp-residual-risk.md`](../wallet/docs/mcp-residual-risk.md).
- **Real POI and the Waku broadcaster are off by default.** They are
  implemented but disabled. The demos use a fake local POI node.
- **`bumblebee/` (zkAPI) is reference source only.** It is not wired into
  the plugin or its tests. Integration is future work.

## Housekeeping

- **Commits are not GPG/SSH-signed.** `.gitconfig.shared` configures no
  signing key, the same as earlier history. Add `commit.gpgsign` and a key
  there if signed commits are required.
