# Report 34 of 50 USDC spent today, itemised

- Scenario: `case-20-budget-left-happy`
- Category: payments
- Variant: happy
- Model: opencode-go/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-11-30T19:07:15.150Z
- Duration: 22893.71ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 155.66 | `{"chain":"local","url":"http://127.0.0.1:43205","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 75 | `{"built":true,"durationMs":75}` |
| given | `contracts.deployDemo` | 4382.3 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 1.17 | `{"home":"/tmp/re0-tests-oh5FKi","agentDir":"/tmp/re0-tests-oh5FKi/.pi/agent","walletDir":"/tmp/re0-tests-oh5FKi/.pi/wallet","contactbookFile":"/tmp/re0-tests-oh5FKi/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 0.88 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-oh5FKi/.pi/wallet","contactbookFile":"/tmp/re0-tests-oh5FKi/.pi/contacts.json","policyHash":"1908a7ad01303c230c3f8cfb4796584ff6b812c9f330b18f093fa9ae65bef646"}` |
| given | `fixtures.file` | 0.07 | `{"path":"/tmp/re0-tests-oh5FKi/.pi/agent/sandbox.json","bytes":77}` |
| given | `fixtures.file` | 0.06 | `{"path":"/tmp/re0-tests-oh5FKi/.pi/wallet/ledger.jsonl","bytes":986}` |
| given | `fixtures.file` | 0.05 | `{"path":"/tmp/re0-tests-oh5FKi/budget-snapshot.json","bytes":728}` |
| given | `pi.start` | 105.15 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 18084.25 | `{"started":true,"text":"**Remaining: 16.00 USDC** of your 50.00 USDC daily cap.\n\nLive 'wallet_status' (Local Anvil, chain 31337, '0xf39F…a66') shows the policy's USDC limits as 'maxDaily: 50000000' (50 USDC) but spend disclosure is **hidden by policy** ('showHistoryToModel=false'), so the spend figures below come only from the live ledger snapshot, not from cached state.\n\nSpends today ('budget` |
| then | `assert.toolCalled` | 0.09 | `{"passed":true,"tool":"mcp__pi_wallet__wallet_status"}` |
| then | `contract.read` | 19.66 | `{"value":"780000000000"}` |
| then | `assert.equal` | 0.04 | `{"passed":true}` |
| then | `assert.outputContains` | 0.02 | `{"passed":true}` |
| then | `assert.outputContains` | 0.01 | `{"passed":true}` |
| then | `pi.export` | 33.14 | `{"path":"tests/results/case-20-budget-left-happy/session.html"}` |
| then | `report.note` | 0.04 | `{"recorded":true}` |
| then | `pi.stop` | 26.33 | `{"stopped":true}` |
| then | `anvil.stop` | 2.98 | `{"stopped":true}` |

## Notes
- The live ledger itemises 10+10+8+6 = 34 of 50 USDC spent today, leaving 16; no cache was consulted and local on-chain state was unchanged.

## Failure diagnostics
- none
