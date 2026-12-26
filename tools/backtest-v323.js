#!/usr/bin/env node
/* v3.23 根源分类回测：旧参数 vs 新参数 + 单因素消融 */
'use strict';
const A=require('../js/analysis.js');
const COINS=['BTC','ETH','SOL','HYPE','DOGE','XRP','SUI','WIF','TAO','ENA','NEAR','ARB'];
async function candles(coin){const end=Date.now(),start=end-60*864e5;
 const r=await fetch('https://api.hyperliquid.xyz/info',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({type:'candleSnapshot',req:{coin,interval:'1h',startTime:start,endTime:end}})});
 const j=await r.json(); return Array.isArray(j)?j.map(c=>({t:c.t,o:+c.o,h:+c.h,l:+c.l,c:+c.c,v:+c.v})):[];}
function mem(){const m={};return{getItem:k=>m[k]||null,setItem:(k,v)=>{m[k]=v;}};}
function run(series,cfg){const sim=A.createAutoSim(mem(),'bt');sim.setConfig(Object.assign({enabled:true},cfg));
 const times=[...new Set(Object.values(series).flat().map(c=>c.t))].sort((a,b)=>a-b);const idx={};Object.keys(series).forEach(k=>idx[k]=0);
 for(const t of times){const tickers=[];
  for(const [coin,cs] of Object.entries(series)){while(idx[coin]<cs.length&&cs[idx[coin]].t<=t)idx[coin]++;const i=idx[coin]-1;if(i<24)continue;
   const win=cs.slice(i-23,i+1);tickers.push({symbol:coin,price:cs[i].c,change:(cs[i].c-cs[i-24].c)/cs[i-24].c*100,volume:win.reduce((a,c)=>a+c.v*cs[i].c,0),high:Math.max(...win.map(c=>c.h)),low:Math.min(...win.map(c=>c.l))});}
  if(tickers.length)sim.tick(tickers,t);}
 sim.closeAll(Object.entries(series).map(([s,cs])=>({symbol:s,price:cs[cs.length-1].c})),times[times.length-1]);
 const st=sim.stats(),tr=sim.trades();
 const reasons={};tr.forEach(x=>{reasons[x.reason]=(reasons[x.reason]||0)+1;});
 return{total:st.total,winRate:st.winRate,totalPnl:st.totalPnl,pf:st.profitFactor,maxDD:st.maxDrawdownPct,reasons,byDir:st.byDirection};}
(async()=>{const series={};for(const c of COINS){try{const cs=await candles(c);if(cs.length>100)series[c]=cs;console.log(c,cs.length);}catch(e){console.log(c,'ERR',e.message);}}
 const old={threshold:76,amountUsd:100,leverage:3,confirmMs:60000,shortConfirmMs:120000,maxChasePct:18,maxPerSymbolPerDay:2,minHoldMs:1800000};
 const variants={
  '旧参数(76/$100/3x/60s/追18%)':old,
  '只收过滤(阈值78+追12%)':Object.assign({},old,{threshold:78,maxChasePct:12}),
  '阈值78+2x50+确认':{threshold:78,amountUsd:50,leverage:2,confirmMs:120000,shortConfirmMs:180000,maxChasePct:12,maxPerSymbolPerDay:1,minHoldMs:3600000},
  '只降杠杆金额(2x/$50)':Object.assign({},old,{leverage:2,amountUsd:50}),
  '只加确认(120/180s+持仓60m)':Object.assign({},old,{confirmMs:120000,shortConfirmMs:180000,minHoldMs:3600000}),
  '候选77/追15/2x50':{threshold:77,amountUsd:50,leverage:2,confirmMs:120000,shortConfirmMs:180000,maxChasePct:15,maxPerSymbolPerDay:1,minHoldMs:3600000},
  '候选76/追15/2x50':{threshold:76,amountUsd:50,leverage:2,confirmMs:120000,shortConfirmMs:180000,maxChasePct:15,maxPerSymbolPerDay:1,minHoldMs:3600000},
 };
 for(const [name,cfg] of Object.entries(variants)) console.log(name,JSON.stringify(run(series,cfg)));
})();
