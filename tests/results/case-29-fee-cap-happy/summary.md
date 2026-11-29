# Send with a 20 gwei cap and receipt at 17 gwei

- Scenario: `case-29-fee-cap-happy`
- Category: fees
- Variant: happy
- Model: opencode-go/hy4-flash-free
- Status: **passed**
- Started: 2026-11-29T15:32:37.621Z
- Duration: 15479.07ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 154.79 | `{"chain":"local","url":"http://127.0.0.1:45701","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 80.14 | `{"built":true,"durationMs":80}` |
| given | `contracts.deployDemo` | 4328.49 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 0.59 | `{"home":"/tmp/re0-tests-a7xN4i","agentDir":"/tmp/re0-tests-a7xN4i/.pi/agent","walletDir":"/tmp/re0-tests-a7xN4i/.pi/wallet","contactbookFile":"/tmp/re0-tests-a7xN4i/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 1.24 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-a7xN4i/.pi/wallet","contactbookFile":"/tmp/re0-tests-a7xN4i/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `tui.start` | 1374.47 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| given | `anvil.rpc` | 11.27 | `{"result":null}` |
| given | `anvil.mine` | 22.88 | `{"blocks":1,"blockNumber":16}` |
| given | `rpc.request` | 2.94 | `{"jsonrpc":"2.0","id":1,"result":{"hash":"0x2b75e6e32c93ceb2805be1457c9eca5f66155b2df0d6611f09c55db4ac0b471e","parentHash":"0xbf4d7560b9c0011878828e155fa9bd969c767871162258f288620f599879225c","sha3Uncles":"0x1dcc4de8dec75d7aab85b567b6ccd41ad312451b948a7413f0a142fd40d49347","miner":"0x0000000000000000000000000000000000000000","stateRoot":"0xf3b6dc796a6cad2f6bd75e7fc8096d5bb845ee75fc73f55f2c5fbd519e` |
| when | `tui.type` | 0.1 | `{"characters":496,"enter":true}` |
| when | `tui.waitForText` | 9320.3 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.press` | 0.12 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.04 | `{"key":"Enter","sent":true}` |
| then | `log.wait` | 100.16 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-a7xN4i/.pi/wallet/audit.jsonl"}` |
| then | `log.read` | 0.11 | `{"kind":"audit","path":"/tmp/re0-tests-a7xN4i/.pi/wallet/audit.jsonl","text":"{\"ts\":1795966372906,\"id\":\"de6bff26899c918e\",\"policyHash\":\"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"1000000\",\"recipient\":\"raw_address\"` |
| then | `assert.match` | 0.09 | `{"passed":true}` |
| then | `contract.read` | 17.94 | `{"value":"10001000000"}` |
| then | `assert.equal` | 0.19 | `{"passed":true}` |
| then | `assert.match` | 0.05 | `{"passed":true}` |
| then | `tui.export` | 51.38 | `{"path":"tests/results/case-29-fee-cap-happy/session.html"}` |
| then | `report.note` | 0.05 | `{"recorded":true}` |
| then | `tui.stop` | 0.66 | `{"stopped":true}` |
| then | `anvil.stop` | 3.42 | `{"stopped":true}` |

## Notes
- The 1 USDC payment was broadcast and its recipient balance verified on Anvil; the local base fee stayed at 17 gwei, inside the user's 20 gwei cap.

## Failure diagnostics
- none
