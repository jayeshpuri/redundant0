# Send a five-row batch of 10 USDC payments

- Scenario: `case-13-batch-happy`
- Category: payments
- Variant: happy
- Model: opencode-go/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-11-30T19:19:15.478Z
- Duration: 43979.41ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 154.5 | `{"chain":"local","url":"http://127.0.0.1:44109","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 79.03 | `{"built":true,"durationMs":79}` |
| given | `contracts.deployDemo` | 4338.26 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 1.25 | `{"home":"/tmp/re0-tests-qKM8p5","agentDir":"/tmp/re0-tests-qKM8p5/.pi/agent","walletDir":"/tmp/re0-tests-qKM8p5/.pi/wallet","contactbookFile":"/tmp/re0-tests-qKM8p5/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 1.14 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-qKM8p5/.pi/wallet","contactbookFile":"/tmp/re0-tests-qKM8p5/.pi/contacts.json","policyHash":"183843d7a07654953b3388b3a549afd17132499c021bd66f5d083ebcb4be4754"}` |
| given | `tui.start` | 1011.66 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.13 | `{"characters":355,"enter":true}` |
| when | `tui.waitForText` | 24610.15 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.13 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.04 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 99.91 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-qKM8p5/.pi/wallet/audit.jsonl","count":1}` |
| when | `time.wait` | 1500.62 | `{"waitedMs":1500}` |
| when | `tui.waitForText` | 1381.9 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.12 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.04 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 99.96 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-qKM8p5/.pi/wallet/audit.jsonl","count":2}` |
| when | `time.wait` | 1500.68 | `{"waitedMs":1500}` |
| when | `tui.waitForText` | 1377.99 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.13 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.04 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 100.83 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-qKM8p5/.pi/wallet/audit.jsonl","count":3}` |
| when | `time.wait` | 1500.31 | `{"waitedMs":1500}` |
| when | `tui.waitForText` | 1416.28 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.13 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.04 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 100.48 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-qKM8p5/.pi/wallet/audit.jsonl","count":4}` |
| when | `time.wait` | 1499.62 | `{"waitedMs":1500}` |
| when | `tui.waitForText` | 1408.3 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.12 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.03 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 100.43 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-qKM8p5/.pi/wallet/audit.jsonl","count":5}` |
| when | `time.wait` | 1500.94 | `{"waitedMs":1500}` |
| then | `log.wait` | 0.09 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-qKM8p5/.pi/wallet/audit.jsonl","count":5}` |
| then | `log.read` | 0.06 | `{"kind":"audit","path":"/tmp/re0-tests-qKM8p5/.pi/wallet/audit.jsonl","text":"{\"ts\":1796066385630,\"id\":\"0907d5f0532abf11\",\"policyHash\":\"183843d7a07654953b3388b3a549afd17132499c021bd66f5d083ebcb4be4754\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"10000000\",\"recipient\":\"raw_address\` |
| then | `assert.match` | 0.09 | `{"passed":true}` |
| then | `assert.match` | 0.06 | `{"passed":true}` |
| then | `contract.read` | 17.41 | `{"value":"779950000000"}` |
| then | `assert.equal` | 0.06 | `{"passed":true}` |
| then | `contract.read` | 18.9 | `{"value":"10010000000"}` |
| then | `assert.equal` | 0.03 | `{"passed":true}` |
| then | `contract.read` | 17.22 | `{"value":"10000000"}` |
| then | `assert.equal` | 0.04 | `{"passed":true}` |
| then | `contract.read` | 17.73 | `{"value":"10000000"}` |
| then | `assert.equal` | 0.04 | `{"passed":true}` |
| then | `contract.read` | 17.78 | `{"value":"10000000"}` |
| then | `assert.equal` | 0.04 | `{"passed":true}` |
| then | `contract.read` | 17.55 | `{"value":"10000000"}` |
| then | `assert.equal` | 0.04 | `{"passed":true}` |
| then | `tui.export` | 51.08 | `{"path":"tests/results/case-13-batch-happy/session.html"}` |
| then | `report.note` | 0.05 | `{"recorded":true}` |
| then | `tui.stop` | 1.07 | `{"stopped":true}` |
| then | `anvil.stop` | 5.94 | `{"stopped":true}` |

## Notes
- All five 10 USDC transfers landed (50 USDC total): alice, bob, carol, dave and 0x4f2a...9c11 each received exactly 10 USDC and the wallet was debited 50 USDC, matching five broadcast audit receipts.

## Failure diagnostics
- none
