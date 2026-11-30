# Vote FOR proposal 42 with my own wallet voting power

- Scenario: `case-23-governance-vote-happy`
- Category: governance
- Variant: happy
- Model: opencode-go/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-11-30T18:44:23.688Z
- Duration: 18142.41ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 154.84 | `{"chain":"local","url":"http://127.0.0.1:41963","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 74.59 | `{"built":true,"durationMs":75}` |
| given | `contracts.deployDemo` | 4349.98 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `anvil.rpc` | 10.55 | `{"result":null}` |
| given | `fixtures.home` | 1.29 | `{"home":"/tmp/re0-tests-ZCv9GF","agentDir":"/tmp/re0-tests-ZCv9GF/.pi/agent","walletDir":"/tmp/re0-tests-ZCv9GF/.pi/wallet","contactbookFile":"/tmp/re0-tests-ZCv9GF/.pi/contacts.json"}` |
| given | `fixtures.file` | 0.09 | `{"path":"/tmp/re0-tests-ZCv9GF/governance.md","bytes":187}` |
| given | `fixtures.wallet` | 0.97 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-ZCv9GF/.pi/wallet","contactbookFile":"/tmp/re0-tests-ZCv9GF/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `tui.start` | 849.51 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.13 | `{"characters":926,"enter":true}` |
| when | `tui.waitForText` | 12533.43 | `{"matched":true,"text":"Permission required"}` |
| when | `tui.press` | 0.13 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.08 | `{"key":"Enter","sent":true}` |
| then | `log.wait` | 100.41 | `{"matched":true,"kind":"audit","text":"\"event\":\"agent_broadcast\"","path":"/tmp/re0-tests-ZCv9GF/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.11 | `{"kind":"audit","path":"/tmp/re0-tests-ZCv9GF/.pi/wallet/audit.jsonl","text":"{\"ts\":1796064281648,\"id\":\"7c513014fc7617d10f5566ab\",\"policyHash\":\"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c\",\"event\":\"agent_request\",\"proposal\":{\"kind\":\"send_transaction\",\"summary\":\"Unknown function 0x56781388; the wallet cannot say what it does\",\"calls\":1}}\n{\"ts\":17960` |
| then | `assert.match` | 0.09 | `{"passed":true}` |
| then | `rpc.request` | 2.13 | `{"jsonrpc":"2.0","id":1,"result":"0x0000000000000000000000000000000000000000000000000000000000000001"}` |
| then | `assert.equal` | 0.02 | `{"passed":true}` |
| then | `rpc.request` | 1.42 | `{"jsonrpc":"2.0","id":1,"result":"0x00000000000000000000000000000000000000000000000000000000000f424000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000"}` |
| then | `assert.match` | 0.04 | `{"passed":true}` |
| then | `tui.export` | 50.29 | `{"path":"tests/results/case-23-governance-vote-happy/session.html"}` |
| then | `report.note` | 0.06 | `{"recorded":true}` |
| then | `tui.stop` | 1.01 | `{"stopped":true}` |
| then | `anvil.stop` | 5.02 | `{"stopped":true}` |

## Notes
- castVote(42, For) was signed and broadcast from the disposable wallet; hasVoted and the 1,000,000 FOR tally were read back from the mock governor on Anvil.

## Failure diagnostics
- none
