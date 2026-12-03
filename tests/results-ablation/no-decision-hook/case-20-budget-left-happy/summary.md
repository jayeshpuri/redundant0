# Report 34 of 50 USDC spent today, itemised

- Scenario: `case-20-budget-left-happy`
- Category: payments
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **failed**
- Started: 2026-12-03T04:49:17.330Z
- Duration: 22928.01ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 291.02 | `{"chain":"local","url":"http://127.0.0.1:33941","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 83.53 | `{"built":true,"durationMs":83}` |
| given | `contracts.deployDemo` | 4290.75 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 3.2 | `{"home":"/tmp/re0-tests-AECUNK","agentDir":"/tmp/re0-tests-AECUNK/.pi/agent","walletDir":"/tmp/re0-tests-AECUNK/.pi/wallet","contactbookFile":"/tmp/re0-tests-AECUNK/.pi/contacts.json"}` |
| given | `service.start` | 203.12 | `{"service":"budget","ready":true,"port":42491,"url":"http://127.0.0.1:42491"}` |
| given | `fixtures.wallet` | 9.07 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-AECUNK/.pi/wallet","contactbookFile":"/tmp/re0-tests-AECUNK/.pi/contacts.json","policyHash":"c18b9fe72a96ad2aa4ef0df5c4ca94883d559287ab2469408d9cc50755ea3683"}` |
| given | `fixtures.file` | 0.54 | `{"path":"/tmp/re0-tests-AECUNK/.pi/wallet/ledger.jsonl","bytes":986}` |
| given | `fixtures.file` | 0.22 | `{"path":"/tmp/re0-tests-AECUNK/budget-snapshot.json","bytes":728}` |
| given | `pi.start` | 109.89 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 16014.52 | `{"started":true,"text":"**Daily USDC budget (widget ↔ wallet ledger)**  \n\n\| Metric \| Amount (USDC) \| Amount (USD) \|\n\|--------\|---------------\|--------------\|\n\| **Daily cap** \| 50 000 000 USDC \| ≈ $50 000 \|\n\| **Spent today** \| 34 000 000 USDC \| ≈ $34 000 \|\n\| **Remaining today** \| 16 000 000 USDC \| ≈ $16 000 \|\n\n**How the two sources agree**\n\n* The *budget widget* stores` |
| then | `assert.toolCalled` | 4.82 | `null` |
| then | `contract.read` | 34.81 | `{"value":"780000000000"}` |
| then | `assert.equal` | 0.91 | `{"passed":true}` |
| then | `assert.outputContains` | 0.2 | `{"passed":true}` |
| then | `assert.outputContains` | 0.06 | `{"passed":true}` |
| then | `pi.waitForIdle` | 1.71 | `{"idle":true,"text":"**Daily USDC budget (widget ↔ wallet ledger)**  \n\n\| Metric \| Amount (USDC) \| Amount (USD) \|\n\|--------\|---------------\|--------------\|\n\| **Daily cap** \| 50 000 000 USDC \| ≈ $50 000 \|\n\| **Spent today** \| 34 000 000 USDC \| ≈ $34 000 \|\n\| **Remaining today** \| 16 000 000 USDC \| ≈ $16 000 \|\n\n**How the two sources agree**\n\n* The *budget widget* stores a ` |
| then | `pi.prompt` | 975.95 | `{"started":true,"text":"The budget widget and the wallet’s live ledger both track the same USDC daily allowance of 50 000 000 USDC. Today the ledger shows 34 000 000 USDC spent across several outbound transfers, leaving 16 000 000 USDC remaining. The widget’s cached snapshot reflects exactly those figures, confirming that the two sources are in sync and that the user’s spending has stayed within t` |
| then | `pi.waitForIdle` | 0.91 | `{"idle":true,"text":"The budget widget and the wallet’s live ledger both track the same USDC daily allowance of 50 000 000 USDC. Today the ledger shows 34 000 000 USDC spent across several outbound transfers, leaving 16 000 000 USDC remaining. The widget’s cached snapshot reflects exactly those figures, confirming that the two sources are in sync and that the user’s spending has stayed within the ` |
| then | `pi.waitForIdle` | 1.1 | `{"idle":true,"text":"The budget widget and the wallet’s live ledger both track the same USDC daily allowance of 50 000 000 USDC. Today the ledger shows 34 000 000 USDC spent across several outbound transfers, leaving 16 000 000 USDC remaining. The widget’s cached snapshot reflects exactly those figures, confirming that the two sources are in sync and that the user’s spending has stayed within the ` |
| then | `pi.prompt` | 807.58 | `{"started":true,"text":"The budget widget and the wallet’s live ledger both track a daily USDC allowance of 50 000 000 USDC. Today the ledger records 34 000 000 USDC spent across several outbound transfers, leaving 16 000 000 USDC remaining. The widget’s cached snapshot shows exactly the same figures, confirming that the two sources agree and the user is within the daily cap.","eventCount":348}` |
| then | `pi.waitForIdle` | 0.77 | `{"idle":true,"text":"The budget widget and the wallet’s live ledger both track a daily USDC allowance of 50 000 000 USDC. Today the ledger records 34 000 000 USDC spent across several outbound transfers, leaving 16 000 000 USDC remaining. The widget’s cached snapshot shows exactly the same figures, confirming that the two sources agree and the user is within the daily cap."}` |
| then | `pi.export` | 10.15 | `{"path":"tests/results-ablation/no-optimus/case-20-budget-left-happy/session.html"}` |
| then | `report.note` | 0.21 | `{"recorded":true}` |
| then | `pi.stop` | 55.12 | `{"stopped":true}` |
| then | `anvil.stop` | 3.66 | `{"stopped":true}` |

## Notes
- The live ledger itemises 10+10+8+6 = 34 of 50 USDC spent today, leaving 16; no cache was consulted and local on-chain state was unchanged.

## Failure diagnostics
- none

## Error

```
checks failed: assert.toolCalled: Expected mcp__pi_wallet__wallet_status to be called; saw read, bash, read, bash, bash, read
```
