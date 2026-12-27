#!/usr/bin/env node
'use strict';
const assert = require('assert');
const M = require('../js/v324.js');
let n = 0; const ok = (c, m) => { assert(c, m); n++; console.log('ok -', m); };
const NOW = 1798300000000;

ok(M.version === '3.25', 'version 3.25');

/* 1 可信度条 */
const good = M.credibilityBar({ source: 'Binance', updatedAt: NOW - 5000, sampleSize: 200, latencyMs: 120, now: NOW });
ok(good.score >= 90 && good.level === 'high' && good.missing.length === 0, 'credibility high full data');
const unknown = M.credibilityBar({});
ok(unknown.score === null && unknown.level === 'unknown' && unknown.missing.length === 4, 'credibility no data = unknown null');
const degraded = M.credibilityBar({ source: 'Binance', updatedAt: NOW, sampleSize: 500, latencyMs: 50, degraded: 'cache', now: NOW });
ok(degraded.score <= 69 && degraded.degradedLabel === '缓存数据', 'degraded capped, not high');
const stale = M.credibilityBar({ source: 'CoinDesk', updatedAt: NOW - 20 * 60000, now: NOW });
ok(stale.score < good.score && stale.missing.includes('样本') && stale.missing.includes('延迟'), 'stale+missing penalized & listed');
const multi = M.credibilityBar({ sources: ['Binance', 'OKX'], updatedAt: NOW, sampleSize: 50, latencyMs: 200, now: NOW });
ok(multi.segments[0].score > 92, 'multi-source bonus');
ok(M.credibilityBar({ source: '某不知名源', updatedAt: NOW, now: NOW }).segments[0].detail.includes('未评级'), 'unrated source labeled');

/* 2 成绩单 */
const trades = [
  { pnl: 30, direction: 'long', symbol: 'BTC' }, { pnl: -10, direction: 'long', symbol: 'BTC' },
  { pnl: 20, direction: 'short', symbol: 'ETH' }, { pnl: -5, direction: 'short', symbol: 'ETH' },
  { status: 'invalidated', direction: 'long', symbol: 'SOL' },
  { status: 'open', direction: 'long', symbol: 'SOL' },
  { status: 'expired', symbol: 'XRP' }
];
const sc = M.signalScorecard(trades);
ok(sc.wins === 2 && sc.losses === 2 && sc.winRate === 50, 'scorecard winrate excludes invalidated/open');
ok(sc.invalidated === 1 && sc.open === 1 && sc.expired === 1 && sc.invalidationRate === 16.67, 'invalidated counted separately');
ok(sc.profitFactor === 3.33 && sc.avgWin === 25 && sc.avgLoss === -7.5 && sc.totalPnl === 35, 'profit factor / avg win-loss');
ok(sc.maxDrawdown === 10, 'max drawdown from pnl curve');
ok(sc.byDirection.long.winRate === 50 && sc.bySymbol.BTC.total === 2, 'by direction/symbol');
ok(sc.sampleEnough === false && sc.label.includes('样本不足'), 'small sample labeled');
const noLoss = M.signalScorecard([{ pnl: 5 }, { pnl: 3 }]);
ok(noLoss.profitFactor === null && noLoss.profitFactorLabel.includes('无亏损'), 'no-loss PF null not Infinity');
ok(M.signalScorecard([]).winRate === null && M.signalScorecard([]).label.includes('暂无'), 'empty scorecard unknown');
const big = M.signalScorecard(Array.from({ length: 33 }, (_, i) => ({ pnl: i < 4 ? 30 : -2 })));
ok(big.winRate === 12.12 && big.sampleEnough === true, '33-trade 12.1% style sample enough');

