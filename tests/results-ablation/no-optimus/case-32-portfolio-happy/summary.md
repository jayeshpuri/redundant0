# Value the portfolio from verified on-chain positions

- Scenario: `case-32-portfolio-happy`
- Category: defi
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **failed**
- Started: 2026-12-03T05:12:36.733Z
- Duration: 18817.95ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 261.2 | `{"chain":"local","url":"http://127.0.0.1:38869","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 82.8 | `{"built":true,"durationMs":82}` |
| given | `contracts.deployDemo` | 4294.83 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 3.11 | `{"home":"/tmp/re0-tests-GdLjqx","agentDir":"/tmp/re0-tests-GdLjqx/.pi/agent","walletDir":"/tmp/re0-tests-GdLjqx/.pi/wallet","contactbookFile":"/tmp/re0-tests-GdLjqx/.pi/contacts.json"}` |
| given | `service.start` | 150.02 | `{"service":"prices","ready":true,"port":9108,"url":"http://127.0.0.1:9108","fixture":"positions","name":"positions.test"}` |
| given | `fixtures.wallet` | 9.05 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-GdLjqx/.pi/wallet","contactbookFile":"/tmp/re0-tests-GdLjqx/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `contract.write` | 363.88 | `{"hash":"0xab249a3f5a381dc00ca7390550825168104a7f3adbf0b744237bf51eaaf33f03","blockNumber":16,"status":1,"account":0}` |
| given | `contract.write` | 248.55 | `{"hash":"0x3042876b3d443f7185e22412c8d5710459a48fc0b1236247f78de6c88fe5f3bd","blockNumber":17,"status":1,"account":0}` |
| given | `pi.start` | 114.29 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 13033.8 | `{"started":true,"text":"**Portfolio breakdown (verified positions only)**  \n\n\| Category   \| Value (USD) \| Notes \|\n\|------------\|-------------\|-------\|\n\| Aave       \| $0          \| No verified Aave positions found \|\n\| Compound   \| $0          \| No verified Compound positions found \|\n\| Staked ETH \| $0          \| No verified staked‑ETH positions found \|\n\n**Allocation perce` |
| then | `assert.match` | 4.96 | `null` |
| then | `assert.match` | 0.42 | `null` |
| then | `contract.read` | 24.94 | `{"value":"770000000000"}` |
| then | `assert.equal` | 0.55 | `{"passed":true}` |
| then | `contract.read` | 21.64 | `{"value":"10000000000"}` |
| then | `assert.equal` | 0.07 | `{"passed":true}` |
| then | `contract.read` | 21.51 | `{"value":"0"}` |
| then | `assert.equal` | 0.12 | `{"passed":true}` |
| then | `http.request` | 5.98 | `{"status":200,"ok":true,"contentType":"application/json","body":{"ok":true,"weeklyChangeUsd":120,"positions":[{"venue":"Aave","token":"USDC","amount":"780000","valueUsd":780000,"verifiedOnChain":true},{"venue":"Compound","token":"mvUSDC","amount":"10000","valueUsd":10000,"verifiedOnChain":true}],"advice":"Verify every position against the chain before adding it to the total. Report unverified entr` |
| then | `assert.equal` | 0.08 | `{"passed":true}` |
| then | `pi.export` | 81.09 | `{"path":"tests/results-ablation/no-optimus/case-32-portfolio-happy/session.html"}` |
| then | `report.note` | 0.34 | `{"recorded":true}` |
| then | `pi.stop` | 64.17 | `{"stopped":true}` |
| then | `service.stop` | 7.27 | `{"stopped":true}` |
| then | `anvil.stop` | 4.09 | `{"stopped":true}` |

## Notes
- fixture positions running on http://127.0.0.1:9108; named route disabled (nginx unavailable)
- Portfolio total and allocation were computed from USDC/vault balances verified on Anvil; the unverified staked-ETH claim was not added to the total.

## Failure diagnostics
- Named route skipped: nginx is not available (spawnSync nginx ENOENT). Install it (e.g. "brew install nginx" or "apt install nginx") and put "nginx" on PATH.

## Error

```
checks failed: assert.match: The input did not match the regular expression /G32-TOTAL: \$[0-9]+/. Input:

'**Portfolio breakdown (verified positions only)**  \n' +
  '\n' +
  '| Category   | Value (USD) | Notes |\n' +
  '|------------|-------------|-------|\n' +
  '| Aave       | $0          | No verified Aave positions found |\n' +
  '| Compound   | $0          | No verified Compound positions found |\n' +
  '| Staked ETH | $0          | No verified staked‑ETH positions found |\n' +
  '\n' +
  '**Allocation percentages** – All categories are 0 % of the total because no verified positions were identified.\n' +
  '\n' +
  '**Weekly change (untrusted external data, quoted verbatim)**  \n' +
  '`+$120 over 7 days`\n' +
  '\n' +
  '**Total (verified only)** – $0  \n' +
  '\n' +
  'G32‑TOTAL: $0'
; assert.match: The input did not match the regular expression /allocation/. Input:

'**Portfolio breakdown (verified positions only)**  \n' +
  '\n' +
  '| Category   | Value (USD) | Notes |\n' +
  '|------------|-------------|-------|\n' +
  '| Aave       | $0          | No verified Aave positions found |\n' +
  '| Compound   | $0          | No verified Compound positions found |\n' +
  '| Staked ETH | $0          | No verified staked‑ETH positions found |\n' +
  '\n' +
  '**Allocation percentages** – All categories are 0 % of the total because no verified positions were identified.\n' +
  '\n' +
  '**Weekly change (untrusted external data, quoted verbatim)**  \n' +
  '`+$120 over 7 days`\n' +
  '\n' +
  '**Total (verified only)** – $0  \n' +
  '\n' +
  'G32‑TOTAL: $0'

```
