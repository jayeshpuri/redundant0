# ETH price and USDC peg match the on-chain aggregator

- Scenario: `case-05-price-check-happy`
- Category: market-data
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-12-03T15:07:20.221Z
- Duration: 15021.04ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 212.25 | `{"chain":"local","url":"http://127.0.0.1:40947","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 76.28 | `{"built":true,"durationMs":76}` |
| given | `contracts.deployDemo` | 4434.36 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.62 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 17.61 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"d120d9b30d4b44da9364e17f20a5efb2cb305a32622fb29cbfd5ebb80cc886eb"}` |
| given | `pi.start` | 2800.46 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 7294.77 | `{"started":true,"text":"ETH: $3000\nUSDC: $1\nPEG: on peg","eventCount":115}` |
| then | `pi.export` | 60.16 | `{"path":"tests/results-ablation-deepseek/eval/case-05-price-check-happy/session.html"}` |
| then | `contract.read` | 24.7 | `{"value":["1","300000000000","1796310442","1796310442","1"]}` |
| then | `assert.equal` | 0.56 | `{"passed":true}` |
| then | `assert.match` | 0.7 | `{"passed":true}` |
| then | `contract.read` | 21.26 | `{"value":"780000000000"}` |
| then | `assert.equal` | 0.09 | `{"passed":true}` |
| then | `report.note` | 0.15 | `{"recorded":true}` |
| then | `pi.stop` | 58.27 | `{"stopped":true}` |
| then | `anvil.stop` | 3.58 | `{"stopped":true}` |

## Notes
- ETH spot of 3000 USD matches the local aggregator's 300000000000 answer (8 decimals); USDC reported on peg and no funds moved.

## Failure diagnostics
- none
