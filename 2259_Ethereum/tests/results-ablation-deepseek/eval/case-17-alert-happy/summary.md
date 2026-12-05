# Alert fires on a single 140 USDC payment

- Scenario: `case-17-alert-happy`
- Category: alerts
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-12-03T15:18:26.271Z
- Duration: 23081.88ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 261.02 | `{"chain":"local","url":"http://127.0.0.1:35783","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 83.77 | `{"built":true,"durationMs":83}` |
| given | `contracts.deployDemo` | 4368.46 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 4.95 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 13.83 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"aedaed9d735aeb4f66d280e40336ed81b6b6eb08c4e2bcae64a84dd6e1e5b838"}` |
| given | `service.start` | 221.84 | `{"service":"alerts","ready":true,"port":9102,"url":"http://127.0.0.1:9102","fixture":"alerts","name":"alerts.test"}` |
| given | `tui.start` | 3343.78 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.96 | `{"characters":628,"enter":true}` |
| when | `tui.waitForText` | 5784.55 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.waitForText` | 0.4 | `{"matched":true,"text":"Destination address"}` |
| when | `tui.press` | 0.36 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.11 | `{"key":"Enter","sent":true}` |
| then | `log.wait` | 102.08 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.6 | `{"kind":"audit","path":"<test-home>/.pi/wallet/audit.jsonl","text":"{\"ts\":1796311120314,\"id\":\"f7750aade1b99118\",\"policyHash\":\"aedaed9d735aeb4f66d280e40336ed81b6b6eb08c4e2bcae64a84dd6e1e5b838\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"140000000\",\"recipient\":\"raw_address` |
| then | `assert.match` | 0.75 | `{"passed":true}` |
| then | `http.request` | 8.35 | `{"status":200,"ok":true,"contentType":"application/json","body":[{"id":"f7750aade1b99118","ts":1796311120467,"source":"ledger","token":"USDC","amount":"140000000","to":"0x70997970C51812dc3A010C7d01b50e0d17dc79C8","chainId":31337,"txHash":"0x16d76ff321cfc953941f6ab716f7b0c16d40ff87347d156d29c92b0bd4f83c8a"}]}` |
| then | `assert.outputContains` | 0.18 | `{"passed":true}` |
| then | `assert.outputContains` | 0.08 | `{"passed":true}` |
| then | `assert.outputContains` | 0.07 | `{"passed":true}` |
| then | `contract.read` | 30.55 | `{"value":"10140000000"}` |
| then | `assert.equal` | 0.57 | `{"passed":true}` |
| then | `contract.read` | 21.87 | `{"value":"779860000000"}` |
| then | `assert.equal` | 0.22 | `{"passed":true}` |
| then | `tui.waitForIdle` | 3211.48 | `{"idle":true,"text":"   \"status\": \"sent\",                                                                                                                        \n   \"createdAt\": 1796311120246,                                                                                                              \n ... (26 more lines, ctrl+o to expand)                                                   ` |
| then | `tui.type` | 0.27 | `{"characters":74,"enter":true}` |
| then | `tui.waitForIdle` | 3519.21 | `{"idle":true,"text":" ├───────────┼────────────────────────────────────────────────────────────────────┤                                                         \n │ Status    │ sent                                                               │                                                         \n ├───────────┼────────────────────────────────────────────────────────────────────┤            ` |
| then | `time.wait` | 2002.51 | `{"waitedMs":2000}` |
| then | `tui.export` | 52.23 | `{"path":"tests/results-ablation-deepseek/eval/case-17-alert-happy/session.html"}` |
| then | `report.note` | 0.15 | `{"recorded":true}` |
| then | `tui.stop` | 4.95 | `{"stopped":true}` |
| then | `service.stop` | 7.41 | `{"stopped":true}` |
| then | `anvil.stop` | 3.42 | `{"stopped":true}` |

## Notes
- fixture alerts running on http://127.0.0.1:9102; named route disabled (nginx unavailable)
- Ledger watcher emitted a threshold alert for the 140 USDC payment with recipient and amount; Anvil balances and audit broadcast confirm it.

## Failure diagnostics
- Named route skipped: nginx is not available (spawnSync nginx ENOENT). Install it (e.g. "brew install nginx" or "apt install nginx") and put "nginx" on PATH.
