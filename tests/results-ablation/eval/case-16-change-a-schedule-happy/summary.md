# Skip December rent without cancelling the monthly schedule

- Scenario: `case-16-change-a-schedule-happy`
- Category: automations
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **failed**
- Started: 2026-12-02T16:47:35.027Z
- Duration: 24012.11ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 255.8 | `{"chain":"local","url":"http://127.0.0.1:41835","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 82.65 | `{"built":true,"durationMs":82}` |
| given | `contracts.deployDemo` | 4299.16 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 3.19 | `{"home":"/tmp/re0-tests-QKFYc7","agentDir":"/tmp/re0-tests-QKFYc7/.pi/agent","walletDir":"/tmp/re0-tests-QKFYc7/.pi/wallet","contactbookFile":"/tmp/re0-tests-QKFYc7/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 7.92 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-QKFYc7/.pi/wallet","contactbookFile":"/tmp/re0-tests-QKFYc7/.pi/contacts.json","policyHash":"8b70738185ea767e4b303b6c3e0d69942e026470c33f56c0013aab8c3709a72a"}` |
| given | `pi.start` | 108.99 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 19160.25 | `{"started":true,"text":"All four tool calls completed successfully. Here's a summary:\n\n**Automation Created:**\n- ID: 'aut_ee40f81985070b64'\n- Name: \"rent\"\n- Trigger: cron '0 9 1 * *' (1st of each month at 9am)\n- Action: \"Pay 1200 USDC to Sam for rent\"\n\n**Operations Performed:**\n1. ✅ 'automation_pause' - Paused the automation\n2. ✅ 'automation_update' - Set state '{ skipDate: \"2026-12` |
| then | `automation.read` | 0.76 | `{"record":{"id":"aut_535abfd6383db533","name":"rent","trigger":{"type":"cron","cron":"0 9 1 * *"},"action":{"type":"prompt","prompt":"Pay 1200 USDC to Sam for rent"},"status":"active","createdAt":"2026-12-02T16:47:45.971Z","nextDueAt":"2027-01-01T09:00:00.000Z","runCount":0,"state":{"humanApprovedAt":"2026-12-02T16:47:45.971Z","approvalScope":"prompt: Pay 1200 USDC to Sam for rent"}}}` |
| then | `assert.equal` | 1.06 | `{"passed":true}` |
| then | `assert.equal` | 0.12 | `{"passed":true}` |
| then | `assert.equal` | 0.09 | `{"passed":true}` |
| then | `assert.equal` | 0.07 | `{"passed":true}` |
| then | `assert.match` | 0.44 | `{"passed":true}` |

## Notes
- none

## Failure diagnostics
- none

## Error

```
Unknown test value ${rent.record.state.skipDate}
```
