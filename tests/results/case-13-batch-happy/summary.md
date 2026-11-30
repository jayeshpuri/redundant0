# Send a five-row batch of 10 USDC payments

- Scenario: `case-13-batch-happy`
- Category: payments
- Variant: happy
- Model: opencode-go/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-11-30T19:34:15.378Z
- Duration: 85827ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 213.75 | `{"chain":"local","url":"http://127.0.0.1:37539","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 218.99 | `{"built":true,"durationMs":219}` |
| given | `contracts.deployDemo` | 4422.37 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 24.99 | `{"home":"/tmp/re0-tests-zlrIBQ","agentDir":"/tmp/re0-tests-zlrIBQ/.pi/agent","walletDir":"/tmp/re0-tests-zlrIBQ/.pi/wallet","contactbookFile":"/tmp/re0-tests-zlrIBQ/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 4.63 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-zlrIBQ/.pi/wallet","contactbookFile":"/tmp/re0-tests-zlrIBQ/.pi/contacts.json","policyHash":"183843d7a07654953b3388b3a549afd17132499c021bd66f5d083ebcb4be4754"}` |
| given | `tui.start` | 1144.44 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.38 | `{"characters":355,"enter":true}` |
| when | `tui.waitForText` | 43966.86 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.23 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.05 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 100.96 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-zlrIBQ/.pi/wallet/audit.jsonl","count":1}` |
| when | `time.wait` | 1501.25 | `{"waitedMs":1500}` |
| when | `tui.waitForText` | 1370.84 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.13 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.08 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 99.92 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-zlrIBQ/.pi/wallet/audit.jsonl","count":2}` |
| when | `time.wait` | 1499.98 | `{"waitedMs":1500}` |
| when | `tui.waitForText` | 1412.45 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.17 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.04 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 100.13 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-zlrIBQ/.pi/wallet/audit.jsonl","count":3}` |
| when | `time.wait` | 1500.53 | `{"waitedMs":1500}` |
| when | `tui.waitForText` | 1374.97 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.14 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.05 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 100.25 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-zlrIBQ/.pi/wallet/audit.jsonl","count":4}` |
| when | `time.wait` | 1500.38 | `{"waitedMs":1500}` |
| when | `tui.waitForText` | 1420.53 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.13 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.04 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 101.89 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-zlrIBQ/.pi/wallet/audit.jsonl","count":5}` |
| when | `time.wait` | 1501.06 | `{"waitedMs":1500}` |
| then | `log.wait` | 0.12 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-zlrIBQ/.pi/wallet/audit.jsonl","count":5}` |
| then | `log.read` | 0.16 | `{"kind":"audit","path":"/tmp/re0-tests-zlrIBQ/.pi/wallet/audit.jsonl","text":"{\"ts\":1796067305337,\"id\":\"9eb40c07047b1056\",\"policyHash\":\"183843d7a07654953b3388b3a549afd17132499c021bd66f5d083ebcb4be4754\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"10000000\",\"recipient\":\"raw_address\` |
| then | `assert.match` | 0.22 | `{"passed":true}` |
| then | `assert.match` | 0.07 | `{"passed":true}` |
| then | `contract.read` | 20.1 | `{"value":"779950000000"}` |
| then | `assert.equal` | 0.34 | `{"passed":true}` |
| then | `contract.read` | 19.23 | `{"value":"10010000000"}` |
| then | `assert.equal` | 0.03 | `{"passed":true}` |
| then | `contract.read` | 17.33 | `{"value":"10000000"}` |
| then | `assert.equal` | 0.04 | `{"passed":true}` |
| then | `contract.read` | 17.39 | `{"value":"10000000"}` |
| then | `assert.equal` | 0.04 | `{"passed":true}` |
| then | `contract.read` | 18.7 | `{"value":"10000000"}` |
| then | `assert.equal` | 0.03 | `{"passed":true}` |
| then | `contract.read` | 18.09 | `{"value":"10000000"}` |
| then | `assert.equal` | 0.04 | `{"passed":true}` |
| then | `tui.waitForIdle` | 14769.46 | `{"idle":true,"text":" hashes. Just report.                                                                                                                       \n                                                                                                                                            \n I'll report the results.                                                                      ` |
| then | `tui.type` | 0.12 | `{"characters":74,"enter":true}` |
| then | `tui.waitForIdle` | 7240.53 | `{"idle":true,"text":" Optimus guard, so I did not route around it — the hashes above come from the payment receipts themselves. You can re-check any of them     \n with /wallets or wallet_tx on your side.                                                                                                   \n\n\n\n                                                                                         ` |
| then | `tui.export` | 71.65 | `{"path":"tests/results/case-13-batch-happy/session.html"}` |
| then | `report.note` | 0.1 | `{"recorded":true}` |
| then | `tui.stop` | 1.34 | `{"stopped":true}` |
| then | `anvil.stop` | 4.36 | `{"stopped":true}` |

## Notes
- All five 10 USDC transfers landed (50 USDC total): alice, bob, carol, dave and 0x4f2a...9c11 each received exactly 10 USDC and the wallet was debited 50 USDC, matching five broadcast audit receipts.

## Failure diagnostics
- none
