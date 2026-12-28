/* v3.39 AI调度中心：并行模型/功能车道 + 融合仲裁 + 安全动作 */
const fs = require('fs'), path = require('path');
let pass = 0, fail = 0;
const ok = (c, n) => { c ? pass++ : (fail++, console.log('FAIL', n)); };
const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'css/style.css'), 'utf8');
const O = require('../js/orchestrator.js');
const { buildInline } = require('./build-inline.js');

(async () => {
  ok(html.includes('v3.39') && html.includes('AI调度中心') && html.includes('aiManagerBoard'), '调度中心入口/徽章');
  ok(html.includes('立即并行巡检') && html.includes('aiManagerMode'), '巡检按钮/模式选择');
  ok(html.includes('js/orchestrator.js'), 'orchestrator 已接入');
  ok(app.includes('aiManagerRun') && app.includes('runParallel(tasks)'), '并行调度接入 app');
  ['LightGBM 主判断','Kronos K线形态','Chronos 波动风险','CryptoBERT 新闻情绪','Qwen/外部AI解释',
   '行情功能','聪明钱功能','风险/持仓功能','跟单/模拟功能','数据连接功能','快讯/异动功能','本地模型管理']
    .forEach(x => ok(app.includes(x), '车道 ' + x));
  ok(app.includes('运行时未接入') && app.includes('不冒充'), '未接运行时诚实标注');
  ok(app.includes('不自动真实下单') && app.includes('未自动全停'), '安全边界');
  ok(app.includes("aiManagerMode: 'assist'"), '默认辅助模式');
  ok(css.includes('.ai-manager') && css.includes('.aim-grid'), '调度中心样式');

  // 真并行：3条各120ms，总耗时应远小于串行360ms
  const t0 = Date.now();
  const r = await O.runParallel([1,2,3].map(i => ({ id:'t'+i, label:'车道'+i, timeoutMs:2000,
    run: async () => { await new Promise(s=>setTimeout(s,120)); return { ok:true, summary:'done'+i }; } })));
  ok(Date.now()-t0 < 300 && r.okCount === 3, '真并行总耗时 ' + r.totalMs + 'ms');
  // 超时/失败不阻塞
  const r2 = await O.runParallel([
    { id:'slow', label:'慢', timeoutMs:50, run: async () => { await new Promise(s=>setTimeout(s,300)); return {ok:true}; } },
    { id:'bad', label:'坏', timeoutMs:500, run: async () => { throw new Error('boom'); } },
    { id:'good', label:'好', timeoutMs:500, run: async () => ({ ok:true, summary:'ok' }) }]);
  ok(r2.lanes[0].status==='timeout' && r2.lanes[1].status==='error' && r2.lanes[2].ok, '超时失败隔离');
  // 融合仲裁
  const bull = O.fuseEvidence([{ok:true,vote:.8,weight:3,risk:30},{ok:true,vote:.6,weight:3},{ok:true,vote:.5,weight:2}]);
  ok(bull.decision==='偏多' && bull.coverage>=80, '多头融合');
  const conflict = O.fuseEvidence([{ok:true,vote:.9,weight:3},{ok:true,vote:-.9,weight:3},{ok:true,vote:.2,weight:2}]);
  ok(conflict.decision==='弃权' && conflict.conflict>=0.55, '冲突弃权');
  const veto = O.fuseEvidence([{ok:true,vote:.9,weight:5,risk:90},{ok:true,vote:.8,weight:5}]);
  ok(veto.decision==='弃权', '高风险否决');
  const thin = O.fuseEvidence([{ok:true,vote:.9,weight:1}]);
  ok(thin.decision==='弃权', '覆盖不足弃权');
  // 代理
  const candles = Array.from({length:60},(_,i)=>({close:100+i,high:101+i,low:99+i,open:100+i,volume:10}));
  ok(O.trendProxy(candles).vote > 0, '趋势代理');
  ok(O.volatilityProxy(candles).risk >= 5, '波动代理');
  ok(O.sentimentProxy(15,['买入突破','净流入利好','看多增持']).vote > 0, '情绪代理');
  const acts = O.planActions({dataStale:true,anomalyLevel:3,risk:90,modelsMissing:['kronos-base']});
  ok(acts.length>=4 && acts.every(a=>a.safe), '安全动作规划');
  ok(!JSON.stringify(acts).includes('真实下单'), '动作不含真实下单');

  const inline = buildInline(root);
  ok(inline.html.includes('orchestrator.js 内联') && inline.html.includes('AI 调度中心'), '单文件内联含调度');
  ok(!/<script src=/.test(inline.html), '内联无外链脚本');
  const pkg = JSON.parse(fs.readFileSync(path.join(root,'desktop/package.json'),'utf8'));
  ok(pkg.version==='3.39.0', '桌面 3.39.0');
  const buildSh = fs.readFileSync(path.join(root,'android/build.sh'),'utf8');
  ok(buildSh.includes('--version-code 43 --version-name 3.39'), '安卓 3.39/code43');
  console.log(`test-v339: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
