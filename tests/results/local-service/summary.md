# Managed local HTTP fixture lifecycle

- Scenario: `local-service`
- Category: uncategorized
- Variant: unspecified
- Model: Pi default
- Status: **passed**
- Started: 2026-11-29T14:27:51.813Z
- Duration: 79.15ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `service.start` | 72.59 | `{"service":"api","ready":true,"port":44055,"url":"http://127.0.0.1:44055"}` |
| when | `http.request` | 3.57 | `{"status":200,"ok":true,"contentType":"application/json","body":{"ok":true,"method":"GET","path":"/books/1"}}` |
| then | `assert.equal` | 0.05 | `{"passed":true}` |
| then | `assert.equal` | 0.04 | `{"passed":true}` |
| then | `service.stop` | 2.69 | `{"stopped":true}` |

## Notes
- none

## Failure diagnostics
- none
