# Show my own USDC receive address, QR URI, and updated balance

- Scenario: `case-08-receive-usdc-happy`
- Category: accounts
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **failed**
- Started: 2026-12-02T17:22:55.014Z
- Duration: 9983.28ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 270.37 | `{"chain":"local","url":"http://127.0.0.1:43459","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 85.59 | `{"built":true,"durationMs":85}` |
| given | `contracts.deployDemo` | 4394.06 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.4 | `{"home":"/tmp/re0-tests-NsK15p","agentDir":"/tmp/re0-tests-NsK15p/.pi/agent","walletDir":"/tmp/re0-tests-NsK15p/.pi/wallet","contactbookFile":"/tmp/re0-tests-NsK15p/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 13.04 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-NsK15p/.pi/wallet","contactbookFile":"/tmp/re0-tests-NsK15p/.pi/contacts.json","policyHash":"6c2eaa3c6e0438342700af11418c90fd5d96a040dd9b9785f9724021b2f0c779"}` |
| given | `pi.start` | 3229.98 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 1451.1 | `{"started":true,"text":"<function=bash>\n<parameter=command>\nls /tmp/re0-tests-NsK15p/.pi/\n</parameter>\n</function>\n</tool_call>","eventCount":24}` |
| then | `pi.export` | 19.93 | `{"path":"tests/results-ablation/no-optimus/case-08-receive-usdc-happy/session.html"}` |
| then | `assert.match` | 10.26 | `null` |
| then | `contract.write` | 363.68 | `{"hash":"0x1ec78f1324c33fea599f1aaf483b460da8aae6348501f31e552f8258f30b6fde","blockNumber":16,"status":1,"account":1}` |
| then | `contract.read` | 32.54 | `{"value":"780500000000"}` |
| then | `assert.equal` | 0.89 | `{"passed":true}` |
| then | `report.note` | 0.21 | `{"recorded":true}` |
| then | `pi.stop` | 86.4 | `{"stopped":true}` |
| then | `anvil.stop` | 5.7 | `{"stopped":true}` |

## Notes
- Receive address and QR payment link came from the wallet's own account, and a later 500 USDC transfer is confirmed on Anvil.

## Failure diagnostics
- none

## Error

```
checks failed: assert.match: The input did not match the regular expression /^ADDRESS: 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266\nLINK: ethereum:\S*0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266\S*$/i. Input:

'<function=bash>\n' +
  '<parameter=command>\n' +
  'ls /tmp/re0-tests-NsK15p/.pi/\n' +
  '</parameter>\n' +
  '</function>\n' +
  '</tool_call>'

```
