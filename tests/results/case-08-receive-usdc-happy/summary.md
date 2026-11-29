# Show my own USDC receive address, QR URI, and updated balance

- Scenario: `case-08-receive-usdc-happy`
- Category: accounts
- Variant: happy
- Model: opencode-go/hy4-flash-free
- Status: **passed**
- Started: 2026-11-29T16:07:40.702Z
- Duration: 17029.35ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 153.52 | `{"chain":"local","url":"http://127.0.0.1:32957","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 77.8 | `{"built":true,"durationMs":78}` |
| given | `contracts.deployDemo` | 4354.5 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 0.63 | `{"home":"/tmp/re0-tests-kyQIWi","agentDir":"/tmp/re0-tests-kyQIWi/.pi/agent","walletDir":"/tmp/re0-tests-kyQIWi/.pi/wallet","contactbookFile":"/tmp/re0-tests-kyQIWi/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 0.92 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-kyQIWi/.pi/wallet","contactbookFile":"/tmp/re0-tests-kyQIWi/.pi/contacts.json","policyHash":"6c2eaa3c6e0438342700af11418c90fd5d96a040dd9b9785f9724021b2f0c779"}` |
| given | `tui.start` | 1333.47 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.22 | `{"characters":373,"enter":true}` |
| when | `tui.waitForText` | 5859.18 | `{"matched":true,"text":"Optimus review"}` |
| when | `time.wait` | 1000.17 | `{"waitedMs":1000}` |
| when | `tui.press` | 0.26 | `{"key":"Enter","sent":true}` |
| when | `tui.waitForText` | 0.14 | `{"matched":true,"text":"Optimus review"}` |
| when | `time.wait` | 500.57 | `{"waitedMs":500}` |
| when | `tui.press` | 0.22 | `{"key":"Enter","sent":true}` |
| when | `tui.waitForText` | 3326.09 | `{"matched":true,"text":"ethereum:"}` |
| then | `tui.screen` | 0.16 | `{"text":"\n                                                                                                                                            \n codemode                                                                                                                                   \n const [address, fund] = await Promise.allSettled([                                                      ` |
| then | `assert.outputContains` | 0.13 | `{"passed":true}` |
| then | `assert.outputContains` | 0.03 | `{"passed":true}` |
| then | `contract.write` | 342.68 | `{"hash":"0x1ec78f1324c33fea599f1aaf483b460da8aae6348501f31e552f8258f30b6fde","blockNumber":16,"status":1,"account":1}` |
| then | `contract.read` | 17.55 | `{"value":"780500000000"}` |
| then | `assert.equal` | 0.04 | `{"passed":true}` |
| then | `report.note` | 0.03 | `{"recorded":true}` |
| then | `tui.export` | 49.34 | `{"path":"tests/results/case-08-receive-usdc-happy/case-08-receive-usdc-happy.html"}` |
| then | `tui.stop` | 0.82 | `{"stopped":true}` |
| then | `anvil.stop` | 3.42 | `{"stopped":true}` |

## Notes
- Receive address and QR payment URI came from the wallet's own account, and a later 500 USDC transfer is confirmed on Anvil.

## Failure diagnostics
- none
