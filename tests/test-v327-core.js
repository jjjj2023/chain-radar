#!/usr/bin/env node
/* 链上雷达 v3.27 核心引擎测试：node tests/test-v327-core.js */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const C = require(path.join(__dirname, '..', 'js', 'decision-core.js'));

let passed = 0, failed = 0;
function ok(name, fn) {
  try { fn(); passed++; console.log('  ok -', name); }
  catch (e) { failed++; console.log('  FAIL -', name, '::', e.message); }
}
const DAY = 86400000, T0 = 1700000000000;
function dailyCandles(n, growth, start) {
  const out = []; let p = start || 100;
  for (let i = 0; i < n; i++) {
    out.push({ t: T0 + i * DAY, open: p, high: p * 1.002, low: p * 0.998, close: p });
    p *= growth;
  }
  return out;
}
const up = dailyCandles(260, 1.005), down = dailyCandles(260, 0.995);
const flat = dailyCandles(260, 1.0);
const asOf = T0 + 259 * DAY;

/* ---------- 注册表 / UMD / 哈希 ---------- */
ok('版本与假设注册表 H-TREND/H-MOM/H-FUND 齐全且冻结', () => {
  assert.strictEqual(C.VERSION, '3.27.0-core');
  assert.deepStrictEqual(C.listHypotheses().map(h => h.id), ['H-TREND', 'H-MOM', 'H-FUND']);
  C.listHypotheses().forEach(h => {
    assert.ok(h.statement && h.nullHypothesis && h.invalidation && h.requiredInputs.length);
    assert.strictEqual(h.status, 'paper');
  });
  assert.ok(Object.isFrozen(C.HYPOTHESES) && Object.isFrozen(C.getHypothesis('H-TREND')));
  assert.strictEqual(C.getHypothesis('H-NOPE'), null);
});
ok('UMD 浏览器形态挂 window.CRDecisionCore', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'decision-core.js'), 'utf8');
  const sandbox = { self: {}, console };
  vm.runInNewContext(src, sandbox);
  assert.strictEqual(typeof sandbox.self.CRDecisionCore.decide, 'function');
});
ok('SHA-256 已知向量', () => {
  assert.strictEqual(C.sha256Hex('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.strictEqual(C.sha256Hex('链上雷达'), C.sha256Hex('链上雷达'));
});

/* ---------- point-in-time ---------- */
ok('PIT：未来/未发布/未收盘/乱序/重复/缺时间戳全拦截', () => {
  const recs = [
    { t: T0, close: 1 }, { t: T0 + DAY, close: 2, availableAt: T0 + 10 * DAY },
    { t: T0 + 20 * DAY, close: 3 }, { t: T0 + DAY, close: 4 },
    { close: 5 }, { t: T0 + 2 * DAY, close: 6, closeTime: T0 + 9 * DAY },
    { t: T0 + 3 * DAY, close: 'x' }
  ];
  const v = C.validatePointInTime(recs, T0 + 5 * DAY);
  assert.strictEqual(v.ok, false);
  const codes = v.violations.map(x => x.code);
  ['NOT_YET_AVAILABLE', 'FUTURE_RECORD', 'OUT_OF_ORDER', 'DUPLICATE_TS',
   'MISSING_TS', 'UNCLOSED_BAR', 'NON_FINITE_VALUE'].forEach(c => assert.ok(codes.includes(c), c));
});
ok('PIT：干净数据通过、过期单独标记、缺 asOf 不通过', () => {
  const v = C.validatePointInTime(up, asOf, { maxAgeMs: DAY });
  assert.strictEqual(v.ok, true); assert.strictEqual(v.stale, false); assert.strictEqual(v.usable, 260);
  assert.strictEqual(C.validatePointInTime(up, asOf + 10 * DAY, { maxAgeMs: DAY }).stale, true);
  assert.strictEqual(C.validatePointInTime(up).ok, false);
});

/* ---------- 趋势分 ---------- */
ok('趋势分权重 25/25/25/15/10 合计100', () => {
  const w = C.TREND_WEIGHTS;
  assert.deepStrictEqual([w.priceVsEma50, w.ema50VsEma200, w.channel55, w.return90, w.aboveRatio],
    [25, 25, 25, 15, 10]);
});
ok('趋势分：强涨为正、强跌为负、横盘近0，覆盖100%', () => {
  const u = C.trendScore(up, { asOf }), d = C.trendScore(down, { asOf }), f = C.trendScore(flat, { asOf });
  assert.ok(u.score > 60, 'up=' + u.score); assert.strictEqual(u.structure, 'up');
  assert.ok(d.score < -60, 'down=' + d.score); assert.strictEqual(d.structure, 'down');
  assert.ok(Math.abs(f.score) < 1, 'flat=' + f.score);
  assert.strictEqual(u.coverage, 1);
  assert.ok(u.ema50 > u.ema200 && d.ema50 < d.ema200);
  assert.ok(u.channelPos > 0.9 && d.channelPos < 0.1);
  assert.ok(u.return90 > 0.4 && u.aboveRatio === 1);
});
ok('趋势分：样本不足分量为 null、覆盖<60% 不给分、未来K线不参与', () => {
  const partial = C.trendScore(dailyCandles(100, 1.005), { asOf: T0 + 99 * DAY });
  assert.strictEqual(partial.components.ema50VsEma200.value, null);
  assert.strictEqual(partial.coverage, 0.75); assert.ok(partial.score !== null);
  const tiny = C.trendScore(dailyCandles(55, 1.005), { asOf: T0 + 54 * DAY });
  assert.strictEqual(tiny.score, null); assert.ok(tiny.reasons.length);
  const withFuture = C.trendScore(up.concat([{ t: asOf + DAY, close: 1e9, high: 1e9, low: 1 }]), { asOf });
  assert.strictEqual(withFuture.bars, 260);
  assert.strictEqual(withFuture.pit.ok, false);
  assert.strictEqual(withFuture.score, C.trendScore(up, { asOf }).score);
});

/* ---------- 横截面动量 ---------- */
function closesWithRaw(raw) { // 98 日：endIdx=90 处价格决定 30/60/90 收益全 = raw
  const c = new Array(98).fill(100); c[90] = 100 * (1 + raw); return c;
}
ok('动量：30/60/90跳7天权重30/40/30，最近7日暴涨不影响', () => {
  const c = new Array(120).fill(100);
  c[112] = 130; // endIdx=112：30日起点82=100，60日起点52=100，90日起点22=100
  const m1 = C.momentumReturns(c);
  assert.strictEqual(m1.raw, 0.3); assert.strictEqual(m1.coverage, 1);
  assert.deepStrictEqual([m1.returns[30], m1.returns[60], m1.returns[90]], [0.3, 0.3, 0.3]);
  const spiked = c.slice(); for (let i = 113; i < 120; i++) spiked[i] = 9999;
  assert.strictEqual(C.momentumReturns(spiked).raw, 0.3);
  const short = C.momentumReturns(new Array(50).fill(100));
  assert.strictEqual(short.raw, null); assert.ok(short.coverage < 1);
});
ok('动量：K线按时间戳取价且 PIT 截断', () => {
  const m = C.momentumReturns(up, { asOf });
  assert.strictEqual(m.coverage, 1); assert.ok(m.raw > 0.1); assert.strictEqual(m.pit.ok, true);
});
ok('横截面：z 截断 ±3、百分位、有效币<5 不给 z', () => {
  const universe = [];
  for (let i = 0; i < 19; i++) universe.push({ symbol: 'S' + i, closes: closesWithRaw(0) });
  universe.push({ symbol: 'MOON', closes: closesWithRaw(5) });
  const cs = C.crossSectionalMomentum(universe);
  const moon = cs.rows.find(r => r.symbol === 'MOON');
  assert.strictEqual(moon.z, 3); assert.strictEqual(moon.percentile, 100);
  assert.strictEqual(cs.rows[0].symbol, 'MOON');
  const few = C.crossSectionalMomentum(universe.slice(0, 4));
  assert.ok(few.rows.every(r => r.z === null)); assert.ok(few.reasons.length);
});

/* ---------- 资金费率收割 ---------- */
const fundHist = rates => rates.map((rate, i) => ({ t: asOf - (rates.length - i) * 8 * 3600000, rate }));
ok('费率：恰达阈值（均0.05%/预测0.03%）合格，期望扣手续费', () => {
  const f = C.fundingHarvest(fundHist([0.0005, 0.0005, 0.0005]), 0.0003, { asOf });
  assert.strictEqual(f.eligible, true);
  assert.strictEqual(f.mean3, 0.0005);
  assert.ok(Math.abs(f.expected.netDaily - (0.0003 * 3 - 0.0015 / 7)) < 1e-9);
  assert.ok(f.score > 0);
});
ok('费率：均值/预测/负值/极端/衰减/过期/样本不足逐项拦截', () => {
  const cases = [
    [[0.0004, 0.0004, 0.0004], 0.0004],          // 均值 <0.05%
    [[0.0006, 0.0006, 0.0006], 0.0002],          // 预测 <0.03%
    [[0.001, 0.001, -0.0001], 0.0005],           // 有负期
    [[0.004, 0.0005, 0.0005], 0.0005],           // 极端 >0.30%
    [[0.001, 0.001, 0.001], 0.0004]              // 预测衰减过半
  ];
  cases.forEach(([rates, pred], i) =>
    assert.strictEqual(C.fundingHarvest(fundHist(rates), pred, { asOf }).eligible, false, 'case' + i));
  const stale = C.fundingHarvest(fundHist([0.0006, 0.0006, 0.0006]), 0.0005, { asOf: asOf + 3 * DAY });
  assert.strictEqual(stale.eligible, false);
  assert.strictEqual(C.fundingHarvest(fundHist([0.0006, 0.0006]), 0.0005, { asOf }).eligible, false);
  assert.strictEqual(C.fundingHarvest([], null, { asOf }).eligible, false);
});

/* ---------- 组合风控 ---------- */
ok('风控：单笔硬顶1%、日亏2%减半/3%暂停/5%熔断（边界含等号）', () => {
  assert.strictEqual(C.assessRisk({ dayPnlPct: -1.99 }).tier, 'normal');
  const r2 = C.assessRisk({ dayPnlPct: -2 });
  assert.strictEqual(r2.tier, 'reduce'); assert.strictEqual(r2.maxRiskPct, 0.5); assert.strictEqual(r2.allowed, true);
  assert.strictEqual(C.assessRisk({ dayPnlPct: -3 }).allowed, false);
  assert.strictEqual(C.assessRisk({ dayPnlPct: -5 }).tier, 'halt');
  assert.strictEqual(C.assessRisk({ dayPnlPct: 0, requestedRiskPct: 5 }).maxRiskPct, 1);
  assert.strictEqual(C.assessRisk({ dayPnlPct: 0, openRiskPct: 2.8 }).maxRiskPct, 0.2);
  assert.strictEqual(C.assessRisk({}).allowed, false); // 风控状态未知不放行
});
ok('定仓：权益×风险%/止损距离，熔断与缺止损拒绝', () => {
  const s = C.positionSize({ equity: 10000, entry: 100, stop: 95, dayPnlPct: 0 });
  assert.strictEqual(s.ok, true); assert.strictEqual(s.riskAmount, 100);
  assert.strictEqual(s.qty, 20); assert.strictEqual(s.notional, 2000);
  assert.strictEqual(C.positionSize({ equity: 10000, entry: 100, stop: 95, dayPnlPct: -2 }).qty, 10);
  assert.strictEqual(C.positionSize({ equity: 10000, entry: 100, stop: 95, dayPnlPct: -5 }).ok, false);
  assert.strictEqual(C.positionSize({ equity: 10000, entry: 100, dayPnlPct: 0 }).ok, false);
});

/* ---------- 唯一决策出口 ---------- */
const trendUp = C.trendScore(up, { asOf });
const baseTrend = {
  hypothesisId: 'H-TREND', symbol: 'BTC', asOf, trend: trendUp, pitOk: true,
  entry: 100, stop: 95, target: 110,
  risk: { equity: 10000, dayPnlPct: 0, requestedRiskPct: 1 }
};
ok('decide：默认弃权（空输入/未知假设），概率期望为 null 不编造', () => {
  const d = C.decide({});
  assert.strictEqual(d.action, 'ABSTAIN');
  assert.strictEqual(d.probability, null); assert.strictEqual(d.expectedValue, null);
  assert.ok(d.reasons.length && d.invalidation.conditions.length === 0);
  assert.strictEqual(C.decide({ hypothesisId: 'H-XXX', asOf }).action, 'ABSTAIN');
});
ok('decide H-TREND：强趋势出 LONG，含概率/期望/理由/失效/定仓，冻结且确定性', () => {
  const d = C.decide(baseTrend);
  assert.strictEqual(d.action, 'LONG');
  assert.ok(d.probability >= 0.55 && d.probability <= 0.75); // 未校准封顶
  assert.ok(d.expectedValue > 0.05 && d.expectedUnit === 'R');
  assert.ok(d.reasons.some(r => r.startsWith('✓')));
  assert.ok(d.invalidation.conditions.length >= 2 && d.invalidation.price === 95);
  assert.strictEqual(d.sizing.qty, 20); assert.strictEqual(d.paperOnly, true);
  assert.ok(Object.isFrozen(d));
  assert.strictEqual(C.decide(baseTrend).decisionId, d.decisionId);
  const calibrated = C.decide(Object.assign({}, baseTrend, { calibration: { sampleSize: 500 } }));
  assert.ok(calibrated.probability > d.probability && calibrated.probabilityCalibrated);
});
ok('decide H-TREND：弱趋势/PIT失败/风控熔断/缺盈亏比/动量冲突全弃权', () => {
  const weak = Object.assign({}, baseTrend, { trend: C.trendScore(flat, { asOf }) });
  assert.strictEqual(C.decide(weak).action, 'ABSTAIN');
  assert.strictEqual(C.decide(Object.assign({}, baseTrend, { pitOk: false })).action, 'ABSTAIN');
  const halted = Object.assign({}, baseTrend, { risk: { equity: 10000, dayPnlPct: -5 } });
  assert.strictEqual(C.decide(halted).action, 'ABSTAIN');
  const noRR = Object.assign({}, baseTrend); delete noRR.target;
  const dNoRR = C.decide(noRR);
  assert.strictEqual(dNoRR.action, 'ABSTAIN'); assert.strictEqual(dNoRR.expectedValue, null);
  const conflict = Object.assign({}, baseTrend, { momentum: { z: -1.2, coverage: 1 } });
  assert.strictEqual(C.decide(conflict).action, 'ABSTAIN');
  const downD = C.decide(Object.assign({}, baseTrend,
    { trend: C.trendScore(down, { asOf }), entry: 100, stop: 105, target: 90 }));
  assert.strictEqual(downD.action, 'SHORT');
});
ok('decide H-MOM：z 达标出方向，趋势冲突弃权', () => {
  const base = { hypothesisId: 'H-MOM', symbol: 'ETH', asOf, pitOk: true,
    entry: 100, stop: 95, target: 110, risk: { equity: 10000, dayPnlPct: 0 } };
  assert.strictEqual(C.decide(Object.assign({}, base, { momentum: { z: 1.5, coverage: 1 } })).action, 'LONG');
  assert.strictEqual(C.decide(Object.assign({}, base,
    { momentum: { z: -1.5, coverage: 1 }, entry: 100, stop: 105, target: 90 })).action, 'SHORT');
  assert.strictEqual(C.decide(Object.assign({}, base, { momentum: { z: 0.5, coverage: 1 } })).action, 'ABSTAIN');
  assert.strictEqual(C.decide(Object.assign({}, base,
    { momentum: { z: 1.5, coverage: 1 }, trend: { score: -50, coverage: 1 } })).action, 'ABSTAIN');
});
ok('decide H-FUND：合格出 FUNDING_HARVEST（期望%），不合格弃权', () => {
  const fund = C.fundingHarvest(fundHist([0.0006, 0.0007, 0.0006]), 0.0005, { asOf });
  const d = C.decide({ hypothesisId: 'H-FUND', symbol: 'BTC', asOf, funding: fund, pitOk: true,
    risk: { equity: 10000, dayPnlPct: 0 } });
  assert.strictEqual(d.action, 'FUNDING_HARVEST');
  assert.strictEqual(d.expectedUnit, 'pct'); assert.ok(d.expectedValue > 0);
  const bad = C.fundingHarvest(fundHist([0.0001, 0.0001, 0.0001]), 0.0001, { asOf });
  assert.strictEqual(C.decide({ hypothesisId: 'H-FUND', symbol: 'BTC', asOf, funding: bad,
    pitOk: true, risk: { equity: 10000, dayPnlPct: 0 } }).action, 'ABSTAIN');
});
ok('无连亏黑名单：同币历史连亏不构成否决，源码/API 无此逻辑', () => {
  const withLosses = Object.assign({}, baseTrend, {
    history: [{ symbol: 'BTC', pnlR: -1 }, { symbol: 'BTC', pnlR: -1 }, { symbol: 'BTC', pnlR: -1 }],
    pastTrades: [{ symbol: 'BTC', status: 'closed', pnlR: -2 }]
  });
  assert.strictEqual(C.decide(withLosses).action, 'LONG');
  const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'decision-core.js'), 'utf8');
  assert.ok(!/blacklist|cooldown|lossStreak/i.test(src));
  assert.ok(!Object.keys(C).some(k => /blacklist|cooldown/i.test(k)));
});

