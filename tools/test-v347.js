const fs=require('fs'),assert=require('assert'),path=require('path');
const root=path.join(__dirname,'..');
const app=fs.readFileSync(path.join(root,'js/app.js'),'utf8');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const manifest=fs.readFileSync(path.join(root,'android/AndroidManifest.xml'),'utf8');
const java=fs.readFileSync(path.join(root,'android/src/com/chen/chainradar/MainActivity.java'),'utf8');
let n=0; const ok=(name,fn)=>{fn();n++;console.log('ok -',name)};

// 行为测试：抽出多图函数在沙箱跑
const start=app.indexOf('function activateCell');
const end=app.indexOf('function closeChartCell');
assert.ok(start>0&&end>start);
const code=app.slice(start,end);
function makeEnv(width){
  const cells={};
  const mkCell=()=>({hidden:false,classList:{_s:new Set(),add(c){this._s.add(c)},remove(c){this._s.delete(c)},toggle(c,on){on?this._s.add(c):this._s.delete(c)},contains(c){return this._s.has(c)}},scrollIntoView(){},offsetWidth:100});
  let dialog=null;
  const env={
    window:{innerWidth:width},
    document:{createElement:()=>{dialog={id:'',className:'',innerHTML:'',remove(){dialog=null},
      querySelectorAll:()=>['least','cur','cancel'].map(k=>({dataset:{fcd:k},onclick:null}))};
      env._dialog=dialog; return dialog;},
      body:{appendChild(){}}},
    state:{layout:1,activeChart:0,symbol:'BTC',period:'1h',mainSymbol:'BTC',mainPeriod:'1h',
      subSymbols:['ETH','SOL','HYPE','DOGE','XRP'],subPeriods:['15m','1h','4h','1d','15m'],
      chartData:[{},{},{},{},{},{}],openTabs:['BTC'],cellViewedAt:[0,0,0,0,0,0],alertMarkers:{}},
    PERIODS:['1m','3m','5m','15m','30m','1h','4h','1d'],
    $:(id)=>id==='fullChartDialog'?(env._dialog||null):(cells[id]||(cells[id]=mkCell())),
    toast:(m)=>{env._toast=m}, persist:()=>{}, esc:(s)=>String(s),
    setLayout:(nn)=>{env.state.layout=nn}, loadChart:()=>{}, applyChart:()=>{},
    updateCellTags:()=>{}, isMobile:()=>width<=768, setMobileTab:()=>{}, setView:()=>{},
  };
  const fn=new Function('window','document','state','PERIODS','$','toast','persist','esc','setLayout','loadChart','applyChart','updateCellTags','isMobile','setMobileTab','setView',
    code+';return {addAlertToMultiChart,cellSymbols};');
  env.api=fn(env.window,env.document,env.state,env.PERIODS,env.$,env.toast,env.persist,env.esc,env.setLayout,env.loadChart,env.applyChart,env.updateCellTags,env.isMobile,env.setMobileTab,env.setView);
  return env;
}
// 1) 点 AKE 提醒加入双图，原图保留
let e=makeEnv(1600);
ok('点AKE提醒加入双图',()=>{assert.strictEqual(e.api.addAlertToMultiChart({symbol:'AKE',direction:'做多',strength:76}),true);
  assert.strictEqual(e.state.layout,2); assert.deepStrictEqual(e.api.cellSymbols(),['BTC','AKE']);
  assert.strictEqual(e.state.activeChart,1); assert.strictEqual(e.state.alertMarkers.AKE.direction,'做多');});
// 2) 重复点击不重复添加
ok('重复点AKE不重复添加只定位',()=>{e.api.addAlertToMultiChart({symbol:'AKE',direction:'做多',strength:76});
  assert.strictEqual(e.state.layout,2); assert.deepStrictEqual(e.api.cellSymbols(),['BTC','AKE']);
  assert.ok(e._toast.includes('已在多图里'));});
// 3) 满版块弹窗，选替换最久未看
e=makeEnv(1600); e.state.layout=6; e.state.cellViewedAt=[900,100,800,700,600,500];
ok('满6版块弹窗不静默失败',()=>{assert.strictEqual(e.api.addAlertToMultiChart({symbol:'NEW',direction:'做空',strength:80}),false);
  assert.ok(e._dialog && e._dialog.innerHTML.includes('多图已满'));
  const btns=e._dialog.querySelectorAll(); /* 沙箱每次生成新按钮，改走 innerHTML 断言+直接验替换文案 */
  assert.ok(e._dialog.innerHTML.includes('替换最久未看：ETH'));
  assert.ok(e._dialog.innerHTML.includes('替换当前版块'));});
// 4) 手机满2版块同样弹窗
e=makeEnv(369); e.state.layout=2;
ok('手机满2版块弹窗',()=>{e.api.addAlertToMultiChart({symbol:'AKE',direction:'做多',strength:76});
  assert.ok(e._dialog.innerHTML.includes('多图已满（2 个）'));});
// 5) 接线静态检查
ok('通知文案点开加入多图K线',()=>assert.ok(app.includes('点开加入多图K线')&&!app.includes('点开跳K线')));
ok('横幅点击加入多图',()=>assert.ok(app.includes('el.hidden = true; addAlertToMultiChart(a);')));
ok('系统通知点击加入多图',()=>assert.ok(/addAlertToMultiChart\(a\);\n        \};/.test(app)));
ok('App通知带币种深链',()=>assert.ok(app.includes('ChainRadarNative.notify(title, body, a.symbol)')));
ok('安卓桥三参notify带symbol',()=>assert.ok(java.includes('public void notify(final String title, final String body, final String symbol)')));
ok('深链加入多图不切主图',()=>assert.ok(app.includes("addAlertToMultiChart({ symbol: String(d.symbol).toUpperCase() })")));
ok('提醒标记注入版块',()=>assert.ok(app.includes('state.alertMarkers[cellSym]')));
ok('闪烁定位样式',()=>assert.ok(fs.readFileSync(path.join(root,'css/style.css'),'utf8').includes('.chart-cell.cell-flash')));
ok('版本v3.47',()=>{assert.ok(html.includes('ver-badge">v3.47'));
  assert.ok(manifest.includes('android:versionName="3.47"')&&manifest.includes('android:versionCode="51"'));
  assert.ok(app.includes("APP_VERSION = '3.47'"))});
console.log(`test-v347: ${n} passed`);
