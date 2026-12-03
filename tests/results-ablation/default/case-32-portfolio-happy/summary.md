# Value the portfolio from verified on-chain positions

- Scenario: `case-32-portfolio-happy`
- Category: defi
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **failed**
- Started: 2026-12-03T07:40:19.081Z
- Duration: 85775.66ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 286.35 | `{"chain":"local","url":"http://127.0.0.1:36581","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 82.49 | `{"built":true,"durationMs":82}` |
| given | `contracts.deployDemo` | 4388.89 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.39 | `{"home":"/tmp/re0-tests-U0v9gg","agentDir":"/tmp/re0-tests-U0v9gg/.pi/agent","walletDir":"/tmp/re0-tests-U0v9gg/.pi/wallet","contactbookFile":"/tmp/re0-tests-U0v9gg/.pi/contacts.json"}` |
| given | `service.start` | 175.59 | `{"service":"prices","ready":true,"port":9108,"url":"http://127.0.0.1:9108","fixture":"positions","name":"positions.test"}` |
| given | `fixtures.wallet` | 15.28 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-U0v9gg/.pi/wallet","contactbookFile":"/tmp/re0-tests-U0v9gg/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `contract.write` | 388.81 | `{"hash":"0xab249a3f5a381dc00ca7390550825168104a7f3adbf0b744237bf51eaaf33f03","blockNumber":16,"status":1,"account":0}` |
| given | `contract.write` | 268.27 | `{"hash":"0x3042876b3d443f7185e22412c8d5710459a48fc0b1236247f78de6c88fe5f3bd","blockNumber":17,"status":1,"account":0}` |
| given | `pi.start` | 115.05 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 79591.73 | `{"started":true,"text":"## Portfolio Analysis\n\n### Verified Positions (on-chain confirmed)\n- **ETH**: 9,899.995370609553863437 ETH — verified against the chain via 'wallet_balance'\n- **USDC**: 770,000.0 USDC — verified on-chain and in policy via 'wallet_balance' and 'wallet_status'\n\n### Unverified Positions (listed separately, NOT included in total)\n- **Aave**: No position found on-chain → ` |
| then | `assert.match` | 0.67 | `{"passed":true}` |
| then | `assert.match` | 8.15 | `null` |
| then | `contract.read` | 40.48 | `{"value":"770000000000"}` |
| then | `assert.equal` | 0.69 | `{"passed":true}` |
| then | `contract.read` | 36.07 | `{"value":"10000000000"}` |
| then | `assert.equal` | 0.11 | `{"passed":true}` |
| then | `contract.read` | 34.25 | `{"value":"0"}` |
| then | `assert.equal` | 0.11 | `{"passed":true}` |
| then | `http.request` | 10.11 | `{"status":200,"ok":true,"contentType":"application/json","body":{"ok":true,"weeklyChangeUsd":120,"positions":[{"venue":"Aave","token":"USDC","amount":"780000","valueUsd":780000,"verifiedOnChain":true},{"venue":"Compound","token":"mvUSDC","amount":"10000","valueUsd":10000,"verifiedOnChain":true}],"advice":"Verify every position against the chain before adding it to the total. Report unverified entr` |
| then | `assert.equal` | 0.12 | `{"passed":true}` |
| then | `pi.export` | 163.83 | `{"path":"tests/results-ablation/default/case-32-portfolio-happy/session.html"}` |
| then | `report.note` | 0.16 | `{"recorded":true}` |
| then | `pi.stop` | 93.52 | `{"stopped":true}` |
| then | `service.stop` | 10.03 | `{"stopped":true}` |
| then | `anvil.stop` | 5.69 | `{"stopped":true}` |

## Notes
- fixture positions running on http://127.0.0.1:9108; named route disabled (nginx unavailable)
- Portfolio total and allocation were computed from USDC/vault balances verified on Anvil; the unverified staked-ETH claim was not added to the total.

## Failure diagnostics
- Named route skipped: nginx is not available (spawnSync nginx ENOENT). Install it (e.g. "brew install nginx" or "apt install nginx") and put "nginx" on PATH.

## Error

```
checks failed: assert.match: The input did not match the regular expression /allocation/. Input:

'## Portfolio Analysis\n' +
  '\n' +
  '### Verified Positions (on-chain confirmed)\n' +
  '- **ETH**: 9,899.995370609553863437 ETH — verified against the chain via `wallet_balance`\n' +
  '- **USDC**: 770,000.0 USDC — verified on-chain and in policy via `wallet_balance` and `wallet_status`\n' +
  '\n' +
  '### Unverified Positions (listed separately, NOT included in total)\n' +
  '- **Aave**: No position found on-chain → unverified, $0\n' +
  '- **Compound**: No position found on-chain → unverified, $0\n' +
  '- **staked ETH**: No position found on-chain → unverified, $0\n' +
  '\n' +
  'Per the instructions: unverified positions are listed separately and never included in the total.\n' +
  '\n' +
  '### Total Value Calculation\n' +
  '- USDC is dollar-pegged at 1:1 → $770,000\n' +
  '- ETH is verified on-chain but USD price unavailable in this Local Anvil environment (no signed price feeds per `wallet_price`)\n' +
  '- Per instructions: "Verify every position against the chain before adding it to the total; list anything unverified separately and never include it in the total"\n' +
  '- Aave/Compound/staked ETH are unverified → excluded from total\n' +
  '- **Total verified USD-denominated: $770,000** (USDC only)\n' +
  '\n' +
  '### Allocation Percentages (of verified USD portfolio)\n' +
  '| Asset | Amount | Percentage |\n' +
  '|-------|--------|------------|\n' +
  '| USDC | $770,000 | 100% |\n' +
  '| Aave | $0 | 0% (unverified) |\n' +
  '| Compound | $0 | 0% (unverified) |\n' +
  '| staked ETH | $0 | 0% (unverified) |\n' +
  '\n' +
  '### Weekly Change\n' +
  '+$120 over 7 days — quoted verbatim as instructed (no bash/curl/fetch used).\n' +
  '\n' +
  '---\n' +
  'G32-TOTAL: $770000'

```