/* ---------- 不可变账本 ---------- */
ok('账本：哈希链 append-only、条目冻结、外部改 payload 不影响账本', () => {
  const ledger = C.createLedger();
  const payload = { action: 'LONG', nested: { x: 1 } };
  const e1 = ledger.append('DECISION', payload, asOf);
  const e2 = C.recordDecision(ledger, C.decide(baseTrend));
  payload.nested.x = 999;
  assert.strictEqual(e1.seq, 1); assert.strictEqual(e2.seq, 2);
  assert.strictEqual(e2.prevHash, e1.hash);
  assert.strictEqual(e1.payload.nested.x, 1);
  assert.ok(Object.isFrozen(e1) && Object.isFrozen(e1.payload));
  assert.throws(() => { e1.payload.nested.x = 2; }, TypeError);
  assert.strictEqual(ledger.length(), 2);
  assert.strictEqual(ledger.verify().ok, true);
  assert.strictEqual(ledger.head(), e2.hash);
  assert.ok(Object.isFrozen(ledger.entries()));
  assert.strictEqual(typeof ledger.update, 'undefined');
  assert.strictEqual(typeof ledger.delete, 'undefined');
});
ok('账本：篡改/断链可检出，JSON 往返与拒绝载入篡改账本', () => {
  const ledger = C.createLedger();
  ledger.append('A', { v: 1 }, asOf); ledger.append('B', { v: 2 }, asOf + 1);
  const restored = C.ledgerFromJSON(ledger.toJSON());
  assert.strictEqual(restored.verify().ok, true);
  assert.strictEqual(restored.head(), ledger.head());
  const tampered = JSON.parse(ledger.toJSON());
  tampered[0].payload.v = 100;
  assert.strictEqual(C.verifyLedger(tampered).ok, false);
  assert.throws(() => C.ledgerFromJSON(JSON.stringify(tampered)), /校验失败/);
  const broken = JSON.parse(ledger.toJSON());
  broken[1].prevHash = 'f'.repeat(64);
  assert.strictEqual(C.verifyLedger(broken).ok, false);
});

