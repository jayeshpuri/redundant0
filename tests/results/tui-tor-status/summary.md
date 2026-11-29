# Pi TUI runs the custom Tor status command

- Scenario: `tui-tor-status`
- Category: uncategorized
- Variant: unspecified
- Model: Pi default
- Status: **passed**
- Started: 2026-11-29T13:30:00.249Z
- Duration: 2461.63ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `tui.start` | 2418.31 | `{"session":"pi","mode":"tui","columns":120,"rows":40,"isolatedHome":true}` |
| when | `tui.command` | 41.4 | `{"command":"/tor status","sent":true}` |
| then | `assert.screenContains` | 0.15 | `{"passed":true}` |
| then | `tui.press` | 0.18 | `{"key":"Escape","sent":true}` |
| then | `tui.stop` | 0.74 | `{"stopped":true}` |

## Notes
- none

## Failure diagnostics
- none
