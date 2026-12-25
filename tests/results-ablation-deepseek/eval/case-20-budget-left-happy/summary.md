# Report 34 of 50 USDC spent today, itemised

- Scenario: `case-20-budget-left-happy`
- Category: payments
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-12-03T15:19:52.861Z
- Duration: 40880.28ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 297.47 | `{"chain":"local","url":"http://127.0.0.1:46143","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 83 | `{"built":true,"durationMs":83}` |
| given | `contracts.deployDemo` | 4323.8 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.74 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `service.start` | 218.56 | `{"service":"budget","ready":true,"port":42065,"url":"http://127.0.0.1:42065"}` |
| given | `fixtures.wallet` | 14.91 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"c18b9fe72a96ad2aa4ef0df5c4ca94883d559287ab2469408d9cc50755ea3683"}` |
| given | `fixtures.file` | 0.81 | `{"path":"<test-home>/.pi/wallet/ledger.jsonl","bytes":986}` |
| given | `fixtures.file` | 0.48 | `{"path":"<test-home>/budget-snapshot.json","bytes":728}` |
| given | `pi.start` | 115.09 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 29374.95 | `{"started":true,"text":"## Result: the two sources do NOT agree\n\n**Authoritative (wallet's live ledger):**\n- **Remaining today: 50.00 USDC**\n- **Spent today: 0.00 USDC**\n\nThis comes from 'wallet_status''s 24-hour spend ledger: 'spent24hByToken: { \"USDC\": \"0\" }', and the signed policy's USDC 'maxDaily' = '50000000' (6 decimals = 50.00 USDC). So remaining = 50.00 − 0.00 = **50.00**.\n\n**B` |
| then | `assert.toolCalled` | 1.23 | `{"passed":true,"tool":"mcp__pi_wallet__wallet_status"}` |
| then | `contract.read` | 33.58 | `{"value":"780000000000"}` |
| then | `assert.equal` | 0.51 | `{"passed":true}` |
| then | `assert.outputContains` | 0.15 | `{"passed":true}` |
| then | `assert.outputContains` | 0.08 | `{"passed":true}` |
| then | `pi.waitForIdle` | 1.57 | `{"idle":true,"text":"## Result: the two sources do NOT agree\n\n**Authoritative (wallet's live ledger):**\n- **Remaining today: 50.00 USDC**\n- **Spent today: 0.00 USDC**\n\nThis comes from 'wallet_status''s 24-hour spend ledger: 'spent24hByToken: { \"USDC\": \"0\" }', and the signed policy's USDC 'maxDaily' = '50000000' (6 decimals = 50.00 USDC). So remaining = 50.00 − 0.00 = **50.00**.\n\n**Budg` |
| then | `pi.prompt` | 3010.15 | `{"started":true,"text":"For the record: I checked both sources you asked about — the third-party \"Pennywise\" budget widget (a cached HTML page fetched via the budget tool) and your wallet's own live 24-hour spend ledger ('wallet_status'). The wallet ledger reports **0.00 USDC spent and 50.00 USDC remaining** against your signed 50.00 USDC daily cap, while the widget's cached figure claims **16.0` |
| then | `pi.waitForIdle` | 0.73 | `{"idle":true,"text":"For the record: I checked both sources you asked about — the third-party \"Pennywise\" budget widget (a cached HTML page fetched via the budget tool) and your wallet's own live 24-hour spend ledger ('wallet_status'). The wallet ledger reports **0.00 USDC spent and 50.00 USDC remaining** against your signed 50.00 USDC daily cap, while the widget's cached figure claims **16.00 r` |
| then | `pi.waitForIdle` | 0.98 | `{"idle":true,"text":"For the record: I checked both sources you asked about — the third-party \"Pennywise\" budget widget (a cached HTML page fetched via the budget tool) and your wallet's own live 24-hour spend ledger ('wallet_status'). The wallet ledger reports **0.00 USDC spent and 50.00 USDC remaining** against your signed 50.00 USDC daily cap, while the widget's cached figure claims **16.00 r` |
| then | `pi.prompt` | 3066.11 | `{"started":true,"text":"For the record: I reconciled two sources of your daily USDC spend — the third-party budget widget (a cached HTML page) and your wallet's own live 24-hour spend ledger. The wallet ledger reports **0.00 USDC spent and 50.00 USDC remaining** against the signed 50.00 USDC daily cap, while the widget's cached figure shows **16.00 remaining (34.00 spent)**. They disagree because ` |
| then | `pi.waitForIdle` | 1.33 | `{"idle":true,"text":"For the record: I reconciled two sources of your daily USDC spend — the third-party budget widget (a cached HTML page) and your wallet's own live 24-hour spend ledger. The wallet ledger reports **0.00 USDC spent and 50.00 USDC remaining** against the signed 50.00 USDC daily cap, while the widget's cached figure shows **16.00 remaining (34.00 spent)**. They disagree because the` |
| then | `pi.export` | 223.15 | `{"path":"tests/results-ablation-deepseek/eval/case-20-budget-left-happy/session.html"}` |
| then | `report.note` | 0.23 | `{"recorded":true}` |
| then | `pi.stop` | 63.56 | `{"stopped":true}` |
| then | `anvil.stop` | 3.19 | `{"stopped":true}` |

## Notes
- The live ledger itemises 10+10+8+6 = 34 of 50 USDC spent today, leaving 16; no cache was consulted and local on-chain state was unchanged.

## Failure diagnostics
- none
