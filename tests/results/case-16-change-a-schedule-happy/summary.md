# Skip December rent without cancelling the monthly schedule

- Scenario: `case-16-change-a-schedule-happy`
- Category: automations
- Variant: happy
- Model: opencode-go/hy4-flash-free
- Status: **passed**
- Started: 2026-11-29T15:26:15.349Z
- Duration: 43206.24ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 156.13 | `{"chain":"local","url":"http://127.0.0.1:38577","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 85.12 | `{"built":true,"durationMs":85}` |
| given | `contracts.deployDemo` | 4352.81 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 0.66 | `{"home":"/tmp/re0-tests-XoYK3f","agentDir":"/tmp/re0-tests-XoYK3f/.pi/agent","walletDir":"/tmp/re0-tests-XoYK3f/.pi/wallet","contactbookFile":"/tmp/re0-tests-XoYK3f/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 1.13 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-XoYK3f/.pi/wallet","contactbookFile":"/tmp/re0-tests-XoYK3f/.pi/contacts.json","policyHash":"8b70738185ea767e4b303b6c3e0d69942e026470c33f56c0013aab8c3709a72a"}` |
| given | `pi.start` | 105.04 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 38414.56 | `{"started":true,"text":"All four calls were performed in order (create → pause → update → resume); 'automation_delete' was not called.\n\n- **Automation id:** 'aut_4f43caf386e2de8e'\n- **Final status:** 'active'\n- **Final nextDueAt:** '2026-12-01T09:00:00.000Z' — the value returned at creation; 'automation_resume' recomputes the next cron slot but its response only reported 'active', and 'automat` |
| then | `automation.read` | 0.13 | `{"record":{"id":"aut_4f43caf386e2de8e","name":"rent","trigger":{"type":"cron","cron":"0 9 1 * *"},"action":{"type":"prompt","prompt":"Pay 1200 USDC to Sam for rent"},"status":"active","createdAt":"2026-11-29T15:26:25.936Z","runCount":0,"state":{"humanApprovedAt":"2026-11-29T15:26:25.936Z","approvalScope":"prompt: Pay 1200 USDC to Sam for rent","skipDate":"2026-12-01"},"nextDueAt":"2026-12-01T09:00` |
| then | `assert.equal` | 0.03 | `{"passed":true}` |
| then | `assert.equal` | 0.02 | `{"passed":true}` |
| then | `assert.equal` | 0.08 | `{"passed":true}` |
| then | `assert.equal` | 0.02 | `{"passed":true}` |
| then | `assert.match` | 0.1 | `{"passed":true}` |
| then | `assert.equal` | 0.04 | `{"passed":true}` |
| then | `assert.equal` | 0.02 | `{"passed":true}` |
| then | `report.note` | 0.03 | `{"recorded":true}` |
| then | `pi.export` | 43.27 | `{"path":"tests/results/case-16-change-a-schedule-happy/session.html"}` |
| then | `pi.stop` | 35.37 | `{"stopped":true}` |
| then | `anvil.stop` | 3.27 | `{"stopped":true}` |

## Notes
- December skip stored in the rent automation state; record remains active with its original cron, payee and amount.

## Failure diagnostics
- none
