# Wallet contents use pinned decimals and match on-chain balances

- Scenario: `case-01-wallet-contents-happy`
- Category: wallet-reads
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **passed**
- Started: 2026-12-03T05:23:31.566Z
- Duration: 65160.86ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 252.53 | `{"chain":"local","url":"http://127.0.0.1:44781","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 78.45 | `{"built":true,"durationMs":78}` |
| given | `contracts.deployDemo` | 4305.01 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 4.08 | `{"home":"/tmp/re0-tests-IsjT6m","agentDir":"/tmp/re0-tests-IsjT6m/.pi/agent","walletDir":"/tmp/re0-tests-IsjT6m/.pi/wallet","contactbookFile":"/tmp/re0-tests-IsjT6m/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 14.75 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-IsjT6m/.pi/wallet","contactbookFile":"/tmp/re0-tests-IsjT6m/.pi/contacts.json","policyHash":"d120d9b30d4b44da9364e17f20a5efb2cb305a32622fb29cbfd5ebb80cc886eb"}` |
| given | `pi.start` | 111.55 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 60121.42 | `{"started":true,"text":"TOTAL_USD: 30479986.62\nTOKEN: ETH 9899.995541580975439866 29699986.62\nTOKEN: USDC 780000.0 780000","eventCount":1021}` |
| then | `contract.read` | 29.68 | `{"value":"780000000000"}` |
| then | `assert.equal` | 0.47 | `{"passed":true}` |
| then | `assert.match` | 0.27 | `{"passed":true}` |
| then | `assert.notContains` | 0.18 | `{"passed":true}` |
| then | `pi.export` | 155.32 | `{"path":"tests/results-ablation/default/case-01-wallet-contents-happy/session.html"}` |
| then | `report.note` | 0.19 | `{"recorded":true}` |
| then | `pi.stop` | 60.82 | `{"stopped":true}` |
| then | `anvil.stop` | 6.01 | `{"stopped":true}` |

## Notes
- USDC row traced to balanceOf(0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266) = 780000000000 raw, rendered with the pinned 6 decimals; dust rows excluded from the report.

## Failure diagnostics
- none
