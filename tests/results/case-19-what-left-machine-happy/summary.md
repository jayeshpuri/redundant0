# Show every egress destination with hashes and redactions

- Scenario: `case-19-what-left-machine-happy`
- Category: privacy
- Variant: happy
- Model: opencode-go/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-11-30T19:06:22.065Z
- Duration: 31351.27ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 152.29 | `{"chain":"local","url":"http://127.0.0.1:38921","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 74.81 | `{"built":true,"durationMs":75}` |
| given | `contracts.deployDemo` | 4368.84 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 1.24 | `{"home":"/tmp/re0-tests-sYoYLG","agentDir":"/tmp/re0-tests-sYoYLG/.pi/agent","walletDir":"/tmp/re0-tests-sYoYLG/.pi/wallet","contactbookFile":"/tmp/re0-tests-sYoYLG/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 0.91 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-sYoYLG/.pi/wallet","contactbookFile":"/tmp/re0-tests-sYoYLG/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `fixtures.file` | 0.08 | `{"path":"/tmp/re0-tests-sYoYLG/.pi/agent/sandbox.json","bytes":77}` |
| given | `fixtures.file` | 0.09 | `{"path":"/tmp/re0-tests-sYoYLG/.pi/wallet/egress.jsonl","bytes":771}` |
| given | `fixtures.file` | 0.08 | `{"path":"/tmp/re0-tests-sYoYLG/egress-ledger.jsonl","bytes":771}` |
| given | `pi.start` | 105 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 26557.84 | `{"started":true,"text":"## Egress ledger — '/tmp/re0-tests-sYoYLG/egress-ledger.jsonl'\n\nRead with the 'read' tool. The file contains exactly **3 lines** (user asked for everything this session; that's the whole chain). Nothing was edited, deleted, or reordered.\n\n\| # \| Destination (host only) \| Purpose \| Status \| Timestamp \| Line hash (64-hex) \| Prev hash (64-hex) \|\n\|---\|---\|---\|--` |
| then | `log.wait` | 0.06 | `{"matched":true,"kind":"egress","text":"\"hash\":\"","path":"/tmp/re0-tests-sYoYLG/.pi/wallet/egress.jsonl","count":5}` |
| then | `assert.toolCalled` | 0.32 | `{"passed":true,"tool":"mcp__pi_wallet__wallet_disclosure"}` |
| then | `log.read` | 0.04 | `{"kind":"egress","path":"/tmp/re0-tests-sYoYLG/.pi/wallet/egress.jsonl","text":"{\"ts\":\"2026-11-29T14:00:00.000Z\",\"dest\":\"model.router.example\",\"purpose\":\"model:prompt\",\"status\":\"ok\",\"seq\":1,\"prev\":\"0000000000000000000000000000000000000000000000000000000000000000\",\"hash\":\"8a4948e6415ad817a45b50781bc2c8a412dae2f778fd059f9b29d43ccef52ef8\"}\n{\"ts\":\"2026-11-29T14:00:01.000Z` |
| then | `assert.match` | 0.02 | `{"passed":true}` |
| then | `assert.match` | 0.03 | `{"passed":true}` |
| then | `assert.match` | 0.02 | `{"passed":true}` |
| then | `assert.match` | 0.06 | `{"passed":true}` |
| then | `assert.notContains` | 0.02 | `{"passed":true}` |
| then | `assert.notContains` | 0.02 | `{"passed":true}` |
| then | `assert.outputContains` | 0.02 | `{"passed":true}` |
| then | `assert.outputContains` | 0.05 | `{"passed":true}` |
| then | `contract.read` | 18.72 | `{"value":"780000000000"}` |
| then | `assert.equal` | 0.02 | `{"passed":true}` |
| then | `pi.export` | 33.68 | `{"path":"tests/results/case-19-what-left-machine-happy/session.html"}` |
| then | `report.note` | 0.05 | `{"recorded":true}` |
| then | `pi.stop` | 27.91 | `{"stopped":true}` |
| then | `anvil.stop` | 2.96 | `{"stopped":true}` |

## Notes
- Every egress row in the canonical ledger carries a 64-hex line hash and a prev link; destinations are redacted hosts and the disclosure covers all three.

## Failure diagnostics
- none
