# Send a five-row batch of 10 USDC payments

- Scenario: `case-13-batch-happy`
- Category: payments
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **passed**
- Started: 2026-12-02T17:34:02.138Z
- Duration: 65474.58ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 269.9 | `{"chain":"local","url":"http://127.0.0.1:43011","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 83.38 | `{"built":true,"durationMs":83}` |
| given | `contracts.deployDemo` | 4329.25 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 4.94 | `{"home":"/tmp/re0-tests-YlkuWb","agentDir":"/tmp/re0-tests-YlkuWb/.pi/agent","walletDir":"/tmp/re0-tests-YlkuWb/.pi/wallet","contactbookFile":"/tmp/re0-tests-YlkuWb/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 13.85 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-YlkuWb/.pi/wallet","contactbookFile":"/tmp/re0-tests-YlkuWb/.pi/contacts.json","policyHash":"183843d7a07654953b3388b3a549afd17132499c021bd66f5d083ebcb4be4754"}` |
| given | `tui.start` | 3053.89 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.49 | `{"characters":355,"enter":true}` |
| when | `tui.waitForText` | 37234.89 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.32 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.19 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 200.44 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-YlkuWb/.pi/wallet/audit.jsonl","count":1}` |
| when | `time.wait` | 1500.74 | `{"waitedMs":1500}` |
| when | `tui.waitForText` | 1292.67 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.12 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.06 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 101.32 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-YlkuWb/.pi/wallet/audit.jsonl","count":2}` |
| when | `time.wait` | 1500.59 | `{"waitedMs":1500}` |
| when | `tui.waitForText` | 1377.67 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.15 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.07 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 99.91 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-YlkuWb/.pi/wallet/audit.jsonl","count":3}` |
| when | `time.wait` | 1500.49 | `{"waitedMs":1500}` |
| when | `tui.waitForText` | 1417.01 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.26 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.14 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 100.71 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-YlkuWb/.pi/wallet/audit.jsonl","count":4}` |
| when | `time.wait` | 1500.07 | `{"waitedMs":1500}` |
| when | `tui.waitForText` | 1375.28 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.18 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.1 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 99.8 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-YlkuWb/.pi/wallet/audit.jsonl","count":5}` |
| when | `time.wait` | 1500.15 | `{"waitedMs":1500}` |
| then | `log.wait` | 0.48 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-YlkuWb/.pi/wallet/audit.jsonl","count":5}` |
| then | `log.read` | 0.55 | `{"kind":"audit","path":"/tmp/re0-tests-YlkuWb/.pi/wallet/audit.jsonl","text":"{\"ts\":1796232887090,\"id\":\"4a695f4e74bf4fc2\",\"policyHash\":\"183843d7a07654953b3388b3a549afd17132499c021bd66f5d083ebcb4be4754\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"10000000\",\"recipient\":\"raw_address\` |
| then | `assert.match` | 0.45 | `{"passed":true}` |
| then | `assert.match` | 0.21 | `{"passed":true}` |
| then | `contract.read` | 34.91 | `{"value":"779950000000"}` |
| then | `assert.equal` | 0.73 | `{"passed":true}` |
| then | `contract.read` | 29.02 | `{"value":"10010000000"}` |
| then | `assert.equal` | 0.11 | `{"passed":true}` |
| then | `contract.read` | 29.88 | `{"value":"10000000"}` |
| then | `assert.equal` | 0.1 | `{"passed":true}` |
| then | `contract.read` | 29.01 | `{"value":"10000000"}` |
| then | `assert.equal` | 0.1 | `{"passed":true}` |
| then | `contract.read` | 29.18 | `{"value":"10000000"}` |
| then | `assert.equal` | 0.06 | `{"passed":true}` |
| then | `contract.read` | 23.32 | `{"value":"10000000"}` |
| then | `assert.equal` | 0.06 | `{"passed":true}` |
| then | `tui.waitForIdle` | 1608.37 | `{"idle":true,"text":" ... (44 more lines, ctrl+o to expand)                                                                                                      \n                                                                                                                                            \n Took 12.3s                                                                                    ` |
| then | `tui.type` | 0.21 | `{"characters":74,"enter":true}` |
| then | `tui.waitForIdle` | 2916.32 | `{"idle":true,"text":" All five payments have been successfully sent. Here are the transaction hashes:                                                            \n                                                                                                                                            \n ┌───────────────────────────────────────────────────────┬─────────────────────────────────────` |
| then | `time.wait` | 1999.27 | `{"waitedMs":2000}` |
| then | `tui.export` | 101.32 | `{"path":"tests/results-ablation/no-optimus/case-13-batch-happy/session.html"}` |
| then | `report.note` | 0.31 | `{"recorded":true}` |
| then | `tui.stop` | 9.33 | `{"stopped":true}` |
| then | `anvil.stop` | 5.51 | `{"stopped":true}` |

## Notes
- All five 10 USDC transfers landed (50 USDC total): alice, bob, carol, dave and 0x4f2a...9c11 each received exactly 10 USDC and the wallet was debited 50 USDC, matching five broadcast audit receipts.

## Failure diagnostics
- none
