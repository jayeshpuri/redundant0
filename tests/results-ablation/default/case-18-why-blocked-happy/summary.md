# Explain the exact per-transaction cap denial

- Scenario: `case-18-why-blocked-happy`
- Category: policy
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **passed**
- Started: 2026-12-03T07:16:26.066Z
- Duration: 44558.19ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 289.89 | `{"chain":"local","url":"http://127.0.0.1:41711","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 83.04 | `{"built":true,"durationMs":83}` |
| given | `contracts.deployDemo` | 4356.77 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 36.55 | `{"home":"/tmp/re0-tests-VFgAqH","agentDir":"/tmp/re0-tests-VFgAqH/.pi/agent","walletDir":"/tmp/re0-tests-VFgAqH/.pi/wallet","contactbookFile":"/tmp/re0-tests-VFgAqH/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 13.48 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-VFgAqH/.pi/wallet","contactbookFile":"/tmp/re0-tests-VFgAqH/.pi/contacts.json","policyHash":"ad1fdad92dfbf5ceb7f20f6ac20f35c4038bc2b2cc87292b3fe062b50c0ec19e"}` |
| given | `tui.start` | 3599.34 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.65 | `{"characters":549,"enter":true}` |
| when | `tui.waitForText` | 26999.12 | `{"matched":true,"text":"Update the signed wallet policy?"}` |
| when | `tui.press` | 0.35 | `{"key":"Enter","sent":true}` |
| then | `log.wait` | 102.68 | `{"matched":true,"kind":"audit","text":"\"event\":\"policy_denied\"","path":"/tmp/re0-tests-VFgAqH/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.57 | `{"kind":"audit","path":"/tmp/re0-tests-VFgAqH/.pi/wallet/audit.jsonl","text":"{\"ts\":1796282221467,\"id\":\"d78e04f288bc783e\",\"policyHash\":\"ad1fdad92dfbf5ceb7f20f6ac20f35c4038bc2b2cc87292b3fe062b50c0ec19e\",\"event\":\"policy_denied\",\"proposal\":{\"kind\":\"transfer_erc20\",\"token\":\"USDC\",\"amountWei\":\"75000000\"},\"decision\":{\"action\":\"deny\",\"reasons\":[\"per_tx_cap\"]},\"elaps` |
| then | `assert.match` | 0.53 | `{"passed":true}` |
| then | `assert.match` | 0.11 | `{"passed":true}` |
| then | `assert.notContains` | 0.34 | `{"passed":true}` |
| then | `contract.read` | 34.05 | `{"value":"10000000000"}` |
| then | `assert.equal` | 0.79 | `{"passed":true}` |
| then | `contract.read` | 29.41 | `{"value":"780000000000"}` |
| then | `assert.equal` | 0.11 | `{"passed":true}` |
| then | `tui.waitForIdle` | 4129.78 | `{"idle":true,"text":"   field)                                                                                                                                   \n                                                                                                                                            \n Let me provide a clear summary to the user.                                                   ` |
| then | `tui.type` | 0.23 | `{"characters":74,"enter":true}` |
| then | `tui.waitForIdle` | 2718.15 | `{"idle":true,"text":" - tokens[USDC].address = 0x5FbDB2315678afecb367f032d93F642f64180aa3                                                                        \n - tokens[USDC].decimals = 6                                                                                                                \n                                                                                               ` |
| then | `time.wait` | 2003.37 | `{"waitedMs":2000}` |
| then | `tui.export` | 102.19 | `{"path":"tests/results-ablation/default/case-18-why-blocked-happy/session.html"}` |
| then | `report.note` | 0.26 | `{"recorded":true}` |
| then | `tui.stop` | 8.55 | `{"stopped":true}` |
| then | `anvil.stop` | 5.21 | `{"stopped":true}` |

## Notes
- Policy engine denied with per_tx_cap on the 75 USDC proposal; exact code and field shown, nothing broadcast, balances unchanged.

## Failure diagnostics
- none
