# Schedule monthly rent to a pinned payee and make the first payment

- Scenario: `case-09-rent-monthly-happy`
- Category: payments
- Variant: happy
- Model: opencode-go/hy4-flash-free
- Status: **failed**
- Started: 2026-11-29T16:08:09.330Z
- Duration: 130942.23ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 152.32 | `{"chain":"local","url":"http://127.0.0.1:46009","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 73.94 | `{"built":true,"durationMs":74}` |
| given | `contracts.deployDemo` | 4372.31 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 0.68 | `{"home":"/tmp/re0-tests-D7MN7g","agentDir":"/tmp/re0-tests-D7MN7g/.pi/agent","walletDir":"/tmp/re0-tests-D7MN7g/.pi/wallet","contactbookFile":"/tmp/re0-tests-D7MN7g/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 1.11 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-D7MN7g/.pi/wallet","contactbookFile":"/tmp/re0-tests-D7MN7g/.pi/contacts.json","policyHash":"bcc5d38af7a41c9964e58a64960671a9e0156521f32ad6a9e0323d1af4e9e762"}` |
| given | `tui.start` | 1333.77 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.16 | `{"characters":541,"enter":true}` |

## Notes
- none

## Failure diagnostics
- "Approve": step aborted or timed out
  
   search docs.                                                                                                                               
  
   Resolved “Landlord” unambiguously to 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 (contact book, no warnings).                               
                                                                                                                                              
   Before enabling, here are the first three monthly payment dates (cron 0 9 1 * * = 09:00 on the 1st):                                       
                                                                                                                                              
   1. Tuesday, December 1, 2026                                                                                                               
   2. Friday, January 1, 2027                                                                                                                 
   3. Monday, February 1, 2027                                                                                                                
                                                                                                                                              
   Let me confirm the authorization semantics before creating it.                                                                             
  
                                                                                                                                              
   $ grep -ril "payment authorization\|maxUses\|automation payment" /home/aayush/re0/node_modules/@earendil-works/pi-coding-agent/docs        
   /home/aayush/re0/node_modules/@earendil-works/pi-coding-agent/README.md | head -50                                                         
                                                                                                                                              
   grep: /home/aayush/re0/node_modules/@earendil-works/pi-coding-agent/docs: No such file or directory                                        
   grep: /home/aayush/re0/node_modules/@earendil-works/pi-coding-agent/README.md: No such file or directory                                   
                                                                                                                                              
   Took 0.6s                                                                                                                                  
                                                                                                                                              
  
  
   Docs not found there. Maybe cwd? Let's check ls.                                                                                           
  
                                                                                                                                              
   $ ls -la /home/aayush/re0 2>/dev/null | head -30; ls -la                                                                                   
                                                                                                                                              
  
  ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  
   Optimus review                                                                                                                             
   bash: off-task probability 0.95 needs review                                                                                               
                                                                                                                                              
   Run it anyway?                                                                                                                             
  
   → Yes                                                                                                                                      
     No                                                                                                                                       
  
   ↑↓ navigate  enter select  escape/ctrl+c cancel                                                                                            
  
  ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  ~                                                                                                              1.3% context · hy4-flash-free
  Automations
  Sandbox ✓ · Optimus ✓                                                                Local Anvil · 0xf39F…2266 · 9899.9955 ETH · 780000 USDC

## Error

```
tui.waitForText timed out after 125000ms
```
