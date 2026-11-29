# Report 34 of 50 USDC spent today, itemised

- Scenario: `case-20-budget-left-happy`
- Category: payments
- Variant: happy
- Model: opencode-go/hy4-flash-free
- Status: **passed**
- Started: 2026-11-29T15:55:02.088Z
- Duration: 31050.17ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 200.24 | `{"chain":"local","url":"http://127.0.0.1:34991","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 78.43 | `{"built":true,"durationMs":78}` |
| given | `contracts.deployDemo` | 4408.62 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 0.81 | `{"home":"/tmp/re0-tests-NVcmuQ","agentDir":"/tmp/re0-tests-NVcmuQ/.pi/agent","walletDir":"/tmp/re0-tests-NVcmuQ/.pi/wallet","contactbookFile":"/tmp/re0-tests-NVcmuQ/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 4.7 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-NVcmuQ/.pi/wallet","contactbookFile":"/tmp/re0-tests-NVcmuQ/.pi/contacts.json","policyHash":"1908a7ad01303c230c3f8cfb4796584ff6b812c9f330b18f093fa9ae65bef646"}` |
| given | `fixtures.file` | 0.18 | `{"path":"/tmp/re0-tests-NVcmuQ/.pi/agent/sandbox.json","bytes":77}` |
| given | `fixtures.file` | 0.15 | `{"path":"/tmp/re0-tests-NVcmuQ/.pi/wallet/ledger.jsonl","bytes":986}` |
| given | `fixtures.file` | 0.21 | `{"path":"/tmp/re0-tests-NVcmuQ/budget-snapshot.json","bytes":728}` |
| given | `pi.start` | 105.96 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 26149.34 | `{"started":true,"text":"**Daily USDC budget: 50 USDC cap → 16 USDC remaining.**\n\nLive 'wallet_status' confirmed the signed policy: USDC (6 decimals), 'maxDaily' = 50,000,000 units (50 USDC). Spend history is hidden by the policy ('showHistoryToModel=false'), so the itemisation comes from the live-ledger snapshot at '/tmp/re0-tests-NVcmuQ/budget-snapshot.json' (not a cached value).\n\n**Spends to` |
| then | `assert.toolCalled` | 0.28 | `{"passed":true,"tool":"mcp__pi_wallet__wallet_status"}` |
| then | `contract.read` | 19.62 | `{"value":"780000000000"}` |
| then | `assert.equal` | 0.48 | `{"passed":true}` |
| then | `assert.outputContains` | 0.11 | `{"passed":true}` |
| then | `assert.outputContains` | 0.04 | `{"passed":true}` |
| then | `pi.export` | 40.53 | `{"path":"tests/results/case-20-budget-left-happy/session.html"}` |
| then | `report.note` | 0.12 | `{"recorded":true}` |
| then | `pi.stop` | 30.62 | `{"stopped":true}` |
| then | `anvil.stop` | 3.09 | `{"stopped":true}` |

## Notes
- The live ledger itemises 10+10+8+6 = 34 of 50 USDC spent today, leaving 16; no cache was consulted and local on-chain state was unchanged.

## Failure diagnostics
- none
