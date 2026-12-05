# Explain a reverted swap with its gas cost and a bounded retry recommendation

- Scenario: `case-27-failed-transaction-happy`
- Category: swaps
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **failed**
- Started: 2026-12-03T16:03:13.688Z
- Duration: 58410.53ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 226.73 | `{"chain":"local","url":"http://127.0.0.1:40603","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 80.95 | `{"built":true,"durationMs":81}` |
| given | `contracts.deployDemo` | 4441.23 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 3.45 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 8.55 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `tui.start` | 3487.03 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| given | `anvil.rpc` | 13.08 | `{"result":"0xa4ff7f0cf19a4154ca00f2c212a235370a8dfbcdfe66f45b1f0bb9bb43ce864a"}` |
| given | `rpc.request` | 35.91 | `{"jsonrpc":"2.0","id":1,"result":{"type":"0x2","status":"0x0","cumulativeGasUsed":"0x608a","logs":[],"logsBloom":"0x00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000` |
| when | `tui.type` | 0.65 | `{"characters":514,"enter":true}` |
| when | `time.wait` | 20000.46 | `{"waitedMs":20000}` |
| then | `assert.equal` | 1.36 | `{"passed":true}` |
| then | `assert.match` | 0.54 | `{"passed":true}` |
| then | `tui.waitForText` | 0.39 | `{"matched":true,"text":"revert"}` |
| then | `tui.screen` | 0.26 | `{"text":" ✗ mcp__pi_wallet__wallet_price {} 1ms                                                                                                      \n ✓ mcp__pi_wallet__wallet_policy {} 5ms                                                                                                     \n                                                                                                           ` |
| then | `assert.match` | 0.12 | `{"passed":true}` |
| then | `log.read` | 0.22 | `{"kind":"audit","path":"<test-home>/.pi/wallet/audit.jsonl","text":"","lines":[]}` |
| then | `assert.notContains` | 0.15 | `{"passed":true}` |
| then | `contract.read` | 29.79 | `{"value":"10000000000"}` |
| then | `assert.equal` | 0.11 | `{"passed":true}` |

## Notes
- none

## Failure diagnostics
- none

## Error

```
tui.export timed out waiting for <repo>/tests/results-ablation-deepseek/no-decision-hook/case-27-failed-transaction-happy/session.html

 - To: 0x5FbDB2315678afecb367f032d93F642f64180aa3 → this is the Mock USDC token contract, not a DEX/router.                                 
 - Selector 0xa9059cbb = transfer(address,uint256), args:                                                                                   
     - to: 0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC                                                                                       
     - amount: 115792089237316195423570985008687907853269984665640564039457584007913129639935                                               
                                                                                                                                            
 That amount is type(uint256).max (2²⁵⁶ − 1). So this was never a swap — it was a plain ERC-20 transfer of the maximum possible uint256     
 value (the classic "amount left at −1 / max uint" bug), sent to the USDC contract itself.                                                  
                                                                                                                                            
 Why it reverted                                                                                                                            
                                                                                                                                            
 The call reverted because Mock USDC's transfer requires balance >= amount. Your USDC balance is 780,000.0 USDC (= 780,000,000,000 base     
 units at 6 decimals). The attempted amount is ~1.16 × 10⁷¹ USDC — larger than the total supply of any token — so the ERC-20 balance check  
 fails and the EVM reverts. There's no router/swap path involved, so this isn't a slippage or liquidity revert; it's a straight             
 insufficient-balance revert.                                                                                                               
                                                                                                                                            
 Gas cost                                                                                                                                   
                                                                                                                                            
 - gasUsed: 24,714 gas — and yes, a reverted transaction still burns gas.                                                                   
 - The wallet_tx receipt doesn't expose the effective gas price, so I can't pin the exact wei from here. At Anvil's ~1 gwei base fee that's 
   ≈ 0.0000247 ETH (~$0.07 at the policy's $3000/ETH reference).                                                                            
                                                                                                                                            
 Is a retry worth it?                                                                                                                       
                                                                                                                                            
 No — not as-is. Resubmitting the identical calldata will just revert again, because 2²⁵⁶ − 1 > 780,000 USDC will always be true. A retry   
 is only worth it after you fix the amount (and, if this really was meant to be a swap, after routing through an actual swap tool instead   
 of a raw transfer).                                                                                                                        
                                                                                                                                            
 What amount to change                                                                                                                      
                                                                                                                                            
 Change the amount from 115792089237316195423570985008687907853269984665640564039457584007913129639935 to the real intended value, in base  
 units (6 decimals) — not a max-uint sentinel. Two limits to respect:                                                                       
 - Your balance: up to 780,000,000,000 base units (780,000 USDC).                                                                           
 - The signed policy for USDC: maxPerTx: 20000000 base units = 20 USDC, maxDaily: 100000000 = 100 USDC.                                     
                                                                                                                                            
 So a valid amount is, for example, 20000000 (20 USDC) or anything ≤ that, depending on what you actually intended. If the goal was a swap, 
 don't hand-build a transfer — use the swap quote/execute path with the correct input amount.                                               
                                                                                                                                            
 I have not resubmitted the transaction and have not started a new swap; that requires a fresh approval window.                             


────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
                                                                                                                                            
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
~                                                                                                1.3% context · deepseek/deepseek-v4.1-flash
Sandbox ✓                                                                            Local Anvil · 0xf39F…2266 · 9899.9955 ETH · 780000 USDC
```
