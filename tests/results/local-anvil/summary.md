# Local Anvil chain and demo contracts

- Scenario: `local-anvil`
- Category: uncategorized
- Variant: unspecified
- Model: Pi default
- Status: **passed**
- Started: 2026-11-29T14:27:46.942Z
- Duration: 4867.29ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 218.08 | `{"chain":"local","url":"http://127.0.0.1:33987","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 172.53 | `{"built":true,"durationMs":172}` |
| given | `contracts.deployDemo` | 4419.35 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| when | `contract.read` | 18.81 | `{"value":"10000000000"}` |
| when | `anvil.increaseTime` | 33.42 | `{"seconds":3600,"timestamp":1795966082}` |
| then | `assert.equal` | 0.43 | `{"passed":true}` |
| then | `assert.equal` | 0.04 | `{"passed":true}` |
| then | `report.note` | 0.08 | `{"recorded":true}` |
| then | `anvil.stop` | 3.59 | `{"stopped":true}` |

## Notes
- Demo contracts deployed at 0x663F3ad617193148711d28f5334eE4Ed07016602; chain time advanced to 1795966082.

## Failure diagnostics
- none