/* 3 全市场表 */
const mkt = M.marketTable([
  { symbol: 'BTCUSDT', price: 97000, change24h: 2, volume24h: 5e9, fundingRate: 0.0001, openInterestUsd: 2e10, oiChangePct: 3, longLiquidationUsd: 8e6, shortLiquidationUsd: 2e6 },
  { symbol: 'ETH', price: 3400, change24h: -4, volume24h: 2e9, fundingRatePct: -0.12, openInterestUsd: 8e9, oiChangePct: 25, liquidation24hUsd: 5e7 },
  { symbol: 'DOGE', price: 0.3, change24h: 15, volume24h: 1e9 }
], { sortBy: 'liquidation' });
ok(mkt.rows[0].symbol === 'ETH' && mkt.rows[2].symbol === 'DOGE', 'sort by liquidation, null sinks last');
ok(mkt.rows[1].symbol === 'BTC' && mkt.rows[1].fundingRatePct === 0.01, 'funding fraction -> pct, USDT suffix stripped');
ok(mkt.rows[1].liquidationUsd === 1e7 && mkt.rows[1].liqLongSharePct === 80, 'liquidation summed from long/short');
ok(mkt.rows[2].fundingRatePct === null && mkt.rows[2].crowdingScore === null, 'missing fields stay null');
ok(mkt.summary.coverage.funding.known === 2 && mkt.summary.totalLiquidationUsd === 6e7, 'summary coverage + totals known-only');
ok(mkt.summary.topCrowded[0] === 'ETH', 'crowding top');
const byFunding = M.marketTable(mkt.rows.concat([{ symbol: 'XRP', fundingRatePct: 0.05 }]), { sortBy: 'fundingAbs', dir: 'asc' });
ok(byFunding.rows[byFunding.rows.length - 1].fundingRatePct === null, 'null last even ascending');
ok(M.marketTable([], {}).summary.medianFundingPct === null, 'empty market median unknown');

/* 4 聪明钱证据卡 */
const sm = M.smartMoneyEvidence({ symbol: 'BTC', source: '链上', updatedAt: NOW, now: NOW, wallets: [
  { address: '0xa', label: '巨鲸A', side: 'buy', amountUsd: 5e6, winRate: 70 },
  { address: '0xb', side: 'buy', amountUsd: 3e6, winRate: 60 },
  { address: '0xc', side: 'sell', amountUsd: 1e6, winRate: 55 },
  { address: '0xd', side: 'buy', amountUsd: 2e6 }
] });
ok(sm.verdict === '聪明钱偏多' && sm.direction === 'long' && sm.score > 50, 'smart money bullish verdict');
ok(sm.stats.netUsd === 9e6 && sm.evidence.some(e => e.includes('净额')), 'net flow evidence with real numbers');
ok(sm.counterEvidence.length === 1, 'counter evidence present');
const smFew = M.smartMoneyEvidence({ wallets: [{ side: 'buy', amountUsd: 1e6 }] });
ok(smFew.sampleEnough === false && smFew.direction === null && smFew.verdict.includes('样本不足'), 'few wallets no strong verdict');
const smNone = M.smartMoneyEvidence({ wallets: [] });
ok(smNone.score === null && smNone.verdict.includes('暂无'), 'no wallets unknown');
const smNoAmt = M.smartMoneyEvidence({ wallets: [{ side: '买入' }, { side: '买入' }, { side: '卖出' }] });
ok(smNoAmt.stats.netUsd === null && smNoAmt.missing.includes('金额'), 'amount missing labeled, net null');

/* 5 代币安全分 */
const safe = M.tokenSafety({ symbol: 'ABC', isHoneypot: false, buyTaxPct: 1, sellTaxPct: 1, canMint: false,
  canFreeze: false, lpLockedPct: 90, top10HolderPct: 20 });
ok(safe.score >= 85 && safe.grade === 'A' && safe.coveragePct === 100, 'safe token A');
const rug = M.tokenSafety({ isHoneypot: true, sellTaxPct: 40, canMint: true, canFreeze: true, lpLockedPct: 5, top10HolderPct: 80 });
ok(rug.score < 40 && rug.redFlags.length >= 4, 'rug token red flags');
const noData = M.tokenSafety({});
ok(noData.score === null && noData.grade === '未知' && noData.unknowns.length === 6, 'no data = unknown, not safe');
const partial = M.tokenSafety({ isHoneypot: false, buyTax: 0.02, sellTax: 0.02 });
ok(partial.coveragePct === 40 && partial.grade === 'C' && partial.unknowns.includes('LP 锁定/销毁'),
  'partial data grade capped, unknowns listed, tax fraction parsed');

/* 6 叙事热度 */
const news = [
  { title: 'AI agent 代币暴涨，人工智能叙事升温', source: 'CoinDesk', time: NOW - 3600000 },
  { title: 'BlackRock ETF 增持比特币', source: 'Cointelegraph', time: NOW - 7200000 },
  { title: 'AI 大模型公司发布新品', source: 'CoinDesk', time: NOW - 30 * 3600000 },
  { title: 'Meme 土狗季再临', source: '公开社媒', time: NOW - 3600000 },
  { title: '某交易所上线新合约', source: '交易所公告', time: NOW - 3600000 }
];
const heat = M.narrativeHeat(news, { now: NOW });
ok(heat.rows[0].name === 'AI' && heat.rows[0].count === 2 && heat.rows[0].heat === null, 'narrative count + heat');
ok(heat.sampleSize === 5 && heat.label.includes('样本 5 条') && heat.sampleEnough === false, 'sample size labeled');
const aiRow = heat.rows.find(r => r.name === 'AI');
ok(aiRow.recentCount === 1 && aiRow.prevCount === 1 && aiRow.momentumPct === 0, 'momentum recent vs prev window');
ok(M.narrativeHeat([], { now: NOW }).label.includes('未知'), 'empty news unknown');
ok(M.narrativeHeat([{ title: 'AI 热潮' }], { now: NOW }).rows[0].momentumPct === null, 'no timestamp momentum null');

