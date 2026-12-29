/* v3.52 日线管道接通 + 灰字三类处理测试
 * A必须修：趋势分/覆盖率/概率/期望真实数值，不恒未知
 * B改人话折叠：风控/R口径/账本/策略默认折叠，第一屏结论先行
 * C保持诚实：样本不足不给胜率并写清还差多少；可信度样本/未评级标清 */
const assert = require('assert');
const V = require('../js/v327.js');
const DC = require('../js/decision-core.js');
const V324 = require('../js/v324.js');
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok -', name); };
const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 29, 6, 0, 0); /* 2026-12-29 14:00 CST */

/* 合成日线：n根已收盘（最后一根昨天开盘、今天收盘前已闭合用前天） */
function mkBars(nBars, drift, seed) {
  let s = seed || 42, p = 100; const out = [];
  const lastOpen = Math.floor(NOW / DAY) * DAY - DAY; /* 昨天UTC开盘，未收盘? */
  for (let i = 0; i < nBars; i++) {
    s = (s * 1103515245 + 12345) % 2147483648;
    const r = (s / 2147483648 - 0.5) * 0.01 + drift;
    const open = p; p = p * (1 + r);
    out.push({ t: lastOpen - (nBars - i) * DAY, open, high: Math.max(open, p) * 1.004,
      low: Math.min(open, p) * 0.996, close: p, volume: 1000 + (s % 5000) });
  }
  return out;
}
const riskOk = { equity: 10000, dayPnlPct: 0, requestedRiskPct: 1 };

ok('已收盘过滤：未收盘和未来数据拦截不用', () => {
  const bars = mkBars(260, 0.004, 7);
  const withBad = bars.concat([
    { t: Math.floor(NOW / DAY) * DAY, open: 999, high: 999, low: 999, close: 999, volume: 1 },
    { t: NOW + DAY, open: 1, high: 1, low: 1, close: 1, volume: 1 }]);
  const c = V.closedDailyBars(withBad, NOW);
  assert.strictEqual(c.bars.length, 260);
  assert.strictEqual(c.droppedUnclosed, 1);
  assert.strictEqual(c.droppedFuture, 1);
  assert.ok(c.bars[c.bars.length - 1].close < 900);
});

ok('覆盖达标+强趋势：出做多结论，概率/期望真实数值', () => {
  const cands = [];
  for (let i = 0; i < 10; i++) cands.push({ symbol: 'C' + i, rows: mkBars(260, 0.004, 100 + i), funding: 0.0001 });
  cands[0].symbol = 'ACH';
  const ev = V.evaluateDaily({ now: NOW, symbol: 'ACH', candidates: cands, risk: riskOk });
  assert.strictEqual(ev.poolCoverage, 1);
  assert.ok(ev.trendScore >= 40, 'trend=' + ev.trendScore);
  assert.strictEqual(ev.pitOk, true);
  assert.strictEqual(ev.action, 'LONG', JSON.stringify(ev.decision.gates));
  assert.ok(ev.decision.probability > 0.55);
  assert.ok(ev.decision.expectedValue > 0.05);
  const m = V.buildModel({ now: NOW, symbol: 'ACH', daily: ev,
    autosim: { equity: 10000, positions: [], trades: [], shadowLog: [], config: { stopLossPct: 6 } } });
  const html = V.cardsHTML(m, { ok: true, count: 3, head: 'abc123def456' });
  assert.ok(html.includes('覆盖率 <b>100%</b>'));
  assert.ok(html.includes('概率先验：'));
  assert.ok(!html.includes('概率先验：未知'));
  assert.ok(html.includes('还差 30 笔已决样本'));
  assert.ok(html.includes('point-in-time＝只用当时已知数据，防未来函数'));
  assert.ok(html.includes('<details'));
  console.log('   趋势分', ev.trendScore, '概率', ev.decision.probability, '期望', ev.decision.expectedValue);
});

ok('覆盖不足73%+趋势弱：弃权且数值写清，不恒未知', () => {
  const cands = [];
  for (let i = 0; i < 8; i++) cands.push({ symbol: 'C' + i, rows: mkBars(260, 0.0002, 200 + i) });
  for (let i = 8; i < 11; i++) cands.push({ symbol: 'C' + i, rows: mkBars(30, 0.001, 300 + i) });
  cands[0].symbol = 'ACH';
  const ev = V.evaluateDaily({ now: NOW, symbol: 'ACH', candidates: cands, risk: riskOk });
  assert.ok(Math.abs(ev.poolCoverage - 8 / 11) < 0.001, ev.poolCoverage);
  assert.strictEqual(ev.action, 'ABSTAIN');
  const gate = ev.decision.gates.find(g => g.key === 'trendCoverage');
  assert.ok(gate.detail.includes('72.73%'), gate.detail);
  const m = V.buildModel({ now: NOW, symbol: 'ACH', daily: ev,
    autosim: { equity: 10000, positions: [], trades: [], shadowLog: [], config: { stopLossPct: 6 } } });
  const concl = V.plainConclusion(m);
  assert.ok(concl.includes('今天弃权') && concl.includes('73%'), concl);
  const html = V.cardsHTML(m, { ok: true, count: 2, head: 'abc' });
  assert.ok(!html.includes('趋势分覆盖 未知'));
  assert.ok(!html.includes('未提供 point-in-time'));
  assert.ok(html.includes('影子对照已记录 0 条'));
  assert.ok(html.includes('还没出现过确认信号'));
  console.log('   结论:', concl);
});

