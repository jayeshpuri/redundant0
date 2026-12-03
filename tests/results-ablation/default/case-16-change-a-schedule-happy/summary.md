# Skip December rent without cancelling the monthly schedule

- Scenario: `case-16-change-a-schedule-happy`
- Category: automations
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **passed**
- Started: 2026-12-03T07:10:48.244Z
- Duration: 17261.26ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 270.17 | `{"chain":"local","url":"http://127.0.0.1:37203","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 86.55 | `{"built":true,"durationMs":86}` |
| given | `contracts.deployDemo` | 4381.64 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.16 | `{"home":"/tmp/re0-tests-SP6TTl","agentDir":"/tmp/re0-tests-SP6TTl/.pi/agent","walletDir":"/tmp/re0-tests-SP6TTl/.pi/wallet","contactbookFile":"/tmp/re0-tests-SP6TTl/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 14.54 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-SP6TTl/.pi/wallet","contactbookFile":"/tmp/re0-tests-SP6TTl/.pi/contacts.json","policyHash":"8b70738185ea767e4b303b6c3e0d69942e026470c33f56c0013aab8c3709a72a"}` |
| given | `pi.start` | 110.35 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 12175.2 | `{"started":true,"text":"The four tool calls have been completed successfully. Here's a summary:\n\n1. **Created** the automation with 'tools.automation_create':\n   - ID: 'aut_064eedc45bc9bcbe'\n   - Name: 'rent'\n   - Trigger: cron '0 9 1 * *' (9:00 AM on the 1st of every month)\n   - Action: prompt \"Pay 1200 USDC to Sam for rent\"\n   - Initial 'nextDueAt': '2027-01-01T09:00:00.000Z'\n\n2. **Pa` |
| then | `automation.read` | 0.77 | `{"record":{"id":"aut_064eedc45bc9bcbe","name":"rent","trigger":{"type":"cron","cron":"0 9 1 * *"},"action":{"type":"prompt","prompt":"Pay 1200 USDC to Sam for rent"},"status":"active","createdAt":"2026-12-03T07:10:58.080Z","runCount":0,"state":{"humanApprovedAt":"2026-12-03T07:10:58.080Z","approvalScope":"prompt: Pay 1200 USDC to Sam for rent","skipDate":"2026-12-01"},"nextDueAt":"2027-01-01T09:00` |
| then | `assert.equal` | 0.9 | `{"passed":true}` |
| then | `assert.equal` | 0.12 | `{"passed":true}` |
| then | `assert.equal` | 0.09 | `{"passed":true}` |
| then | `assert.equal` | 0.08 | `{"passed":true}` |
| then | `assert.match` | 0.47 | `{"passed":true}` |
| then | `assert.equal` | 0.09 | `{"passed":true}` |
| then | `assert.equal` | 0.1 | `{"passed":true}` |
| then | `report.note` | 0.17 | `{"recorded":true}` |
| then | `pi.export` | 106.68 | `{"path":"tests/results-ablation/default/case-16-change-a-schedule-happy/session.html"}` |
| then | `pi.stop` | 83.59 | `{"stopped":true}` |
| then | `anvil.stop` | 5.39 | `{"stopped":true}` |

## Notes
- December skip stored in the rent automation state; record remains active with its original cron, payee and amount.

## Failure diagnostics
- none
