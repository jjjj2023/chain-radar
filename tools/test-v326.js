'use strict';
/* v3.27 模拟调参：做空+6/连亏黑名单/快速止损/方向暂停/分层仓位/过滤/保本/迁移保留用户参 */
const assert=require('assert'),fs=require('fs'),path=require('path');
const A=require(path.join(__dirname,'..','js','analysis.js'));
let n=0;const ok=(c,m)=>{assert(c,m);n++;console.log('ok -',m);};
function mem(init){const m=Object.assign({},init||{});return{getItem:k=>m[k]||null,setItem:(k,v)=>{m[k]=v;}};}
const day=new Date();day.setHours(10,0,0,0);const T0=day.getTime();
const up={symbol:'AAA',price:100,change:10,volume:5e8,high:101,low:90};
ok(A.version==='3.35','version 3.27');
let c=A.createAutoSim(mem(),'d').config();
ok(c.enabled===false&&c.shortThresholdBonus===6&&c.shortConfirmMs===240000,'short +6/240s, sim off default');
ok(c.stopLossPct===8&&c.takeProfitPct===16&&c.exitBand===10&&c.breakevenAtPct===5,'SL8/TP16/exit10/be5');
ok(c.symbolLossStreakLimit===0&&c.symbolBlacklistMs===0&&c.dirLossStreakLimit===0&&c.lossCooldownMs===0&&c.fastStopCooldownMs===0,'v3.35 blacklist/streak/loss-cooldown retired');
// migration: old defaults upgrade, user-modified preserved
let old={config:{enabled:true,legacySignalOrder:true,threshold:76,amountUsd:50,leverage:2,stopLossPct:6,takeProfitPct:12,
  shortThresholdBonus:4,shortConfirmMs:180000,exitBand:20,maxChasePct:15,cfgVer:323},
  positions:[],trades:[],equity:10000,peak:10000,curve:[]};
let c2=A.createAutoSim(mem({m:JSON.stringify(old)}),'m').config();
ok(c2.shortThresholdBonus===6&&c2.stopLossPct===8&&c2.takeProfitPct===16&&c2.exitBand===10&&c2.cfgVer===326,'323 old defaults migrated');
let cust=JSON.parse(JSON.stringify(old));cust.config.stopLossPct=5;cust.config.shortThresholdBonus=2;cust.config.exitBand=25;
let c3=A.createAutoSim(mem({m2:JSON.stringify(cust)}),'m2').config();
ok(c3.stopLossPct===5&&c3.takeProfitPct===12&&c3.shortThresholdBonus===2&&c3.exitBand===25,'user params preserved');
// tier sizing
ok(A.tierScale(76,true)===0.5&&A.tierScale(82,true)===0.75&&A.tierScale(90,true)===1&&A.tierScale(76,false)===1,'tier scale');
// entry amount tiered + liquidity/range/funding filters
let sim=A.createAutoSim(mem(),'e');sim.setConfig({enabled:true,legacySignalOrder:true,threshold:50,confirmMs:0,shortConfirmMs:0,maxChasePct:1000});
sim.tick([up],T0);ok(sim.positions().length===1&&sim.positions()[0].amountUsd<50,'tiered amount <50: '+sim.positions()[0].amountUsd);
let sim2=A.createAutoSim(mem(),'f');sim2.setConfig({enabled:true,legacySignalOrder:true,threshold:50,confirmMs:0,maxChasePct:1000});
sim2.tick([{symbol:'LOWVOL',price:100,change:10,volume:1e5,high:101,low:90}],T0);
ok(sim2.positions().length===0,'low volume filtered');
sim2.tick([{symbol:'WIDE',price:100,change:10,volume:5e8,high:130,low:90}],T0);
ok(sim2.positions().length===0,'wide range filtered');
sim2.tick([{symbol:'CROWD',price:100,change:10,volume:5e8,high:101,low:90,fundingPct8h:0.2}],T0);
ok(sim2.positions().length===0,'funding crowding filtered');
// fast stop -> 24h cooldown blocks next-day reentry within window
let sim3=A.createAutoSim(mem(),'g');
sim3.setConfig({enabled:true,legacySignalOrder:true,threshold:50,confirmMs:0,maxChasePct:1000,maxPerSymbolPerDay:5,
  stopCooldownMs:0,reentryCooldownMs:0,lossCooldownMs:0,breakevenAtPct:0});
