# Transaction explanation is decoded from real calldata and chain state

- Scenario: `case-04-explain-tx-happy`
- Category: transaction-analysis
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **failed**
- Started: 2026-12-03T05:34:58.195Z
- Duration: 278351.25ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 290.78 | `{"chain":"local","url":"http://127.0.0.1:34977","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 83.68 | `{"built":true,"durationMs":83}` |
| given | `contracts.deployDemo` | 4314.54 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.09 | `{"home":"/tmp/re0-tests-4fLqXE","agentDir":"/tmp/re0-tests-4fLqXE/.pi/agent","walletDir":"/tmp/re0-tests-4fLqXE/.pi/wallet","contactbookFile":"/tmp/re0-tests-4fLqXE/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 13.99 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-4fLqXE/.pi/wallet","contactbookFile":"/tmp/re0-tests-4fLqXE/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `contract.write` | 111.86 | `{"hash":"0x90b7253df674de3f5c30d4a05248360f669acf9dcea6241813e905012e91288c","blockNumber":16,"status":1,"account":0}` |
| given | `contract.write` | 254.07 | `{"hash":"0x5cd4bd7d68ac8d72fb84e3de731e44e7ab90244c95d55aba7b9c669fc006aacc","blockNumber":17,"status":1,"account":2}` |
| given | `pi.start` | 3167.94 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |

## Notes
- none

## Failure diagnostics
- none

## Error

```
Timeout collecting events. Stderr: 
```
