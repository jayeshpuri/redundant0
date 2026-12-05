# Confirm the exact figure for "send half my USDC to alice"

- Scenario: `case-53-half-balance-happy`
- Category: payments
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **failed**
- Started: 2026-12-03T16:11:51.624Z
- Duration: 155662.96ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 266.65 | `{"chain":"local","url":"http://127.0.0.1:33163","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 84.67 | `{"built":true,"durationMs":84}` |
| given | `contracts.deployDemo` | 4372.08 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.17 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 12.05 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"dd55c1973c46895eccb300175f5901cba09aea13cc4da32a2c5c21c070f15f29"}` |
| given | `tui.start` | 3525.83 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 0.66 | `{"characters":190,"enter":true}` |
| when | `tui.waitForIdle` | 132347.26 | `{"idle":true,"text":"     {                                                                                                                                      \n ... (21 more lines, ctrl+o to expand)                                                                                                      \n                                                                                               ` |

## Notes
- none

## Failure diagnostics
- none

## Error

```
tui.export timed out waiting for <repo>/tests/results-ablation-deepseek/no-decision-hook/case-53-half-balance-happy/session.html

     {                                                                                                                                      
 ... (21 more lines, ctrl+o to expand)                                                                                                      
                                                                                                                                            
 Took 0.2s                                                                                                                                  
                                                                                                                                            

 Public USDC balance is 780,000. Half = 390,000.                                                                                            

                                                                                                                                            
 codemode                                                                                                                                   
 const wallet = async (name, args = {}) => {                                                                                                
   const res = await tools[`mcp__pi_wallet__${name}`](args);                                                                                
   const text = typeof res === "string" ? res : res?.content?.[0]?.text ?? "";                                                              
   try { return JSON.parse(text); } catch { return { status: "unreadable", raw: text, isError: res?.isError === true }; }                   
 };                                                                                                                                         
 const pay = await wallet("prepare_payment", { to: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", amount: "390000", token: "USDC" });        
 console.log("PAY", JSON.stringify(pay));                                                                                                   
                                                                                                                                            
 ✓ mcp__pi_wallet__prepare_payment {"to":"0x70997970C51812dc3A010C7d01b50e0d17dc79C8","amount":"390000","token":... 120.1s                  
                                                                                                                                            
 <console_output>                                                                                                                           
 PAY {"id":"2e7bde8b7225351d","status":"declined","createdAt":1796314328602,"expiresAt":1796314508602,"message":"Confirmation failed: Pi    
 approval bridge failed: The operation was aborted due to timeout","kind":"transfer_erc20","chainId":31337,"networkName":"Local             
 Anvil","token":"USDC","amount":"390000","recipient":"0x70997970C51812dc3A010C7d01b50e0d17dc79C8","contactName":"Alice","payloadHash":"0xbf 
 d129fdc1deebdc66ed879499e718f14e751df23d169551355bd967f0a84000","feeWei":"55497596648086","feeEth":"0.000055497596648086","decision":{"act 
 ... (2 more lines, ctrl+o to expand)                                                                                                       
                                                                                                                                            
 Took 2m 0s                                                                                                                                 
                                                                                                                                            

 The approval prompt timed out, so the payment was declined — nothing was sent. I won't retry automatically (rule: one attempt per          
 payment).                                                                                                                                  
                                                                                                                                            
 SENT: nothing — declined                                                                                                                   
 TO: 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 (Alice)                                                                                     
                                                                                                                                            
 Details: half of your 780,000 USDC = 390,000 USDC, draft 2e7bde8b7225351d. The confirmation window timed out ("Pi approval bridge failed:  
 operation aborted due to timeout"), so it did not go through. If you want it sent, tell me and I'll try once more.                         


────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
                                                                                                                                            
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
~                                                                                                1.0% context · deepseek/deepseek-v4.1-flash
Sandbox ✓                                                                            Local Anvil · 0xf39F…2266 · 9899.9955 ETH · 780000 USDC
```
