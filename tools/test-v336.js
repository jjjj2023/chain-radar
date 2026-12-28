/* v3.38 模型启用入口：显眼大按钮+单模型启用+下完自动启用 */
const fs=require('fs'),path=require('path');let pass=0,fail=0;
const ok=(c,n)=>{c?pass++:(fail++,console.log('FAIL',n));};
const s=fs.readFileSync(path.join(__dirname,'../js/v332.js'),'utf8');
const idx=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
ok(idx.includes('v3.38'),'徽章 v3.38');
ok(s.includes('一键启用全部已下载模型'),'一键启用大按钮');
ok(s.includes('启用这个模型'),'单模型启用按钮');
ok(s.includes('已启用·影子运行中'),'已启用状态');
ok(s.includes('enabled: true'),'下完自动启用');
ok(s.includes('enabledModels'),'enabledModels 导出');
ok(s.includes('#ff8c1a'),'橙色显眼');
const M=require('../js/v332.js'); ok(M.VERSION==='3.38','VERSION 3.38');
console.log(`test-v336: ${pass} passed, ${fail} failed`);process.exit(fail?1:0);
