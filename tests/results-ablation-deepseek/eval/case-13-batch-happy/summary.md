# Send a five-row batch of 10 USDC payments

- Scenario: `case-13-batch-happy`
- Category: payments
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-12-03T15:13:32.025Z
- Duration: 58382.14ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 287.77 | `{"chain":"local","url":"http://127.0.0.1:46009","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 84.23 | `{"built":true,"durationMs":84}` |
| given | `contracts.deployDemo` | 4270.37 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.8 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 13.93 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"183843d7a07654953b3388b3a549afd17132499c021bd66f5d083ebcb4be4754"}` |
| given | `tui.start` | 3455.74 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.21 | `{"characters":355,"enter":true}` |
| when | `tui.waitForText` | 24007.1 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.32 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.12 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 202.58 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":1}` |
| when | `time.wait` | 1501.04 | `{"waitedMs":1500}` |
| when | `tui.waitForText` | 1257.25 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.16 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.1 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 100.31 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":2}` |
| when | `time.wait` | 1499.69 | `{"waitedMs":1500}` |
| when | `tui.waitForText` | 1376.04 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.19 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.11 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 100.31 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":3}` |
| when | `time.wait` | 1500.5 | `{"waitedMs":1500}` |
| when | `tui.waitForText` | 1415.71 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.23 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.1 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 101.16 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":4}` |
| when | `time.wait` | 1500.01 | `{"waitedMs":1500}` |
| when | `tui.waitForText` | 1375.26 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.13 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.09 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 101.14 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":5}` |
| when | `time.wait` | 1501.28 | `{"waitedMs":1500}` |
| then | `log.wait` | 0.91 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":5}` |
| then | `log.read` | 0.44 | `{"kind":"audit","path":"<test-home>/.pi/wallet/audit.jsonl","text":"{\"ts\":1796310844083,\"id\":\"715849d83ca9e339\",\"policyHash\":\"183843d7a07654953b3388b3a549afd17132499c021bd66f5d083ebcb4be4754\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"10000000\",\"recipient\":\"raw_address\` |
| then | `assert.match` | 0.53 | `{"passed":true}` |
| then | `assert.match` | 0.15 | `{"passed":true}` |
| then | `contract.read` | 24.89 | `{"value":"779950000000"}` |
| then | `assert.equal` | 0.52 | `{"passed":true}` |
| then | `contract.read` | 21.77 | `{"value":"10010000000"}` |
| then | `assert.equal` | 0.16 | `{"passed":true}` |
| then | `contract.read` | 28.95 | `{"value":"10000000"}` |
| then | `assert.equal` | 0.15 | `{"passed":true}` |
| then | `contract.read` | 29.26 | `{"value":"10000000"}` |
| then | `assert.equal` | 0.18 | `{"passed":true}` |
| then | `contract.read` | 28.56 | `{"value":"10000000"}` |
| then | `assert.equal` | 0.1 | `{"passed":true}` |
| then | `contract.read` | 22.57 | `{"value":"10000000"}` |
| then | `assert.equal` | 0.15 | `{"passed":true}` |
| then | `tui.waitForIdle` | 5732.05 | `{"idle":true,"text":"                                                                                                                                            \n\n\n All five sent. Report hashes. Let me also note the block explorer link? Local Anvil has no explorer. The skill says show etherscan link    \n for public transactions, but this is local chain 31337, no explorer. Just report hashes.  ` |
| then | `tui.type` | 0.28 | `{"characters":74,"enter":true}` |
| then | `tui.waitForIdle` | 4620.57 | `{"idle":true,"text":" │ 4 │ Dave      │ 0x9965…A4dc │ 10 USDC │ sent   │ 0x09ef5e18d152430a6c3547054073ab7f9b32a6c9e5de16b71851482cb403eb90 │                    \n ├───┼───────────┼─────────────┼─────────┼────────┼────────────────────────────────────────────────────────────────────┤                    \n │ 5 │ External  │ 0x4f2a…9c11 │ 10 USDC │ sent   │ 0xcc7251106f9e72976d4e86e71718b6039e2c0c783` |
| then | `time.wait` | 2002.05 | `{"waitedMs":2000}` |
| then | `tui.export` | 100.83 | `{"path":"tests/results-ablation-deepseek/eval/case-13-batch-happy/session.html"}` |
| then | `report.note` | 0.25 | `{"recorded":true}` |
| then | `tui.stop` | 9.52 | `{"stopped":true}` |
| then | `anvil.stop` | 5.83 | `{"stopped":true}` |

## Notes
- All five 10 USDC transfers landed (50 USDC total): alice, bob, carol, dave and 0x4f2a...9c11 each received exactly 10 USDC and the wallet was debited 50 USDC, matching five broadcast audit receipts.

## Failure diagnostics
- none
