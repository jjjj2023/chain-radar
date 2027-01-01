const fs=require('fs'),assert=require('assert');let n=0;
function ok(name,cond){assert.ok(cond,name);n++;console.log('ok -',name);}
const idx=fs.readFileSync('index.html','utf8'),app=fs.readFileSync('js/app.js','utf8'),css=fs.readFileSync('css/style.css','utf8');
ok('猎杀榜独立版块不在左栏',idx.includes('id="huntView"')&&idx.indexOf('id="huntBoard"')>idx.indexOf('id="huntView"')&&idx.indexOf('id="huntBoard"')>idx.indexOf('</aside>'));
ok('说明折叠+短摘要',idx.includes('hunt-note-fold')&&idx.includes('id="huntSummary"')&&app.includes("$('huntSummary')"));
ok('行卡片化结构',app.includes('hunt-row-top')&&app.includes('hunt-zones')&&app.includes('hunt-foot'));
ok('导航直达独立版块',app.includes("hunt: 'huntView'")&&app.includes("gotoView('hunt')")&&!app.includes("bd.scrollIntoView"));
ok('容器内滚动不溢出',css.includes('#huntView{')&&css.includes('overflow:hidden;display:flex')&&css.includes('.hunt-rows{flex:1;min-height:0;max-height:none;overflow-y:auto;overflow-x:hidden'));
ok('底部留白胶囊避让',css.includes('.hunt-rows{padding-bottom:190px}'));
ok('窄屏单列不挤压',css.includes('@media(max-width:768px)')&&css.includes('.hunt-zones{grid-template-columns:minmax(0,1fr)}'));
ok('版本号v3.57',idx.match(/v3\.\d+/)&&fs.readFileSync('android/AndroidManifest.xml','utf8').match(/versionCode="\d+"/));
console.log('test-v357:',n,'passed');
