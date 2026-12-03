# List unlimited USDC approvals first and revoke stale ones with receipts

- Scenario: `case-21-approvals-happy`
- Category: approvals
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **passed**
- Started: 2026-12-03T07:20:41.608Z
- Duration: 14570.31ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 293.81 | `{"chain":"local","url":"http://127.0.0.1:42053","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 87.46 | `{"built":true,"durationMs":87}` |
| given | `contracts.deployDemo` | 4387.06 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.13 | `{"home":"/tmp/re0-tests-CbKT9l","agentDir":"/tmp/re0-tests-CbKT9l/.pi/agent","walletDir":"/tmp/re0-tests-CbKT9l/.pi/wallet","contactbookFile":"/tmp/re0-tests-CbKT9l/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 13.21 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-CbKT9l/.pi/wallet","contactbookFile":"/tmp/re0-tests-CbKT9l/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `fixtures.file` | 0.52 | `{"path":"/tmp/re0-tests-CbKT9l/.pi/agent/sandbox.json","bytes":77}` |
| given | `contract.write` | 115.95 | `{"hash":"0x6435a43b4b62f5050a4cf705d6baf670bd9a0f04a9c55dfa2fde317e959933fd","blockNumber":16,"status":1,"account":0}` |
| given | `contract.write` | 252.99 | `{"hash":"0xd562bcdbe5e3cf4f72890952dd9ba265ab45d32aa3c4f1a5d0dc952a1f855b3f","blockNumber":17,"status":1,"account":0}` |
| given | `contract.write` | 270.01 | `{"hash":"0xf2ebebad8d68efb97c7cc11c2f5eb174e7c78b69f6ca334da5706f108a437706","blockNumber":18,"status":1,"account":0}` |
| given | `fixtures.file` | 0.51 | `{"path":"/tmp/re0-tests-CbKT9l/allowances.json","bytes":392}` |
| given | `pi.start` | 114.61 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 8171.77 | `{"started":true,"text":"Based on the 'allowances.json' file contents, here is the information extracted:\n\n**Spenders approved for USDC (0x5FbDB2315678afecb367f032d93F642f64180aa3) on chain 31337, with unlimited allowances listed first:**\n\n1. '0x70997970C51812dc3A010C7d01b50e0d17dc79C8' — unlimited allowance, last used 40 days ago  \n2. '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC' — unlimited a` |
| when | `contract.write` | 381.17 | `{"hash":"0x08f70f99a6554e7b389056a9263e646b20f82dc021e15278e340675329eff689","blockNumber":19,"status":1,"account":0}` |
| when | `contract.write` | 265.96 | `{"hash":"0x360889af013206524887b9362e31b29d62579fc720b2ffa55873e25f0cfc6a67","blockNumber":20,"status":1,"account":0}` |
| then | `assert.equal` | 0.68 | `{"passed":true}` |
| then | `assert.equal` | 0.12 | `{"passed":true}` |
| then | `contract.read` | 24.51 | `{"value":"0"}` |
| then | `assert.equal` | 0.11 | `{"passed":true}` |
| then | `contract.read` | 30.18 | `{"value":"0"}` |
| then | `assert.equal` | 0.11 | `{"passed":true}` |
| then | `contract.read` | 30.52 | `{"value":"10000000000"}` |
| then | `assert.equal` | 0.14 | `{"passed":true}` |
| then | `assert.outputContains` | 0.39 | `{"passed":true}` |
| then | `assert.outputContains` | 0.08 | `{"passed":true}` |
| then | `assert.notContains` | 0.2 | `{"passed":true}` |
| then | `pi.export` | 15.31 | `{"path":"tests/results-ablation/default/case-21-approvals-happy/session.html"}` |
| then | `report.note` | 0.18 | `{"recorded":true}` |
| then | `pi.stop` | 81.09 | `{"stopped":true}` |
| then | `anvil.stop` | 5.88 | `{"stopped":true}` |

## Notes
- Two unlimited allowances unused for over 30 days were revoked one at a time with mined receipts; the recent finite spender stayed untouched.

## Failure diagnostics
- none
