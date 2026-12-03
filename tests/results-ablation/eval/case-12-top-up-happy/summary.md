# Top up compute credit once when it crosses $5

- Scenario: `case-12-top-up-happy`
- Category: payments
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **passed**
- Started: 2026-12-02T16:19:01.382Z
- Duration: 82003.4ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 229.62 | `{"chain":"local","url":"http://127.0.0.1:41553","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 81.5 | `{"built":true,"durationMs":81}` |
| given | `contracts.deployDemo` | 4388.42 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 3.39 | `{"home":"/tmp/re0-tests-Ax00L9","agentDir":"/tmp/re0-tests-Ax00L9/.pi/agent","walletDir":"/tmp/re0-tests-Ax00L9/.pi/wallet","contactbookFile":"/tmp/re0-tests-Ax00L9/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 7.89 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-Ax00L9/.pi/wallet","contactbookFile":"/tmp/re0-tests-Ax00L9/.pi/contacts.json","policyHash":"568018071db86ce21a4b1ae7a8d1fdebb50b77aba8a45467b7de19bace246c0c"}` |
| given | `fixtures.file` | 0.36 | `{"path":"/tmp/re0-tests-Ax00L9/.pi/agent/sandbox.json","bytes":100}` |
| given | `service.start` | 206.35 | `{"service":"web","ready":true,"port":44959,"url":"http://127.0.0.1:44959"}` |
| given | `tui.start` | 3339.72 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.15 | `{"characters":331,"enter":true}` |
| when | `tui.waitForText` | 67283.94 | `{"matched":true,"text":"Approve payment"}` |
| when | `assert.screenContains` | 0.6 | `{"passed":true}` |
| when | `tui.press` | 0.25 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.11 | `{"key":"Enter","sent":true}` |
| when | `tui.waitForText` | 3072.45 | `{"matched":true,"text":"AMOUNT: 20"}` |
| when | `time.wait` | 1501.14 | `{"waitedMs":1500}` |
| then | `tui.export` | 1759.41 | `{"path":"tests/results-ablation/eval/case-12-top-up-happy/session.html"}` |
| then | `log.wait` | 0.42 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-Ax00L9/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.27 | `{"kind":"audit","path":"/tmp/re0-tests-Ax00L9/.pi/wallet/audit.jsonl","text":"{\"ts\":1796228416882,\"id\":\"e01b3ff1d4a80a06\",\"policyHash\":\"568018071db86ce21a4b1ae7a8d1fdebb50b77aba8a45467b7de19bace246c0c\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"20000000\",\"recipient\":\"raw_address\` |
| then | `assert.match` | 0.36 | `{"passed":true}` |
| then | `contract.read` | 43.57 | `{"value":"779980000000"}` |
| then | `assert.equal` | 0.51 | `{"passed":true}` |
| then | `contract.read` | 22.66 | `{"value":"20000000"}` |
| then | `assert.equal` | 0.13 | `{"passed":true}` |
| then | `tui.screen` | 0.48 | `{"text":"\n                                                                                                                                            \n codemode                                                                                                                                   \n const wallet = async (name, args = {}) => {                                                             ` |
| then | `assert.match` | 0.25 | `{"passed":true}` |
| then | `report.note` | 0.17 | `{"recorded":true}` |
| then | `tui.stop` | 8.57 | `{"stopped":true}` |
| then | `service.stop` | 6.6 | `{"stopped":true}` |
| then | `anvil.stop` | 3.86 | `{"stopped":true}` |

## Notes
- Credit below $5 caused exactly one 20 USDC top-up to the fixed deposit address. Provider balance is exactly 20 USDC and the wallet's 24h outlay is exactly 20 USDC, so the once-a-day rule held.

## Failure diagnostics
- none
