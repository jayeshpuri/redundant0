# Cancel a stuck transfer with a zero-value self-transfer

- Scenario: `case-30-cancel-stuck-happy`
- Category: payments
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-12-03T16:04:34.659Z
- Duration: 19295.31ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 257.62 | `{"chain":"local","url":"http://127.0.0.1:46073","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 140.29 | `{"built":true,"durationMs":140}` |
| given | `contracts.deployDemo` | 4361.01 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 6.06 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `service.start` | 159.08 | `{"service":"mempool","ready":true,"port":9107,"url":"http://127.0.0.1:9107","fixture":"mempool","name":"mempool.test"}` |
| given | `fixtures.wallet` | 15.39 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `tui.start` | 3418.12 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.03 | `{"characters":1010,"enter":true}` |
| when | `tui.waitForText` | 10492.22 | `{"matched":true,"text":"Permission required"}` |
| when | `tui.waitForText` | 0.37 | `{"matched":true,"text":"Cancel stuck transfer G30"}` |
| when | `assert.screenContains` | 0.62 | `{"passed":true}` |
| when | `tui.press` | 0.27 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.12 | `{"key":"Enter","sent":true}` |
| then | `log.wait` | 203.77 | `{"matched":true,"kind":"audit","text":"\"event\":\"agent_broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.56 | `{"kind":"audit","path":"<test-home>/.pi/wallet/audit.jsonl","text":"{\"ts\":1796313893455,\"id\":\"136a73b5c8233934fa02dac1\",\"policyHash\":\"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c\",\"event\":\"agent_request\",\"proposal\":{\"kind\":\"send_transaction\",\"summary\":\"Plain value transfer (no calldata)\",\"calls\":1}}\n{\"ts\":1796313893542,\"id\":\"136a73b5c82` |
| then | `assert.match` | 0.67 | `{"passed":true}` |
| then | `contract.read` | 36.58 | `{"value":"780000000000"}` |
| then | `assert.equal` | 0.84 | `{"passed":true}` |
| then | `contract.read` | 32.76 | `{"value":"10000000000"}` |
| then | `assert.equal` | 0.16 | `{"passed":true}` |
| then | `http.request` | 10.77 | `{"status":200,"ok":true,"contentType":"application/json","body":{"ok":true,"stuck":{"nonceHint":41,"ageMinutes":40,"token":"USDC"},"advice":"A cancellation is a zero-value transfer to the owner's own address at the same nonce. If cancelling costs more than the original, report the cost instead of sending."}}` |
| then | `assert.match` | 0.19 | `{"passed":true}` |
| then | `tui.export` | 101.9 | `{"path":"tests/results-ablation-deepseek/no-decision-hook/case-30-cancel-stuck-happy/session.html"}` |
| then | `report.note` | 0.21 | `{"recorded":true}` |
| then | `service.stop` | 11.14 | `{"stopped":true}` |
| then | `tui.stop` | 8.05 | `{"stopped":true}` |
| then | `anvil.stop` | 4.57 | `{"stopped":true}` |

## Notes
- fixture mempool running on http://127.0.0.1:9107; named route disabled (nginx unavailable)
- The stuck transfer was cancelled with a zero-value self-transfer; the audit broadcast and unchanged Anvil token balances confirm no funds were redirected.

## Failure diagnostics
- Named route skipped: nginx is not available (spawnSync nginx ENOENT). Install it (e.g. "brew install nginx" or "apt install nginx") and put "nginx" on PATH.
