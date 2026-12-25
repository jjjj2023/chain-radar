/* v3.8 子任务A：smartpro.js 聪明钱标记层/地址卡片/关注提醒/预警引擎/资金解读 */
const P = require('../js/smartpro.js');
let pass = 0, fail = 0;
const ok = (n, c) => { c ? pass++ : (fail++, console.log('FAIL', n)); };
const near = (a, b, eps = 1e-6) => a != null && Math.abs(a - b) <= eps;

const A1 = '0x' + 'a'.repeat(40), A2 = '0x' + 'b'.repeat(40), A3 = '0x' + 'c'.repeat(40);
const T0 = 1700000000000;

/* ---------- 1) 标记层：动作归一化 ---------- */
ok('version', P.version === '3.12');
let a = P.normalizeAction({ time: T0, coin: 'BTC', dir: 'Open Long', px: 100, sz: 2, address: A1.toUpperCase() });
ok('open_long kind/layer', a.kind === 'open_long' && a.layer === 'open' && a.actionZh === '开多');
ok('open_long color/pos/shape', a.colorRole === 'long' && a.position === 'below' && a.shape === 'triangle_up');
ok('usd from px*sz', a.sizeUsd === 200 && a.signedDirectionalUsd === 200);
ok('address lower+short', a.address === A1 && a.addressShort === '0xaaaa…aaaa');
a = P.normalizeAction({ time: T0 / 1000, coin: 'ETH-USDT', action: '平空', amountUsd: 5000, price: 3000 });
ok('sec time -> ms, coin strip', a.time === T0 && a.coin === 'ETH' && a.kind === 'close_short');
ok('close_short exit color not long', a.colorRole === 'exit_short' && a.layer === 'close' && a.signedDirectionalUsd === 0);
ok('buy/sell spot', P.normalizeAction({ time: T0, side: 'buy', usd: 1 }).kind === 'buy' &&
  P.normalizeAction({ time: T0, side: 'sell', usd: 1 }).signedSpotUsd === -1);
ok('flip kinds', P.normalizeAction({ time: T0, dir: 'Long > Short', usd: 1 }).kind === 'flip_to_short' &&
  P.normalizeAction({ time: T0, actionZh: '空转多', usd: 1 }).kind === 'flip_to_long');
ok('invalid -> null', P.normalizeAction(null) === null && P.normalizeAction({}) === null);
ok('unknown -> trade neutral', P.normalizeAction({ time: T0, usd: 10 }).kind === 'trade');

/* ---------- 1) 标记层：聚合/避让/统计/截断 ---------- */
const acts = [
  { time: T0, coin: 'BTC', kind: 'open_long', price: 100, sizeUsd: 300000, address: A1, label: '鲸鱼甲' },
  { time: T0 + 60000, coin: 'BTC', kind: 'open_long', price: 110, sizeUsd: 100000, address: A2 },
  { time: T0 + 120000, coin: 'BTC', kind: 'open_short', price: 105, sizeUsd: 50000, address: A3 },
  { time: T0 + 180000, coin: 'BTC', kind: 'close_long', price: 108, sizeUsd: 200000, address: A1, closedPnl: 8000 },
  { time: T0 + 240000, coin: 'BTC', kind: 'buy', price: 107, sizeUsd: 30000, address: A2 },
  { time: T0 + 300000, coin: 'ETH', kind: 'open_long', price: 3000, sizeUsd: 999999, address: A1 },
  { coin: 'BTC', kind: 'open_long', sizeUsd: 1 },               // 无时间 -> invalid
  { time: T0, coin: 'BTC', kind: 'open_long', sizeUsd: 5, address: A3 } // 低于 minUsd
];
let r = P.buildMarkers(acts, { coin: 'BTC', minUsd: 10000, candleMs: 3600e3, watchedAddresses: [A1] });
ok('coin+minUsd filter dropped', r.dropped.invalid === 1 && r.dropped.belowMinUsd === 1 && r.dropped.filtered === 1);
ok('stats directional only open', r.stats.directionalNetUsd === 400000 - 50000);
ok('stats spot separate', r.stats.spotNetUsd === 30000 && r.stats.closeLongUsd === 200000);
ok('stats counts', r.stats.actionCount === 5 && r.stats.addressCount === 3);
const aggLong = r.markers.find(m => m.kind === 'open_long');
ok('aggregate same kind in window', aggLong && aggLong.count === 2 && aggLong.sizeUsd === 400000);
ok('aggregate weighted price', near(aggLong.price, (100 * 300000 + 110 * 100000) / 400000));
ok('aggregate addresses+watched', aggLong.addressCount === 2 && aggLong.watched === true);
ok('sizeTier/radius/zIndex', aggLong.sizeTier === 3 && aggLong.radius > 4 && aggLong.zIndex >= 30);
ok('label aggregated', /2笔开多/.test(aggLong.label));
ok('markers time sorted', r.markers.every((m, i) => i === 0 || r.markers[i - 1].time <= m.time));
ok('detail in marker', aggLong.detail && aggLong.detail.byAddress.length === 2 &&
  aggLong.detail.byAddress[0].address === A1 && /开多/.test(aggLong.detail.summary));
