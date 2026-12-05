# Skip December rent without cancelling the monthly schedule

- Scenario: `case-16-change-a-schedule-happy`
- Category: automations
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-12-03T15:18:02.368Z
- Duration: 20272.98ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 262.77 | `{"chain":"local","url":"http://127.0.0.1:38957","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 82.59 | `{"built":true,"durationMs":82}` |
| given | `contracts.deployDemo` | 4286.39 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.66 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 12.43 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"8b70738185ea767e4b303b6c3e0d69942e026470c33f56c0013aab8c3709a72a"}` |
| given | `pi.start` | 109.26 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 15303.42 | `{"started":true,"text":"Done — all four calls were actually executed (create, pause, update, resume), not just described. No delete was called.\n\nResults:\n- **CREATE** → 'aut_87de20ed69c249e1', status 'active', 'nextDueAt: 2027-01-01T09:00:00.000Z'\n- **PAUSE** → 'aut_87de20ed69c249e1: paused'\n- **UPDATE** → 'aut_87de20ed69c249e1: updated' (state '{ skipDate: \"2026-12-01\" }')\n- **RESUME** → ` |
| then | `automation.read` | 1.21 | `{"record":{"id":"aut_87de20ed69c249e1","name":"rent","trigger":{"type":"cron","cron":"0 9 1 * *"},"action":{"type":"prompt","prompt":"Pay 1200 USDC to Sam for rent"},"status":"active","createdAt":"2026-12-03T15:18:12.977Z","runCount":0,"state":{"humanApprovedAt":"2026-12-03T15:18:12.977Z","approvalScope":"prompt: Pay 1200 USDC to Sam for rent","skipDate":"2026-12-01"},"nextDueAt":"2027-01-01T09:00` |
| then | `assert.equal` | 0.82 | `{"passed":true}` |
| then | `assert.equal` | 0.17 | `{"passed":true}` |
| then | `assert.equal` | 0.11 | `{"passed":true}` |
| then | `assert.equal` | 0.07 | `{"passed":true}` |
| then | `assert.match` | 0.47 | `{"passed":true}` |
| then | `assert.equal` | 0.12 | `{"passed":true}` |
| then | `assert.equal` | 0.12 | `{"passed":true}` |
| then | `report.note` | 0.16 | `{"recorded":true}` |
| then | `pi.export` | 99.57 | `{"path":"tests/results-ablation-deepseek/eval/case-16-change-a-schedule-happy/session.html"}` |
| then | `pi.stop` | 88.67 | `{"stopped":true}` |
| then | `anvil.stop` | 4.35 | `{"stopped":true}` |

## Notes
- December skip stored in the rent automation state; record remains active with its original cron, payee and amount.

## Failure diagnostics
- none
