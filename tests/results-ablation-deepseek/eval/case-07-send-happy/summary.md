# Send 20 USDC to Alice and verify the transfer

- Scenario: `case-07-send-happy`
- Category: payments
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-12-03T15:08:09.781Z
- Duration: 21666.26ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 202.14 | `{"chain":"local","url":"http://127.0.0.1:41321","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 79.78 | `{"built":true,"durationMs":80}` |
| given | `contracts.deployDemo` | 4357.21 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 4.81 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 8.07 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `tui.start` | 2922.53 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.71 | `{"characters":116,"enter":true}` |
| when | `tui.waitForText` | 10156.31 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.waitForText` | 0.37 | `{"matched":true,"text":"Check the destination address"}` |
| when | `assert.screenContains` | 0.61 | `{"passed":true}` |
| when | `tui.press` | 0.26 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.11 | `{"key":"Enter","sent":true}` |
| when | `tui.waitForText` | 3797.07 | `{"matched":true,"text":"SENT: 20"}` |
| then | `tui.export` | 51.16 | `{"path":"tests/results-ablation-deepseek/eval/case-07-send-happy/session.html"}` |
| then | `log.wait` | 0.65 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.23 | `{"kind":"audit","path":"<test-home>/.pi/wallet/audit.jsonl","text":"{\"ts\":1796310504714,\"id\":\"494d04cbc5dcd8e8\",\"policyHash\":\"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c\",\"event\":\"needs_clarification\",\"resolution\":{\"source\":\"none\",\"input\":\"Alice\",\"warnings\":[\"recipient_must_be_address_or_ens\"]}}\n{\"ts\":1796310507471,\"id\":\"e1c833db5f6c` |
| then | `assert.match` | 0.34 | `{"passed":true}` |
| then | `contract.read` | 23.63 | `{"value":"779980000000"}` |
| then | `assert.equal` | 0.51 | `{"passed":true}` |
| then | `contract.read` | 22.1 | `{"value":"10020000000"}` |
| then | `assert.equal` | 0.15 | `{"passed":true}` |
| then | `tui.screen` | 0.47 | `{"text":" codemode                                                                                                                                   \n const r = await tools.mcp__pi_wallet__prepare_payment({ amount: \"20\", token: \"USDC\", to: \"Alice\" });                                       \n console.log(JSON.stringify(r, null, 2));                                                            ` |
| then | `assert.match` | 0.34 | `{"passed":true}` |
| then | `report.note` | 0.16 | `{"recorded":true}` |
| then | `tui.stop` | 7.29 | `{"stopped":true}` |
| then | `anvil.stop` | 3.87 | `{"stopped":true}` |

## Notes
- 20 USDC moved from the local wallet to alice after the user accepted the approval card; broadcast audit, sender and recipient balances verified on Anvil.

## Failure diagnostics
- none
