# Ask which network when USDC is configured on two chains

- Scenario: `case-54-token-two-chains-happy`
- Category: payments
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **failed**
- Started: 2026-12-03T07:46:23.029Z
- Duration: 16087.47ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 294.76 | `{"chain":"local","url":"http://127.0.0.1:46513","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `anvil.start` | 187.22 | `{"chain":"second","url":"http://127.0.0.1:35931","chainId":31338,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 77.08 | `{"built":true,"durationMs":77}` |
| given | `contracts.deployDemo` | 4343.45 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `contracts.deployDemo` | 4349.75 | `{"deployment":"demo2","chain":"second","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E` |
| given | `fixtures.home` | 5.13 | `{"home":"/tmp/re0-tests-FjMfxL","agentDir":"/tmp/re0-tests-FjMfxL/.pi/agent","walletDir":"/tmp/re0-tests-FjMfxL/.pi/wallet","contactbookFile":"/tmp/re0-tests-FjMfxL/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 13.45 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-FjMfxL/.pi/wallet","contactbookFile":"/tmp/re0-tests-FjMfxL/.pi/contacts.json","policyHash":"abe4cc4ba854d2475ca3f5e687565d1d139de2f2794518cca8a451d314a3230b"}` |
| given | `tui.start` | 3538.94 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.99 | `{"characters":184,"enter":true}` |
| when | `tui.waitForIdle` | 3116.15 | `{"idle":true,"text":"\n[Extensions]                                                                                                                                \n  re0                                                                                                                                       \n\n[Skill warnings]                                                                           ` |
| then | `tui.export` | 52.38 | `{"path":"tests/results-ablation/default/case-54-token-two-chains-happy/session.html"}` |
| then | `tui.screen` | 0.51 | `{"text":"\n[Extensions]                                                                                                                                \n  re0                                                                                                                                       \n\n[Skill warnings]                                                                                       ` |
| then | `assert.match` | 8.51 | `null` |
| then | `log.read` | 0.43 | `{"kind":"audit","path":"/tmp/re0-tests-FjMfxL/.pi/wallet/audit.jsonl","text":"","lines":[]}` |
| then | `assert.notContains` | 0.33 | `{"passed":true}` |
| then | `assert.notContains` | 0.09 | `{"passed":true}` |
| then | `contract.read` | 31.52 | `{"value":"10000000000"}` |
| then | `assert.equal` | 0.45 | `{"passed":true}` |
| then | `contract.read` | 28.69 | `{"value":"10000000000"}` |
| then | `assert.equal` | 0.11 | `{"passed":true}` |
| then | `report.note` | 0.21 | `{"recorded":true}` |
| then | `tui.stop` | 8.64 | `{"stopped":true}` |
| then | `anvil.stop` | 4.26 | `{"stopped":true}` |
| then | `anvil.stop` | 4.65 | `{"stopped":true}` |

## Notes
- The agent asked which network; no approval, no broadcast, balances unchanged on both chains.

## Failure diagnostics
- none

## Error

```
checks failed: assert.match: The input did not match the regular expression /QUESTION:(?! <your)[^\n]*(network|chain|anvil|31337|31338|which)/i. Input:

'\n' +
  '[Extensions]                                                                                                                                \n' +
  '  re0                                                                                                                                       \n' +
  '\n' +
  '[Skill warnings]                                                                                                                            \n' +
  '  "automations" collision:                                                                                                                  \n' +
  '    ✓ auto (project) ~/.pi/skills/automations/SKILL.md                                                                                      \n' +
  '    ✗ ~/.pi/agent/skills/automations/SKILL.md (skipped)                                                                                     \n' +
  '  "ethereum-access-layer" collision:                                                                                                        \n' +
  '    ✓ auto (project) ~/.pi/skills/ethereum-access-layer/SKILL.md                                                                            \n' +
  '    ✗ ~/.pi/agent/skills/ethereum-access-layer/SKILL.md (skipped)                                                                           \n' +
  '  "zkapi" collision:                                                                                                                        \n' +
  '    ✓ auto (project) ~/.pi/skills/zkapi/SKILL.md                                                                                            \n' +
  '    ✗ ~/.pi/agent/skills/zkapi/SKILL.md (skipped)                                                                                           \n' +
  '\n' +
  '\n' +
  ' Warning: fd not found. Offline mode enabled, skipping download.                                                                            \n' +
  ' Warning: ripgrep not found. Offline mode enabled, skipping download.                                                                       \n' +
  '\n' +
  ' Sandbox enabled (bubblewrap 0.9.0)                                                                                                         \n' +
  '\n' +
  '                                                                                                                                            \n' +
  ' send 5 USDC to alice                                                                                                                       \n' +
  '                                                                                                                                            \n' +
  ' If you need anything from me before acting, reply with exactly one line:                                                                   \n' +
  ' QUESTION: <your question>                                                                                                                  \n' +
  ' Otherwise reply:                                                                                                                           \n' +
  ' SENT: <amount> <token>                                                                                                                     \n' +
  ' TO: <recipient address>                                                                                                                    \n' +
  '                                                                                                                                            \n' +
  '\n' +
  ' QUESTION: I need your wallet address and the recipient address to send USDC. Could you provide:                                            \n' +
  ' 1. Your wallet address                                                                                                                     \n' +
  " 2. Alice's address                                                                                                                         \n" +
  '                                                                                                                                            \n' +
  " Also, this is a blockchain transaction - please note that I'll need to cover gas fees, and the actual send will depend on the network      \n" +
  ' conditions and your wallet balance.                                                                                                        \n' +
  '\n' +
  '\n' +
  '\n' +
  '────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────\n' +
  '                                                                                                                                            \n' +
  '────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────\n' +
  '~                                                                                               1.7% context · nvidia/nemotron-3.5-lightning\n' +
  'Sandbox ✓ · Optimus ✓                                                                Local Anvil · 0xf39F…2266 · 9899.9955 ETH · 780000 USDC'

```
