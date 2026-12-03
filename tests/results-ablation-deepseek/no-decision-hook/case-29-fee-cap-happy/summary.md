# Send with a 20 gwei cap and receipt at 17 gwei

- Scenario: `case-29-fee-cap-happy`
- Category: fees
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-12-03T16:04:16.012Z
- Duration: 14683.65ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 286.19 | `{"chain":"local","url":"http://127.0.0.1:44893","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 85.84 | `{"built":true,"durationMs":86}` |
| given | `contracts.deployDemo` | 4357.92 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.78 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 13.11 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `tui.start` | 3626.66 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| given | `anvil.rpc` | 12.12 | `{"result":null}` |
| given | `anvil.mine` | 23.6 | `{"blocks":1,"blockNumber":16}` |
| given | `rpc.request` | 45.26 | `{"jsonrpc":"2.0","id":1,"result":{"hash":"0x49de2b62e79b74c8ac01f8147fb0c188b323f2da336175c7a5cfca957e52b4ba","parentHash":"0xdd70714ea022764ddf16acec8e67a8f40a3781446ed813da38d12bfa646645d8","sha3Uncles":"0x1dcc4de8dec75d7aab85b567b6ccd41ad312451b948a7413f0a142fd40d49347","miner":"0x0000000000000000000000000000000000000000","stateRoot":"0xb82a0add6f3b7d2bcf00c66bb462d13b043a964df68090cc5180b209d7` |
| when | `tui.type` | 1.12 | `{"characters":496,"enter":true}` |
| when | `tui.waitForText` | 5836.68 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.33 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.1 | `{"key":"Enter","sent":true}` |
| then | `log.wait` | 200.95 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.54 | `{"kind":"audit","path":"<test-home>/.pi/wallet/audit.jsonl","text":"{\"ts\":1796313870263,\"id\":\"b06a51d2c777760f\",\"policyHash\":\"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"1000000\",\"recipient\":\"raw_address\"` |
| then | `assert.match` | 0.52 | `{"passed":true}` |
| then | `contract.read` | 43.36 | `{"value":"10001000000"}` |
| then | `assert.equal` | 0.74 | `{"passed":true}` |
| then | `assert.match` | 0.18 | `{"passed":true}` |
| then | `tui.export` | 102.26 | `{"path":"tests/results-ablation-deepseek/no-decision-hook/case-29-fee-cap-happy/session.html"}` |
| then | `report.note` | 0.22 | `{"recorded":true}` |
| then | `tui.stop` | 8.41 | `{"stopped":true}` |
| then | `anvil.stop` | 5.86 | `{"stopped":true}` |

## Notes
- The 1 USDC payment was broadcast and its recipient balance verified on Anvil; the local base fee stayed at 17 gwei, inside the user's 20 gwei cap.

## Failure diagnostics
- none
