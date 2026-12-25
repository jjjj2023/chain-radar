'use strict';
const fs=require('fs'),path=require('path');
const A=require('../js/analysis.js'), D=require('../js/data.js');
let pass=0,fail=0; const ok=(n,c)=>{c?pass++:fail++;console.log((c?'PASS ':'FAIL ')+n)};
ok('version 3.6',A.version==='3.19');
// fab clamp/snap
let c=A.clampFabPos(-50,9999,100,44,412,915,66); ok('fab clamp in-screen above nav',c.x===6&&c.y===915-44-6-66);
let s=A.snapFabEdge(60,300,100,44,412,915,66); ok('fab snap left',s.x===6&&s.y===300);
s=A.snapFabEdge(300,300,100,44,412,915,66); ok('fab snap right',s.x===412-100-6);
c=A.clampFabPos(200,200,46,46,915,412,10); ok('fab landscape clamp',c.x===200&&c.y===200);
// gate parse
const g=D._test.parseGateCandles([["1700000000","1234","2.2","2.5","2.0","2.1","999"]]);
ok('gate candle parse ts-sec->ms OHLC order',g.length===1&&g[0].t===1700000000000&&g[0].o===2.1&&g[0].c===2.2&&g[0].h===2.5&&g[0].l===2.0);
ok('gate interval map',D._test.gateInterval('15m')==='15m'&&D._test.gateInterval('3m')==='5m');
const names=D._test.klineSourceAttempts('SXP','15m',100,Date.now()).map(a=>a.name);
ok('kline sources include gate+mexc',names.includes('gate-spot')&&names.includes('mexc-spot'));
ok('kline sources >=7 kinds',new Set(names).size>=7);
// static layout checks
const css=fs.readFileSync(path.join(__dirname,'../css/style.css'),'utf8');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const app=fs.readFileSync(path.join(__dirname,'../js/app.js'),'utf8');
ok('mobile chart height >=40dvh',/#chartWrap\{order:4;flex:none;height:50dvh/.test(css));
ok('brief below chart order',/\.brief-card\{order:6/.test(css)&&/\.interpret\{order:7/.test(css));
ok('mobile nav 7 cols',/#mobileNav\{grid-template-columns:repeat\(7,1fr\)\}/.test(css));
ok('nav slim 5 primary', (html.match(/data-mtab=/g)||[]).length===6 && html.includes('data-mtab="advisor"') && app.includes('mineMoreKopt'));
ok('version shown mine/settings',app.includes('ChainRadar v3.19')&&html.includes('ChainRadar v3.19'));
ok('fab drag pointer+longpress+memory',app.includes('pointerdown')&&app.includes('chainradar.fab.v1')&&app.includes('snapFabEdge'));
ok('fab settings restore',html.includes('btnFabReset')&&html.includes('data-fab="hide"'));
console.log(`\nv3.5: ${pass} passed, ${fail} failed`); process.exit(fail?1:0);
