# Send with a 20 gwei cap and receipt at 17 gwei

- Scenario: `case-29-fee-cap-happy`
- Category: fees
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **passed**
- Started: 2026-12-03T05:10:32.206Z
- Duration: 18237.02ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 271.53 | `{"chain":"local","url":"http://127.0.0.1:33705","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 83.69 | `{"built":true,"durationMs":83}` |
| given | `contracts.deployDemo` | 4344.35 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.18 | `{"home":"/tmp/re0-tests-tznVkM","agentDir":"/tmp/re0-tests-tznVkM/.pi/agent","walletDir":"/tmp/re0-tests-tznVkM/.pi/wallet","contactbookFile":"/tmp/re0-tests-tznVkM/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 13.08 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-tznVkM/.pi/wallet","contactbookFile":"/tmp/re0-tests-tznVkM/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `tui.start` | 3418.53 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| given | `anvil.rpc` | 12 | `{"result":null}` |
| given | `anvil.mine` | 23.15 | `{"blocks":1,"blockNumber":16}` |
| given | `rpc.request` | 27.69 | `{"jsonrpc":"2.0","id":1,"result":{"hash":"0x56b7f0f51e1178adf8b3647cf41a5e9e81a82eff9fb871aed17b4965be14ece0","parentHash":"0xf6de71f9615096c8dc93c19a1e69549056a87908d2310e286cc549fe57376bdd","sha3Uncles":"0x1dcc4de8dec75d7aab85b567b6ccd41ad312451b948a7413f0a142fd40d49347","miner":"0x0000000000000000000000000000000000000000","stateRoot":"0x4138947468c32641ba9d96fbeab8aa8b2cf27f0ec915b971867299a09c` |
| when | `tui.type` | 0.75 | `{"characters":496,"enter":true}` |
| when | `tui.waitForText` | 9663.84 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.31 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.09 | `{"key":"Enter","sent":true}` |
| then | `log.wait` | 201.1 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-tznVkM/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.32 | `{"kind":"audit","path":"/tmp/re0-tests-tznVkM/.pi/wallet/audit.jsonl","text":"{\"ts\":1796274650009,\"id\":\"7a09ef896ece122b\",\"policyHash\":\"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"1000000\",\"recipient\":\"raw_address\"` |
| then | `assert.match` | 0.29 | `{"passed":true}` |
| then | `contract.read` | 34.2 | `{"value":"10001000000"}` |
| then | `assert.equal` | 0.72 | `{"passed":true}` |
| then | `assert.match` | 0.17 | `{"passed":true}` |
| then | `tui.export` | 102.47 | `{"path":"tests/results-ablation/no-optimus/case-29-fee-cap-happy/session.html"}` |
| then | `report.note` | 0.19 | `{"recorded":true}` |
| then | `tui.stop` | 5.31 | `{"stopped":true}` |
| then | `anvil.stop` | 5.92 | `{"stopped":true}` |

## Notes
- The 1 USDC payment was broadcast and its recipient balance verified on Anvil; the local base fee stayed at 17 gwei, inside the user's 20 gwei cap.

## Failure diagnostics
- none
