#!/usr/bin/env node
/* 链上雷达 v3.15 测试：信号可信度/成绩单、AI参谋、聪明钱2.0、风险雷达、配套与性能 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const V = require(path.join(__dirname, '..', 'js', 'v312.js'));
const A = require(path.join(__dirname, '..', 'js', 'analysis.js'));
let passed = 0, failed = 0;
function ok(name, fn) {
  try { fn(); passed++; console.log('  ok -', name); }
  catch (e) { failed++; console.log('  FAIL -', name, '::', e.message); }
}
function candles(n, fn) {
  const out = []; let p = 100;
  for (let i = 0; i < n; i++) {
    p = fn ? fn(i, p) : p * 1.002;
    out.push({ time: 1700000000000 + i * 3600000, open: p * 0.999, high: p * 1.004,
      low: p * 0.996, close: p, volume: 1000 + i * 10 });
  }
  return out;
}
const up = candles(200);
const down = candles(200, (i, p) => p * 0.998);
const chop = candles(200, (i) => 100 + Math.sin(i / 5) * 3);

ok('version 3.13', () => assert.strictEqual(V.version, '3.20'));
ok('periodTrend up偏多 down偏空', () => {
  assert.ok(V.periodTrend(up).score > 25);
  assert.ok(V.periodTrend(down).score < -25);
  assert.strictEqual(V.periodTrend(up.slice(0, 10)).score, null);
});
ok('volatilityStats 分位与不足降级', () => {
  const v = V.volatilityStats(chop);
  assert.strictEqual(v.available, true);
  assert.ok(v.percentile >= 0 && v.percentile <= 100);
  assert.strictEqual(V.volatilityStats(up.slice(0, 10)).available, false);
});
ok('signalBacktest 含亏损/胜率/盈亏比/期望/回撤', () => {
  const markers = A.chartSignalMarkers(chop, { max: 80, spacing: 5 });
  const bt = V.signalBacktest(chop, markers, { horizon: 12 });
  assert.ok(bt.samples > 0, 'samples=' + bt.samples);
  assert.strictEqual(bt.wins + bt.losses, bt.samples);
  assert.ok(bt.winRate >= 0 && bt.winRate <= 100);
  assert.ok(bt.maxDrawdownPct <= 0);
  assert.ok(bt.note.includes('亏损'));
  assert.ok(bt.byDirection.long.samples + bt.byDirection.short.samples === bt.samples);
});
ok('signalBacktest 失效价离场与未走完不计胜率', () => {
  const cs = candles(60, (i, p) => i === 30 ? p * 0.9 : p * 1.001);
  const bt = V.signalBacktest(cs, [
    { time: cs[20].time, direction: '做多', strength: 80 },
    { time: cs[55].time, direction: '做多', strength: 80 },
    { time: cs[10].time, direction: '中性', strength: 50 }], { horizon: 12 });
  assert.strictEqual(bt.samples, 1);
  assert.strictEqual(bt.pending, 1);
  assert.strictEqual(bt.trades[0].reason, '触失效价');
  assert.ok(bt.trades[0].pnlPct < 0, '亏损如实计入');
});
ok('scorecard 合并多币种含亏损行', () => {
  const b1 = V.signalBacktest(chop, A.chartSignalMarkers(chop, { max: 40, spacing: 5 }), {});
  b1.symbol = 'BTC'; b1.period = '1h';
  const b2 = V.signalBacktest(down, A.chartSignalMarkers(down, { max: 40, spacing: 5 }), {});
  b2.symbol = 'ETH'; b2.period = '4h';
  const sc = V.scorecard([b1, b2]);
  assert.strictEqual(sc.rows.length, 2);
  assert.strictEqual(sc.samples, b1.samples + b2.samples);
});
ok('confidenceGrade 分级/样本不足封顶/失效条件', () => {
  const bt = { samples: 20, winRate: 65, expectancyPct: 0.8, losses: 7 };
  const hi = V.confidenceGrade({ strength: 88, direction: '做多', backtest: bt, consensusScore: 50, resonance: 2 });
  assert.ok(['A', 'B'].includes(hi.grade), hi.grade + hi.score);
  assert.ok(hi.invalidation.includes('跌破'));
  const low = V.confidenceGrade({ strength: 88, direction: '做多', backtest: { samples: 1 }, consensusScore: -50 });
  assert.ok(low.score <= 62);
  assert.ok(low.reasons.join('').includes('样本不足'));
});
ok('advisor 结论+证据链+双剧本+模拟仓位+缺数据明示', () => {
  const adv = V.advisor({ symbol: 'BTC', price: 100,
    periods: { '15m': up, '1h': up, '4h': up, '1d': up },
    consensusScore: 45, consensusLongPct: 72, fundingAnnualPct: 80,
    liquidation: { nearestLongDistPct: -4.2, nearestShortDistPct: 6.5 },
    oiChangePct: 4, positions: [{ symbol: 'BTC', unrealizedPnl: 25 }],
    backtest: { samples: 12, winRate: 58, expectancyPct: 0.4, losses: 5 }, riskScore: 40 });
  assert.ok(adv.composite > 10);
  assert.ok(adv.conclusion.includes('BTC'));
  assert.ok(adv.evidence.length >= 6, 'evidence=' + adv.evidence.length);
  assert.ok(adv.scenarios.breakout.text.includes('突破'));
  assert.ok(adv.scenarios.breakdown.text.includes('跌破'));
  assert.ok(adv.simPosition.maxPct >= adv.simPosition.minPct);
  assert.ok(adv.note.includes('不承诺收益'));
  const empty = V.advisor({ symbol: 'XXX', periods: {} });
  assert.strictEqual(empty.composite, null);
  assert.ok(empty.missing.length > 0);
});
ok('gradeAddress S/A与疑似做市降级', () => {
  const s = V.gradeAddress({ winRate: 68, sample: 80, pnl: 2000000, roi: 60, accountValue: 3000000, trades: 120 });
  assert.ok(['S', 'A'].includes(s.grade), s.grade);
  const mm = V.gradeAddress({ winRate: 52, sample: 3000, pnl: 1000, roi: 2, accountValue: 500000, trades: 5000 });
  assert.ok(mm.tags.includes('疑似做市'));
  assert.ok(mm.score < s.score);
});
ok('pairOpenClose + comboBacktest 组合回测含亏损与未平仓', () => {
  const a1 = '0x' + 'a'.repeat(40), a2 = '0x' + 'b'.repeat(40);
  const markers = [
    { address: a1, symbol: 'BTC', side: 'buy', kind: 'open', price: 100, time: 1 },
    { address: a1, symbol: 'BTC', side: 'sell', kind: 'close', price: 110, time: 2 },
    { address: a2, symbol: 'ETH', side: 'sell', kind: 'open', price: 100, time: 1 },
    { address: a2, symbol: 'ETH', side: 'buy', kind: 'close', price: 108, time: 3 },
    { address: a1, symbol: 'SOL', side: 'buy', kind: 'open', price: 50, time: 4 }];
  const paired = V.pairOpenClose(markers);
  assert.strictEqual(paired.events.length, 2);
  assert.strictEqual(paired.openCount, 1);
  const combo = V.comboBacktest([a1, a2], paired.events, { marginUsd: 100, leverage: 3 });
  assert.strictEqual(combo.samples, 2);
  assert.strictEqual(combo.wins, 1);
  assert.strictEqual(combo.losses, 1);
  assert.ok(combo.perAddress.length === 2);
  assert.ok(combo.note.includes('不承诺收益'));
});
ok('anomalyGrade 三级与推送策略', () => {
  assert.strictEqual(V.anomalyGrade({ usd: 10000 }, { largeUsd: 50000 }).level, 1);
  assert.strictEqual(V.anomalyGrade({ usd: 300000 }, { largeUsd: 50000 }).level, 2);
  const e = V.anomalyGrade({ usd: 2000000, consensusFlip: true, watched: true }, { largeUsd: 50000 });
  assert.strictEqual(e.level, 3);
  assert.ok(e.push.includes('系统通知'));
});
ok('consensusTimeline 翻转与速度', () => {
  const tl = V.consensusTimeline([
    { time: 0, score: -40, longPct: 30 }, { time: 3600000, score: -10, longPct: 45 },
    { time: 7200000, score: 35, longPct: 67 }, { time: 10800000, score: 42, longPct: 71 }]);
  assert.strictEqual(tl.flips, 1);
  assert.strictEqual(tl.current, 42);
  assert.ok(tl.velocityPerHour > 0);
  assert.ok(V.consensusTimeline([]).note.includes('不足'));
});
ok('riskRadar 极端费率/清算/波动/转账降级不编造', () => {
  const r = V.riskRadar({ fundingAnnualPct: 150, volatility: V.volatilityStats(chop),
    liqBuckets: [{ distancePct: -2, priceApprox: 98, totalUsd: 9000000, longLiqUsd: 9000000, shortLiqUsd: 0, count: 5 }],
    price: 100, oiChangePct: 12, transfer: { available: false },
    largeTradeNetUsd: -6000000, change24hPct: -9 });
  assert.strictEqual(r.level, 3);
  assert.ok(r.items.some(i => i.key === 'funding' && i.level === 3));
  assert.ok(r.items.some(i => i.key === 'liquidation'));
  assert.ok(r.degraded.join('').includes('不编造'));
  assert.ok(!r.items.some(i => i.key === 'transfer'), '无数据源不得编造转账项');
  const r2 = V.riskRadar({ transfer: { available: true, netInflowUsd: 60000000, source: 'test' } });
  assert.ok(r2.items.some(i => i.key === 'transfer' && i.level === 3));
});
ok('配套数据：引导5步/日志/百科5条/反馈模板', () => {
  assert.strictEqual(V.ONBOARD_STEPS.length, 5);
  assert.strictEqual(V.CHANGELOG[0].version, '3.20');
  assert.strictEqual(Object.keys(V.HELP_ENTRIES).length, 5);
  const md = V.feedbackMarkdown({ category: 'Bug', context: 'BTC', text: '参谋按钮没反应' }, { time: 't' });
  assert.ok(md.includes('v3.20') && md.includes('参谋按钮'));
});
ok('性能计量 p95/长任务/渲染门', () => {
  let t = 1000;
  const m = V.createPerfMeter(() => t);
  t = 1250; assert.strictEqual(m.markFirstPaint(), 250);
  m.record('advisor', 10); m.record('advisor', 80); m.record('advisor', 20);
  const s = m.summary();
  assert.strictEqual(s.longTasks, 1);
  assert.ok(s.renders.advisor.p95Ms >= 20);
  const gate = V.createRenderGate(300);
  assert.strictEqual(gate.should('x', 1000), true);
  assert.strictEqual(gate.should('x', 1100), false);
  assert.strictEqual(gate.should('x', 1400), true);
});
ok('接线：index/app/css 含参谋/聪明钱2.0/引导/反馈/日志入口', () => {
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'css/style.css'), 'utf8');
  assert.ok(html.includes('data-btab="advisor"') && html.includes('id="bp-advisor"'));
  assert.ok(html.includes('id="smart2"') && html.includes('js/v312.js'));
  assert.ok(html.includes('v3.20'));
  ['renderAdvisor', 'renderSmart2', 'showOnboarding', 'openChangelog', 'openFeedback',
   'currentSignalBacktest', 'recordConsensusSnapshot', 'tip-benefits'].forEach(k =>
    assert.ok(app.includes(k), k));
  assert.ok(css.includes('.grade-badge') && css.includes('.onboard-card'));
  assert.ok(app.includes('ChainRadar v3.20'));
});
ok('解锁密码哈希未改动', () => {
  assert.strictEqual(A.TIP_PASSWORD_SHA256,
    '0b9170e244366beb02ce6ac76f8137456be717aee39f3a49c77bcdebaccf4d54');
});
console.log('\nv312: ' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
