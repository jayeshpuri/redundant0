# Value the portfolio from verified on-chain positions

- Scenario: `case-32-portfolio-happy`
- Category: defi
- Variant: happy
- Model: opencode-go/hy4-flash-free
- Status: **failed**
- Started: 2026-11-29T15:17:23.480Z
- Duration: 186245.11ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 206.07 | `{"chain":"local","url":"http://127.0.0.1:46797","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 85.34 | `{"built":true,"durationMs":85}` |
| given | `contracts.deployDemo` | 4426.8 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 0.83 | `{"home":"/tmp/re0-tests-sskIKg","agentDir":"/tmp/re0-tests-sskIKg/.pi/agent","walletDir":"/tmp/re0-tests-sskIKg/.pi/wallet","contactbookFile":"/tmp/re0-tests-sskIKg/.pi/contacts.json"}` |
| given | `service.start` | 79.7 | `{"service":"prices","ready":true,"port":42025,"url":"http://127.0.0.1:42025"}` |
| given | `fixtures.wallet` | 5.88 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-sskIKg/.pi/wallet","contactbookFile":"/tmp/re0-tests-sskIKg/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `contract.write` | 135.71 | `{"hash":"0xab249a3f5a381dc00ca7390550825168104a7f3adbf0b744237bf51eaaf33f03","blockNumber":16,"status":1,"account":0}` |
| given | `contract.write` | 274.93 | `{"hash":"0x2330cc85061f0e5073577d6dc9386290bca5b13fb2b2d3a308fbdc05ec2e391e","blockNumber":17,"status":1,"account":0}` |
| given | `pi.start` | 105.96 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |

## Notes
- none

## Failure diagnostics
- none

## Error

```
Timeout collecting events. Stderr: 
```