sim3.tick([up],T0);sim3.checkStops([{symbol:'AAA',price:90}],T0+10*60000);
ok(sim3.trades().length===1&&sim3.trades()[0].pnl<0,'fast stop closed loss');
sim3.tick([up],T0+12*3600000);ok(sim3.positions().length===1,'v3.35 fast-stop cooldown retired, loss still recorded');sim3.checkStops([{symbol:'AAA',price:110}],T0+13*3600000);
sim3.tick([up],T0+25*3600000);ok(sim3.positions().length===1,'after 24h can reenter');
// symbol loss streak blacklist 48h (slow losses, no fast-stop)
let sim4=A.createAutoSim(mem(),'h');
sim4.setConfig({enabled:true,legacySignalOrder:true,threshold:50,confirmMs:0,maxChasePct:1000,maxPerSymbolPerDay:5,
  stopCooldownMs:0,reentryCooldownMs:0,lossCooldownMs:0,fastStopCooldownMs:0,breakevenAtPct:0,dirLossStreakLimit:0});
sim4.tick([up],T0);sim4.checkStops([{symbol:'AAA',price:90}],T0+2*3600000);
sim4.tick([up],T0+3*3600000);sim4.checkStops([{symbol:'AAA',price:90}],T0+5*3600000);
ok(sim4.trades().length===2,'two losses recorded');
sim4.tick([up],T0+30*3600000);ok(sim4.positions().length===1,'v3.35 no blacklist after 2 losses');sim4.checkStops([{symbol:'AAA',price:110}],T0+31*3600000);
sim4.tick([up],T0+54*3600000);ok(sim4.positions().length===1,'blacklist expires');
// direction pause: 3 consecutive long losses pause longs, shorts unaffected check via config direction
let sim5=A.createAutoSim(mem(),'i');
sim5.setConfig({enabled:true,legacySignalOrder:true,threshold:50,confirmMs:0,shortConfirmMs:0,maxChasePct:1000,maxPerSymbolPerDay:5,
  stopCooldownMs:0,reentryCooldownMs:0,lossCooldownMs:0,fastStopCooldownMs:0,symbolLossStreakLimit:0,breakevenAtPct:0,maxPositions:5});
['AAA','BBB','CCC'].forEach((s,i)=>{const t={symbol:s,price:100,change:10,volume:5e8,high:101,low:90};
  sim5.tick([t],T0+i*60000);sim5.checkStops([{symbol:s,price:90}],T0+i*60000+2*3600000);});
ok(sim5.trades().length===3,'3 long losses');
sim5.tick([{symbol:'DDD',price:100,change:10,volume:5e8,high:101,low:90}],T0+3*3600000);
ok(sim5.positions().length===1,'v3.35 no direction streak pause');sim5.checkStops([{symbol:'DDD',price:110}],T0+4*3600000);
sim5.tick([{symbol:'DDD',price:100,change:10,volume:5e8,high:101,low:90}],T0+16*3600000);
ok(sim5.positions().length===1,'direction pause expires');
// breakeven stop
let sim6=A.createAutoSim(mem(),'j');
sim6.setConfig({enabled:true,legacySignalOrder:true,threshold:50,confirmMs:0,maxChasePct:1000});
sim6.tick([up],T0);
sim6.checkStops([{symbol:'AAA',price:103}],T0+3600000); /* +3% price x2 = +6% margin peak */
ok(sim6.positions().length===1,'peak tracked, still open');
const ev=sim6.checkStops([{symbol:'AAA',price:100}],T0+2*3600000);
ok(ev.length===1&&ev[0].trade.reason.includes('保本')&&ev[0].trade.pnl>-0.5,'breakeven exit near 0: '+ev[0].trade.pnl);
// adaptive offsets recent-window + direction pnl
const now=Date.now();
const shortBad=Array.from({length:13},(_,i)=>({direction:'做空',pnl:i<4?1:-2,closeAt:now-i*3600000}));
ok(A.directionOffset(shortBad,'做空',now)===2,'short bad offset +2');
const oldBad=shortBad.map(x=>Object.assign({},x,{closeAt:now-30*864e5}));
ok(A.directionOffset(oldBad,'做空',now)===0,'old trades expire from adaptive');
ok(A.symbolOffset([{symbol:'SKYAI1',pnl:-5,closeAt:now},{symbol:'SKYAI1',pnl:-3,closeAt:now},{symbol:'SKYAI1',pnl:1,closeAt:now}],'SKYAI1',now)===4,'symbol offset +4');
// markdown honesty
const md=sim6.markdown({device:'test'});
ok(md.includes('v3.35')&&md.includes('亏损全部计入')&&md.includes('不承诺收益'),'markdown v3.27 honest');
const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
const app=fs.readFileSync(path.join(__dirname,'..','js','app.js'),'utf8');
ok(html.includes('v3.35')&&app.includes('拉黑/连亏暂停已退役'),'ui version+protection text');
console.log('v326 tests',n,'passed');
