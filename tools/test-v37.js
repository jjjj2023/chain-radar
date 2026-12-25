/* v3.7: AI上下文/强度校准/逆势过滤/版本归档/版本号 */
const fs=require('fs'),path=require('path');
const A=require('../js/analysis.js');
let pass=0,fail=0;const ok=(n,c)=>{c?pass++:(fail++,console.log('FAIL',n));};
// crash PHB-like: long decline then bounce
function candles(n,fn){const out=[];let p=100;for(let i=0;i<n;i++){p=fn(i,p);out.push({time:1700000000000+i*14400000,open:p,high:p*1.01,low:p*0.99,close:p,volume:1000+(i%7)*100});}return out;}
const crash=candles(160,(i,p)=>i<120?p*0.985:p*1.02);
const mk=A.chartTimingMarkers(crash,{density:'sparse',threshold:70});
ok('no strength 100',mk.every(m=>m.strength<=95));
ok('counter capped 72',mk.filter(m=>m.counterTrend).every(m=>m.strength<=72));
ok('sparse max6',mk.length<=6);
const up=candles(160,(i,p)=>p*1.008);
const mk2=A.chartTimingMarkers(up,{density:'normal',threshold:70});
ok('uptrend long markers',mk2.some(m=>m.direction==='做多'));
ok('calibrate cap95',A.calibrateStrength(100,5,false)===95);
ok('calibrate counter72',A.calibrateStrength(100,5,true)===72);
ok('scoreDirection cap',(()=>{const r=A.scoreDirection({price:1,change:-54,volume:1e8,high:2,low:0.9});return r.strength<=95;})());
// context
const ctx=A.buildChartContext({symbol:'PHB',period:'4h',ticker:{price:crash.at(-1).close,change:-54.55,volume:1e7},candles:crash,
 consensus:{score:-20,longPct:40},funding:'0.01%（8h）',signalScore:-8,credibility:40,risk:67,
 markers:mk,positions:[{symbol:'PHB',direction:'做空'}]});
ok('ctx symbol/period',ctx.symbol==='PHB'&&ctx.period==='4h');
ok('ctx indicators',ctx.indicators.rsi14!=null&&ctx.indicators.macdDif!=null&&ctx.indicators.boll);
ok('ctx supports/resistances',ctx.supports.length&&ctx.resistances.length);
ok('ctx recent candles 12',ctx.recentCandles.length===12);
const ex=A.explainChartContext(ctx,'这个币能不能做多');
ok('explain specific',/PHB 4h/.test(ex)&&/支撑/.test(ex)&&/做多/.test(ex)&&/结论/.test(ex));
ok('explain no boilerplate',!/非投资建议|仅供参考/.test(ex));
const ex2=A.explainChartContext(ctx,'刚才的标注什么意思');
ok('explain marker refer',/标注/.test(ex2));
const pr=A.chartContextPrompt(ctx,'为什么跌');
ok('prompt has ctx',/PHB/.test(pr)&&/结构化/.test(pr)&&!/sk-/.test(pr));
// bug archive
function mem(){const m={};return{getItem:k=>k in m?m[k]:null,setItem:(k,v)=>{m[k]=String(v);}};}
const st1=mem();const s1=A.createBugStore(st1);
s1.record({kind:'js-error',message:'old severe onclick null',at:1000});
st1.setItem('chainradar.bugs.v1.version','3.6'); // simulate old version stored
const s2=A.createBugStore(st1);
ok('archive on upgrade',s2.list().length===0&&s2.archivedList().length===1);
ok('health ok after archive',s2.health().level==='ok'&&s2.health().archivedCount===1);
ok('conclusion mentions archive',/归档/.test(s2.summarize().conclusion));
s2.record({kind:'api',module:'网络',message:'接口失败 HTTP 429：https://api.hyperliquid.xyz/info',at:Date.now()});
ok('new version counted',s2.summarize().health.totalCount===1);
const md=A.bugMarkdown(s2,{version:'3.14'});
ok('markdown archive section',/旧版遗留/.test(md));
// version shown
const app=fs.readFileSync(path.join(__dirname,'../js/app.js'),'utf8');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const chart=fs.readFileSync(path.join(__dirname,'../js/chart.js'),'utf8');
ok('version 3.7',A.version==='3.14');
ok('version badge top/agent',html.includes('ver-badge">v3.14'));
ok('ai explain button',html.includes('解读当前K线')&&app.includes('explainCurrentChart'));
ok('label avoidance',chart.includes('layoutAiLabels'));
ok('density sparse default',app.includes("density: 'sparse'"));
// fixed issue exclusion / recurrence
const st3=mem();const s3=A.createBugStore(st3);
s3.record({kind:'js-error',message:"Uncaught TypeError: Cannot set properties of null (setting 'onclick')",stack:'at renderMine',at:Date.now()});
const sum3=s3.summarize();
ok('recurred kept+tagged',sum3.groups.length===1&&sum3.rawGroups[0].recurred===true);
ok('markdown recurred',/修复后复现/.test(A.bugMarkdown(s3,{version:'3.14'})));
ok('first version tagged',sum3.rawGroups[0].firstVersion==='3.14');
ok('aiDetailGo delegation',app.includes("closest('#aiDetailGo')")&&app.includes('data-sym='));
ok('detail concise',!app.includes('AI 买卖提示仅供参考、不承诺收益，默认模拟；真实下单需手动开启'));
console.log(`v37: ${pass} passed, ${fail} failed`);process.exit(fail?1:0);
