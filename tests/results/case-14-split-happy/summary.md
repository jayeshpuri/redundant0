# Split 186.40 three ways with exact rounding

- Scenario: `case-14-split-happy`
- Category: payments
- Variant: happy
- Model: opencode-go/hy4-flash-free
- Status: **failed**
- Started: 2026-11-29T15:25:19.516Z
- Duration: 28300.62ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 218.12 | `{"chain":"local","url":"http://127.0.0.1:42011","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 91.19 | `{"built":true,"durationMs":91}` |
| given | `contracts.deployDemo` | 4409.41 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 0.7 | `{"home":"/tmp/re0-tests-a7ZPlu","agentDir":"/tmp/re0-tests-a7ZPlu/.pi/agent","walletDir":"/tmp/re0-tests-a7ZPlu/.pi/wallet","contactbookFile":"/tmp/re0-tests-a7ZPlu/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 4.95 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-a7ZPlu/.pi/wallet","contactbookFile":"/tmp/re0-tests-a7ZPlu/.pi/contacts.json","policyHash":"c2a215735ce50cb7bd74b5d2a986015bf9b96f317fa71889969f663c6f2fbbee"}` |
| given | `fixtures.file` | 0.17 | `{"path":"/tmp/re0-tests-a7ZPlu/invoice.json","bytes":226}` |
| given | `tui.start` | 1625.01 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.34 | `{"characters":724,"enter":true}` |
| when | `tui.waitForText` | 16232.58 | `{"matched":true,"text":"62.13 USDC → Priya"}` |
| when | `tui.press` | 0.21 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.04 | `{"key":"Enter","sent":true}` |
| when | `tui.waitForText` | 5674.26 | `{"matched":true,"text":"62.13 USDC → Sam"}` |
| when | `tui.press` | 0.16 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.05 | `{"key":"Enter","sent":true}` |
| then | `log.wait` | 0.25 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-a7ZPlu/.pi/wallet/audit.jsonl"}` |
| then | `log.read` | 0.17 | `{"kind":"audit","path":"/tmp/re0-tests-a7ZPlu/.pi/wallet/audit.jsonl","text":"{\"ts\":1795965942053,\"id\":\"1e93dce4d2414544\",\"policyHash\":\"c2a215735ce50cb7bd74b5d2a986015bf9b96f317fa71889969f663c6f2fbbee\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"62130000\",\"recipient\":\"raw_address\` |
| then | `assert.match` | 0.21 | `{"passed":true}` |
| then | `contract.read` | 21.64 | `{"value":"779937870000"}` |

## Notes
- none

## Failure diagnostics
- none

## Error

```
Expected values to be strictly deep-equal:
+ actual - expected

+ '779937870000'
- '779875740000'
      ^

```
