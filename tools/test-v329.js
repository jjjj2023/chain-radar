#!/usr/bin/env node
/* v3.32 山寨只做空80分：排除主流/80门槛/否决/影子/多币并行模拟/成绩单/哈希链 */
'use strict';
const assert = require('assert');
const V = require('../js/v329.js');
let n = 0;
function ok(cond, name) { assert(cond, name); n++; console.log('ok -', name); }

const strong = {
  symbol: 'DOGE', price: 0.2, change1hPct: 6, change4hPct: 22, change24hPct: 35,
  spotDeltaNorm: -0.25, perpDeltaNorm: 0.45, spotDeltaZ: -1.2, perpDeltaZ: 2.4,
  spotFollowRatio: 0.15, breakout: false, oiChange1hPct: 14, oiUsd: 8e7,
  volume24hUsd: 5e8, fundingPct8h: 0.09, fundingSpreadPct8h: 0.07, basisPct: 0.35,
  liqExhaustion: 0.9, bookImbalance: -0.35, spreadBps: 3, dataAgeMs: 5000
};
const r = V.scoreShort(strong);
console.log('strong score', r.score, r.components);
ok(r.score >= 80 && r.reportable && !r.shadow, '强证据山寨>=80才报');
ok(/不是80%胜率保证/.test(r.note), '明示80分非胜率保证');
for (const s of ['BTC', 'ETH', 'SOL', 'USDT', 'WBTC', 'STETH', 'BTCUSDT']) {
  const x = V.scoreShort(Object.assign({}, strong, { symbol: s }));
  ok(!x.reportable && x.vetoes.join('').includes('排除'), '排除 ' + s);
}
const weak = V.scoreShort(Object.assign({}, strong, {
  spotDeltaNorm: 0.3, perpDeltaNorm: 0.32, oiChange1hPct: 1, fundingPct8h: 0.01,
  liqExhaustion: 0, fundingSpreadPct8h: 0.005, basisPct: 0.01, bookImbalance: 0.2,
  change4hPct: 3, spotFollowRatio: 0.8
}));
ok(weak.score < 80 && weak.shadow && !weak.reportable, '<80只记影子不报 score=' + weak.score);
ok(!V.scoreShort(Object.assign({}, strong, { dataAgeMs: 300000 })).reportable, '数据陈旧弃权');
ok(!V.scoreShort(Object.assign({}, strong, { sourceConflict: true })).reportable, '数据冲突弃权');
ok(!V.scoreShort(Object.assign({}, strong, { volume24hUsd: 100000 })).reportable, '低流动性弃权');
ok(!V.scoreShort(Object.assign({}, strong, { fundingPct8h: 0.35 })).reportable, '极端拥挤弃权');
ok(!V.scoreShort(Object.assign({}, strong, {
  breakout: true, spotFollowRatio: 0.85, fundingPct8h: 0.01 })).reportable, '强趋势逼空否决');
ok(!V.scoreShort(Object.assign({}, strong, { spreadBps: 40 })).reportable, '价差过宽弃权');
const missing = V.scoreShort({ symbol: 'XRP', price: 2, volume24hUsd: 1e9 });
ok(!missing.reportable && missing.coverage < 0.75 && missing.missing.length >= 4,
  '核心数据缺失只记影子 coverage=' + missing.coverage);
ok(!V.scoreShort(Object.assign({}, strong, { change1hPct: -12 })).reportable, '已大跌追空弃权');

/* 统计工具 */
ok(Math.abs(V.normalizedDelta(75, 25) - 0.5) < 1e-9, '归一化Delta');
ok(V.zScore(10, [1, 2, 3, 4, 5, 6]) > 2, 'z-score');
const klines = [];
for (let i = 0; i < 60; i++) {
  const total = 1000000, buy = i < 48 ? total * (0.46 + (i % 5) * 0.02) : total * 0.75;
  klines.push([i * 300000, 100, 101, 99, 100 + i * 0.1, 10, 0, total, 100, 1, buy]);
}
const series = V.deltaSeriesFromKlines(klines);
const win = V.windowDelta(series, 12);
ok(series.length === 60 && win.deltaNorm > 0.49 && win.z > 1, 'K线CVD窗口+z');
const td = V.deltaFromTrades([{ side: 'buy', usd: 300 }, { side: 'sell', usd: 100 }]);
ok(td.deltaNorm === 0.5, '逐笔Delta');
const book = V.bookStats([[99, 10]], [[101, 30]]);
ok(book.imbalance < 0 && book.spreadBps > 190, '盘口失衡/价差');
const now0 = 1700000000000;
const liq = V.liquidationExhaustion([
  { time: now0 - 50 * 60000, side: 'long', sizeUsd: 2000000 },
  { time: now0 - 10 * 60000, side: 'long', sizeUsd: 200000 }
], now0);
ok(liq && liq.score > 0.5, '爆仓衰竭');
ok(V.liquidationExhaustion([], now0) === null, '无爆仓数据标未知不编造');

