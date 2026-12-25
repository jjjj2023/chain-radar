#!/usr/bin/env node
/* v3.16 回测：Hyperliquid 公开 1h K线，多币种，v3.15参数(无保护) vs v3.16保护。
   每小时 tick 一次（真实 App 8秒 tick，摩擦只会更高；此为保守对比）。 */
'use strict';
const A = require('../js/analysis.js');
const COINS = ['BTC','ETH','SOL','HYPE','DOGE','XRP','SUI','WIF','TAO','ENA','NEAR','ARB'];
async function candles(coin){
  const end=Date.now(), start=end-60*864e5;
  const r=await fetch('https://api.hyperliquid.xyz/info',{method:'POST',
    headers:{'content-type':'application/json'},
    body:JSON.stringify({type:'candleSnapshot',req:{coin,interval:'1h',startTime:start,endTime:end}})});
  const j=await r.json();
  return Array.isArray(j)?j.map(c=>({t:c.t,o:+c.o,h:+c.h,l:+c.l,c:+c.c,v:+c.v})):[];
}
function mem(){const m={};return{getItem:k=>m[k]||null,setItem:(k,v)=>{m[k]=v;}};}
function run(series,cfg){
  const sim=A.createAutoSim(mem(),'bt');
  sim.setConfig(Object.assign({enabled:true},cfg));
  const times=[...new Set(Object.values(series).flat().map(c=>c.t))].sort((a,b)=>a-b);
  const idx={}; Object.keys(series).forEach(k=>idx[k]=0);
  for(const t of times){
    const tickers=[];
    for(const [coin,cs] of Object.entries(series)){
      while(idx[coin]<cs.length && cs[idx[coin]].t<=t) idx[coin]++;
      const i=idx[coin]-1; if(i<24) continue;
      const win=cs.slice(i-23,i+1);
      tickers.push({symbol:coin,price:cs[i].c,
        change:(cs[i].c-cs[i-24].c)/cs[i-24].c*100,
        volume:win.reduce((a,c)=>a+c.v*cs[i].c,0),
        high:Math.max(...win.map(c=>c.h)),low:Math.min(...win.map(c=>c.l))});
    }
    if(tickers.length) sim.tick(tickers,t);
  }
  sim.closeAll(Object.entries(series).map(([s,cs])=>({symbol:s,price:cs[cs.length-1].c})),times[times.length-1]);
  return sim.stats();
}
(async()=>{
  const series={};
  for(const c of COINS){ try{const cs=await candles(c); if(cs.length>100)series[c]=cs;
    console.log(c,cs.length);}catch(e){console.log(c,'ERR',e.message);} }
  const oldCfg={threshold:76,stopLossPct:6,takeProfitPct:12,maxPositions:2,
    stopCooldownMs:3600000,confirmMs:60000,minHoldMs:1800000,reentryCooldownMs:1800000,maxChasePct:18,exitBand:20,
    shortThresholdBonus:0,shortConfirmMs:0,maxPerSymbolPerDay:20,lossCooldownMs:0};
  const o=run(series,oldCfg), n=run(series,{});
  console.log('v3.15-like (no v316 protections, new strength calibration):',JSON.stringify({total:o.total,winRate:o.winRate,totalPnl:o.totalPnl,profitFactor:o.profitFactor,maxDrawdownPct:o.maxDrawdownPct}));
  console.log('v3.16 defaults:',JSON.stringify({total:n.total,winRate:n.winRate,totalPnl:n.totalPnl,profitFactor:n.profitFactor,maxDrawdownPct:n.maxDrawdownPct}));
})();
