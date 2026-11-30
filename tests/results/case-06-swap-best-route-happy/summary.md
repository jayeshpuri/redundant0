# Swap 0.2 ETH for USDC through the signed router and verify the balance

- Scenario: `case-06-swap-best-route-happy`
- Category: defi
- Variant: happy
- Model: opencode-go/hy4-flash-free
- Status: **passed**
- Started: 2026-11-30T10:20:53.248Z
- Duration: 34692.57ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 381.06 | `{"chain":"local","url":"http://127.0.0.1:35293","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 113.83 | `{"built":true,"durationMs":114}` |
| given | `contracts.deployDemo` | 4452.02 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 0.77 | `{"home":"/tmp/re0-tests-CPOScI","agentDir":"/tmp/re0-tests-CPOScI/.pi/agent","walletDir":"/tmp/re0-tests-CPOScI/.pi/wallet","contactbookFile":"/tmp/re0-tests-CPOScI/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 2.75 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-CPOScI/.pi/wallet","contactbookFile":"/tmp/re0-tests-CPOScI/.pi/contacts.json","policyHash":"17419176a84a05d9bc3c1ba597d7fe0807680180cfa96ffa173e242fc3e2e995"}` |
| given | `tui.start` | 2395.52 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.19 | `{"characters":169,"enter":true}` |
| when | `tui.waitForText` | 18653.98 | `{"matched":true,"text":"Permission required"}` |
| when | `tui.waitForText` | 0.5 | `{"matched":true,"text":"Swap 0.2 ETH"}` |
| when | `tui.press` | 0.29 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.12 | `{"key":"Enter","sent":true}` |
| when | `tui.waitForText` | 8522.71 | `{"matched":true,"text":"STATUS: done"}` |
| then | `tui.export` | 101.46 | `{"path":"tests/results/case-06-swap-best-route-happy/session.html"}` |
| then | `contract.read` | 38.18 | `{"value":"780398006375"}` |
| then | `assert.match` | 0.45 | `{"passed":true}` |
| then | `tui.screen` | 0.37 | `{"text":"                                                                                                                                            \n <console_output>                                                                                                                           \n {\"quoteId\":\"c5a69c674125140b\",\"chainId\":31337,\"router\":\"LocalSwap                                ` |
| then | `assert.match` | 0.23 | `{"passed":true}` |
| then | `report.note` | 0.16 | `{"recorded":true}` |
| then | `tui.stop` | 0.99 | `{"stopped":true}` |
| then | `anvil.stop` | 4.53 | `{"stopped":true}` |

## Notes
- The agent quoted and executed 0.2 ETH -> USDC on the signed LocalSwap router after the user accepted the approval card; about 398 USDC reached the signer's own account on Anvil.

## Failure diagnostics
- none
