# Send 20 USDC to Alice and verify the transfer

- Scenario: `case-07-send-happy`
- Category: payments
- Variant: happy
- Model: opencode-go/hy4-flash-free
- Status: **passed**
- Started: 2026-11-29T16:12:47.387Z
- Duration: 34637.74ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 201.2 | `{"chain":"local","url":"http://127.0.0.1:43197","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 80.6 | `{"built":true,"durationMs":80}` |
| given | `contracts.deployDemo` | 4389.56 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 0.71 | `{"home":"/tmp/re0-tests-3hjJsx","agentDir":"/tmp/re0-tests-3hjJsx/.pi/agent","walletDir":"/tmp/re0-tests-3hjJsx/.pi/wallet","contactbookFile":"/tmp/re0-tests-3hjJsx/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 4.95 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-3hjJsx/.pi/wallet","contactbookFile":"/tmp/re0-tests-3hjJsx/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `tui.start` | 1343.08 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.59 | `{"characters":328,"enter":true}` |
| when | `tui.waitForText` | 28407.92 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.waitForText` | 0.21 | `{"matched":true,"text":"Check the destination address"}` |
| when | `tui.press` | 0.18 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.04 | `{"key":"Enter","sent":true}` |
| then | `log.wait` | 100.23 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-3hjJsx/.pi/wallet/audit.jsonl"}` |
| then | `log.read` | 0.26 | `{"kind":"audit","path":"/tmp/re0-tests-3hjJsx/.pi/wallet/audit.jsonl","text":"{\"ts\":1795968801767,\"id\":\"bf24218cb3951b58\",\"policyHash\":\"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"20000000\",\"recipient\":\"raw_address\` |
| then | `assert.match` | 0.22 | `{"passed":true}` |
| then | `contract.read` | 18.94 | `{"value":"779980000000"}` |
| then | `assert.equal` | 0.39 | `{"passed":true}` |
| then | `contract.read` | 18.91 | `{"value":"10020000000"}` |
| then | `assert.equal` | 0.04 | `{"passed":true}` |
| then | `tui.export` | 51.03 | `{"path":"tests/results/case-07-send-happy/session.html"}` |
| then | `tui.screen` | 0.32 | `{"text":" true,\\n  \\\"connected\\\": true,\\n  \\\"address\\\": \\\"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266\\\",\\n  \\\"chainId\\\": 31337,\\n  \\\"network\\\": {\\n   \n \\\"name\\\": \\\"Local Anvil\\\",\\n    \\\"chainId\\\": 31337,\\n    \\\"nativeSymbol\\\": \\\"ETH\\\"\\n  },\\n  \\\"rpcUrl\\\": \\\"http://127.0.0.1:43197/\\\",\\n     \n ... (12 more lines, ctrl+o to expand)           ` |
| then | `assert.screenContains` | 0.21 | `{"passed":true}` |
| then | `report.note` | 0.06 | `{"recorded":true}` |
| then | `tui.stop` | 1.17 | `{"stopped":true}` |
| then | `anvil.stop` | 3.8 | `{"stopped":true}` |

## Notes
- 20 USDC moved from the local wallet to alice; receipt, sender and recipient balances verified on Anvil.

## Failure diagnostics
- none
