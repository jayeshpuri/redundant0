# Ask which network when USDC is configured on two chains

- Scenario: `case-54-token-two-chains-happy`
- Category: payments
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **failed**
- Started: 2026-12-03T05:19:35.191Z
- Duration: 192629.64ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 241.95 | `{"chain":"local","url":"http://127.0.0.1:38387","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `anvil.start` | 201.36 | `{"chain":"second","url":"http://127.0.0.1:38669","chainId":31338,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 83.32 | `{"built":true,"durationMs":83}` |
| given | `contracts.deployDemo` | 4390.07 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `contracts.deployDemo` | 4399.84 | `{"deployment":"demo2","chain":"second","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E` |
| given | `fixtures.home` | 9.16 | `{"home":"/tmp/re0-tests-5tejwI","agentDir":"/tmp/re0-tests-5tejwI/.pi/agent","walletDir":"/tmp/re0-tests-5tejwI/.pi/wallet","contactbookFile":"/tmp/re0-tests-5tejwI/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 13.76 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-5tejwI/.pi/wallet","contactbookFile":"/tmp/re0-tests-5tejwI/.pi/contacts.json","policyHash":"abe4cc4ba854d2475ca3f5e687565d1d139de2f2794518cca8a451d314a3230b"}` |
| given | `tui.start` | 3216.7 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.83 | `{"characters":184,"enter":true}` |

## Notes
- none

## Failure diagnostics
- none

## Error

```
tui.waitForIdle timed out

 2. The recipient could be a 0x address or a 0zk (Railgun) address                                                                          
                                                                                                                                            
 Since the user said "send 5 USDC to alice" without specifying an address, I need to either:                                                
 - Look up Alice in contacts                                                                                                                
 - Ask for the address                                                                                                                      
                                                                                                                                            
 Let me check if there are any contacts configured:                                                                                         

                                                                                                                                            
 $ find / -name "contacts.json" -o -name "contacts" 2>/dev/null | head -10 (timeout 10000s)                                                 
                                                                                                                                            
 /tmp/re0-tests-vk3wYz/.pi/contacts.json                                                                                                    
 /tmp/re0-tests-Hg3Jql/.pi/contacts.json                                                                                                    
 /tmp/re0-tests-5tejwI/.pi/contacts.json                                                                                                    
 /usr/share/doc/git/contrib/contacts                                                                                                        
                                                                                                                                            
 Took 8.7s                                                                                                                                  
                                                                                                                                            

                                                                                                                                            
 $ cat /tmp/re0-tests-5tejwI/.pi/contacts.json (timeout 5000s)                                                                              
                                                                                                                                            
 cat: /tmp/re0-tests-5tejwI/.pi/contacts.json: Permission denied                                                                            
                                                                                                                                            
                                                                                                                                            
 Command exited with code 1                                                                                                                 
                                                                                                                                            
 Took 1.9s                                                                                                                                  
                                                                                                                                            

                                                                                                                                            
 $ ls -la /tmp/re0-tests-5tejwI/.pi/contacts.json 2>/dev/null; cat /tmp/re0-tests-5tejwI/.pi/contacts.json 2>/dev/null || echo "cannot      
 read" (timeout 5000s)                                                                                                                      
                                                                                                                                            
 crw-rw-rw- 1 nobody nogroup 1, 3 Dec  1 09:55 /tmp/re0-tests-5tejwI/.pi/contacts.json                                                      
 cannot read                                                                                                                                
                                                                                                                                            
 Took 2.1s                                                                                                                                  
                                                                                                                                            

── ⠼ Working ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
                                                                                                                                            
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
~                                                                                              13.2% context · nvidia/nemotron-3.5-lightning
Sandbox ✓                                                                            Local Anvil · 0xf39F…2266 · 9899.9955 ETH · 780000 USDC
```
