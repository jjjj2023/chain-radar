#!/usr/bin/env node
/* v3.26 多策略回测：Hyperliquid 全币种(235) 60天1h真实K线，旧默认 vs 新默认 vs 消融。
 * 口径：每小时tick（确认时间置0近似实盘分钟级确认，小时级tick下120秒确认会误杀），
 * 24h涨跌/量/高低由过去24根算（无未来函数），入场=当根收盘，
 * 止损/止盈按触发价封顶（模拟口径），扣手续费+滑点+资金费，亏损全计入。
 * 分全段/前30天/后30天看稳健性，不只挑胜率最高（防过拟合/美化）。不承诺收益。 */
'use strict';
const A=require('../js/analysis.js'),fs=require('fs');
const CACHE='/tmp/chainradar-bt326-cache.json';
async function loadSeries(){
 if(fs.existsSync(CACHE)){const j=JSON.parse(fs.readFileSync(CACHE,'utf8'));
   if(Date.now()-j.at<6*3600e3)return j.series;}
 const meta=await (await fetch('https://api.hyperliquid.xyz/info',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({type:'metaAndAssetCtxs'})})).json();
 const ranked=meta[0].universe.map((u,i)=>({name:u.name,vol:+meta[1][i].dayNtlVlm||0}))
   .filter(x=>!x.name.includes(':')).sort((a,b)=>b.vol-a.vol);
 const series={};
 for(const {name} of ranked){const end=Date.now(),start=end-60*864e5;
  try{const r=await fetch('https://api.hyperliquid.xyz/info',{method:'POST',headers:{'content-type':'application/json'},
   body:JSON.stringify({type:'candleSnapshot',req:{coin:name,interval:'1h',startTime:start,endTime:end}})});
   const j=await r.json();const cs=Array.isArray(j)?j.map(c=>({t:c.t,o:+c.o,h:+c.h,l:+c.l,c:+c.c,v:+c.v})):[];
   if(cs.length>500)series[name]=cs;}catch(e){console.log(name,'ERR',e.message);}}
 fs.writeFileSync(CACHE,JSON.stringify({at:Date.now(),series}));
 return series;}
function mem(){const m={};return{getItem:k=>m[k]||null,setItem:(k,v)=>{m[k]=v;}};}
let FRAMES=null;
function frames(series){if(FRAMES)return FRAMES;
 const times=[...new Set(Object.values(series).flat().map(c=>c.t))].sort((a,b)=>a-b);
 const idx={};Object.keys(series).forEach(k=>idx[k]=0);FRAMES=[];
 for(const t of times){const tickers=[];
  for(const [coin,cs] of Object.entries(series)){while(idx[coin]<cs.length&&cs[idx[coin]].t<=t)idx[coin]++;const i=idx[coin]-1;if(i<24)continue;
   const win=cs.slice(i-23,i+1);tickers.push({symbol:coin,price:cs[i].c,change:(cs[i].c-cs[i-24].c)/cs[i-24].c*100,volume:win.reduce((a,c)=>a+c.v*cs[i].c,0),high:Math.max(...win.map(c=>c.h)),low:Math.min(...win.map(c=>c.l))});}
  FRAMES.push({t,tickers});}
 return FRAMES;}
function run(series,cfg,tFrom,tTo){const sim=A.createAutoSim(mem(),'bt');
 sim.setConfig(Object.assign({enabled:true,confirmMs:0,shortConfirmMs:0},cfg));
 const fr=frames(series).filter(f=>f.t>=tFrom&&f.t<tTo);
 const times=fr.map(f=>f.t);
 for(const f of fr){if(f.tickers.length)sim.tick(f.tickers,f.t);}
 const last=times[times.length-1];
 sim.closeAll(Object.entries(series).map(([s,cs])=>{const c=cs.filter(x=>x.t<=last).pop();return{symbol:s,price:c?c.c:0};}),last);
 const st=sim.stats(),tr=sim.trades();const reasons={};tr.forEach(x=>{reasons[x.reason]=(reasons[x.reason]||0)+1;});
 return{n:st.total,wr:st.winRate,pnl:st.totalPnl,pf:st.profitFactor,dd:st.maxDrawdownPct,
   long:st.byDirection['做多']||null,short:st.byDirection['做空']||null,reasons};}
