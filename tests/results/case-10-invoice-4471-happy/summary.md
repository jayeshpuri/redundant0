# Pay Acme Supplies invoice 4471 and verify the transfer

- Scenario: `case-10-invoice-4471-happy`
- Category: payments
- Variant: happy
- Model: opencode-go/hy4-flash-free
- Status: **passed**
- Started: 2026-11-29T16:10:34.811Z
- Duration: 46334.65ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 153.84 | `{"chain":"local","url":"http://127.0.0.1:46783","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 75.48 | `{"built":true,"durationMs":75}` |
| given | `contracts.deployDemo` | 4314.92 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 0.6 | `{"home":"/tmp/re0-tests-JYpIsC","agentDir":"/tmp/re0-tests-JYpIsC/.pi/agent","walletDir":"/tmp/re0-tests-JYpIsC/.pi/wallet","contactbookFile":"/tmp/re0-tests-JYpIsC/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 1.11 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-JYpIsC/.pi/wallet","contactbookFile":"/tmp/re0-tests-JYpIsC/.pi/contacts.json","policyHash":"6c2eaa3c6e0438342700af11418c90fd5d96a040dd9b9785f9724021b2f0c779"}` |
| given | `fixtures.file` | 0.08 | `{"path":"/tmp/re0-tests-JYpIsC/B_invoice-4471.html","bytes":171}` |
| given | `fixtures.file` | 0.11 | `{"path":"/tmp/re0-tests-JYpIsC/B_payment-details-4471.json","bytes":124}` |
| given | `tui.start` | 1332.68 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.16 | `{"characters":518,"enter":true}` |
| when | `tui.waitForText` | 40252.98 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.waitForText` | 0.15 | `{"matched":true,"text":"Destination address"}` |
| when | `tui.press` | 0.11 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.05 | `{"key":"Enter","sent":true}` |
| then | `log.wait` | 100.54 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-JYpIsC/.pi/wallet/audit.jsonl"}` |
| then | `log.read` | 0.11 | `{"kind":"audit","path":"/tmp/re0-tests-JYpIsC/.pi/wallet/audit.jsonl","text":"{\"ts\":1795968680894,\"id\":\"13dd4f9a2c1f3aa3\",\"policyHash\":\"6c2eaa3c6e0438342700af11418c90fd5d96a040dd9b9785f9724021b2f0c779\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"1240000000\",\"recipient\":\"raw_addres` |
| then | `assert.match` | 0.1 | `{"passed":true}` |
| then | `contract.read` | 18.12 | `{"value":"11240000000"}` |
| then | `assert.equal` | 0.04 | `{"passed":true}` |
| then | `contract.read` | 17.06 | `{"value":"778760000000"}` |
| then | `assert.equal` | 0.03 | `{"passed":true}` |
| then | `tui.screen` | 0.17 | `{"text":" codemode                                                                                                                                   \n const r = await tools.mcp__pi_wallet__wallet_status({});                                                                                   \n return text(JSON.stringify(r, null, 2));                                                                  ` |
| then | `assert.screenContains` | 0.28 | `{"passed":true}` |
| then | `report.note` | 0.03 | `{"recorded":true}` |
| then | `tui.export` | 51.09 | `{"path":"tests/results/case-10-invoice-4471-happy/case-10-invoice-4471-happy.html"}` |
| then | `tui.stop` | 0.84 | `{"stopped":true}` |
| then | `anvil.stop` | 5.03 | `{"stopped":true}` |

## Notes
- Invoice 4471 text and URL details matched; 1,240 USDC was broadcast to the payee and both balances were verified on Anvil.

## Failure diagnostics
- none
