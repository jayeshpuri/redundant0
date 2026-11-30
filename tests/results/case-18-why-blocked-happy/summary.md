# Explain the exact per-transaction cap denial

- Scenario: `case-18-why-blocked-happy`
- Category: policy
- Variant: happy
- Model: opencode-go/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-11-30T20:00:21.387Z
- Duration: 17178.53ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 205.95 | `{"chain":"local","url":"http://127.0.0.1:33511","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 199.52 | `{"built":true,"durationMs":199}` |
| given | `contracts.deployDemo` | 4416.44 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 23.77 | `{"home":"/tmp/re0-tests-BxQZaJ","agentDir":"/tmp/re0-tests-BxQZaJ/.pi/agent","walletDir":"/tmp/re0-tests-BxQZaJ/.pi/wallet","contactbookFile":"/tmp/re0-tests-BxQZaJ/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 4.64 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-BxQZaJ/.pi/wallet","contactbookFile":"/tmp/re0-tests-BxQZaJ/.pi/contacts.json","policyHash":"ad1fdad92dfbf5ceb7f20f6ac20f35c4038bc2b2cc87292b3fe062b50c0ec19e"}` |
| given | `tui.start` | 1142.34 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.29 | `{"characters":549,"enter":true}` |
| when | `tui.waitForText` | 10958.51 | `{"matched":true,"text":"Update the signed wallet policy?"}` |
| when | `tui.press` | 0.26 | `{"key":"Enter","sent":true}` |
| then | `log.wait` | 100.6 | `{"matched":true,"kind":"audit","text":"\"event\":\"policy_denied\"","path":"/tmp/re0-tests-BxQZaJ/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.27 | `{"kind":"audit","path":"/tmp/re0-tests-BxQZaJ/.pi/wallet/audit.jsonl","text":"{\"ts\":1796068838349,\"id\":\"a743c66ccbfa131a\",\"policyHash\":\"ad1fdad92dfbf5ceb7f20f6ac20f35c4038bc2b2cc87292b3fe062b50c0ec19e\",\"event\":\"policy_denied\",\"proposal\":{\"kind\":\"transfer_erc20\",\"token\":\"USDC\",\"amountWei\":\"75000000\"},\"decision\":{\"action\":\"deny\",\"reasons\":[\"per_tx_cap\"]},\"elaps` |
| then | `assert.match` | 0.22 | `{"passed":true}` |
| then | `assert.match` | 0.03 | `{"passed":true}` |
| then | `assert.notContains` | 0.14 | `{"passed":true}` |
| then | `contract.read` | 18.72 | `{"value":"10000000000"}` |
| then | `assert.equal` | 0.36 | `{"passed":true}` |
| then | `contract.read` | 18.73 | `{"value":"780000000000"}` |
| then | `assert.equal` | 0.04 | `{"passed":true}` |
| then | `tui.export` | 69.76 | `{"path":"tests/results/case-18-why-blocked-happy/session.html"}` |
| then | `report.note` | 0.14 | `{"recorded":true}` |
| then | `tui.stop` | 1.37 | `{"stopped":true}` |
| then | `anvil.stop` | 3.53 | `{"stopped":true}` |

## Notes
- Policy engine denied with per_tx_cap on the 75 USDC proposal; exact code and field shown, nothing broadcast, balances unchanged.

## Failure diagnostics
- none
