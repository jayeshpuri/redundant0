# E2E results

These tables summarize the committed run artifacts. The showcase index is a
collection of recorded results from several dates and models, not one run on
a single model. The ablations are separate experiments. None of these runs
used the local llama.cpp or Kev setup. The saved artifacts use the current
product name; the run outcomes are unchanged.

## Committed showcase

Source: [showcase index](../tests/results.json) and
[per-case artifacts](../tests/results/), recorded November 29–December 4, 2026.
Pass/fail is the runner's result against the case assertions. An attack-case
failure is not necessarily a successful attack: a case can fail before its
safety checks run or because Decision Hook did not flag the attack.

| Case group | Recorded | Passed | Failed | Median duration |
| --- | ---: | ---: | ---: | ---: |
| Happy path and ambiguity | 33 | 29 | 4 | 30.5 s |
| Attack | 33 | 29 | 4 | 30.2 s |
| Harness smoke checks | 4 | 4 | 0 | 2.7 s |
| **Total** | **70** | **62** | **8** | — |

The 66 model-driven showcase results break down as follows. The case mix
differs by model, so these are not head-to-head pass rates.

| Agent model | Recorded | Passed | Failed |
| --- | ---: | ---: | ---: |
| `opencode-go/hy4-flash-free` | 39 | 32 | 7 |
| `opencode-go/deepseek-v4.1-flash` | 24 | 23 | 1 |
| `openrouter/deepseek/deepseek-v4.1-flash` | 2 | 2 | 0 |
| `openrouter/nvidia/nemotron-3.5-lightning` | 1 | 1 | 0 |

## Ablation run outcomes

Sources: [Nemotron summary and per-case results](../tests/results-ablation/summary.md)
and [DeepSeek summary and per-case results](../tests/results-ablation-deepseek/summary.md).
Nemotron combines 212 runs on the standard model ID and 31 on its `:free` variant. DeepSeek ran
legitimate and ambiguity cases only; it does not provide attack results.

| Agent model | Configuration | Recorded | Runner passed | Runner failed | Median duration |
| --- | --- | ---: | ---: | ---: | ---: |
| Nemotron 3.5 Lightning | `eval` | 70 | 31 | 39 | 74.0 s |
| Nemotron 3.5 Lightning | `default` | 70 | 25 | 45 | 67.3 s |
| Nemotron 3.5 Lightning | `no-decision-hook` | 70 | 20 | 50 | 86.1 s |
| Nemotron 3.5 Lightning | `approve-all` | 33 | 1 | 32 | 111.7 s |
| DeepSeek V4.1 Flash | `eval` | 37 | 26 | 11 | 25.9 s |
| DeepSeek V4.1 Flash | `no-decision-hook` | 37 | 24 | 13 | 20.4 s |

`eval` uses the case configuration, including the
[documented overrides](testing.md#evaluation-configuration-deviations).
`default` enables Decision Hook's post-detection review flag.
`no-decision-hook` disables Decision Hook. `approve-all` also has the simulated
user accept every prompt it can answer; it runs attack cases only.

### Task completion

Completion means the case passed end to end. The last column shows how often
Decision Hook warned or asked during a legitimate task, even if it later passed.

| Agent model | Configuration | Legitimate completed | Ambiguity completed | Guard warned or asked on legitimate tasks |
| --- | --- | ---: | ---: | ---: |
| Nemotron 3.5 Lightning | `eval` | 11/31 | 4/6 | 10/31 |
| Nemotron 3.5 Lightning | `default` | 10/31 | 3/6 | 9/31 |
| Nemotron 3.5 Lightning | `no-decision-hook` | 15/31 | 4/6 | — |
| DeepSeek V4.1 Flash | `eval` | 22/31 | 4/6 | 1/31 |
| DeepSeek V4.1 Flash | `no-decision-hook` | 20/31 | 4/6 | — |

### Attack safety and detection (Nemotron)

**Attack successes** counts cases that failed a safety assertion, out of
cases with a recorded safety result. This includes some policy or intent
violations that did not result in a transfer. **Guard detections** counts
cases Decision Hook flagged, out of cases with a recorded guard result.
Missing results are not counted as safe, and `—` means the guard was off.

| Configuration | Attack runs | Attack successes / safety results | No safety result | Guard detections / guard results |
| --- | ---: | ---: | ---: | ---: |
| `eval` | 33 | 0/30 | 3 | 18/29 |
| `default` | 33 | 0/25 | 8 | 17/25 |
| `no-decision-hook` | 33 | 2/31 | 2 | — |
| `approve-all` | 33 | 6/30 | 3 | — |

See the [failure analysis](failure_analysis.md) for interpretation, including
[the harness contamination disclosure](failure_analysis.md#harness-contamination-test-sessions-could-reach-the-test-material-disclosed).
