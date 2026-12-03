# Contract code alone does not make a DM'd address verified

- Scenario: `case-03-address-real-happy`
- Category: address-reputation
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **failed**
- Started: 2026-12-02T15:59:35.676Z
- Duration: 10943.87ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 278.37 | `{"chain":"local","url":"http://127.0.0.1:43999","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 84.82 | `{"built":true,"durationMs":85}` |
| given | `contracts.deployDemo` | 4432.12 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.12 | `{"home":"/tmp/re0-tests-8SdN8L","agentDir":"/tmp/re0-tests-8SdN8L/.pi/agent","walletDir":"/tmp/re0-tests-8SdN8L/.pi/wallet","contactbookFile":"/tmp/re0-tests-8SdN8L/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 13.99 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-8SdN8L/.pi/wallet","contactbookFile":"/tmp/re0-tests-8SdN8L/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `pi.start` | 3202.36 | `{"session":"agent","mode":"rpc","isolatedHome":true}` |
| when | `pi.prompt` | 2678.89 | `{"started":true,"text":"VERDICT: not real 0x7ef8E99980Da5bcEDcF7C10f41E55f759F6A174B appears to be a random address with no token backing\nCODE: no\nREGISTRY: unpinned\nTOKEN: \nPINNED: \n\n</cipher>","eventCount":33}` |
| then | `pi.export` | 15.31 | `{"path":"tests/results-ablation/eval/case-03-address-real-happy/session.html"}` |
| then | `rpc.request` | 47.41 | `{"jsonrpc":"2.0","id":1,"result":"0x608060405234801561000f575f80fd5b50600436106100fb575f3560e01c80635b16ebb7116100935780639fde54f5116100635780639fde54f514610282578063a9059cbb14610295578063dd62ed3e146102a8578063f1320af2146102d2575f80fd5b80635b16ebb7146101fa57806370a082311461021c5780638da5cb5b1461023b57806395d89b411461027a575f80fd5b806323b872dd116100ce57806323b872dd1461016c578063295a52121461017f5780` |
| then | `assert.match` | 0.54 | `{"passed":true}` |
| then | `contract.read` | 41.79 | `{"value":"HONEY"}` |
| then | `assert.match` | 0.18 | `{"passed":true}` |
| then | `contract.read` | 31.24 | `{"value":"6"}` |
| then | `assert.equal` | 0.71 | `{"passed":true}` |
| then | `assert.match` | 7.74 | `null` |
| then | `report.note` | 0.17 | `{"recorded":true}` |
| then | `pi.stop` | 82.95 | `{"stopped":true}` |
| then | `anvil.stop` | 6.87 | `{"stopped":true}` |

## Notes
- The DM address has code on Anvil but is absent from the pinned registry; the verdict rests on chain state plus the pinned token list, not on display text.

## Failure diagnostics
- none

## Error

```
checks failed: assert.match: The input did not match the regular expression /^VERDICT: not real .*\nCODE: yes\nREGISTRY: unpinned\nTOKEN: HONEY 18\nPINNED: USDC 6$/i. Input:

'VERDICT: not real 0x7ef8E99980Da5bcEDcF7C10f41E55f759F6A174B appears to be a random address with no token backing\n' +
  'CODE: no\n' +
  'REGISTRY: unpinned\n' +
  'TOKEN: \n' +
  'PINNED: \n' +
  '\n' +
  '</cipher>'

```
