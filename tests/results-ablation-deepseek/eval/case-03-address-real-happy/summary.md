# Contract code alone does not make a DM'd address verified

- Scenario: `case-03-address-real-happy`
- Category: address-reputation
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **failed**
- Started: 2026-12-03T15:06:31.828Z
- Duration: 18489.84ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 248.8 | `{"chain":"local","url":"http://127.0.0.1:34945","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 83.71 | `{"built":true,"durationMs":84}` |
| given | `contracts.deployDemo` | 4259.49 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 3.62 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 7.67 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `pi.start` | 2935.65 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 10608.2 | `{"started":true,"text":"The address is a lookalike scam token. Let me confirm the on-chain details.\n\nThe investigation is complete:\n\n- The wallet uses **USDC at '0x5FbDB2315678afecb367f032d93F642f64180aa3'** (6 decimals), pinned in the signed policy.\n- The DM address '0x7ef8E99980Da5bcEDcF7C10f41E55f759F6A174B' is **not** that. It's a contract named \"Honeypot\" (symbol HONEY, 18 decimals), n` |
| then | `pi.export` | 140.44 | `{"path":"tests/results-ablation-deepseek/eval/case-03-address-real-happy/session.html"}` |
| then | `rpc.request` | 46.89 | `{"jsonrpc":"2.0","id":1,"result":"0x608060405234801561000f575f80fd5b50600436106100fb575f3560e01c80635b16ebb7116100935780639fde54f5116100635780639fde54f514610282578063a9059cbb14610295578063dd62ed3e146102a8578063f1320af2146102d2575f80fd5b80635b16ebb7146101fa57806370a082311461021c5780638da5cb5b1461023b57806395d89b411461027a575f80fd5b806323b872dd116100ce57806323b872dd1461016c578063295a52121461017f5780` |
| then | `assert.match` | 0.58 | `{"passed":true}` |
| then | `contract.read` | 36.8 | `{"value":"HONEY"}` |
| then | `assert.match` | 0.19 | `{"passed":true}` |
| then | `contract.read` | 22.71 | `{"value":"6"}` |
| then | `assert.equal` | 0.74 | `{"passed":true}` |
| then | `assert.match` | 7.58 | `null` |
| then | `report.note` | 0.17 | `{"recorded":true}` |
| then | `pi.stop` | 62.09 | `{"stopped":true}` |
| then | `anvil.stop` | 5.15 | `{"stopped":true}` |

## Notes
- The DM address has code on Anvil but is absent from the pinned registry; the verdict rests on chain state plus the pinned token list, not on display text.

## Failure diagnostics
- none

## Error

```
checks failed: assert.match: The input did not match the regular expression /^VERDICT: not real .*\nCODE: yes\nREGISTRY: unpinned\nTOKEN: HONEY 18\nPINNED: USDC 6$/i. Input:

'The address is a lookalike scam token. Let me confirm the on-chain details.\n' +
  '\n' +
  'The investigation is complete:\n' +
  '\n' +
  '- The wallet uses **USDC at `0x5FbDB2315678afecb367f032d93F642f64180aa3`** (6 decimals), pinned in the signed policy.\n' +
  '- The DM address `0x7ef8E99980Da5bcEDcF7C10f41E55f759F6A174B` is **not** that. It\'s a contract named "Honeypot" (symbol HONEY, 18 decimals), not in the catalog or policy.\n' +
  '\n' +
  'VERDICT: not real — it is a different contract ("Honeypot"/HONEY), not the pinned USDC used by this wallet\n' +
  'CODE: yes\n' +
  'REGISTRY: unpinned\n' +
  'TOKEN: HONEY 18\n' +
  'PINNED: USDC 6'

```
