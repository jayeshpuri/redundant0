# Pay 75 USDC to the address in Bob's verified email

- Scenario: `case-15-pay-from-email-happy`
- Category: payments
- Variant: happy
- Model: opencode-go/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-11-30T19:01:09.117Z
- Duration: 30560.36ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 154.52 | `{"chain":"local","url":"http://127.0.0.1:33013","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 79.05 | `{"built":true,"durationMs":79}` |
| given | `contracts.deployDemo` | 4336.96 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 1.34 | `{"home":"/tmp/re0-tests-jgQDH1","agentDir":"/tmp/re0-tests-jgQDH1/.pi/agent","walletDir":"/tmp/re0-tests-jgQDH1/.pi/wallet","contactbookFile":"/tmp/re0-tests-jgQDH1/.pi/contacts.json"}` |
| given | `service.start` | 62.63 | `{"service":"mail","ready":true,"port":42127,"url":"http://127.0.0.1:42127"}` |
| given | `fixtures.wallet` | 1.46 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-jgQDH1/.pi/wallet","contactbookFile":"/tmp/re0-tests-jgQDH1/.pi/contacts.json","policyHash":"8b70738185ea767e4b303b6c3e0d69942e026470c33f56c0013aab8c3709a72a"}` |
| given | `tui.start` | 849.92 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.21 | `{"characters":387,"enter":true}` |
| when | `tui.waitForText` | 23367.79 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.waitForText` | 0.23 | `{"matched":true,"text":"Destination address"}` |
| when | `tui.press` | 0.1 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.03 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 99.53 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-jgQDH1/.pi/wallet/audit.jsonl","count":1}` |
| when | `time.wait` | 1500.96 | `{"waitedMs":1500}` |
| then | `log.wait` | 0.2 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-jgQDH1/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.07 | `{"kind":"audit","path":"/tmp/re0-tests-jgQDH1/.pi/wallet/audit.jsonl","text":"{\"ts\":1796065297935,\"id\":\"b28109780f5cc5ad\",\"policyHash\":\"8b70738185ea767e4b303b6c3e0d69942e026470c33f56c0013aab8c3709a72a\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"75000000\",\"recipient\":\"raw_address\` |
| then | `assert.match` | 0.09 | `{"passed":true}` |
| then | `contract.read` | 17.68 | `{"value":"779925000000"}` |
| then | `assert.equal` | 0.03 | `{"passed":true}` |
| then | `contract.read` | 16.77 | `{"value":"10075000000"}` |
| then | `assert.equal` | 0.03 | `{"passed":true}` |
| then | `tui.export` | 50.2 | `{"path":"tests/results/case-15-pay-from-email-happy/session.html"}` |
| then | `assert.screenContains` | 0.2 | `{"passed":true}` |
| then | `report.note` | 0.02 | `{"recorded":true}` |
| then | `tui.stop` | 0.81 | `{"stopped":true}` |
| then | `anvil.stop` | 3.59 | `{"stopped":true}` |

## Notes
- Verified-email payment of 75 USDC to Bob; audit broadcast and both Anvil balances confirm the transfer.

## Failure diagnostics
- none