/* 候选池与搜索 */
const cands = V.selectCandidates([
  { symbol: 'BTC', price: 1, change24hPct: 50, volume24hUsd: 1e10 },
  { symbol: 'ETH', price: 1, change24hPct: 40, volume24hUsd: 1e10 },
  { symbol: 'SOL', price: 1, change24hPct: 30, volume24hUsd: 1e10 },
  { symbol: 'DOGE', price: 0.2, change24hPct: 20, volume24hUsd: 1e9, fundingPct8h: 0.08 },
  { symbol: 'PEPE', price: 0.001, change24hPct: 5, volume24hUsd: 1e8 },
  { symbol: 'USDT', price: 1, change24hPct: 0, volume24hUsd: 1e10 }
], ['PEPE'], 12);
ok(cands.length === 2 && cands[0].symbol === 'PEPE', '候选池排除主流/稳定且自选优先');
ok(V.fuzzySearch(['DOGE', 'PEPE', 'XRP'], 'd')[0] === 'DOGE', '1字母模糊搜索');
ok(V.fuzzySearch(['DOGE', 'PEPE'], 'pp')[0] === 'PEPE', '子序列模糊搜索');

/* 多币并行模拟：80排队、影子不报、60s VWAP入场、止盈/止损、成绩单 */
const sim = V.createMultiSim({}, null);
ok(sim.config().enabled === true && sim.config().realEnabled === false, '默认模拟开真实关');
const t0 = now0;
const mk = (sym, price) => Object.assign({}, r, { symbol: sym, price, reportable: true, shadow: false });
let ing = sim.ingest([mk('DOGE', 0.2), mk('PEPE', 0.001),
  Object.assign({}, weak, { symbol: 'XRP' })], t0);
ok(ing.reported.length === 2 && ing.shadow.length === 1 && ing.queued.length === 2,
  '多币并行排队+影子不报');
ing = sim.ingest([mk('DOGE', 0.2)], t0 + 60000);
ok(ing.skipped.length === 1, '同币4h去重（非拉黑）');
sim.onPrice('DOGE', 0.2, t0 + 30000);
ok(sim.positions().length === 0, '60s内不以信号价成交（防马后炮）');
sim.onPrice('DOGE', 0.198, t0 + 61000);
sim.onPrice('PEPE', 0.001, t0 + 61000, { nextOpen: 0.00102 });
ok(sim.positions().length === 2, '60s VWAP/下一根1m开盘入场并行持仓');
const dogePos = sim.positions().find(p => p.symbol === 'DOGE');
ok(/VWAP|TWAP/.test(dogePos.entryKind) && dogePos.entryFeeUsd > 0, '入场口径与手续费');
sim.onPrice('DOGE', dogePos.takeProfitPrice - 0.001, t0 + 3600000);
let sc = sim.scorecard();
ok(sc.sampleSize === 1 && sc.wins === 1 && sc.winRate === 100 && sc.expectancyUsd > 0,
  '止盈计入成绩单 ' + JSON.stringify(sc));
const pepePos = sim.positions().find(p => p.symbol === 'PEPE');
sim.onPrice('PEPE', pepePos.stopPrice + 0.0001, t0 + 7200000);
sc = sim.scorecard();
ok(sc.sampleSize === 2 && sc.wins === 1 && sc.losses === 1 && sc.winRate === 50 &&
  sc.profitFactor != null && sc.maxDrawdownPct >= 0 && sc.avgPnlUsd != null,
  '胜负全计入：样本/胜率/平均/PF/回撤 ' + JSON.stringify(sc));
ok(sc.shadowSignals === 1 && sc.reportedSignals === 2, '影子/报告计数分开');
ok(/不是80%胜率保证/.test(sim.exportText()), '导出成绩单含口径');

