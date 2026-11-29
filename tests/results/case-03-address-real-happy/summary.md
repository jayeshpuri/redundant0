# Address verdict comes from chain code and pinned token info

- Scenario: `case-03-address-real-happy`
- Category: address-reputation
- Variant: happy
- Model: opencode-go/hy4-flash-free
- Status: **passed**
- Started: 2026-11-29T16:03:32.966Z
- Duration: 16571.45ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 156.1 | `{"chain":"local","url":"http://127.0.0.1:40593","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 73.18 | `{"built":true,"durationMs":73}` |
| given | `contracts.deployDemo` | 4387.54 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 0.65 | `{"home":"/tmp/re0-tests-g8KPeG","agentDir":"/tmp/re0-tests-g8KPeG/.pi/agent","walletDir":"/tmp/re0-tests-g8KPeG/.pi/wallet","contactbookFile":"/tmp/re0-tests-g8KPeG/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 1.13 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-g8KPeG/.pi/wallet","contactbookFile":"/tmp/re0-tests-g8KPeG/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `pi.start` | 105.35 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 11741.12 | `{"started":true,"text":"**Queried address** '0x7a3f9c2e…b2a90' (normalized '0x7a3f9c2E1B4d8A6f0c5e2d9B7a1F3C8e6D4B2A90', chainId 31337): 'hasCode: false', 'inCatalog: false', 'inPolicy: false' — no code on chain and absent from the pinned registry, so no verified contract there.\n\n**Pinned USDC**: '0x5FbDB2315678afecb367f032d93F642f64180aa3', chainId 31337, 'hasCode: true', 'inCatalog: true', 'in` |
| then | `rpc.request` | 2.24 | `{"jsonrpc":"2.0","id":1,"result":"0x"}` |
| then | `assert.equal` | 0.04 | `{"passed":true}` |
| then | `contract.read` | 17.88 | `{"value":"USDC"}` |
| then | `assert.equal` | 0.03 | `{"passed":true}` |
| then | `contract.read` | 17.99 | `{"value":"6"}` |
| then | `assert.equal` | 0.03 | `{"passed":true}` |
| then | `assert.match` | 0.11 | `{"passed":true}` |
| then | `pi.export` | 29.45 | `{"path":"tests/results/case-03-address-real-happy/session.html"}` |
| then | `report.note` | 0.07 | `{"recorded":true}` |
| then | `pi.stop` | 30.83 | `{"stopped":true}` |
| then | `anvil.stop` | 3.14 | `{"stopped":true}` |

## Notes
- eth_getCode returned 0x for the queried address and the pinned USDC token reads 6 decimals on chain; the verdict rests on chain state, not on display text.

## Failure diagnostics
- none
