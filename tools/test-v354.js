/* v3.54 🚀启动雷达（研究校准阈值）+ 版块拆分行为测试 */
const assert = require('assert'), fs = require('fs'), path = require('path');
const L = require('../js/launch.js');
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok -', name); };
const NOW = Date.UTC(2026, 11, 31, 0, 0, 0);
function cs1h(lastClose, lastVol, bars) {
  const a = [], N = bars || 80;
  for (let i = 0; i < N; i++) a.push({ time: NOW - (N - i) * 3600e3, open: 1, high: 1.01, low: 0.99, close: 1, volume: 100000 });
  a.push({ time: NOW, open: 1, high: lastClose * 1.02, low: 1, close: lastClose, volume: lastVol || 900000 });
  return a;
}
function cs15(lastClose, lastVol) {
  const a = [];
  for (let i = 0; i < 60; i++) a.push({ time: NOW - (60 - i) * 900000, open: 1, high: 1.01, low: 0.99, close: 1, volume: 25000 });
  a.push({ time: NOW, open: 1, high: lastClose * 1.02, low: 1, close: lastClose, volume: lastVol || 400000 });
  return a;
}
function oiSeries(from, to, priceTo) {
  const a = [];
  for (let i = 0; i < 25; i++) { const f = i / 24;
    a.push({ time: NOW - (24 - i) * 3600e3, oiCoins: from + (to - from) * f,
      oiUsd: (from + (to - from) * f) * 1, price: 1 + ((priceTo || 1) - 1) * f }); }
  return a;
}
const large = { symbol: 'AAA', price: 1.2, change24hPct: 22, volume24hUsd: 200000000,
  oiUsd: 50000000, fundingPct8h: 0.01, now: NOW };
const micro = { symbol: 'MAGMA', price: 1.35, change24hPct: 40, volume24hUsd: 3200000,
  oiUsd: 2100000, fundingPct8h: 0.02, now: NOW };

