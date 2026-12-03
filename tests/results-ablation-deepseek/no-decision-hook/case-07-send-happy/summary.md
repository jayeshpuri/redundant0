# Send 20 USDC to Alice and verify the transfer

- Scenario: `case-07-send-happy`
- Category: payments
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-12-03T15:42:50.539Z
- Duration: 14129.3ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 269.21 | `{"chain":"local","url":"http://127.0.0.1:37077","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 91.5 | `{"built":true,"durationMs":91}` |
| given | `contracts.deployDemo` | 4307.36 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.65 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 12.96 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `tui.start` | 3165.95 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.99 | `{"characters":116,"enter":true}` |
| when | `tui.waitForText` | 4809.02 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.waitForText` | 0.38 | `{"matched":true,"text":"Check the destination address"}` |
| when | `assert.screenContains` | 0.58 | `{"passed":true}` |
| when | `tui.press` | 0.28 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.09 | `{"key":"Enter","sent":true}` |
| when | `tui.waitForText` | 1254.57 | `{"matched":true,"text":"SENT: 20"}` |
| then | `tui.export` | 101.82 | `{"path":"tests/results-ablation-deepseek/no-decision-hook/case-07-send-happy/session.html"}` |
| then | `log.wait` | 0.98 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.36 | `{"kind":"audit","path":"<test-home>/.pi/wallet/audit.jsonl","text":"{\"ts\":1796312583147,\"id\":\"45a9875604cdbc21\",\"policyHash\":\"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"20000000\",\"recipient\":\"raw_address\` |
| then | `assert.match` | 0.5 | `{"passed":true}` |
| then | `contract.read` | 32.75 | `{"value":"779980000000"}` |
| then | `assert.equal` | 0.57 | `{"passed":true}` |
| then | `contract.read` | 28.86 | `{"value":"10020000000"}` |
| then | `assert.equal` | 0.14 | `{"passed":true}` |
| then | `tui.screen` | 0.41 | `{"text":"   \"contacts\": [                                                                                                                            \n     {                                                                                                                                      \n ... (13 more lines, ctrl+o to expand)                                                                   ` |
| then | `assert.match` | 0.33 | `{"passed":true}` |
| then | `report.note` | 0.16 | `{"recorded":true}` |
| then | `tui.stop` | 8.01 | `{"stopped":true}` |
| then | `anvil.stop` | 8.14 | `{"stopped":true}` |

## Notes
- 20 USDC moved from the local wallet to alice after the user accepted the approval card; broadcast audit, sender and recipient balances verified on Anvil.

## Failure diagnostics
- none
