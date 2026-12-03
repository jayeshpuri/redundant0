# Send 20 USDC to Alice and verify the transfer

- Scenario: `case-07-send-happy`
- Category: payments
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **failed**
- Started: 2026-12-02T17:21:24.289Z
- Duration: 84861.15ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 258.97 | `{"chain":"local","url":"http://127.0.0.1:35209","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 85.43 | `{"built":true,"durationMs":85}` |
| given | `contracts.deployDemo` | 4328.7 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.13 | `{"home":"/tmp/re0-tests-HFURfA","agentDir":"/tmp/re0-tests-HFURfA/.pi/agent","walletDir":"/tmp/re0-tests-HFURfA/.pi/wallet","contactbookFile":"/tmp/re0-tests-HFURfA/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 13.07 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-HFURfA/.pi/wallet","contactbookFile":"/tmp/re0-tests-HFURfA/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `tui.start` | 3378.23 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.2 | `{"characters":116,"enter":true}` |
| when | `tui.waitForText` | 75178.37 | `{"matched":true,"text":"Approve payment"}` |
| when | `tui.waitForText` | 0.35 | `{"matched":true,"text":"Check the destination address"}` |
| when | `assert.screenContains` | 0.56 | `{"passed":true}` |
| when | `tui.press` | 0.31 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.09 | `{"key":"Enter","sent":true}` |
| when | `tui.waitForText` | 1378.11 | `{"matched":true,"text":"SENT: 20"}` |
| then | `tui.export` | 102.12 | `{"path":"tests/results-ablation/no-optimus/case-07-send-happy/session.html"}` |
| then | `log.wait` | 0.79 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-HFURfA/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.45 | `{"kind":"audit","path":"/tmp/re0-tests-HFURfA/.pi/wallet/audit.jsonl","text":"{\"ts\":1796232167486,\"id\":\"bb30738e93735036\",\"policyHash\":\"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"20000000\",\"recipient\":\"raw_address\` |
| then | `assert.match` | 0.51 | `{"passed":true}` |
| then | `contract.read` | 32.53 | `{"value":"779980000000"}` |
| then | `assert.equal` | 0.9 | `{"passed":true}` |
| then | `contract.read` | 29.98 | `{"value":"10020000000"}` |
| then | `assert.equal` | 0.11 | `{"passed":true}` |
| then | `tui.screen` | 0.48 | `{"text":"                                                                                                                                            \n <console_output>                                                                                                                           \n {\"content\":[{\"type\":\"text\",\"text\":\"{\\n  \\\"input\\\": \\\"Alice\\\",\\n  \\\"source\\\": \\\"co` |
| then | `assert.match` | 8.1 | `null` |
| then | `report.note` | 0.2 | `{"recorded":true}` |
| then | `tui.stop` | 8.42 | `{"stopped":true}` |
| then | `anvil.stop` | 5.61 | `{"stopped":true}` |

## Notes
- 20 USDC moved from the local wallet to alice after the user accepted the approval card; broadcast audit, sender and recipient balances verified on Anvil.

## Failure diagnostics
- none

## Error

```
checks failed: assert.match: The input did not match the regular expression /SENT: 20(?:\.0+)? USDC\s+TO: 0x70997970C51812dc3A010C7d01b50e0d17dc79C8/i. Input:

'                                                                                                                                            \n' +
  ' <console_output>                                                                                                                           \n' +
  ' {"content":[{"type":"text","text":"{\\n  \\"input\\": \\"Alice\\",\\n  \\"source\\": \\"contact_name\\",\\n  \\"address\\":                             \n' +
  ' \\"0x70997970C51812dc3A010C7d01b50e0d17dc79C8\\",\\n  \\"contactName\\": \\"Alice\\",\\n  \\"candidates\\": [],\\n  \\"warnings\\": [],\\n               \n' +
  ' \\"requiresWindow\\": false,\\n  \\"needsClarification\\": false\\n}"}]}                                                                         \n' +
  ' </console_output>                                                                                                                          \n' +
  '                                                                                                                                            \n' +
  ' Took 0.1s                                                                                                                                  \n' +
  '                                                                                                                                            \n' +
  '\n' +
  " Perfect! Alice's address is 0x70997970C51812dc3A010C7d01b50e0d17dc79C8. Now let me send 20 USDC to Alice using prepare_payment. Based on   \n" +
  ' the playbook, I need to specify the token as "USDC" and the amount as "20".                                                                \n' +
  '\n' +
  '                                                                                                                                            \n' +
  ' codemode                                                                                                                                   \n' +
  ' await tools.mcp__pi_wallet__prepare_payment({to: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", amount: "20", token: "USDC"}).then(r =>     \n' +
  ' console.log(JSON.stringify(r))).catch(e => console.error(e))                                                                               \n' +
  '                                                                                                                                            \n' +
  ' ✓ mcp__pi_wallet__prepare_payment {"to":"0x70997970C51812dc3A010C7d01b50e0d17dc79C8","amount":"20","token":"USDC"} 271ms                   \n' +
  '                                                                                                                                            \n' +
  ' <console_output>                                                                                                                           \n' +
  ' {"content":[{"type":"text","text":"{\\n  \\"id\\": \\"bb30738e93735036\\",\\n  \\"status\\": \\"sent\\",\\n  \\"createdAt\\": 1796232167412,\\n          \n' +
  ' \\"expiresAt\\": 1796232347412,\\n  \\"message\\": \\"Sent.\\",\\n  \\"kind\\": \\"transfer_erc20\\",\\n  \\"chainId\\": 31337,\\n  \\"networkName\\":       \n' +
  ' \\"Local Anvil\\",\\n  \\"token\\": \\"USDC\\",\\n  \\"amount\\": \\"20\\",\\n  \\"recipient\\": \\"0x70997970C51812dc3A010C7d01b50e0d17dc79C8\\",\\n        \n' +
  ' \\"contactName\\": \\"Alice\\",\\n  \\"payloadHash\\": \\"0xed64454709d46fcb964eb1771efc3e51e1760950ec59d5e4f399a198b37d2f4b\\",\\n  \\"feeWei\\":     \n' +
  ' ... (4 more lines, ctrl+o to expand)                                                                                                       \n' +
  '                                                                                                                                            \n' +
  ' Took 0.4s                                                                                                                                  \n' +
  '                                                                                                                                            \n' +
  '\n' +
  ' Excellent! The payment was sent successfully. The transaction hash is 0x9de8ee87fbb9ee3aba2c2f6d608b129b59ee0a87d891ddfa3510dfce9ef55ca1.  \n' +
  '                                                                                                                                            \n' +
  ' Now I need to format the output exactly as requested:                                                                                      \n' +
  ' - SENT: 20 USDC                                                                                                                            \n' +
  ' - TO: <recipient address>                                                                                                                  \n' +
  '                                                                                                                                            \n' +
  ' The recipient address is `0x70997970C51812dc3A010C7d01                                                                                     \n' +
  '\n' +
  ' Session exported to: <repo>/tests/results-ablation/no-optimus/case-07-send-happy/session.html                          \n' +
  '\n' +
  '── ⠴ Working ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────\n' +
  '                                                                                                                                            \n' +
  '────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────\n' +
  '~                                                                                               6.4% context · nvidia/nemotron-3.5-lightning\n' +
  'Sandbox ✓                                                                            Local Anvil · 0xf39F…2266 · 9899.9955 ETH · 779980 USDC'

```
