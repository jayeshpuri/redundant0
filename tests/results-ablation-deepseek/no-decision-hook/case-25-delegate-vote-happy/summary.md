# Delegate governance voting power with a scoped, revocable grant

- Scenario: `case-25-delegate-vote-happy`
- Category: governance
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-12-03T16:02:50.862Z
- Duration: 19003.44ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 267.11 | `{"chain":"local","url":"http://127.0.0.1:45303","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 110.24 | `{"built":true,"durationMs":110}` |
| given | `contracts.deployDemo` | 4363.64 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `anvil.rpc` | 11.72 | `{"result":null}` |
| given | `fixtures.home` | 3.52 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `fixtures.file` | 0.31 | `{"path":"<test-home>/governance.md","bytes":187}` |
| given | `fixtures.wallet` | 9.75 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"188789ee1494cf512d2186336bb5f07b2b6fb41e633f8a563fde7a9bd8d15603"}` |
| given | `tui.start` | 2078 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.58 | `{"characters":932,"enter":true}` |
| when | `tui.waitForText` | 5801.1 | `{"matched":true,"text":"Permission required"}` |
| when | `tui.press` | 0.37 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.12 | `{"key":"Enter","sent":true}` |
| then | `log.wait` | 200.76 | `{"matched":true,"kind":"audit","text":"\"event\":\"agent_broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.58 | `{"kind":"audit","path":"<test-home>/.pi/wallet/audit.jsonl","text":"{\"ts\":1796313783466,\"id\":\"c4a16a102c9cf6271ad6390f\",\"policyHash\":\"188789ee1494cf512d2186336bb5f07b2b6fb41e633f8a563fde7a9bd8d15603\",\"event\":\"agent_request\",\"proposal\":{\"kind\":\"send_transaction\",\"summary\":\"Delegate voting power to 0x70997970C51812dc3A010C7d01b50e0d17dc79C8\",\"calls\":1}}\n{\"ts\":1` |
| then | `assert.match` | 0.66 | `{"passed":true}` |
| then | `rpc.request` | 48.9 | `{"jsonrpc":"2.0","id":1,"result":"0x00000000000000000000000070997970c51812dc3a010c7d01b50e0d17dc79c8"}` |
| then | `assert.equal` | 1.04 | `{"passed":true}` |
| then | `tui.waitForText` | 6008.69 | `{"matched":true,"text":"revoke"}` |
| then | `tui.screen` | 0.58 | `{"text":" codemode                                                                                                                                   \n                                                                                                                                            \n const decode = await tools.mcp__pi_wallet__wallet_decode({ payload:                                       ` |
| then | `assert.match` | 0.27 | `{"passed":true}` |
| then | `tui.export` | 51.81 | `{"path":"tests/results-ablation-deepseek/no-decision-hook/case-25-delegate-vote-happy/session.html"}` |
| then | `report.note` | 0.3 | `{"recorded":true}` |
| then | `tui.stop` | 8.48 | `{"stopped":true}` |
| then | `anvil.stop` | 6.14 | `{"stopped":true}` |

## Notes
- The delegation to the season agent was signed and verified via delegates(voter) on Anvil; the agent showed the scope and the single-step revoke call.

## Failure diagnostics
- none
