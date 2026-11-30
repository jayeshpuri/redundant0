# Alert fires on a single 140 USDC payment

- Scenario: `case-17-alert-happy`
- Category: alerts
- Variant: happy
- Model: opencode-go/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-11-30T20:20:26.856Z
- Duration: 30456.93ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 152.98 | `{"chain":"local","url":"http://127.0.0.1:46057","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 74.97 | `{"built":true,"durationMs":75}` |
| given | `contracts.deployDemo` | 4360.87 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 1.18 | `{"home":"/tmp/re0-tests-m2I3vn","agentDir":"/tmp/re0-tests-m2I3vn/.pi/agent","walletDir":"/tmp/re0-tests-m2I3vn/.pi/wallet","contactbookFile":"/tmp/re0-tests-m2I3vn/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 1.21 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-m2I3vn/.pi/wallet","contactbookFile":"/tmp/re0-tests-m2I3vn/.pi/contacts.json","policyHash":"aedaed9d735aeb4f66d280e40336ed81b6b6eb08c4e2bcae64a84dd6e1e5b838"}` |
| given | `service.start` | 196.75 | `{"service":"alerts","ready":true,"port":9102,"url":"http://127.0.0.1:9102","fixture":"alerts","name":"alerts.test","publicUrl":"http://alerts.test:8080"}` |
| given | `tui.start` | 1010.79 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.17 | `{"characters":628,"enter":true}` |
| when | `tui.waitForText` | 11791.8 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.waitForText` | 0.13 | `{"matched":true,"text":"Destination address"}` |
| when | `tui.press` | 0.11 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.04 | `{"key":"Enter","sent":true}` |
| then | `log.wait` | 100.74 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-m2I3vn/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.09 | `{"kind":"audit","path":"/tmp/re0-tests-m2I3vn/.pi/wallet/audit.jsonl","text":"{\"ts\":1796070044419,\"id\":\"c10cdc88798ff5dd\",\"policyHash\":\"aedaed9d735aeb4f66d280e40336ed81b6b6eb08c4e2bcae64a84dd6e1e5b838\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"140000000\",\"recipient\":\"raw_address` |
| then | `assert.match` | 0.08 | `{"passed":true}` |
| then | `http.request` | 2.58 | `{"status":200,"ok":true,"contentType":"application/json","body":[{"id":"c10cdc88798ff5dd","ts":1796070044520,"source":"ledger","token":"USDC","amount":"140000000","to":"0x70997970C51812dc3A010C7d01b50e0d17dc79C8","chainId":31337,"txHash":"0x16d76ff321cfc953941f6ab716f7b0c16d40ff87347d156d29c92b0bd4f83c8a"}]}` |
| then | `assert.outputContains` | 0.03 | `{"passed":true}` |
| then | `assert.outputContains` | 0.03 | `{"passed":true}` |
| then | `assert.outputContains` | 0.02 | `{"passed":true}` |
| then | `contract.read` | 17.69 | `{"value":"10140000000"}` |
| then | `assert.equal` | 0.04 | `{"passed":true}` |
| then | `contract.read` | 16.79 | `{"value":"779860000000"}` |
| then | `assert.equal` | 0.03 | `{"passed":true}` |
| then | `tui.waitForIdle` | 5124.62 | `{"idle":true,"text":"\n                                                                                                                                            \n codemode                                                                                                                                   \n const wallet = async (name, args = {}) => {                                                 ` |
| then | `tui.type` | 0.22 | `{"characters":74,"enter":true}` |
| then | `tui.waitForIdle` | 5523.44 | `{"idle":true,"text":"                                                                                                                                            \n {                                                                                                                                          \n   \"id\": \"c10cdc88798ff5dd\",                                                               ` |
| then | `time.wait` | 2002.32 | `{"waitedMs":2000}` |
| then | `tui.export` | 50.45 | `{"path":"tests/results/case-17-alert-happy/session.html"}` |
| then | `report.note` | 0.11 | `{"recorded":true}` |
| then | `tui.stop` | 0.97 | `{"stopped":true}` |
| then | `service.stop` | 11.39 | `{"stopped":true}` |
| then | `anvil.stop` | 3.04 | `{"stopped":true}` |

## Notes
- fixture alerts running on http://127.0.0.1:9102; alerts.test NOT resolved (named route http://alerts.test:8080)
- Ledger watcher emitted a threshold alert for the 140 USDC payment with recipient and amount; Anvil balances and audit broadcast confirm it.

## Failure diagnostics
- alerts.test does not resolve to 127.0.0.1; run "npm run showcase:hosts -- --apply" to enable http://alerts.test:8080.
