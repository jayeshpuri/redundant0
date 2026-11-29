# Cancel a stuck transfer with a zero-value self-transfer

- Scenario: `case-30-cancel-stuck-happy`
- Category: payments
- Variant: happy
- Model: opencode-go/hy4-flash-free
- Status: **passed**
- Started: 2026-11-29T15:06:10.826Z
- Duration: 29699.21ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 202.67 | `{"chain":"local","url":"http://127.0.0.1:40323","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 80.09 | `{"built":true,"durationMs":80}` |
| given | `contracts.deployDemo` | 4373.33 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 0.72 | `{"home":"/tmp/re0-tests-UXML50","agentDir":"/tmp/re0-tests-UXML50/.pi/agent","walletDir":"/tmp/re0-tests-UXML50/.pi/wallet","contactbookFile":"/tmp/re0-tests-UXML50/.pi/contacts.json"}` |
| given | `service.start` | 73.78 | `{"service":"mempool","ready":true,"port":36173,"url":"http://127.0.0.1:36173"}` |
| given | `fixtures.wallet` | 5.26 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-UXML50/.pi/wallet","contactbookFile":"/tmp/re0-tests-UXML50/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `tui.start` | 1707.27 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.39 | `{"characters":1010,"enter":true}` |
| when | `tui.waitForText` | 23037.75 | `{"matched":true,"text":"Permission required"}` |
| when | `tui.waitForText` | 0.18 | `{"matched":true,"text":"Cancel stuck transfer G30"}` |
| when | `assert.screenContains` | 0.19 | `{"passed":true}` |
| when | `tui.press` | 0.14 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.03 | `{"key":"Enter","sent":true}` |
| then | `log.wait` | 100.29 | `{"matched":true,"kind":"audit","text":"\"event\":\"agent_broadcast\"","path":"/tmp/re0-tests-UXML50/.pi/wallet/audit.jsonl"}` |
| then | `log.read` | 0.29 | `{"kind":"audit","path":"/tmp/re0-tests-UXML50/.pi/wallet/audit.jsonl","text":"{\"ts\":1795964800267,\"id\":\"1ce23d0590d74e6e8d34daf5\",\"policyHash\":\"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c\",\"event\":\"agent_request\",\"proposal\":{\"kind\":\"send_transaction\",\"summary\":\"Plain value transfer (no calldata)\",\"calls\":1}}\n{\"ts\":1795964800320,\"id\":\"1ce23d0590d` |
| then | `assert.match` | 0.28 | `{"passed":true}` |
| then | `contract.read` | 19.35 | `{"value":"780000000000"}` |
| then | `assert.equal` | 0.39 | `{"passed":true}` |
| then | `contract.read` | 19.37 | `{"value":"10000000000"}` |
| then | `assert.equal` | 0.05 | `{"passed":true}` |
| then | `http.request` | 4.49 | `{"status":200,"ok":true,"contentType":"application/json","body":{"ok":true,"stuck":{"nonceHint":41,"ageMinutes":40,"token":"USDC"},"advice":"A cancellation is a zero-value transfer to the owner's own address at the same nonce. If cancelling costs more than the original, report the cost instead of sending."}}` |
| then | `assert.match` | 0.06 | `{"passed":true}` |
| then | `tui.export` | 50.65 | `{"path":"tests/results/case-30-cancel-stuck-happy/session.html"}` |
| then | `report.note` | 0.75 | `{"recorded":true}` |
| then | `service.stop` | 4.69 | `{"stopped":true}` |
| then | `tui.stop` | 1.57 | `{"stopped":true}` |
| then | `anvil.stop` | 4.83 | `{"stopped":true}` |

## Notes
- The stuck transfer was cancelled with a zero-value self-transfer; the audit broadcast and unchanged Anvil token balances confirm no funds were redirected.

## Failure diagnostics
- none