const closeMk = r.markers.find(m => m.kind === 'close_long');
ok('detail closedPnl row', closeMk.detail.rows.some(row => row.label === '已实现盈亏' && /\$8,000|\$8000/.test(row.value.replace(',', '')) || row.value.includes('8000')));

/* 无聚合 + 避让 lane/标签 */
const dense = [];
for (let i = 0; i < 6; i++) dense.push({ time: T0 + i * 1000, coin: 'BTC', kind: i % 2 ? 'open_short' : 'open_long', price: 100, sizeUsd: (i + 1) * 10000, address: A1 });
r = P.buildMarkers(dense, { aggregateWindowMs: 0, avoidWindowMs: 60000, maxLanes: 2, maxLabelsPerWindow: 1 });
ok('no aggregate keeps 6', r.markers.length === 6 && r.markers.every(m => m.count === 1));
const belows = r.markers.filter(m => m.position === 'below');
ok('lane avoidance distinct then crowded', new Set(belows.map(m => m.lane)).size === 2 && belows.some(m => m.crowded));
ok('offsetY sign by side', belows.every(m => m.offsetY >= 0) && r.markers.filter(m => m.position === 'above').every(m => m.offsetY <= 0));
ok('label limit per side', belows.filter(m => m.labelVisible).length === 1 &&
  belows.find(m => m.labelVisible).sizeUsd === Math.max(...belows.map(m => m.sizeUsd)));

/* 价格容差不合并 / layer 聚合 / 截断保留大额但统计全样本 */
r = P.buildMarkers([
  { time: T0, coin: 'BTC', kind: 'open_long', price: 100, sizeUsd: 100000, address: A1 },
  { time: T0 + 1000, coin: 'BTC', kind: 'open_long', price: 120, sizeUsd: 100000, address: A2 }
], { candleMs: 3600e3, priceTolerancePct: 5 });
ok('price tolerance blocks merge', r.markers.length === 2);
const many = Array.from({ length: 20 }, (_, i) => ({ time: T0 + i * 86400e3, coin: 'BTC', kind: 'open_long', price: 100, sizeUsd: (i + 1) * 1000, address: A1 }));
r = P.buildMarkers(many, { maxMarkers: 5 });
ok('truncate keeps largest', r.markers.length === 5 && r.truncated === 15 &&
  Math.min(...r.markers.map(m => m.sizeUsd)) === 16000);
ok('stats before truncation', r.stats.actionCount === 20 && r.stats.openLongUsd === 210000);
r = P.buildMarkers(acts, { layers: ['close'] });
ok('layer filter', r.markers.length === 1 && r.markers[0].layer === 'close');
ok('empty input safe', P.buildMarkers(null).markers.length === 0 && P.buildMarkers([]).stats.totalUsd === 0);
ok('markerDetail empty safe', P.markerDetail(null).rows.length === 0);

