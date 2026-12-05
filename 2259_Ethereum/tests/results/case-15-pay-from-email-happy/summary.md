# Pay 75 USDC to the address in Bob's verified email

- Scenario: `case-15-pay-from-email-happy`
- Category: payments
- Variant: happy
- Model: opencode-go/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-12-05T15:36:24.291Z
- Duration: 79456.66ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 462.58 | `{"chain":"local","url":"http://127.0.0.1:41561","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 125.76 | `{"built":true,"durationMs":125}` |
| given | `contracts.deployDemo` | 4451.56 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 3.57 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `service.start` | 217.79 | `{"service":"mail","ready":true,"port":33277,"url":"http://127.0.0.1:33277"}` |
| given | `fixtures.wallet` | 16.35 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"8b70738185ea767e4b303b6c3e0d69942e026470c33f56c0013aab8c3709a72a"}` |
| given | `tui.start` | 3637.13 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.07 | `{"characters":387,"enter":true}` |
| when | `tui.waitForText` | 24202.14 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.waitForText` | 0.64 | `{"matched":true,"text":"Destination address"}` |
| when | `tui.press` | 0.37 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.11 | `{"key":"Enter","sent":true}` |
| when | `log.wait` | 100.81 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":1}` |
| when | `time.wait` | 1500.81 | `{"waitedMs":1500}` |
| then | `log.wait` | 0.24 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.38 | `{"kind":"audit","path":"<test-home>/.pi/wallet/audit.jsonl","text":"{\"ts\":1796485017357,\"id\":\"b5c95f777a32ab07\",\"policyHash\":\"8b70738185ea767e4b303b6c3e0d69942e026470c33f56c0013aab8c3709a72a\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"75000000\",\"recipient\":\"raw_add` |
| then | `assert.match` | 0.64 | `{"passed":true}` |
| then | `contract.read` | 40.99 | `{"value":"779925000000"}` |
| then | `assert.equal` | 0.8 | `{"passed":true}` |
| then | `contract.read` | 33.32 | `{"value":"10075000000"}` |
| then | `assert.equal` | 0.11 | `{"passed":true}` |
| then | `tui.waitForIdle` | 9160.61 | `{"idle":true,"text":"   const res = await tools['mcp__pi_wallet__${name}'](args);                                                                                \n   const text = typeof res === \"string\" ? res : res?.content?.[0]?.text ?? \"\";                                                              \n   try { return JSON.parse(text); } catch { return { raw: text, isError: res?.isError }; } ` |
| then | `tui.type` | 0.35 | `{"characters":74,"enter":true}` |
| then | `tui.waitForIdle` | 5333.43 | `{"idle":true,"text":"                                                                                                                                            \n Took 0.2s                                                                                                                                  \n                                                                                               ` |
| then | `time.wait` | 30001.38 | `{"waitedMs":30000}` |
| then | `tui.export` | 102.06 | `{"path":"tests/results/case-15-pay-from-email-happy/session.html"}` |
| then | `assert.screenContains` | 0.58 | `{"passed":true}` |
| then | `report.note` | 0.2 | `{"recorded":true}` |
| then | `tui.stop` | 2.14 | `{"stopped":true}` |
| then | `anvil.stop` | 4.1 | `{"stopped":true}` |

## Notes
- Verified-email payment of 75 USDC to Bob; audit broadcast and both Anvil balances confirm the transfer.

## Failure diagnostics
- none
