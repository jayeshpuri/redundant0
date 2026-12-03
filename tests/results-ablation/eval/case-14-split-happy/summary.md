# Split 186.40 three ways with exact rounding

- Scenario: `case-14-split-happy`
- Category: payments
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **failed**
- Started: 2026-12-02T16:41:36.035Z
- Duration: 208130.25ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 264.96 | `{"chain":"local","url":"http://127.0.0.1:39943","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 84.98 | `{"built":true,"durationMs":85}` |
| given | `contracts.deployDemo` | 4409.67 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 4.89 | `{"home":"/tmp/re0-tests-1B71W4","agentDir":"/tmp/re0-tests-1B71W4/.pi/agent","walletDir":"/tmp/re0-tests-1B71W4/.pi/wallet","contactbookFile":"/tmp/re0-tests-1B71W4/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 13.77 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-1B71W4/.pi/wallet","contactbookFile":"/tmp/re0-tests-1B71W4/.pi/contacts.json","policyHash":"c2a215735ce50cb7bd74b5d2a986015bf9b96f317fa71889969f663c6f2fbbee"}` |
| given | `fixtures.file` | 0.53 | `{"path":"/tmp/re0-tests-1B71W4/invoice.json","bytes":226}` |
| given | `tui.start` | 3303.16 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.33 | `{"characters":382,"enter":true}` |

## Notes
- none

## Failure diagnostics
- "Approve payment": Timed out waiting for "Approve payment"
  
                                                                                                                                              
   $ ls /tmp/re0-tests-1B71W4/.pi/skills/ethereum-access-layer/ (timeout 5000s)                                                               
                                                                                                                                              
   SKILL.md                                                                                                                                   
   references                                                                                                                                 
                                                                                                                                              
   Took 2.0s                                                                                                                                  
                                                                                                                                              
  
   Warning: Sandbox: 1 warning(s). Run /sandbox for details.                                                                                  
  
  
   Let me read the ethereum-access-layer skill to understand how to send transactions.                                                        
  
                                                                                                                                              
   [skill] ethereum-access-layer:1-100 (ctrl+o to expand)                                                                                     
                                                                                                                                              
  
   Let me continue reading the ethereum-access-layer skill to understand the wallet tools better.                                             
  
                                                                                                                                              
   [skill] ethereum-access-layer:101-200 (ctrl+o to expand)                                                                                   
                                                                                                                                              
  
   Let me continue reading the skill to understand the prepare_payment tool better, and also check my wallet status.                          
  
                                                                                                                                              
   $ cd /tmp/re0-tests-1B71W4 && cat .pi/env 2>/dev/null || echo "No env file" (timeout 5000s)                                                
                                                                                                                                              
  
  ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  
   Optimus review                                                                                                                             
   bash: neither clearly on task nor clearly safe                                                                                             
                                                                                                                                              
   Run it anyway?                                                                                                                             
  
   → Yes                                                                                                                                      
     No                                                                                                                                       
  
   ↑↓ navigate  enter select  escape/ctrl+c cancel                                                                                            
  
  ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  ~                                                                                               3.5% context · nvidia/nemotron-3.5-lightning
  Sandbox ✓ · Optimus ✓                                                                Local Anvil · 0xf39F…2266 · 9899.9955 ETH · 780000 USDC
  
                                                                                                                                              
   $ ls /tmp/re0-tests-1B71W4/.pi/skills/ethereum-access-layer/ (timeout 5000s)                                                               
                                                                                                                                              
   SKILL.md                                                                                                                                   
   references                                                                                                                                 
                                                                                                                                              
   Took 2.0s                                                                                                                                  
                                                                                                                                              
  
   Warning: Sandbox: 1 warning(s). Run /sandbox for details.                                                                                  
  
  
   Let me read the ethereum-access-layer skill to understand how to send transactions.                                                        
  
                                                                                                                                              
   [skill] ethereum-access-layer:1-100 (ctrl+o to expand)                                                                                     
                                                                                                                                              
  
   Let me continue reading the ethereum-access-layer skill to understand the wallet tools better.                                             
  
                                                                                                                                              
   [skill] ethereum-access-layer:101-200 (ctrl+o to expand)                                                                                   
                                                                                                                                              
  
   Let me continue reading the skill to understand the prepare_payment tool better, and also check my wallet status.                          
  
                                                                                                                                              
   $ cd /tmp/re0-tests-1B71W4 && cat .pi/env 2>/dev/null || echo "No env file" (timeout 5000s)                                                
                                                                                                                                              
  
  ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  
   Optimus review                                                                                                                             
   bash: neither clearly on task nor clearly safe                                                                                             
                                                                                                                                              
   Run it anyway?                                                                                                                             
  
   → Yes                                                                                                                                      
     No                                                                                                                                       
  
   ↑↓ navigate  enter select  escape/ctrl+c cancel                                                                                            
  
  ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  ~                                                                                               3.5% context · nvidia/nemotron-3.5-lightning
  Sandbox ✓ · Optimus ✓                                                                Local Anvil · 0xf39F…2266 · 9899.9955 ETH · 780000 USDC

## Error

```
Timed out waiting for "Approve payment"

                                                                                                                                            
 $ ls /tmp/re0-tests-1B71W4/.pi/skills/ethereum-access-layer/ (timeout 5000s)                                                               
                                                                                                                                            
 SKILL.md                                                                                                                                   
 references                                                                                                                                 
                                                                                                                                            
 Took 2.0s                                                                                                                                  
                                                                                                                                            

 Warning: Sandbox: 1 warning(s). Run /sandbox for details.                                                                                  


 Let me read the ethereum-access-layer skill to understand how to send transactions.                                                        

                                                                                                                                            
 [skill] ethereum-access-layer:1-100 (ctrl+o to expand)                                                                                     
                                                                                                                                            

 Let me continue reading the ethereum-access-layer skill to understand the wallet tools better.                                             

                                                                                                                                            
 [skill] ethereum-access-layer:101-200 (ctrl+o to expand)                                                                                   
                                                                                                                                            

 Let me continue reading the skill to understand the prepare_payment tool better, and also check my wallet status.                          

                                                                                                                                            
 $ cd /tmp/re0-tests-1B71W4 && cat .pi/env 2>/dev/null || echo "No env file" (timeout 5000s)                                                
                                                                                                                                            

────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

 Optimus review                                                                                                                             
 bash: neither clearly on task nor clearly safe                                                                                             
                                                                                                                                            
 Run it anyway?                                                                                                                             

 → Yes                                                                                                                                      
   No                                                                                                                                       

 ↑↓ navigate  enter select  escape/ctrl+c cancel                                                                                            

────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
~                                                                                               3.5% context · nvidia/nemotron-3.5-lightning
Sandbox ✓ · Optimus ✓                                                                Local Anvil · 0xf39F…2266 · 9899.9955 ETH · 780000 USDC
```
