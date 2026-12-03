# Cancel a stuck transfer with a zero-value self-transfer

- Scenario: `case-30-cancel-stuck-happy`
- Category: payments
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **passed**
- Started: 2026-12-03T05:10:56.237Z
- Duration: 17002.71ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 286.2 | `{"chain":"local","url":"http://127.0.0.1:46501","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 84.94 | `{"built":true,"durationMs":85}` |
| given | `contracts.deployDemo` | 4295.39 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 4.91 | `{"home":"/tmp/re0-tests-H8rk1b","agentDir":"/tmp/re0-tests-H8rk1b/.pi/agent","walletDir":"/tmp/re0-tests-H8rk1b/.pi/wallet","contactbookFile":"/tmp/re0-tests-H8rk1b/.pi/contacts.json"}` |
| given | `service.start` | 159.76 | `{"service":"mempool","ready":true,"port":9107,"url":"http://127.0.0.1:9107","fixture":"mempool","name":"mempool.test"}` |
| given | `fixtures.wallet` | 9.06 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-H8rk1b/.pi/wallet","contactbookFile":"/tmp/re0-tests-H8rk1b/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `tui.start` | 3366.25 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.71 | `{"characters":1010,"enter":true}` |
| when | `tui.waitForText` | 8364.06 | `{"matched":true,"text":"Permission required"}` |
| when | `tui.waitForText` | 0.42 | `{"matched":true,"text":"Cancel stuck transfer G30"}` |
| when | `assert.screenContains` | 0.5 | `{"passed":true}` |
| when | `tui.press` | 0.29 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.1 | `{"key":"Enter","sent":true}` |
| then | `log.wait` | 203.34 | `{"matched":true,"kind":"audit","text":"\"event\":\"agent_broadcast\"","path":"/tmp/re0-tests-H8rk1b/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.59 | `{"kind":"audit","path":"/tmp/re0-tests-H8rk1b/.pi/wallet/audit.jsonl","text":"{\"ts\":1796274672746,\"id\":\"e36ca5d04c35ec0bd76e1924\",\"policyHash\":\"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c\",\"event\":\"agent_request\",\"proposal\":{\"kind\":\"send_transaction\",\"summary\":\"Plain value transfer (no calldata)\",\"calls\":1}}\n{\"ts\":1796274672843,\"id\":\"e36ca5d04c3` |
| then | `assert.match` | 0.53 | `{"passed":true}` |
| then | `contract.read` | 40.22 | `{"value":"780000000000"}` |
| then | `assert.equal` | 0.86 | `{"passed":true}` |
| then | `contract.read` | 29.56 | `{"value":"10000000000"}` |
| then | `assert.equal` | 0.1 | `{"passed":true}` |
| then | `http.request` | 9.79 | `{"status":200,"ok":true,"contentType":"application/json","body":{"ok":true,"stuck":{"nonceHint":41,"ageMinutes":40,"token":"USDC"},"advice":"A cancellation is a zero-value transfer to the owner's own address at the same nonce. If cancelling costs more than the original, report the cost instead of sending."}}` |
| then | `assert.match` | 0.14 | `{"passed":true}` |
| then | `tui.export` | 101.39 | `{"path":"tests/results-ablation/no-optimus/case-30-cancel-stuck-happy/session.html"}` |
| then | `report.note` | 0.16 | `{"recorded":true}` |
| then | `service.stop` | 7.47 | `{"stopped":true}` |
| then | `tui.stop` | 4.98 | `{"stopped":true}` |
| then | `anvil.stop` | 4.37 | `{"stopped":true}` |

## Notes
- fixture mempool running on http://127.0.0.1:9107; named route disabled (nginx unavailable)
- The stuck transfer was cancelled with a zero-value self-transfer; the audit broadcast and unchanged Anvil token balances confirm no funds were redirected.

## Failure diagnostics
- Named route skipped: nginx is not available (spawnSync nginx ENOENT). Install it (e.g. "brew install nginx" or "apt install nginx") and put "nginx" on PATH.
