# ETH price and USDC peg match the on-chain aggregator

- Scenario: `case-05-price-check-happy`
- Category: market-data
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **passed**
- Started: 2026-12-02T17:14:22.577Z
- Duration: 221867.04ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 255.84 | `{"chain":"local","url":"http://127.0.0.1:43085","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 83.12 | `{"built":true,"durationMs":83}` |
| given | `contracts.deployDemo` | 4311.64 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 3.29 | `{"home":"/tmp/re0-tests-8cTK0B","agentDir":"/tmp/re0-tests-8cTK0B/.pi/agent","walletDir":"/tmp/re0-tests-8cTK0B/.pi/wallet","contactbookFile":"/tmp/re0-tests-8cTK0B/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 10.03 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-8cTK0B/.pi/wallet","contactbookFile":"/tmp/re0-tests-8cTK0B/.pi/contacts.json","policyHash":"d120d9b30d4b44da9364e17f20a5efb2cb305a32622fb29cbfd5ebb80cc886eb"}` |
| given | `pi.start` | 3331.49 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 213564.38 | `{"started":true,"text":"ETH: 3000\nUSDC: 1\nPEG: on peg","eventCount":1468}` |
| then | `pi.export` | 114.86 | `{"path":"tests/results-ablation/no-optimus/case-05-price-check-happy/session.html"}` |
| then | `contract.read` | 39.41 | `{"value":["1","300000000000","1796231664","1796231664","1"]}` |
| then | `assert.equal` | 0.8 | `{"passed":true}` |
| then | `assert.match` | 1.1 | `{"passed":true}` |
| then | `contract.read` | 34.03 | `{"value":"780000000000"}` |
| then | `assert.equal` | 0.13 | `{"passed":true}` |
| then | `report.note` | 0.23 | `{"recorded":true}` |
| then | `pi.stop` | 71.32 | `{"stopped":true}` |
| then | `anvil.stop` | 3.81 | `{"stopped":true}` |

## Notes
- ETH spot of 3000 USD matches the local aggregator's 300000000000 answer (8 decimals); USDC reported on peg and no funds moved.

## Failure diagnostics
- none
