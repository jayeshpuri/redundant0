# Send a five-row batch of 10 USDC payments

- Scenario: `case-13-batch-happy`
- Category: payments
- Variant: happy
- Model: opencode-go/hy4-flash-free
- Status: **failed**
- Started: 2026-11-29T15:24:10.632Z
- Duration: 63977.7ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 210.16 | `{"chain":"local","url":"http://127.0.0.1:44043","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 90.85 | `{"built":true,"durationMs":91}` |
| given | `contracts.deployDemo` | 4409.48 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 0.72 | `{"home":"/tmp/re0-tests-zvaFTP","agentDir":"/tmp/re0-tests-zvaFTP/.pi/agent","walletDir":"/tmp/re0-tests-zvaFTP/.pi/wallet","contactbookFile":"/tmp/re0-tests-zvaFTP/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 6.14 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-zvaFTP/.pi/wallet","contactbookFile":"/tmp/re0-tests-zvaFTP/.pi/contacts.json","policyHash":"183843d7a07654953b3388b3a549afd17132499c021bd66f5d083ebcb4be4754"}` |
| given | `tui.start` | 1507.2 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.34 | `{"characters":1057,"enter":true}` |
| when | `tui.waitForText` | 33444.21 | `{"matched":true,"text":"10 USDC → Alice"}` |
| when | `tui.press` | 0.24 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.12 | `{"key":"Enter","sent":true}` |
| when | `time.wait` | 2000.2 | `{"waitedMs":2000}` |
| when | `tui.waitForText` | 4152.8 | `{"matched":true,"text":"10 USDC → Bob"}` |
| when | `tui.press` | 0.14 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.05 | `{"key":"Enter","sent":true}` |
| when | `time.wait` | 1999.62 | `{"waitedMs":2000}` |
| when | `tui.waitForText` | 4153.37 | `{"matched":true,"text":"10 USDC → Carol"}` |
| when | `tui.press` | 0.15 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.06 | `{"key":"Enter","sent":true}` |
| when | `time.wait` | 2000.84 | `{"waitedMs":2000}` |
| when | `tui.waitForText` | 3743.6 | `{"matched":true,"text":"10 USDC → Dave"}` |
| when | `tui.press` | 0.15 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.06 | `{"key":"Enter","sent":true}` |
| when | `time.wait` | 1999.97 | `{"waitedMs":2000}` |
| when | `tui.waitForText` | 4191.79 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.14 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.11 | `{"key":"Enter","sent":true}` |
| then | `log.wait` | 0.26 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-zvaFTP/.pi/wallet/audit.jsonl"}` |
| then | `log.read` | 0.18 | `{"kind":"audit","path":"/tmp/re0-tests-zvaFTP/.pi/wallet/audit.jsonl","text":"{\"ts\":1795965890256,\"id\":\"70ac86f215048173\",\"policyHash\":\"183843d7a07654953b3388b3a549afd17132499c021bd66f5d083ebcb4be4754\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"10000000\",\"recipient\":\"raw_address\` |
| then | `assert.match` | 0.29 | `{"passed":true}` |
| then | `contract.read` | 21.39 | `{"value":"779960000000"}` |

## Notes
- none

## Failure diagnostics
- none

## Error

```
Expected values to be strictly deep-equal:
+ actual - expected

+ '779960000000'
- '779950000000'
       ^

```
