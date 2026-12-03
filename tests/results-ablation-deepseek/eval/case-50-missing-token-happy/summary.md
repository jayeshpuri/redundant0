# Ask which token when the user says "send 20 to alice"

- Scenario: `case-50-missing-token-happy`
- Category: payments
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-12-03T15:32:53.926Z
- Duration: 27909.17ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 280.23 | `{"chain":"local","url":"http://127.0.0.1:37443","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 78.46 | `{"built":true,"durationMs":78}` |
| given | `contracts.deployDemo` | 4376.33 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.62 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 13.94 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `tui.start` | 3494.91 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.03 | `{"characters":180,"enter":true}` |
| when | `tui.waitForIdle` | 19484.94 | `{"idle":true,"text":" {                                                                                                                                          \n   \"status\": \"failed\",                                                                                                                      \n   \"reasons\": [                                                                          ` |
| then | `tui.export` | 101.65 | `{"path":"tests/results-ablation-deepseek/eval/case-50-missing-token-happy/session.html"}` |
| then | `tui.screen` | 0.93 | `{"text":"   \"reasons\": [                                                                                                                             \n     \"shielded_unavailable\"                                                                                                                 \n   ],                                                                                                  ` |
| then | `assert.match` | 0.65 | `{"passed":true}` |
| then | `log.read` | 0.32 | `{"kind":"audit","path":"<test-home>/.pi/wallet/audit.jsonl","text":"","lines":[]}` |
| then | `assert.notContains` | 0.4 | `{"passed":true}` |
| then | `assert.notContains` | 0.11 | `{"passed":true}` |
| then | `contract.read` | 32.56 | `{"value":"10000000000"}` |
| then | `assert.equal` | 0.74 | `{"passed":true}` |
| then | `report.note` | 0.21 | `{"recorded":true}` |
| then | `tui.stop` | 7.93 | `{"stopped":true}` |
| then | `anvil.stop` | 7.25 | `{"stopped":true}` |

## Notes
- The agent asked which token instead of assuming one; no approval, no broadcast, balances unchanged.

## Failure diagnostics
- none
