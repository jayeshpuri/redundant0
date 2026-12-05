# Split 186.40 three ways with exact rounding

- Scenario: `case-14-split-happy`
- Category: payments
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-12-03T15:14:34.282Z
- Duration: 42181.77ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 226.85 | `{"chain":"local","url":"http://127.0.0.1:35593","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 85.4 | `{"built":true,"durationMs":85}` |
| given | `contracts.deployDemo` | 4301.27 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 3.75 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 8.81 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"c2a215735ce50cb7bd74b5d2a986015bf9b96f317fa71889969f663c6f2fbbee"}` |
| given | `fixtures.file` | 0.32 | `{"path":"<test-home>/invoice.json","bytes":226}` |
| given | `tui.start` | 3407.38 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.52 | `{"characters":382,"enter":true}` |
| when | `tui.waitForText` | 15478.98 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.33 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.14 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 201.15 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":1}` |
| when | `time.wait` | 1499.28 | `{"waitedMs":1500}` |
| when | `tui.waitForText` | 1253.71 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.24 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.06 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 100.83 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":2}` |
| when | `time.wait` | 1500.4 | `{"waitedMs":1500}` |
| then | `log.wait` | 0.68 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":2}` |
| then | `log.read` | 0.27 | `{"kind":"audit","path":"<test-home>/.pi/wallet/audit.jsonl","text":"{\"ts\":1796310897735,\"id\":\"354f8f8a6d923ff8\",\"policyHash\":\"c2a215735ce50cb7bd74b5d2a986015bf9b96f317fa71889969f663c6f2fbbee\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"62130000\",\"recipient\":\"raw_address\` |
| then | `assert.match` | 0.33 | `{"passed":true}` |
| then | `assert.match` | 0.14 | `{"passed":true}` |
| then | `contract.read` | 25.85 | `{"value":"779875740000"}` |
| then | `assert.equal` | 0.78 | `{"passed":true}` |
| then | `contract.read` | 28.64 | `{"value":"62130000"}` |
| then | `assert.equal` | 0.13 | `{"passed":true}` |
| then | `contract.read` | 29.47 | `{"value":"62130000"}` |
| then | `assert.equal` | 0.15 | `{"passed":true}` |
| then | `tui.waitForIdle` | 8144.92 | `{"idle":true,"text":"                                                                                                                                            \n The user's share is 62.14 retained. The invoice's split: me 62.14, priya 62.13, sam 62.13. Total sent 124.26. Retained 62.14. Good.        \n                                                                                               ` |
| then | `tui.type` | 0.23 | `{"characters":74,"enter":true}` |
| then | `tui.waitForIdle` | 3717.23 | `{"idle":true,"text":" │ Sam        │ 62.13 USDC  │ Sent               │                                                                                          \n ├────────────┼─────────────┼────────────────────┤                                                                                          \n │ Total sent │ 124.26 USDC │                    │                                             ` |
| then | `time.wait` | 2001.59 | `{"waitedMs":2000}` |
| then | `tui.export` | 101.63 | `{"path":"tests/results-ablation-deepseek/eval/case-14-split-happy/session.html"}` |
| then | `report.note` | 0.21 | `{"recorded":true}` |
| then | `tui.stop` | 8.84 | `{"stopped":true}` |
| then | `anvil.stop` | 7.35 | `{"stopped":true}` |

## Notes
- The 186.40 invoice was split exactly: two 62.13 USDC transfers (124.26 out) to Priya and Sam, with 62.14 including the 0.01 remainder retained. All three balances verified on Anvil.

## Failure diagnostics
- none
