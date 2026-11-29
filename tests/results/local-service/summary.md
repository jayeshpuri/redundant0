# Managed local HTTP fixture lifecycle

- Scenario: `local-service`
- Category: uncategorized
- Variant: unspecified
- Model: Pi default
- Status: **passed**
- Started: 2026-11-29T13:29:05.067Z
- Duration: 86.24ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `service.start` | 76.93 | `{"service":"api","ready":true,"port":33543,"url":"http://127.0.0.1:33543"}` |
| when | `http.request` | 4.26 | `{"status":200,"ok":true,"contentType":"application/json","body":{"ok":true,"method":"GET","path":"/books/1"}}` |
| then | `assert.equal` | 0.05 | `{"passed":true}` |
| then | `assert.equal` | 0.05 | `{"passed":true}` |
| then | `service.stop` | 4.67 | `{"stopped":true}` |

## Notes
- none

## Failure diagnostics
- none