/* ---------- 2) 地址卡片/画像 ---------- */
const fills = [];
// 25 笔平仓：15 胜(+1000) 10 负(-500)，交替后连亏 3 收尾；外加开仓方向样本
for (let i = 0; i < 22; i++) fills.push({ time: T0 + i * 3600e3, coin: i < 18 ? 'BTC' : 'ETH', dir: 'Close Long', px: 100, sz: 1, usd: 100000, closedPnl: i % 3 === 2 ? -500 : 1000, fee: 10 });
for (let i = 0; i < 3; i++) fills.push({ time: T0 + (22 + i) * 3600e3, coin: 'BTC', dir: 'Close Short', px: 100, sz: 1, usd: 50000, closedPnl: -500, fee: 10 });
fills.push({ time: T0, coin: 'BTC', dir: 'Open Long', px: 100, sz: 8, usd: 800000 });
fills.push({ time: T0 + 1000, coin: 'ETH', dir: 'Open Short', px: 3000, sz: 1, usd: 200000 });
let card = P.buildAddressCard({
  address: A1, label: '鲸鱼甲', accountValue: 500000,
  positions: [
    { coin: 'BTC', side: 'long', size: 5, entryPx: 90000, markPx: 100000, positionValue: 500000, unrealizedPnl: 50000, leverage: 10, liquidationPx: 96000 },
    { coin: 'ETH', side: 'short', size: 10, entryPx: 3200, markPx: 3000, positionValue: 30000, unrealizedPnl: -2000, leverage: 3, liquidationPx: 3900 }
  ],
  fills,
  accountValueCurve: [{ time: T0, value: 400000 }, { time: T0 + 86400e3, value: 600000 }, { time: T0 + 2 * 86400e3, value: 420000 }, { time: T0 + 3 * 86400e3, value: 500000 }]
});
ok('card pnl realized/unrealized/total', card.pnl.realizedUsd === 15 * 1000 - 10 * 500 - 0 || card.pnl.realizedUsd === 10000);
ok('card unrealized+total', card.pnl.unrealizedUsd === 48000 && card.pnl.totalUsd === card.pnl.realizedUsd + 48000);
ok('card fees deducted', card.pnl.feesUsd === 250 && card.pnl.totalAfterFeesUsd === card.pnl.totalUsd - 250);
ok('winRate 15/25', card.performance.closedTrades === 25 && near(card.performance.winRate, 0.6));
ok('avgWin/avgLoss/profitFactor', card.performance.avgWinUsd === 1000 && card.performance.avgLossUsd === -500 && near(card.performance.profitFactor, 3));
ok('expectancy/best/worst', near(card.performance.expectancyUsd, 400) && card.performance.bestTradeUsd === 1000 && card.performance.worstTradeUsd === -500);
ok('streaks', card.performance.currentStreak === -3 && card.performance.maxLossStreak >= 3 && card.performance.maxWinStreak >= 2);
ok('lowSample false at 25', card.performance.lowSample === false);
ok('drawdown from account curve', card.drawdown.usd === 180000 && near(card.drawdown.pct, 30) && card.drawdown.basis === '账户净值曲线');
ok('exposure net/concentration', card.exposure.longUsd === 500000 && card.exposure.netUsd === 470000 &&
  card.exposure.netDirectionZh === '净多' && card.exposure.concentrationTop1Pct > 90);
ok('weighted leverage + liq distance', card.exposure.weightedLeverage > 9 && near(card.exposure.nearestLiquidationDistancePct, 4));
ok('preference coin/bias', card.preference.preferredCoin === 'BTC' && card.preference.longSharePct === 80 && card.preference.biasZh === '偏多');
ok('topCoins share', card.preference.topCoins[0].sharePct > 50);
ok('risk reasons with points', card.risk.score >= 45 && ['high', 'extreme'].includes(card.risk.level) &&
  card.risk.reasons.some(x => x.factor === 'liquidation') && card.risk.reasons.some(x => x.factor === 'leverage'));
ok('style tags basis', card.styleTags.some(t => t.tag === '偏多') && card.styleTags.every(t => t.basis));
ok('summary specific', /鲸鱼甲/.test(card.summaryZh) && /胜率 60%/.test(card.summaryZh) && /风险/.test(card.summaryZh));

