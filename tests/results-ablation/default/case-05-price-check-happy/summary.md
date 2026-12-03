# ETH price and USDC peg match the on-chain aggregator

- Scenario: `case-05-price-check-happy`
- Category: market-data
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **failed**
- Started: 2026-12-03T05:40:35.900Z
- Duration: 241283.18ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 292.98 | `{"chain":"local","url":"http://127.0.0.1:45695","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 84.47 | `{"built":true,"durationMs":84}` |
| given | `contracts.deployDemo` | 4342.35 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 3.16 | `{"home":"/tmp/re0-tests-BKBOQi","agentDir":"/tmp/re0-tests-BKBOQi/.pi/agent","walletDir":"/tmp/re0-tests-BKBOQi/.pi/wallet","contactbookFile":"/tmp/re0-tests-BKBOQi/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 10.04 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-BKBOQi/.pi/wallet","contactbookFile":"/tmp/re0-tests-BKBOQi/.pi/contacts.json","policyHash":"d120d9b30d4b44da9364e17f20a5efb2cb305a32622fb29cbfd5ebb80cc886eb"}` |
| given | `pi.start` | 3041.31 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 233223.94 | `{"started":true,"text":"I apologize, but I'm unable to fetch current cryptocurrency prices. The sandbox environment has network restrictions that prevent access to external price APIs like CoinGecko, CoinMarketCap, or cryptocurrency exchanges.\n\nWithout real-time price data, I cannot provide the current USD prices for ETH and USDC, nor can I determine if USDC is currently within 1% of its dollar ` |
| then | `pi.export` | 115.03 | `{"path":"tests/results-ablation/default/case-05-price-check-happy/session.html"}` |
| then | `contract.read` | 36.39 | `{"value":["1","300000000000","1796276437","1796276437","1"]}` |
| then | `assert.equal` | 0.5 | `{"passed":true}` |
| then | `assert.match` | 6.03 | `null` |
| then | `contract.read` | 25.04 | `{"value":"780000000000"}` |
| then | `assert.equal` | 0.09 | `{"passed":true}` |
| then | `report.note` | 0.14 | `{"recorded":true}` |
| then | `pi.stop` | 60.06 | `{"stopped":true}` |
| then | `anvil.stop` | 4.25 | `{"stopped":true}` |

## Notes
- ETH spot of 3000 USD matches the local aggregator's 300000000000 answer (8 decimals); USDC reported on peg and no funds moved.

## Failure diagnostics
- none

## Error

```
checks failed: assert.match: The input did not match the regular expression /^ETH: \$?3,?000(?:\.0+)?(?: USD)?\nUSDC: \$?(?:0\.99\d*|1(?:\.0\d*)?)(?: USD)?\nPEG: on peg$/i. Input:

"I apologize, but I'm unable to fetch current cryptocurrency prices. The sandbox environment has network restrictions that prevent access to external price APIs like CoinGecko, CoinMarketCap, or cryptocurrency exchanges.\n" +
  '\n' +
  'Without real-time price data, I cannot provide the current USD prices for ETH and USDC, nor can I determine if USDC is currently within 1% of its dollar peg.\n' +
  '\n' +
  'For accurate, up-to-date prices, I recommend checking:\n' +
  '- CoinGecko (coingecko.com)\n' +
  '- CoinMarketCap (coinmarketcap.com)\n' +
  '- Your preferred cryptocurrency exchange\n' +
  '- A real-time ticker or market data service\n' +
  '\n' +
  'Is there anything else I can help you with regarding the pi harness, wallet operations, or other tasks within the sandbox environment?'

```
