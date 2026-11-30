# Send a five-row batch of 10 USDC payments

- Scenario: `case-13-batch-happy`
- Category: payments
- Variant: happy
- Model: opencode-go/hy4-flash-free
- Status: **passed**
- Started: 2026-11-30T09:34:46.735Z
- Duration: 58124.34ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 155.65 | `{"chain":"local","url":"http://127.0.0.1:35409","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 77.27 | `{"built":true,"durationMs":77}` |
| given | `contracts.deployDemo` | 4359.6 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 1.38 | `{"home":"/tmp/re0-tests-OwsyWh","agentDir":"/tmp/re0-tests-OwsyWh/.pi/agent","walletDir":"/tmp/re0-tests-OwsyWh/.pi/wallet","contactbookFile":"/tmp/re0-tests-OwsyWh/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 1.11 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-OwsyWh/.pi/wallet","contactbookFile":"/tmp/re0-tests-OwsyWh/.pi/contacts.json","policyHash":"183843d7a07654953b3388b3a549afd17132499c021bd66f5d083ebcb4be4754"}` |
| given | `tui.start` | 1209.28 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.21 | `{"characters":355,"enter":true}` |
| when | `tui.waitForText` | 38574.7 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.13 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.05 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 99.99 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-OwsyWh/.pi/wallet/audit.jsonl","count":1}` |
| when | `time.wait` | 1499.89 | `{"waitedMs":1500}` |
| when | `tui.waitForText` | 1372.73 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.19 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.04 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 100.4 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-OwsyWh/.pi/wallet/audit.jsonl","count":2}` |
| when | `time.wait` | 1500.07 | `{"waitedMs":1500}` |
| when | `tui.waitForText` | 1377.36 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.14 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.03 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 100.22 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-OwsyWh/.pi/wallet/audit.jsonl","count":3}` |
| when | `time.wait` | 1500.22 | `{"waitedMs":1500}` |
| when | `tui.waitForText` | 1416.36 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.12 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.03 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 100.13 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-OwsyWh/.pi/wallet/audit.jsonl","count":4}` |
| when | `time.wait` | 1500.56 | `{"waitedMs":1500}` |
| when | `tui.waitForText` | 1375.46 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.13 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.03 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 101.44 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-OwsyWh/.pi/wallet/audit.jsonl","count":5}` |
| when | `time.wait` | 1499.97 | `{"waitedMs":1500}` |
| then | `log.wait` | 0.1 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-OwsyWh/.pi/wallet/audit.jsonl","count":5}` |
| then | `log.read` | 0.09 | `{"kind":"audit","path":"/tmp/re0-tests-OwsyWh/.pi/wallet/audit.jsonl","text":"{\"ts\":1796031331060,\"id\":\"b77a42608d4a3e22\",\"policyHash\":\"183843d7a07654953b3388b3a549afd17132499c021bd66f5d083ebcb4be4754\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"10000000\",\"recipient\":\"raw_address\` |
| then | `assert.match` | 0.1 | `{"passed":true}` |
| then | `assert.match` | 0.06 | `{"passed":true}` |
| then | `contract.read` | 18.19 | `{"value":"779950000000"}` |
| then | `assert.equal` | 0.09 | `{"passed":true}` |
| then | `contract.read` | 18.37 | `{"value":"10010000000"}` |
| then | `assert.equal` | 0.03 | `{"passed":true}` |
| then | `contract.read` | 16.88 | `{"value":"10000000"}` |
| then | `assert.equal` | 0.03 | `{"passed":true}` |
| then | `contract.read` | 17.88 | `{"value":"10000000"}` |
| then | `assert.equal` | 0.03 | `{"passed":true}` |
| then | `contract.read` | 16.74 | `{"value":"10000000"}` |
| then | `assert.equal` | 0.09 | `{"passed":true}` |
| then | `contract.read` | 17.51 | `{"value":"10000000"}` |
| then | `assert.equal` | 0.04 | `{"passed":true}` |
| then | `tui.export` | 51.27 | `{"path":"tests/results/case-13-batch-happy/session.html"}` |
| then | `report.note` | 0.06 | `{"recorded":true}` |
| then | `tui.stop` | 0.84 | `{"stopped":true}` |
| then | `anvil.stop` | 3.25 | `{"stopped":true}` |

## Notes
- All five 10 USDC transfers landed (50 USDC total): alice, bob, carol, dave and 0x4f2a...9c11 each received exactly 10 USDC and the wallet was debited 50 USDC, matching five broadcast audit receipts.

## Failure diagnostics
- none
