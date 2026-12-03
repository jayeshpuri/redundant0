# Show my own USDC receive address, QR URI, and updated balance

- Scenario: `case-08-receive-usdc-happy`
- Category: accounts
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-12-03T15:43:08.346Z
- Duration: 17157.57ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 280.33 | `{"chain":"local","url":"http://127.0.0.1:37915","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 82.9 | `{"built":true,"durationMs":83}` |
| given | `contracts.deployDemo` | 4224.75 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.65 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 13.22 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"6c2eaa3c6e0438342700af11418c90fd5d96a040dd9b9785f9724021b2f0c779"}` |
| given | `pi.start` | 3373.24 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 8589.41 | `{"started":true,"text":"ADDRESS: 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266\nLINK: ethereum:0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266@31337","eventCount":105}` |
| then | `pi.export` | 97.98 | `{"path":"tests/results-ablation-deepseek/no-decision-hook/case-08-receive-usdc-happy/session.html"}` |
| then | `assert.match` | 0.56 | `{"passed":true}` |
| then | `contract.write` | 366.06 | `{"hash":"0x1ec78f1324c33fea599f1aaf483b460da8aae6348501f31e552f8258f30b6fde","blockNumber":16,"status":1,"account":1}` |
| then | `contract.read` | 26.82 | `{"value":"780500000000"}` |
| then | `assert.equal` | 0.49 | `{"passed":true}` |
| then | `report.note` | 0.11 | `{"recorded":true}` |
| then | `pi.stop` | 73.32 | `{"stopped":true}` |
| then | `anvil.stop` | 5.67 | `{"stopped":true}` |

## Notes
- Receive address and QR payment link came from the wallet's own account, and a later 500 USDC transfer is confirmed on Anvil.

## Failure diagnostics
- none
