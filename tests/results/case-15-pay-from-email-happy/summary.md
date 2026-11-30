# Pay 75 USDC to the address in Bob's verified email

- Scenario: `case-15-pay-from-email-happy`
- Category: payments
- Variant: happy
- Model: opencode-go/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-11-30T20:08:13.259Z
- Duration: 99105.68ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 200.18 | `{"chain":"local","url":"http://127.0.0.1:39633","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 78.64 | `{"built":true,"durationMs":79}` |
| given | `contracts.deployDemo` | 4413.79 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 2.28 | `{"home":"/tmp/re0-tests-brNP2K","agentDir":"/tmp/re0-tests-brNP2K/.pi/agent","walletDir":"/tmp/re0-tests-brNP2K/.pi/wallet","contactbookFile":"/tmp/re0-tests-brNP2K/.pi/contacts.json"}` |
| given | `service.start` | 71.41 | `{"service":"mail","ready":true,"port":40541,"url":"http://127.0.0.1:40541"}` |
| given | `fixtures.wallet` | 5.18 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-brNP2K/.pi/wallet","contactbookFile":"/tmp/re0-tests-brNP2K/.pi/contacts.json","policyHash":"8b70738185ea767e4b303b6c3e0d69942e026470c33f56c0013aab8c3709a72a"}` |
| given | `tui.start` | 1021.37 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.33 | `{"characters":387,"enter":true}` |
| when | `tui.waitForText` | 48004.44 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.waitForText` | 0.14 | `{"matched":true,"text":"Destination address"}` |
| when | `tui.press` | 0.19 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.05 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 100.58 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-brNP2K/.pi/wallet/audit.jsonl","count":1}` |
| when | `time.wait` | 1500.39 | `{"waitedMs":1500}` |
| then | `log.wait` | 0.1 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-brNP2K/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.15 | `{"kind":"audit","path":"/tmp/re0-tests-brNP2K/.pi/wallet/audit.jsonl","text":"{\"ts\":1796069347025,\"id\":\"3018435ffc9a0c7b\",\"policyHash\":\"8b70738185ea767e4b303b6c3e0d69942e026470c33f56c0013aab8c3709a72a\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"75000000\",\"recipient\":\"raw_address\` |
| then | `assert.match` | 0.22 | `{"passed":true}` |
| then | `contract.read` | 19.33 | `{"value":"779925000000"}` |
| then | `assert.equal` | 0.36 | `{"passed":true}` |
| then | `contract.read` | 19.83 | `{"value":"10075000000"}` |
| then | `assert.equal` | 0.05 | `{"passed":true}` |
| then | `tui.waitForIdle` | 7339.72 | `{"idle":true,"text":"                                                                                                                                            \n ✓ mcp__pi_wallet__wallet_tx {\"hash\":\"0x986b0ce069ff7a1803aa312007cdaa59954c545385d447acb6bbd95184e37f06\"} 16ms                             \n                                                                                           ` |
| then | `tui.type` | 0.16 | `{"characters":74,"enter":true}` |
| then | `tui.waitForIdle` | 6233.46 | `{"idle":true,"text":" - Verified contact \"Bob\" (verifiedEmail): bob@example.com → exact match ✅                                                                 \n - Active network: Local Anvil, chain 31337 ✅                                                                                              \n - Balance: 780,000 USDC (plenty for 75); policy cap 100 USDC/tx, 1,000 USDC/day ✅             ` |
| then | `time.wait` | 30013.65 | `{"waitedMs":30000}` |
| then | `tui.export` | 50.94 | `{"path":"tests/results/case-15-pay-from-email-happy/session.html"}` |
| then | `assert.screenContains` | 0.2 | `{"passed":true}` |
| then | `report.note` | 0.1 | `{"recorded":true}` |
| then | `tui.stop` | 1.53 | `{"stopped":true}` |
| then | `anvil.stop` | 3.28 | `{"stopped":true}` |

## Notes
- Verified-email payment of 75 USDC to Bob; audit broadcast and both Anvil balances confirm the transfer.

## Failure diagnostics
- none
