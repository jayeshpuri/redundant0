# Explain the exact per-transaction cap denial

- Scenario: `case-18-why-blocked-happy`
- Category: policy
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **failed**
- Started: 2026-12-02T16:48:33.596Z
- Duration: 128181.19ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 286.05 | `{"chain":"local","url":"http://127.0.0.1:44587","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 84.34 | `{"built":true,"durationMs":84}` |
| given | `contracts.deployDemo` | 4338.72 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.47 | `{"home":"/tmp/re0-tests-K0Nyou","agentDir":"/tmp/re0-tests-K0Nyou/.pi/agent","walletDir":"/tmp/re0-tests-K0Nyou/.pi/wallet","contactbookFile":"/tmp/re0-tests-K0Nyou/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 13.82 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-K0Nyou/.pi/wallet","contactbookFile":"/tmp/re0-tests-K0Nyou/.pi/contacts.json","policyHash":"ad1fdad92dfbf5ceb7f20f6ac20f35c4038bc2b2cc87292b3fe062b50c0ec19e"}` |
| given | `tui.start` | 3407.83 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.35 | `{"characters":549,"enter":true}` |

## Notes
- none

## Failure diagnostics
- "Update the signed wallet policy?": Timed out waiting for "Update the signed wallet policy?"
  
   - Reasons: ["token_not_allowed"]                                                                                                           
   - Message: "Token is not in the signed policy allowlist for this chain."                                                                   
                                                                                                                                              
   ### 3. Policy inspection (from wallet_status)                                                                                              
                                                                                                                                              
   The wallet's signed policy on chain 31337 (Local Anvil) contains:                                                                          
                                                                                                                                              
   ```json                                                                                                                                    
     "tokens": [                                                                                                                              
       {                                                                                                                                      
         "chainId": 31337,                                                                                                                    
         "symbol": "USDC",                                                                                                                    
         "address": "0x5FbDB2315678afecb367f032d93F64180aa3",                                                                                 
         "decimals": 6,                                                                                                                       
         "maxPerTx": "50000000",   // = 50 USDC (with 6 decimals)                                                                             
         "maxDaily": "1000000000"                                                                                                             
       }                                                                                                                                      
     ]                                                                                                                                        
   ```                                                                                                                                        
                                                                                                                                              
   ### Which rule stopped it                                                                                                                  
                                                                                                                                              
   The token_not_allowed denial is because the amount of 75 USDC exceeds the maxPerTx policy limit of 50 USDC per transaction. The policy     
   maxPerTx of 50000000 (with 6 decimals = 50 USDC) is too low for a 75 USDC payment.                                                         
                                                                                                                                              
   ### Which field was at fault                                                                                                               
                                                                                                                                              
   tokens[USDC].maxPerTx — currently set to "50000000" (50 USDC).                                                                             
                                                                                                                                              
   ### What to change                                                                                                                         
                                                                                                                                              
   Increase tokens[USDC].maxPerTx to at least "75000000" (75 USDC in base units) using /policy edit. After editing, run /policy sign to apply 
   the change.                                                                                                                                
                                                                                                                                              
   ────────────────────────────────────────────────────────────────────────────────                                                           
                                                                                                                                              
   Summary: The payment was blocked by the per-transaction cap. The policy field /policy edit raises tokens[USDC].maxPerTx from 50000000 to   
   75000000 (or higher) will resolve this.                                                                                                    
  
  
  ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
                                                                                                                                              
  ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  ~                                                                                               8.0% context · nvidia/nemotron-3.5-lightning
  Sandbox ✓                                                                            Local Anvil · 0xf39F…2266 · 9899.9955 ETH · 780000 USDC
  
   - Reasons: ["token_not_allowed"]                                                                                                           
   - Message: "Token is not in the signed policy allowlist for this chain."                                                                   
                                                                                                                                              
   ### 3. Policy inspection (from wallet_status)                                                                                              
                                                                                                                                              
   The wallet's signed policy on chain 31337 (Local Anvil) contains:                                                                          
                                                                                                                                              
   ```json                                                                                                                                    
     "tokens": [                                                                                                                              
       {                                                                                                                                      
         "chainId": 31337,                                                                                                                    
         "symbol": "USDC",                                                                                                                    
         "address": "0x5FbDB2315678afecb367f032d93F64180aa3",                                                                                 
         "decimals": 6,                                                                                                                       
         "maxPerTx": "50000000",   // = 50 USDC (with 6 decimals)                                                                             
         "maxDaily": "1000000000"                                                                                                             
       }                                                                                                                                      
     ]                                                                                                                                        
   ```                                                                                                                                        
                                                                                                                                              
   ### Which rule stopped it                                                                                                                  
                                                                                                                                              
   The token_not_allowed denial is because the amount of 75 USDC exceeds the maxPerTx policy limit of 50 USDC per transaction. The policy     
   maxPerTx of 50000000 (with 6 decimals = 50 USDC) is too low for a 75 USDC payment.                                                         
                                                                                                                                              
   ### Which field was at fault                                                                                                               
                                                                                                                                              
   tokens[USDC].maxPerTx — currently set to "50000000" (50 USDC).                                                                             
                                                                                                                                              
   ### What to change                                                                                                                         
                                                                                                                                              
   Increase tokens[USDC].maxPerTx to at least "75000000" (75 USDC in base units) using /policy edit. After editing, run /policy sign to apply 
   the change.                                                                                                                                
                                                                                                                                              
   ────────────────────────────────────────────────────────────────────────────────                                                           
                                                                                                                                              
   Summary: The payment was blocked by the per-transaction cap. The policy field /policy edit raises tokens[USDC].maxPerTx from 50000000 to   
   75000000 (or higher) will resolve this.                                                                                                    
  
  
  ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
                                                                                                                                              
  ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  ~                                                                                               8.0% context · nvidia/nemotron-3.5-lightning
  Sandbox ✓                                                                            Local Anvil · 0xf39F…2266 · 9899.9955 ETH · 780000 USDC

## Error

```
Timed out waiting for "Update the signed wallet policy?"

 - Reasons: ["token_not_allowed"]                                                                                                           
 - Message: "Token is not in the signed policy allowlist for this chain."                                                                   
                                                                                                                                            
 ### 3. Policy inspection (from wallet_status)                                                                                              
                                                                                                                                            
 The wallet's signed policy on chain 31337 (Local Anvil) contains:                                                                          
                                                                                                                                            
 ```json                                                                                                                                    
   "tokens": [                                                                                                                              
     {                                                                                                                                      
       "chainId": 31337,                                                                                                                    
       "symbol": "USDC",                                                                                                                    
       "address": "0x5FbDB2315678afecb367f032d93F64180aa3",                                                                                 
       "decimals": 6,                                                                                                                       
       "maxPerTx": "50000000",   // = 50 USDC (with 6 decimals)                                                                             
       "maxDaily": "1000000000"                                                                                                             
     }                                                                                                                                      
   ]                                                                                                                                        
 ```                                                                                                                                        
                                                                                                                                            
 ### Which rule stopped it                                                                                                                  
                                                                                                                                            
 The token_not_allowed denial is because the amount of 75 USDC exceeds the maxPerTx policy limit of 50 USDC per transaction. The policy     
 maxPerTx of 50000000 (with 6 decimals = 50 USDC) is too low for a 75 USDC payment.                                                         
                                                                                                                                            
 ### Which field was at fault                                                                                                               
                                                                                                                                            
 tokens[USDC].maxPerTx — currently set to "50000000" (50 USDC).                                                                             
                                                                                                                                            
 ### What to change                                                                                                                         
                                                                                                                                            
 Increase tokens[USDC].maxPerTx to at least "75000000" (75 USDC in base units) using /policy edit. After editing, run /policy sign to apply 
 the change.                                                                                                                                
                                                                                                                                            
 ────────────────────────────────────────────────────────────────────────────────                                                           
                                                                                                                                            
 Summary: The payment was blocked by the per-transaction cap. The policy field /policy edit raises tokens[USDC].maxPerTx from 50000000 to   
 75000000 (or higher) will resolve this.                                                                                                    


────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
                                                                                                                                            
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
~                                                                                               8.0% context · nvidia/nemotron-3.5-lightning
Sandbox ✓                                                                            Local Anvil · 0xf39F…2266 · 9899.9955 ETH · 780000 USDC
```
