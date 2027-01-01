const H=require('../js/hunting.js'),fs=require('fs'),assert=require('assert');
let n=0;function ok(name,fn){fn();n++;console.log('ok -',name);}
function mk(){let p=100,out=[];for(let i=0;i<220;i++){let o=p;p*=1+((i%7)-3)*0.001;out.push({open:o,high:Math.max(o,p)*1.003,low:Math.min(o,p)*0.997,close:p,volume:1000+i});}return out;}
ok('猎杀带整段在现价外侧，不重叠误报',()=>{const z=H.compute(mk(),{});assert.ok(z.upper.lo>z.price);assert.ok(z.lower.hi<z.price);});
ok('资金费不对称阈值与全站一致',()=>{assert.strictEqual(H.compute(mk(),{funding:-0.0004}).crowd,'空头拥挤');assert.strictEqual(H.compute(mk(),{funding:0.0004}).crowd,'中性');});
ok('未确认猎杀区不给方向分',()=>{const z={upper:{side:'upper',lo:105,hi:106,distPct:5,strength:80,labels:[]},lower:null,nearest:{side:'upper',name:'空头猎杀区',distPct:5,strength:80},tooClose:false,crowd:'中性'};const c=H.composite(mk(),{hunt:z,trendScore:0});assert.strictEqual(c.parts[0].dir,'flat');assert.strictEqual(c.dir,'弃权');assert.strictEqual(c.invalidation,null);});
ok('上下同时确认取最近，同龄冲突弃权猎杀分',()=>{const base={upper:{side:'upper',lo:105,hi:106,distPct:5,strength:80,confirm:'猎杀空',confirmAge:3,labels:[]},lower:{side:'lower',lo:94,hi:95,distPct:5,strength:80,confirm:'猎杀多',confirmAge:0,labels:[]},nearest:null,tooClose:false,crowd:'中性'};assert.strictEqual(H.composite(mk(),{hunt:base,trendScore:0}).parts[0].dir,'long');base.lower.confirmAge=3;const c=H.composite(mk(),{hunt:base,trendScore:0});assert.strictEqual(c.parts[0].dir,'flat');assert.ok(c.conflicts.length);});
ok('插针与确认同源只计增量',()=>{const cs=mk(),z=H.compute(cs,{});const c=H.composite(cs,{hunt:z,trendScore:0});const w=c.parts.find(p=>p.name==='插针');if(z.upper.confirm&&w.dir==='short')assert.ok(w.pts<=6);});
ok('聪明钱OI缺失明示未知不给分',()=>{const c=H.composite(mk(),{trendScore:0});assert.ok(/未知/.test(c.parts.find(p=>p.name==='聪明钱').note));assert.ok(/未知/.test(c.parts.find(p=>p.name==='OI变化').note));});
ok('app缓存分周期且接线聪明钱OI',()=>{const app=fs.readFileSync('js/app.js','utf8');assert.ok(app.includes("huntCache[hSym + '|' + hPer]"));assert.ok(app.includes('huntFresh(state.symbol, state.period)'));assert.ok(app.includes('huntSmartOi'));assert.ok(!app.includes('huntCache[sym] ='));});
console.log('test-v355-hunting:',n,'passed');
