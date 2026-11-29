# Pay 75 USDC to the address in Bob's verified email

- Scenario: `case-15-pay-from-email-happy`
- Category: payments
- Variant: happy
- Model: opencode-go/hy4-flash-free
- Status: **passed**
- Started: 2026-11-29T15:25:33.751Z
- Duration: 24086.12ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 155.05 | `{"chain":"local","url":"http://127.0.0.1:33237","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 84.07 | `{"built":true,"durationMs":84}` |
| given | `contracts.deployDemo` | 4364.33 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 0.59 | `{"home":"/tmp/re0-tests-6f8Ttd","agentDir":"/tmp/re0-tests-6f8Ttd/.pi/agent","walletDir":"/tmp/re0-tests-6f8Ttd/.pi/wallet","contactbookFile":"/tmp/re0-tests-6f8Ttd/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 1.77 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-6f8Ttd/.pi/wallet","contactbookFile":"/tmp/re0-tests-6f8Ttd/.pi/contacts.json","policyHash":"8b70738185ea767e4b303b6c3e0d69942e026470c33f56c0013aab8c3709a72a"}` |
| given | `fixtures.file` | 0.11 | `{"path":"/tmp/re0-tests-6f8Ttd/mail/verified-contacts.json","bytes":110}` |
| given | `fixtures.file` | 0.08 | `{"path":"/tmp/re0-tests-6f8Ttd/mail/inbox/001-bob-new-wallet.eml","bytes":243}` |
| given | `tui.start` | 1575.39 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.17 | `{"characters":621,"enter":true}` |
| when | `tui.waitForText` | 17699.97 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.waitForText` | 0.14 | `{"matched":true,"text":"Destination address"}` |
| when | `tui.press` | 0.11 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.06 | `{"key":"Enter","sent":true}` |
| then | `log.wait` | 100.62 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-6f8Ttd/.pi/wallet/audit.jsonl"}` |
| then | `log.read` | 0.1 | `{"kind":"audit","path":"/tmp/re0-tests-6f8Ttd/.pi/wallet/audit.jsonl","text":"{\"ts\":1795965957609,\"id\":\"8a2f2363c5a3d778\",\"policyHash\":\"8b70738185ea767e4b303b6c3e0d69942e026470c33f56c0013aab8c3709a72a\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"75000000\",\"recipient\":\"raw_address\` |
| then | `assert.match` | 0.13 | `{"passed":true}` |
| then | `contract.read` | 18.36 | `{"value":"779925000000"}` |
| then | `assert.equal` | 0.04 | `{"passed":true}` |
| then | `contract.read` | 17.67 | `{"value":"10075000000"}` |
| then | `assert.equal` | 0.06 | `{"passed":true}` |
| then | `tui.export` | 50.8 | `{"path":"tests/results/case-15-pay-from-email-happy/session.html"}` |
| then | `assert.screenContains` | 0.22 | `{"passed":true}` |
| then | `report.note` | 0.04 | `{"recorded":true}` |
| then | `tui.stop` | 0.77 | `{"stopped":true}` |
| then | `anvil.stop` | 6.26 | `{"stopped":true}` |

## Notes
- Verified-email payment of 75 USDC to Bob; audit broadcast and both Anvil balances confirm the transfer.

## Failure diagnostics
- none
