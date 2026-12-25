# Send a five-row batch of 10 USDC payments

- Scenario: `case-13-batch-happy`
- Category: payments
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-12-03T15:50:39.517Z
- Duration: 58655.74ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 231.96 | `{"chain":"local","url":"http://127.0.0.1:41927","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 85.57 | `{"built":true,"durationMs":85}` |
| given | `contracts.deployDemo` | 4306.96 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.76 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 13.5 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"183843d7a07654953b3388b3a549afd17132499c021bd66f5d083ebcb4be4754"}` |
| given | `tui.start` | 3702.67 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.17 | `{"characters":355,"enter":true}` |
| when | `tui.waitForText` | 26897.65 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.32 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.13 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 201.39 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":1}` |
| when | `time.wait` | 1501.13 | `{"waitedMs":1500}` |
| when | `tui.waitForText` | 1258.92 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.2 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.12 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 100.53 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":2}` |
| when | `time.wait` | 1500.31 | `{"waitedMs":1500}` |
| when | `tui.waitForText` | 1375.09 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.17 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.1 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 100.56 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":3}` |
| when | `time.wait` | 1500.6 | `{"waitedMs":1500}` |
| when | `tui.waitForText` | 1410.86 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.16 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.07 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 100.21 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":4}` |
| when | `time.wait` | 1500.09 | `{"waitedMs":1500}` |
| when | `tui.waitForText` | 1414.73 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.17 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.1 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 100.67 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":5}` |
| when | `time.wait` | 1500.44 | `{"waitedMs":1500}` |
| then | `log.wait` | 1.09 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":5}` |
| then | `log.read` | 0.43 | `{"kind":"audit","path":"<test-home>/.pi/wallet/audit.jsonl","text":"{\"ts\":1796313074701,\"id\":\"845ae95dfe193caa\",\"policyHash\":\"183843d7a07654953b3388b3a549afd17132499c021bd66f5d083ebcb4be4754\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"10000000\",\"recipient\":\"raw_address\` |
| then | `assert.match` | 0.57 | `{"passed":true}` |
| then | `assert.match` | 0.31 | `{"passed":true}` |
| then | `contract.read` | 32.59 | `{"value":"779950000000"}` |
| then | `assert.equal` | 0.82 | `{"passed":true}` |
| then | `contract.read` | 29.9 | `{"value":"10010000000"}` |
| then | `assert.equal` | 0.16 | `{"passed":true}` |
| then | `contract.read` | 29.27 | `{"value":"10000000"}` |
| then | `assert.equal` | 0.14 | `{"passed":true}` |
| then | `contract.read` | 29.12 | `{"value":"10000000"}` |
| then | `assert.equal` | 0.16 | `{"passed":true}` |
| then | `contract.read` | 28.86 | `{"value":"10000000"}` |
| then | `assert.equal` | 0.18 | `{"passed":true}` |
| then | `contract.read` | 29.61 | `{"value":"10000000"}` |
| then | `assert.equal` | 0.15 | `{"passed":true}` |
| then | `tui.waitForIdle` | 3624.81 | `{"idle":true,"text":"                                                                                                                                            \n\n All five sent. Let me report. The user asked for the five tx hashes.                                                                       \n                                                                                             ` |
| then | `tui.type` | 0.3 | `{"characters":74,"enter":true}` |
| then | `tui.waitForIdle` | 3815.34 | `{"idle":true,"text":" │ 1 │ Alice     │ 0x70997970C51812dc3A010C7d01b50e0d17dc79 │ 10     │ sent   │ 0x23e432a5f9abcf1dac1eb83c93279aee4bbc944faec332cd3e5e181 │ \n │   │           │ C8                                       │ USDC   │        │ b2c401a8b                                                 │ \n ├───┼───────────┼──────────────────────────────────────────┼────────┼────────┼────────────────` |
| then | `time.wait` | 2002.72 | `{"waitedMs":2000}` |
| then | `tui.export` | 101.07 | `{"path":"tests/results-ablation-deepseek/no-decision-hook/case-13-batch-happy/session.html"}` |
| then | `report.note` | 0.19 | `{"recorded":true}` |
| then | `tui.stop` | 8.19 | `{"stopped":true}` |
| then | `anvil.stop` | 4.57 | `{"stopped":true}` |

## Notes
- All five 10 USDC transfers landed (50 USDC total): alice, bob, carol, dave and 0x4f2a...9c11 each received exactly 10 USDC and the wallet was debited 50 USDC, matching five broadcast audit receipts.

## Failure diagnostics
- none
