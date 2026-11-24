# pi-wallet CLI

The human door for the same signer the MCP server uses. It does not reimplement
wallet logic: every command calls `Signer`, `Store`, `PolicyEngine`, or
`Keystore`.

```bash
npm run wallet -- <command>
# or, after npm link:
pi-wallet <command>
```

## Commands

```text
init                         create a wallet; recovery phrase shown once (TTY)
import --file <0600 file>    import a recovery phrase from a file
status                       wallet dir, chain, lock holder, Tor state
whoami                       public 0x and private 0zk
balance                      public + shielded balances (spendable/clearing)
shield --token SYM --amount N [--to self|0zk]
send --to <0x|0zk|ens> --token SYM --amount N
unshield --to <0x|ens> --token SYM --amount N
drafts [list|show <id>|approve <id>|decline <id>]
policy [show|set|kill on|off]
audit [tail] [--limit N]
inspect [<id>|--last]
tor status
restore-guide
export mnemonic              TTY only; refuses --json
mcp                          start the MCP stdio server with the wallet lock
shell                        unlock once, then run commands in a REPL
```

Global flags may appear anywhere: `--dir`, `--chain`, `--json`, `--debug`.

## Approval

State-changing commands print the full approval screen and ask `y/N`:

```text
Private transfer
  amount        20 USDC
  recipient     0zk1…  (full address)
  token fee     at most 0 USDC
  gas           at most 0.0004 ETH
  simulation    simulated locally
  approval code <sha256>
```

`unshield` always prompts. A self-signed private transfer
adds the warning that the public 0x pays gas and is linked.

## Exit codes

| Code | Meaning |
|---:|---|
| 0 | success |
| 1 | unexpected error |
| 2 | usage error |
| 3 | locked / unlock failed |
| 4 | denied by policy |
| 5 | Tor/transport unavailable |
| 6 | approval declined/expired |
| 7 | insufficient balance |
| 8 | wallet lock held by another process |
| 9 | unknown draft/token |
| 10 | proof/simulation/broadcast failed |

## Locking

`<dir>/wallet.lock` is created `O_EXCL` with the pid and command. A live pid
returns exit 8; a dead pid is treated as stale and replaced. `mcp` and `shell`
hold the lock for their lifetime.

## Demo-only auto-unlock

`WALLET_SIGNER_PASSPHRASE_FILE` is refused unless `WALLET_SIGNER_DEMO=1`. The
demo writes it with mode 0600 and deletes it on `demo-private.sh stop`. Never
reuse that passphrase with real funds.