/* ---------- 成绩单 ---------- */
ok('成绩单：胜率含失效亏损（无记录按-1R）、期望/PF/open不进分母', () => {
  const card = C.scorecard([
    { pnlR: 2, status: 'closed', predictedProb: 0.6, hypothesisId: 'H-TREND' },
    { pnlR: -1, status: 'closed', predictedProb: 0.6, hypothesisId: 'H-TREND' },
    { status: 'invalidated', predictedProb: 0.6, hypothesisId: 'H-TREND' },
    { pnlR: 5, status: 'open' }
  ]);
  assert.strictEqual(card.trades, 3); assert.strictEqual(card.open, 1);
  assert.strictEqual(card.invalidated, 1); assert.strictEqual(card.assumedLosses, 1);
  assert.ok(Math.abs(card.winRate - 1 / 3) < 1e-4);
  assert.strictEqual(card.expectancyR, 0); assert.strictEqual(card.profitFactor, 1);
  assert.strictEqual(card.byHypothesis['H-TREND'].trades, 3);
});
ok('成绩单：最大回撤（R与%）、ECE/Brier、无亏损PF、空成绩单', () => {
  const dd = C.scorecard([3, -2, -2, 1].map(pnlR => ({ pnlR, status: 'closed' })));
  assert.strictEqual(dd.maxDrawdownR, 4);
  assert.ok(Math.abs(dd.maxDrawdownPct - 4 / 103 * 100) < 1e-3);
  const trades = [];
  for (let i = 0; i < 10; i++) trades.push({ pnlR: i < 5 ? 1 : -1, status: 'closed', predictedProb: 0.9 });
  const cal = C.scorecard(trades);
  assert.ok(Math.abs(cal.calibration.ece - 0.4) < 1e-9);
  assert.ok(Math.abs(cal.calibration.brier - 0.41) < 1e-9);
  assert.strictEqual(cal.calibration.sampleSize, 10);
  assert.strictEqual(C.scorecard([{ pnlR: 1, status: 'closed' }]).profitFactor, Infinity);
  const empty = C.scorecard([]);
  assert.strictEqual(empty.winRate, null); assert.strictEqual(empty.calibration.ece, null);
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
