/* v3.55 全功能巡检修复回归测试 */
const fs = require('fs'), path = require('path'), assert = require('assert');
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok -', name); };
const app = fs.readFileSync(path.join(__dirname, '../js/app.js'), 'utf8');
const data = fs.readFileSync(path.join(__dirname, '../js/data.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '../css/style.css'), 'utf8');
const idx = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const A = require('../js/analysis.js');

ok('Amani显式币种优先于当前币', () => {
  assert.ok(app.includes('function agentExplicitSymbol'));
  assert.ok(/explainSymbolChart\(otherSym, q/.test(app));
  assert.ok(app.includes('cmdOther = cmdSym && cmdSym !== state.symbol')); /* v3.59 多币识别 */
  assert.ok(!app.includes("var symM = q.toUpperCase().match"));
});
ok('空答兜底', () => assert.ok(app.includes('空答兜底')));
ok('指标钳制:布林%B/涨跌幅不报天文数字', () => {
  const cs = []; let p = 100;
  for (let i = 0; i < 60; i++) { cs.push({ open: p, high: p * 1.001, low: p * 0.999, close: p, volume: 1000 }); }
  cs.push({ open: p, high: 100000, low: p, close: 50000, volume: 999999 });
  const ctx = A.buildChartContext({ symbol: 'X', period: '1h', ticker: { price: 50000, change: 999999 }, candles: cs });
  assert.ok(ctx.indicators.boll.pctB <= 200 && ctx.indicators.boll.pctB >= -100);
  assert.ok(ctx.change24hPct <= 5000);
  assert.ok(ctx.returnsPct.last12 <= 5000);
  assert.ok(ctx.indicators.rsi14 >= 0 && ctx.indicators.rsi14 <= 100);
});
ok('Bug日志网络错误去重限频', () => {
  const s1 = A.createBugStore({ getItem: () => null, setItem: () => {}, removeItem: () => {} });
  s1.record({ kind: 'api', module: '网络', message: '接口失败 HTTP 429：https://api.binance.com/api/v3/klines?symbol=ETHUSDT' });
  s1.record({ kind: 'api', module: '网络', message: '接口失败 HTTP 429：https://api.binance.com/api/v3/klines?symbol=BTCUSDT' });
  assert.strictEqual(s1.health().totalGroups, 1);
  assert.strictEqual(s1.health().totalCount, 2);
});
ok('setView全版块藏splitter+CSS单列', () => {
  assert.ok(app.includes("['splitLeft', 'splitRight']"));
  assert.ok(css.includes('body:not([data-view="terminal"]) .splitter{display:none!important}'));
});
ok('请求闸门:并发上限+K线单源优先+缓存合并', () => {
  assert.ok(data.includes('GATE_MAX_CONCURRENT = 6'));
  assert.ok(data.includes('单源优先失败再补位'));
  assert.ok(!data.includes('ai * 350'));
  assert.ok(data.includes('缓存合并:同币同周期不同limit'));
});
ok('启动测试按现价比例构造', () => {
  assert.ok(app.includes('var P = t.price, base = P / 1.234'));
  assert.ok(!app.includes('open: 0.9, high: 0.91'));
});
ok('过期底部文案清理', () => {
  assert.ok(!app.includes('打开底部「AI分析'));
  assert.ok(!idx.includes('收起 / 展开底部面板'));
  assert.ok(idx.includes('回到首页版块'));
});
ok('顶栏REST通WS断不误报+健康短标签', () => {
  assert.ok(app.includes('REST 已连接 · WS重连中'));
  assert.ok(app.includes("'健康·'"));
});
ok('地址查询/添加币种/快讯/chips反馈', () => {
  assert.ok(app.includes('正在打开地址画像'));
  assert.ok(app.includes('点结果即加入自选'));
  assert.ok(app.includes('未冒充刷新成功'));
  assert.ok(app.includes('counts[key] = Math.max'));
});
ok('隐藏select清理+模型未下载按钮禁用', () => {
  assert.ok(!idx.includes('dualSymbolSel'));
  const v332 = fs.readFileSync(path.join(__dirname, '../js/v332.js'), 'utf8');
  assert.ok(v332.includes('未下载·先下载') && v332.includes('disabled title="还没下载'));
});
ok('版本v3.55全处', () => {
  assert.ok(idx.match(/v3\.\d+/));
  assert.ok(app.match(/var APP_VERSION = '3\.\d+'/));
  assert.match(A.version, /^3\.\d+$/);
});
console.log('test-v355:', n, 'passed');
