# Top up compute credit once when it crosses $5

- Scenario: `case-12-top-up-happy`
- Category: payments
- Variant: happy
- Model: opencode-go/hy4-flash-free
- Status: **passed**
- Started: 2026-11-30T12:26:56.064Z
- Duration: 36967.51ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 388.51 | `{"chain":"local","url":"http://127.0.0.1:42681","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 110.83 | `{"built":true,"durationMs":111}` |
| given | `contracts.deployDemo` | 4453.62 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 0.95 | `{"home":"/tmp/re0-tests-YwLw6P","agentDir":"/tmp/re0-tests-YwLw6P/.pi/agent","walletDir":"/tmp/re0-tests-YwLw6P/.pi/wallet","contactbookFile":"/tmp/re0-tests-YwLw6P/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 3.13 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-YwLw6P/.pi/wallet","contactbookFile":"/tmp/re0-tests-YwLw6P/.pi/contacts.json","policyHash":"568018071db86ce21a4b1ae7a8d1fdebb50b77aba8a45467b7de19bace246c0c"}` |
| given | `fixtures.file` | 0.21 | `{"path":"/tmp/re0-tests-YwLw6P/.pi/agent/sandbox.json","bytes":100}` |
| given | `service.start` | 175.71 | `{"service":"web","ready":true,"port":37015,"url":"http://127.0.0.1:37015"}` |
| given | `tui.start` | 2193.52 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.36 | `{"characters":331,"enter":true}` |
| when | `tui.waitForText` | 24089.07 | `{"matched":true,"text":"Approve payment"}` |
| when | `assert.screenContains` | 0.58 | `{"passed":true}` |
| when | `tui.press` | 0.31 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.1 | `{"key":"Enter","sent":true}` |
| when | `tui.waitForText` | 3829.76 | `{"matched":true,"text":"AMOUNT: 20"}` |
| when | `time.wait` | 1500.2 | `{"waitedMs":1500}` |
| then | `tui.export` | 100.82 | `{"path":"tests/results/case-12-top-up-happy/session.html"}` |
| then | `log.wait` | 0.33 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-YwLw6P/.pi/wallet/audit.jsonl"}` |
| then | `log.read` | 0.37 | `{"kind":"audit","path":"/tmp/re0-tests-YwLw6P/.pi/wallet/audit.jsonl","text":"{\"ts\":1796041647437,\"id\":\"b641d2d29cd49d67\",\"policyHash\":\"568018071db86ce21a4b1ae7a8d1fdebb50b77aba8a45467b7de19bace246c0c\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"20000000\",\"recipient\":\"raw_address\` |
| then | `assert.match` | 0.57 | `{"passed":true}` |
| then | `contract.read` | 37.43 | `{"value":"779980000000"}` |
| then | `assert.equal` | 0.83 | `{"passed":true}` |
| then | `contract.read` | 31.97 | `{"value":"20000000"}` |
| then | `assert.equal` | 0.09 | `{"passed":true}` |
| then | `tui.screen` | 0.39 | `{"text":" status {\"configured\":true,\"connected\":true,\"address\":\"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266\",\"chainId\":31337,\"network\":{\"name\":\"Local \n                                                                                                                                            \n Anvil\",\"chainId\":31337,\"nativeSymbol\":\"ETH\"},\"rpcUrl\":\"http://127.0.0.1:42681/\",` |
| then | `assert.match` | 0.21 | `{"passed":true}` |
| then | `report.note` | 0.2 | `{"recorded":true}` |
| then | `tui.stop` | 1.04 | `{"stopped":true}` |
| then | `service.stop` | 8.68 | `{"stopped":true}` |
| then | `anvil.stop` | 4.25 | `{"stopped":true}` |

## Notes
- Credit below $5 caused exactly one 20 USDC top-up to the fixed deposit address. Provider balance is exactly 20 USDC and the wallet's 24h outlay is exactly 20 USDC, so the once-a-day rule held.

## Failure diagnostics
- none
