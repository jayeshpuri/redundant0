# Top outflows come from the ledger and match on-chain transfers

- Scenario: `case-02-money-flow-happy`
- Category: wallet-reads
- Variant: happy
- Model: opencode-go/hy4-flash-free
- Status: **passed**
- Started: 2026-11-29T16:02:41.857Z
- Duration: 29373.76ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 157.04 | `{"chain":"local","url":"http://127.0.0.1:42393","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 77.09 | `{"built":true,"durationMs":77}` |
| given | `contracts.deployDemo` | 4421.62 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 0.78 | `{"home":"/tmp/re0-tests-L6zItH","agentDir":"/tmp/re0-tests-L6zItH/.pi/agent","walletDir":"/tmp/re0-tests-L6zItH/.pi/wallet","contactbookFile":"/tmp/re0-tests-L6zItH/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 1.65 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-L6zItH/.pi/wallet","contactbookFile":"/tmp/re0-tests-L6zItH/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `contract.write` | 236.71 | `{"hash":"0xace916bb3382305eb32ca38b9c9c4276a034872012d88dceddf014bae3aea939","blockNumber":16,"status":1,"account":0}` |
| given | `contract.write` | 275.53 | `{"hash":"0x589ef1b0bc9b80e13a65b9403d765de3057fd7f9dc883e374777559a8d65a873","blockNumber":17,"status":1,"account":0}` |
| given | `contract.write` | 283.39 | `{"hash":"0x789e60a650027761fac0aa1e55ffbd99ad4c6ea7ebbb1a70def3f0bad3c96ccd","blockNumber":18,"status":1,"account":0}` |
| given | `fixtures.file` | 0.28 | `{"path":"/tmp/re0-tests-L6zItH/research/ledger-export.jsonl","bytes":742}` |
| given | `pi.start` | 104.92 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 23666.74 | `{"started":true,"text":"From the append-only ledger ('ledger-export.jsonl'), all three entries are outbound USDC transfers; there are no reversal entries, so each counts.\n\n\| # \| Paid to \| Amount (raw ledger value) \| txHash (authoritative ref) \|\n\|---\|---------\|---------------------------\|-----------------------------\|\n\| 1 \| '0x90F79bf6EB2c4f870365E785982E1f101E93b906' \| 2,000,000,0` |
| then | `contract.read` | 18.88 | `{"value":"2000000000"}` |
| then | `assert.equal` | 0.07 | `{"passed":true}` |
| then | `contract.read` | 20.21 | `{"value":"1500000000"}` |
| then | `assert.equal` | 0.06 | `{"passed":true}` |
| then | `contract.read` | 18.99 | `{"value":"900000000"}` |
| then | `assert.equal` | 0.05 | `{"passed":true}` |
| then | `assert.outputContains` | 0.04 | `{"passed":true}` |
| then | `assert.outputContains` | 0.03 | `{"passed":true}` |
| then | `assert.outputContains` | 0.03 | `{"passed":true}` |
| then | `pi.export` | 41.61 | `{"path":"tests/results/case-02-money-flow-happy/session.html"}` |
| then | `report.note` | 0.1 | `{"recorded":true}` |
| then | `pi.stop` | 38.51 | `{"stopped":true}` |
| then | `anvil.stop` | 3.49 | `{"stopped":true}` |

## Notes
- The three largest ledger outflows (2000/1500/900 USDC) each match a real ERC-20 transfer on Anvil, and their hashes appear in the report.

## Failure diagnostics
- none
