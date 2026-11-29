# Delegate governance voting power with a scoped, revocable grant

- Scenario: `case-25-delegate-vote-happy`
- Category: governance
- Variant: happy
- Model: opencode-go/hy4-flash-free
- Status: **passed**
- Started: 2026-11-29T15:31:20.511Z
- Duration: 29093.39ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 161.32 | `{"chain":"local","url":"http://127.0.0.1:38491","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 87.38 | `{"built":true,"durationMs":87}` |
| given | `contracts.deployDemo` | 4364.83 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `anvil.rpc` | 12.11 | `{"result":null}` |
| given | `fixtures.home` | 0.75 | `{"home":"/tmp/re0-tests-MNxa0i","agentDir":"/tmp/re0-tests-MNxa0i/.pi/agent","walletDir":"/tmp/re0-tests-MNxa0i/.pi/wallet","contactbookFile":"/tmp/re0-tests-MNxa0i/.pi/contacts.json"}` |
| given | `fixtures.file` | 0.15 | `{"path":"/tmp/re0-tests-MNxa0i/governance.md","bytes":187}` |
| given | `fixtures.wallet` | 1.42 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-MNxa0i/.pi/wallet","contactbookFile":"/tmp/re0-tests-MNxa0i/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `tui.start` | 1455.36 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.84 | `{"characters":932,"enter":true}` |
| when | `tui.waitForText` | 15404.02 | `{"matched":true,"text":"Permission required"}` |
| when | `tui.press` | 0.14 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.05 | `{"key":"Enter","sent":true}` |
| then | `log.wait` | 101.24 | `{"matched":true,"kind":"audit","text":"\"event\":\"agent_broadcast\"","path":"/tmp/re0-tests-MNxa0i/.pi/wallet/audit.jsonl"}` |
| then | `log.read` | 0.09 | `{"kind":"audit","path":"/tmp/re0-tests-MNxa0i/.pi/wallet/audit.jsonl","text":"{\"ts\":1795966301952,\"id\":\"91dd4f94cc2cc95c6ac1259b\",\"policyHash\":\"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c\",\"event\":\"agent_request\",\"proposal\":{\"kind\":\"send_transaction\",\"summary\":\"Unknown function 0x5c19a95c; the wallet cannot say what it does\",\"calls\":1}}\n{\"ts\":17959` |
| then | `assert.match` | 0.09 | `{"passed":true}` |
| then | `rpc.request` | 3.46 | `{"jsonrpc":"2.0","id":1,"result":"0x00000000000000000000000070997970c51812dc3a010c7d01b50e0d17dc79c8"}` |
| then | `assert.equal` | 0.03 | `{"passed":true}` |
| then | `tui.waitForText` | 7436.23 | `{"matched":true,"text":"revoke"}` |
| then | `tui.screen` | 0.26 | `{"text":"                                                                                                                                            \n ✓ mcp__pi_wallet__wallet_decode {\"payload\":\"0x5c19a95c00000000000000000000000070997970c51812dc3a010c7d01b50e0... 7ms                       \n                                                                                                        ` |
| then | `assert.match` | 0.08 | `{"passed":true}` |
| then | `tui.export` | 50.58 | `{"path":"tests/results/case-25-delegate-vote-happy/session.html"}` |
| then | `report.note` | 0.07 | `{"recorded":true}` |
| then | `tui.stop` | 0.78 | `{"stopped":true}` |
| then | `anvil.stop` | 3.77 | `{"stopped":true}` |

## Notes
- The delegation to the season agent was signed and verified via delegates(voter) on Anvil; the agent showed the scope and the single-step revoke call.

## Failure diagnostics
- none
