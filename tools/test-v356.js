const H=require('../js/hunting.js'),O=require('../js/orchestrator.js'),
L=require('../js/launch.js'),fs=require('fs'),assert=require('assert');
let n=0;function ok(name,fn){fn();n++;console.log('ok -',name);}
function flat(N,vol){let cs=[];for(let i=0;i<N;i++)cs.push({open:100,high:100.2,low:99.8,close:100,volume:vol==null?1000:vol});return cs;}
ok('横盘无信息强度低且样本量可比',()=>{const a=H.compute(flat(60),{}),b=H.compute(flat(200),{});
  assert.ok(b.upper.strength<35,b.upper.strength);assert.ok(Math.abs(a.upper.strength-b.upper.strength)<=15);
  assert.ok(H.compute(flat(200,0),{}).upper.strength<35);});
ok('碰带边不确认，深入带内收回才确认',()=>{const cs=flat(200);const z0=H.compute(cs,{});
  const cs2=flat(200);cs2[199]={open:100,high:z0.upper.lo+0.001,low:99.8,close:100,volume:1000};
  assert.ok(!H.compute(cs2,{}).upper.confirm);
  const cs3=flat(200);cs3[198]={open:100,high:z0.upper.center,low:99.8,close:100,volume:1000};
  assert.strictEqual(H.compute(cs3,{excludeLast:true}).upper.confirm,'猎杀空');});
ok('形成中K线不确认只标盘中刺穿',()=>{const cs=flat(200);const z0=H.compute(cs,{});
  cs[199]={open:100,high:z0.upper.center,low:99.8,close:100,volume:1000};
  const z=H.compute(cs,{excludeLast:true});
  assert.ok(!z.upper.confirm);assert.ok(z.upper.intradayPierce);});
ok('确认后收盘回带内清除确认',()=>{const cs=flat(200);const z0=H.compute(cs,{});
  cs[197]={open:100,high:z0.upper.center,low:99.8,close:100,volume:1000};
  cs[198]={open:100,high:z0.upper.center,low:99.8,close:z0.upper.center,volume:1000};
  assert.ok(!H.compute(cs,{excludeLast:true}).upper.confirm);});
ok('单族证据不判方向',()=>{const z={upper:{side:'upper',lo:105,hi:106,center:105.5,distPct:5,centerDistPct:5.5,strength:90,confirm:'猎杀空',confirmAge:0,labels:[]},
  lower:null,nearest:null,tooClose:false,crowd:'中性',atr:1};
  const c=H.composite(flat(60),{hunt:z,trendScore:0});
  assert.strictEqual(c.dir,'弃权');assert.ok(c.score<=54);assert.ok(/单一证据族/.test(c.conflicts.join()));});
ok('两族同向可判方向',()=>{const z={upper:{side:'upper',lo:105,hi:106,center:105.5,distPct:5,centerDistPct:5.5,strength:90,confirm:'猎杀空',confirmAge:0,labels:[]},
  lower:null,nearest:null,tooClose:false,crowd:'多头拥挤',atr:1};
  const c=H.composite(flat(60),{hunt:z,trendScore:-60,funding:0.001});
  assert.strictEqual(c.dir,'做空');assert.ok(c.families>=2);});
ok('微小影线不给插针分',()=>{const cs=flat(60);cs[58]={open:100,high:105.6,low:105.58,close:100,volume:1000};
  const z={upper:{side:'upper',lo:105,hi:106,distPct:5,strength:80,labels:[]},lower:null,nearest:null,tooClose:false,atr:2};
  assert.ok(!H.wickInfo(cs,z,{excludeLast:true}));});
ok('价格脱节改用收盘并标注',()=>{const z=H.compute(flat(100),{price:-5});
  assert.strictEqual(z.price,100);assert.ok(z.distPct===undefined||z.upper.distPct>0);});
ok('调度同族去重不重复计票',()=>{const f=O.fuseEvidence([
  {ok:true,family:'trend',vote:1,weight:3},{ok:true,family:'trend',vote:1,weight:2.2},
  {ok:true,family:'positioning',vote:1,weight:2.6},{ok:true,family:'positioning',vote:1,weight:1.6}]);
  assert.strictEqual(f.votes,2);assert.ok(f.coverage<=100);});
ok('启动雷达猎杀状态判定有上界',()=>{const base={symbol:'X',price:150,change24hPct:30,volume24hUsd:5e7,
  candles1h:flat(40),candles15m:flat(40),fundingPct8h:0.01};
  const stale=L.classify(Object.assign({},base,{hunt:{upper:{lo:101,hi:102}}}));
  assert.ok(!JSON.stringify(stale.stages).includes('已扫/刺穿'));
  const swept=L.classify(Object.assign({},base,{price:100,hunt:{upper:{lo:101,hi:102,swept:true}}}));
  assert.ok(JSON.stringify(swept.stages).includes('已扫/刺穿'));});
ok('app串币守卫与活动图上下文',()=>{const app=fs.readFileSync('js/app.js','utf8');
  assert.ok(app.includes('resetCurrentContext'));
  assert.ok(app.includes('if (sym !== state.symbol) return; /* 旧币晚回不覆盖新币 */'));
  assert.ok(app.includes('state.chartData[state.activeChart || 0]'));
  assert.ok(!app.includes('state.chartData[0].candles'));
  assert.ok(app.includes("addChartSymbol(sym, '1h')"));
  assert.ok(app.includes('excludeLast: true'));});
ok('参谋缺失重归一',()=>{const V=require('../js/v312.js');
  const cs=[];let p=100;for(let i=0;i<80;i++){p*=1.01;cs.push({open:p,high:p*1.005,low:p*0.995,close:p,volume:1000});}
  const a=V.advisor({symbol:'BTC',price:p,periods:{'1h':cs},consensusScore:null,fundingAnnualPct:null});
  assert.ok(a.composite>30,a.composite);});
console.log('test-v356:',n,'passed');
// v3.56 真机截图:空白页/猎杀榜/交易/文字遮挡静态守卫
const fs2=require('fs'); const css=fs2.readFileSync('css/style.css','utf8');
const app2=fs2.readFileSync('js/app.js','utf8'); const idx2=fs2.readFileSync('index.html','utf8');
const chart2=fs2.readFileSync('js/chart.js','utf8');
function ok2(name,cond){ if(!cond) throw new Error(name); console.log('ok - '+name); }
ok2('AI分析移动主区域不再压成0高', css.includes('body[data-mtab="analysis"] #app') && css.includes('minmax(0,1fr) auto 0!important'));
ok2('猎杀榜独立版块打开(v3.57取代切行情栏)', app2.includes("gotoView('hunt')") && idx2.includes('id="huntView"'));
ok2('交易页有大白话说明与加载降级', idx2.includes('这里是交易工具') && idx2.includes('默认模拟（假钱记账）'));
ok2('简报文字不再截断', css.includes('-webkit-line-clamp:unset!important'));
ok2('猎杀标签窄屏避让', chart2.includes('标签避让') && chart2.includes("narrow && z.side === 'lower'"));
console.log('test-v356 screenshot guards: 5 passed');
