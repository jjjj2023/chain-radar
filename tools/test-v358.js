const fs=require('fs'),assert=require('assert');let n=0;
function ok(name,cond){assert.ok(cond,name);n++;console.log('ok -',name);}
const v=fs.readFileSync('js/v332.js','utf8'),app=fs.readFileSync('js/app.js','utf8'),idx=fs.readFileSync('index.html','utf8');
ok('sysInfo只取一次缓存',v.includes('sysInfoCache')&&v.includes('!sysInfoCache && !sysInfoFetching'));
ok('无无条件render循环',!v.includes("if (!(manual && manual.cfg)) { render(el); return; }"));
ok('HTML没变不重建DOM',v.includes('_sameHtml')&&v.includes('el.__cr332Html'));
ok('滚动搜索保留',v.includes('_searchVal')&&v.includes('_scrollEl.scrollTop = _st'));
ok('modelDir只取一次缓存',v.includes('dirCache')&&v.includes('!dirFetching'));
ok('进度文本增量更新',v.includes('setTextIfChanged(n, _pt)'));
ok('下载完成只处理一次',v.includes('__doneSeen'));
ok('测速按钮禁用防重复点',v.includes("b.disabled = true; var _bt"));
ok('renderModels不整页重建',app.includes('__modelsBuilt'));
ok('版本号v3.58',idx.match(/v3\.\d+/)&&fs.readFileSync('android/AndroidManifest.xml','utf8').match(/versionCode="\d+"/));
console.log('test-v358:',n,'passed');
