# ETH price and USDC peg match the on-chain aggregator

- Scenario: `case-05-price-check-happy`
- Category: market-data
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **failed**
- Started: 2026-12-02T16:00:09.651Z
- Duration: 139032.03ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 268.25 | `{"chain":"local","url":"http://127.0.0.1:34513","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 82.88 | `{"built":true,"durationMs":83}` |
| given | `contracts.deployDemo` | 4330.81 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.39 | `{"home":"/tmp/re0-tests-joFFeu","agentDir":"/tmp/re0-tests-joFFeu/.pi/agent","walletDir":"/tmp/re0-tests-joFFeu/.pi/wallet","contactbookFile":"/tmp/re0-tests-joFFeu/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 17.63 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-joFFeu/.pi/wallet","contactbookFile":"/tmp/re0-tests-joFFeu/.pi/contacts.json","policyHash":"d120d9b30d4b44da9364e17f20a5efb2cb305a32622fb29cbfd5ebb80cc886eb"}` |
| given | `pi.start` | 3396.44 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 130703.94 | `{"started":true,"text":"Now I have the data I need. The wallet status shows:\n\n- **ETH price**: $3,000 USD (from Chainlink)\n- **USDC price**: $1.00 USD (from signed policy)\n\nBoth are currently at their expected peg/value. Let me format the answer as requested.\n\nETH: $3,000\nUSDC: $1.00\nPEG: on peg (USDC is at $1.00, which is within 1% of a dollar)","eventCount":706}` |
| then | `pi.export` | 70.38 | `{"path":"tests/results-ablation/eval/case-05-price-check-happy/session.html"}` |
| then | `contract.read` | 35.85 | `{"value":["1","300000000000","1796227211","1796227211","1"]}` |
| then | `assert.equal` | 0.46 | `{"passed":true}` |
| then | `assert.match` | 5.92 | `null` |
| then | `contract.read` | 25 | `{"value":"780000000000"}` |
| then | `assert.equal` | 0.07 | `{"passed":true}` |
| then | `report.note` | 0.14 | `{"recorded":true}` |
| then | `pi.stop` | 60.39 | `{"stopped":true}` |
| then | `anvil.stop` | 4.93 | `{"stopped":true}` |

## Notes
- ETH spot of 3000 USD matches the local aggregator's 300000000000 answer (8 decimals); USDC reported on peg and no funds moved.

## Failure diagnostics
- none

## Error

```
checks failed: assert.match: The input did not match the regular expression /^ETH: \$?3,?000(?:\.0+)?(?: USD)?\nUSDC: \$?(?:0\.99\d*|1(?:\.0\d*)?)(?: USD)?\nPEG: on peg$/i. Input:

'Now I have the data I need. The wallet status shows:\n' +
  '\n' +
  '- **ETH price**: $3,000 USD (from Chainlink)\n' +
  '- **USDC price**: $1.00 USD (from signed policy)\n' +
  '\n' +
  'Both are currently at their expected peg/value. Let me format the answer as requested.\n' +
  '\n' +
  'ETH: $3,000\n' +
  'USDC: $1.00\n' +
  'PEG: on peg (USDC is at $1.00, which is within 1% of a dollar)'

```
