# Pi loads safesign and runs an extension slash command

- Scenario: `pi-slash-command`
- Category: uncategorized
- Variant: unspecified
- Model: Pi default
- Status: **passed**
- Started: 2026-11-29T14:58:02.261Z
- Duration: 2938.24ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `pi.start` | 108.06 | `{"session":"pi","mode":"rpc","isolatedHome":true}` |
| when | `pi.command` | 2292.39 | `{"disposition":"handled","notifications":["Sandbox enabled (bubblewrap 0.11.1)","Sandbox: active\nruntime: bubblewrap 0.11.1\ncwd: /home/runner/safesign\nconfig: <test-home>/.pi/agent/sandbox.json\nproject config: /home/runner/safesign/.pi/sandbox.json\n\nBash network: blocked (empty allowlist)\nAllowed domains: (none)\nDenied domains: (none)\n\nRead allow: .pi/skills/ethereum-access-layer, automa` |
| then | `assert.equal` | 0.48 | `{"passed":true}` |
| then | `assert.outputContains` | 0.12 | `{"passed":true}` |
| then | `pi.stop` | 535.94 | `{"stopped":true}` |

## Notes
- none

## Failure diagnostics
- none
