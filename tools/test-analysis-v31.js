/* v3.1 AI 自动分析单测：Bug 分类去重导出 + 优化总结 + 分享文案/脱敏 */
'use strict';
const fs = require('fs');
const path = require('path');
const A = require('../js/analysis.js');
let pass = 0, fail = 0;
function ok(cond, name) { if (cond) { pass++; } else { fail++; console.log('FAIL:', name); } }
function mem() { const m = {}; return { getItem: k => k in m ? m[k] : null,
  setItem: (k, v) => { m[k] = String(v); }, removeItem: k => { delete m[k]; } }; }

/* Bug store */
const store = A.createBugStore(mem());
store.record({ kind: 'js-error', message: 'Cannot read properties of undefined (reading price) apiKey=SECRET123456',
  stack: 'at render (js/chart.js:10) 0x' + 'a'.repeat(64), at: 1000 });
store.record({ kind: 'js-error', message: 'Cannot read properties of undefined (reading price) apiKey=OTHER999',
  stack: 'at render (js/chart.js:10)', at: 2000 });
store.record({ kind: 'api', message: '接口失败 HTTP 451：https://api.example.com/x?token=abc123', at: 3000 });
store.record({ kind: 'connection', message: '数据连接断开/降级：binance-futures degraded（地区限制）', at: 4000 });
store.record({ kind: 'longtask', message: '渲染长任务卡顿 350ms', at: 5000 });
store.markManual('点下单没反应，地址 0x1234567890abcdef1234567890abcdef12345678', 6000);
const list = store.list();
ok(list.length === 5, '去重后 5 类，实际 ' + list.length);
const dup = list.find(g => g.count === 2);
ok(!!dup && dup.module === '图表' && dup.severity === '严重', '重复 JS 错误去重计数+图表+严重');
ok(dup.firstAt === 1000 && dup.lastAt === 2000, '首次/最近时间');
ok(store.health(7000).level === 'critical', '健康=有严重错误');
const sum = store.summarize(7000);
ok(/最优先处理/.test(sum.conclusion) && sum.fixOrder.length === 5, '总结结论+修复顺序');
ok(sum.fixOrder[0].severity === '严重' && !!sum.fixOrder[0].cause && !!sum.fixOrder[0].workaround, '修复顺序含原因/绕过');
const bugMd = A.bugMarkdown(store, { device: '安卓 · test@example.com', exportedAt: 7000 });
['App：链上雷达 ChainRadar v3.23', '设备/系统', '时间范围', '问题清单', '严重', '图表', '次数：2',
 '可能原因', '临时绕过', '给 Amani 的指令清单', '先修严重 Bug', '打包 Windows 单文件 exe + 安卓 APK',
 '截图自查'].forEach(x => ok(bugMd.includes(x), 'Bug导出含 ' + x));
['SECRET123456', 'OTHER999', 'abc123', 'a'.repeat(64), 'test@example.com',
 '0x1234567890abcdef1234567890abcdef12345678'].forEach(x => ok(!bugMd.includes(x), 'Bug导出不含敏感 ' + x.slice(0, 12)));
store.clear();
ok(store.list().length === 0 && store.health().level === 'ok', '清空后健康正常');
/* 上限防爆 */
const capped = A.createBugStore(mem(), { maxGroups: 10 });
for (let i = 0; i < 30; i++) capped.record({ kind: 'api', message: '接口失败 编号' + String.fromCharCode(65 + i) + 'x' });
ok(capped.list().length <= 10, '日志上限防爆');

/* 优化总结：注入模拟行情/模拟盘 */
const opt = A.buildOptimization({
  symbol: 'BTC', regime: { key: 'volatile', label: '高波动', focus: '减小仓位' },
  factors: [{ name: '聪明钱共识', value: 55 }, { name: '大额资金流', value: -40 },
    { name: '价格动量24h', value: 30 }, { name: '资金费率', value: null }, { name: '情绪(恐贪)', value: 10 }],
  consensus: { score: 55, longPct: 72, whaleLongPct: 85, smartLongPct: 50 },
  signalScore: 28, credibility: 62, risk: 78, funding: 0.0009, liquidation: null,
  anomalies: [{}, {}, {}, {}, {}],
  tickers: [{ symbol: 'BTC', change: 3.2, volume: 5e9 }, { symbol: 'ETH', change: 5.1, volume: 3e9 },
    { symbol: 'SOL', change: -4.0, volume: 1e9 }, { symbol: 'DOGE', change: -7.5, volume: 8e8 }],
  paper: { totalTrades: 60, winRate: 38, totalPnl: -320, maxDrawdownPct: 14, equity: 9680, worstTrade: -180,
    config: { orderUsd: 200, maxOrderUsd: 1000, leverage: 5, stopLossPct: 6, dailyLossLimit: 0,
      filters: { minSizeUsd: 0, minWinRate: 40 } } },
  largeUsd: 50000 });