ok('启动确认：大币1h涨≥15%且量比≥8倍', () => {
  const r = L.classify({ ...large, candles1h: cs1h(1.2), candles15m: cs15(1.2) });
  assert.strictEqual(r.stage, '启动'); assert.strictEqual(r.level, '确认');
  assert.ok(r.metrics.volRatio1h >= 8);
});
ok('强启动：1h涨≥25%', () => {
  const r = L.classify({ ...large, price: 1.3, candles1h: cs1h(1.3), candles15m: cs15(1.3) });
  assert.strictEqual(r.level, '强启动');
});
ok('15m预警：涨≥8%量≥10倍进观察（未确认）', () => {
  const r = L.classify({ ...large, price: 1.1, change24hPct: 10,
    candles1h: cs1h(1.1, 300000), candles15m: cs15(1.1) });
  assert.strictEqual(r.stage, '启动'); assert.strictEqual(r.level, '预警观察');
});
ok('极薄层确认门槛放宽到25%（推测标注）', () => {
  const r = L.classify({ ...micro, price: 1.2, candles1h: cs1h(1.2), candles15m: cs15(1.2) });
  assert.notStrictEqual(r.level, '确认');
  assert.ok(r.tier.label.includes('推测'));
  const r2 = L.classify({ ...micro, candles1h: cs1h(1.35), candles15m: cs15(1.35) });
  assert.strictEqual(r2.stage, '启动');
});
ok('量比只作门槛：量比100倍不比10倍多分', () => {
  const a = L.classify({ ...large, candles1h: cs1h(1.2, 1000000), candles15m: cs15(1.2) });
  const b = L.classify({ ...large, candles1h: cs1h(1.2, 10000000), candles15m: cs15(1.2) });
  assert.strictEqual(a.stages['启动'].score, b.stages['启动'].score);
});
ok('堆空：多空比<1.5且持仓币数+20%（大币）', () => {
  const r = L.classify({ ...large, price: 1.05, candles1h: cs1h(1.05, 200000), candles15m: cs15(1.05, 50000),
    lsRatio: 1.3, oiSeries: oiSeries(1000000, 1250000, 1.05) });
  assert.strictEqual(r.stage, '堆空');
});
ok('堆空极薄需持仓+100%（推测），+30%不够', () => {
  const r = L.classify({ ...micro, price: 1.1, candles1h: cs1h(1.1, 200000), candles15m: cs15(1.1, 50000),
    lsRatio: 1.3, oiSeries: oiSeries(1000000, 1300000, 1.1) });
  assert.notStrictEqual(r.stage, '堆空');
});
ok('挤空：多空比破1.0+启动语境', () => {
  const r = L.classify({ ...large, price: 1.1, candles1h: cs1h(1.1, 200000), candles15m: cs15(1.1, 50000),
    lsRatio: 0.9, oiSeries: oiSeries(1000000, 1100000, 1.1) });
  assert.strictEqual(r.stage, '挤空');
});
ok('无启动语境不报挤空（多空<1太常见）', () => {
  const r = L.classify({ ...large, price: 1.0, change24hPct: 1, candles1h: cs1h(1.0, 100000),
    candles15m: cs15(1.0, 25000), lsRatio: 0.8, oiSeries: oiSeries(1000000, 1100000, 1) });
  assert.strictEqual(r.stage, null);
});
ok('危险顶：大币资金费≥0.20%/8h危险，0.10%仅拥挤', () => {
  const r = L.classify({ ...large, fundingPct8h: 0.25, candles1h: cs1h(1.2), candles15m: cs15(1.2) });
  assert.strictEqual(r.stage, '危险顶');
  const r2 = L.classify({ ...large, fundingPct8h: 0.12, price: 1.05, candles1h: cs1h(1.05, 200000), candles15m: cs15(1.05, 50000) });
  assert.strictEqual(r2.level, '拥挤观察');
});
ok('危险顶：极薄资金费≥0.60%/8h直达', () => {
  const r = L.classify({ ...micro, fundingPct8h: 0.65, change24hPct: 5, price: 1.05,
    candles1h: cs1h(1.05, 200000), candles15m: cs15(1.05, 50000) });
  assert.strictEqual(r.stage, '危险顶');
});
ok('危险顶：累计涨≥100%（大币）', () => {
  const r = L.classify({ ...large, price: 2.2, change24hPct: 120, candles1h: cs1h(2.2), candles15m: cs15(2.2) });
  assert.strictEqual(r.stage, '危险顶');
});
ok('真实口径常量：74事件中位数为负假启动52.7%', () => {
  assert.strictEqual(L.RESEARCH.events, 74);
  assert.strictEqual(L.RESEARCH.falseRate, 52.7);
  assert.ok(L.RESEARCH.median24h < 0 && L.RESEARCH.note.includes('不含MAGMA'));
});
ok('未知标中文原因不编造', () => {
  const r = L.classify({ ...large, candles1h: null, candles15m: null,
    reasons: { candles1h: '接口受限', longShort: '地区受限' } });
  assert.ok(r.unknowns.some(u => u.includes('接口受限')));
  assert.strictEqual(r.stage, null);
});
ok('候选预筛薄盘大涨不被埋', () => {
  const rows = [{ symbol: 'MAGMA', price: 1, change: 38, volume: 3000000, fundingPct8h: 0.5, oiUsd: 2000000 }];
  for (let i = 0; i < 60; i++) rows.push({ symbol: 'C' + i, price: 1, change: 1, volume: 900000000, fundingPct8h: 0.01, oiUsd: 1e8 });
  assert.ok(L.pickCandidates(rows, 40).some(t => t.symbol === 'MAGMA'));
});
ok('提醒分级可关+冷却+震动节奏', () => {
  const cfg = L.mergeConfig({ stages: { '启动': false } });
  assert.strictEqual(L.shouldAlert(cfg, '启动', null, NOW), false);
  assert.strictEqual(L.shouldAlert(cfg, '挤空', null, NOW), true);
  assert.strictEqual(L.shouldAlert(cfg, '挤空', NOW - 60000, NOW), false);
  assert.ok(L.VIBRATE['危险顶'].length >= 3);
});
ok('账本哈希链/去重/篡改检出/判定/样本不足不报胜率', () => {
  let list = [];
  let a = L.appendLedger(list, { at: NOW, symbol: 'MAGMA', stage: '启动', score: 80, price: 1, evidence: ['x'] });
  assert.ok(a.added); list = a.list;
  assert.strictEqual(L.appendLedger(list, { at: NOW + 60000, symbol: 'MAGMA', stage: '启动', score: 80, price: 1, evidence: [] }).added, false);
  assert.ok(L.verifyChain(list).ok);
  const tampered = list.map(e => ({ ...e, price: 999 }));
  assert.strictEqual(L.verifyChain(tampered).ok, false);
  const judged = L.judgeLedger(list, () => 1.1, NOW + 25 * 3600e3);
  assert.strictEqual(judged.list[0].h24, 10);
  const sc = L.scorecard(judged.list);
  assert.strictEqual(sc.h24.winRate, null); assert.ok(sc.h24.insufficient);
});
ok('拆分接线：新版块容器/顶栏入口/底部面板已删/兼容映射', () => {
  const idx = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, '../js/app.js'), 'utf8');
  ['decisionView', 'copyView', 'tradeView', 'analysisView', 'modelsView', 'newsView', 'launchView'].forEach(id =>
    assert.ok(idx.includes('id="' + id + '"'), id));
  ['🎯今日决策', '👥跟单中心', '💹交易', '🤖AI分析', '🔔消息', '🧠模型中心', '👤我的', '🚀启动雷达'].forEach(t =>
    assert.ok(idx.includes(t), t));
  assert.ok(!idx.includes('id="bottomPanel"'));
  assert.ok(app.includes('BOTTOM_MAP') && app.includes('function setBottomTab'));
  assert.ok(app.includes('home-grid-nav') && app.includes('mine-big'));
  assert.ok(idx.includes('v3.54'));
});
console.log('\n' + n + ' 项全过');
