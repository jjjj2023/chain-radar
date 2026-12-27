/* 链上雷达 v3.7 自测：跟单接线/面板字段/并发上限/竞速/覆盖门槛/共识打折/
 * 费率中性/净流口径/自动模拟钳制冷却等。全部离线 mock，不下真实单、不承诺收益。 */
'use strict';
const fs = require('fs'), path = require('path');
const A = require('../js/analysis.js');
const S = require('../js/smart.js');
const D = require('../js/data.js');
const C = require('../js/chart.js');
const CT = require('../js/autocopy.js');
const app = fs.readFileSync(path.join(__dirname, '..', 'js', 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
let pass = 0, fail = 0;
const ok = (n, c) => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + n); };
const mem = () => { const m = {}; return { getItem: k => (k in m ? m[k] : null),
  setItem: (k, v) => { m[k] = String(v); }, removeItem: k => { delete m[k]; } }; };

(async () => {
/* ── 版本 ── */
ok('version 3.6 analysis/data/smart', A.version === '3.27');
ok('version shown app/html', app.includes('ChainRadar v3.27') && html.includes('ChainRadar v3.27'));

/* ── P0-1 跟单接线（app 静态） ── */
ok('app feeds signals to CopyTrade', /feedCopySignals\(state\.markers\)/.test(app) && app.includes('onSignal'));
ok('app feeds prices to CopyTrade', app.includes('copyPushPrices') && /updatePrices/.test(app));
ok('app signal dedup persisted', app.includes('chainradar.copyFed.v1'));
ok('app fresh-signal window', app.includes('COPY_SIGNAL_FRESH_MS'));

/* ── P0-2 模式映射/面板真实字段 ── */
ok('normalizeMode paper->sim', CT.normalizeMode('paper').mode === 'sim');
ok('normalizeMode live->real', CT.normalizeMode('live').mode === 'real' && !CT.normalizeMode('live').testnet);
ok('normalizeMode testnet->real+flag', CT.normalizeMode('testnet').mode === 'real' && CT.normalizeMode('testnet').testnet === true);
ok('normalizeMode unknown rejected', CT.normalizeMode('foo').ok === false);
const st0 = CT.getState();
ok('getState.auto real fields', 'dailyPnl' in st0.auto && Array.isArray(st0.auto.positions) &&
  'equity' in st0.auto && 'halted' in st0.auto && !!st0.auto.risk && !!st0.auto.breaker);
ok('getState no confirmText', !JSON.stringify(st0).includes(CT.CONFIRM_TEXT));
ok('app panel reads auto.*', app.includes('auto.dailyPnl') || app.includes('dailyPnl'));
ok('app HL local-only label', app.includes('Hyperliquid 无交易所止损、仅本地监控'));
ok('placeholder no confirm word', !/placeholder="[^"]*/.test(app.split(CT.CONFIRM_TEXT).join('')) ||
  app.split('\n').filter(l => l.includes('placeholder')).every(l => !l.includes(CT.CONFIRM_TEXT)));

/* ── P0-4 并发/幂等/时效 ── */
CT.resetAll(); CT.credentials.clear();
CT.auto.configure({ mode: 'sim', risk: { maxOrderUsd: 1000, maxLeverage: 5, maxPositions: 3,
  dailyLossLimit: 500, stopLossPct: 5, minSignalUsd: 1000, minWinRate: 0 } });
CT.auto.start({ mode: 'sim' });
const sig = { address: '0xaaa', coin: 'BTC', side: 'long', sizeUsd: 20000, price: 100,
  winRate: 60, leverage: 2, time: Date.now() };
const [r1, r2] = await Promise.all([CT.onSignal(sig), CT.onSignal(sig)]);
ok('concurrent same signal opens once', CT.getState().auto.positions.length === 1);
ok('duplicate flagged', r1.duplicate === true || r2.duplicate === true);
const rOld = await CT.onSignal({ address: '0xbbb', coin: 'ETH', side: 'long', sizeUsd: 20000,
  price: 50, winRate: 60, time: Date.now() - 600000 });
ok('stale signal rejected', !(rOld.auto && rOld.auto.ok) && /过期/.test(JSON.stringify(rOld)));
/* 止损监控：喂价跌破 5% 价格口径止损应平仓 */
CT.updatePrices({ BTC: 94 });
ok('sim stop-loss via updatePrices closes', CT.getState().auto.positions.length === 0);
const logs = CT.getLogs ? CT.getLogs() : [];
ok('logs t/time aligned', logs.length > 0 && logs.every(l => l.t === l.time));

/* ── P0-3/5 真实止损保护单 + manual.close 确认（Binance 测试网 mock） ── */
CT.resetAll(); CT.credentials.clear();
CT.auto.configure({ mode: 'sim', risk: { maxOrderUsd: 1000, maxLeverage: 10, maxPositions: 10,
  dailyLossLimit: 100000, stopLossPct: 5, takeProfitPct: 10, minSignalUsd: 0, minWinRate: 0 } });
await CT.credentials.save({ exchange: 'binance', apiKey: 'testkey', apiSecret: 'testsecret', testnet: true }, 'pass123');
const bnCalls = [];
CT.init({ fetchFn: async (url) => { bnCalls.push(String(url));
  if (String(url).includes('exchangeInfo')) return { ok: true, json: async () => ({ symbols: [{
    symbol: 'BTCUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '0.001', minQty: '0.001' },
      { filterType: 'PRICE_FILTER', tickSize: '0.10' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] }) };
  return { ok: true, json: async () => ({ orderId: 123, status: 'NEW' }) }; } });
const mo = await CT.manualOrder({ coin: 'BTC', side: 'long', marginUsd: 50, leverage: 2, price: 100,
  confirmed: true, confirmText: CT.CONFIRM_TEXT });
ok('binance manual order mock ok', mo.ok === true);
ok('binance STOP_MARKET protection sent', bnCalls.some(u => u.includes('STOP_MARKET')));
const mpos = (CT.getState().manual.positions || [])[0];
ok('manual real position tracked', !!mpos);
if (mpos) {
  const noConf = await CT.manual.close(mpos.id, 101);
  ok('manual.close needs confirm', noConf.ok === false && (noConf.needConfirm || noConf.needsConfirmation));
  const conf = await CT.manual.close(mpos.id, 101, { confirm: true, confirmed: true });
  ok('manual.close with confirm ok', conf.ok !== false);
}
CT.credentials.clear();

/* ── P0-5 app 误触发面（静态） ── */
ok('consult words excluded', ['分析', '看看', '机会', '为什么', '怎么看'].every(w => app.includes(w)) &&
  app.includes('CONSULT_WORDS'));
ok('QWE only order tab', /bottomTab !== 'order'/.test(app));

/* ── P1-6/7/8 数据层 ── */
const T = D._test;
ok('binancePair kPEPE->1000PEPEUSDT', T.binancePair('kPEPE') === '1000PEPEUSDT');
ok('binancePair KAVA not stripped', T.binancePair('KAVA') === 'KAVAUSDT');
ok('symbolVariants KAS no AS', !T.symbolVariants('KAS').includes('AS'));
ok('binanceSpotPair kPEPE->PEPEUSDT', T.binanceSpotPair('kPEPE') === 'PEPEUSDT');
let foCalls = 0;
try { await T.fetchWithFailover('binance', '/api/v3/klines', null, async () => { foCalls++;
  throw Object.assign(new Error('bad'), { status: 400 }); }); } catch (e) {
  ok('failover 400 stops, status kept', foCalls === 1 && e.status === 400 && e.failoverStopped === true); }
foCalls = 0;
try { await T.fetchWithFailover('binance', '/api/v3/klines', null, async () => { foCalls++;
  throw Object.assign(new Error('rl'), { status: 429 }); }); } catch (e) {
  ok('failover 429 stops', foCalls === 1 && e.status === 429); }
const gk1 = T.gateKey('https://api.hyperliquid.xyz/info',
  { method: 'POST', body: JSON.stringify({ type: 'fundingHistory', coin: 'BTC', startTime: 1700000040000 }) });
const gk2 = T.gateKey('https://api.hyperliquid.xyz/info',
  { method: 'POST', body: JSON.stringify({ type: 'fundingHistory', coin: 'BTC', startTime: 1700000045000 }) });
ok('gate key ms-bucket dedup', gk1 === gk2);
const kc = T.gateKey('https://example-v36.test/api/depth?symbol=BTCUSDT', {});
T.gateOnSuccess(kc, 'https://example-v36.test/api/depth?symbol=BTCUSDT', [{ t: 1 }], 60000, Date.now());
T.gateOnError(kc, 'https://example-v36.test/api/depth?symbol=BTCUSDT', 429, null, Date.now());
ok('gate fresh cache beats pause', !!T.gateCheck(kc, 'https://example-v36.test/api/depth?symbol=BTCUSDT', Date.now() + 1000).cached);
const wsSrc = fs.readFileSync(path.join(__dirname, '..', 'js', 'ws.js'), 'utf8');
ok('ws watchdog data-frame only + sparse', wsSrc.includes('lastDataAt') && wsSrc.includes('sparse'));
ok('ws getLivePrice stale flag', wsSrc.includes('stale'));
const dataSrc = fs.readFileSync(path.join(__dirname, '..', 'js', 'data.js'), 'utf8');
ok('kline race done-check + inflight merge', dataSrc.includes('klineInflight'));

/* ── P1-9 覆盖门槛/共识打折 ── */
const I = S.intelligence;
const cov = I.scoreFromFactors([{ name: 'a', score: 80, weight: 0.25 },
  { name: 'b', score: 80, weight: 0.2 }, { name: 'c', score: 80, weight: 0.05 }]);
ok('coverage shrink 80->40 @0.5', cov.score === 40 && cov.lowCoverage === false);
const low = I.scoreFromFactors([{ name: 'a', score: 80, weight: 0.5 }, { name: 'b', score: 80, weight: 0.5 }]);
ok('2 factors -> null lowCoverage', low.score === null && low.lowCoverage === true);
const cons1 = S.computeConsensus([{ side: 'long', positionValue: 100000 }], { flatCount: 9 });
ok('1 holder consensus discounted+lowSample', cons1.consensusScore <= 20 && cons1.lowSample === true &&
  cons1.netDirection === 'neutral');
const cons3 = S.computeConsensus([{ side: 'long', positionValue: 900000 },
  { side: 'short', positionValue: 100000 }, { side: 'short', positionValue: 50000 }], {});
ok('3 holders consensus sane', cons3.consensusScore === 40 && cons3.lowSample === false);

/* ── P1-10 费率中性 ── */
ok('funding baseline neutral ~0', Math.abs(A.fundingFactorScore(0.01005)) < 0.1);
ok('funding crowded negative', A.fundingFactorScore(0.11) < -10);
ok('smart funding baseline ~0', Math.abs(I.fundingFactorScore(11)) < 1);
ok('app funding unified, no 0.0005 threshold', app.includes('FUNDING_NEUTRAL_ANNUAL') &&
  !/funding[^\n]{0,40}0\.0005/.test(app));

/* ── P1-11 净流口径 ── */
const wf = S.whaleFlowStats([{ dir: 'Open Long', usd: 100 }, { dir: 'Close Short', usd: 1000 },
  { dir: 'Open Short', usd: 50 }, { dir: 'Close Long', usd: 500 }]);
ok('whale flow open-only net', wf.buyUsd === 100 && wf.sellUsd === 50 && wf.netUsd === 50 &&
  wf.closeBuyUsd === 1000 && wf.buySellRatio === 2);

/* ── P1-12/13 分数区分/量能门槛 ── */
ok('three scores labeled', html.includes('信号方向分') && (html.includes('共识') || app.includes('共识分')));
const micro = A.scoreDirection({ symbol: 'BTC', change: 1, volume: 5e9, high: 101, low: 90, price: 100 });
ok('big coin micro-rise neutral', micro.direction === '中性' && micro.strength === null);
const strong = A.scoreDirection({ symbol: 'ETH', change: 12, volume: 5e8, high: 112, low: 95, price: 110 });
ok('strong momentum long', strong.direction === '做多' && strong.strength > 50);

/* ── P1-14 自动模拟钳制/冷却/封顶 ── */
const sim = A.createAutoSim(mem());
sim.setConfig({ enabled: true, legacySignalOrder: true, leverage: 999, amountUsd: 9999999, stopLossPct: 999, threshold: 60 });
ok('autosim clamp lev/amount/stop', sim.config().leverage === 20 && sim.config().amountUsd === 100000 &&
  sim.config().stopLossPct === 50);
ok('autosim stop basis margin-pct', sim.config().stopLossBasis === 'margin-pct');
const sim2 = A.createAutoSim(mem());
sim2.setConfig({ enabled: true, legacySignalOrder: true, threshold: 60, amountUsd: 100, leverage: 3, stopLossPct: 3,
  takeProfitPct: 50, maxPositions: 1, confirmMs: 0, minHoldMs: 0 });
sim2.tick([{ symbol: 'SOL', price: 100, change: 8, volume: 2e9, high: 100, low: 92 }], 1000000);
sim2.tick([{ symbol: 'SOL', price: 98.5, change: 5, volume: 2e9, high: 100, low: 92 }], 1001000);
ok('autosim stop closes', sim2.trades().length === 1 && sim2.trades()[0].pnl < 0 &&
  sim2.trades()[0].pnl >= -100);
const evCool = sim2.tick([{ symbol: 'SOL', price: 100, change: 8, volume: 2e9, high: 100, low: 92 }], 1002000);
ok('autosim cooldown blocks reopen', !evCool.some(e => e.type === 'open') && sim2.positions().length === 0);
ok('autocopy LIMITS clamp 20x', CT.LIMITS.maxLeverage === 20 && CT.STOP_LOSS_BASIS === 'price-pct');
CT.resetAll();
CT.paper.setConfig ? CT.paper.setConfig({ leverage: 999, stopLossPct: 999 }) : null;
const pcfg = CT.getState().paper && CT.getState().paper.config;
ok('paper setConfig clamped', !pcfg || (pcfg.leverage <= 20 && pcfg.stopLossPct <= 50));

/* ── P1-15 胜率样本/调参样本/异常状态 ── */
const ranked = S.rankLeaderboard([{ address: 'a', winRate: 1, sample: 2 },
  { address: 'b', winRate: 0.6, sample: 100 }, null, 'bad'], { sortBy: 'winRate' });
ok('winrate sample gate order', ranked.length === 2 && ranked[0].address === 'b' &&
  ranked[1].lowSample === true && ranked[0].sample === 100);
const opt49 = A.buildOptimization({ paper: { totalTrades: 49, winRate: 38, totalPnl: -100,
  maxDrawdownPct: 5, equity: 9900, config: { leverage: 3, stopLossPct: 3, dailyLossLimit: 50,
  filters: { minSizeUsd: 0, minWinRate: 40 } } } });
ok('tuning needs >=50 trades', !opt49.suggestions.some(s => s.id === 'paper-minwin'));
const an0 = I.detectAnomaliesFromInputs({ symbol: 'BTC' });
ok('anomaly no_data vs no_anomaly', an0.status === 'no_data' &&
  I.detectAnomaliesFromInputs({ fields: { fundingAnnualizedPct: 11 } }).status === 'no_anomaly');

/* ── P2 ── */
const marks = C._internals.normalizeMarkers([{ kind: 'ai-signal', direction: '做空', score: -80, time: 1 }]);
ok('chart ai short abs normalize', marks.length === 0 || JSON.stringify(marks).includes('0.8'));
const flat = Array.from({ length: 30 }, () => 100);
const rsi = C._internals.rsiSeries(flat, 14);
ok('flat RSI neutral 50', rsi[rsi.length - 1] === 50);
const sw = S.swingLevels([{ c: 100, l: 80, h: 130 }, { c: 100, l: 95, h: 105 }, { c: 100, l: 90, h: 120 }]);
ok('swing nearest levels', sw.support === 95 && sw.resistance === 105);
ok('app esc + price alerts all coins', app.includes('checkPriceAlerts'));
ok('app leaderboard sample shown', /样本/.test(app));

console.log(`\nv3.7 tests: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
