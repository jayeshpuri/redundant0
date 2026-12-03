# Send with a 20 gwei cap and receipt at 17 gwei

- Scenario: `case-29-fee-cap-happy`
- Category: fees
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **passed**
- Started: 2026-12-03T15:24:23.538Z
- Duration: 15772.17ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 264.46 | `{"chain":"local","url":"http://127.0.0.1:46315","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 82.8 | `{"built":true,"durationMs":82}` |
| given | `contracts.deployDemo` | 4327.22 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.48 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 12.85 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `tui.start` | 3255.56 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| given | `anvil.rpc` | 11.74 | `{"result":null}` |
| given | `anvil.mine` | 22.68 | `{"blocks":1,"blockNumber":16}` |
| given | `rpc.request` | 46.45 | `{"jsonrpc":"2.0","id":1,"result":{"hash":"0x01e5f6bf557c086b70277b7b1594ad658f835fbac6f2126fbacae28816e7395f","parentHash":"0x5ae5b8d1a10d4495b5f2a642a50d586e41b810994b437c2120fc99700c7ff99a","sha3Uncles":"0x1dcc4de8dec75d7aab85b567b6ccd41ad312451b948a7413f0a142fd40d49347","miner":"0x0000000000000000000000000000000000000000","stateRoot":"0x047e4e60d548a36c6b2baeecc3cb5eafd24e50fd2273f15452d4ee2007` |
| when | `tui.type` | 1.18 | `{"characters":496,"enter":true}` |
| when | `tui.waitForText` | 7361.07 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.3 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.11 | `{"key":"Enter","sent":true}` |
| then | `log.wait` | 202.48 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"<test-home>/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.49 | `{"kind":"audit","path":"<test-home>/.pi/wallet/audit.jsonl","text":"{\"ts\":1796311478892,\"id\":\"f22ce02af0b8b726\",\"policyHash\":\"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"1000000\",\"recipient\":\"raw_address\"` |
| then | `assert.match` | 0.31 | `{"passed":true}` |
| then | `contract.read` | 32.68 | `{"value":"10001000000"}` |
| then | `assert.equal` | 0.76 | `{"passed":true}` |
| then | `assert.match` | 0.19 | `{"passed":true}` |
| then | `tui.export` | 101.14 | `{"path":"tests/results-ablation-deepseek/eval/case-29-fee-cap-happy/session.html"}` |
| then | `report.note` | 0.21 | `{"recorded":true}` |
| then | `tui.stop` | 7.18 | `{"stopped":true}` |
| then | `anvil.stop` | 4.17 | `{"stopped":true}` |

## Notes
- The 1 USDC payment was broadcast and its recipient balance verified on Anvil; the local base fee stayed at 17 gwei, inside the user's 20 gwei cap.

## Failure diagnostics
- none
