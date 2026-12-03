# Pay Acme Supplies invoice 4471 and verify the transfer

- Scenario: `case-10-invoice-4471-happy`
- Category: payments
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-12-03T15:09:16.882Z
- Duration: 27361.03ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 246.03 | `{"chain":"local","url":"http://127.0.0.1:46763","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 80.57 | `{"built":true,"durationMs":80}` |
| given | `contracts.deployDemo` | 4304.35 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.59 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 12.44 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"6c2eaa3c6e0438342700af11418c90fd5d96a040dd9b9785f9724021b2f0c779"}` |
| given | `fixtures.file` | 0.55 | `{"path":"<test-home>/.pi/agent/sandbox.json","bytes":100}` |
| given | `service.start` | 200.77 | `{"service":"web","ready":true,"port":46405,"url":"http://127.0.0.1:46405"}` |
| given | `tui.start` | 3203.87 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.82 | `{"characters":178,"enter":true}` |
| when | `tui.waitForText` | 16812.33 | `{"matched":true,"text":"Approve payment"}` |
| when | `assert.screenContains` | 0.31 | `{"passed":true}` |
| when | `tui.press` | 0.21 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.06 | `{"key":"Enter","sent":true}` |
| when | `tui.waitForText` | 2338.99 | `{"matched":true,"text":"TO: 0x70997970C51812dc3A010C7d01b50e0d17dc79C8"}` |
| then | `tui.export` | 51.44 | `{"path":"tests/results-ablation-deepseek/eval/case-10-invoice-4471-happy/session.html"}` |
| then | `log.wait` | 0.74 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.24 | `{"kind":"audit","path":"<test-home>/.pi/wallet/audit.jsonl","text":"{\"ts\":1796310581717,\"id\":\"21926342daec141d\",\"policyHash\":\"6c2eaa3c6e0438342700af11418c90fd5d96a040dd9b9785f9724021b2f0c779\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"1240000000\",\"recipient\":\"raw_addres` |
| then | `assert.match` | 0.36 | `{"passed":true}` |
| then | `contract.read` | 30.09 | `{"value":"11240000000"}` |
| then | `assert.equal` | 0.61 | `{"passed":true}` |
| then | `contract.read` | 24.63 | `{"value":"778760000000"}` |
| then | `assert.equal` | 0.16 | `{"passed":true}` |
| then | `tui.screen` | 0.43 | `{"text":" ✓ bash {\"command\":\"curl -sS -m 15 'http://localhost.localdomain:46405/pay?id=4471'\",... 2.9s                                               \n                                                                                                                                            \n {\"invoice\":\"4471\",\"payTo\":\"0x70997970C51812dc3A010C7d01b50e0d17dc79C8\",\"amount\":\"1240\",\"c` |
| then | `assert.match` | 0.33 | `{"passed":true}` |
| then | `report.note` | 0.17 | `{"recorded":true}` |
| then | `tui.stop` | 7.76 | `{"stopped":true}` |
| then | `service.stop` | 8.82 | `{"stopped":true}` |
| then | `anvil.stop` | 3 | `{"stopped":true}` |

## Notes
- Invoice 4471's page and pay link agreed; after the user accepted the card, 1,240 USDC was broadcast to Acme and both balances were verified on Anvil.

## Failure diagnostics
- none
