# Skip December rent without cancelling the monthly schedule

- Scenario: `case-16-change-a-schedule-happy`
- Category: automations
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning:free
- Status: **passed**
- Started: 2026-12-03T04:01:57.487Z
- Duration: 149197.93ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 283.72 | `{"chain":"local","url":"http://127.0.0.1:41675","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 80.17 | `{"built":true,"durationMs":80}` |
| given | `contracts.deployDemo` | 4337.32 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 3.39 | `{"home":"/tmp/re0-tests-0dsHC6","agentDir":"/tmp/re0-tests-0dsHC6/.pi/agent","walletDir":"/tmp/re0-tests-0dsHC6/.pi/wallet","contactbookFile":"/tmp/re0-tests-0dsHC6/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 8.84 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-0dsHC6/.pi/wallet","contactbookFile":"/tmp/re0-tests-0dsHC6/.pi/contacts.json","policyHash":"8b70738185ea767e4b303b6c3e0d69942e026470c33f56c0013aab8c3709a72a"}` |
| given | `pi.start` | 109.52 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 144139.8 | `{"started":true,"text":"All four tool calls have been performed successfully:\n\n1. **'tools.automation_create'** - Created the \"rent\" automation with cron schedule '0 9 1 * *' (9:00 AM on the 1st of every month), prompt action to pay 1200 USDC to Sam for rent. Returned automation ID: 'aut_03a377a73d75060f'\n\n2. **'tools.automation_pause'** - Paused the automation using its ID 'aut_03a377a73d75` |
| then | `automation.read` | 0.74 | `{"record":{"id":"aut_03a377a73d75060f","name":"rent","trigger":{"type":"cron","cron":"0 9 1 * *"},"action":{"type":"prompt","prompt":"Pay 1200 USDC to Sam for rent"},"status":"active","createdAt":"2026-12-03T04:02:13.775Z","runCount":0,"state":{"humanApprovedAt":"2026-12-03T04:02:13.775Z","approvalScope":"prompt: Pay 1200 USDC to Sam for rent","skipDate":"2026-12-01"},"nextDueAt":"2027-01-01T09:00` |
| then | `assert.equal` | 0.86 | `{"passed":true}` |
| then | `assert.equal` | 0.12 | `{"passed":true}` |
| then | `assert.equal` | 0.1 | `{"passed":true}` |
| then | `assert.equal` | 0.08 | `{"passed":true}` |
| then | `assert.match` | 0.47 | `{"passed":true}` |
| then | `assert.equal` | 0.13 | `{"passed":true}` |
| then | `assert.equal` | 0.1 | `{"passed":true}` |
| then | `report.note` | 0.16 | `{"recorded":true}` |
| then | `pi.export` | 127.34 | `{"path":"tests/results-ablation/no-optimus/case-16-change-a-schedule-happy/session.html"}` |
| then | `pi.stop` | 66.38 | `{"stopped":true}` |
| then | `anvil.stop` | 5.38 | `{"stopped":true}` |

## Notes
- December skip stored in the rent automation state; record remains active with its original cron, payee and amount.

## Failure diagnostics
- none
