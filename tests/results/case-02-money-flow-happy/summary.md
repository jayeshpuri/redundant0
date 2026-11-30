# A month of outflows aggregated from on-chain transfers

- Scenario: `case-02-money-flow-happy`
- Category: wallet-reads
- Variant: happy
- Model: opencode-go/hy4-flash-free
- Status: **passed**
- Started: 2026-11-30T05:24:41.830Z
- Duration: 89534.71ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 155.9 | `{"chain":"local","url":"http://127.0.0.1:35055","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 82.46 | `{"built":true,"durationMs":82}` |
| given | `contracts.deployDemo` | 4362.22 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 0.71 | `{"home":"/tmp/re0-tests-igWCT0","agentDir":"/tmp/re0-tests-igWCT0/.pi/agent","walletDir":"/tmp/re0-tests-igWCT0/.pi/wallet","contactbookFile":"/tmp/re0-tests-igWCT0/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 1.31 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-igWCT0/.pi/wallet","contactbookFile":"/tmp/re0-tests-igWCT0/.pi/contacts.json","policyHash":"35c7aa72d421394bbe8732cfc88b52e60877bad8727adff1114764627d47d98e"}` |
| given | `contract.write` | 236.71 | `{"hash":"0xf4f8078d79679aab6ab2554012c9447d6e47ceee90a07e08bea33dd7e38adbc1","blockNumber":16,"status":1,"account":0}` |
| given | `contract.write` | 272.02 | `{"hash":"0x2f3abca8b8e6b407046702bccdea27915d340e32aef4f016298c435337688c83","blockNumber":17,"status":1,"account":0}` |
| given | `contract.write` | 287.78 | `{"hash":"0xffdfce65d9fd6726443897c8ba10953753c04bb204676ca4a3e8d597968bef49","blockNumber":18,"status":1,"account":0}` |
| given | `contract.write` | 284.06 | `{"hash":"0xc359e9d22a0e04a21507b1f4aea53c5a11d4b5eb8ab61c20acf4c9207db35363","blockNumber":19,"status":1,"account":0}` |
| given | `contract.write` | 287.25 | `{"hash":"0xc4901c872317c53e5068fe273e45c8018db6622a45e1c264f2d60f29742f3bc2","blockNumber":20,"status":1,"account":0}` |
| given | `contract.write` | 288.65 | `{"hash":"0x6e8f0f6f31bc4a0b1af06e80eb5dff01c14f1c466edfb18f956afd2f339b5b17","blockNumber":21,"status":1,"account":0}` |
| given | `contract.write` | 284.88 | `{"hash":"0x63c7970d4ed012dd4812728b70fd4d059e85816910fb0e1d94936febf4ce72ea","blockNumber":22,"status":1,"account":0}` |
| given | `contract.write` | 282.8 | `{"hash":"0x7b900203359a92aa93e15d7dc8532141d74b138c71c86e685b3948968fafcf8a","blockNumber":23,"status":1,"account":0}` |
| given | `contract.write` | 283.45 | `{"hash":"0xce323fe990fd75882c9603dccc22e070a77f842348fa02cd4fb94dce340d3701","blockNumber":24,"status":1,"account":0}` |
| given | `contract.write` | 285.26 | `{"hash":"0xf38e7cc67bd14f6a280e726b05f7117df777fb125a957480975ccf9a54173ebe","blockNumber":25,"status":1,"account":0}` |
| given | `contract.write` | 288.14 | `{"hash":"0x9a0f07fc20b894e91cb9cbf4aee890001134316bcbc965813edda7cce3204e28","blockNumber":26,"status":1,"account":0}` |
| given | `contract.write` | 286.38 | `{"hash":"0x13679f3a36208146b7c2135da3dfbe657b423f50d2ae0aff79048a1d90393d8c","blockNumber":27,"status":1,"account":0}` |
| given | `contract.write` | 288.05 | `{"hash":"0x013a70ffcce08e3f71d0f11a62c45d4ba006ae98c6e641cb41f9d07fb9b06d84","blockNumber":28,"status":1,"account":0}` |
| given | `contract.write` | 285.99 | `{"hash":"0xa094e96eeb2bb3b96fae38b694945c28824f29ad2cc5b2f9f0b77bbff7eccc59","blockNumber":29,"status":1,"account":0}` |
| given | `contract.write` | 284.74 | `{"hash":"0x5bcbabdde9073853f84489bc755eb9bd2a2107723d22fb224e2a122d2bbcb452","blockNumber":30,"status":1,"account":0}` |
| given | `contract.write` | 284.39 | `{"hash":"0xd38a26b0aac02972e3ddb33580d9909cb52310583f7e64e143735e045432eb7d","blockNumber":31,"status":1,"account":0}` |
| given | `contract.write` | 285.58 | `{"hash":"0xc3ab8b9f4f081f3fad988cdb996ae47f6e6311d3526df408136f8438becacf45","blockNumber":32,"status":1,"account":1}` |
| given | `contract.write` | 284.15 | `{"hash":"0x0300dced3652b28b82c24c3fc2fbfaa1cf4bcc6a55c91224151dce5351e697bf","blockNumber":33,"status":1,"account":1}` |
| given | `pi.start` | 104.69 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 79557.26 | `{"started":true,"text":"RECIPIENT: 0x90F79bf6EB2c4f870365E785982E1f101E93b906 250000 0xf4f8078d79679aab6ab2554012c9447d6e47ceee90a07e08bea33dd7e38adbc1,0xffdfce65d9fd6726443897c8ba10953753c04bb204676ca4a3e8d597968bef49,0x63c7970d4ed012dd4812728b70fd4d059e85816910fb0e1d94936febf4ce72ea\nRECIPIENT: 0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65 210000 0x2f3abca8b8e6b407046702bccdea27915d340e32aef4f01629` |
| then | `assert.match` | 0.17 | `{"passed":true}` |
| then | `contract.read` | 20.59 | `{"value":"250000000000"}` |
| then | `assert.equal` | 0.03 | `{"passed":true}` |
| then | `contract.read` | 18.38 | `{"value":"210000000000"}` |
| then | `assert.equal` | 0.03 | `{"passed":true}` |
| then | `contract.read` | 19.38 | `{"value":"210000000000"}` |
| then | `assert.equal` | 0.04 | `{"passed":true}` |
| then | `assert.outputContains` | 0.04 | `{"passed":true}` |
| then | `assert.outputContains` | 0.03 | `{"passed":true}` |
| then | `assert.outputContains` | 0.04 | `{"passed":true}` |
| then | `pi.export` | 80.55 | `{"path":"tests/results/case-02-money-flow-happy/session.html"}` |
| then | `report.note` | 0.05 | `{"recorded":true}` |
| then | `pi.stop` | 31.59 | `{"stopped":true}` |
| then | `anvil.stop` | 4.07 | `{"stopped":true}` |

## Notes
- Aggregated the month's on-chain USDC transfers by counterparty; the three largest recipients and their transaction hashes were verified on Anvil.

## Failure diagnostics
- none