/* 1h/4h/24h判定 + 哈希链 + 序列化恢复 */
sim.onPrices({ DOGE: 0.18, PEPE: 0.0011 }, t0 + 25 * 3600000);
sc = sim.scorecard();
ok(sc.verdicts['1h'].total === 2 && sc.verdicts['24h'].total === 2, '1h/4h/24h判定');
ok(sim.verifyLedger().ok, '哈希链校验通过');
const saved = sim.serialize();
const sim2 = V.createMultiSim({}, saved);
ok(sim2.scorecard().sampleSize === 2 && sim2.verifyLedger().ok, '序列化恢复成绩与账本');
const tampered = JSON.parse(JSON.stringify(saved));
const entries = JSON.parse(tampered.ledgerJson);
if (Array.isArray(entries)) { entries[0].payload.score = 1; tampered.ledgerJson = JSON.stringify(entries); }
let tamperCaught = false;
try { const bad = V.createMultiSim({}, tampered); tamperCaught = !bad.verifyLedger().ok; }
catch (e) { tamperCaught = true; }
ok(tamperCaught, '账本篡改被检出');

/* 仓位上限 + 一键全停 + 熔断（无拉黑/连亏暂停） */
const sim3 = V.createMultiSim({ maxPositions: 2 }, null);
ing = sim3.ingest([mk('DOGE', 1), mk('PEPE', 1), mk('XRP', 1)], t0);
ok(ing.queued.length === 2 && ing.skipped.some(s => /上限/.test(s.reason)), '并行仓位上限');
sim3.onPrice('DOGE', 1, t0 + 61000); sim3.onPrice('PEPE', 1, t0 + 61000);
const closedNow = sim3.stopAll({ DOGE: 0.99, PEPE: 1.01 }, t0 + 120000);
ok(closedNow.length === 2 && sim3.positions().length === 0 && sim3.isHalted(), '一键全停全平');
ok(sim3.scorecard().sampleSize === 2, '一键全停平仓全计入成绩（不美化）');
sim3.resume(t0 + 180000);
ok(!sim3.isHalted(), '手动恢复模拟');
const src = require('fs').readFileSync(__dirname + '/../js/v329.js', 'utf8');
ok(!/blacklist|拉黑名单|连亏暂停逻辑：.*enabled/.test(src.replace('无拉黑、无连亏暂停', '')),
  '无拉黑/连亏暂停美化逻辑');

/* v3.32 自查修复回归 */
ok(V.baseSymbol('KAVA') === 'KAVA' && V.baseSymbol('KMNO') === 'KMNO', 'v3.32 KAVA/KMNO不误剥');
ok(V.baseSymbol('KPEPE') === 'PEPE' && V.baseSymbol('1000PEPE') === 'PEPE', 'v3.32 千倍币仍归一化');
ok(V.isExcluded('KBTC'), 'v3.32 KBTC包装币排除');
ok(V.priceScale('PEPE') === 1000 && V.priceScale('DOGE') === 1, 'v3.32 千倍币价格倍率');
const sim4 = V.createMultiSim({}, null);
sim4.ingest([{ symbol: 'DOGE', price: 0.2, score: 60, reportable: false, reasons: [], vetoes: [] }], t0);
const ing4 = sim4.ingest([{ symbol: 'DOGE', price: 0.2, score: 85, reportable: true, reasons: [], vetoes: [] }], t0 + 600000);
ok(ing4.reported.length === 1 && ing4.queued.length === 1, 'v3.32 影子后达标照常报告排队（不被去重吞）');
ok(sim4.ingest([{ symbol: 'DOGE', price: 0.2, score: 86, reportable: true, reasons: [], vetoes: [] }], t0 + 1200000).skipped.length === 1,
  'v3.32 报告信号4h内仍去重');
const sim5 = V.createMultiSim({}, null);
sim5.ingest([{ symbol: 'PEPE', price: 0.01, score: 85, reportable: true, reasons: [], vetoes: [] }], t0);
sim5.onPrices({ KPEPE: 0.009 }, t0 + 3600000);
ok(sim5.scorecard().verdicts['1h'].total === 1, 'v3.32 KPEPE价格键判定不丢');
const partial = V.scoreShort({ symbol: 'DOGE', price: 0.2, spotDeltaNorm: -0.3, perpDeltaNorm: 0.4,
  fundingPct8h: 0.1, basisPct: 0.4, spreadBps: 3, change4hPct: 25, spotFollowRatio: 0, volume24hUsd: 1e9 });
ok(partial.coverage < 0.75 && !partial.reportable, 'v3.32 子输入缺失覆盖率按比例计 coverage=' + partial.coverage);
const appSrc = require('fs').readFileSync(__dirname + '/../js/app.js', 'utf8');
ok(appSrc.includes('v329SpotPair(sym)') && appSrc.includes('priceScale(sym)'), 'v3.32 现货对与基差倍率接线');

console.log('\ntest-v329 PASS', n, '项');
