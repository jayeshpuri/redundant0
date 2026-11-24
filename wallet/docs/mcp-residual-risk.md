# Residual risk

Every known gap, its current mitigation, and what closing it would take.

| Risk | Current mitigation | Residual | To close |
| --- | --- | --- | --- |
| Compromised host reads `~/.pi/wallet/key` | key is 0600, never logged, only the MCP process reads it | full key theft | hardware signer, OS keychain, or secure enclave |
| Compromised host reads `policy.key` | HMAC catches edits made without the key | host can re-sign a malicious policy | move the policy key off-host, or require an on-chain mandate |
| Host truncates `ledger.jsonl` | ledger is append-only in normal operation | host can reset the daily/session cap | append to an external append-only log or chain |
| RPC lies about balance, nonce, or gas | chain ID checked; simulation before sign; signed-field equality | wrong fee or a revert after broadcast | multiple RPCs, local light client, receipt checks |
| ENS resolver returns a hostile address | only the address is used; text records never reach the model | resolver can point at the wrong address | DNSSEC/CCIP-Read verification or a pinned resolver |
| Lookalike address differs by more than 4 hex chars | Hamming distance ≤ 4 forces the window | larger edits are not flagged | show the full address and require a contact match |
| Session auto-approve spends unattended | explicit session, action scope, per-tx cap, cumulative cap, expiry | spend up to the cap with no human present | lower caps, shorter expiry, or require a window per payment |
| Memo leaks through a screenshot or logs | memo is never in calldata, ledger, or audit; window says it stays local | user or host can copy it | encrypt the draft store, redact window recordings |
| Policy changes require a human | no model tool writes policy; file is 0600 and MAC-signed | host or user can edit and re-sign | hardware-backed approval, multi-signature policy |
| Sandbox is not a kernel boundary | built-in deny list covers `~/.pi/wallet` and `~/.pi/contactbook` | a host escape bypasses it | OS sandbox, VM, or separate user account |
| Key file relocated outside `~/.pi/wallet` | sandbox denies the wallet directory by default | a custom `WALLET_KEY_FILE` path is not covered | add the custom path to the sandbox `denyRead` list |
| Base fee moves after signing | `feeCapWei` is checked before signing | effective fee can still rise | EIP-1559 max-fee discipline and receipt monitoring |
| Draft store is in memory | drafts disappear on restart | no cross-restart resumption | persist drafts and reservations atomically |
| Terminal-state notifications | opt-in `WALLET_NOTIFICATIONS=1`, best-effort | can fail silently on a headless host | treat `draft_status` as authoritative |

The honest boundary for the demo: **the model is untrusted, the host is
trusted.** The policy engine stops model mistakes and model-driven attacks; it
does not stop a compromised operating system.
