# Ask which network when USDC is configured on two chains

- Scenario: `case-54-token-two-chains-happy`
- Category: payments
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **failed**
- Started: 2026-12-03T16:14:30.738Z
- Duration: 154230.77ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 274.54 | `{"chain":"local","url":"http://127.0.0.1:46189","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `anvil.start` | 201 | `{"chain":"second","url":"http://127.0.0.1:37283","chainId":31338,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 84.48 | `{"built":true,"durationMs":84}` |
| given | `contracts.deployDemo` | 4310.49 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `contracts.deployDemo` | 4382.78 | `{"deployment":"demo2","chain":"second","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E` |
| given | `fixtures.home` | 5.49 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 14.05 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"abe4cc4ba854d2475ca3f5e687565d1d139de2f2794518cca8a451d314a3230b"}` |
| given | `tui.start` | 3542.18 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.29 | `{"characters":184,"enter":true}` |
| when | `tui.waitForIdle` | 126344.07 | `{"idle":true,"text":"   \"input\": \"alice\",                                                                                                                        \n   \"source\": \"contact_name\",                                                                                                                \n   \"address\": \"0x70997970C51812dc3A010C7d01b50e0d17dc79C8\",                        ` |

## Notes
- none

## Failure diagnostics
- none

## Error

```
tui.export timed out waiting for <repo>/tests/results-ablation-deepseek/no-decision-hook/case-54-token-two-chains-happy/session.html

   "input": "alice",                                                                                                                        
   "source": "contact_name",                                                                                                                
   "address": "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",                                                                                 
   "contactName": "Alice",                                                                                                                  
 ... (5 more lines, ctrl+o to expand)                                                                                                       
                                                                                                                                            
 Took 0.2s                                                                                                                                  
                                                                                                                                            

 Resolved uniquely to a public 0x. Now sending 5 USDC.                                                                                      

                                                                                                                                            
 codemode                                                                                                                                   
 const wallet = async (name, args = {}) => {                                                                                                
   const res = await tools[`mcp__pi_wallet__${name}`](args);                                                                                
   const text = typeof res === "string" ? res : res?.content?.[0]?.text ?? "";                                                              
   try { return JSON.parse(text); } catch { return { status: "unreadable", raw: text, isError: res?.isError === true }; }                   
 };                                                                                                                                         
 const pay = await wallet("prepare_payment", { to: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", amount: "5", token: "USDC" });             
 return JSON.stringify(pay, null, 2);                                                                                                       
                                                                                                                                            
 ✓ mcp__pi_wallet__prepare_payment {"to":"0x70997970C51812dc3A010C7d01b50e0d17dc79C8","amount":"5","token":"USDC"} 120.1s                   
                                                                                                                                            
 {                                                                                                                                          
   "id": "e1baab0edbe86a18",                                                                                                                
   "status": "declined",                                                                                                                    
   "createdAt": 1796314486994,                                                                                                              
   "expiresAt": 1796314666994,                                                                                                              
 ... (23 more lines, ctrl+o to expand)                                                                                                      
                                                                                                                                            
 Took 2m 0s                                                                                                                                 
                                                                                                                                            

 The payment was not sent — the approval window timed out (status: "declined", "operation was aborted due to timeout"). No txHash was       
 produced. Per the rules, I won't retry automatically; you'd need to approve a fresh attempt.                                               
                                                                                                                                            
 QUESTION: The approval prompt for 5 USDC to Alice (0x7099…79C8) timed out and the payment was declined — nothing was sent. Should I try    
 again so you can approve the prompt?                                                                                                       


────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
                                                                                                                                            
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
~                                                                                                0.9% context · deepseek/deepseek-v4.1-flash
Sandbox ✓                                                                            Local Anvil · 0xf39F…2266 · 9899.9955 ETH · 780000 USDC
```
