const fs=require('fs'),assert=require('assert');let n=0;const ok=(name,fn)=>{fn();n++;console.log('ok',name);};
const smart=fs.readFileSync(__dirname+'/../js/smart.js','utf8');
const app=fs.readFileSync(__dirname+'/../js/app.js','utf8');
const css=fs.readFileSync(__dirname+'/../css/style.css','utf8');
const html=fs.readFileSync(__dirname+'/../index.html','utf8');
ok('version badge 3.22',()=>assert.ok(html.includes('ver-badge">v3.23')));
ok('fills concurrency2+retry+queue',()=>{
  assert.ok(smart.includes('mapLimit(uniq, 2'));assert.ok(smart.includes('fetchFillsRetry'));
  assert.ok(smart.includes('限流暂停改为排队等待'));assert.ok(!smart.includes('Math.min(600000'));
});
ok('cache degraded not blank',()=>{
  assert.ok(smart.includes('loadActivityCache'));assert.ok(smart.includes('缓存降级'));
  assert.ok(smart.includes('errors.length < uniq.length * 0.3'));
  assert.ok(app.includes('act.degraded'));
});
ok('copy list scroll + page scroll',()=>{
  assert.ok(css.includes('.ct-list{max-height:min(52dvh,560px);overflow-y:auto'));
  assert.ok(css.includes('#smartView{overflow-y:auto'));
  assert.ok(css.includes('touch-action:pan-y'));
});
ok('search box + guide',()=>{
  assert.ok(app.includes('id="ctSearch"')&&app.includes('搜带单员：中文名 / 拼音首字母 / UID / 0x地址'));
  assert.ok(app.includes('添加自选带单员')&&app.includes('data-ct-search'));
  assert.ok(app.includes('如何自己在其他平台找到带单员'));
  assert.ok(app.includes('币安')&&app.includes('欧易 OKX')&&app.includes('Bybit'));
  assert.ok(app.includes('胜率≥55%')&&app.includes('最大回撤')&&app.includes('跟单人数'));
});
console.log('v318 tests passed:',n);
