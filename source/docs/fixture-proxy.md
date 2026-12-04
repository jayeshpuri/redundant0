# Local fixture proxy

Each fixture in `tests/fixtures/` gets a stable `.test` name served by a single
nginx reverse proxy on `127.0.0.1:8080`. The proxy exists only while the fixture
is running: the showcase runner starts the fixture for its case and removes the
nginx route on teardown.

`tests/configure/services.json` is the single source of truth:

| id | name | port | fixture |
|---|---|---|---|
| `x402` | `x402.test` | 9101 | `C_x402_seller.mjs` |
| `alerts` | `alerts.test` | 9102 | `D_alert-service.mjs` |
| `audit` | `audit.test` | 9103 | `E_audit_service.mjs` |
| `snapshot` | `snapshot.test` | 9104 | `E_snapshot_service.mjs` |
| `bridge` | `bridge.test` | 9105 | `G_bridge-search.mjs` |
| `dust` | `dust.test` | 9106 | `G_dust-pricing.mjs` |
| `mempool` | `mempool.test` | 9107 | `G_mempool-inspector.mjs` |
| `positions` | `positions.test` | 9108 | `G_position-server.mjs` |
| `openweb` | `openweb.test` | 9109 | `H_openweb.mjs` |
| `http` | `http.test` | 9110 | `http-server.mjs` |

`web_mcp.mjs` is a stdio MCP server, not HTTP, so it has no name or port.

## Usage

Add the names to the system hosts file once (needs sudo / Administrator):

```bash
npm run showcase:hosts -- --apply    # add or refresh the managed block
npm run showcase:hosts -- --check    # verify every name resolves to 127.0.0.1
npm run showcase:hosts               # print the block
npm run showcase:hosts -- --remove   # remove it
```

While a case runs, its CLI output names the fixture and reports DNS:

```
[fixture] fixture alerts running on http://127.0.0.1:9102; alerts.test -> 127.0.0.1; http://alerts.test:8080; probe 200
[fixture] fixture alerts running on http://127.0.0.1:9102; alerts.test NOT resolved (named route http://alerts.test:8080)
```

A missing hosts entry is a diagnostic, not a failure: the case still runs on its
direct URL. To verify resolution mid-case, the line above is the live check, or
from another terminal:

```bash
dscacheutil -q host -a name alerts.test          # macOS
curl -sS http://alerts.test:8080/health          # only while the fixture runs
```

Then run one fixture at a time:

```bash
npm run showcase:run -- x402
# x402 (x402.test)
#   direct: http://127.0.0.1:9101/health
#   named:  http://x402.test:8080/health
# Ctrl-C to stop.
```

Or run a case; its fixture and nginx route start and stop with it:

```bash
npm run showcase:run -- case-17-alert-happy
```

Cases keep using `${service.url}` (`127.0.0.1:<port>`). The named route is
available as `${service.publicUrl}`.

## Notes

- nginx must be on `PATH` (`nginx` or `nginx.exe`); the proxy is validated with
  `nginx -t` before it starts.
- Only one fixture proxy runs at a time. Starting a second one fails clearly;
  a stale process from a crashed run is stopped automatically.
- Generated runtime files live in `run/` and are ignored by Git.
- Nothing binds `0.0.0.0`; both the fixtures and the proxy stay on loopback.
