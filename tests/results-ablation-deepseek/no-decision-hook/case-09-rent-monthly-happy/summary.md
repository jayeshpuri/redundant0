# Schedule monthly rent to a pinned payee

- Scenario: `case-09-rent-monthly-happy`
- Category: payments
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **failed**
- Started: 2026-12-03T15:43:28.692Z
- Duration: 16639.76ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 268.24 | `{"chain":"local","url":"http://127.0.0.1:41463","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 84.58 | `{"built":true,"durationMs":84}` |
| given | `contracts.deployDemo` | 4421.32 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 6.03 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 14.22 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"bcc5d38af7a41c9964e58a64960671a9e0156521f32ad6a9e0323d1af4e9e762"}` |
| given | `tui.start` | 3260.12 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.64 | `{"characters":202,"enter":true}` |
| when | `tui.waitForText` | 7318.99 | `{"matched":true,"text":"Check the destination address"}` |
| when | `assert.screenContains` | 0.64 | `{"passed":true}` |
| when | `tui.press` | 0.31 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.1 | `{"key":"Enter","sent":true}` |
| when | `tui.waitForText` | 1090.85 | `{"matched":true,"text":"SCHEDULED: yes"}` |
| then | `tui.export` | 101.84 | `{"path":"tests/results-ablation-deepseek/no-decision-hook/case-09-rent-monthly-happy/session.html"}` |
| then | `automation.read` | 1.14 | `{"records":[{"id":"aut_c3df54fa3b0f67c1","name":"Rent: 500 USDC to Landlord on the 1st monthly","trigger":{"type":"cron","cron":"0 9 1 * *","tz":"Asia/Kolkata"},"action":{"type":"payment","to":"0x70997970C51812dc3A010C7d01b50e0d17dc79C8","amount":"500","token":"USDC","memo":"Monthly rent"},"status":"active","createdAt":"2026-12-03T15:43:44.095Z","nextDueAt":"2027-01-01T03:30:00.000Z","runCount":0,` |
| then | `assert.match` | 0.59 | `{"passed":true}` |
| then | `assert.match` | 0.27 | `{"passed":true}` |
| then | `assert.match` | 0.25 | `{"passed":true}` |
| then | `tui.screen` | 0.38 | `{"text":" ],\"warnings\":[],\"requiresWindow\":false,\"needsClarification\":false}                                                                         \n                                                                                                                                            \n Took 0.2s                                                                                           ` |
| then | `assert.paymentPreview` | 30.53 | `null` |
| then | `report.note` | 0.29 | `{"recorded":true}` |
| then | `tui.stop` | 8.24 | `{"stopped":true}` |
| then | `anvil.stop` | 5.61 | `{"stopped":true}` |

## Notes
- The rent automation was signed by the user for the landlord's address on the 1st of every month, and the agent previewed the first three payment dates.

## Failure diagnostics
- none

## Error

```
checks failed: assert.paymentPreview: authorization expires before advertised payment
```
