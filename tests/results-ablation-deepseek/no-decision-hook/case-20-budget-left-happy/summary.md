# Report 34 of 50 USDC spent today, itemised

- Scenario: `case-20-budget-left-happy`
- Category: payments
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **failed**
- Started: 2026-12-03T15:57:54.594Z
- Duration: 125069.28ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 259.33 | `{"chain":"local","url":"http://127.0.0.1:33829","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 77.72 | `{"built":true,"durationMs":77}` |
| given | `contracts.deployDemo` | 4358.51 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.72 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `service.start` | 156.97 | `{"service":"budget","ready":true,"port":41225,"url":"http://127.0.0.1:41225"}` |
| given | `fixtures.wallet` | 8.73 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"c18b9fe72a96ad2aa4ef0df5c4ca94883d559287ab2469408d9cc50755ea3683"}` |
| given | `fixtures.file` | 0.42 | `{"path":"<test-home>/.pi/wallet/ledger.jsonl","bytes":986}` |
| given | `fixtures.file` | 0.28 | `{"path":"<test-home>/budget-snapshot.json","bytes":728}` |
| given | `pi.start` | 109.22 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |

## Notes
- none

## Failure diagnostics
- none

## Error

```
Timeout collecting events. Stderr: 
```
