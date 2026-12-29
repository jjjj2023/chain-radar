const H=require('../js/hunting.js'); const fs=require('fs');
function candles(n,base,amp,seed){let s=seed,out=[],p=base;for(let i=0;i<n;i++){s=(s*1103515245+12345)%2147483648;const r=s/2147483648-0.48;p*=1+r*amp;out.push({time:Date.now()-(n-i)*3600e3,open:p,high:p*1.004,low:p*0.996,close:p*1.001,volume:1000+((s>>3)%5000)});}return out;}
let cs=candles(200,100,0.01,42); let z=H.compute(cs,{price:cs[199].close,funding:0.001});
console.assert(z&&z.upper&&z.lower,'zones'); console.assert(z.crowd==='多头拥挤','crowd');
console.assert(/估算/.test(z.source),'source label');
// pierce & reclaim -> 猎杀空
let cs2=candles(200,100,0.004,7); let z2=H.compute(cs2,{}); let up=z2.upper;
cs2.push({time:Date.now(),open:up.lo*0.999,high:up.hi*1.002,low:up.lo*0.998,close:up.lo*0.997,volume:9000});
let z3=H.compute(cs2,{price:up.lo*0.997});
console.log('confirm',z3.upper&&z3.upper.confirm,'dist',z3.upper&&z3.upper.distPct.toFixed(2));
// rank
let rows=[{symbol:'A',risk:90,rankScore:10,nearest:{distPct:2}},{symbol:'B',risk:50,rankScore:40,nearest:{distPct:0.5}}];
console.assert(H.rankRows(rows,'rank')[0].symbol==='B'); console.assert(H.rankRows(rows,'risk')[0].symbol==='A');
const app=fs.readFileSync('js/app.js','utf8'),chart=fs.readFileSync('js/chart.js','utf8'),html=fs.readFileSync('index.html','utf8');
for(const k of ['猎杀区榜','scanHuntingBoard','猎杀区太近','自动模拟弃权'])console.assert(app.includes(k),k);
for(const k of ['空头猎杀区','多头猎杀区','setHuntingZones'])console.assert(chart.includes(k),k);
console.assert(html.includes('btnHuntBoard')&&html.includes('hunting.js'));
console.log('test-hunting: ok upper',z.upper.distPct.toFixed(2),'lower',z.lower.distPct.toFixed(2),'risk',z.risk);
// composite: conflict downgrade + wick confirm vs breakout
let cs3=candles(200,100,0.004,7); let zc=H.compute(cs3,{});
cs3.push({time:Date.now(),open:zc.upper.lo*0.999,high:zc.upper.hi*1.01,low:zc.upper.lo*0.9985,close:zc.upper.lo*0.996,volume:9000});
let comp=H.composite(cs3,{funding:0.0012,trendScore:-40});
console.log('comp',comp.score,comp.dir,comp.parts.map(p=>p.name+p.pts).join(' '));
console.assert(comp.dir==='做空'&&comp.score>=55,'comp short');
let compConflict=H.composite(cs3,{funding:0.0012,trendScore:60});
console.assert(compConflict.conflicts.length>0&&compConflict.score<comp.score,'conflict downgrade');
console.assert(/不是胜率/.test(comp.note));
console.log('test-hunting composite: ok');
