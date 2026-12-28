const fs=require('fs'),assert=require('assert');let n=0;const ok=(name,fn)=>{fn();n++;console.log('ok',name);};
const A=require('../js/analysis.js');
const app=fs.readFileSync(__dirname+'/../js/app.js','utf8');
const html=fs.readFileSync(__dirname+'/../index.html','utf8');
const mem=()=>{const m={};return{getItem:k=>m[k]??null,setItem:(k,v)=>{m[k]=String(v);}};};
const strong={symbol:'PEPE',price:0.01,change24hPct:12,volume24hUsd:5e8,relVolume:3,funding:-0.0005};
const strong2={symbol:'DOGE',price:0.2,change24hPct:-11,volume24hUsd:4e8,relVolume:3,funding:0.0005};
const weak={symbol:'BTC',price:97000,change24hPct:0.2,volume24hUsd:5e9};
ok('version 3.27 badge',()=>{assert.strictEqual(A.version,'3.32');assert.ok(html.includes('ver-badge">v3.32'));});
ok('default scope all-market',()=>assert.strictEqual(A.defaultSignalAlertConfig().scope,'all'));
ok('old watch config migrates to all',()=>{
  const st=mem();st.setItem('chainradar.signalAlert.v1',JSON.stringify({config:{enabled:true,legacySignalOrder:true,scope:'watch',threshold:75},last:{},history:[]}));
  const al=A.createSignalAlerter(st);assert.strictEqual(al.config().scope,'all');});
ok('user chosen single preserved after migration',()=>{
  const st=mem();const al=A.createSignalAlerter(st);
  al.setConfig({scope:'single'});const al2=A.createSignalAlerter(st);
  assert.strictEqual(al2.config().scope,'single');});
ok('all-market scans every coin signal',()=>{
  const al=A.createSignalAlerter(mem());
  const out=al.check([strong,strong2,weak],[],Date.now());
  assert.ok(out.some(a=>a.symbol==='PEPE')&&out.some(a=>a.symbol==='DOGE'));
  assert.ok(out.every(a=>a.price!=null&&a.direction&&a.strength>=75));});
ok('single scope only monitored coin',()=>{
  const al=A.createSignalAlerter(mem());al.setConfig({scope:'single'});
  al.addMonitor('PEPE','1h',0.01);
  const out=al.check([strong,strong2],[],Date.now());
  assert.strictEqual(out.length,1);assert.strictEqual(out[0].symbol,'PEPE');});
ok('monitor add/toggle/remove list',()=>{
  const al=A.createSignalAlerter(mem());
  al.addMonitor('ETH','15m',3400);assert.ok(al.isMonitored('ETH'));
  assert.strictEqual(al.toggleMonitor('ETH').monitored,false);assert.ok(!al.isMonitored('ETH'));
  assert.strictEqual(al.toggleMonitor('ETH','15m',3400).monitored,true);
  assert.ok(al.removeMonitor('ETH'));assert.strictEqual(al.monitors().length,0);});
ok('all-market anomaly scan',()=>{
  const al=A.createSignalAlerter(mem());
  const out=al.checkAnomalies([strong,weak],[],Date.now());
  assert.strictEqual(out.length,1);assert.strictEqual(out[0].type,'anomaly');});
ok('UI: monitor button, bar, mode labels, price+graded vibrate',()=>{
  assert.ok(html.includes('id="btnMonitorCoin"')&&html.includes('监控此币'));
  assert.ok(html.includes('id="coinMonitorBar"'));
  assert.ok(app.includes('全行情监控（默认·扫所有币）')&&app.includes('单币监控（可选·只盯监控列表）'));
  assert.ok(app.includes('全行情监控中：扫描全部'));
  assert.ok(app.includes("a.direction + '信号 强度' + a.strength")&&app.includes('价格 '));
  assert.ok(app.includes('gotoSymbolChart(a.symbol)'));
  assert.ok(app.includes('[300, 100, 300, 100, 300]')&&app.includes('CR314.vibrateOn(level)'));
  assert.ok(app.includes('data-cm-del')&&app.includes('data-cm-toggle')&&app.includes('data-cm-goto'));});
console.log('v319 tests passed:',n);
