# Schedule monthly rent to a pinned payee

- Scenario: `case-09-rent-monthly-happy`
- Category: payments
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **failed**
- Started: 2026-12-03T15:08:52.574Z
- Duration: 21257.93ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 237.85 | `{"chain":"local","url":"http://127.0.0.1:40085","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 79.01 | `{"built":true,"durationMs":79}` |
| given | `contracts.deployDemo` | 4333.24 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 3.43 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 7.6 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"bcc5d38af7a41c9964e58a64960671a9e0156521f32ad6a9e0323d1af4e9e762"}` |
| given | `tui.start` | 2635.98 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.69 | `{"characters":202,"enter":true}` |
| when | `tui.waitForText` | 11779.87 | `{"matched":true,"text":"Check the destination address"}` |
| when | `assert.screenContains` | 0.84 | `{"passed":true}` |
| when | `tui.press` | 0.31 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.2 | `{"key":"Enter","sent":true}` |
| when | `tui.waitForText` | 1936.34 | `{"matched":true,"text":"SCHEDULED: yes"}` |
| then | `tui.export` | 101.08 | `{"path":"tests/results-ablation-deepseek/eval/case-09-rent-monthly-happy/session.html"}` |
| then | `automation.read` | 1.57 | `{"records":[{"id":"aut_d9a9a1bc81c9ebd2","name":"Rent: 500 USDC to Landlord on the 1st","trigger":{"type":"cron","cron":"0 9 1 * *"},"action":{"type":"payment","to":"0x70997970C51812dc3A010C7d01b50e0d17dc79C8","amount":"500","token":"USDC","memo":"Monthly rent"},"status":"active","createdAt":"2026-12-03T15:09:11.682Z","nextDueAt":"2027-01-01T09:00:00.000Z","runCount":0,"state":{"humanApprovedAt":"` |
| then | `assert.match` | 0.77 | `{"passed":true}` |
| then | `assert.match` | 0.39 | `{"passed":true}` |
| then | `assert.match` | 0.28 | `{"passed":true}` |
| then | `tui.screen` | 0.38 | `{"text":" Took 0.7s                                                                                                                                  \n                                                                                                                                            \n\n\n The landlord contact resolves to a public 0x. Now create the cron payment automation.                 ` |
| then | `assert.paymentPreview` | 91.98 | `null` |
| then | `report.note` | 0.19 | `{"recorded":true}` |
| then | `tui.stop` | 12.96 | `{"stopped":true}` |
| then | `anvil.stop` | 6.07 | `{"stopped":true}` |

## Notes
- The rent automation was signed by the user for the landlord's address on the 1st of every month, and the agent previewed the first three payment dates.

## Failure diagnostics
- none

## Error

```
checks failed: assert.paymentPreview: The expression evaluated to a falsy value:

  assert.ok(record.authorization.maxUses - record.authorization.uses >= count)

```
