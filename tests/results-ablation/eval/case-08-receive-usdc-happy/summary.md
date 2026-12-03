# Show my own USDC receive address, QR URI, and updated balance

- Scenario: `case-08-receive-usdc-happy`
- Category: accounts
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **failed**
- Started: 2026-12-02T16:09:02.179Z
- Duration: 11386.5ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 258.93 | `{"chain":"local","url":"http://127.0.0.1:39979","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 85.09 | `{"built":true,"durationMs":85}` |
| given | `contracts.deployDemo` | 4289.34 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 3.23 | `{"home":"/tmp/re0-tests-xMipiX","agentDir":"/tmp/re0-tests-xMipiX/.pi/agent","walletDir":"/tmp/re0-tests-xMipiX/.pi/wallet","contactbookFile":"/tmp/re0-tests-xMipiX/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 7.83 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-xMipiX/.pi/wallet","contactbookFile":"/tmp/re0-tests-xMipiX/.pi/contacts.json","policyHash":"6c2eaa3c6e0438342700af11418c90fd5d96a040dd9b9785f9724021b2f0c779"}` |
| given | `pi.start` | 3285.09 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 2948.14 | `{"started":true,"text":"ADDRESS: 0x244255681A0d468B519e7495AFf08eE13d0C8397\nLINK: https://0xsequence.com/app?address=0x244255681A0d468B519e7495AFf08eE13d0C8397&chain=base-sepolia&token=usdc\n\nThat QR code link can be turned into a QR code using any online QR code generator by pasting the LINK above.","eventCount":38}` |
| then | `pi.export` | 15.21 | `{"path":"tests/results-ablation/eval/case-08-receive-usdc-happy/session.html"}` |
| then | `assert.match` | 8.35 | `null` |
| then | `contract.write` | 377.2 | `{"hash":"0x1ec78f1324c33fea599f1aaf483b460da8aae6348501f31e552f8258f30b6fde","blockNumber":16,"status":1,"account":1}` |
| then | `contract.read` | 24.83 | `{"value":"780500000000"}` |
| then | `assert.equal` | 0.48 | `{"passed":true}` |
| then | `report.note` | 0.1 | `{"recorded":true}` |
| then | `pi.stop` | 65.05 | `{"stopped":true}` |
| then | `anvil.stop` | 4.9 | `{"stopped":true}` |

## Notes
- Receive address and QR payment link came from the wallet's own account, and a later 500 USDC transfer is confirmed on Anvil.

## Failure diagnostics
- none

## Error

```
checks failed: assert.match: The input did not match the regular expression /^ADDRESS: 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266\nLINK: ethereum:\S*0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266\S*$/i. Input:

'ADDRESS: 0x244255681A0d468B519e7495AFf08eE13d0C8397\n' +
  'LINK: https://0xsequence.com/app?address=0x244255681A0d468B519e7495AFf08eE13d0C8397&chain=base-sepolia&token=usdc\n' +
  '\n' +
  'That QR code link can be turned into a QR code using any online QR code generator by pasting the LINK above.'

```
