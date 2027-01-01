const fs=require('fs'),assert=require('assert');let n=0;
function ok(name,cond){assert.ok(cond,name);n++;console.log('ok -',name);}
const css=fs.readFileSync('css/style.css','utf8');
ok('猎杀行禁止flex收缩',/\.hunt-rows>\*\{flex:0 0 auto\}/.test(css));
ok('猎杀行高度自适应内容',/\.hunt-row\{[^}]*min-height:min-content;height:auto;flex:0 0 auto;overflow:visible/.test(css));
ok('榜单容器内滚动',/\.hunt-rows\{flex:1;min-height:0;max-height:none;overflow-y:auto/.test(css));
ok('同类滚动列表防收缩',css.includes('.ot-list>*,.timing-list>*,.cmd-list>*{flex-shrink:0}'));
console.log('test-v359-huntrows:',n,'passed');
// v3.59 猎杀完善:近距分级/只看确认/ΔOI/清算公式
const H=require('../js/hunting.js');
const cs=[];let p=100;for(let i=0;i<120;i++){p*=1+(i%7-3)*0.002;cs.push({time:1700000000000+i*3600000,open:p,high:p*1.004,low:p*0.996,close:p*1.001,volume:1000+i});}
const z=H.compute(cs,{price:p,excludeLast:true,oiSeries:cs.map((c,i)=>({time:c.time,oiUsd:1e6+i*2000}))});
ok('ΔOI口径标注',z&&/ΔOI/.test(z.source));
ok('近距分级字段',z&&(!z.upper||['贴身','近','正常'].includes(z.upper.near)));
const rows=[{symbol:'A',upper:{confirm:'猎杀空'},lower:null,comp:{score:70}},{symbol:'B',upper:{},lower:{},comp:{score:90}}];
ok('只看已确认过滤',H.rankRows(rows,'confirm').length===1&&H.rankRows(rows,'confirm')[0].symbol==='A');
const fs2=require('fs');ok('清算公式标准口径',fs2.readFileSync('js/hunting.js','utf8').includes('1 / lev - 0.005'));
console.log('test-v359-huntrows total:',n,'passed');
