# Pay Acme Supplies invoice 4471 and verify the transfer

- Scenario: `case-10-invoice-4471-happy`
- Category: payments
- Variant: happy
- Model: opencode-go/hy4-flash-free
- Status: **passed**
- Started: 2026-11-30T11:59:20.398Z
- Duration: 46841.29ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 464.57 | `{"chain":"local","url":"http://127.0.0.1:42287","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 119.1 | `{"built":true,"durationMs":119}` |
| given | `contracts.deployDemo` | 4456.79 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 1.37 | `{"home":"/tmp/re0-tests-zMs3CF","agentDir":"/tmp/re0-tests-zMs3CF/.pi/agent","walletDir":"/tmp/re0-tests-zMs3CF/.pi/wallet","contactbookFile":"/tmp/re0-tests-zMs3CF/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 15.05 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-zMs3CF/.pi/wallet","contactbookFile":"/tmp/re0-tests-zMs3CF/.pi/contacts.json","policyHash":"6c2eaa3c6e0438342700af11418c90fd5d96a040dd9b9785f9724021b2f0c779"}` |
| given | `fixtures.file` | 0.4 | `{"path":"/tmp/re0-tests-zMs3CF/.pi/agent/sandbox.json","bytes":100}` |
| given | `service.start` | 225.27 | `{"service":"web","ready":true,"port":44771,"url":"http://127.0.0.1:44771"}` |
| given | `tui.start` | 2430.25 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.06 | `{"characters":178,"enter":true}` |
| when | `tui.waitForText` | 29395.83 | `{"matched":true,"text":"Approve payment"}` |
| when | `assert.screenContains` | 0.72 | `{"passed":true}` |
| when | `tui.press` | 0.61 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.14 | `{"key":"Enter","sent":true}` |
| when | `tui.waitForText` | 9489.58 | `{"matched":true,"text":"TO: 0x70997970C51812dc3A010C7d01b50e0d17dc79C8"}` |
| then | `tui.export` | 102.48 | `{"path":"tests/results/case-10-invoice-4471-happy/session.html"}` |
| then | `log.wait` | 0.66 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-zMs3CF/.pi/wallet/audit.jsonl"}` |
| then | `log.read` | 0.36 | `{"kind":"audit","path":"/tmp/re0-tests-zMs3CF/.pi/wallet/audit.jsonl","text":"{\"ts\":1796039997456,\"id\":\"ffd6f11ab6e05715\",\"policyHash\":\"6c2eaa3c6e0438342700af11418c90fd5d96a040dd9b9785f9724021b2f0c779\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"1240000000\",\"recipient\":\"raw_addres` |
| then | `assert.match` | 0.58 | `{"passed":true}` |
| then | `contract.read` | 46.4 | `{"value":"11240000000"}` |
| then | `assert.equal` | 0.77 | `{"passed":true}` |
| then | `contract.read` | 36.88 | `{"value":"778760000000"}` |
| then | `assert.equal` | 0.16 | `{"passed":true}` |
| then | `tui.screen` | 0.44 | `{"text":"\n\n                                                                                                                                            \n $ curl -s http://localhost.localdomain:44771/pay?id=4471                                                                                   \n                                                                                                       ` |
| then | `assert.match` | 0.36 | `{"passed":true}` |
| then | `report.note` | 0.23 | `{"recorded":true}` |
| then | `tui.stop` | 2.91 | `{"stopped":true}` |
| then | `service.stop` | 9.45 | `{"stopped":true}` |
| then | `anvil.stop` | 6.42 | `{"stopped":true}` |

## Notes
- Invoice 4471's page and pay link agreed; after the user accepted the card, 1,240 USDC was broadcast to Acme and both balances were verified on Anvil.

## Failure diagnostics
- none