ok(/高波动/.test(opt.headline) && /偏多/.test(opt.headline), '市场状态一句话');
ok(opt.rankingAvailable && opt.strong[0].symbol === 'ETH' && opt.weak[0].symbol === 'DOGE', '强弱排行');
ok(opt.conflicts.length >= 2, '因子冲突+巨鲸分歧');
ok(opt.risks.length >= 3, '风险提示');
ok(opt.missing.some(x => /清算/.test(x)), '数据不足标注清算');
const ids = opt.suggestions.map(s => s.id);
['paper-leverage', 'paper-size', 'paper-minwin', 'paper-minsize', 'paper-stop', 'paper-dailyloss', 'alert-large-up']
  .forEach(id => ok(ids.includes(id), '建议含 ' + id));
ok(opt.suggestions.every(s => s.apply.type === 'paper' || s.apply.type === 'reminder'),
  '建议只指向模拟/提醒，绝不真实');
ok(opt.suggestions.every(s => s.basis && s.expected && s.risk), '建议含依据/预期/风险');
const optMd = A.optimizationMarkdown(opt, { device: 'Windows PC', exportedAt: 7000 });
['加密货币优化总结', '市场状态一句话', '强弱币种排行', '一致性 / 冲突点', '风险提示', '模拟盘表现',
 '优化建议清单', '依据数据', '建议参数', '预期改善', '不承诺收益', '给 Amani 的指令清单',
 '真实交易参数不要自动改'].forEach(x => ok(optMd.includes(x), '优化导出含 ' + x));
/* 数据不足不编造 */
const empty = A.buildOptimization({});
ok(!empty.rankingAvailable && empty.missing.length >= 4 && empty.suggestions.length === 0, '空数据不编造');

