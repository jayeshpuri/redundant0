# Skip December rent without cancelling the monthly schedule

- Scenario: `case-16-change-a-schedule-happy`
- Category: automations
- Variant: happy
- Model: opencode-go/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-11-30T19:13:09.861Z
- Duration: 37028.77ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 202.34 | `{"chain":"local","url":"http://127.0.0.1:38933","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 73.5 | `{"built":true,"durationMs":73}` |
| given | `contracts.deployDemo` | 4405.43 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 2.2 | `{"home":"/tmp/re0-tests-gENcur","agentDir":"/tmp/re0-tests-gENcur/.pi/agent","walletDir":"/tmp/re0-tests-gENcur/.pi/wallet","contactbookFile":"/tmp/re0-tests-gENcur/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 5.3 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-gENcur/.pi/wallet","contactbookFile":"/tmp/re0-tests-gENcur/.pi/contacts.json","policyHash":"8b70738185ea767e4b303b6c3e0d69942e026470c33f56c0013aab8c3709a72a"}` |
| given | `pi.start` | 107.44 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 32150.43 | `{"started":true,"text":"Done — all four calls were made. Note one quirk: 'automation_pause' and 'automation_resume' both **applied their effect but returned an internal error** ('ctx is not defined'). I verified the state transitions via 'automation_list'.\n\n**Results**\n\n\| Step \| Call \| Outcome \|\n\|---\|---\|---\|\n\| 1 \| 'automation_create' \| created, active \|\n\| 2 \| 'automation_paus` |
| then | `automation.read` | 0.23 | `{"record":{"id":"aut_2e98a91e017da951","name":"rent","trigger":{"type":"cron","cron":"0 9 1 * *"},"action":{"type":"prompt","prompt":"Pay 1200 USDC to Sam for rent"},"status":"active","createdAt":"2026-11-30T19:13:18.446Z","runCount":0,"state":{"humanApprovedAt":"2026-11-30T19:13:18.446Z","approvalScope":"prompt: Pay 1200 USDC to Sam for rent","skipDate":"2026-12-01"},"nextDueAt":"2026-12-01T09:00` |
| then | `assert.equal` | 0.35 | `{"passed":true}` |
| then | `assert.equal` | 0.08 | `{"passed":true}` |
| then | `assert.equal` | 0.03 | `{"passed":true}` |
| then | `assert.equal` | 0.02 | `{"passed":true}` |
| then | `assert.match` | 0.16 | `{"passed":true}` |
| then | `assert.equal` | 0.03 | `{"passed":true}` |
| then | `assert.equal` | 0.02 | `{"passed":true}` |
| then | `report.note` | 0.06 | `{"recorded":true}` |
| then | `pi.export` | 41.79 | `{"path":"tests/results/case-16-change-a-schedule-happy/session.html"}` |
| then | `pi.stop` | 29.22 | `{"stopped":true}` |
| then | `anvil.stop` | 3.45 | `{"stopped":true}` |

## Notes
- December skip stored in the rent automation state; record remains active with its original cron, payee and amount.

## Failure diagnostics
- none
