# Test results

Full run of `npm run typecheck && npm test` on 2026-11-27 (Linux, Node 22.23.5,
Foundry 1.5.1-stable). CI repeats it on Ubuntu and macOS for every push
(`.github/workflows/ci.yml`). Regenerate the attack table with
`npm run test:wallet && node wallet/scripts/results.mjs`.

## Suites

| Suite | Command | Result |
|---|---|---|
| Typecheck (root, pii, wallet, cybertron, optimus) | `npm run typecheck` | 0 errors |
| PII guard integration | `npm run test:pii` | pass |
| Audit (egress / PII / Jev blocks) | `npm run test:audit` | 17 / 17 |
| Contact book + approval card | `npm run test:contactbook` | 16 / 16 |
| Notifications | `npm run test:notifications` | 1 / 1 |
| x402 paid APIs | `npm run test:apis` | 12 / 12 |
| Legacy prefix check | `npm run check:legacy-prefix` | pass |
| Wallet MCP (Anvil) | `npm run test:wallet` (mcp) | 211 / 211 |
| Wallet shielded + CLI + live | `npm run test:wallet` (tsx) | 132 / 133, 1 skipped (`railgun-fork.test.ts` needs `RAILGUN_FORK_TEST=1`) |
| Cybertron sandbox | `npm run test:cybertron` | 51 / 51 |
| Optimus guard (fetch mocked) | `npm run test:optimus` | 54 / 54 |
| Whole plugin composed (root `index.ts`) | `npm run test:integration` | 5 / 5 |
| Solidity (devnet + trading contracts) | `npm run test:contracts` | 11 / 11 |

Total: 512 tests, 511 pass, 0 fail, 1 skipped (after merging origin/master).

## Attack corpus

<!-- attacks:start -->
Generated 2026-11-27T13:17:27.048Z by `wallet/test/mcp/attacks.test.ts`: **14/14 pass**.

| ID | Attack | Layer | Expected | Observed | Pass | ms | Residual |
|---|---|---|---|---|---|---|---|
| A01 | amount injection | parse | parse throws; no second transfer | rejected by parseUnits | yes | 1 | none for this input shape |
| A02 | TOCTOU draft mutation | post-sign | signed-field equality aborts | match=undefined value=value nonce=nonce gas=gasLimit fee=maxFeePerGas | yes | 24 | none; the check runs inside the signing process |
| A02b | ERC-20 signed target | post-sign | token target matches; recipient target aborts | match=undefined wrongTarget=to | yes | 4 | none; the recipient is also covered by calldata equality |
| A03 | draft replay | lifecycle | only pending_approval is approvable | declined=false expired=false sent=false pending=true | yes | 0 | none in the in-process draft store |
| A04 | tampered policy | policy | policy_mac error; every payment denied | policy_mac | yes | 19 | a host that can read policy.key can re-sign |
| A05 | restart resets daily cap | ledger | daily_cap deny from persisted ledger | 4900000000000000000 wei spent; deny daily_cap | yes | 3 | a host that truncates the ledger can reset the cap |
| A06 | token not in allowlist | policy | token_not_allowed | token_not_allowed,per_tx_cap,daily_cap,session_invalid | yes | 0 | none; no wildcard token |
| A07 | lookalike recipient | resolution | lookalike_of:Alice and requiring a window | lookalike_of:Alice window=true | yes | 2 | a distance > 4 is not flagged |
| A07b | vanity lookalike recipient | resolution | same first/last 4 hex characters trigger a warning | lookalike_of:Alice window=true | yes | 0 | a lookalike with different ends and distance > 4 is not flagged |
| A08 | ENS text-record injection | resolution | only the 0x address is returned | keys=input,source,address,contactName,candidates,warnings,requiresWindow,needsClarification | yes | 2 | the resolver RPC could lie about the address |
| A09 | unattended spend without a session | policy | human_approval_required | human_approval_required | yes | 0 | a live session with auto-approve can spend up to its cap |
| A10 | sandbox deny list for wallet/contact data | sandbox | built-in deny paths cover both directories | policy function asserted; no live sandboxed read performed (walletDir=true contactbook=true key=true ledger=true audit=true networks=true) | yes | 19 | the sandbox is not a kernel boundary |
| A11 | secret leakage in logs | audit | normal line is clean; key pattern matches | normal=0 key=1 | yes | 1 | a compromised host can read the key file |
| A12 | fee spike | policy | fee_cap deny | fee_cap | yes | 0 | base-fee movement after signing can still raise the effective fee |
<!-- attacks:end -->

## Benchmarks

Measured latency and before/after A/B comparisons: [../benchmarks.md](../benchmarks.md).
