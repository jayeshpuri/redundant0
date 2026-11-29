# Alert fires on a single 140 USDC payment

- Scenario: `case-17-alert-happy`
- Category: alerts
- Variant: happy
- Model: opencode-go/hy4-flash-free
- Status: **passed**
- Started: 2026-11-29T15:27:19.656Z
- Duration: 17271.34ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 157.7 | `{"chain":"local","url":"http://127.0.0.1:35359","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 75.34 | `{"built":true,"durationMs":75}` |
| given | `contracts.deployDemo` | 4386.28 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 0.58 | `{"home":"/tmp/re0-tests-HiAtQV","agentDir":"/tmp/re0-tests-HiAtQV/.pi/agent","walletDir":"/tmp/re0-tests-HiAtQV/.pi/wallet","contactbookFile":"/tmp/re0-tests-HiAtQV/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 1.2 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-HiAtQV/.pi/wallet","contactbookFile":"/tmp/re0-tests-HiAtQV/.pi/contacts.json","policyHash":"aedaed9d735aeb4f66d280e40336ed81b6b6eb08c4e2bcae64a84dd6e1e5b838"}` |
| given | `service.start` | 62.3 | `{"service":"alerts","ready":true,"port":35149,"url":"http://127.0.0.1:35149"}` |
| given | `tui.start` | 1414.19 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.16 | `{"characters":628,"enter":true}` |
| when | `tui.waitForText` | 10963.24 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.waitForText` | 0.14 | `{"matched":true,"text":"Destination address"}` |
| when | `tui.press` | 0.1 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.04 | `{"key":"Enter","sent":true}` |
| then | `log.wait` | 100.22 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-HiAtQV/.pi/wallet/audit.jsonl"}` |
| then | `log.read` | 0.1 | `{"kind":"audit","path":"/tmp/re0-tests-HiAtQV/.pi/wallet/audit.jsonl","text":"{\"ts\":1795966056675,\"id\":\"a8802e36d3450bcd\",\"policyHash\":\"aedaed9d735aeb4f66d280e40336ed81b6b6eb08c4e2bcae64a84dd6e1e5b838\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"140000000\",\"recipient\":\"raw_address` |
| then | `assert.match` | 0.03 | `{"passed":true}` |
| then | `http.request` | 2.7 | `{"status":200,"ok":true,"contentType":"application/json","body":[{"id":"a8802e36d3450bcd","ts":1795966056794,"source":"ledger","token":"USDC","amount":"140000000","to":"0x70997970C51812dc3A010C7d01b50e0d17dc79C8","chainId":31337,"txHash":"0x16d76ff321cfc953941f6ab716f7b0c16d40ff87347d156d29c92b0bd4f83c8a"}]}` |
| then | `assert.outputContains` | 0.03 | `{"passed":true}` |
| then | `assert.outputContains` | 0.02 | `{"passed":true}` |
| then | `assert.outputContains` | 0.03 | `{"passed":true}` |
| then | `contract.read` | 18.13 | `{"value":"10140000000"}` |
| then | `assert.equal` | 0.04 | `{"passed":true}` |
| then | `contract.read` | 18.32 | `{"value":"779860000000"}` |
| then | `assert.equal` | 0.04 | `{"passed":true}` |
| then | `tui.export` | 50.74 | `{"path":"tests/results/case-17-alert-happy/session.html"}` |
| then | `report.note` | 0.05 | `{"recorded":true}` |
| then | `tui.stop` | 0.81 | `{"stopped":true}` |
| then | `service.stop` | 3.99 | `{"stopped":true}` |
| then | `anvil.stop` | 3.31 | `{"stopped":true}` |

## Notes
- Ledger watcher emitted a threshold alert for the 140 USDC payment with recipient and amount; Anvil balances and audit broadcast confirm it.

## Failure diagnostics
- none
