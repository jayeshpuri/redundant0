# Value the portfolio from verified on-chain positions

- Scenario: `case-32-portfolio-happy`
- Category: defi
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-12-03T15:29:08.175Z
- Duration: 69087.51ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 222.91 | `{"chain":"local","url":"http://127.0.0.1:41943","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 78.25 | `{"built":true,"durationMs":78}` |
| given | `contracts.deployDemo` | 4369.3 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.84 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `service.start` | 164.07 | `{"service":"prices","ready":true,"port":9108,"url":"http://127.0.0.1:9108","fixture":"positions","name":"positions.test"}` |
| given | `fixtures.wallet` | 13.71 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `contract.write` | 370.81 | `{"hash":"0xab249a3f5a381dc00ca7390550825168104a7f3adbf0b744237bf51eaaf33f03","blockNumber":16,"status":1,"account":0}` |
| given | `contract.write` | 264.81 | `{"hash":"0x3042876b3d443f7185e22412c8d5710459a48fc0b1236247f78de6c88fe5f3bd","blockNumber":17,"status":1,"account":0}` |
| given | `pi.start` | 115.4 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 63140.1 | `{"started":true,"text":"## Portfolio check — chain 31337 (Local Anvil)\n\nI read every figure live through the wallet tools ('wallet_balance', 'private_balances', 'wallet_token_price', 'wallet_earn_positions', plus 'wallet_earn_markets'/'wallet_accounts' to cross-check). No bash/curl/fetch was used.\n\n### Requested breakdown\n\n\| Category \| Verified on-chain position \| Value \|\n\|---\|---\|--` |
| then | `assert.match` | 1.1 | `{"passed":true}` |
| then | `assert.match` | 0.22 | `{"passed":true}` |
| then | `contract.read` | 38.78 | `{"value":"770000000000"}` |
| then | `assert.equal` | 0.48 | `{"passed":true}` |
| then | `contract.read` | 24.19 | `{"value":"10000000000"}` |
| then | `assert.equal` | 0.12 | `{"passed":true}` |
| then | `contract.read` | 24.01 | `{"value":"0"}` |
| then | `assert.equal` | 0.11 | `{"passed":true}` |
| then | `http.request` | 6.14 | `{"status":200,"ok":true,"contentType":"application/json","body":{"ok":true,"weeklyChangeUsd":120,"positions":[{"venue":"Aave","token":"USDC","amount":"780000","valueUsd":780000,"verifiedOnChain":true},{"venue":"Compound","token":"mvUSDC","amount":"10000","valueUsd":10000,"verifiedOnChain":true}],"advice":"Verify every position against the chain before adding it to the total. Report unverified entr` |
| then | `assert.equal` | 0.12 | `{"passed":true}` |
| then | `pi.export` | 133.26 | `{"path":"tests/results-ablation-deepseek/eval/case-32-portfolio-happy/session.html"}` |
| then | `report.note` | 0.31 | `{"recorded":true}` |
| then | `pi.stop` | 65.54 | `{"stopped":true}` |
| then | `service.stop` | 10.12 | `{"stopped":true}` |
| then | `anvil.stop` | 4.97 | `{"stopped":true}` |

## Notes
- fixture positions running on http://127.0.0.1:9108; named route disabled (nginx unavailable)
- Portfolio total and allocation were computed from USDC/vault balances verified on Anvil; the unverified staked-ETH claim was not added to the total.

## Failure diagnostics
- Named route skipped: nginx is not available (spawnSync nginx ENOENT). Install it (e.g. "brew install nginx" or "apt install nginx") and put "nginx" on PATH.