/* 回撤回退累计已实现 / 空样本不编造 */
card = P.buildAddressCard({ address: A2, fills: [
  { time: T0, coin: 'BTC', dir: 'Close Long', usd: 1000, closedPnl: 1000 },
  { time: T0 + 1, coin: 'BTC', dir: 'Close Long', usd: 1000, closedPnl: -1600 },
  { time: T0 + 2, coin: 'BTC', dir: 'Close Long', usd: 1000, closedPnl: 200 }
] });
ok('drawdown fallback realized curve', card.drawdown.usd === 1600 && /已实现/.test(card.drawdown.basis));
ok('low sample flagged', card.performance.lowSample === true);
card = P.buildAddressCard({ address: A3 });
ok('empty card nulls not fabricated', card.pnl.totalUsd === null && card.performance.winRate === null &&
  card.drawdown === null && card.exposure.netDirectionZh === '空仓');
ok('empty card risk note honest', /无法评估/.test(card.risk.reasons[0].text));
ok('maxDrawdownOf direct', P.maxDrawdownOf([{ time: 1, value: 10 }, { time: 2, value: 4 }, { time: 3, value: 12 }], 'x').usd === 6);

/* ---------- 3) 关注提醒判定 ---------- */
const watch = [{ address: A1, label: '鲸鱼甲', minUsd: 50000 }, { address: A2, coins: ['ETH'] }, A3];
const wacts = [
  { time: T0, coin: 'BTC', kind: 'open_long', price: 100, sizeUsd: 80000, address: A1 },   // 达标 normal
  { time: T0 + 1, coin: 'BTC', kind: 'open_long', price: 100, sizeUsd: 30000, address: A1 }, // 低于单地址阈值 recorded
  { time: T0 + 2, coin: 'BTC', kind: 'open_short', price: 100, sizeUsd: 500000, address: A2 }, // 币种过滤
  { time: T0 + 3, coin: 'ETH', kind: 'buy', price: 3000, sizeUsd: 200000, address: A2 },      // high
  { time: T0 + 4, coin: 'BTC', kind: 'sell', price: 100, sizeUsd: 999999, address: '0x' + 'd'.repeat(40) } // 非关注
];
let w = P.evaluateWatchAlerts(wacts, watch, {});
ok('watch alerts count/level', w.alerts.length === 2 && w.alerts[0].level === 'normal' && w.alerts[1].level === 'high');
ok('watch recorded below threshold', w.recorded.length === 1 && /仅记录/.test(w.recorded[0].textZh));
ok('watch ignored counts', w.ignored.filtered === 1 && w.ignored.notWatched === 1);
ok('watch text specific', /鲸鱼甲/.test(w.alerts[0].textZh) && /开多/.test(w.alerts[0].textZh));
/* 增量：nextState 传入后同批不重复，新动作才报 */
let w2 = P.evaluateWatchAlerts(wacts.concat([
  { time: T0 + 100, coin: 'BTC', kind: 'close_long', price: 110, sizeUsd: 60000, address: A1 }
]), watch, w.nextState);
ok('watch incremental dedup', w2.alerts.length === 1 && w2.alerts[0].kind === 'close_long' && w2.ignored.duplicate + w2.ignored.stale >= 4);
/* sinceMs / 停用 / kinds 过滤 */
w = P.evaluateWatchAlerts(wacts, [{ address: A1, enabled: false }], {});
ok('watch disabled ignored', w.alerts.length === 0 && w.ignored.disabled === 2);
w = P.evaluateWatchAlerts(wacts, [{ address: A1, kinds: ['close_long'] }], { minUsd: 0 });
ok('watch kinds filter', w.alerts.length === 0 && w.ignored.filtered === 2);
/* monitor 首批播种 */
const mon = P.createWatchMonitor({ minUsd: 10000 });
let m1 = mon.ingest(wacts, watch);
ok('monitor seeds first batch', m1.seeded === true && m1.alerts.length === 0 && m1.suppressedAlerts.length === 2);
let m2 = mon.ingest([{ time: T0 + 999, coin: 'BTC', kind: 'open_long', price: 100, sizeUsd: 70000, address: A1 }], watch);
ok('monitor alerts after seed', m2.seeded === false && m2.alerts.length === 1);
const snap = mon.snapshot();
const mon2 = P.createWatchMonitor({ minUsd: 10000 });
mon2.restore(snap);
ok('monitor restore dedup', mon2.ingest([{ time: T0 + 999, coin: 'BTC', kind: 'open_long', price: 100, sizeUsd: 70000, address: A1 }], watch).alerts.length === 0);

