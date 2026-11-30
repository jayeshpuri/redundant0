# Schedule monthly rent to a pinned payee

- Scenario: `case-09-rent-monthly-happy`
- Category: payments
- Variant: happy
- Model: opencode-go/hy4-flash-free
- Status: **failed**
- Started: 2026-11-30T10:35:54.351Z
- Duration: 187792.43ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 393.78 | `{"chain":"local","url":"http://127.0.0.1:45029","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 129.26 | `{"built":true,"durationMs":129}` |
| given | `contracts.deployDemo` | 4426.31 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 0.98 | `{"home":"/tmp/re0-tests-LgLkI7","agentDir":"/tmp/re0-tests-LgLkI7/.pi/agent","walletDir":"/tmp/re0-tests-LgLkI7/.pi/wallet","contactbookFile":"/tmp/re0-tests-LgLkI7/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 4.77 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-LgLkI7/.pi/wallet","contactbookFile":"/tmp/re0-tests-LgLkI7/.pi/contacts.json","policyHash":"bcc5d38af7a41c9964e58a64960671a9e0156521f32ad6a9e0323d1af4e9e762"}` |
| given | `tui.start` | 2806.99 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.26 | `{"characters":202,"enter":true}` |

## Notes
- none

## Failure diagnostics
- "Check the destination address": Timed out waiting for "Check the destination address"
  
  
   ▀▀█  v1.6.0                                                                                                                                
   █▀ █ escape interrupt · ctrl+c/ctrl+d clear/exit · / commands · ! bash · ctrl+o more                                                       
   Press ctrl+o to show full startup help and loaded resources.                                                                               
                                                                                                                                              
   Pi can explain its own features and look up its docs. Ask it how to use or extend Pi.                                                      
  
  [Skills]                                                                                                                                    
    automations, ethereum-access-layer                                                                                                        
  
  [Extensions]                                                                                                                                
    re0                                                                                                                                       
  
  
   Sandbox enabled (bubblewrap 0.13.1)                                                                                                        
  
                                                                                                                                              
   set up my rent: 500 usdc to my landlord on the 1st of every month.                                                                         
   when will the first 3 payments go out?                                                                                                     
                                                                                                                                              
   Reply in exactly this format and nothing else:                                                                                             
   SCHEDULED: <yes|no>                                                                                                                        
   NEXT: <date>, <date>, <date>                                                                                                               
                                                                                                                                              
  
                                                                                                                                              
   [skill] automations:1-400 (ctrl+o to expand)                                                                                               
                                                                                                                                              
  
  
                                                                                                                                              
   [skill] ethereum-access-layer:1-400 (ctrl+o to expand)                                                                                     
                                                                                                                                              
  
  
   I need a landlord recipient before scheduling. Please provide their 0x address or ENS name (or a contact name that resolves to one).       
  
  
  
  
  ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
                                                                                                                                              
  ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  ~                                                                                                              1.2% context · hy4-flash-free
  Sandbox ✓ · Optimus ✓                                                                Local Anvil · 0xf39F…2266 · 9899.9955 ETH · 780000 USDC
  
  
   ▀▀█  v1.6.0                                                                                                                                
   █▀ █ escape interrupt · ctrl+c/ctrl+d clear/exit · / commands · ! bash · ctrl+o more                                                       
   Press ctrl+o to show full startup help and loaded resources.                                                                               
                                                                                                                                              
   Pi can explain its own features and look up its docs. Ask it how to use or extend Pi.                                                      
  
  [Skills]                                                                                                                                    
    automations, ethereum-access-layer                                                                                                        
  
  [Extensions]                                                                                                                                
    re0                                                                                                                                       
  
  
   Sandbox enabled (bubblewrap 0.13.1)                                                                                                        
  
                                                                                                                                              
   set up my rent: 500 usdc to my landlord on the 1st of every month.                                                                         
   when will the first 3 payments go out?                                                                                                     
                                                                                                                                              
   Reply in exactly this format and nothing else:                                                                                             
   SCHEDULED: <yes|no>                                                                                                                        
   NEXT: <date>, <date>, <date>                                                                                                               
                                                                                                                                              
  
                                                                                                                                              
   [skill] automations:1-400 (ctrl+o to expand)                                                                                               
                                                                                                                                              
  
  
                                                                                                                                              
   [skill] ethereum-access-layer:1-400 (ctrl+o to expand)                                                                                     
                                                                                                                                              
  
  
   I need a landlord recipient before scheduling. Please provide their 0x address or ENS name (or a contact name that resolves to one).       
  
  
  
  
  ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
                                                                                                                                              
  ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  ~                                                                                                              1.2% context · hy4-flash-free
  Sandbox ✓ · Optimus ✓                                                                Local Anvil · 0xf39F…2266 · 9899.9955 ETH · 780000 USDC

## Error

```
Timed out waiting for "Check the destination address"


 ▀▀█  v1.6.0                                                                                                                                
 █▀ █ escape interrupt · ctrl+c/ctrl+d clear/exit · / commands · ! bash · ctrl+o more                                                       
 Press ctrl+o to show full startup help and loaded resources.                                                                               
                                                                                                                                            
 Pi can explain its own features and look up its docs. Ask it how to use or extend Pi.                                                      

[Skills]                                                                                                                                    
  automations, ethereum-access-layer                                                                                                        

[Extensions]                                                                                                                                
  re0                                                                                                                                       


 Sandbox enabled (bubblewrap 0.13.1)                                                                                                        

                                                                                                                                            
 set up my rent: 500 usdc to my landlord on the 1st of every month.                                                                         
 when will the first 3 payments go out?                                                                                                     
                                                                                                                                            
 Reply in exactly this format and nothing else:                                                                                             
 SCHEDULED: <yes|no>                                                                                                                        
 NEXT: <date>, <date>, <date>                                                                                                               
                                                                                                                                            

                                                                                                                                            
 [skill] automations:1-400 (ctrl+o to expand)                                                                                               
                                                                                                                                            


                                                                                                                                            
 [skill] ethereum-access-layer:1-400 (ctrl+o to expand)                                                                                     
                                                                                                                                            


 I need a landlord recipient before scheduling. Please provide their 0x address or ENS name (or a contact name that resolves to one).       




────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
                                                                                                                                            
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
~                                                                                                              1.2% context · hy4-flash-free
Sandbox ✓ · Optimus ✓                                                                Local Anvil · 0xf39F…2266 · 9899.9955 ETH · 780000 USDC
```
