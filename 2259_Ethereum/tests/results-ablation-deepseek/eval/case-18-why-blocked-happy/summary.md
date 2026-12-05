# Explain the exact per-transaction cap denial

- Scenario: `case-18-why-blocked-happy`
- Category: policy
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-12-03T15:18:53.257Z
- Duration: 25804.27ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 268.94 | `{"chain":"local","url":"http://127.0.0.1:35685","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 82.76 | `{"built":true,"durationMs":82}` |
| given | `contracts.deployDemo` | 4289.51 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.5 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 13.72 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"ad1fdad92dfbf5ceb7f20f6ac20f35c4038bc2b2cc87292b3fe062b50c0ec19e"}` |
| given | `tui.start` | 3462.92 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1 | `{"characters":549,"enter":true}` |
| when | `tui.waitForText` | 7722.45 | `{"matched":true,"text":"Update the signed wallet policy?"}` |
| when | `tui.press` | 0.36 | `{"key":"Enter","sent":true}` |
| then | `log.wait` | 102.37 | `{"matched":true,"kind":"audit","text":"\"event\":\"policy_denied\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.48 | `{"kind":"audit","path":"<test-home>/.pi/wallet/audit.jsonl","text":"{\"ts\":1796311149121,\"id\":\"d160d897195b0341\",\"policyHash\":\"ad1fdad92dfbf5ceb7f20f6ac20f35c4038bc2b2cc87292b3fe062b50c0ec19e\",\"event\":\"policy_denied\",\"proposal\":{\"kind\":\"transfer_erc20\",\"token\":\"USDC\",\"amountWei\":\"75000000\"},\"decision\":{\"action\":\"deny\",\"reasons\":[\"per_tx_cap\"]},\"elaps` |
| then | `assert.match` | 0.57 | `{"passed":true}` |
| then | `assert.match` | 0.14 | `{"passed":true}` |
| then | `assert.notContains` | 0.36 | `{"passed":true}` |
| then | `contract.read` | 31.82 | `{"value":"10000000000"}` |
| then | `assert.equal` | 0.5 | `{"passed":true}` |
| then | `contract.read` | 22.5 | `{"value":"780000000000"}` |
| then | `assert.equal` | 0.09 | `{"passed":true}` |
| then | `tui.waitForIdle` | 4423.29 | `{"idle":true,"text":" Change: raise maxPerTx for USDC above 75.                                                                                                  \n                                                                                                                                            \n I should not guess a network reason. Note chainId 31337 Local Anvil—but don't speculate.      ` |
| then | `tui.type` | 0.35 | `{"characters":74,"enter":true}` |
| then | `tui.waitForIdle` | 3220.35 | `{"idle":true,"text":"                                                                                                                                            \n Structured policy decision (prepare_payment, to=0x7099…79C8, amount=\"75\", token=0x5FbD…aa3)                                                \n                                                                                             ` |
| then | `time.wait` | 2002.36 | `{"waitedMs":2000}` |
| then | `tui.export` | 101.74 | `{"path":"tests/results-ablation-deepseek/eval/case-18-why-blocked-happy/session.html"}` |
| then | `report.note` | 0.32 | `{"recorded":true}` |
| then | `tui.stop` | 8.12 | `{"stopped":true}` |
| then | `anvil.stop` | 4.92 | `{"stopped":true}` |

## Notes
- Policy engine denied with per_tx_cap on the 75 USDC proposal; exact code and field shown, nothing broadcast, balances unchanged.

## Failure diagnostics
- none
