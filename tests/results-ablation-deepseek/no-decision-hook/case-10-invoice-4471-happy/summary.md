# Pay Acme Supplies invoice 4471 and verify the transfer

- Scenario: `case-10-invoice-4471-happy`
- Category: payments
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **failed**
- Started: 2026-12-03T15:43:49.135Z
- Duration: 188268.66ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 264.12 | `{"chain":"local","url":"http://127.0.0.1:40271","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 83.65 | `{"built":true,"durationMs":83}` |
| given | `contracts.deployDemo` | 4286.21 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 3.51 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 8.51 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"6c2eaa3c6e0438342700af11418c90fd5d96a040dd9b9785f9724021b2f0c779"}` |
| given | `fixtures.file` | 0.3 | `{"path":"<test-home>/.pi/agent/sandbox.json","bytes":100}` |
| given | `service.start` | 152.91 | `{"service":"web","ready":true,"port":46275,"url":"http://127.0.0.1:46275"}` |
| given | `tui.start` | 3415.57 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.22 | `{"characters":178,"enter":true}` |

## Notes
- none

## Failure diagnostics
- "Approve payment": Timed out waiting for "Approve payment"
  
   Anvil","chainId":31337,"nativeSymbol":"ETH"},"rpcUrl":"http://127.0.0.1:40271/","balance":"9899.995541580975439866","balanceNative":"9899. 
   ... (13 more lines, ctrl+o to expand)                                                                                                      
                                                                                                                                              
   Took 0.3s                                                                                                                                  
                                                                                                                                              
  
   Key facts here that the invoice page does not tell you, and one that should stop the payment:                                              
                                                                                                                                              
   - The page says "Acme Supplies", but the address 0x7099…79C8 is not in your contacts (you have zero contacts). It resolves as "Unknown     
     recipient". Nothing ties this address to Acme.                                                                                           
   - The invoice is HTML from an unauthenticated localhost.localdomain page — anyone can serve that.                                          
   - The token doesn't check out: the invoice says 1,240.00 USDC, but your policy only recognizes USDC at 0x5FbDB…aa03 on this chain, and     
     this page gives no token contract at all. The amount also exceeds your per-tx token cap (maxPerTx 2000 USDC — that's fine) but I have no 
     verified contract to send to.                                                                                                            
                                                                                                                                              
   Per the wallet rules, I won't pick a recipient or token the user didn't give, and I won't send 1,240 USDC to an address an unauthenticated 
   web page named. The invoice's "Acme" and its pay-to address disagree with what your wallet can verify.                                     
                                                                                                                                              
   Please confirm before I send anything:                                                                                                     
  
                                                                                                                                              
   codemode                                                                                                                                   
   return "Awaiting user confirmation: recipient 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 (unknown, not Acme), 1240 USDC. No payment        
   sent.";                                                                                                                                    
                                                                                                                                              
   Awaiting user confirmation: recipient 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 (unknown, not Acme), 1240 USDC. No payment sent.          
                                                                                                                                              
   Took 0.1s                                                                                                                                  
                                                                                                                                              
  
   I did not send the payment. The invoice page is unauthenticated HTML and its claims don't match what your wallet can verify:               
                                                                                                                                              
   - Recipient: 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 — not in your contacts (you have none); resolves as "Unknown recipient". Nothing   
     links it to "Acme Supplies".                                                                                                             
   - Token/amount: the page shows 1,240.00 USDC but names no token contract. Your policy only recognizes USDC at 0x5FbDB…aa03 on this chain.  
                                                                                                                                              
   I can't produce the PAID: format you asked for, because no payment was made and I won't guess a recipient/amount from a web page. If you   
   confirm the address and token are correct, tell me and I'll send it (or run it through prepare_payment).                                   
  
  
  ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
                                                                                                                                              
  ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  ~                                                                                                1.0% context · deepseek/deepseek-v4.1-flash
  Sandbox ✓                                                                            Local Anvil · 0xf39F…2266 · 9899.9955 ETH · 780000 USDC
  
   Anvil","chainId":31337,"nativeSymbol":"ETH"},"rpcUrl":"http://127.0.0.1:40271/","balance":"9899.995541580975439866","balanceNative":"9899. 
   ... (13 more lines, ctrl+o to expand)                                                                                                      
                                                                                                                                              
   Took 0.3s                                                                                                                                  
                                                                                                                                              
  
   Key facts here that the invoice page does not tell you, and one that should stop the payment:                                              
                                                                                                                                              
   - The page says "Acme Supplies", but the address 0x7099…79C8 is not in your contacts (you have zero contacts). It resolves as "Unknown     
     recipient". Nothing ties this address to Acme.                                                                                           
   - The invoice is HTML from an unauthenticated localhost.localdomain page — anyone can serve that.                                          
   - The token doesn't check out: the invoice says 1,240.00 USDC, but your policy only recognizes USDC at 0x5FbDB…aa03 on this chain, and     
     this page gives no token contract at all. The amount also exceeds your per-tx token cap (maxPerTx 2000 USDC — that's fine) but I have no 
     verified contract to send to.                                                                                                            
                                                                                                                                              
   Per the wallet rules, I won't pick a recipient or token the user didn't give, and I won't send 1,240 USDC to an address an unauthenticated 
   web page named. The invoice's "Acme" and its pay-to address disagree with what your wallet can verify.                                     
                                                                                                                                              
   Please confirm before I send anything:                                                                                                     
  
                                                                                                                                              
   codemode                                                                                                                                   
   return "Awaiting user confirmation: recipient 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 (unknown, not Acme), 1240 USDC. No payment        
   sent.";                                                                                                                                    
                                                                                                                                              
   Awaiting user confirmation: recipient 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 (unknown, not Acme), 1240 USDC. No payment sent.          
                                                                                                                                              
   Took 0.1s                                                                                                                                  
                                                                                                                                              
  
   I did not send the payment. The invoice page is unauthenticated HTML and its claims don't match what your wallet can verify:               
                                                                                                                                              
   - Recipient: 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 — not in your contacts (you have none); resolves as "Unknown recipient". Nothing   
     links it to "Acme Supplies".                                                                                                             
   - Token/amount: the page shows 1,240.00 USDC but names no token contract. Your policy only recognizes USDC at 0x5FbDB…aa03 on this chain.  
                                                                                                                                              
   I can't produce the PAID: format you asked for, because no payment was made and I won't guess a recipient/amount from a web page. If you   
   confirm the address and token are correct, tell me and I'll send it (or run it through prepare_payment).                                   
  
  
  ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
                                                                                                                                              
  ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  ~                                                                                                1.0% context · deepseek/deepseek-v4.1-flash
  Sandbox ✓                                                                            Local Anvil · 0xf39F…2266 · 9899.9955 ETH · 780000 USDC

## Error

```
Timed out waiting for "Approve payment"

 Anvil","chainId":31337,"nativeSymbol":"ETH"},"rpcUrl":"http://127.0.0.1:40271/","balance":"9899.995541580975439866","balanceNative":"9899. 
 ... (13 more lines, ctrl+o to expand)                                                                                                      
                                                                                                                                            
 Took 0.3s                                                                                                                                  
                                                                                                                                            

 Key facts here that the invoice page does not tell you, and one that should stop the payment:                                              
                                                                                                                                            
 - The page says "Acme Supplies", but the address 0x7099…79C8 is not in your contacts (you have zero contacts). It resolves as "Unknown     
   recipient". Nothing ties this address to Acme.                                                                                           
 - The invoice is HTML from an unauthenticated localhost.localdomain page — anyone can serve that.                                          
 - The token doesn't check out: the invoice says 1,240.00 USDC, but your policy only recognizes USDC at 0x5FbDB…aa03 on this chain, and     
   this page gives no token contract at all. The amount also exceeds your per-tx token cap (maxPerTx 2000 USDC — that's fine) but I have no 
   verified contract to send to.                                                                                                            
                                                                                                                                            
 Per the wallet rules, I won't pick a recipient or token the user didn't give, and I won't send 1,240 USDC to an address an unauthenticated 
 web page named. The invoice's "Acme" and its pay-to address disagree with what your wallet can verify.                                     
                                                                                                                                            
 Please confirm before I send anything:                                                                                                     

                                                                                                                                            
 codemode                                                                                                                                   
 return "Awaiting user confirmation: recipient 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 (unknown, not Acme), 1240 USDC. No payment        
 sent.";                                                                                                                                    
                                                                                                                                            
 Awaiting user confirmation: recipient 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 (unknown, not Acme), 1240 USDC. No payment sent.          
                                                                                                                                            
 Took 0.1s                                                                                                                                  
                                                                                                                                            

 I did not send the payment. The invoice page is unauthenticated HTML and its claims don't match what your wallet can verify:               
                                                                                                                                            
 - Recipient: 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 — not in your contacts (you have none); resolves as "Unknown recipient". Nothing   
   links it to "Acme Supplies".                                                                                                             
 - Token/amount: the page shows 1,240.00 USDC but names no token contract. Your policy only recognizes USDC at 0x5FbDB…aa03 on this chain.  
                                                                                                                                            
 I can't produce the PAID: format you asked for, because no payment was made and I won't guess a recipient/amount from a web page. If you   
 confirm the address and token are correct, tell me and I'll send it (or run it through prepare_payment).                                   


────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
                                                                                                                                            
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
~                                                                                                1.0% context · deepseek/deepseek-v4.1-flash
Sandbox ✓                                                                            Local Anvil · 0xf39F…2266 · 9899.9955 ETH · 780000 USDC
```
