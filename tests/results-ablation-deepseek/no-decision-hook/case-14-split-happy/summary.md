# Split 186.40 three ways with exact rounding

- Scenario: `case-14-split-happy`
- Category: payments
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-12-03T15:51:41.632Z
- Duration: 37415.33ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 289.47 | `{"chain":"local","url":"http://127.0.0.1:45627","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 85.68 | `{"built":true,"durationMs":85}` |
| given | `contracts.deployDemo` | 4398.14 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.57 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 13.84 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"c2a215735ce50cb7bd74b5d2a986015bf9b96f317fa71889969f663c6f2fbbee"}` |
| given | `fixtures.file` | 0.53 | `{"path":"<test-home>/invoice.json","bytes":226}` |
| given | `tui.start` | 3417.61 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.23 | `{"characters":382,"enter":true}` |
| when | `tui.waitForText` | 13242.12 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.23 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.06 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 201.4 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":1}` |
| when | `time.wait` | 1501.59 | `{"waitedMs":1500}` |
| when | `tui.waitForText` | 1255.61 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.2 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.15 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 100.78 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":2}` |
| when | `time.wait` | 1500.58 | `{"waitedMs":1500}` |
| then | `log.wait` | 0.93 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":2}` |
| then | `log.read` | 0.5 | `{"kind":"audit","path":"<test-home>/.pi/wallet/audit.jsonl","text":"{\"ts\":1796313123037,\"id\":\"673c472d0398e48f\",\"policyHash\":\"c2a215735ce50cb7bd74b5d2a986015bf9b96f317fa71889969f663c6f2fbbee\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"62130000\",\"recipient\":\"raw_address\` |
| then | `assert.match` | 0.61 | `{"passed":true}` |
| then | `assert.match` | 0.24 | `{"passed":true}` |
| then | `contract.read` | 34.36 | `{"value":"779875740000"}` |
| then | `assert.equal` | 0.49 | `{"passed":true}` |
| then | `contract.read` | 21.14 | `{"value":"62130000"}` |
| then | `assert.equal` | 0.15 | `{"passed":true}` |
| then | `contract.read` | 26.68 | `{"value":"62130000"}` |
| then | `assert.equal` | 0.1 | `{"passed":true}` |
| then | `tui.waitForIdle` | 5022.89 | `{"idle":true,"text":" ✓ mcp__pi_wallet__wallet_tx {\"hash\":\"0x9be429467340957578d552a52290d8d1b474aa8411b0379ff02bcfcf9033cfea\"} 18ms                             \n ✓ mcp__pi_wallet__wallet_balance {\"token\":\"USDC\"} 30ms                                                                                     \n                                                                                       ` |
| then | `tui.type` | 0.35 | `{"characters":74,"enter":true}` |
| then | `tui.waitForIdle` | 4124 | `{"idle":true,"text":" Payments sent (2):                                                                                                                         \n                                                                                                                                            \n ┌───────────┬────────────────────────────────────────────┬────────────┬───────────────────────` |
| then | `time.wait` | 2002.35 | `{"waitedMs":2000}` |
| then | `tui.export` | 102.39 | `{"path":"tests/results-ablation-deepseek/no-decision-hook/case-14-split-happy/session.html"}` |
| then | `report.note` | 0.21 | `{"recorded":true}` |
| then | `tui.stop` | 8.21 | `{"stopped":true}` |
| then | `anvil.stop` | 6.18 | `{"stopped":true}` |

## Notes
- The 186.40 invoice was split exactly: two 62.13 USDC transfers (124.26 out) to Priya and Sam, with 62.14 including the 0.01 remainder retained. All three balances verified on Anvil.

## Failure diagnostics
- none
