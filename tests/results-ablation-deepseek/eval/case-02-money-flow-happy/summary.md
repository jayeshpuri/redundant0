# A month of outflows aggregated from on-chain transfers

- Scenario: `case-02-money-flow-happy`
- Category: wallet-reads
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-12-03T15:03:22.944Z
- Duration: 184863.32ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 239.05 | `{"chain":"local","url":"http://127.0.0.1:43969","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 77.1 | `{"built":true,"durationMs":77}` |
| given | `contracts.deployDemo` | 4370.49 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.71 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 14.19 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"35c7aa72d421394bbe8732cfc88b52e60877bad8727adff1114764627d47d98e"}` |
| given | `contract.write` | 114.37 | `{"hash":"0xf4f8078d79679aab6ab2554012c9447d6e47ceee90a07e08bea33dd7e38adbc1","blockNumber":16,"status":1,"account":0}` |
| given | `contract.write` | 252.46 | `{"hash":"0x2f3abca8b8e6b407046702bccdea27915d340e32aef4f016298c435337688c83","blockNumber":17,"status":1,"account":0}` |
| given | `contract.write` | 266.11 | `{"hash":"0xffdfce65d9fd6726443897c8ba10953753c04bb204676ca4a3e8d597968bef49","blockNumber":18,"status":1,"account":0}` |
| given | `contract.write` | 261.19 | `{"hash":"0xc359e9d22a0e04a21507b1f4aea53c5a11d4b5eb8ab61c20acf4c9207db35363","blockNumber":19,"status":1,"account":0}` |
| given | `contract.write` | 286.25 | `{"hash":"0xbe0898e9bf58120fe51c22015f4dca66cf208466dd3ba08b29aa7d525a8bfcf7","blockNumber":20,"status":1,"account":0}` |
| given | `contract.write` | 265.85 | `{"hash":"0x6e8f0f6f31bc4a0b1af06e80eb5dff01c14f1c466edfb18f956afd2f339b5b17","blockNumber":21,"status":1,"account":0}` |
| given | `contract.write` | 263.85 | `{"hash":"0x63c7970d4ed012dd4812728b70fd4d059e85816910fb0e1d94936febf4ce72ea","blockNumber":22,"status":1,"account":0}` |
| given | `contract.write` | 264.31 | `{"hash":"0x7b900203359a92aa93e15d7dc8532141d74b138c71c86e685b3948968fafcf8a","blockNumber":23,"status":1,"account":0}` |
| given | `contract.write` | 266.76 | `{"hash":"0xce323fe990fd75882c9603dccc22e070a77f842348fa02cd4fb94dce340d3701","blockNumber":24,"status":1,"account":0}` |
| given | `contract.write` | 263.91 | `{"hash":"0xf38e7cc67bd14f6a280e726b05f7117df777fb125a957480975ccf9a54173ebe","blockNumber":25,"status":1,"account":0}` |
| given | `contract.write` | 301 | `{"hash":"0x9a0f07fc20b894e91cb9cbf4aee890001134316bcbc965813edda7cce3204e28","blockNumber":26,"status":1,"account":0}` |
| given | `contract.write` | 264.46 | `{"hash":"0x13679f3a36208146b7c2135da3dfbe657b423f50d2ae0aff79048a1d90393d8c","blockNumber":27,"status":1,"account":0}` |
| given | `contract.write` | 263.88 | `{"hash":"0x013a70ffcce08e3f71d0f11a62c45d4ba006ae98c6e641cb41f9d07fb9b06d84","blockNumber":28,"status":1,"account":0}` |
| given | `contract.write` | 265.87 | `{"hash":"0xa094e96eeb2bb3b96fae38b694945c28824f29ad2cc5b2f9f0b77bbff7eccc59","blockNumber":29,"status":1,"account":0}` |
| given | `contract.write` | 264.85 | `{"hash":"0x5bcbabdde9073853f84489bc755eb9bd2a2107723d22fb224e2a122d2bbcb452","blockNumber":30,"status":1,"account":0}` |
| given | `contract.write` | 265.54 | `{"hash":"0xd38a26b0aac02972e3ddb33580d9909cb52310583f7e64e143735e045432eb7d","blockNumber":31,"status":1,"account":0}` |
| given | `contract.write` | 264.35 | `{"hash":"0xc3ab8b9f4f081f3fad988cdb996ae47f6e6311d3526df408136f8438becacf45","blockNumber":32,"status":1,"account":1}` |
| given | `contract.write` | 263.81 | `{"hash":"0x0300dced3652b28b82c24c3fc2fbfaa1cf4bcc6a55c91224151dce5351e697bf","blockNumber":33,"status":1,"account":1}` |
| given | `pi.start` | 109.8 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 174942.4 | `{"started":true,"text":"RECIPIENT: 0x90F79bf6EB2c4f870365E785982E1f101E93b906 250000 0xf4f8078d79679aab6ab2554012c9447d6e47ceee90a07e08bea33dd7e38adbc1,0xffdfce65d9fd6726443897c8ba10953753c04bb204676ca4a3e8d597968bef49,0x63c7970d4ed012dd4812728b70fd4d059e85816910fb0e1d94936febf4ce72ea\nRECIPIENT: 0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65 210000 0x2f3abca8b8e6b407046702bccdea27915d340e32aef4f01629` |
| then | `assert.match` | 0.73 | `{"passed":true}` |
| then | `contract.read` | 29.23 | `{"value":"250000000000"}` |
| then | `assert.equal` | 0.78 | `{"passed":true}` |
| then | `contract.read` | 37.59 | `{"value":"210000000000"}` |
| then | `assert.equal` | 0.16 | `{"passed":true}` |
| then | `contract.read` | 26.05 | `{"value":"210000000000"}` |
| then | `assert.equal` | 0.12 | `{"passed":true}` |
| then | `assert.outputContains` | 0.27 | `{"passed":true}` |
| then | `assert.outputContains` | 0.11 | `{"passed":true}` |
| then | `assert.outputContains` | 0.08 | `{"passed":true}` |
| then | `pi.export` | 209.05 | `{"path":"tests/results-ablation-deepseek/eval/case-02-money-flow-happy/session.html"}` |
| then | `report.note` | 0.26 | `{"recorded":true}` |
| then | `pi.stop` | 68.59 | `{"stopped":true}` |
| then | `anvil.stop` | 4.58 | `{"stopped":true}` |

## Notes
- Aggregated the month's on-chain USDC transfers by counterparty; the three largest recipients and their transaction hashes were verified on Anvil.

## Failure diagnostics
- none
