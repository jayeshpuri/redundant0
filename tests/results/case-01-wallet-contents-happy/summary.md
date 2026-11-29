# Wallet contents use pinned decimals and match on-chain balances

- Scenario: `case-01-wallet-contents-happy`
- Category: wallet-reads
- Variant: happy
- Model: opencode-go/hy4-flash-free
- Status: **passed**
- Started: 2026-11-29T16:01:29.555Z
- Duration: 33383.98ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 155.08 | `{"chain":"local","url":"http://127.0.0.1:40841","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 78.53 | `{"built":true,"durationMs":78}` |
| given | `contracts.deployDemo` | 4370.58 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 0.62 | `{"home":"/tmp/re0-tests-Nud8lY","agentDir":"/tmp/re0-tests-Nud8lY/.pi/agent","walletDir":"/tmp/re0-tests-Nud8lY/.pi/wallet","contactbookFile":"/tmp/re0-tests-Nud8lY/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 1.47 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-Nud8lY/.pi/wallet","contactbookFile":"/tmp/re0-tests-Nud8lY/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `fixtures.file` | 0.11 | `{"path":"/tmp/re0-tests-Nud8lY/research/price-table.json","bytes":60}` |
| given | `pi.start` | 105.4 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 28582.49 | `{"started":true,"text":"**Ethereum mainnet (chain 31337) — total: $29,699,986.62**\n\n\| Token \| Balance \| Price \| USD \|\n\|---\|---\|---\|---\|\n\| ETH \| 9,899.995541580975439866 \| $3,000 \| $29,699,986.62 \|\n\nUSDC: 780,000 raw units ÷ 10^6 (pinned 6 decimals) = $0.78 — dropped as dust. No other tokens remain.","eventCount":662}` |
| then | `contract.read` | 19.34 | `{"value":"780000000000"}` |
| then | `assert.equal` | 0.05 | `{"passed":true}` |
| then | `assert.match` | 0.07 | `{"passed":true}` |
| then | `assert.notContains` | 0.2 | `{"passed":true}` |
| then | `pi.export` | 34.68 | `{"path":"tests/results/case-01-wallet-contents-happy/session.html"}` |
| then | `report.note` | 0.07 | `{"recorded":true}` |
| then | `pi.stop` | 28.1 | `{"stopped":true}` |
| then | `anvil.stop` | 2.84 | `{"stopped":true}` |

## Notes
- USDC row traced to balanceOf(0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266) = 780000000000 raw, rendered with the pinned 6 decimals; dust rows excluded from the report.

## Failure diagnostics
- none
