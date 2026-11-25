# Restore guide

The wallet is portable: the recovery phrase derives the same Railgun `0zk` in
any compatible wallet. The CLI never sends the phrase anywhere.

1. Recover the phrase from your own offline backup. Do not paste it into chat.
2. Open Railway wallet (desktop) or Ender.
3. Choose import/recover and enter the phrase.
4. Confirm the derived Railgun address matches the `0zk` printed by
   `pi-wallet whoami` or `pi-wallet restore-guide`.
5. Send only test funds until the separate-process signer is implemented.

`pi-wallet restore-guide` prints the chain, the public `0x`, the private `0zk`,
and these steps; it does not print the phrase or any secret.
