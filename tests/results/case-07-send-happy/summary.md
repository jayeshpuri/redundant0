# Send 20 USDC to Alice and verify the transfer

- Scenario: `case-07-send-happy`
- Category: payments
- Variant: happy
- Model: opencode-go/hy4-flash-free
- Status: **passed**
- Started: 2026-11-30T10:27:07.198Z
- Duration: 29151.05ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 393.77 | `{"chain":"local","url":"http://127.0.0.1:42939","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 109.33 | `{"built":true,"durationMs":109}` |
| given | `contracts.deployDemo` | 4408.49 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 0.87 | `{"home":"/tmp/re0-tests-LhWcnr","agentDir":"/tmp/re0-tests-LhWcnr/.pi/agent","walletDir":"/tmp/re0-tests-LhWcnr/.pi/wallet","contactbookFile":"/tmp/re0-tests-LhWcnr/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 3.27 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-LhWcnr/.pi/wallet","contactbookFile":"/tmp/re0-tests-LhWcnr/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `tui.start` | 2356.02 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.2 | `{"characters":116,"enter":true}` |
| when | `tui.waitForText` | 17526.95 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.waitForText` | 0.37 | `{"matched":true,"text":"Check the destination address"}` |
| when | `assert.screenContains` | 0.66 | `{"passed":true}` |
| when | `tui.press` | 0.15 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.08 | `{"key":"Enter","sent":true}` |
| when | `tui.waitForText` | 4144.48 | `{"matched":true,"text":"SENT: 20"}` |
| then | `tui.export` | 102.04 | `{"path":"tests/results/case-07-send-happy/session.html"}` |
| then | `log.wait` | 0.23 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-LhWcnr/.pi/wallet/audit.jsonl"}` |
| then | `log.read` | 0.13 | `{"kind":"audit","path":"/tmp/re0-tests-LhWcnr/.pi/wallet/audit.jsonl","text":"{\"ts\":1796034451957,\"id\":\"2d08c4351dea5da1\",\"policyHash\":\"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"20000000\",\"recipient\":\"raw_address\` |
| then | `assert.match` | 0.25 | `{"passed":true}` |
| then | `contract.read` | 34.01 | `{"value":"779980000000"}` |
| then | `assert.equal` | 0.09 | `{"passed":true}` |
| then | `contract.read` | 35.22 | `{"value":"10020000000"}` |
| then | `assert.equal` | 0.09 | `{"passed":true}` |
| then | `tui.screen` | 0.46 | `{"text":"                                                                                                                                            \n ✓ mcp__pi_wallet__resolve_recipient {\"input\":\"alice\",\"kind\":\"public\"} 927ms                                                                \n                                                                                                   ` |
| then | `assert.match` | 0.36 | `{"passed":true}` |
| then | `report.note` | 0.09 | `{"recorded":true}` |
| then | `tui.stop` | 1.06 | `{"stopped":true}` |
| then | `anvil.stop` | 4.65 | `{"stopped":true}` |

## Notes
- 20 USDC moved from the local wallet to alice after the user accepted the approval card; broadcast audit, sender and recipient balances verified on Anvil.

## Failure diagnostics
- none
