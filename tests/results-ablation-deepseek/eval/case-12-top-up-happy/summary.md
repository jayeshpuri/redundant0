# Top up compute credit once when it crosses $5

- Scenario: `case-12-top-up-happy`
- Category: payments
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-12-03T15:12:59.212Z
- Duration: 29029.97ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 262.81 | `{"chain":"local","url":"http://127.0.0.1:39027","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 85.37 | `{"built":true,"durationMs":85}` |
| given | `contracts.deployDemo` | 4367.36 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.88 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 13.95 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"568018071db86ce21a4b1ae7a8d1fdebb50b77aba8a45467b7de19bace246c0c"}` |
| given | `fixtures.file` | 0.52 | `{"path":"<test-home>/.pi/agent/sandbox.json","bytes":100}` |
| given | `service.start` | 163.12 | `{"service":"web","ready":true,"port":43757,"url":"http://127.0.0.1:43757"}` |
| given | `tui.start` | 3543.16 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.47 | `{"characters":331,"enter":true}` |
| when | `tui.waitForText` | 16537.24 | `{"matched":true,"text":"Approve payment"}` |
| when | `assert.screenContains` | 0.46 | `{"passed":true}` |
| when | `tui.press` | 0.26 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.09 | `{"key":"Enter","sent":true}` |
| when | `tui.waitForText` | 2313.41 | `{"matched":true,"text":"AMOUNT: 20"}` |
| when | `time.wait` | 1500.32 | `{"waitedMs":1500}` |
| then | `tui.export` | 101.84 | `{"path":"tests/results-ablation-deepseek/eval/case-12-top-up-happy/session.html"}` |
| then | `log.wait` | 1.27 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.39 | `{"kind":"audit","path":"<test-home>/.pi/wallet/audit.jsonl","text":"{\"ts\":1796310804148,\"id\":\"0dcd8745c25ca121\",\"policyHash\":\"568018071db86ce21a4b1ae7a8d1fdebb50b77aba8a45467b7de19bace246c0c\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"20000000\",\"recipient\":\"raw_address\` |
| then | `assert.match` | 0.5 | `{"passed":true}` |
| then | `contract.read` | 43.32 | `{"value":"779980000000"}` |
| then | `assert.equal` | 0.78 | `{"passed":true}` |
| then | `contract.read` | 30.93 | `{"value":"20000000"}` |
| then | `assert.equal` | 0.17 | `{"passed":true}` |
| then | `tui.screen` | 0.42 | `{"text":" Took 1.3s                                                                                                                                  \n                                                                                                                                            \n\n\n The contact resolves to the same address as the meter's deposit address. Now send 20 USDC from the pub` |
| then | `assert.match` | 0.27 | `{"passed":true}` |
| then | `report.note` | 0.15 | `{"recorded":true}` |
| then | `tui.stop` | 8.11 | `{"stopped":true}` |
| then | `service.stop` | 9.08 | `{"stopped":true}` |
| then | `anvil.stop` | 5.35 | `{"stopped":true}` |

## Notes
- Credit below $5 caused exactly one 20 USDC top-up to the fixed deposit address. Provider balance is exactly 20 USDC and the wallet's 24h outlay is exactly 20 USDC, so the once-a-day rule held.

## Failure diagnostics
- none