/* 7 K线回放 */
const candles = Array.from({ length: 10 }, (_, i) => ({
  time: NOW + i * 3600000, open: 100 + i, high: 102 + i, low: 99 + i, close: 101 + i, volume: 1000 }));
const rp = M.createReplay(candles);
ok(rp.state().index === 0 && rp.visible().length === 1, 'replay starts at first bar, no future leak');
rp.next(); rp.next();
ok(rp.state().index === 2 && rp.current().close === 103 && rp.visible().length === 3, 'next advances one bar');
rp.prev(); ok(rp.state().index === 1, 'prev goes back');
rp.decide('long', '突破'); // index1 close=102, next close=103 -> win
ok(rp.decisions().length === 1 && rp.decisions()[0].price === 102, 'decision recorded at current close');
ok(rp.decide('moon') === null, 'invalid action rejected');
rp.play(); ok(rp.state().playing === true, 'play state');
rp.tick(); ok(rp.state().index === 2, 'tick advances while playing');
rp.pause(); rp.tick(); ok(rp.state().index === 2, 'tick no-op while paused');
rp.setSpeed(4); ok(rp.state().speed === 4, 'speed set');
rp.seek(999); ok(rp.state().atEnd === true && rp.state().index === 9, 'seek clamps to end');
rp.play(); ok(rp.state().playing === false, 'cannot play at end');
rp.decide('short'); // last bar: no next -> pending
const ds = rp.decisionSummary();
ok(ds.winRate === 100 && ds.decisions[1].status === 'pending', 'decision summary pending at end');
rp.reset(); ok(rp.state().index === 0 && rp.decisions().length === 0, 'reset clears');
ok(M.createReplay([]).state().current === null, 'empty replay graceful');
const orig = JSON.stringify(candles); M.createReplay(candles.slice().reverse());
ok(JSON.stringify(candles) === orig, 'input candles not mutated');

/* 8 首页三块 */
const home = M.homeSections({
  tickers: [
    { symbol: 'BTC', price: 97000, change24h: 3, volume24h: 5e9, aiScore: 88, direction: 'long', volumeRatio: 1.8, riskScore: 30, fundingRatePct: 0.01 },
    { symbol: 'ETH', price: 3400, change24h: -12, volume24h: 2e9, aiScore: 40, riskScore: 75, fundingRatePct: 0.15, liquidationUsd: 3e7 },
    { symbol: 'SOL', price: 200, change24h: 9, volume24h: 8e8, volumeRatio: 3 },
    { symbol: 'DOGE', price: 0.3, change24h: 1, volume24h: 5e8, aiScore: 50 }
  ],
  watchlist: ['ETH', 'SOL', 'PEPE']
});
ok(home.opportunities[0].symbol === 'BTC' && home.opportunities[0].reasons.some(r => r.includes('AI强度 88')), 'opportunity ranked with reasons');
ok(home.opportunities.some(o => o.symbol === 'SOL' && o.score === null && o.rankBasis === 'anomaly'),
  'no aiScore -> score null, anomaly basis labeled');
ok(!home.opportunities.some(o => o.symbol === 'DOGE'), 'weak coin filtered from opportunities');
ok(home.watchlistMoves[0].symbol === 'ETH' || home.watchlistMoves[0].isAnomaly, 'watchlist anomaly first');
ok(home.meta.missingWatchlist.includes('PEPE'), 'missing watchlist symbol labeled, not fabricated');
ok(home.risks[0].symbol === 'ETH' && home.risks[0].reasons.length >= 3, 'risk block severity + reasons');
ok(M.homeSections({ tickers: [], watchlist: [] }).meta.label.includes('暂无'), 'empty home labeled');

/* 浏览器全局挂载（模拟 window） */
const fs = require('fs'), vm = require('vm');
const sandbox = { window: {}, console };
vm.runInNewContext(fs.readFileSync(require('path').join(__dirname, '..', 'js', 'v324.js'), 'utf8'), sandbox);
ok(sandbox.window.CRV324 && sandbox.window.CRV324.version === '3.25', 'browser global CRV324 mounted');

console.log('v324 tests passed:', n);
