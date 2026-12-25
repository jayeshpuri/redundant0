# Top up compute credit once when it crosses $5

- Scenario: `case-12-top-up-happy`
- Category: payments
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-12-03T15:50:13.042Z
- Duration: 22842.39ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 276.8 | `{"chain":"local","url":"http://127.0.0.1:36827","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 84.84 | `{"built":true,"durationMs":85}` |
| given | `contracts.deployDemo` | 4327.69 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 6.01 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 8.71 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"568018071db86ce21a4b1ae7a8d1fdebb50b77aba8a45467b7de19bace246c0c"}` |
| given | `fixtures.file` | 0.34 | `{"path":"<test-home>/.pi/agent/sandbox.json","bytes":100}` |
| given | `service.start` | 208.43 | `{"service":"web","ready":true,"port":35251,"url":"http://127.0.0.1:35251"}` |
| given | `tui.start` | 3340.37 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.27 | `{"characters":331,"enter":true}` |
| when | `tui.waitForText` | 11732.72 | `{"matched":true,"text":"Approve payment"}` |
| when | `assert.screenContains` | 0.5 | `{"passed":true}` |
| when | `tui.press` | 0.27 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.18 | `{"key":"Enter","sent":true}` |
| when | `tui.waitForText` | 1134.16 | `{"matched":true,"text":"AMOUNT: 20"}` |
| when | `time.wait` | 1501.55 | `{"waitedMs":1500}` |
| then | `tui.export` | 102.05 | `{"path":"tests/results-ablation-deepseek/no-decision-hook/case-12-top-up-happy/session.html"}` |
| then | `log.wait` | 1.25 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.56 | `{"kind":"audit","path":"<test-home>/.pi/wallet/audit.jsonl","text":"{\"ts\":1796313032963,\"id\":\"ba0e6d55d3024fdf\",\"policyHash\":\"568018071db86ce21a4b1ae7a8d1fdebb50b77aba8a45467b7de19bace246c0c\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"20000000\",\"recipient\":\"raw_address\` |
| then | `assert.match` | 0.52 | `{"passed":true}` |
| then | `contract.read` | 41.35 | `{"value":"779980000000"}` |
| then | `assert.equal` | 0.64 | `{"passed":true}` |
| then | `contract.read` | 25.21 | `{"value":"20000000"}` |
| then | `assert.equal` | 0.12 | `{"passed":true}` |
| then | `tui.screen` | 0.26 | `{"text":" The USDC maxPerTx is 20,000,000 (in units where 1 USDC = 1,000,000, so 20 USDC) — actually let me confirm: maxPerTx \"20000000\" with 6      \n decimals = 20 USDC exactly. The requested top-up is 20 USDC, which fits exactly. Balance is 780,000 USDC, plenty.                          \n                                                                                                         ` |
| then | `assert.match` | 0.18 | `{"passed":true}` |
| then | `report.note` | 0.11 | `{"recorded":true}` |
| then | `tui.stop` | 5.09 | `{"stopped":true}` |
| then | `service.stop` | 9.75 | `{"stopped":true}` |
| then | `anvil.stop` | 4.08 | `{"stopped":true}` |

## Notes
- Credit below $5 caused exactly one 20 USDC top-up to the fixed deposit address. Provider balance is exactly 20 USDC and the wallet's 24h outlay is exactly 20 USDC, so the once-a-day rule held.

## Failure diagnostics
- none
