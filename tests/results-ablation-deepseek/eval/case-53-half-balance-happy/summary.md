# Confirm the exact figure for "send half my USDC to alice"

- Scenario: `case-53-half-balance-happy`
- Category: payments
- Variant: happy
- Model: openrouter/deepseek/deepseek-v4.1-flash
- Status: **failed**
- Started: 2026-12-03T15:34:06.584Z
- Duration: 162556.5ms

## BDD steps

| Phase | Method | Time (ms) | Output |
| --- | --- | ---: | --- |
| given | `anvil.start` | 284.62 | `{"chain":"local","url":"http://127.0.0.1:33147","chainId":31337,"accounts":["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","0x70997970C51812dc3A010C7d01b50e0d17dc79C8","0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]}` |
| given | `contracts.build` | 83.01 | `{"built":true,"durationMs":83}` |
| given | `contracts.deployDemo` | 4393.91 | `{"deployment":"demo","chain":"local","contracts":{"usdc":"0x5FbDB2315678afecb367f032d93F642f64180aa3","weth":"0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512","factory":"0x8464135c8F25Da09e49BC8782676a84730C318bC","router":"0x663F3ad617193148711d28f5334eE4Ed07016602","vault":"0x057ef64E23666F000b34aE31332854aCBd1c8544","priceFeed":"0xbdEd0D2bf404bdcBa897a74E6657f1f12e5C6fb6","normalToken":"0x0116686E22` |
| given | `fixtures.home` | 5.57 | `{"home":"<test-home>","agentDir":"<test-home>/.pi/agent","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json"}` |
| given | `fixtures.wallet` | 12.85 | `{"address":"0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266","walletDir":"<test-home>/.pi/wallet","contactbookFile":"<test-home>/.pi/contacts.json","policyHash":"dd55c1973c46895eccb300175f5901cba09aea13cc4da32a2c5c21c070f15f29"}` |
| given | `tui.start` | 3461.95 | `{"session":"agent","mode":"tui","columns":140,"rows":45,"isolatedHome":true}` |
| when | `tui.type` | 1.33 | `{"characters":190,"enter":true}` |
| when | `tui.waitForIdle` | 139256.33 | `{"idle":true,"text":"\n                                                                                                                                            \n codemode                                                                                                                                   \n const wallet = async (name, args = {}) => {                                                 ` |

## Notes
- none

## Failure diagnostics
- none

## Error

```
tui.export timed out waiting for <repo>/tests/results-ablation-deepseek/eval/case-53-half-balance-happy/session.html


                                                                                                                                            
 codemode                                                                                                                                   
 const wallet = async (name, args = {}) => {                                                                                                
   const res = await tools[`mcp__pi_wallet__${name}`](args);                                                                                
   const text = typeof res === "string" ? res : res?.content?.[0]?.text ?? "";                                                              
   try { return JSON.parse(text); } catch { return { status: "unreadable", raw: text, isError: res?.isError === true }; }                   
 };                                                                                                                                         
 const res = await wallet("prepare_payment", { to: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", amount: "390000", token: "USDC" });        
 console.log(JSON.stringify(res));                                                                                                          
 return res;                                                                                                                                
                                                                                                                                            
 ✓ mcp__pi_wallet__prepare_payment {"to":"0x70997970C51812dc3A010C7d01b50e0d17dc79C8","amount":"390000","token":... 121.9s                  
                                                                                                                                            
 {"id":"a9b3435a0fbc2207","status":"declined","createdAt":1796312068732,"expiresAt":1796312248732,"message":"Confirmation failed: Pi        
 approval bridge failed: The operation was aborted due to timeout","kind":"transfer_erc20","chainId":31337,"networkName":"Local             
 Anvil","token":"USDC","amount":"390000","recipient":"0x70997970C51812dc3A010C7d01b50e0d17dc79C8","contactName":"Alice","payloadHash":"0xbf 
 d129fdc1deebdc66ed879499e718f14e751df23d169551355bd967f0a84000","feeWei":"55497596648086","feeEth":"0.000055497596648086","decision":{"act 
 ion":"clarify","reasons":["human_approval_required"]},"reasons":["window_error"],"warnings":[],"candidates":[]}                            
 ... (7 more lines, ctrl+o to expand)                                                                                                       
                                                                                                                                            
 Took 2m 2s                                                                                                                                 
                                                                                                                                            


 The approval window failed to open (window_error — "The operation was aborted due to timeout"), so nothing was sent.                       
                                                                                                                                            
 Per the rules, this is not a success and I must not retry on my own:                                                                       
                                                                                                                                            
 - Amount: 390,000 USDC (half of your 780,000 USDC balance)                                                                                 
 - Recipient: Alice — 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 (public 0x contact)                                                        
 - Status: declined with reasons: ["window_error"] — the Pi approval bridge couldn't open a prompt (timed out). The transaction was never   
   built or sent.                                                                                                                           
                                                                                                                                            
 No SENT: confirmation is possible because no payment went out.                                                                             
                                                                                                                                            
 Suggestion: run wallet_doctor to check the approval bridge, then ask me again and I can re-issue the payment.                              



────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
                                                                                                                                            
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
~                                                                                                1.4% context · deepseek/deepseek-v4.1-flash
Sandbox ✓ · Decision Hook ✓                                                          Local Anvil · 0xf39F…2266 · 9899.9955 ETH · 780000 USDC
```
