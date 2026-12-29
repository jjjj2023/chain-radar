const fs=require('fs'),assert=require('assert'),path=require('path');
const root=path.join(__dirname,'..');
const app=fs.readFileSync(path.join(root,'js/app.js'),'utf8');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const css=fs.readFileSync(path.join(root,'css/style.css'),'utf8');
const manifest=fs.readFileSync(path.join(root,'android/AndroidManifest.xml'),'utf8');
let n=0; const ok=(name,fn)=>{fn();n++;console.log('ok -',name)};

const start=app.indexOf('function activateCell');
const end=app.indexOf('function closeChartCell');
assert.ok(start>0&&end>start);
const code=app.slice(start,end);
function makeEnv(){
  const cells={};
  const mkCell=()=>({hidden:false,classList:{_s:new Set(),add(c){this._s.add(c)},remove(c){this._s.delete(c)},toggle(c,on){on?this._s.add(c):this._s.delete(c)},contains(c){return this._s.has(c)}},scrollIntoView(){},offsetWidth:100});
  const wrap=mkCell(); const back={hidden:true};
  const env={cells,wrap,back,
    window:{innerWidth:1600},
    document:{createElement:()=>({id:'',className:'',innerHTML:'',remove(){},querySelectorAll:()=>[]}),body:{appendChild(){}}},
    state:{layout:2,activeChart:1,symbol:'ETH',period:'15m',mainSymbol:'BTC',mainPeriod:'1h',prevLayout:0,
      subSymbols:['ETH','SOL','HYPE','DOGE','XRP'],subPeriods:['15m','1h','4h','1d','15m'],
      chartData:[{},{},{},{},{},{}],openTabs:['BTC','ETH'],cellViewedAt:[0,0,0,0,0,0],alertMarkers:{}},
    PERIODS:['1m','3m','5m','15m','30m','1h','4h','1d'],
    $:(id)=>id==='chartWrap'?wrap:id==='btnBackMulti'?back:(cells[id]||(cells[id]=mkCell())),
    toast:(m)=>{env._toast=m}, persist:()=>{}, esc:(s)=>String(s),
    setLayout:(nn)=>{env.state.layout=nn}, loadChart:()=>{}, applyChart:()=>{},
    updateCellTags:()=>{}, isMobile:()=>false, setMobileTab:()=>{}, setView:()=>{},
    ensureChart:()=>({resize(){}}), renderHeader:()=>{env._header=(env._header||0)+1},
    requestAnimationFrame:(f)=>f(),
  };
  const fn=new Function('window','document','state','PERIODS','$','toast','persist','esc','setLayout','loadChart','applyChart','updateCellTags','isMobile','setMobileTab','setView','ensureChart','renderHeader','requestAnimationFrame',
    code+';return {activateCell,expandCell,unexpandCell,addAlertToMultiChart,cellSymbols};');
  env.api=fn(env.window,env.document,env.state,env.PERIODS,env.$,env.toast,env.persist,env.esc,env.setLayout,env.loadChart,env.applyChart,env.updateCellTags,env.isMobile,env.setMobileTab,env.setView,env.ensureChart,env.renderHeader,env.requestAnimationFrame);
  return env;
}
// 1) 点回主版块同步币种/周期（旧版停留在ETH/15m）
let e=makeEnv();
ok('点回主版块同步BTC/1h',()=>{e.api.activateCell(0);
  assert.strictEqual(e.state.symbol,'BTC'); assert.strictEqual(e.state.period,'1h');
  assert.ok(e._header>=1);});
// 2) 放大副图版块放大的是ETH不是主图BTC，布局不变
e=makeEnv();
ok('放大副图版块是ETH',()=>{e.api.expandCell(1);
  assert.strictEqual(e.state.layout,2);
  assert.ok(e.wrap.classList.contains('zoom'));
  assert.ok(e.cells.chartCell2.classList.contains('zoomed'));
  assert.ok(!e.cells.chartCell1.classList.contains('zoomed'));
  assert.strictEqual(e.back.hidden,false);
  assert.ok(e._toast.includes('ETH'));});
// 3) 返回多图恢复
ok('返回多图恢复布局',()=>{e.api.unexpandCell();
  assert.ok(!e.wrap.classList.contains('zoom'));
  assert.ok(!e.cells.chartCell2.classList.contains('zoomed'));
  assert.strictEqual(e.back.hidden,true);
  assert.deepStrictEqual(e.api.cellSymbols(),['BTC','ETH']);});
// 4) 点提醒加入后周期同步新版块
e=makeEnv(); e.state.layout=1; e.state.activeChart=0; e.state.symbol='BTC'; e.state.period='1h';
ok('提醒加入周期同步',()=>{e.api.addAlertToMultiChart({symbol:'AKE',direction:'做多',strength:76,period:'15m'});
  assert.strictEqual(e.state.symbol,'AKE'); assert.strictEqual(e.state.period,'15m');
  assert.strictEqual(e.state.subPeriods[0],'15m');});
// 5) 接线与版本
ok('放大接线走expandCell',()=>assert.ok(app.includes('expandCell(Number(b.dataset.expand))')&&app.includes('unexpandCell()')));
ok('CSS zoom只显示zoomed版块',()=>assert.ok(css.includes('#chartWrap.zoom .chart-cell.zoomed')));
ok('主版块有放大按钮',()=>assert.ok(html.includes('data-expand="0"')));
ok('版本v3.48/code52',()=>{assert.ok(html.includes('ver-badge">v3.48'));
  assert.ok(manifest.includes('versionCode="52"')&&manifest.includes('versionName="3.48"'));});
console.log('test-v348: '+n+' passed');
