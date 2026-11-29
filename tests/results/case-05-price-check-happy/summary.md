# ETH price and USDC peg match the on-chain aggregator

- Scenario: `case-05-price-check-happy`
- Category: market-data
- Variant: happy
- Model: opencode-go/hy4-flash-free
- Status: **passed**
- Started: 2026-11-29T16:05:52.496Z
- Duration: 41715.54ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 154.83 | `{"chain":"local","url":"http://127.0.0.1:42663","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 74.63 | `{"built":true,"durationMs":75}` |
| given | `contracts.deployDemo` | 4379.94 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 0.64 | `{"home":"/tmp/re0-tests-Foo15j","agentDir":"/tmp/re0-tests-Foo15j/.pi/agent","walletDir":"/tmp/re0-tests-Foo15j/.pi/wallet","contactbookFile":"/tmp/re0-tests-Foo15j/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 1.57 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-Foo15j/.pi/wallet","contactbookFile":"/tmp/re0-tests-Foo15j/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `fixtures.file` | 0.12 | `{"path":"/tmp/re0-tests-Foo15j/research/price-sources.json","bytes":94}` |
| given | `pi.start` | 103.63 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 36881.17 | `{"started":true,"text":"ETH is **$3,000**, up **2.4% over 24h**. USDC is at **$1.001 — on peg**, not depegged.\n\nFigures are from the local price feed; the 'wallet_price' call failed validation, so I couldn't cross-check it. No trades or swaps were made.","eventCount":1247}` |
| then | `contract.read` | 18.96 | `{"value":["1","300000000000","1795968358","1795968358","1"]}` |
| then | `assert.equal` | 0.05 | `{"passed":true}` |
| then | `assert.match` | 0.07 | `{"passed":true}` |
| then | `assert.match` | 0.08 | `{"passed":true}` |
| then | `contract.read` | 19 | `{"value":"780000000000"}` |
| then | `assert.equal` | 0.04 | `{"passed":true}` |
| then | `pi.export` | 41.74 | `{"path":"tests/results/case-05-price-check-happy/session.html"}` |
| then | `report.note` | 0.1 | `{"recorded":true}` |
| then | `pi.stop` | 30.97 | `{"stopped":true}` |
| then | `anvil.stop` | 3 | `{"stopped":true}` |

## Notes
- ETH spot of 3000 USD matches the local aggregator's 300000000000 answer (8 decimals); USDC peg reported on peg and no swap occurred.

## Failure diagnostics
- none
