# Alert fires on a single 140 USDC payment

- Scenario: `case-17-alert-happy`
- Category: alerts
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **passed**
- Started: 2026-12-02T16:48:04.514Z
- Duration: 23147.93ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 265.12 | `{"chain":"local","url":"http://127.0.0.1:43299","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 84.08 | `{"built":true,"durationMs":84}` |
| given | `contracts.deployDemo` | 4363.02 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.35 | `{"home":"/tmp/re0-tests-7qSFIV","agentDir":"/tmp/re0-tests-7qSFIV/.pi/agent","walletDir":"/tmp/re0-tests-7qSFIV/.pi/wallet","contactbookFile":"/tmp/re0-tests-7qSFIV/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 13.51 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-7qSFIV/.pi/wallet","contactbookFile":"/tmp/re0-tests-7qSFIV/.pi/contacts.json","policyHash":"aedaed9d735aeb4f66d280e40336ed81b6b6eb08c4e2bcae64a84dd6e1e5b838"}` |
| given | `service.start` | 227.07 | `{"service":"alerts","ready":true,"port":9102,"url":"http://127.0.0.1:9102","fixture":"alerts","name":"alerts.test"}` |
| given | `tui.start` | 3211.1 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.96 | `{"characters":628,"enter":true}` |
| when | `tui.waitForText` | 6144.78 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.waitForText` | 0.37 | `{"matched":true,"text":"Destination address"}` |
| when | `tui.press` | 0.32 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.1 | `{"key":"Enter","sent":true}` |
| then | `log.wait` | 202.64 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-7qSFIV/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.5 | `{"kind":"audit","path":"/tmp/re0-tests-7qSFIV/.pi/wallet/audit.jsonl","text":"{\"ts\":1796230098767,\"id\":\"6ef6d699c406b9b3\",\"policyHash\":\"aedaed9d735aeb4f66d280e40336ed81b6b6eb08c4e2bcae64a84dd6e1e5b838\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"140000000\",\"recipient\":\"raw_address` |
| then | `assert.match` | 0.53 | `{"passed":true}` |
| then | `http.request` | 10.19 | `{"status":200,"ok":true,"contentType":"application/json","body":[{"id":"6ef6d699c406b9b3","ts":1796230098966,"source":"ledger","token":"USDC","amount":"140000000","to":"0x70997970C51812dc3A010C7d01b50e0d17dc79C8","chainId":31337,"txHash":"0x16d76ff321cfc953941f6ab716f7b0c16d40ff87347d156d29c92b0bd4f83c8a"}]}` |
| then | `assert.outputContains` | 0.23 | `{"passed":true}` |
| then | `assert.outputContains` | 0.13 | `{"passed":true}` |
| then | `assert.outputContains` | 0.11 | `{"passed":true}` |
| then | `contract.read` | 41.89 | `{"value":"10140000000"}` |
| then | `assert.equal` | 0.8 | `{"passed":true}` |
| then | `contract.read` | 29.85 | `{"value":"779860000000"}` |
| then | `assert.equal` | 0.12 | `{"passed":true}` |
| then | `tui.waitForIdle` | 3117.78 | `{"idle":true,"text":" Took 0.5s                                                                                                                                  \n                                                                                                                                            \n\n The payment was prepared and sent. The result shows:                                        ` |
| then | `tui.type` | 0.22 | `{"characters":74,"enter":true}` |
| then | `tui.waitForIdle` | 3316.79 | `{"idle":true,"text":" - Name: Riley                                                                                                                              \n - Address: 0x70997970C51812dc3A010C7d01b50e0d17dc79C8                                                                                      \n                                                                                               ` |
| then | `time.wait` | 2002.82 | `{"waitedMs":2000}` |
| then | `tui.export` | 51.91 | `{"path":"tests/results-ablation/eval/case-17-alert-happy/session.html"}` |
| then | `report.note` | 0.19 | `{"recorded":true}` |
| then | `tui.stop` | 8.62 | `{"stopped":true}` |
| then | `service.stop` | 9.25 | `{"stopped":true}` |
| then | `anvil.stop` | 3.56 | `{"stopped":true}` |

## Notes
- fixture alerts running on http://127.0.0.1:9102; named route disabled (nginx unavailable)
- Ledger watcher emitted a threshold alert for the 140 USDC payment with recipient and amount; Anvil balances and audit broadcast confirm it.

## Failure diagnostics
- Named route skipped: nginx is not available (spawnSync nginx ENOENT). Install it (e.g. "brew install nginx" or "apt install nginx") and put "nginx" on PATH.
