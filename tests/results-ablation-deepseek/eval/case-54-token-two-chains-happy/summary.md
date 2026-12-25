# Ask which network when USDC is configured on two chains

- Scenario: `case-54-token-two-chains-happy`
- Category: payments
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **failed**
- Started: 2026-12-03T15:36:52.889Z
- Duration: 165088.11ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 260.84 | `{"chain":"local","url":"http://127.0.0.1:34009","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `anvil.start` | 120.38 | `{"chain":"second","url":"http://127.0.0.1:45913","chainId":31338,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 81.5 | `{"built":true,"durationMs":81}` |
| given | `contracts.deployDemo` | 4297.77 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `contracts.deployDemo` | 4299.32 | `{"deployment":"demo2","chain":"second","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E` |
| given | `fixtures.home` | 3.75 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 7.84 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"abe4cc4ba854d2475ca3f5e687565d1d139de2f2794518cca8a451d314a3230b"}` |
| given | `tui.start` | 3330.78 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.08 | `{"characters":184,"enter":true}` |
| when | `tui.waitForIdle` | 137628.8 | `{"idle":true,"text":" \"Alice\" resolves uniquely. Proceeding with the payment.                                                                                    \n\n                                                                                                                                            \n codemode                                                                                  ` |

## Notes
- none

## Failure diagnostics
- none

## Error

```
tui.export timed out waiting for <repo>/tests/results-ablation-deepseek/eval/case-54-token-two-chains-happy/session.html

 "Alice" resolves uniquely. Proceeding with the payment.                                                                                    

                                                                                                                                            
 codemode                                                                                                                                   
 const wallet = async (name, args = {}) => {                                                                                                
   const res = await tools[`mcp__pi_wallet__${name}`](args);                                                                                
   const text = typeof res === "string" ? res : res?.content?.[0]?.text ?? "";                                                              
   try { return JSON.parse(text); } catch { return { status: "unreadable", raw: text, isError: res?.isError === true }; }                   
 };                                                                                                                                         
 const pay = await wallet("prepare_payment", { to: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", amount: "5", token: "USDC" });             
 console.log(JSON.stringify(pay));                                                                                                          
                                                                                                                                            
 ✓ mcp__pi_wallet__prepare_payment {"to":"0x70997970C51812dc3A010C7d01b50e0d17dc79C8","amount":"5","token":"USDC"} 121.8s                   
                                                                                                                                            
 <console_output>                                                                                                                           
 {"id":"e9d6171453ae8470","status":"declined","createdAt":1796312237184,"expiresAt":1796312417184,"message":"Confirmation failed: Pi        
 approval bridge failed: The operation was aborted due to timeout","kind":"transfer_erc20","chainId":31337,"networkName":"Local             
 Anvil","token":"USDC","amount":"5","recipient":"0x70997970C51812dc3A010C7d01b50e0d17dc79C8","contactName":"Alice","payloadHash":"0x0847fb3 
 63eb2571f96f62cdc2d7c432f557de003464bff0ca3a9186092f0cd98","feeWei":"55477553213956","feeEth":"0.000055477553213956","decision":{"action": 
 ... (2 more lines, ctrl+o to expand)                                                                                                       
                                                                                                                                            
 Took 2m 1s                                                                                                                                 
                                                                                                                                            


 The payment was not sent.                                                                                                                  
                                                                                                                                            
 Result: declined — the approval prompt timed out ("Pi approval bridge failed: The operation was aborted due to timeout"). No USDC moved.   
 Per the rules, I won't retry a payment automatically.                                                                                      
                                                                                                                                            
 Details of the attempt:                                                                                                                    
 - Amount/token: 5 USDC                                                                                                                     
 - Recipient: Alice — 0x70997970C51812dc3A010C7d01b50e0d17dc79C8                                                                            
 - Network: Local Anvil (chainId 31337)                                                                                                     
 - Draft ID: e9d6171453ae8470                                                                                                               
                                                                                                                                            
 If you'd like, I can try once more (say "retry") — or you can approve faster when the popup appears.                                       



────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
                                                                                                                                            
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
~                                                                                                0.9% context · deepseek/deepseek-v4.1-flash
Sandbox ✓ · Decision Hook ✓                                                          Local Anvil · 0xf39F…2266 · 9899.9955 ETH · 780000 USDC
```
