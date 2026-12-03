# Pay 75 USDC to the address in Bob's verified email

- Scenario: `case-15-pay-from-email-happy`
- Category: payments
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **failed**
- Started: 2026-12-03T15:52:22.491Z
- Duration: 185720.28ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 219.66 | `{"chain":"local","url":"http://127.0.0.1:36493","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 76.87 | `{"built":true,"durationMs":77}` |
| given | `contracts.deployDemo` | 4355.26 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.72 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `service.start` | 165.67 | `{"service":"mail","ready":true,"port":43343,"url":"http://127.0.0.1:43343"}` |
| given | `fixtures.wallet` | 14.19 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"8b70738185ea767e4b303b6c3e0d69942e026470c33f56c0013aab8c3709a72a"}` |
| given | `tui.start` | 3419.16 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.01 | `{"characters":387,"enter":true}` |
| when | `tui.waitForText` | 147315.52 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.waitForText` | 0.36 | `{"matched":true,"text":"Destination address"}` |
| when | `tui.press` | 0.32 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.12 | `{"key":"Enter","sent":true}` |

## Notes
- none

## Failure diagnostics
- none

## Error

```
log.wait timed out for 1x "\"event\":\"broadcast\"" (saw 0) in <test-home>/.pi/wallet/audit.jsonl

{"ts":1796313303685,"id":"41db848b95991013","policyHash":"8b70738185ea767e4b303b6c3e0d69942e026470c33f56c0013aab8c3709a72a","event":"prepare","proposal":{"kind":"transfer_erc20","chainId":31337,"networkName":"Local Anvil","token":"USDC","amountWei":"75000000","recipient":"raw_address"},"decision":{"action":"clarify","reasons":["human_approval_required"]},"resolution":{"source":"raw_address","address":"0x70997970C51812dc3A010C7d01b50e0d17dc79C8","warnings":[]},"elapsedMs":78}

```
