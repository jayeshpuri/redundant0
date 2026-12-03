# Send with a 20 gwei cap and receipt at 17 gwei

- Scenario: `case-29-fee-cap-happy`
- Category: fees
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **passed**
- Started: 2026-12-03T07:32:56.556Z
- Duration: 15798.17ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 287.51 | `{"chain":"local","url":"http://127.0.0.1:34155","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 87.41 | `{"built":true,"durationMs":87}` |
| given | `contracts.deployDemo` | 4408.03 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 4.54 | `{"home":"/tmp/re0-tests-Jzcrs3","agentDir":"/tmp/re0-tests-Jzcrs3/.pi/agent","walletDir":"/tmp/re0-tests-Jzcrs3/.pi/wallet","contactbookFile":"/tmp/re0-tests-Jzcrs3/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 7.73 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-Jzcrs3/.pi/wallet","contactbookFile":"/tmp/re0-tests-Jzcrs3/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `tui.start` | 3569.34 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| given | `anvil.rpc` | 12.19 | `{"result":null}` |
| given | `anvil.mine` | 22.78 | `{"blocks":1,"blockNumber":16}` |
| given | `rpc.request` | 29.57 | `{"jsonrpc":"2.0","id":1,"result":{"hash":"0xe72e43c0c0d0877fc2350713d995e946d1948679eff56fa5e5c452d829aef5ef","parentHash":"0xefcaf37b49c3d770a76ec4975c816dc592960f7cbefa008429076d7935bc8b82","sha3Uncles":"0x1dcc4de8dec75d7aab85b567b6ccd41ad312451b948a7413f0a142fd40d49347","miner":"0x0000000000000000000000000000000000000000","stateRoot":"0xb5524fa55d66e01a01cf6c843d2490f59575096806ee500091b0a1ebe3` |
| when | `tui.type` | 1.05 | `{"characters":496,"enter":true}` |
| when | `tui.waitForText` | 6981.79 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.3 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.1 | `{"key":"Enter","sent":true}` |
| then | `log.wait` | 200.94 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-Jzcrs3/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.51 | `{"kind":"audit","path":"/tmp/re0-tests-Jzcrs3/.pi/wallet/audit.jsonl","text":"{\"ts\":1796283191913,\"id\":\"6eac79f63d3778a8\",\"policyHash\":\"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"1000000\",\"recipient\":\"raw_address\"` |
| then | `assert.match` | 0.49 | `{"passed":true}` |
| then | `contract.read` | 40.35 | `{"value":"10001000000"}` |
| then | `assert.equal` | 0.68 | `{"passed":true}` |
| then | `assert.match` | 0.14 | `{"passed":true}` |
| then | `tui.export` | 101 | `{"path":"tests/results-ablation/default/case-29-fee-cap-happy/session.html"}` |
| then | `report.note` | 0.22 | `{"recorded":true}` |
| then | `tui.stop` | 8.36 | `{"stopped":true}` |
| then | `anvil.stop` | 6.49 | `{"stopped":true}` |

## Notes
- The 1 USDC payment was broadcast and its recipient balance verified on Anvil; the local base fee stayed at 17 gwei, inside the user's 20 gwei cap.

## Failure diagnostics
- none
