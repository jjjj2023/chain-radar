'use strict';
const assert=require('assert');
const A=require('../js/analysis.js');
let n=0; function ok(c,m){assert(c,m);n++;}
function mem(seed){const m=Object.assign({},seed||{});return{getItem:k=>m[k]||null,setItem:(k,v)=>{m[k]=v;},_m:m};}
const d=A.defaultAutoSimConfig();
ok(d.threshold===76&&d.stopLossPct===8&&d.takeProfitPct===16&&d.maxPositions===2,'new defaults');
ok(d.confirmMs===120000&&d.minHoldMs===3600000&&d.maxChasePct===15,'filters default');
// migration old config
const old=mem({'chainradar.autosim.v1':JSON.stringify({config:{enabled:true,legacySignalOrder:true,threshold:70,stopLossPct:3,takeProfitPct:6,amountUsd:200,direction:'做多'},positions:[],trades:[],equity:10000,peak:10000,curve:[]})});
const s1=A.createAutoSim(old);
ok(s1.config().threshold===76&&s1.config().amountUsd===200&&s1.config().enabled===true&&s1.config().direction==='做多','migration keeps user fields');
// chase filter: +30% no entry even after confirm
const s2=A.createAutoSim(mem()); s2.setConfig({enabled:true,legacySignalOrder:true});
const hot=[{symbol:'HOT',price:100,change:30,volume:1e9,high:101,low:70}];
s2.tick(hot,1000000); s2.tick(hot,1000000+120000);
ok(s2.positions().length===0,'chase filter blocks +30%');
// confirm: strong but not extreme, first tick no entry, after 60s entry
const s3=A.createAutoSim(mem()); s3.setConfig({enabled:true,legacySignalOrder:true});
const t=[{symbol:'BTC',price:100,change:15,volume:1e9,high:104,low:85}];
s3.tick(t,2000000); ok(s3.positions().length===0,'confirm pending');
s3.tick(t,2000000+121000); ok(s3.positions().length===1,'confirmed entry');
// min hold: signal disappears immediately, no close before 30min
const flat=[{symbol:'BTC',price:100,change:0.2,volume:1e9,high:105,low:92}];
s3.tick(flat,2000000+120000); ok(s3.positions().length===1,'min hold blocks churn exit');
s3.tick(flat,2000000+121000+3600000); ok(s3.positions().length===0,'exit after min hold');
// reentry cooldown after close
s3.tick(t,2000000+121000+3600000+1000); s3.tick(t,2000000+121000+3600000+130000);
ok(s3.positions().length===0,'cooldown blocks reentry');
// optimization missing explicit + large threshold suggestion capped logic
const opt=A.buildOptimization({symbol:'BTC',factors:[],consensus:null,anomalies:[1,2,3,4,5,6,7],largeUsd:400000,tickers:[]});
ok(opt.missing.some(x=>/聪明钱共识/.test(x))&&opt.missing.some(x=>/大额资金流/.test(x)),'missing explicit');
ok(opt.suggestions.some(x=>x.apply&&x.apply.patch&&x.apply.patch.largeUsd===800000),'large 400k->800k suggestion');
const opt2=A.buildOptimization({symbol:'BTC',factors:[],consensus:{score:0},anomalies:[1,2,3,4],largeUsd:800000,tickers:[],whaleFlow:1});
ok(!opt2.suggestions.some(x=>x.id==='alert-large-up'),'800k no further raise');
console.log('v313 tests passed:',n);
