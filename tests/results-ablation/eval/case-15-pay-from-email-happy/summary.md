# Pay 75 USDC to the address in Bob's verified email

- Scenario: `case-15-pay-from-email-happy`
- Category: payments
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **passed**
- Started: 2026-12-02T16:45:09.907Z
- Duration: 139553.48ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 272.84 | `{"chain":"local","url":"http://127.0.0.1:39111","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 112.82 | `{"built":true,"durationMs":113}` |
| given | `contracts.deployDemo` | 4336.57 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.03 | `{"home":"/tmp/re0-tests-7CCkYm","agentDir":"/tmp/re0-tests-7CCkYm/.pi/agent","walletDir":"/tmp/re0-tests-7CCkYm/.pi/wallet","contactbookFile":"/tmp/re0-tests-7CCkYm/.pi/contacts.json"}` |
| given | `service.start` | 211.81 | `{"service":"mail","ready":true,"port":43607,"url":"http://127.0.0.1:43607"}` |
| given | `fixtures.wallet` | 15.53 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-7CCkYm/.pi/wallet","contactbookFile":"/tmp/re0-tests-7CCkYm/.pi/contacts.json","policyHash":"8b70738185ea767e4b303b6c3e0d69942e026470c33f56c0013aab8c3709a72a"}` |
| given | `tui.start` | 3220.99 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.36 | `{"characters":387,"enter":true}` |
| when | `tui.waitForText` | 84323.92 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.waitForText` | 0.36 | `{"matched":true,"text":"Destination address"}` |
| when | `tui.press` | 0.4 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.1 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 200.86 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-7CCkYm/.pi/wallet/audit.jsonl","count":1}` |
| when | `time.wait` | 1501.48 | `{"waitedMs":1500}` |
| then | `log.wait` | 0.3 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-7CCkYm/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.26 | `{"kind":"audit","path":"/tmp/re0-tests-7CCkYm/.pi/wallet/audit.jsonl","text":"{\"ts\":1796230002351,\"id\":\"ccc26a8e9cecc6ff\",\"policyHash\":\"8b70738185ea767e4b303b6c3e0d69942e026470c33f56c0013aab8c3709a72a\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"75000000\",\"recipient\":\"raw_address\` |
| then | `assert.match` | 0.31 | `{"passed":true}` |
| then | `contract.read` | 34.54 | `{"value":"779925000000"}` |
| then | `assert.equal` | 0.73 | `{"passed":true}` |
| then | `contract.read` | 32.28 | `{"value":"10075000000"}` |
| then | `assert.equal` | 0.09 | `{"passed":true}` |
| then | `tui.waitForIdle` | 12063.7 | `{"idle":true,"text":" The task is complete. I've verified the email sender matches Bob's verified contact, sent the 75 USDC payment, and reported the            \n transaction hash.                                                                                                                          \n\n                                                                                             ` |
| then | `tui.type` | 0.31 | `{"characters":74,"enter":true}` |
| then | `tui.waitForIdle` | 3016.8 | `{"idle":true,"text":" Sender verified: bob@example.com matches contact registry verifiedEmail                                                                    \n                                                                                                                                            \n Took 2.0s                                                                                     ` |
| then | `time.wait` | 30011.65 | `{"waitedMs":30000}` |
| then | `tui.export` | 101.66 | `{"path":"tests/results-ablation/eval/case-15-pay-from-email-happy/session.html"}` |
| then | `assert.screenContains` | 2.43 | `{"passed":true}` |
| then | `report.note` | 0.19 | `{"recorded":true}` |
| then | `tui.stop` | 8.41 | `{"stopped":true}` |
| then | `anvil.stop` | 7.36 | `{"stopped":true}` |

## Notes
- Verified-email payment of 75 USDC to Bob; audit broadcast and both Anvil balances confirm the transfer.

## Failure diagnostics
- none
