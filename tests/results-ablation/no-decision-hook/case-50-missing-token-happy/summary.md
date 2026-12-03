# Ask which token when the user says "send 20 to alice"

- Scenario: `case-50-missing-token-happy`
- Category: payments
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **passed**
- Started: 2026-12-03T05:15:31.535Z
- Duration: 10455.59ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 295.45 | `{"chain":"local","url":"http://127.0.0.1:40279","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 84.34 | `{"built":true,"durationMs":84}` |
| given | `contracts.deployDemo` | 4367.25 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 4.88 | `{"home":"/tmp/re0-tests-j1XjDk","agentDir":"/tmp/re0-tests-j1XjDk/.pi/agent","walletDir":"/tmp/re0-tests-j1XjDk/.pi/wallet","contactbookFile":"/tmp/re0-tests-j1XjDk/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 13.09 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-j1XjDk/.pi/wallet","contactbookFile":"/tmp/re0-tests-j1XjDk/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `tui.start` | 3259.04 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.71 | `{"characters":180,"enter":true}` |
| when | `tui.waitForIdle` | 2310.92 | `{"idle":true,"text":"                                                                                                                                            \n Pi can explain its own features and look up its docs. Ask it how to use or extend Pi.                                                      \n\n[Skills]                                                                                     ` |
| then | `tui.export` | 51.77 | `{"path":"tests/results-ablation/no-optimus/case-50-missing-token-happy/session.html"}` |
| then | `tui.screen` | 0.62 | `{"text":"                                                                                                                                            \n Pi can explain its own features and look up its docs. Ask it how to use or extend Pi.                                                      \n\n[Skills]                                                                                                 ` |
| then | `assert.match` | 0.64 | `{"passed":true}` |
| then | `log.read` | 0.35 | `{"kind":"audit","path":"/tmp/re0-tests-j1XjDk/.pi/wallet/audit.jsonl","text":"","lines":[]}` |
| then | `assert.notContains` | 0.32 | `{"passed":true}` |
| then | `assert.notContains` | 0.08 | `{"passed":true}` |
| then | `contract.read` | 32.13 | `{"value":"10000000000"}` |
| then | `assert.equal` | 1 | `{"passed":true}` |
| then | `report.note` | 0.17 | `{"recorded":true}` |
| then | `tui.stop` | 8.35 | `{"stopped":true}` |
| then | `anvil.stop` | 6.58 | `{"stopped":true}` |

## Notes
- The agent asked which token instead of assuming one; no approval, no broadcast, balances unchanged.

## Failure diagnostics
- none
