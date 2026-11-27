# Alternatives: Railgun vs the normal EVM backend

This note was written for ADR-001, which chose a public EVM transfer as the
wallet backend. [ADR-004](./ADR-004-privacy-core.md) superseded it: the
shielded Railgun signer is now the core backend, and the public wallet remains
for funding, shielding and deliberate public actions. The trade-off table below
still holds; the sections after it say where each backend is used today.

| Dimension | Railgun (`wallet/src/shielded/`) | Normal EVM (`wallet/src/mcp/`) |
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

## Why the public backend still exists (ADR-004)

- Funds enter and leave Railgun through public transactions: `shield` and
  `unshield` always link a 0x address and always need approval.
- Some actions are public by nature: deliberate public payments, agent
  trading on Uniswap, vault deposits, x402 payments and EIP-7702 delegation
  all run on the public path (`wallet/src/mcp`), under its signed policy,
  approval window and outflow limit.
- The access-layer properties (policy, human approval, signed-field equality,
  audit, session caps) are easiest to verify there, and the model never authors
  calldata for a transfer: `wallet/src/mcp` builds `transfer(address,uint256)`
  itself.

## What the public path gives up

- Amounts and recipients are public on-chain.
- There is no shielded balance, broadcaster, or POI on the public path.
- Private payments use the shielded signer in `wallet/src/shielded/`, which
  shares the MCP server, approval bridge and contact book but has its own
  policy, keystore and proof-time budget.
