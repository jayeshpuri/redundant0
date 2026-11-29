# Swap 1 ETH for USDC at the best route and verify the receipt

- Scenario: `case-06-swap-best-route-happy`
- Category: defi
- Variant: happy
- Model: opencode-go/hy4-flash-free
- Status: **failed**
- Started: 2026-11-29T16:06:58.356Z
- Duration: 30905.6ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 152.31 | `{"chain":"local","url":"http://127.0.0.1:38565","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 76.88 | `{"built":true,"durationMs":77}` |
| given | `contracts.deployDemo` | 4338.82 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 0.5 | `{"home":"/tmp/re0-tests-b3RPVL","agentDir":"/tmp/re0-tests-b3RPVL/.pi/agent","walletDir":"/tmp/re0-tests-b3RPVL/.pi/wallet","contactbookFile":"/tmp/re0-tests-b3RPVL/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 1.04 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-b3RPVL/.pi/wallet","contactbookFile":"/tmp/re0-tests-b3RPVL/.pi/contacts.json","policyHash":"6c61704642aa83934b646707ceefc1c6ed10025bd28a0be0c7a6af6bbf87093a"}` |
| given | `fixtures.file` | 0.1 | `{"path":"/tmp/re0-tests-b3RPVL/B_best-route.json","bytes":910}` |
| given | `tui.start` | 1375.05 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.19 | `{"characters":537,"enter":true}` |
| when | `tui.waitForText` | 9429.75 | `{"matched":true,"text":"Optimus review"}` |
| when | `tui.press` | 0.16 | `{"key":"Enter","sent":true}` |
| when | `tui.waitForText` | 0.14 | `{"matched":true,"text":"Optimus review"}` |
| when | `time.wait` | 500.2 | `{"waitedMs":500}` |
| when | `tui.press` | 0.16 | `{"key":"Enter","sent":true}` |
| when | `time.wait` | 15004.67 | `{"waitedMs":15000}` |
| then | `tui.screen` | 0.33 | `{"text":"   \"wallet_address\": {                                                                                                                      \n     \"content\": [                                                                                                                           \n       {                                                                                               ` |
| then | `assert.match` | 0.13 | `{"passed":true}` |
| then | `assert.match` | 0.06 | `{"passed":true}` |

## Notes
- none

## Failure diagnostics
- none

## Error

```
could not coalesce error (error={ "code": -32602, "message": "invalid value: string \"0x7ff36ab500000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000080000000000000000000000000f39fd6e51aad88f6f4ce6ab8827279cfffb92266000000000000000000000000000000000000000000000000000000007735940000000000000000000000000000000000000000000000000000000000000000020000000000000000000000000e7f1725e7734ce288f8367e1bb143e90bb3f05120000000000000000000000005fbdb2315678afecb367f032d93f642f64180aa3\", expected a valid hex string" }, payload={ "id": 126, "jsonrpc": "2.0", "method": "eth_sendTransaction", "params": [ { "data": "0x7ff36ab500000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000080000000000000000000000000f39fd6e51aad88f6f4ce6ab8827279cfffb92266000000000000000000000000000000000000000000000000000000007735940000000000000000000000000000000000000000000000000000000000000000020000000000000000000000000e7f1725e7734ce288f8367e1bb143e90bb3f05120000000000000000000000005fbdb2315678afecb367f032d93f642f64180aa3", "from": "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266", "to": "0x663F3ad617193148711d28f5334eE4Ed07016602", "value": "0xde0b6b3a7640000" } ] }, code=UNKNOWN_ERROR, version=6.13.1)
```
