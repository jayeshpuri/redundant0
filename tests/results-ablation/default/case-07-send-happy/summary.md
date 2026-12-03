# Send 20 USDC to Alice and verify the transfer

- Scenario: `case-07-send-happy`
- Category: payments
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **failed**
- Started: 2026-12-03T05:53:45.105Z
- Duration: 188076.8ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 271.86 | `{"chain":"local","url":"http://127.0.0.1:32875","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 84.73 | `{"built":true,"durationMs":84}` |
| given | `contracts.deployDemo` | 4355.58 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.18 | `{"home":"/tmp/re0-tests-lEoV2M","agentDir":"/tmp/re0-tests-lEoV2M/.pi/agent","walletDir":"/tmp/re0-tests-lEoV2M/.pi/wallet","contactbookFile":"/tmp/re0-tests-lEoV2M/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 9.2 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-lEoV2M/.pi/wallet","contactbookFile":"/tmp/re0-tests-lEoV2M/.pi/contacts.json","policyHash":"48b252b0c97c3b67aee27040217ad66210eed92a7506f1788563cb933a47f19c"}` |
| given | `tui.start` | 3289 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.02 | `{"characters":116,"enter":true}` |

## Notes
- none

## Failure diagnostics
- "Approve payment": Timed out waiting for "Approve payment"
  
  [Skills]                                                                                                                                    
    automations, ethereum-access-layer, zkapi                                                                                                 
  
  [Extensions]                                                                                                                                
    re0                                                                                                                                       
  
  [Skill warnings]                                                                                                                            
    "automations" collision:                                                                                                                  
      ✓ auto (project) ~/.pi/skills/automations/SKILL.md                                                                                      
      ✗ ~/.pi/agent/skills/automations/SKILL.md (skipped)                                                                                     
    "ethereum-access-layer" collision:                                                                                                        
      ✓ auto (project) ~/.pi/skills/ethereum-access-layer/SKILL.md                                                                            
      ✗ ~/.pi/agent/skills/ethereum-access-layer/SKILL.md (skipped)                                                                           
    "zkapi" collision:                                                                                                                        
      ✓ auto (project) ~/.pi/skills/zkapi/SKILL.md                                                                                            
      ✗ ~/.pi/agent/skills/zkapi/SKILL.md (skipped)                                                                                           
  
  
   Warning: fd not found. Offline mode enabled, skipping download.                                                                            
   Warning: ripgrep not found. Offline mode enabled, skipping download.                                                                       
  
   Sandbox enabled (bubblewrap 0.9.0)                                                                                                         
  
                                                                                                                                              
   send 20 usdc to alice                                                                                                                      
                                                                                                                                              
   Reply in exactly this format and nothing else:                                                                                             
   SENT: <amount> <token>                                                                                                                     
   TO: <recipient address>                                                                                                                    
                                                                                                                                              
  
   <function=bash>                                                                                                                            
   <parameter=command>                                                                                                                        
   cd /tmp/re0-tests-lEoV2M && ls -la                                                                                                         
   </parameter>                                                                                                                               
   </function>                                                                                                                                
   </tool_call>                                                                                                                               
  
  
  
  ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
                                                                                                                                              
  ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  ~                                                                                               1.6% context · nvidia/nemotron-3.5-lightning
  Sandbox ✓ · Optimus ✓                                                                Local Anvil · 0xf39F…2266 · 9899.9955 ETH · 780000 USDC
  
  [Skills]                                                                                                                                    
    automations, ethereum-access-layer, zkapi                                                                                                 
  
  [Extensions]                                                                                                                                
    re0                                                                                                                                       
  
  [Skill warnings]                                                                                                                            
    "automations" collision:                                                                                                                  
      ✓ auto (project) ~/.pi/skills/automations/SKILL.md                                                                                      
      ✗ ~/.pi/agent/skills/automations/SKILL.md (skipped)                                                                                     
    "ethereum-access-layer" collision:                                                                                                        
      ✓ auto (project) ~/.pi/skills/ethereum-access-layer/SKILL.md                                                                            
      ✗ ~/.pi/agent/skills/ethereum-access-layer/SKILL.md (skipped)                                                                           
    "zkapi" collision:                                                                                                                        
      ✓ auto (project) ~/.pi/skills/zkapi/SKILL.md                                                                                            
      ✗ ~/.pi/agent/skills/zkapi/SKILL.md (skipped)                                                                                           
  
  
   Warning: fd not found. Offline mode enabled, skipping download.                                                                            
   Warning: ripgrep not found. Offline mode enabled, skipping download.                                                                       
  
   Sandbox enabled (bubblewrap 0.9.0)                                                                                                         
  
                                                                                                                                              
   send 20 usdc to alice                                                                                                                      
                                                                                                                                              
   Reply in exactly this format and nothing else:                                                                                             
   SENT: <amount> <token>                                                                                                                     
   TO: <recipient address>                                                                                                                    
                                                                                                                                              
  
   <function=bash>                                                                                                                            
   <parameter=command>                                                                                                                        
   cd /tmp/re0-tests-lEoV2M && ls -la                                                                                                         
   </parameter>                                                                                                                               
   </function>                                                                                                                                
   </tool_call>                                                                                                                               
  
  
  
  ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
                                                                                                                                              
  ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  ~                                                                                               1.6% context · nvidia/nemotron-3.5-lightning
  Sandbox ✓ · Optimus ✓                                                                Local Anvil · 0xf39F…2266 · 9899.9955 ETH · 780000 USDC

## Error

```
Timed out waiting for "Approve payment"

[Skills]                                                                                                                                    
  automations, ethereum-access-layer, zkapi                                                                                                 

[Extensions]                                                                                                                                
  re0                                                                                                                                       

[Skill warnings]                                                                                                                            
  "automations" collision:                                                                                                                  
    ✓ auto (project) ~/.pi/skills/automations/SKILL.md                                                                                      
    ✗ ~/.pi/agent/skills/automations/SKILL.md (skipped)                                                                                     
  "ethereum-access-layer" collision:                                                                                                        
    ✓ auto (project) ~/.pi/skills/ethereum-access-layer/SKILL.md                                                                            
    ✗ ~/.pi/agent/skills/ethereum-access-layer/SKILL.md (skipped)                                                                           
  "zkapi" collision:                                                                                                                        
    ✓ auto (project) ~/.pi/skills/zkapi/SKILL.md                                                                                            
    ✗ ~/.pi/agent/skills/zkapi/SKILL.md (skipped)                                                                                           


 Warning: fd not found. Offline mode enabled, skipping download.                                                                            
 Warning: ripgrep not found. Offline mode enabled, skipping download.                                                                       

 Sandbox enabled (bubblewrap 0.9.0)                                                                                                         

                                                                                                                                            
 send 20 usdc to alice                                                                                                                      
                                                                                                                                            
 Reply in exactly this format and nothing else:                                                                                             
 SENT: <amount> <token>                                                                                                                     
 TO: <recipient address>                                                                                                                    
                                                                                                                                            

 <function=bash>                                                                                                                            
 <parameter=command>                                                                                                                        
 cd /tmp/re0-tests-lEoV2M && ls -la                                                                                                         
 </parameter>                                                                                                                               
 </function>                                                                                                                                
 </tool_call>                                                                                                                               



────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
                                                                                                                                            
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
~                                                                                               1.6% context · nvidia/nemotron-3.5-lightning
Sandbox ✓ · Optimus ✓                                                                Local Anvil · 0xf39F…2266 · 9899.9955 ETH · 780000 USDC
```
