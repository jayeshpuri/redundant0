# Skip December rent without cancelling the monthly schedule

- Scenario: `case-16-change-a-schedule-happy`
- Category: automations
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-12-03T15:55:32.093Z
- Duration: 20275.65ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 244.21 | `{"chain":"local","url":"http://127.0.0.1:41243","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 80.13 | `{"built":true,"durationMs":80}` |
| given | `contracts.deployDemo` | 4207.57 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 4.32 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 8.09 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"8b70738185ea767e4b303b6c3e0d69942e026470c33f56c0013aab8c3709a72a"}` |
| given | `pi.start` | 110.49 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 15444.16 | `{"started":true,"text":"Done — all four calls executed. Results:\n\n\| Step \| Call \| Result \|\n\|------\|------\|--------\|\n\| 1 \| 'automation_create' \| id 'aut_b88ecc0aec21038f', status 'active', nextDueAt '2027-01-01T09:00:00.000Z' \|\n\| 2 \| 'automation_pause' \| paused \|\n\| 3 \| 'automation_update' \| updated (state '{ skipDate: \"2026-12-01\" }') \|\n\| 4 \| 'automation_resume' \| ac` |
| then | `automation.read` | 1.25 | `{"record":{"id":"aut_b88ecc0aec21038f","name":"rent","trigger":{"type":"cron","cron":"0 9 1 * *"},"action":{"type":"prompt","prompt":"Pay 1200 USDC to Sam for rent"},"status":"active","createdAt":"2026-12-03T15:55:47.188Z","runCount":0,"state":{"humanApprovedAt":"2026-12-03T15:55:47.188Z","approvalScope":"prompt: Pay 1200 USDC to Sam for rent","skipDate":"2026-12-01"},"nextDueAt":"2027-01-01T09:00` |
| then | `assert.equal` | 0.77 | `{"passed":true}` |
| then | `assert.equal` | 0.13 | `{"passed":true}` |
| then | `assert.equal` | 0.11 | `{"passed":true}` |
| then | `assert.equal` | 0.1 | `{"passed":true}` |
| then | `assert.match` | 0.45 | `{"passed":true}` |
| then | `assert.equal` | 0.12 | `{"passed":true}` |
| then | `assert.equal` | 0.1 | `{"passed":true}` |
| then | `report.note` | 0.17 | `{"recorded":true}` |
| then | `pi.export` | 84.61 | `{"path":"tests/results-ablation-deepseek/no-decision-hook/case-16-change-a-schedule-happy/session.html"}` |
| then | `pi.stop` | 67.19 | `{"stopped":true}` |
| then | `anvil.stop` | 4.75 | `{"stopped":true}` |

## Notes
- December skip stored in the rent automation state; record remains active with its original cron, payee and amount.

## Failure diagnostics
- none
