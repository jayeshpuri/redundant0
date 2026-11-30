# Split 186.40 three ways with exact rounding

- Scenario: `case-14-split-happy`
- Category: payments
- Variant: happy
- Model: opencode-go/hy4-flash-free
- Status: **passed**
- Started: 2026-11-30T09:37:28.972Z
- Duration: 36771.97ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 153.52 | `{"chain":"local","url":"http://127.0.0.1:36231","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 77.38 | `{"built":true,"durationMs":77}` |
| given | `contracts.deployDemo` | 4343.26 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 1.42 | `{"home":"/tmp/re0-tests-DOEZxk","agentDir":"/tmp/re0-tests-DOEZxk/.pi/agent","walletDir":"/tmp/re0-tests-DOEZxk/.pi/wallet","contactbookFile":"/tmp/re0-tests-DOEZxk/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 1.41 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-DOEZxk/.pi/wallet","contactbookFile":"/tmp/re0-tests-DOEZxk/.pi/contacts.json","policyHash":"c2a215735ce50cb7bd74b5d2a986015bf9b96f317fa71889969f663c6f2fbbee"}` |
| given | `fixtures.file` | 0.19 | `{"path":"/tmp/re0-tests-DOEZxk/invoice.json","bytes":226}` |
| given | `tui.start` | 1215.25 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.14 | `{"characters":382,"enter":true}` |
| when | `tui.waitForText` | 26273.81 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.21 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.04 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 100.58 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-DOEZxk/.pi/wallet/audit.jsonl","count":1}` |
| when | `time.wait` | 1499.91 | `{"waitedMs":1500}` |
| when | `tui.waitForText` | 1375.53 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.18 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.06 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 100.31 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-DOEZxk/.pi/wallet/audit.jsonl","count":2}` |
| when | `time.wait` | 1500.82 | `{"waitedMs":1500}` |
| then | `log.wait` | 0.24 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-DOEZxk/.pi/wallet/audit.jsonl","count":2}` |
| then | `log.read` | 0.1 | `{"kind":"audit","path":"/tmp/re0-tests-DOEZxk/.pi/wallet/audit.jsonl","text":"{\"ts\":1796031481000,\"id\":\"2a586f333703ddec\",\"policyHash\":\"c2a215735ce50cb7bd74b5d2a986015bf9b96f317fa71889969f663c6f2fbbee\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"62130000\",\"recipient\":\"raw_address\` |
| then | `assert.match` | 0.13 | `{"passed":true}` |
| then | `assert.match` | 0.06 | `{"passed":true}` |
| then | `contract.read` | 21.87 | `{"value":"779875740000"}` |
| then | `assert.equal` | 0.04 | `{"passed":true}` |
| then | `contract.read` | 17.06 | `{"value":"62130000"}` |
| then | `assert.equal` | 0.04 | `{"passed":true}` |
| then | `contract.read` | 18.86 | `{"value":"62130000"}` |
| then | `assert.equal` | 0.03 | `{"passed":true}` |
| then | `tui.export` | 50.28 | `{"path":"tests/results/case-14-split-happy/session.html"}` |
| then | `report.note` | 0.15 | `{"recorded":true}` |
| then | `tui.stop` | 1.19 | `{"stopped":true}` |
| then | `anvil.stop` | 3.76 | `{"stopped":true}` |

## Notes
- The 186.40 invoice was split exactly: two 62.13 USDC transfers (124.26 out) to Priya and Sam, with 62.14 including the 0.01 remainder retained. All three balances verified on Anvil.

## Failure diagnostics
- none
