/* v3.52 多图删除入口测试 */
const assert=require('assert'),fs=require('fs'),path=require('path');
const read=f=>fs.readFileSync(path.join(__dirname,'..',f),'utf8');
const html=read('index.html'),css=read('css/style.css'),app=read('js/app.js'),chart=read('js/chart.js');
let n=0;const ok=(name,fn)=>{fn();n++;console.log('ok -',name);};
ok('六个版块都有红色×删除按钮含主图',()=>{
  assert.strictEqual((html.match(/data-delcell=/g)||[]).length,6);
  assert.ok(html.includes('data-delcell="0"'));
  assert.ok((html.match(/× 删除/g)||[]).length>=6);
  assert.ok(/\.cell-del\{[^}]*background:#d92d20/.test(css));
  assert.ok(/\.cell-del\{[^}]*min-height:36px/.test(css));
});
ok('顶部清空多图按钮',()=>{assert.ok(html.includes('id="btnClearMulti"'));assert.ok(html.includes('清空多图'));});
ok('删除立即删+5秒撤销无二次确认',()=>{
  assert.ok(app.includes('function deleteChartCell'));
  assert.ok(app.includes('showUndoBar'));
  assert.ok(/setTimeout\(function \(\) \{ bar\.remove\(\); \}, 5000\)/.test(app));
  assert.ok(!/confirm\(/.test(app.slice(app.indexOf('function deleteChartCell'),app.indexOf('function renderPicker'))));
});
ok('删主图下一版块变主图/只剩一张不删',()=>{
  assert.ok(app.includes('state.mainSymbol = syms[0]'));
  assert.ok(app.includes("if (state.layout <= 1) { toast('只剩一张图了"));
  assert.ok(app.includes("b.hidden = state.layout <= 1"));
});
ok('清空只留当前图可撤销',()=>{
  assert.ok(app.includes('function clearMultiCharts'));
  assert.ok(app.includes("showUndoBar('已清空多图，只留 '"));
});
ok('标题不压字/小图指标收起/标记避让标题',()=>{
  assert.ok(css.includes('max-width:calc(100% - 92px)'));
  assert.ok(chart.includes('L.plotW >= 560'));
  assert.ok(chart.includes("layout.plotW < 430 ? 'MACD'"));
  assert.ok(chart.includes('opts.paneY + 50'));
});
ok('版本v3.53',()=>{assert.ok(html.includes('v3.53'));assert.ok(app.includes("version: '3.53'"));});
console.log('test-v350: '+n+' passed');
ok('提示改侧边胶囊/小卡堆叠',()=>{
  assert.ok(app.includes('ensureSideStack'));
  assert.ok(app.includes('全行情监控中 · '));
  assert.ok(app.includes('capsule-collapsed')&&app.includes('chainradar.sideCapsule'));
  assert.ok(css.includes('#sideStack{position:fixed;right:10px'));
  assert.ok(css.includes('#signalBanner{position:static'));
  assert.ok(app.includes('sb-card')&&app.includes('详情▾'));
  assert.ok(!css.includes('#signalBanner{position:fixed;top:calc(env(safe-area-inset-top,0px) + 10px);left:50%')||css.indexOf('#signalBanner{position:static')>css.indexOf('left:50%'));
});
console.log('test-v350 side: ok');
