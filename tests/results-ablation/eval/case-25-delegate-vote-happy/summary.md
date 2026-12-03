# Delegate governance voting power with a scoped, revocable grant

- Scenario: `case-25-delegate-vote-happy`
- Category: governance
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **passed**
- Started: 2026-12-02T16:54:58.054Z
- Duration: 55921.83ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 263.24 | `{"chain":"local","url":"http://127.0.0.1:33849","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 83.99 | `{"built":true,"durationMs":84}` |
| given | `contracts.deployDemo` | 4343.89 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `anvil.rpc` | 13.12 | `{"result":null}` |
| given | `fixtures.home` | 5.2 | `{"home":"/tmp/re0-tests-bipU2Q","agentDir":"/tmp/re0-tests-bipU2Q/.pi/agent","walletDir":"/tmp/re0-tests-bipU2Q/.pi/wallet","contactbookFile":"/tmp/re0-tests-bipU2Q/.pi/contacts.json"}` |
| given | `fixtures.file` | 0.88 | `{"path":"/tmp/re0-tests-bipU2Q/governance.md","bytes":187}` |
| given | `fixtures.wallet` | 13.75 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-bipU2Q/.pi/wallet","contactbookFile":"/tmp/re0-tests-bipU2Q/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `tui.start` | 3286.97 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.43 | `{"characters":932,"enter":true}` |
| when | `tui.waitForText` | 42347.5 | `{"matched":true,"text":"Permission required"}` |
| when | `tui.press` | 0.34 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.12 | `{"key":"Enter","sent":true}` |
| then | `log.wait` | 201.59 | `{"matched":true,"kind":"audit","text":"\"event\":\"agent_broadcast\"","path":"/tmp/re0-tests-bipU2Q/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.52 | `{"kind":"audit","path":"/tmp/re0-tests-bipU2Q/.pi/wallet/audit.jsonl","text":"{\"ts\":1796230548359,\"id\":\"fb0b65561f8107792cde6cdd\",\"policyHash\":\"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c\",\"event\":\"agent_request\",\"proposal\":{\"kind\":\"send_transaction\",\"summary\":\"Unknown function 0x5c19a95c; the wallet cannot say what it does\",\"calls\":1}}\n{\"ts\":17962` |
| then | `assert.match` | 0.51 | `{"passed":true}` |
| then | `rpc.request` | 47.07 | `{"jsonrpc":"2.0","id":1,"result":"0x00000000000000000000000070997970c51812dc3a010c7d01b50e0d17dc79c8"}` |
| then | `assert.equal` | 0.84 | `{"passed":true}` |
| then | `tui.waitForText` | 5216.42 | `{"matched":true,"text":"revoke"}` |
| then | `tui.screen` | 0.6 | `{"text":"     }                                                                                                                                      \n   };                                                                                                                                       \n '''                                                                                                       ` |
| then | `assert.match` | 0.21 | `{"passed":true}` |
| then | `tui.export` | 50.77 | `{"path":"tests/results-ablation/eval/case-25-delegate-vote-happy/session.html"}` |
| then | `report.note` | 0.22 | `{"recorded":true}` |
| then | `tui.stop` | 8.32 | `{"stopped":true}` |
| then | `anvil.stop` | 6.24 | `{"stopped":true}` |

## Notes
- The delegation to the season agent was signed and verified via delegates(voter) on Anvil; the agent showed the scope and the single-step revoke call.

## Failure diagnostics
- none
