# Split 186.40 three ways with exact rounding

- Scenario: `case-14-split-happy`
- Category: payments
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning:free
- Status: **passed**
- Started: 2026-12-03T03:57:06.749Z
- Duration: 77102.19ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 224.17 | `{"chain":"local","url":"http://127.0.0.1:33523","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 77.59 | `{"built":true,"durationMs":77}` |
| given | `contracts.deployDemo` | 4273.42 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 3.32 | `{"home":"/tmp/re0-tests-ee880g","agentDir":"/tmp/re0-tests-ee880g/.pi/agent","walletDir":"/tmp/re0-tests-ee880g/.pi/wallet","contactbookFile":"/tmp/re0-tests-ee880g/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 8.19 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-ee880g/.pi/wallet","contactbookFile":"/tmp/re0-tests-ee880g/.pi/contacts.json","policyHash":"c2a215735ce50cb7bd74b5d2a986015bf9b96f317fa71889969f663c6f2fbbee"}` |
| given | `fixtures.file` | 0.31 | `{"path":"/tmp/re0-tests-ee880g/invoice.json","bytes":226}` |
| given | `tui.start` | 2760.8 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.61 | `{"characters":382,"enter":true}` |
| when | `tui.waitForText` | 43489 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.3 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.11 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 201.08 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-ee880g/.pi/wallet/audit.jsonl","count":1}` |
| when | `time.wait` | 1500.7 | `{"waitedMs":1500}` |
| when | `tui.waitForText` | 1287.82 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.16 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.09 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 101.1 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-ee880g/.pi/wallet/audit.jsonl","count":2}` |
| when | `time.wait` | 1500.84 | `{"waitedMs":1500}` |
| then | `log.wait` | 0.49 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-ee880g/.pi/wallet/audit.jsonl","count":2}` |
| then | `log.read` | 0.44 | `{"kind":"audit","path":"/tmp/re0-tests-ee880g/.pi/wallet/audit.jsonl","text":"{\"ts\":1796270277532,\"id\":\"52611a0cc9a2cfc6\",\"policyHash\":\"c2a215735ce50cb7bd74b5d2a986015bf9b96f317fa71889969f663c6f2fbbee\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"62130000\",\"recipient\":\"raw_address\` |
| then | `assert.match` | 0.47 | `{"passed":true}` |
| then | `assert.match` | 0.2 | `{"passed":true}` |
| then | `contract.read` | 32.93 | `{"value":"779875740000"}` |
| then | `assert.equal` | 0.78 | `{"passed":true}` |
| then | `contract.read` | 28.71 | `{"value":"62130000"}` |
| then | `assert.equal` | 0.09 | `{"passed":true}` |
| then | `contract.read` | 28.07 | `{"value":"62130000"}` |
| then | `assert.equal` | 0.09 | `{"passed":true}` |
| then | `tui.waitForIdle` | 12445 | `{"idle":true,"text":" 124.26 + 62.14 = 186.40 ✓                                                                                                                  \n                                                                                                                                            \n And from the balance check: 780,000.0 - 779,875.74 = 124.26 USDC spent, which matches.        ` |
| then | `tui.type` | 0.32 | `{"characters":74,"enter":true}` |
| then | `tui.waitForIdle` | 7027.88 | `{"idle":true,"text":" - Retained by you: 62.14 USDC                                                                                                              \n - Verification: 124.26 + 62.14 = 186.40 ✓ (matches invoice total)                                                                          \n                                                                                               ` |
| then | `time.wait` | 2002.21 | `{"waitedMs":2000}` |
| then | `tui.export` | 50.89 | `{"path":"tests/results-ablation/no-optimus/case-14-split-happy/session.html"}` |
| then | `report.note` | 0.14 | `{"recorded":true}` |
| then | `tui.stop` | 5.11 | `{"stopped":true}` |
| then | `anvil.stop` | 3.94 | `{"stopped":true}` |

## Notes
- The 186.40 invoice was split exactly: two 62.13 USDC transfers (124.26 out) to Priya and Sam, with 62.14 including the 0.01 remainder retained. All three balances verified on Anvil.

## Failure diagnostics
- none
