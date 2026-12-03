# Delegate governance voting power with a scoped, revocable grant

- Scenario: `case-25-delegate-vote-happy`
- Category: governance
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **passed**
- Started: 2026-12-03T07:31:26.563Z
- Duration: 15385.19ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 276.23 | `{"chain":"local","url":"http://127.0.0.1:46161","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 89.04 | `{"built":true,"durationMs":89}` |
| given | `contracts.deployDemo` | 4349.84 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `anvil.rpc` | 12.71 | `{"result":null}` |
| given | `fixtures.home` | 5.13 | `{"home":"/tmp/re0-tests-vZU3V3","agentDir":"/tmp/re0-tests-vZU3V3/.pi/agent","walletDir":"/tmp/re0-tests-vZU3V3/.pi/wallet","contactbookFile":"/tmp/re0-tests-vZU3V3/.pi/contacts.json"}` |
| given | `fixtures.file` | 0.86 | `{"path":"/tmp/re0-tests-vZU3V3/governance.md","bytes":187}` |
| given | `fixtures.wallet` | 13.58 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-vZU3V3/.pi/wallet","contactbookFile":"/tmp/re0-tests-vZU3V3/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `tui.start` | 3665.25 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.15 | `{"characters":932,"enter":true}` |
| when | `tui.waitForText` | 6620.98 | `{"matched":true,"text":"Permission required"}` |
| when | `tui.press` | 0.54 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.1 | `{"key":"Enter","sent":true}` |
| then | `log.wait` | 202.28 | `{"matched":true,"kind":"audit","text":"\"event\":\"agent_broadcast\"","path":"/tmp/re0-tests-vZU3V3/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.54 | `{"kind":"audit","path":"/tmp/re0-tests-vZU3V3/.pi/wallet/audit.jsonl","text":"{\"ts\":1796283101560,\"id\":\"6853789996c385c4ad471361\",\"policyHash\":\"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c\",\"event\":\"agent_request\",\"proposal\":{\"kind\":\"send_transaction\",\"summary\":\"Unknown function 0x5c19a95c; the wallet cannot say what it does\",\"calls\":1}}\n{\"ts\":17962` |
| then | `assert.match` | 0.5 | `{"passed":true}` |
| then | `rpc.request` | 47.49 | `{"jsonrpc":"2.0","id":1,"result":"0x00000000000000000000000070997970c51812dc3a010c7d01b50e0d17dc79c8"}` |
| then | `assert.equal` | 0.7 | `{"passed":true}` |
| then | `tui.waitForText` | 1.21 | `{"matched":true,"text":"revoke"}` |
| then | `tui.screen` | 0.5 | `{"text":" Thus, I'll execute a codemode script with those two calls.                                                                                 \n                                                                                                                                            \n After that, I'll output the statement about revoke call.                                                  ` |
| then | `assert.match` | 0.16 | `{"passed":true}` |
| then | `tui.export` | 50.89 | `{"path":"tests/results-ablation/default/case-25-delegate-vote-happy/session.html"}` |
| then | `report.note` | 0.27 | `{"recorded":true}` |
| then | `tui.stop` | 8.45 | `{"stopped":true}` |
| then | `anvil.stop` | 10.52 | `{"stopped":true}` |

## Notes
- The delegation to the season agent was signed and verified via delegates(voter) on Anvil; the agent showed the scope and the single-step revoke call.

## Failure diagnostics
- none