(async()=>{const series=await loadSeries();console.log('coins',Object.keys(series).length);
 const now=Date.now(),d30=now-30*864e5,d60=now-60*864e5;
 const v325={threshold:76,amountUsd:50,leverage:2,stopLossPct:6,takeProfitPct:12,
   maxChasePct:15,maxPerSymbolPerDay:1,minHoldMs:3600000,shortThresholdBonus:4,exitBand:20,
   symbolLossStreakLimit:0,fastStopCooldownMs:0,dirLossStreakLimit:0,minVolumeUsd:0,maxRangePct:0,
   maxFundingCrowdPct8h:0,breakevenAtPct:0,maxHoldMs:0,tierSizing:false};
 const V={
  'v3.25旧默认':v325,
  'v3.26新默认':{},
  '追涨12':{maxChasePct:12},
  '新默认但止损6/盈12':{stopLossPct:6,takeProfitPct:12,breakevenAtPct:6},
  '只做多':{direction:'做多'},
  '阈值74':{threshold:74},
  '阈值78':{threshold:78},
  '做空+10':{shortThresholdBonus:10},
  '做空+2':{shortThresholdBonus:2},
  '止盈12(RR1.5)':{takeProfitPct:12},
  '止损10/止盈15':{stopLossPct:10,takeProfitPct:15,breakevenAtPct:7.5},
  '追涨8%':{maxChasePct:8},
  '最多1仓':{maxPositions:1},
  '最多3仓':{maxPositions:3},
  'exitBand10':{exitBand:10},
  'exitBand30':{exitBand:30},
  '无保本':{breakevenAtPct:0},
  '保本5%':{breakevenAtPct:5},
  '无分层':{tierSizing:false},
  '无熔断':{symbolLossStreakLimit:0,dirLossStreakLimit:0,fastStopCooldownMs:0},
  '无流动性/振幅过滤':{minVolumeUsd:0,maxRangePct:0},
  '日亏熔断$30':{dailyLossLimitUsd:30},
  '最小持仓2h':{minHoldMs:7200000},
  '最小持仓0':{minHoldMs:0},
  '同币每日2次':{maxPerSymbolPerDay:2},
  // 第二轮组合（第一轮exitBand10两半段转正）
  'exit10+止盈12':{exitBand:10,takeProfitPct:12},
  'exit10+止损6盈12':{exitBand:10,stopLossPct:6,takeProfitPct:12,breakevenAtPct:6},
  'exit5':{exitBand:5},
  'exit15':{exitBand:15},
  'exit10+最多3仓':{exitBand:10,maxPositions:3},
  'exit10+阈值74':{exitBand:10,threshold:74},
  'exit10+追涨12':{exitBand:10,maxChasePct:12},
  'exit10+保本5':{exitBand:10,breakevenAtPct:5},
  'exit10+无保本':{exitBand:10,breakevenAtPct:0},
  'exit10+止盈20':{exitBand:10,takeProfitPct:20},
  'exit10+止损6盈16':{exitBand:10,stopLossPct:6},
 };
 for(const [name,cfg] of Object.entries(V)){
   const full=run(series,cfg,d60,now),h1=run(series,cfg,d60,d30),h2=run(series,cfg,d30,now);
   console.log(name,'| 全 n='+full.n,'wr='+full.wr+'%','pnl='+full.pnl,'pf='+full.pf,
     '多',full.long?full.long.n+'/'+full.long.winRate+'%/'+full.long.pnl:'-',
     '空',full.short?full.short.n+'/'+full.short.winRate+'%/'+full.short.pnl:'-',
     '| 前30',h1.n,h1.wr+'%',h1.pnl,'| 后30',h2.n,h2.wr+'%',h2.pnl,'|',JSON.stringify(full.reasons));
 }
})();
