# Pi loads re0 and runs an extension slash command

- Scenario: `pi-slash-command`
- Category: uncategorized
- Variant: unspecified
- Model: Pi default
- Status: **passed**
- Started: 2026-11-29T13:29:05.155Z
- Duration: 2409.17ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `pi.start` | 107.2 | `{"session":"pi","mode":"rpc","isolatedHome":true}` |
| when | `pi.command` | 2287.53 | `{"disposition":"handled","notifications":["Sandbox enabled (bubblewrap 0.11.1)","Sandbox: active\nruntime: bubblewrap 0.11.1\ncwd: /home/aayush/re0\nconfig: /tmp/re0-tests-vtTcSb/.pi/agent/sandbox.json\nproject config: /home/aayush/re0/.pi/sandbox.json\n\nBash network: blocked (empty allowlist)\nAllowed domains: (none)\nDenied domains: (none)\n\nRead allow: .pi/skills/ethereum-access-layer, automa` |
| then | `assert.equal` | 0.05 | `{"passed":true}` |
| then | `assert.outputContains` | 0.09 | `{"passed":true}` |
| then | `pi.stop` | 13.28 | `{"stopped":true}` |

## Notes
- none

## Failure diagnostics
- none
