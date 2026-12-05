# Pi TUI runs the custom Tor status command

- Scenario: `tui-tor-status`
- Category: uncategorized
- Variant: unspecified
- Model: Pi default
- Status: **passed**
- Started: 2026-11-29T14:29:02.269Z
- Duration: 2383.47ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `tui.start` | 2301.12 | `{"session":"pi","mode":"tui","columns":120,"rows":40,"isolatedHome":true}` |
| when | `tui.command` | 80.64 | `{"command":"/tor status","sent":true}` |
| then | `assert.screenContains` | 0.13 | `{"passed":true}` |
| then | `tui.press` | 0.15 | `{"key":"Escape","sent":true}` |
| then | `tui.stop` | 0.73 | `{"stopped":true}` |

## Notes
- none

## Failure diagnostics
- none
