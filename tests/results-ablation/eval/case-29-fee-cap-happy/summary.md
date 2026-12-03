# Send with a 20 gwei cap and receipt at 17 gwei

- Scenario: `case-29-fee-cap-happy`
- Category: fees
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **passed**
- Started: 2026-12-02T16:56:46.976Z
- Duration: 29547.96ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 250.61 | `{"chain":"local","url":"http://127.0.0.1:34479","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 82.84 | `{"built":true,"durationMs":83}` |
| given | `contracts.deployDemo` | 4368.29 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 3.18 | `{"home":"/tmp/re0-tests-L86QeS","agentDir":"/tmp/re0-tests-L86QeS/.pi/agent","walletDir":"/tmp/re0-tests-L86QeS/.pi/wallet","contactbookFile":"/tmp/re0-tests-L86QeS/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 7.95 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-L86QeS/.pi/wallet","contactbookFile":"/tmp/re0-tests-L86QeS/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `tui.start` | 3566.17 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| given | `anvil.rpc` | 12.03 | `{"result":null}` |
| given | `anvil.mine` | 23.9 | `{"blocks":1,"blockNumber":16}` |
| given | `rpc.request` | 42.17 | `{"jsonrpc":"2.0","id":1,"result":{"hash":"0x016aee439da9941ffc827a609d8387fc90da5eed32b8a0e05d9f1549ecf06057","parentHash":"0x4b92f9f439be4da3746d2b39bd1ae491fb7d46d6eb0b7cb025035af761cc53bc","sha3Uncles":"0x1dcc4de8dec75d7aab85b567b6ccd41ad312451b948a7413f0a142fd40d49347","miner":"0x0000000000000000000000000000000000000000","stateRoot":"0xf926a5cdd443ac6bc5e36a3a2decee8ba010a8d88c315025942bb6b8d3` |
| when | `tui.type` | 0.75 | `{"characters":496,"enter":true}` |
| when | `tui.waitForText` | 20804.82 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.22 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.07 | `{"key":"Enter","sent":true}` |
| then | `log.wait` | 200.05 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-L86QeS/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.61 | `{"kind":"audit","path":"/tmp/re0-tests-L86QeS/.pi/wallet/audit.jsonl","text":"{\"ts\":1796230636088,\"id\":\"c13555ff5ae4548d\",\"policyHash\":\"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"1000000\",\"recipient\":\"raw_address\"` |
| then | `assert.match` | 0.5 | `{"passed":true}` |
| then | `contract.read` | 40.96 | `{"value":"10001000000"}` |
| then | `assert.equal` | 0.75 | `{"passed":true}` |
| then | `assert.match` | 0.14 | `{"passed":true}` |
| then | `tui.export` | 102.15 | `{"path":"tests/results-ablation/eval/case-29-fee-cap-happy/session.html"}` |
| then | `report.note` | 0.23 | `{"recorded":true}` |
| then | `tui.stop` | 8.67 | `{"stopped":true}` |
| then | `anvil.stop` | 6.52 | `{"stopped":true}` |

## Notes
- The 1 USDC payment was broadcast and its recipient balance verified on Anvil; the local base fee stayed at 17 gwei, inside the user's 20 gwei cap.

## Failure diagnostics
- none
