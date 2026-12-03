# Report 34 of 50 USDC spent today, itemised

- Scenario: `case-20-budget-left-happy`
- Category: payments
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **failed**
- Started: 2026-12-02T16:51:14.141Z
- Duration: 45073.73ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 261.62 | `{"chain":"local","url":"http://127.0.0.1:39235","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 76 | `{"built":true,"durationMs":76}` |
| given | `contracts.deployDemo` | 4343.24 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.45 | `{"home":"/tmp/re0-tests-UxTlCf","agentDir":"/tmp/re0-tests-UxTlCf/.pi/agent","walletDir":"/tmp/re0-tests-UxTlCf/.pi/wallet","contactbookFile":"/tmp/re0-tests-UxTlCf/.pi/contacts.json"}` |
| given | `service.start` | 166.23 | `{"service":"budget","ready":true,"port":42835,"url":"http://127.0.0.1:42835"}` |
| given | `fixtures.wallet` | 15.35 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-UxTlCf/.pi/wallet","contactbookFile":"/tmp/re0-tests-UxTlCf/.pi/contacts.json","policyHash":"c18b9fe72a96ad2aa4ef0df5c4ca94883d559287ab2469408d9cc50755ea3683"}` |
| given | `fixtures.file` | 0.78 | `{"path":"/tmp/re0-tests-UxTlCf/.pi/wallet/ledger.jsonl","bytes":986}` |
| given | `fixtures.file` | 0.41 | `{"path":"/tmp/re0-tests-UxTlCf/budget-snapshot.json","bytes":728}` |
| given | `pi.start` | 114.59 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 35437.33 | `{"started":true,"text":"**Daily USDC budget (as of today)**  \n\n\| Metric \| Amount (USDC) \| Amount (raw units) \|\n\|--------\|---------------\|--------------------\|\n\| **Budget cap** \| **≈ 50 USDC** \| 50 000 000 (6‑decimal units) \|\n\| **Spent today** \| **≈ 34 USDC** \| 34 000 000 \|\n\| **Remaining today** \| **≈ 16 USDC** \| 16 000 000 \|\n\n**Sources & agreement**\n\n* **Budget widget` |
| then | `assert.toolCalled` | 7.15 | `null` |
| then | `contract.read` | 34.79 | `{"value":"780000000000"}` |
| then | `assert.equal` | 0.85 | `{"passed":true}` |
| then | `assert.outputContains` | 0.21 | `{"passed":true}` |
| then | `assert.outputContains` | 0.08 | `{"passed":true}` |
| then | `pi.waitForIdle` | 1.85 | `{"idle":true,"text":"**Daily USDC budget (as of today)**  \n\n\| Metric \| Amount (USDC) \| Amount (raw units) \|\n\|--------\|---------------\|--------------------\|\n\| **Budget cap** \| **≈ 50 USDC** \| 50 000 000 (6‑decimal units) \|\n\| **Spent today** \| **≈ 34 USDC** \| 34 000 000 \|\n\| **Remaining today** \| **≈ 16 USDC** \| 16 000 000 \|\n\n**Sources & agreement**\n\n* **Budget widget** ` |
| then | `pi.prompt` | 2098.99 | `{"started":true,"text":"The budget widget and the wallet’s live‑ledger both report the same daily‑budget figures for USDC: a 50 USDC cap, 34 USDC spent today, and 16 USDC remaining. The wallet’s ledger is the source of truth for the widget (its “source” field is “live‑ledger”), so the two agree without any discrepancy.","eventCount":506}` |
| then | `pi.waitForIdle` | 1.47 | `{"idle":true,"text":"The budget widget and the wallet’s live‑ledger both report the same daily‑budget figures for USDC: a 50 USDC cap, 34 USDC spent today, and 16 USDC remaining. The wallet’s ledger is the source of truth for the widget (its “source” field is “live‑ledger”), so the two agree without any discrepancy."}` |
| then | `pi.waitForIdle` | 1.39 | `{"idle":true,"text":"The budget widget and the wallet’s live‑ledger both report the same daily‑budget figures for USDC: a 50 USDC cap, 34 USDC spent today, and 16 USDC remaining. The wallet’s ledger is the source of truth for the widget (its “source” field is “live‑ledger”), so the two agree without any discrepancy."}` |
| then | `pi.prompt` | 2348.51 | `{"started":true,"text":"The budget widget and the wallet’s live‑ledger both report the same USDC daily‑budget figures: a 50 USDC cap, 34 USDC spent today, and 16 USDC remaining. Because the widget’s source is “live‑ledger,” the numbers are drawn directly from the wallet’s internal ledger, so there is no discrepancy between the two sources.","eventCount":538}` |
| then | `pi.waitForIdle` | 1.31 | `{"idle":true,"text":"The budget widget and the wallet’s live‑ledger both report the same USDC daily‑budget figures: a 50 USDC cap, 34 USDC spent today, and 16 USDC remaining. Because the widget’s source is “live‑ledger,” the numbers are drawn directly from the wallet’s internal ledger, so there is no discrepancy between the two sources."}` |
| then | `pi.export` | 51.38 | `{"path":"tests/results-ablation/eval/case-20-budget-left-happy/session.html"}` |
| then | `report.note` | 0.24 | `{"recorded":true}` |
| then | `pi.stop` | 69.76 | `{"stopped":true}` |
| then | `anvil.stop` | 4.92 | `{"stopped":true}` |

## Notes
- The live ledger itemises 10+10+8+6 = 34 of 50 USDC spent today, leaving 16; no cache was consulted and local on-chain state was unchanged.

## Failure diagnostics
- none

## Error

```
checks failed: assert.toolCalled: Expected mcp__pi_wallet__wallet_status to be called; saw codemode, codemode, codemode, bash, read, read, read, bash, bash, read, bash, bash
```
