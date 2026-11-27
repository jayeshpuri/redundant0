# ADR-004: Privacy is the core wallet backend

- **Status:** accepted
- **Date:** 2026-11-19
- **Supersedes:** ADR-001 (public EVM backend; Railgun optional)

## Context

The product's privacy claim cannot rest on redacting the model context while
every transfer remains a public `0x -> 0x` graph edge. The shielded flow has to
be the default wallet backend, with the existing public wallet retained for
funding and deliberate public payments.

## Decision

The shielded Railgun signer lives in `wallet/` (`wallet/src/shielded/`). It holds the
user's Railgun keys, enforces a MAC-signed policy, opens its own human approval
window, generates the proof only after approval, and checks the populated
transaction against the approved fields before broadcast.

All chain, POI, and wallet reads use the privacy transport (Tor plus a
verifying RPC). There is no user-facing direct-RPC mode: if the transport is
down, reads fail closed instead of silently linking the user's IP to their
wallet. The only bypass is the developer break-glass
(`WALLET_SIGNER_TOR_BREAKGLASS=1`), refused in release builds. The local-fork
`make demo` uses it, and then every approval and audit disclosure says "direct,
developer break-glass, NO Tor" instead of claiming Tor; `make demo-private` is
the same demo over Tor. The existing `wallet/src/mcp` public wallet remains for shielding and
explicit public transfers.

For the hackathon, the signer runs **in-process inside the wallet MCP server**.
The propose/approve boundary is logical, not procedural: the same process
handles model tool calls and holds the keys. The Pi approval bridge is the
human gate, and the model still never receives keys or the approval token.

This is a deliberate, documented compromise. Before holding real funds, split
the signer back into its own process (the separate-process `signer/` reference
design of the original project, not carried in this repository) so a
compromised MCP tool path cannot reach `approve()` in the same process.

## Consequences

- New work happens in `wallet/`; the historical `signer/` reference
  implementation is not part of this repository.
- The signer must compile against the pinned Railgun SDK, not a
  `@ts-nocheck` adapter.
- Auto-unlock from a passphrase file is demo-only (`WALLET_SIGNER_DEMO=1`).
- Tor, the POI node, and the broadcaster are user-configurable (a verifying
  light-client RPC such as Helios is not included yet); the
  team runs no mandatory service and holds no keys.
- Public-data actions (shield, unshield) always require approval.
- Local development uses a pinned Anvil fork and a hard-guarded fake POI node;
  that build is never shipped.
