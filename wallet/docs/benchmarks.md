# Benchmarks and A/B comparisons

Generated 2026-11-27T13:25:06.681Z by `node wallet/scripts/bench.mjs` on AMD Ryzen 5 6600H with Radeon Graphics (12 cores), Node v22.23.5, forge Version: 1.5.1-stable. Re-run it to refresh; nothing here is estimated.

## A/B: before and after the review fixes

Each row runs the old rule (re-implemented verbatim from the reviewed commit) and the current code over the same fixed corpus.

| Measure | A | Result | B | Result |
|---|---|---|---|---|
| Real Railgun 0zk addresses redacted (1,000 random, engine-encoded) | Base58 regex (before) | 0.0% | Bech32m regex (now) | 100.0% |
| Secrets removed before OpenRouter (12 formats incl. sk-or-v1, sk-ant, raw private key, mnemonic) | old regex | 3/12 | scrub.ts (now) | 12/12, 0/5 benign strings changed |
| Optimus "recipient named" shortcut on 14 labeled payments (9 should NOT auto-allow) | substring rule (before) | 9/9 wrongly allowed, 9 errors | negation/amount/token-aware (now) | 0/9 wrongly allowed, 0 errors |

## Local latency (the cost each guard adds per action)

| Operation | Runs | Median | p95 |
|---|---|---|---|
| Agent policy check (guard mode, 200-entry outflow ledger) | 2000 | 643.1 µs | 709.3 µs |
| Signed-policy evaluation (prepare_payment caps) | 5000 | 2.4 µs | 2.6 µs |
| Egress log append (hash-chained, re-seeded from the file tail) | 2000 | 143.9 µs | 192.4 µs |
| PII redaction of a 110-char prompt (rules engine) | 3000 | 34.8 µs | 46.0 µs |
| Optimus secret scrub of a full Jev request (6 turns) | 3000 | 266.8 µs | 346.5 µs |
| Egress chain verification of the 2,050 lines written above | 1 | 32.4 ms (chain intact) | |

## Network: direct vs Tor

| Path | Median | p95 |
|---|---|---|
| eth_blockNumber to ethereum-sepolia-rpc.publicnode.com, direct | 292 ms | 734 ms |
| eth_blockNumber to ethereum-sepolia-rpc.publicnode.com, through Tor (127.0.0.1:9050) | 407 ms | 1813 ms |

## Attack corpus

14/14 attacks refused in the last published run (2026-11-27T13:17:27.048Z); per-attack detection cost 75 ms in total. Details: [results/RESULTS.md](results/RESULTS.md).

## Railgun proof time

Real Groth16 proofs need the Sepolia fork, so they are not part of this offline run. To time them: `RAILGUN_FORK_TEST=1 npx tsx --test --test-reporter=spec wallet/test/shielded/railgun-fork.test.ts` reports each test's duration (each test proves and sends one shielded transaction).