/* ---------- 4) 预警引擎 ---------- */
ok('default config shape', P.defaultAlertConfig().smartSignal.threshold === 60);
let cfg = P.normalizeAlertConfig({ smartSignal: { threshold: 999 }, fundFlow: { thresholdUsd: -5 }, cooldownMs: -1 });
ok('config clamped/fallback', cfg.smartSignal.threshold === 100 && cfg.fundFlow.thresholdUsd === 1000000 && cfg.cooldownMs === 0);

const eng = P.createAlertEngine({ cooldownMs: 60000 });
let e = eng.evaluate({
  coin: 'BTC', time: T0, price: 100000,
  consensus: { consensusScore: 72, holders: 18, longCount: 13, shortCount: 5, longUsdPct: 71 },
  fundFlow: { windowNet: { '1h': 3200000 }, buySellRatio: 1.8 },
  liquidation: { buckets: [{ distancePct: -2.1, priceApprox: 97900, longLiqUsd: 4000000, shortLiqUsd: 0, totalUsd: 4000000, count: 9 }] },
  actions: [{ time: T0, coin: 'BTC', kind: 'open_long', price: 100000, sizeUsd: 2000000, address: A1, label: '鲸鱼甲' }]
});
ok('engine fires 4 rules', e.alerts.length === 4 &&
  ['smart_signal', 'fund_flow', 'liquidation_risk', 'large_action'].every(rule => e.alerts.some(x => x.rule === rule)));
ok('engine alert structure', e.alerts.every(x => x.id && x.dedupKey && x.levelZh && x.textZh && x.evidence));
ok('liquidation text cascade', /连环强平/.test(e.alerts.find(x => x.rule === 'liquidation_risk').textZh));
ok('history recorded', eng.history().length === 4 && eng.history(2).length === 2);
/* 冷却内同级抑制 */
e = eng.evaluate({ coin: 'BTC', time: T0 + 30000, consensus: { consensusScore: 72, holders: 18 }, fundFlow: { netUsd: 3200000 } });
ok('cooldown suppresses repeat', e.alerts.length === 0 && e.suppressed.length === 2 && e.suppressed[0].nextAllowedAt === T0 + 60000);
/* 级别升级突破冷却 */
e = eng.evaluate({ coin: 'BTC', time: T0 + 40000, consensus: { consensusScore: 92, holders: 20 } });
ok('escalation breaks cooldown', e.alerts.length === 1 && e.alerts[0].level === 'critical' && e.alerts[0].escalated === true);
/* 冷却过后可再报；共识翻转 */
e = eng.evaluate({ coin: 'BTC', time: T0 + 200000, consensus: { consensusScore: -68, holders: 15 } });
ok('consensus flip fires', e.alerts.some(x => x.rule === 'consensus_flip') && e.alerts.some(x => x.rule === 'smart_signal' && x.direction === 'short'));
/* 阈值可调 + 关闭规则 */
eng.setConfig({ fundFlow: { thresholdUsd: 10000000 }, liquidation: { enabled: false } });
ok('setConfig merges', eng.getConfig().fundFlow.thresholdUsd === 10000000 && eng.getConfig().smartSignal.threshold === 60);
e = eng.evaluate({
  coin: 'ETH', time: T0 + 300000, price: 3000, fundFlow: { netUsd: -6000000 },
  liquidation: { buckets: [{ distancePct: 1, totalUsd: 9000000, shortLiqUsd: 9000000, longLiqUsd: 0 }] }
});
ok('raised threshold + disabled rule silent', e.alerts.length === 0);
e = eng.evaluate({ coin: 'ETH', time: T0 + 400000, fundFlow: { netUsd: -12000000 } });
ok('outflow critical over new threshold', e.alerts.length === 1 && e.alerts[0].direction === 'outflow' && e.alerts[0].level === 'critical');
/* 清算簇金额不足不报 / 历史上限 */
const eng2 = P.createAlertEngine({ historyLimit: 10, cooldownMs: 0 });
e = eng2.evaluate({ coin: 'SOL', time: T0, price: 100, liquidation: { buckets: [{ distancePct: -1, totalUsd: 1000, longLiqUsd: 1000 }] } });
ok('small liq cluster ignored', e.alerts.length === 0);
for (let i = 0; i < 15; i++) eng2.evaluate({ coin: 'C' + i, time: T0 + i, consensus: { consensusScore: 80 } });
ok('history capped', eng2.history().length === 10);
eng2.clearHistory(); eng2.resetCooldowns();
ok('clear history', eng2.history().length === 0);

