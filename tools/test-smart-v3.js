/* 链上雷达 v3 聪明钱/智能层 Node 自测：node tools/test-smart-v3.js
 * 覆盖：异动流去噪/队列/聚合、共识分歧、画像模型、排行榜多维、资金流序列、
 * 清算分布、评分因子拆解、异常分级、市场状态、简报、指令解析/问答、信号复盘。
 * 全部离线（mock DataAPI），不发真实网络请求。 */
'use strict';
const assert = require('assert');
const Smart = require('../js/smart.js');
const Intel = Smart.intelligence;
let passed = 0;
function ok(name, fn) { return Promise.resolve().then(fn).then(() => { passed++; console.log('✓', name); }); }
const ADDR = '0x' + 'a'.repeat(40);
const ADDR2 = '0x' + 'b'.repeat(40);
const now = Date.now();

async function main() {
  await ok('兼容旧接口', () => {
    ['getLeaderboard', 'getAddressProfile', 'getWhaleMarkers', 'getConsensus',
     'getLiquidationHeatmap', 'classifyAddress', 'checkAlerts', 'exportWatchlist',
     'importWatchlist'].forEach(k => assert.strictEqual(typeof Smart[k], 'function', k));
    assert.strictEqual(Smart.version, '3.14');
    assert.ok(global.CRSmart && global.Intelligence);
  });

  await ok('异动事件生成：开/加/减/平/反手与敞口符号', () => {
    const mk = (dir, start, sz) => Smart.makeMovementEvent(ADDR,
      { time: now, coin: 'BTC', side: 'B', px: 100, sz, dir, startPosition: start, closedPnl: 0, tid: Math.random() },
      { sourceType: 'watch' });
    assert.strictEqual(mk('Open Long', 0, 10).action, 'open');
    assert.strictEqual(mk('Open Long', 5, 10).action, 'add');
    assert.strictEqual(mk('Close Long', 10, 4).action, 'reduce');
    assert.strictEqual(mk('Close Long', 10, 10).action, 'close');
    assert.strictEqual(mk('Long > Short', 10, 20).action, 'flip');
    assert.ok(mk('Open Long', 0, 10).signedUsd > 0);
    assert.ok(mk('Open Short', 0, 10).signedUsd < 0);
    assert.ok(mk('Close Short', -10, 10).signedUsd > 0);
  });

  await ok('去噪分级：小额 noise、大额关注 critical、疑似做市降权', () => {
    const small = Smart.makeMovementEvent(ADDR, { time: now, coin: 'BTC', px: 100, sz: 1, dir: 'Open Long', startPosition: 0, tid: 1 }, {});
    assert.strictEqual(small.level, 'noise'); assert.strictEqual(small.suppressed, true);
    const big = Smart.makeMovementEvent(ADDR, { time: now, coin: 'BTC', px: 100000, sz: 20, dir: 'Open Long', startPosition: 0, tid: 2 }, { sourceType: 'watch' });
    assert.strictEqual(big.level, 'critical');
    const mm = Smart.gradeMovementEvent({ sizeUsd: 200000, sourceType: 'head', action: 'add', isNoiseAddress: true });
    const normal = Smart.gradeMovementEvent({ sizeUsd: 200000, sourceType: 'head', action: 'add' });
    assert.ok(mm.score < normal.score);
  });

  await ok('异动流：去重、冷却、优先级队列、监听、聚合', () => {
    const stream = Smart.createEventStream({ cooldownMs: 60000 });
    const seen = []; const unsub = stream.onAlert(e => seen.push(e.level));
    const fill = (tid, usd, t) => ({ time: t, coin: 'BTC', px: usd, sz: 1, dir: 'Open Long', startPosition: 0, tid, closedPnl: 0 });
    let r = stream.ingestFills(ADDR, [fill(1, 50000, now), fill(1, 50000, now)], { sourceType: 'watch' });
    assert.strictEqual(r.duplicates, 1);
    r = stream.ingestFills(ADDR, [fill(2, 60000, now + 1000)], { sourceType: 'watch' });
    assert.strictEqual(r.alerts.length, 0, '冷却期内同动作应抑制');
    r = stream.ingestFills(ADDR2, [fill(3, 2000000, now + 2000)], { sourceType: 'head' });
    assert.strictEqual(r.alerts[0].level, 'critical');
    assert.strictEqual(stream.peekAlerts()[0].level, 'critical', '队列 critical 优先');
    assert.strictEqual(stream.drainAlerts(10).length, 2);
    assert.strictEqual(stream.stats().queueLength, 0);
    unsub();
    const agg = Smart.createEventStream({ aggregateWindowMs: 60000, cooldownMs: 0 });
    agg.ingestFills(ADDR, [fill(10, 30000, now), fill(11, 40000, now + 5000)], {});
    const evs = agg.getEvents({});
    assert.strictEqual(evs.length, 1); assert.strictEqual(evs[0].sizeUsd, 70000);
    assert.strictEqual(evs[0].mergedCount, 2);
  });

  await ok('共识/分歧纯计算与跟踪 delta', () => {
    const pos = [
      { address: ADDR, side: 'long', positionValue: 900000, entryPx: 100 },
      { address: ADDR2, side: 'short', positionValue: 100000, entryPx: 110 },
      { address: '0x' + 'c'.repeat(40), side: 'short', positionValue: 50000, entryPx: 90 }
    ];
    const c = Smart.computeConsensus(pos, { symbol: 'BTC' });
    assert.strictEqual(c.netDirection, 'long');
    assert.ok(c.consensusScore >= 40);
    assert.ok(c.divergenceIndex > 0, '人数偏空金额偏多应有分歧');
    assert.strictEqual(c.avgEntryLong, 100);
    const tracker = Smart.createConsensusTracker({});
    tracker.update(pos, { symbol: 'BTC' });
    const snap2 = tracker.update([{ address: ADDR, side: 'short', positionValue: 900000, entryPx: 100 }], { symbol: 'BTC' });
    assert.ok(snap2.delta.consensusScore < 0);
    assert.strictEqual(tracker.history().length, 2);
    return Smart.getConsensus('BTC', { positions: pos }).then(injected => {
      assert.strictEqual(injected.consensusScore, c.consensusScore);
    });
  });

  await ok('地址画像模型：敞口/标签/风险/曲线', () => {
    const fills = Array.from({ length: 30 }, (_, i) => ({
      time: now - i * 3600e3, coin: 'BTC', side: i % 2 ? 'sell' : 'buy', px: 100, sz: 10,
      usd: 1000, dir: 'Close Long', closedPnl: i % 3 ? 100 : -50, fee: 1
    }));
    const m = Smart.buildAddressProfileModel({
      address: ADDR, accountValue: 2000000,
      positions: [{ coin: 'BTC', side: 'long', positionValue: 800000, leverage: 25, liquidationDistancePct: 3, unrealizedPnl: 1000 },
                  { coin: 'ETH', side: 'short', positionValue: 100000, leverage: 5, liquidationDistancePct: 40, unrealizedPnl: -200 }],
      fills, pnlCurve: [{ time: now, value: 1 }], leaderboard: { pnlMonth: 50000, roiMonth: 0.1 }
    });
    assert.strictEqual(m.exposure.netDirectionZh, '净多');
    assert.ok(m.labels.includes('巨鲸'));
    assert.ok(m.riskFlags.length >= 2);
    assert.ok(m.winRate > 0.5);
    assert.strictEqual(m.historySummary.topCoins[0].coin, 'BTC');
  });

  await ok('排行榜多维排序筛选与复合分', () => {
    const rows = [
      { address: ADDR, accountValue: 5000000, pnlMonth: 100000, roiMonth: 0.02, vlmMonth: 9e6, winRate: 0.6 },
      { address: ADDR2, accountValue: 200000, pnlMonth: 80000, roiMonth: 0.4, vlmMonth: 1e6, winRate: 0.8 },
      { address: '0x' + 'd'.repeat(40), accountValue: 50000, pnlMonth: -1000, roiMonth: -0.02, vlmMonth: 1e5, winRate: null }
    ];
    assert.strictEqual(Smart.rankLeaderboard(rows, { sortBy: 'roi' })[0].address, ADDR2);
    assert.strictEqual(Smart.rankLeaderboard(rows, { sortBy: 'accountValue' })[0].address, ADDR);
    const smart = Smart.rankLeaderboard(rows, { smartOnly: true });
    assert.strictEqual(smart.total, 1); assert.strictEqual(smart[0].address, ADDR2);
    const comp = Smart.rankLeaderboard(rows, { sortBy: 'composite', limit: 2 });
    assert.strictEqual(comp.length, 2); assert.ok(comp[0].compositeScore >= comp[1].compositeScore);
    assert.strictEqual(Smart.rankLeaderboard(rows, { minWinRate: 0.7 }).total, 1);
    assert.strictEqual(Smart.rankLeaderboard(rows, { search: 'bbbb' }).total, 1);
    assert.strictEqual(Smart.rankLeaderboard(rows, { sortBy: 'pnl', order: 'asc' })[0].pnlMonth, -1000);
  });

  await ok('资金流净流入序列与窗口汇总', () => {
    const trades = [
      { time: now - 30 * 60e3, side: 'buy', sizeUsd: 200000, coin: 'BTC' },
      { time: now - 20 * 60e3, side: 'sell', sizeUsd: 50000, coin: 'BTC' },
      { time: now - 5 * 3600e3, side: 'sell', sizeUsd: 300000, coin: 'BTC' }
    ];
    const fl = Smart.fundFlowSeries(trades, { bucketMs: 3600e3 });
    assert.strictEqual(fl.summary.netUsd, -150000);
    assert.strictEqual(fl.summary.windowNet['1h'], 150000);
    assert.strictEqual(fl.summary.largeNetUsd, -100000);
    assert.ok(fl.series[fl.series.length - 1].cvdUsd === -150000);
  });

  await ok('清算分布估算：桶/最近/区间内金额/样本标注', () => {
    const dist = Smart.liquidationDistribution([
      { address: ADDR, side: 'long', positionValue: 500000, liquidationPx: 95 },
      { address: ADDR2, side: 'short', positionValue: 300000, liquidationPx: 108 },
      { address: ADDR2, side: 'long', positionValue: 100000, liquidationPx: null }
    ], 100, { bucketPct: 1 });
    assert.strictEqual(dist.estimate, true);
    assert.strictEqual(dist.withinPct['5'].longUsd, 500000);
    assert.strictEqual(dist.nearestShortLiq.price, 108);
    assert.ok(dist.coverageNote.includes('非全市场'));
    assert.strictEqual(Smart.liquidationDistribution([], null).error, '暂不可用');
  });

  await ok('信号评分因子拆解：贡献合计/驱动/反向因子/覆盖率', () => {
    const d = Intel.scoreFromFactors([
      { name: '共识', score: 80, weight: 0.5 }, { name: '净流', score: 40, weight: 0.3 },
      { name: '费率', score: -60, weight: 0.2 }, { name: '盘口', score: null, weight: 0.1 }
    ]);
    assert.strictEqual(d.score, Math.round((80 * .5 + 40 * .3 - 60 * .2) / 1.0));
    const contribSum = d.factors.reduce((s, f) => s + (f.contribution || 0), 0);
    assert.ok(Math.abs(contribSum - d.score) < 1.5);
    assert.strictEqual(d.drivers[0].name, '共识');
    assert.strictEqual(d.counterDrivers[0].name, '费率');
    assert.strictEqual(d.coverage, 1);
    assert.strictEqual(Intel.scoreFromFactors([{ name: 'x', score: null, weight: 1 }]).score, null);
  });

  await ok('异常检测分级：大额/持仓突变/费率极端/背离', () => {
    const klines = Array.from({ length: 30 }, (_, i) => ({ t: now + i * 3600e3, o: 100, h: 101, l: 99, c: 100 + i * 0.2, v: 1 }));
    const list = Intel.detectAnomaliesFromInputs({
      symbol: 'BTC',
      fields: { volume24hUsd: 1e9, oiChange1hPct: 9, fundingAnnualizedPct: 200, cvdDeltaRatio6h: -0.2, fearGreed: 90 },
      largeTrades: [{ side: 'buy', sizeUsd: 6000000, price: 100, source: 'test' }],
      klines,
      positionChanges: [{ address: ADDR, coin: 'BTC', beforeUsd: 100000, afterUsd: 2000000 }]
    });
    const types = list.map(x => x.type);
    ['large_trade', 'position_mutation', 'oi_surge', 'funding_extreme', 'price_flow_divergence'].forEach(t =>
      assert.ok(types.includes(t), t));
    assert.strictEqual(list[0].level, 'critical');
    assert.ok(list.every(x => x.severityScore >= 0 && x.severityScore <= 100 && x.category));
  });

  await ok('市场状态识别', () => {
    const up = Array.from({ length: 80 }, (_, i) => { const c = 100 * Math.pow(1.01, i); return { t: i, o: c, h: c * 1.001, l: c * 0.999, c, v: 1 }; });
    const r = Intel.marketRegimeFromData({ symbol: 'BTC', klines: up, ticker: { price: up[79].c, change24hPct: 5 }, fearGreed: { value: 85, labelZh: '极度贪婪' } });
    assert.strictEqual(r.regime, 'trend_up');
    assert.ok(r.tags.includes('极端贪婪'));
    assert.strictEqual(Intel.marketRegimeFromData({ symbol: 'BTC' }).error, '暂不可用');
  });

  await ok('中文简报生成', () => {
    const b = Intel.briefingFromData({
      symbols: ['BTC'],
      tickers: [{ symbol: 'BTC', price: 100000, change24hPct: 2, volume24hUsd: 1e9, openInterestUsd: 5e8 }],
      fearGreed: { value: 30, labelZh: '恐惧' },
      items: [{ symbol: 'BTC', signal: { direction: '偏多', score: 40, confidence: 70, reason: '共识偏多', riskLevel: '中', levels: { support: 95000, resistance: 105000 } }, anomalies: [] }],
      events: [{ level: 'warning', textZh: '头部地址 开仓 BTC $50万' }]
    });
    assert.ok(b.text.includes('发生了什么') && b.text.includes('谁在动') && b.text.includes('非投资建议'));
    assert.ok(b.sections.who.includes('大户异动'));
  });

  await ok('信号复盘命中率与分桶', () => {
    const t0 = now - 10 * 3600e3;
    const history = [
      { id: '1', time: t0, symbol: 'BTC', direction: '偏多', score: 50, price: 100 },
      { id: '2', time: t0, symbol: 'BTC', direction: '偏空', score: -50, price: 100 },
      { id: '3', time: now - 3600e3, symbol: 'BTC', direction: '偏多', score: 20, price: 110 }
    ];
    const klines = { BTC: [{ t: t0 + 4 * 3600e3, c: 105 }, { t: now, c: 110 }] };
    const r = Intel.reviewFromHistory(history, klines, { horizonHours: 4, now });
    assert.strictEqual(r.matured, 2); assert.strictEqual(r.hits, 1); assert.strictEqual(r.hitRate, 0.5);
    assert.strictEqual(r.byDirection['偏多'].hitRate, 1);
    assert.strictEqual(r.byScoreBucket['强信号|score|≥40'].total, 2);
    assert.strictEqual(r.pending, 1);
  });

  await ok('指令解析：关注/取关/监控/排行榜/提醒/周期', () => {
    assert.strictEqual(Intel.parseCommand('关注 ' + ADDR + ' 备注 大户一', {}).action.type, 'watch');
    assert.strictEqual(Intel.parseCommand('取消关注 ' + ADDR, {}).action.type, 'unwatch');
    assert.strictEqual(Intel.parseCommand('开始监控异动', {}).action.type, 'startMovementStream');
    assert.strictEqual(Intel.parseCommand('停止监控', {}).action.type, 'stopMovementStream');
    assert.strictEqual(Intel.parseCommand('打开胜率排行榜', {}).action.params.sortBy, 'winRate');
    const alert = Intel.parseCommand('提醒我 BTC 跌破 9万', {});
    assert.strictEqual(alert.action.params.price, 90000);
    assert.strictEqual(Intel.parseCommand('切换到4小时周期', {}).action.params.interval, '4h');
    assert.strictEqual(Intel.parseSymbol('以太坊怎么样', {}), 'ETH');
  });

  await ok('Amani 问答（mock DataAPI）：资金流/关注列表/未知问题不编造', async () => {
    global.DataAPI = {
      canonicalSymbol: s => String(s || '').toUpperCase(),
      getFundFlow: () => Promise.resolve({
        symbol: 'BTC', source: 'mock', series: [
          { time: now - 3600e3, buyUsd: 300000, sellUsd: 100000 },
          { time: now, buyUsd: 50000, sellUsd: 20000 }
        ], largeNetUsd: 100000
      }),
      getTickers: () => Promise.resolve([{ symbol: 'BTC', price: 100000, change24hPct: 1, volume24hUsd: 1e9, openInterestUsd: 1e8, fundingAnnualizedPct: 10 }])
    };
    const fl = await Intel.answerQuery('BTC 资金流净流入如何', {});
    assert.strictEqual(fl.intent, 'fund_flow'); assert.ok(fl.reply.includes('净流入'));
    const wl = await Intel.answerQuery('我的关注列表', {});
    assert.strictEqual(wl.intent, 'watchlist');
    const unknown = await Intel.answerQuery('帮我预测明天彩票', {});
    assert.strictEqual(unknown.intent, 'unknown');
    const chat = await Smart.agent.chat('开始监控异动', {});
    assert.strictEqual(chat.action.type, 'startMovementStream');
    assert.strictEqual(chat.mode, 'rule-engine');
    delete global.DataAPI;
  });

  await ok('分类分层：巨鲸/聪明钱/疑似做市', async () => {
    const whale = await Smart.classifyAddress({ accountValue: 3000000, pnlMonth: 0, roiMonth: 0, fills: [] });
    assert.ok(whale.labels.includes('巨鲸'));
    const mmFills = Array.from({ length: 400 }, (_, i) => ({
      time: now - i * 30000, coin: 'BTC', side: i % 2 ? 'sell' : 'buy', px: 100, sz: 1, usd: 100,
      dir: i % 5 ? 'Open Long' : 'Long > Short', closedPnl: i % 2 ? 0.5 : -0.4
    }));
    const mm = await Smart.classifyAddress({ accountValue: 500000, fills: mmFills });
    assert.strictEqual(mm.marketMakerSuspect, true);
    assert.strictEqual(mm.isNoise, true);
  });

  console.log('\n全部通过：' + passed + ' 组');
}
main().catch(e => { console.error('✗', e); process.exit(1); });
