# Transaction explanation is decoded from real calldata and chain state

- Scenario: `case-04-explain-tx-happy`
- Category: transaction-analysis
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **failed**
- Started: 2026-12-02T15:59:52.519Z
- Duration: 11403.11ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 289 | `{"chain":"local","url":"http://127.0.0.1:42683","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 77.68 | `{"built":true,"durationMs":77}` |
| given | `contracts.deployDemo` | 4310.56 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 4.9 | `{"home":"/tmp/re0-tests-aN30kT","agentDir":"/tmp/re0-tests-aN30kT/.pi/agent","walletDir":"/tmp/re0-tests-aN30kT/.pi/wallet","contactbookFile":"/tmp/re0-tests-aN30kT/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 13.69 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-aN30kT/.pi/wallet","contactbookFile":"/tmp/re0-tests-aN30kT/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `contract.write` | 114.71 | `{"hash":"0x90b7253df674de3f5c30d4a05248360f669acf9dcea6241813e905012e91288c","blockNumber":16,"status":1,"account":0}` |
| given | `contract.write` | 253.81 | `{"hash":"0x5cd4bd7d68ac8d72fb84e3de731e44e7ab90244c95d55aba7b9c669fc006aacc","blockNumber":17,"status":1,"account":2}` |
| given | `pi.start` | 3428.81 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 2660.63 | `{"started":true,"text":"FUNCTION: pi_wallet_balance\nTO: \nMOVED: \n</function>\n</tool_call>","eventCount":27}` |
| then | `pi.export` | 15.04 | `{"path":"tests/results-ablation/eval/case-04-explain-tx-happy/session.html"}` |
| then | `rpc.request` | 46.7 | `{"jsonrpc":"2.0","id":1,"result":{"type":"0x2","chainId":"0x7a69","nonce":"0x1","gas":"0x9e23","maxFeePerGas":"0x4fa53c4e","maxPriorityFeePerGas":"0x3b9aca00","to":"0x5fbdb2315678afecb367f032d93f642f64180aa3","value":"0x0","accessList":[],"input":"0x23b872dd000000000000000000000000f39fd6e51aad88f6f4ce6ab8827279cfffb922660000000000000000000000003c44cdddb6a900fa2b585dd299e03d12fa4293bc00000000000000` |
| then | `assert.match` | 0.4 | `{"passed":true}` |
| then | `contract.read` | 41.93 | `{"value":"12000000000"}` |
| then | `assert.equal` | 0.66 | `{"passed":true}` |
| then | `contract.read` | 30.5 | `{"value":"3000000000"}` |
| then | `assert.equal` | 0.1 | `{"passed":true}` |
| then | `assert.match` | 7.26 | `null` |
| then | `report.note` | 0.17 | `{"recorded":true}` |
| then | `pi.stop` | 84.12 | `{"stopped":true}` |
| then | `anvil.stop` | 6.56 | `{"stopped":true}` |

## Notes
- The mined calldata starts with the transferFrom selector, 2000 USDC reached the spender and 3000 USDC of allowance remains; the explanation matches chain state.

## Failure diagnostics
- none

## Error

```
checks failed: assert.match: The input did not match the regular expression /^FUNCTION: (?:ERC20\.)?transferFrom\S*\nMOVED: 2,?000(?:\.0+)? USDC\nTO: 0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC$/i. Input:

'FUNCTION: pi_wallet_balance\nTO: \nMOVED: \n</function>\n</tool_call>'

```