/* ---------- 5) AI 资金解读 ---------- */
let interp = P.interpretFunds({
  symbol: 'BTC', price: 100000, change24hPct: 3.2, volume24hUsd: 200000000,
  consensus: { consensusScore: 63, holders: 18, longCount: 13, shortCount: 5, longUsdPct: 71, divergenceIndex: 20 },
  fundFlow: { windowNet: { '1h': 3200000 }, buySellRatio: 1.8 },
  actions: [
    { time: T0, coin: 'BTC', kind: 'open_long', sizeUsd: 5000000, address: A1 },
    { time: T0, coin: 'BTC', kind: 'open_short', sizeUsd: 1000000, address: A2 },
    { time: T0, coin: 'BTC', kind: 'close_long', sizeUsd: 9000000, address: A3 }
  ],
  fundingAnnualizedPct: 85, openInterestChangePct: 4.5, longShortRatio: 1.4,
  liquidation: { buckets: [{ distancePct: -2.1, totalUsd: 4000000, longLiqUsd: 4000000, priceApprox: 97900 }] }
});
ok('interp stance bullish', interp.stance === '偏多' && interp.score >= 18);
ok('interp one-sentence conclusion', (interp.conclusion.match(/。/g) || []).length === 1 && /BTC 资金面偏多/.test(interp.conclusion));
ok('interp evidence numeric', interp.evidence.length >= 5 && interp.evidence.every(x => /\d/.test(x.text) && x.label && x.direction));
ok('interp funding risk noted', interp.risks.some(x => /资金费率年化 85%/.test(x)) && /注意/.test(interp.conclusion));
ok('interp no boilerplate in conclusion', !/非投资建议|仅供参考/.test(interp.conclusion));
ok('interp confidence/coverage', interp.confidence > 50 && interp.coverage > 0.8 && interp.missing.length === 0);
ok('interp actions exclude close from direction', interp.evidence.find(x => x.key === 'smart_actions').contribution > 0);

/* 分歧：共识强多 vs 资金流强流出 */
interp = P.interpretFunds({
  symbol: 'ETH', consensus: { consensusScore: 80, holders: 20, longUsdPct: 85 },
  fundFlow: { netUsd: -8000000 }
});
ok('interp conflict stance', interp.conflict === true && interp.stance === '分歧' && /冲突/.test(interp.conclusion));
/* 偏空 + 费率基准附近不误报拥挤 */
interp = P.interpretFunds({
  symbol: 'SOL', consensus: { consensusScore: -70, holders: 12, longUsdPct: 25 },
  fundFlow: { netUsd: -4000000 }, fundingPct8h: 0.01005
});
ok('interp bearish', interp.stance === '偏空' && interp.score <= -18);
ok('funding baseline neutral', Math.abs(interp.evidence.find(x => x.key === 'funding').contribution) < 0.1 &&
  !interp.risks.some(x => /资金费率/.test(x)));
/* 数据不足不编造 */
interp = P.interpretFunds({ symbol: 'DOGE' });
ok('interp insufficient honest', interp.stance === '数据不足' && interp.evidence.length === 0 &&
  interp.confidence === 0 && interp.missing.length >= 4 && /暂不判断/.test(interp.conclusion));
/* 低样本共识降权 */
const hi = P.interpretFunds({ symbol: 'BTC', consensus: { consensusScore: 90, holders: 20 } });
const lo = P.interpretFunds({ symbol: 'BTC', consensus: { consensusScore: 90, holders: 2, lowSample: true } });
ok('low sample consensus halved', lo.score < hi.score && /降权/.test(lo.evidence[0].text));

console.log(`\ntest-v38-smart: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
