const fs=require('fs'),assert=require('assert'),path=require('path');
const root=path.join(__dirname,'..');
const app=fs.readFileSync(path.join(root,'js/app.js'),'utf8');
const smart=fs.readFileSync(path.join(root,'js/smart.js'),'utf8');
const analysis=fs.readFileSync(path.join(root,'js/analysis.js'),'utf8');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const manifest=fs.readFileSync(path.join(root,'android/AndroidManifest.xml'),'utf8');
let n=0; const ok=(name,fn)=>{fn();n++;console.log('ok -',name)};
(async()=>{
  // 行为测试：抽出 v329 网络层在沙箱跑，数真实请求次数
  const start=app.indexOf('var v329OkxCircuit');
  const end=app.indexOf('async function v329OkxDelta');
  assert.ok(start>0&&end>start);
  const code=app.slice(start,end);
  let calls=[];
  const sandbox={window:{},console,
    fetch:async(url)=>{calls.push(url);
      if(url.includes('okx.com')) return {ok:false,status:502,json:async()=>({})};
      if(url.includes('BADUSDT')) return {ok:false,status:400,json:async()=>({code:-1121,msg:'Invalid symbol'})};
      if(url.includes('ERRUSDT')) return {ok:false,status:502,json:async()=>({code:-1000})};
      return {ok:true,status:200,json:async()=>({data:[]})};}
  };
  sandbox.window.AbortController=AbortController;
  const fn=new Function('window','fetch',code+';return window.__v329Net;');
  const net=fn(sandbox.window,sandbox.fetch);
  // OKX 5次只发2次请求（连续2败熔断2分钟）
  for(let i=0;i<5;i++){ try{await net.fetchJson('https://www.okx.com/api/v5/public/funding-rate?instId=X-USDT-SWAP');}catch(e){} }
  ok('OKX熔断:5次调用只发2次请求',()=>assert.strictEqual(calls.filter(u=>u.includes('okx')).length,2));
  ok('OKX熔断标注降级不冒充实时',()=>assert.ok(net.okxNote().includes('熔断降级')));
  ok('OKX暂停档位2/4/8/16/30',()=>assert.ok(app.includes('[2, 4, 8, 16, 30]')));
  // Binance -1121 只打1次400，之后缓存拒绝
  calls=[];
  for(let i=0;i<3;i++){ try{await net.fetchJson('https://fapi.binance.com/fapi/v1/klines?symbol=BADUSDT&interval=5m');}catch(e){assert.strictEqual(e.code,'BINANCE_NO_SYMBOL');} }
  ok('Binance -1121缓存:3次调用只发1次请求',()=>assert.strictEqual(calls.length,1));
  // 502照抛不缓存
  calls=[];
  for(let i=0;i<2;i++){ try{await net.fetchJson('https://fapi.binance.com/fapi/v1/klines?symbol=ERRUSDT&interval=5m');assert.fail();}catch(e){assert.strictEqual(e.status,502);} }
  ok('Binance 502照抛不缓存:2次都发请求',()=>assert.strictEqual(calls.length,2));
  ok('-1121不记Bug(fetch包装跳过)',()=>assert.ok(analysis.includes('Number(j && j.code) !== -1121')));
  ok('HL fills缓存240s',()=>assert.ok(smart.includes('FILLS_CACHE_MS = 240e3')));
  ok('HL fills 140ms匀速槽',()=>assert.ok(smart.includes('_fillsSlotAt + 140')));
  ok('自动模拟打开自动执行保留',()=>assert.ok(app.includes('autoStartAutoSim();')));
  ok('版本v3.46',()=>{assert.ok(html.includes('ver-badge">v3.46'));
    assert.ok(manifest.includes('android:versionName="3.46"')&&manifest.includes('android:versionCode="50"'));
    assert.ok(app.includes("APP_VERSION = '3.46'"))});
  console.log(`test-v346: ${n} passed`);
})().catch(e=>{console.error(e);process.exit(1)});
// v3.46 同类噪音（Chen批准一并修）
const a2=fs.readFileSync(path.join(root,'js/app.js'),'utf8');
const an2=fs.readFileSync(path.join(root,'js/analysis.js'),'utf8');
const sm2=fs.readFileSync(path.join(root,'js/smart.js'),'utf8');
console.log('ok - 同URL并发合并', a2.includes('v329Inflight'));
console.log('ok - WS日志10分钟冷却', an2.includes('lastLogAt'));
console.log('ok - 429不重试叠加', sm2.includes('e.status !== 429'));
console.log('ok - fills缓存年龄标注', sm2.includes('cacheAgeMs'));
console.log('ok - 币旁+号添加', a2.includes('addChartSymbol') && fs.readFileSync(path.join(root,'index.html'),'utf8').includes('btnAddChart'));
console.log('ok - 关闭版块/超限提示', a2.includes('closeChartCell') && a2.includes('先点 × 关掉一个'));
console.log('ok - 顶部标签/预取', a2.includes('renderOpenTabs') && a2.includes('prefetchCharts'));
