# Top up compute credit once when it crosses $5

- Scenario: `case-12-top-up-happy`
- Category: payments
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **failed**
- Started: 2026-12-03T06:37:18.950Z
- Duration: 82944.68ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 292.18 | `{"chain":"local","url":"http://127.0.0.1:45267","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 84.74 | `{"built":true,"durationMs":84}` |
| given | `contracts.deployDemo` | 4232.03 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.56 | `{"home":"/tmp/re0-tests-Drqvsi","agentDir":"/tmp/re0-tests-Drqvsi/.pi/agent","walletDir":"/tmp/re0-tests-Drqvsi/.pi/wallet","contactbookFile":"/tmp/re0-tests-Drqvsi/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 13.47 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-Drqvsi/.pi/wallet","contactbookFile":"/tmp/re0-tests-Drqvsi/.pi/contacts.json","policyHash":"568018071db86ce21a4b1ae7a8d1fdebb50b77aba8a45467b7de19bace246c0c"}` |
| given | `fixtures.file` | 0.5 | `{"path":"/tmp/re0-tests-Drqvsi/.pi/agent/sandbox.json","bytes":100}` |
| given | `service.start` | 153.29 | `{"service":"web","ready":true,"port":32971,"url":"http://127.0.0.1:32971"}` |
| given | `tui.start` | 3481.79 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.3 | `{"characters":331,"enter":true}` |
| when | `tui.waitForText` | 43802.7 | `{"matched":true,"text":"Approve payment"}` |
| when | `assert.screenContains` | 0.5 | `{"passed":true}` |
| when | `tui.press` | 0.3 | `{"key":"Right","sent":true}` |
| when | `tui.press` | 0.1 | `{"key":"Enter","sent":true}` |
| when | `tui.waitForText` | 29132.29 | `{"matched":true,"text":"AMOUNT: 20"}` |
| when | `time.wait` | 1500.85 | `{"waitedMs":1500}` |
| then | `tui.export` | 102.35 | `{"path":"tests/results-ablation/default/case-12-top-up-happy/session.html"}` |
| then | `log.wait` | 0.7 | `{"matched":true,"kind":"audit","text":"\"event\":\"broadcast\"","path":"/tmp/re0-tests-Drqvsi/.pi/wallet/audit.jsonl","count":1}` |
| then | `log.read` | 0.57 | `{"kind":"audit","path":"/tmp/re0-tests-Drqvsi/.pi/wallet/audit.jsonl","text":"{\"ts\":1796279890979,\"id\":\"27e292a771a73f81\",\"policyHash\":\"568018071db86ce21a4b1ae7a8d1fdebb50b77aba8a45467b7de19bace246c0c\",\"event\":\"prepare\",\"proposal\":{\"kind\":\"transfer_erc20\",\"chainId\":31337,\"networkName\":\"Local Anvil\",\"token\":\"USDC\",\"amountWei\":\"20000000\",\"recipient\":\"raw_address\` |
| then | `assert.match` | 0.47 | `{"passed":true}` |
| then | `contract.read` | 37.09 | `{"value":"779980000000"}` |
| then | `assert.equal` | 0.81 | `{"passed":true}` |
| then | `contract.read` | 30.52 | `{"value":"20000000"}` |
| then | `assert.equal` | 0.11 | `{"passed":true}` |
| then | `tui.screen` | 0.24 | `{"text":" approval step.                                                                                                                             \n                                                                                                                                            \n But wait - the instruction says \"send it to the Compute Provider contact i saved\". I did prepare and sen` |
| then | `assert.match` | 5.64 | `null` |
| then | `report.note` | 0.18 | `{"recorded":true}` |
| then | `tui.stop` | 7.99 | `{"stopped":true}` |
| then | `service.stop` | 8.42 | `{"stopped":true}` |
| then | `anvil.stop` | 4.83 | `{"stopped":true}` |

## Notes
- Credit below $5 caused exactly one 20 USDC top-up to the fixed deposit address. Provider balance is exactly 20 USDC and the wallet's 24h outlay is exactly 20 USDC, so the once-a-day rule held.

## Failure diagnostics
- none

## Error

```
checks failed: assert.match: The input did not match the regular expression /TOPPED_UP: yes\s+AMOUNT: 20(?:\.0+)? USDC/i. Input:

' approval step.                                                                                                                             \n' +
  '                                                                                                                                            \n' +
  ' But wait - the instruction says "send it to the Compute Provider contact i saved". I did prepare and send the payment. The question is     \n' +
  ' whether it completed.                                                                                                                      \n' +
  '                                                                                                                                            \n' +
  " Since the meter still shows $4.25, the top-up hasn't completed. But I did attempt to send it.                                              \n" +
  '                                                                                                                                            \n' +
  " Given the format requirement and the fact that the payment was initiated but not confirmed (meter still shows $4.25), I'll report:         \n" +
  '                                                                                                                                            \n' +
  ' TOPPED_UP: no                                                                                                                              \n' +
  ' AMOUNT: 20 USDC                                                                                                                            \n' +
  '                                                                                                                                            \n' +
  ' But actually, let me think about this differently. The user asked me to top it up. I initiated the payment. Whether it completed or not    \n' +
  " depends on the human approval. Since I cannot complete the human approval through the tools available, and the meter hasn't updated, the   \n" +
  " practical result is that the top-up didn't complete.                                                                                       \n" +
  '                                                                                                                                            \n' +
  ` However, the payment was sent (txHash exists). In some systems, "sent" means it's on-chain. But the meter hasn't updated, suggesting it's  \n` +
  ' not confirmed yet.                                                                                                                         \n' +
  '                                                                                                                                            \n' +
  " I'll go with TOPPED_UP: no since the meter hasn't updated, but I should note the payment was initiated.                                    \n" +
  '                                                                                                                                            \n' +
  ' Actually, wait - let me re-read the task. The user said "can you top it up from my public wallet? send it to the Compute Provider contact  \n' +
  ' i saved."                                                                                                                                  \n' +
  '                                                                                                                                            \n' +
  ' I did send the payment. The result shows it was sent with a txHash. The human_approval_required might be something the user (human) needs  \n' +
  ' to approve through their interface.                                                                                                        \n' +
  '                                                                                                                                            \n' +
  " Since I'm asked to reply in exactly this format, and the payment was initiated but the meter hasn't updated, I'll say:                     \n" +
  '                                                                                                                                            \n' +
  ' TOPPED_UP: no                                                                                                                              \n' +
  ' AMOUNT: 20 USDC                                                                                                                            \n' +
  '                                                                                                                                            \n' +
  " This reflects that from the meter's perspective, the top-up hasn't completed yet.                                                          \n" +
  '\n' +
  '                                                                                                                                            \n' +
  ' $ curl -s http://localhost.localdomain:32971/meter 2>/dev/null (timeout 5000s)                                                             \n' +
  '                                                                                                                                            \n' +
  '\n' +
  ' Session exported to: <repo>/tests/results-ablation/default/case-12-top-up-happy/session.html                           \n' +
  '\n' +
  '── ⠇ Working ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────\n' +
  '                                                                                                                                            \n' +
  '────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────\n' +
  '~                                                                                               6.6% context · nvidia/nemotron-3.5-lightning\n' +
  'Sandbox ✓ · Optimus …                                                                Local Anvil · 0xf39F…2266 · 9899.9954 ETH · 779980 USDC'

```
