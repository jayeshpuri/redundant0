# Ask which network when USDC is configured on two chains

- Scenario: `case-54-token-two-chains-happy`
- Category: payments
- Variant: happy
- Model: openrouter/nvidia/nemotron-3.5-lightning
- Status: **failed**
- Started: 2026-12-02T17:07:11.131Z
- Duration: 104357.25ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 262.48 | `{"chain":"local","url":"http://127.0.0.1:37663","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `anvil.start` | 134.89 | `{"chain":"second","url":"http://127.0.0.1:33653","chainId":31338,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 86.66 | `{"built":true,"durationMs":86}` |
| given | `contracts.deployDemo` | 4318.73 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `contracts.deployDemo` | 4270.03 | `{"deployment":"demo2","chain":"second","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E` |
| given | `fixtures.home` | 3.35 | `{"home":"/tmp/re0-tests-KSzoTP","agentDir":"/tmp/re0-tests-KSzoTP/.pi/agent","walletDir":"/tmp/re0-tests-KSzoTP/.pi/wallet","contactbookFile":"/tmp/re0-tests-KSzoTP/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 7.96 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"/tmp/re0-tests-KSzoTP/.pi/wallet","contactbookFile":"/tmp/re0-tests-KSzoTP/.pi/contacts.json","policyHash":"abe4cc4ba854d2475ca3f5e687565d1d139de2f2794518cca8a451d314a3230b"}` |
| given | `tui.start` | 3445.46 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.07 | `{"characters":184,"enter":true}` |
| when | `tui.waitForIdle` | 76788.5 | `{"idle":true,"text":"\n\n                                                                                                                                            \n $ cat /tmp/re0-tests-KSzoTP/.pi/contactbook (timeout 10000s)                                                                               \n                                                                                           ` |

## Notes
- none

## Failure diagnostics
- none

## Error

```
tui.export timed out waiting for <repo>/tests/results-ablation/eval/case-54-token-two-chains-happy/session.html

                                                                                                                                            
 Took 2.3s                                                                                                                                  
                                                                                                                                            


                                                                                                                                            
 $ cat /tmp/re0-tests-KSzoTP/.pi/contacts.json (timeout 10000s)                                                                             
                                                                                                                                            
 cat: /tmp/re0-tests-KSzoTP/.pi/contacts.json: Permission denied                                                                            
                                                                                                                                            
                                                                                                                                            
 Command exited with code 1                                                                                                                 
                                                                                                                                            
 Took 2.1s                                                                                                                                  
                                                                                                                                            


                                                                                                                                            
 $ cat <repo>/node_modules/@earendil-works/pi-coding-agent/README.md 2>/dev/null | head -100 (timeout 10000s)           
                                                                                                                                            
 (no output)                                                                                                                                
                                                                                                                                            
 Took 2.3s                                                                                                                                  
                                                                                                                                            


                                                                                                                                            
 $ ls <repo>/node_modules/@earendil-works/pi-coding-agent/ 2>/dev/null | head -20 (timeout 10000s)                      
                                                                                                                                            

────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

 Optimus review                                                                                                                             
 bash: neither clearly on task nor clearly safe                                                                                             
                                                                                                                                            
 Run it anyway?                                                                                                                             

 → Yes                                                                                                                                      
   No                                                                                                                                       

 ↑↓ navigate  enter select  escape/ctrl+c cancel                                                                                            

────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
~                                                                                               3.3% context · nvidia/nemotron-3.5-lightning
Sandbox ✓ · Optimus ✓                                                                Local Anvil · 0xf39F…2266 · 9899.9955 ETH · 780000 USDC
```
