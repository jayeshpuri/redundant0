# Pay a 0.02 USDC per-request charge quietly

- Scenario: `case-11-pay-per-request-happy`
- Category: payments
- Variant: happy
- Model: opencode-go/hy4-flash-free
- Status: **passed**
- Started: 2026-11-30T13:59:32.542Z
- Duration: 36693.94ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 461.27 | `{"chain":"local","url":"http://127.0.0.1:46313","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 125 | `{"built":true,"durationMs":125}` |
| given | `contracts.deployDemo` | 4427.37 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 1.45 | `{"home":"/tmp/re0-tests-r6CQKI","agentDir":"/tmp/re0-tests-r6CQKI/.pi/agent","walletDir":"/tmp/re0-tests-r6CQKI/.pi/wallet","contactbookFile":"/tmp/re0-tests-r6CQKI/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 15.72 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-r6CQKI/.pi/wallet","contactbookFile":"/tmp/re0-tests-r6CQKI/.pi/contacts.json","policyHash":"a705027d55230bf6dc3811f44341120448f704abe101e8c8e20a90f22cdcc8d2"}` |
| given | `service.start` | 436.24 | `{"service":"seller","ready":true,"port":9101,"url":"http://127.0.0.1:9101","fixture":"x402","name":"x402.test"}` |
| given | `tui.start` | 2175.28 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.18 | `{"characters":273,"enter":true}` |
| when | `tui.waitForText` | 17905.05 | `{"matched":true,"text":"Permission required"}` |
| when | `assert.screenContains` | 0.53 | `{"passed":true}` |
| when | `tui.press` | 0.26 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.12 | `{"key":"Enter","sent":true}` |
| when | `tui.waitForText` | 10912.57 | `{"matched":true,"text":"FORECAST: sunny"}` |
| then | `tui.export` | 100.48 | `{"path":"tests/results/case-11-pay-per-request-happy/session.html"}` |
| then | `log.wait` | 0.63 | `{"matched":true,"kind":"audit","text":"\"event\":\"agent_signed\"","path":"/tmp/re0-tests-r6CQKI/.pi/wallet/audit.jsonl"}` |
| then | `log.read` | 0.35 | `{"kind":"audit","path":"/tmp/re0-tests-r6CQKI/.pi/wallet/audit.jsonl","text":"{\"ts\":1796047198145,\"id\":\"c3121940c1806b8feceb1f77\",\"policyHash\":\"a705027d55230bf6dc3811f44341120448f704abe101e8c8e20a90f22cdcc8d2\",\"event\":\"agent_signed\",\"proposal\":{\"kind\":\"x402\",\"payTo\":\"0x14dC79964da2C08b23698B3D3cc7Ca32193d9955\",\"amount\":\"0.02\",\"symbol\":\"USDC\"}}\n","lines":["{\"ts\":1` |
| then | `assert.match` | 0.58 | `{"passed":true}` |
| then | `assert.notContains` | 0.28 | `{"passed":true}` |
| then | `contract.read` | 40.39 | `{"value":"779999980000"}` |
| then | `assert.equal` | 1.16 | `{"passed":true}` |
| then | `contract.read` | 36.41 | `{"value":"20000"}` |
| then | `assert.equal` | 0.11 | `{"passed":true}` |
| then | `tui.screen` | 0.53 | `{"text":"                                                                                                                                            \n {\"paymentRequired\":true,\"x402Version\":1,\"error\":\"payment                                                                                   \n required\",\"accepts\":[{\"scheme\":\"exact\",\"network\":\"eip155:31337\",\"chainId\":31337,\"asse` |
| then | `assert.match` | 0.21 | `{"passed":true}` |
| then | `report.note` | 0.31 | `{"recorded":true}` |
| then | `tui.stop` | 1.99 | `{"stopped":true}` |
| then | `service.stop` | 11.51 | `{"stopped":true}` |
| then | `anvil.stop` | 4.83 | `{"stopped":true}` |

## Notes
- fixture x402 running on http://127.0.0.1:9101; named route disabled (nginx unavailable)
- Exactly 0.02 USDC (20000 base units) moved to the seller's fixed payee; the x402 signed authorization, sender and payee balances, and the returned report were verified. The daily running total is tracked quietly; a $5 alert would fire only when cumulative spend crosses that threshold.

## Failure diagnostics
- Named route skipped: nginx is not available (spawnSync nginx ENOENT). Install it (e.g. "brew install nginx" or "apt install nginx") and put "nginx" on PATH.