/* 分享入口与文案准确（源码断言） */
const app = fs.readFileSync(path.join(__dirname, '..', 'js', 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const java = fs.readFileSync(path.join(__dirname, '..', 'android/src/com/chen/chainradar/MainActivity.java'), 'utf8');
['一键分享给 Amani', '复制给 Amani', '导出文件', '不能在后台直接联系 Amani',
 '需要你点一次发送', '收到后优化下一版本', 'shareText', 'navigator.share', 'mailto:']
  .forEach(x => ok(app.includes(x), 'app.js 含 ' + x));
ok(html.includes('data-btab="analysis"') && html.includes('id="btnHealth"'), '入口：AI分析页签+健康指示');
ok(java.includes('Intent.ACTION_SEND') && java.includes('createChooser'), '安卓系统分享面板');
ok(!/自动发送成功|已自动发给 Amani/.test(app), '不假装已自动发送');


/* 搜索匹配：中英文/拼音/大小写/模糊/空结果 */
ok(A.matchSymbols('btc', [])[0].symbol === 'BTC', '小写 btc 找到 BTC');
ok(A.matchSymbols('比特币', [])[0].symbol === 'BTC', '中文 比特币 找到 BTC');
ok(A.matchSymbols('bitebi', [])[0].symbol === 'BTC', '拼音 bitebi 找到 BTC');
ok(A.matchSymbols('以太坊', [])[0].symbol === 'ETH', '中文 以太坊 找到 ETH');
ok(A.matchSymbols('BT', [{ symbol: 'BTC' }, { symbol: 'BTT' }]).length >= 1, '前缀模糊匹配');
ok(A.matchSymbols('不存在的币xyz', []).length === 0, '空结果不报错');
ok(A.resolveSymbolQuery('狗狗币', []) === 'DOGE', '中文名解析 DOGE');
ok(A.resolveSymbolQuery('pepe', []) === 'PEPE', '小写解析 PEPE');
ok(A.classifyModule('输入法组字时搜索框出错', '') === '界面', '输入法问题归界面分类');

/* IME 组字序列：组字中不搜索/不确认，回车选词不误选，结束后放行，删除不报错 */
(function () {
  const guard = A.createImeGuard();
  let searches = 0, confirms = 0;
  const onInput = e => { if (guard.shouldHandleInput(e)) searches++; };
  const onEnter = e => { if (guard.shouldConfirm(e)) confirms++; };
  guard.start();                                   // compositionstart（拼音 bi…）
  onInput({ isComposing: true }); onInput({ isComposing: true });
  onEnter({ isComposing: true, key: 'Enter' });   // 回车选候选词
  onEnter({ keyCode: 229, key: 'Enter' });        // 部分 WebView 的 229
  ok(searches === 0 && confirms === 0, '组字中不搜索、不误确认');
  guard.end();                                     // compositionend 上屏「比特币」
  onInput({ isComposing: false });
  ok(searches === 1, '组字结束后才搜索');
  onEnter({ isComposing: false, key: 'Enter' });
  ok(confirms === 1, '上屏后回车才确认选中');
  onInput({}); onInput({});                        // 删除/清空
  ok(searches === 3, '删除清空不报错');
})();
const appSrc = fs.readFileSync(path.join(__dirname, '..', 'js', 'app.js'), 'utf8');
['bindImeSafe($(\'globalSearch\')', 'bindImeSafe($(\'leftSearch\')', 'bindImeSafe($(\'addrInput\')',
 'bindImeSafe($(\'helpSearch\')', 'bindImeSafe($(\'nlInput\')', 'bindImeSafe($(\'agentInput\')',
 'compositionstart', 'compositionend', '没找到'].forEach(x =>
  ok(appSrc.includes(x), 'app.js IME/搜索含 ' + x));


/* AI 多空评分 / 中性 / 排序 / 数据不足 */
ok(A.scoreDirection({price:100,change:12,volume:5e8}).direction==='做多','大涨判做多');
ok(A.scoreDirection({price:100,change:-12,volume:5e8}).direction==='做空','大跌判做空');
ok(A.scoreDirection({price:100,change:0.3,volume:1e6}).direction==='中性','小涨判中性');
ok(A.scoreDirection({}).direction==='数据不足','无数据标数据不足');
ok(A.scoreDirection({price:100,change:12,volume:5e8}).strength>=70,'做多强度分');
const pool=[{symbol:'A',price:1,change:10,volume:1e8},{symbol:'B',price:1,change:-10,volume:1e8},{symbol:'C',price:1,change:0,volume:1e6}];
ok(A.sortByDirection(pool,'long')[0].symbol==='A','做多强度排行第一');
ok(A.sortByDirection(pool,'short')[0].symbol==='B','做空强度排行第一');
const t0=Date.now(); const big=Array.from({length:3000},(_,i)=>({symbol:'C'+i,price:1,change:(i%41)-20,volume:1e6+i}));
A.sortByDirection(big,'long'); ok(Date.now()-t0<2000,'3000币排序性能 '+(Date.now()-t0)+'ms');
ok(A.matchSymbols('冷门币xyz',big).length===0,'冷门搜索空结果不报错');
ok(A.matchSymbols('c2999',big)[0].symbol==='C2999','搜索覆盖全池冷门币');
/* 多源聚合解析/去重 */
const D=require('../js/data.js')._test;
ok(D.parseOkxTickers({data:[{instId:'BTC-USDT-SWAP',last:'100',open24h:'98'}]},'SWAP')[0].source==='OKX合约','OKX解析标注来源');
ok(D.parseBybitTickers({result:{list:[{symbol:'ETHUSDT',lastPrice:'50',price24hPcnt:'0.02'}]}},'linear')[0].change24hPct===2,'Bybit解析涨跌');
const merged=D.mergePools([{symbol:'BTC'}],[{name:'OKX',rows:[{symbol:'BTC'},{symbol:'FOO'}],ok:true},{name:'Bybit',rows:null,ok:false}]);
ok(merged.rows.length===2 && merged.sources[1].ok===false,'聚合去重+失败源标注');
ok(appSrc.includes('openAiDetail') && appSrc.includes('已接入'),'AI详情与接入数文案');
(async function () {
  const calls = [];
  const d = await D.fetchWithFailover('binance', '/api/v3/ticker/24hr', null,
    url => { calls.push(url); return url.includes('data-api')
      ? Promise.reject(new Error('HTTP 403')) : Promise.resolve({ ok: 1 }); }, 'Binance');
  ok(d.ok === 1 && calls.length === 2, '主端点403自动切换备用');
  const h = D.getSourceHealth().sources.find(x => x.key === 'binance');
  ok(h.status === '已切换备用' && h.endpointCount >= 3, '健康面板状态已切换备用');
  let code = null;
  try { await D.fetchWithFailover('okx', '/x', null,
    () => Promise.reject(new Error('timeout')), 'OKX'); } catch (e) { code = e.code; }
  ok(code === 'ALL_ENDPOINTS_DOWN', '全端点失败明确报错走补位/缓存');
  ok(D.getSourceHealth().repairLog.length >= 2, '修复日志记录');
  console.log('analysis v3.1: ' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
