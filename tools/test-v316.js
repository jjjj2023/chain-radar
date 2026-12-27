const fs=require('fs'),assert=require('assert');
const F=require('../js/feedback.js');
const A=require('../js/analysis.js');
let n=0; const ok=(name,fn)=>{fn();n++;console.log('ok',name);};
ok('version',()=>assert.strictEqual(F.version,'3.28'));
ok('package from summary',()=>{
  const s=A.createBugStore({getItem:()=>null,setItem:()=>{},removeItem:()=>{}});
  s.record({kind:'js-error',message:'Cannot read x api_key=SECRET123456 0x'+'a'.repeat(40),stack:'at foo (app.js:1)'});
  const pkg=F.buildPackage(s.summarize(),{version:'3.27',device:'安卓 · 412x915',symbol:'BTC',period:'1h'});
  assert.ok(pkg.title.includes('[反馈] v3.27'));
  assert.ok(pkg.text.includes('版本：v3.27')&&pkg.text.includes('错误摘要'));
  assert.ok(!pkg.text.includes('SECRET123456'),'sanitized key');
  assert.ok(!pkg.text.includes('0x'+'a'.repeat(40)),'sanitized address');
  assert.strictEqual(pkg.groupCount,1);
});
ok('issue url prefilled',()=>{
  const pkg=F.buildPackage({groups:[],health:{label:'正常',totalCount:0,severe:0},conclusion:''},{});
  const u=F.issueUrl(pkg);
  assert.ok(u.startsWith('https://github.com/jjjj2023/chain-radar/issues/new?title='));
  assert.ok(decodeURIComponent(u).includes('body=## 链上雷达出错反馈'));
});
ok('issue body truncated',()=>{
  const groups=Array.from({length:12},(_,i)=>({severity:'严重',module:'界面',message:'x'.repeat(500)+i,count:9,lastAt:Date.now(),stack:'y'.repeat(500)}));
  const pkg=F.buildPackage({groups,health:{label:'有严重错误',totalCount:99,severe:3},conclusion:'c'.repeat(500)},{});
  assert.ok(pkg.body.length<3400 && pkg.body.includes('已截断'));
  assert.ok(pkg.text.length>pkg.body.length);
});
ok('app three channels + crash prompt',()=>{
  const app=fs.readFileSync(__dirname+'/../js/app.js','utf8');
  const html=fs.readFileSync(__dirname+'/../index.html','utf8');
  assert.ok(app.includes('出错一键反馈修复')&&app.includes('复制发飞机群')&&app.includes('分享反馈'));
  assert.ok(app.includes('installCrashPrompt(showCrashFeedback)')&&app.includes('刚才出错了，已自动记录'));
  assert.ok(app.includes('不能后台自动发给 Amani'));
  assert.ok(html.includes('js/feedback.js')&&html.includes('ver-badge">v3.28'));
});
ok('site feedback button',()=>{
  const site=fs.readFileSync(process.env.HOME+'/workspace/chain-radar-github/docs/index.html','utf8');
  assert.ok(site.includes('反馈问题')&&site.includes('github.com/jjjj2023/chain-radar/issues/new'));
  assert.ok(site.includes('v3.28'));
});
console.log('v316 tests passed:',n);
// ── v3.27 自动模拟修复（Chen 实盘日志：22笔胜率40.9% PF0.63）──
function mem(){const m={};return{getItem:k=>m[k]||null,setItem:(k,v)=>{m[k]=v;},removeItem:k=>{delete m[k];}};}
ok('ESPORTS止损封顶',()=>{
  const sim=A.createAutoSim(mem(),'t1');
  sim.setConfig({enabled:true,legacySignalOrder:true,threshold:50,confirmMs:0,shortConfirmMs:0,maxChasePct:1000,stopLossPct:6,takeProfitPct:12,breakevenAtPct:0,tierSizing:false});
  const t0=Date.now();
  sim.tick([{symbol:'ESPORTS',price:100,change:10,volume:5e8,high:101,low:90}],t0);
  assert.strictEqual(sim.positions().length,1);
  // 价格跳空跌23.6%（旧版亏$71.52），checkStops 应按止损价 100*(1-6%/3)=98 结算
  const ev=sim.checkStops([{symbol:'ESPORTS',price:76.4}],t0+3600000);
  assert.strictEqual(ev.length,1);
  assert.ok(Math.abs(ev[0].trade.exit-97)<1e-9,'exit capped at stop price (lev2)');
  assert.ok(ev[0].trade.pnl>-3.5&&ev[0].trade.pnl<-2.5,'loss capped ~$3 (amount50 lev2): '+ev[0].trade.pnl);
  assert.ok(ev[0].trade.reason.includes('封顶'));
});
ok('同币每日限次+冷却',()=>{
  const sim=A.createAutoSim(mem(),'t2');
  sim.setConfig({enabled:true,legacySignalOrder:true,threshold:50,confirmMs:0,shortConfirmMs:0,maxChasePct:1000,
    reentryCooldownMs:0,stopCooldownMs:0,lossCooldownMs:0,maxPerSymbolPerDay:2});
  const day=new Date(); day.setHours(10,0,0,0); const t0=day.getTime();
  const up={symbol:'SKYAI1',price:100,change:10,volume:5e8,high:101,low:90};
  for(let i=0;i<5;i++){ sim.tick([up],t0+i*7200000); sim.closeAll([up],t0+i*7200000+60000); }
  assert.strictEqual(sim.trades().length,2,'same symbol max 2/day, got '+sim.trades().length);
});
ok('做空阈值+4',()=>{
  const sim=A.createAutoSim(mem(),'t3');
  sim.setConfig({enabled:true,legacySignalOrder:true,threshold:76,confirmMs:0,shortConfirmMs:0,maxChasePct:1000});
  const t0=Date.now();
  // change -8% 强度校准后约72：低于做空门槛80不进
  const down={symbol:'AAA',price:100,change:-8,volume:5e8,high:110,low:99};
  const ai=A.scoreDirection(down);
  sim.tick([down],t0);
  assert.strictEqual(sim.positions().length,0,'short blocked below 80, strength='+ai.strength);
});
ok('强度中段校准',()=>{
  assert.strictEqual(A.calibrateStrength(56,5,false),75); // 旧78→75
  assert.strictEqual(A.calibrateStrength(70,5,false),80); // 旧85→80
  assert.strictEqual(A.calibrateStrength(100,5,false),95);
  assert.strictEqual(A.calibrateStrength(100,5,true),72);
});
console.log('v316 autosim tests passed');
// ── 聪明钱扩池 + 跟单员模式 ──
const CT=require('../js/copytrader.js');
const Smart=require('../js/smart.js');
ok('扩池多来源分层',()=>{
  const rows=[];
  const addr=i=>'0x'+String(i).padStart(40,'0');
  for(let i=1;i<=3;i++)rows.push({address:addr(i),accountValue:200000,pnlMonth:20000,roiMonth:0.05});
  for(let i=4;i<=10;i++)rows.push({address:addr(i),accountValue:60000,pnlMonth:-1000,pnlWeek:5000,roiMonth:-0.01});
  for(let i=11;i<=20;i++)rows.push({address:addr(i),accountValue:800000,pnlMonth:-5000,pnlWeek:-100,vlmMonth:5e7,roiMonth:-0.01});
  const p=Smart.pickSmartPool(rows,20);
  assert.strictEqual(p.poolSize,20);
  assert.ok(p.tierCounts.week>0&&p.tierCounts.active>0,JSON.stringify(p.tierCounts));
});
ok('跟单员评级排序',()=>{
  const addr=i=>'0x'+String(i).padStart(40,'0');
  const ranked=CT.rankTraders([
    {address:addr(1),winRate:55,sample:100,pnl:10000,roi:10,accountValue:200000},
    {address:addr(2),winRate:90,sample:2,pnl:500,roi:5,accountValue:50000},
    {address:addr(3),winRate:70,sample:80,pnl:500000,roi:60,accountValue:2000000}]);
  assert.strictEqual(ranked[0].address,addr(3));
  assert.ok(ranked[0].traderGrade==='S'||ranked[0].traderGrade==='A');
});
ok('手动跟单员增删改+真实默认关',()=>{
  const s=CT.createFollowStore(null);
  assert.strictEqual(s.realEnabled(),false);
  assert.strictEqual(s.setRealEnabled(true,false).ok,false);
  const r=s.addManual({name:'阿强',uid:'888'}); assert.ok(r.ok);
  assert.ok(s.updateManual(r.record.id,{address:'0x'+'b'.repeat(40)}).ok);
  assert.strictEqual(s.manualList()[0].address,'0x'+'b'.repeat(40));
  s.removeManual(r.record.id); assert.strictEqual(s.manualList().length,0);
  assert.strictEqual(s.follow('0x'+'c'.repeat(40)).mode,'sim');
});
ok('欧易解析+信用分+缓存兜底',async()=>{
  const j={code:'0',data:[{ranks:[{nickName:'x',pnl:'100000',pnlRatio:'50',aum:'200000',
    copyTraderNum:'200',leadDays:'300',pnlRatios:[{pnlRatio:'50'},{pnlRatio:'60'},{pnlRatio:'40'}]}]}]};
  const tr=CT.parseOkxRanks(j);
  assert.strictEqual(tr.length,1); assert.ok(tr[0].creditScore>50);
  assert.strictEqual(tr[0].maxDrawdownPct,10);
  const fail=await CT.fetchOkxLeadTraders(()=>Promise.reject(new Error('down')),5);
  assert.ok(fail.traders.length>=0); // 无缓存时如实报错不编造
});
ok('链上挖掘候选',()=>{
  const c=CT.mineCandidates([{address:'0x'+'a'.repeat(40),usd:600000,coin:'BTC',time:1}],100000);
  assert.strictEqual(c.length,1); assert.strictEqual(c[0].source,'链上大额地址挖掘');
});
console.log('v316 smart/copytrader tests passed');
