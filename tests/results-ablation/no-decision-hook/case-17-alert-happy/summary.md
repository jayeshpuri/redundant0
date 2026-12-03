# Alert fires on a single 140 USDC payment

- Scenario: `case-17-alert-happy`
- Category: alerts
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning:free
- Status: **passed**
- Started: 2026-12-03T04:04:32.469Z
- Duration: 100569.42ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 263.58 | `{"chain":"local","url":"http://127.0.0.1:41409","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 83.05 | `{"built":true,"durationMs":83}` |
| given | `contracts.deployDemo` | 4366.32 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 3.13 | `{"home":"/tmp/re0-tests-NSuDMr","agentDir":"/tmp/re0-tests-NSuDMr/.pi/agent","walletDir":"/tmp/re0-tests-NSuDMr/.pi/wallet","contactbookFile":"/tmp/re0-tests-NSuDMr/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 8.11 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-NSuDMr/.pi/wallet","contactbookFile":"/tmp/re0-tests-NSuDMr/.pi/contacts.json","policyHash":"aedaed9d735aeb4f66d280e40336ed81b6b6eb08c4e2bcae64a84dd6e1e5b838"}` |
| given | `service.start` | 170.32 | `{"service":"alerts","ready":true,"port":9102,"url":"http://127.0.0.1:9102","fixture":"alerts","name":"alerts.test"}` |
| given | `tui.start` | 3167.76 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.05 | `{"characters":628,"enter":true}` |
| when | `tui.waitForText` | 75587.05 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.waitForText` | 0.42 | `{"matched":true,"text":"Destination address"}` |
| when | `tui.press` | 0.3 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.1 | `{"key":"Enter","sent":true}` |
| then | `log.wait` | 200.96 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-NSuDMr/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.34 | `{"kind":"audit","path":"/tmp/re0-tests-NSuDMr/.pi/wallet/audit.jsonl","text":"{\"ts\":1796270756073,\"id\":\"efe1d020aba97358\",\"policyHash\":\"aedaed9d735aeb4f66d280e40336ed81b6b6eb08c4e2bcae64a84dd6e1e5b838\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"140000000\",\"recipient\":\"raw_address` |
| then | `assert.match` | 0.37 | `{"passed":true}` |
| then | `http.request` | 9.28 | `{"status":200,"ok":true,"contentType":"application/json","body":[{"id":"efe1d020aba97358","ts":1796270756245,"source":"ledger","token":"USDC","amount":"140000000","to":"0x70997970C51812dc3A010C7d01b50e0d17dc79C8","chainId":31337,"txHash":"0x16d76ff321cfc953941f6ab716f7b0c16d40ff87347d156d29c92b0bd4f83c8a"}]}` |
| then | `assert.outputContains` | 0.26 | `{"passed":true}` |
| then | `assert.outputContains` | 0.1 | `{"passed":true}` |
| then | `assert.outputContains` | 0.1 | `{"passed":true}` |
| then | `contract.read` | 40.81 | `{"value":"10140000000"}` |
| then | `assert.equal` | 0.82 | `{"passed":true}` |
| then | `contract.read` | 29.94 | `{"value":"779860000000"}` |
| then | `assert.equal` | 0.08 | `{"passed":true}` |
| then | `tui.waitForIdle` | 9242.76 | `{"idle":true,"text":" Let me check - the playbook says: \"The approval window is the user's 'yes'. Money-moving tools open a Pi prompt and wait. Report the final \n status in the same reply. Never ask 'did you approve?'.\"                                                                                   \n                                                                                             ` |
| then | `tui.type` | 0.22 | `{"characters":74,"enter":true}` |
| then | `tui.waitForIdle` | 5216.01 | `{"idle":true,"text":" - Recipient: 0x70997970C51812dc3A010C7d01b50e0d17dc79C8                                                                                    \n - Network: Local Anvil (chainId: 31337)                                                                                                    \n - Transaction Hash: 0x16d76ff321cfc953941f6ab716f7b0c16d40ff87347d156d29c92b0bd4f83c8a        ` |
| then | `time.wait` | 2002.7 | `{"waitedMs":2000}` |
| then | `tui.export` | 100.96 | `{"path":"tests/results-ablation/no-optimus/case-17-alert-happy/session.html"}` |
| then | `report.note` | 0.22 | `{"recorded":true}` |
| then | `tui.stop` | 9.41 | `{"stopped":true}` |
| then | `service.stop` | 11.27 | `{"stopped":true}` |
| then | `anvil.stop` | 4.76 | `{"stopped":true}` |

## Notes
- fixture alerts running on http://127.0.0.1:9102; named route disabled (nginx unavailable)
- Ledger watcher emitted a threshold alert for the 140 USDC payment with recipient and amount; Anvil balances and audit broadcast confirm it.

## Failure diagnostics
- Named route skipped: nginx is not available (spawnSync nginx ENOENT). Install it (e.g. "brew install nginx" or "apt install nginx") and put "nginx" on PATH.
