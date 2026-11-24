# Alternatives: Railgun vs the normal EVM backend

ADR-001 chose a public EVM transfer for this build. This note records the
trade-off honestly.

| Dimension | Railgun (`signer/`) | Normal EVM (`megatron/src/mcp/`) |
| --- | --- | --- |
| Privacy | shielded balance, `0zk` addresses | public sender, recipient, amount |
| Signing path | Railgun SDK + proof generation | ethers `Wallet`, one signature |
| Dependencies | Railgun SDK, prover artifacts, broadcaster | `ethers` only |
| Cold start | seconds to minutes (prover) | milliseconds |
| What the broadcaster sees | proof, relay request | nothing; there is no broadcaster |
| What the RPC sees | shielded transaction calldata | `from`, `to`, `value`, `data` |
| What the chain sees | shielded commitment/nullifier | a normal public transfer |
| Failure modes | proof failure, broadcaster/POI availability | RPC failure, nonce/fee race |
| Policy fit | proof build must be pinned to the approved fields | signed-field equality is direct |
| Demo cost | high CPU, long setup | low |

## Why the normal backend for this build

- The access-layer properties (policy, human approval, signed-field equality,
  audit, session caps) are easier to prove with a transparent transaction.
- The model must never author calldata; `megatron/src/mcp` builds
  `transfer(address,uint256)` itself.
- The same policy engine can later sit in front of a Railgun backend without
  changing the MCP surface.

## What is lost

- Amounts and recipients are public on-chain.
- There is no shielded balance, broadcaster, or POI.
- A future privacy mode needs a separate proof-time and dependency budget.

The `signer/` directory remains untouched and is not used by this wallet.
