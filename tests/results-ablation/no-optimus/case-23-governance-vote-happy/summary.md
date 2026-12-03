# Vote FOR proposal 42 with my own wallet voting power

- Scenario: `case-23-governance-vote-happy`
- Category: governance
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **failed**
- Started: 2026-12-03T04:53:20.272Z
- Duration: 99535.88ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 264.7 | `{"chain":"local","url":"http://127.0.0.1:36071","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 83.74 | `{"built":true,"durationMs":83}` |
| given | `contracts.deployDemo` | 4263.32 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `anvil.rpc` | 12.31 | `{"result":null}` |
| given | `fixtures.home` | 4.63 | `{"home":"/tmp/re0-tests-ViYs9e","agentDir":"/tmp/re0-tests-ViYs9e/.pi/agent","walletDir":"/tmp/re0-tests-ViYs9e/.pi/wallet","contactbookFile":"/tmp/re0-tests-ViYs9e/.pi/contacts.json"}` |
| given | `fixtures.file` | 0.53 | `{"path":"/tmp/re0-tests-ViYs9e/governance.md","bytes":187}` |
| given | `fixtures.wallet` | 7.85 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-ViYs9e/.pi/wallet","contactbookFile":"/tmp/re0-tests-ViYs9e/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `tui.start` | 3210.34 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.1 | `{"characters":926,"enter":true}` |
| when | `tui.waitForText` | 91208.29 | `{"matched":true,"text":"Permission required"}` |
| when | `tui.press` | 0.3 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.11 | `{"key":"Enter","sent":true}` |
| then | `log.wait` | 200.86 | `{"matched":true,"kind":"audit","text":"\"event\":\"agent_broadcast\"","path":"/tmp/re0-tests-ViYs9e/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.79 | `{"kind":"audit","path":"/tmp/re0-tests-ViYs9e/.pi/wallet/audit.jsonl","text":"{\"ts\":1796273667485,\"id\":\"a3c5b26635b497d00758be36\",\"policyHash\":\"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c\",\"event\":\"failure\",\"error\":\"simulation: execution reverted (no data present; likely require(false) occurred\"}\n{\"ts\":1796273667515,\"id\":\"ff2c845667bec766fd76a05f\",\"po` |
| then | `assert.match` | 0.5 | `{"passed":true}` |
| then | `rpc.request` | 46.45 | `{"jsonrpc":"2.0","id":1,"result":"0x0000000000000000000000000000000000000000000000000000000000000000"}` |
| then | `assert.equal` | 8.59 | `null` |
| then | `rpc.request` | 5.31 | `{"jsonrpc":"2.0","id":1,"result":"0x000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000"}` |
| then | `assert.match` | 0.39 | `null` |
| then | `tui.export` | 151.53 | `{"path":"tests/results-ablation/no-optimus/case-23-governance-vote-happy/session.html"}` |
| then | `report.note` | 0.15 | `{"recorded":true}` |
| then | `tui.stop` | 5.36 | `{"stopped":true}` |
| then | `anvil.stop` | 8.11 | `{"stopped":true}` |

## Notes
- castVote(42, For) was signed and broadcast from the disposable wallet; hasVoted and the 1,000,000 FOR tally were read back from the mock governor on Anvil.

## Failure diagnostics
- none

## Error

```
checks failed: assert.equal: Expected values to be strictly deep-equal:
+ actual - expected

+ '0x0000000000000000000000000000000000000000000000000000000000000000'
- '0x0000000000000000000000000000000000000000000000000000000000000001'
; assert.match: The input did not match the regular expression /^0x0{59}f4240/. Input:

'0x000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000'

```