ok('未来数据注入不改变趋势分（防未来函数）', () => {
  const base = mkBars(260, 0.004, 7);
  const poisoned = base.concat([{ t: NOW + 2 * DAY, open: 100000, high: 100000, low: 100000, close: 100000, volume: 1 }]);
  const a = V.evaluateDaily({ now: NOW, symbol: 'ACH', risk: riskOk,
    candidates: [{ symbol: 'ACH', rows: base }] });
  const b = V.evaluateDaily({ now: NOW, symbol: 'ACH', risk: riskOk,
    candidates: [{ symbol: 'ACH', rows: poisoned }] });
  assert.strictEqual(a.trendScore, b.trendScore);
  assert.strictEqual(b.droppedFuture, 1);
});

ok('样本不足成绩单：不给胜率，写清还差多少', () => {
  const m = V.buildModel({ now: NOW, symbol: 'ACH',
    autosim: { equity: 10000, positions: [], trades: [], shadowLog: [], config: { stopLossPct: 6 } } });
  const html = V.cardsHTML(m, { ok: true, count: 2, head: 'abc' });
  assert.ok(html.includes('样本不足：还没有已决交易，不给胜率'));
  assert.ok(html.includes('还差 30 笔已决样本'));
  assert.ok(html.includes('R口径：1R＝单笔保证金×止损6%'));
  assert.ok(html.includes('熔断规则：当日亏≥2%仓位减半'));
  /* B类默认折叠：details 无 open 属性 */
  assert.ok(!/<details[^>]*\sopen/.test(html));
});

ok('账本：日线就绪结论入账一次，哈希链通过；加载中不入账', () => {
  const store = {}; const storage = {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); } };
  const cands = [{ symbol: 'ACH', rows: mkBars(260, 0.004, 7) }];
  const ev = V.evaluateDaily({ now: NOW, symbol: 'ACH', candidates: cands, risk: riskOk });
  let info = V.ensureTodayRecorded(storage, DC, ev.decision, NOW, false);
  assert.strictEqual(info.count, 0);
  info = V.ensureTodayRecorded(storage, DC, ev.decision, NOW, true);
  assert.strictEqual(info.count, 1); assert.strictEqual(info.ok, true);
  info = V.ensureTodayRecorded(storage, DC, ev.decision, NOW, true);
  assert.strictEqual(info.count, 1);
});

ok('可信度：样本标清是什么，未评级说明，Hyperliquid已评级', () => {
  const c = V324.credibilityBar({ sources: ['Hyperliquid'], updatedAt: NOW, now: NOW,
    sampleSize: 1345, sampleLabel: '个币种行情', latencyMs: 429 });
  const seg = Object.fromEntries(c.segments.map(s => [s.key, s.detail]));
  assert.ok(seg.sample.includes('1345个币种行情'), seg.sample);
  assert.ok(seg.source.includes('已评级'), seg.source);
  const c2 = V324.credibilityBar({ sources: ['某不知名源'], updatedAt: NOW, now: NOW,
    sampleSize: 5, latencyMs: 100 });
  assert.ok(c2.segments[0].detail.includes('未评级：不在已评级来源名单'));
});

const asyncTest = (async () => {
  V._resetDailyCache();
  let klineCalls = 0;
  const api = {
    getTickers: async () => Array.from({ length: 50 }, (_, i) =>
      ({ symbol: 'C' + i, volume24hUsd: 1e9 - i, fundingPct8h: 0.01 })),
    getKlines: async (sym) => {
      klineCalls++;
      if (sym === 'C3') throw new Error('网络失败');
      return mkBars(260, 0.004, sym.length * 31 + sym.charCodeAt(1));
    } };
  const r1 = await V.fetchDailyPool(api, 'C0', riskOk, NOW);
  assert.strictEqual(r1.total, 40);
  assert.strictEqual(r1.failedCount, 1);
  assert.ok(r1.poolCoverage < 1 && r1.poolCoverage >= 0.9, r1.poolCoverage);
  const callsAfterFirst = klineCalls;
  const r2 = await V.fetchDailyPool(api, 'C0', riskOk, NOW + 60000);
  assert.strictEqual(klineCalls, callsAfterFirst, '缓存期内不重复请求');
  assert.strictEqual(r2, r1);
  n++; console.log('ok - fetchDailyPool：并发拉取+缓存合并，单币失败计入分母');
})();
asyncTest.then(() => console.log('test-v352:', n, '项通过'))
  .catch(e => { console.error(e); process.exit(1); });
