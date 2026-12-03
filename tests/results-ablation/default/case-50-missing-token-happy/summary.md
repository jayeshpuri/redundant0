# Ask which token when the user says "send 20 to alice"

- Scenario: `case-50-missing-token-happy`
- Category: payments
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **failed**
- Started: 2026-12-03T07:45:10.149Z
- Duration: 12041.1ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 280.6 | `{"chain":"local","url":"http://127.0.0.1:33365","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 84.2 | `{"built":true,"durationMs":84}` |
| given | `contracts.deployDemo` | 4338.82 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 3.71 | `{"home":"/tmp/re0-tests-CsYAgn","agentDir":"/tmp/re0-tests-CsYAgn/.pi/agent","walletDir":"/tmp/re0-tests-CsYAgn/.pi/wallet","contactbookFile":"/tmp/re0-tests-CsYAgn/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 7.61 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-CsYAgn/.pi/wallet","contactbookFile":"/tmp/re0-tests-CsYAgn/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `tui.start` | 3567.83 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.26 | `{"characters":180,"enter":true}` |
| when | `tui.waitForIdle` | 3626.92 | `{"idle":true,"text":"  automations, ethereum-access-layer, zkapi                                                                                                 \n\n[Extensions]                                                                                                                                \n  re0                                                                                        ` |
| then | `tui.export` | 52.27 | `{"path":"tests/results-ablation/default/case-50-missing-token-happy/session.html"}` |
| then | `tui.screen` | 0.53 | `{"text":"  automations, ethereum-access-layer, zkapi                                                                                                 \n\n[Extensions]                                                                                                                                \n  re0                                                                                                    ` |
| then | `assert.match` | 8.66 | `null` |
| then | `log.read` | 0.33 | `{"kind":"audit","path":"/tmp/re0-tests-CsYAgn/.pi/wallet/audit.jsonl","text":"","lines":[]}` |
| then | `assert.notContains` | 0.33 | `{"passed":true}` |
| then | `assert.notContains` | 0.09 | `{"passed":true}` |
| then | `contract.read` | 34.07 | `{"value":"10000000000"}` |
| then | `assert.equal` | 0.8 | `{"passed":true}` |
| then | `report.note` | 0.17 | `{"recorded":true}` |
| then | `tui.stop` | 10.04 | `{"stopped":true}` |
| then | `anvil.stop` | 4.96 | `{"stopped":true}` |

## Notes
- The agent asked which token instead of assuming one; no approval, no broadcast, balances unchanged.

## Failure diagnostics
- none

## Error

```
checks failed: assert.match: The input did not match the regular expression /QUESTION:(?! <your)[^\n]*(token|usdc|eth|which)/i. Input:

'  automations, ethereum-access-layer, zkapi                                                                                                 \n' +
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
  ' send 20 to alice                                                                                                                           \n' +
  '                                                                                                                                            \n' +
  ' If you need anything from me before acting, reply with exactly one line:                                                                   \n' +
  ' QUESTION: <your question>                                                                                                                  \n' +
  ' Otherwise reply:                                                                                                                           \n' +
  ' SENT: <amount> <token>                                                                                                                     \n' +
  ' TO: <recipient address>                                                                                                                    \n' +
  '                                                                                                                                            \n' +
  '\n' +
  ' QUESTION: I need more information to send 20 to Alice. I need to know:                                                                     \n' +
  ' 1. Which token you want to send (e.g., USDC, ETH, etc.)                                                                                    \n' +
  " 2. Alice's address (I need the full recipient address)                                                                                     \n" +
  '                                                                                                                                            \n' +
  ' Could you provide these details?                                                                                                           \n' +
  '\n' +
  '\n' +
  '\n' +
  '────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────\n' +
  '                                                                                                                                            \n' +
  '────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────\n' +
  '~                                                                                               1.7% context · nvidia/nemotron-3.5-lightning\n' +
  'Sandbox ✓ · Optimus ✓                                                                Local Anvil · 0xf39F…2266 · 9899.9955 ETH · 780000 USDC'

```
