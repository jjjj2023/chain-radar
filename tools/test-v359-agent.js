// v3.59 第一组行为测试：Amani 币种识别/串币/问句周期/资金费口径/猎杀榜
// app.js 是 IIFE 无导出，按函数边界抽源码真调用（stub 只补外部依赖）。
const fs = require('fs'), assert = require('assert');
const app = fs.readFileSync('js/app.js', 'utf8');
const CRAnalysis = require('../js/analysis.js');
let n = 0;
function ok(name, cond) { assert.ok(cond, name); n++; console.log('ok -', name); }
function eq(name, a, b) { assert.deepStrictEqual(a, b, name + ' got ' + JSON.stringify(a)); n++; console.log('ok -', name); }
function slice(start, end) {
  const i = app.indexOf(start); assert.ok(i >= 0, 'missing ' + start);
  const j = app.indexOf(end, i); assert.ok(j > i, 'missing end ' + end);
  return app.slice(i, j);
}
function build(params, prelude, code, ret) {
  return new Function(...params, prelude + code + '\nreturn ' + ret + ';');
}
const num = v => (v == null || v === '' ? null : (isFinite(Number(v)) ? Number(v) : null));
const pick = (o, ks) => { if (!o) return null; for (const k of ks) if (o[k] != null) return o[k]; return null; };
const PERIODS = ['1m', '3m', '5m', '15m', '30m', '1h', '4h', '1d'];

/* ── 1. 币种识别 ── */
ok('analysis COIN_ALIASES 含 ETC 以太坊经典',
  CRAnalysis.COIN_ALIASES.ETC && CRAnalysis.COIN_ALIASES.ETC.includes('以太坊经典'));
const state1 = { symbol: 'BTC', period: '15m', watchlist: [],
  tickers: { BTC: {}, ETH: {}, PEPE: {}, SOL: {}, OP: {} } };
const agentFns = build(
  ['state', 'window', 'PERIODS', 'fundingInfo'],
  '',
  slice('function agentExplicitSymbols(q) {', 'function huntContextText(hz) {'),
  '{ agentExplicitSymbols, agentExplicitSymbol, agentMultiNote, agentParsePeriod, agentFundingAnswer }'
)(state1, { CRAnalysis }, PERIODS, () => null);
const syms = agentFns.agentExplicitSymbols;
eq('比特币现金->BCH 不被比特币抢', syms('比特币现金怎么样'), ['BCH']);
eq('以太坊经典->ETC 不被以太坊抢', syms('以太坊经典能不能做空'), ['ETC']);
eq('1000PEPE 保留数字前缀', syms('1000PEPE能不能做空'), ['1000PEPE']);
eq('bitcoin 全称识别', syms('bitcoin怎么样'), ['BTC']);
eq('ethereum 全称识别', syms('ethereum怎么样'), ['ETH']);
eq('solana 全称识别', syms('solana怎么样'), ['SOL']);
eq('bitebi 拼音识别', syms('bitebi怎么样'), ['BTC']);
eq('yitaifang 拼音识别', syms('yitaifang怎么样'), ['ETH']);
eq('bitcoin cash->BCH', syms('bitcoin cash怎么样'), ['BCH']);
eq('ethereum classic->ETC', syms('ethereum classic怎么样'), ['ETC']);
eq('optimism->OP', syms('optimism怎么样'), ['OP']);
eq('opportunity 子串不误伤 OP', syms('opportunity怎么样'), []);
eq('多币按提问顺序(中文)', syms('以太坊和比特币哪个好'), ['ETH', 'BTC']);
eq('多币按提问顺序(代码)', syms('BTC和ETH哪个好'), ['BTC', 'ETH']);
eq('多币去重保序', syms('ETH和BTC和ETH'), ['ETH', 'BTC']);
eq('比特币和比特币现金两币', syms('比特币和比特币现金'), ['BTC', 'BCH']);
eq('agentExplicitSymbol 返回第一个', agentFns.agentExplicitSymbol('以太坊和比特币'), 'ETH');
ok('多币提示明示先答哪个',
  /你问了 ETH 和 BTC，本次先答 ETH，BTC 请单独问/.test(agentFns.agentMultiNote(['ETH', 'BTC'])));
eq('单币无多币提示', agentFns.agentMultiNote(['ETH']), '');

/* ── 3. 问句周期解析 ── */
const per = agentFns.agentParsePeriod;
eq('4小时->4h', per('ETH 4小时能不能做空'), '4h');
eq('15分钟->15m', per('15分钟能不能做空'), '15m');
eq('1小时->1h', per('1小时趋势'), '1h');
eq('日线->1d', per('日线能不能做多'), '1d');
eq('十五分钟->15m', per('十五分钟K线'), '15m');
eq('四小时->4h', per('四小时K线'), '4h');
eq('ETH4h->4h', per('ETH4h能不能做空'), '4h');
eq('24小时不误判4h', per('24小时涨幅多少'), null);
eq('没问周期->null', per('ETH能不能做空'), null);

/* ── 4. 资金费口径 ── */
const normTicker = build(['num', 'pick'], '',
  slice('function normTicker(raw, keySym) {', 'function normTickers(raw) {'),
  'normTicker')(num, pick);
const bybit = normTicker({ symbol: 'ETHUSDT', price: 3000, fundingRate: 0.0001, fundingPct8h: 0.01 });
ok('Bybit 原始 funding(每期) 被 pct8h 派生覆盖为每小时',
  Math.abs(bybit.funding - 0.01 / 800) < 1e-12 && bybit.fundingPct8h === 0.01);
const hl = normTicker({ symbol: 'BTC', price: 1, funding: 1.25e-5, fundingPct8h: 0.01 });
ok('HL funding 与 pct8h 派生一致', Math.abs(hl.funding - 1.25e-5) < 1e-12);
eq('无 pct8h 保留原始 funding', normTicker({ symbol: 'BTC', price: 1, funding: 2e-5 }).funding, 2e-5);

const fundingInfo = build(['num'], 'var FUNDING_LONG_CROWD_ANNUAL=55, FUNDING_SHORT_CROWD_ANNUAL=-22;',
  slice('function fundingInfo(d, t) {', '/* v3.53 猎杀区入参'),
  'fundingInfo')(num);
const fiBin = fundingInfo({ binance: { fundingRate: 0.0002 } }, {});
ok('fundingInfo 补读 d.binance.fundingRate(8h小数)',
  fiBin && Math.abs(fiBin.pct8h - 0.02) < 1e-12 && Math.abs(fiBin.hourly - 0.02 / 800) < 1e-12);
ok('fundingInfo pct8h 优先于 binance',
  Math.abs(fundingInfo({ fundingPct8h: 0.01, binance: { fundingRate: 0.0002 } }, {}).pct8h - 0.01) < 1e-12);
ok('左侧 funding 排序用 fundingPct8h 不用原始 funding',
  app.includes('a.fundingPct8h == null ? -1 : Math.abs(a.fundingPct8h)') &&
  !app.includes('Math.abs(b.funding || 0) - Math.abs(a.funding || 0)'));

const statePro = { symbol: 'BTC', tickers: { BTC: { price: 100, change: 1, volume: 1e6, fundingPct8h: 0.02 } },
  consensus: {}, deriv: {}, trades: [], markers: [] };
const proFundInput = build(['state', 'pick', 'fundingInfo'], '',
  slice('function proFundInput() {', 'function proNotify('), 'proFundInput'
)(statePro, pick, fundingInfo);
const pfi = proFundInput();
ok('proFundInput 补传 fundingPct8h/fundingAnnualizedPct',
  pfi.fundingPct8h === 0.02 && Math.abs(pfi.fundingAnnualizedPct - 0.02 * 3 * 365) < 1e-9);

/* ── 2/3. agentAnswer 串币与周期（stub 外部依赖，真跑分支逻辑）── */
async function agentAnswerTests() {
  const calls = { explainSym: [], explainCur: 0 };
  const state = { symbol: 'BTC', period: '15m', watchlist: [], smartActivity: null,
    tickers: { BTC: { price: 100, fundingPct8h: -0.01 }, ETH: { price: 10, fundingPct8h: 0.02 } },
    deriv: { fundingPct8h: -0.01 }, consensus: null,
    trades: [{ usd: 900000, side: 'buy' }] };
  let anomalies = [{ level: 2, symbol: 'BTC', text: 'BTC 超大额买入' }];
  const fns = build(
    ['state', 'window', 'PERIODS', 'fundingInfo', 'localModelExplain', 'externalAI',
     'explainSymbolChart', 'explainCurrentChart', 'signalScores', 'marketRegime',
     'detectAnomalies', 'settings', 'fmtUsd'],
    '',
    slice('function agentExplicitSymbols(q) {', 'function huntContextText(hz) {') +
    slice('async function agentAnswer(q) {', 'async function agentCommand(q) {'),
    '{ agentAnswer }'
  )(state, { CRAnalysis }, PERIODS, fundingInfo,
    async () => null, async () => null,
    async (sym, q, period) => { calls.explainSym.push([sym, period]); return '解读:' + sym + ' ' + (period || '当前周期'); },
    () => { calls.explainCur++; return '当前币解读'; },
    () => ({ cred: 50, risk: 40 }), () => ({ label: '震荡', focus: '等确认' }),
    () => anomalies, { largeUsd: 50000 }, v => '$' + v);

  let a = await fns.agentAnswer('ETH资金费率多少');
  ok('ETH资金费率答 ETH 自己的费率', a.includes('ETH 资金费率 0.0200%') && !a.includes('-0.0100'));
  a = await fns.agentAnswer('SOL资金费率多少');
  ok('无数据币资金费率明说未知不冒充', a.includes('SOL 资金费率未知') && a.includes('不拿当前币 BTC'));
  a = await fns.agentAnswer('ETH大额买入怎么样');
  ok('ETH大额明说暂不可用不答当前币金额', a.includes('ETH 大额成交暂不可用') && !a.includes('$900000'));
  a = await fns.agentAnswer('ETH有什么异常');
  ok('ETH异常不报 BTC 异常', a.includes('ETH 暂未检测到重要异常') && !a.includes('超大额'));
  anomalies = [{ level: 3, symbol: 'ETH', text: 'ETH 24h 异动 +12%' },
               { level: 2, symbol: 'BTC', text: 'BTC 超大额买入' }];
  a = await fns.agentAnswer('ETH有什么异常');
  ok('ETH异常只报 ETH 的', a.includes('ETH 24h 异动') && !a.includes('超大额'));
  a = await fns.agentAnswer('ETH和BTC资金费率多少');
  ok('多币回答开头明示先答 ETH', a.startsWith('你问了 ETH 和 BTC，本次先答 ETH') && a.includes('ETH 资金费率'));
  calls.explainSym = [];
  a = await fns.agentAnswer('ETH 4小时能不能做空');
  eq('问其它币带周期按问句周期解读', calls.explainSym, [['ETH', '4h']]);
  calls.explainSym = []; calls.explainCur = 0;
  a = await fns.agentAnswer('BTC 4小时能不能做空');
  eq('问当前币不同周期按问句周期拉K线', calls.explainSym, [['BTC', '4h']]);
  eq('周期不同不走当前图解读', calls.explainCur, 0);
  calls.explainSym = [];
  a = await fns.agentAnswer('能不能做空');
  ok('没问周期用当前图解读', a === '当前币解读' && calls.explainSym.length === 0);
}

/* ── 2. agentCommand 简报/信号串币 ── */
async function agentCommandTests() {
  const said = [], explainCalls = [];
  const state = { symbol: 'BTC', period: '15m', watchlist: [], tickers: { BTC: {}, ETH: {} } };
  const noop = () => {}; const anoop = async () => {};
  const cmd = build(
    ['state', 'window', 'PERIODS', 'fundingInfo', '$', 'otAgentCommand', 'SM', 'safe',
     'refreshWatchAddrs', 'shortAddr', 'selectSymbol', 'addPriceAlert', 'copyMod',
     'setPeriod', 'isMobile', 'setMobileTab', 'explainSymbolChart', 'explainCurrentChart',
     'signalFactors', 'signalScores', 'setBottomTab', 'renderReview', 'killAll',
     'aiManagerRun', 'settings', 'persist', 'agentSay', 'fmtPrice'],
    '',
    slice('function agentExplicitSymbols(q) {', 'function huntContextText(hz) {') +
    slice('async function agentCommand(q) {', 'async function agentHandle(q) {'),
    'agentCommand'
  )(state, { CRAnalysis }, PERIODS, fundingInfo,
    () => ({}), async () => false, {}, async (fn, fb) => fb, noop, x => x,
    anoop, noop, () => null, noop, () => false, noop,
    async (sym, q, period) => { explainCalls.push([sym, period]); return '解读:' + sym; },
    () => '当前币解读', () => [{ name: '因子', value: 1, note: 'x' }],
    () => ({ cred: 50, risk: 40 }), noop, anoop, anoop, anoop,
    {}, noop, t => said.push(t), v => String(v));

  ok('ETH简报走 ETH 解读', await cmd('ETH简报') === true &&
    explainCalls.length === 1 && explainCalls[0][0] === 'ETH' && said[0].includes('解读:ETH'));
  said.length = 0;
  ok('ETH解释信号明说暂不可用', await cmd('ETH解释信号') === true &&
    said[0].includes('ETH 信号解释暂不可用') && !said[0].includes('信号解释（BTC）'));
  said.length = 0; explainCalls.length = 0;
  ok('多币简报开头明示', await cmd('ETH和BTC简报') === true &&
    said[0].startsWith('你问了 ETH 和 BTC，本次先答 ETH'));
  said.length = 0; explainCalls.length = 0;
  ok('当前币4小时简报按4h解读', await cmd('BTC 4小时简报') === true &&
    explainCalls.length === 1 && explainCalls[0][1] === '4h');
}

/* ── 3. explainSymbolChart 真按问句周期拉K线、头明示周期 ── */
async function explainTests() {
  const klinesCalls = [];
  const state = { symbol: 'BTC', period: '15m', deriv: null,
    tickers: { ETH: { price: 10, change: 1, fundingPct8h: 0.02 }, BTC: { price: 100, change: 1 } } };
  const cs = Array.from({ length: 60 }, (_, i) => ({ time: i, open: 10, high: 11, low: 9, close: 10, volume: 1 }));
  const explain = build(
    ['state', 'window', 'PERIODS', 'safe', 'API', 'normCandles', 'fmtPrice', 'fmtPct',
     'fundingInfo', 'huntFunding', 'huntTrendScore', 'huntContextText'],
    '',
    slice('async function explainSymbolChart(sym, q, period) {', 'function explainCurrentChart(q) {'),
    'explainSymbolChart'
  )(state,
    { CRAnalysis: { buildChartContext: o => o, explainChartContext: ctx => ctx.symbol + ' ' + ctx.period + ' 解读正文' } },
    PERIODS, async fn => fn(),
    { getKlines: async (sym, per) => { klinesCalls.push([sym, per]); return cs; } },
    raw => raw || [], v => String(v), v => String(v) + '%', fundingInfo,
    () => null, () => 0, () => '猎杀区文本');
  let a = await explain('ETH', 'ETH 4小时能不能做空', '4h');
  eq('explainSymbolChart 按问句周期拉K线', klinesCalls, [['ETH', '4h']]);
  ok('回答头明示实际周期4h', a.includes('你问的是 ETH 4h 周期') && a.includes('ETH 4h 解读正文'));
  a = await explain('BTC', 'BTC 4小时能不能做空', '4h');
  ok('当前币不同周期明示未切换图表', a.includes('当前图周期是 15m，未切换你的图表'));
}

/* ── 5. 猎杀榜：扫描复位/失败原因/停留重扫/点行切页 ── */
async function huntScanTests() {
  let computeMode = 'ok';
  const state = { view: 'hunt', tickerList: [
    { symbol: 'AAA', volume: 3, price: 1 }, { symbol: 'BBB', volume: 2, price: 1 },
    { symbol: 'CCC', volume: 1, price: 1 }] };
  const CRHuntingStub = { compute: cs => { if (computeMode === 'throw') throw new Error('boom');
          return computeMode === 'null' ? null : { upper: null, lower: null, risk: 0, crowd: '中性' }; },
        composite: () => ({ score: 50, dir: '弃权', parts: [], conflicts: [], trigger: '' }) };
  const harness = build(
    ['state', 'window', 'CRHunting', '$', 'chartCache', 'chartInflight', 'safe', 'API', 'normCandles',
     'huntFunding', 'huntTrendScore', 'huntSmartOi', 'huntLogEvent', 'renderHuntRows', 'toast'],
    'var huntScanning=false, huntRowsCache=null, huntRowsAt=0, huntScanTryAt=0, huntCache={};',
    slice('async function scanHuntingBoard() {', 'function bindHuntBoard() {'),
    '{ scanHuntingBoard, get scanning(){return huntScanning;}, get rows(){return huntRowsCache;} }'
  )(state,
    { CRHunting: CRHuntingStub }, CRHuntingStub, () => ({}), {}, {},
    async (fn, fb) => { try { const r = await fn(); return r == null ? fb : r; } catch (e) { return fb; } },
    { getKlines: async sym => (sym === 'CCC' ? null : [{ close: 1 }]) },
    raw => raw ? Array.from({ length: 40 }, () => ({ time: 1, close: 1 })) : [],
    () => null, () => 0, () => ({}), () => {}, () => {}, () => {});

  computeMode = 'throw';
  await harness.scanHuntingBoard();
  ok('worker 抛错后 huntScanning 复位', harness.scanning === false);
  ok('抛错行标扫描异常', harness.rows.every(r => r.unknown && /扫描异常|K线拉取失败/.test(r.reason)));
  computeMode = 'null';
  await harness.scanHuntingBoard();
  ok('compute null 且有K线标 K线不足', harness.rows.filter(r => r.symbol !== 'CCC')
    .every(r => r.unknown && /K线不足（仅40根/.test(r.reason)));
  ok('拉不到K线标 K线拉取失败',
    harness.rows.find(r => r.symbol === 'CCC').reason === 'K线拉取失败');
  ok('正常扫完 huntScanning 复位', harness.scanning === false);
}

function huntBoardTests() {
  const events = [];
  let scanCalls = 0, harness;
  const rows = [{ symbol: 'ETH', comp: { score: 60, dir: '做空' }, upper: null, lower: null,
    risk: 10, crowd: '中性', funding: null }];
  const btn = { dataset: { huntsym: 'ETH' }, onclick: null };
  const box = { innerHTML: '', querySelectorAll: () => [btn] };
  const sumEl = { textContent: '' };
  const state = { view: 'hunt' };
  let cells = ['BTC'], addOk = true;
  harness = build(
    ['state', 'document', '$', 'esc', 'CRHunting', 'huntFmtZone', 'huntScorecardText',
     'cellSymbols', 'isMobile', 'setMobileTab', 'setView', 'activateCell', 'setPeriod',
     'flashCell', 'addChartSymbol', 'showFullChartDialog', 'toast', 'scanHuntingBoard'],
    'var huntScanning=false, huntRowsCache=null, huntRowsAt=0, huntScanTryAt=0;',
    slice('function huntSummaryText() {', 'function huntLogEvent('),
    '{ renderHuntRows, huntBoardTick,' +
    ' setRows(r,at){huntRowsCache=r;huntRowsAt=at;}, setTryAt(v){huntScanTryAt=v;} }'
  )(state, { hidden: false },
    id => (id === 'huntRows' ? box : id === 'huntSummary' ? sumEl : null),
    s => String(s), { rankRows: r => r }, () => '无明显区', () => '',
    () => cells, () => false,
    t => events.push(['mtab', t]), v => events.push(['view', v]),
    i => events.push(['activate', i]), p => events.push(['period', p]),
    i => events.push(['flash', i]),
    (sym, per) => { events.push(['add', sym, per]); return addOk; },
    (sym, per) => events.push(['dialog', sym, per]),
    () => {}, () => { scanCalls++; harness.setTryAt(Date.now()); });

  // 点行：不在多图 -> 切K线页 + 按1h加入
  harness.setRows(rows, Date.now()); harness.renderHuntRows(); btn.onclick();
  eq('点行切回K线页并按1h加入', events, [['view', 'terminal'], ['add', 'ETH', '1h'], ['flash', undefined]]);
  // 点行：已在多图 -> 切页 + 定位 + 对齐1h
  events.length = 0; cells = ['BTC', 'ETH'];
  harness.renderHuntRows(); btn.onclick();
  eq('已在多图点行定位并对齐1h', events,
    [['view', 'terminal'], ['activate', 1], ['period', '1h'], ['flash', 1]]);
  // 点行：满格 -> 弹窗替换用1h
  events.length = 0; cells = ['BTC']; addOk = false;
  harness.renderHuntRows(); btn.onclick();
  eq('满格点行弹窗替换用1h', events, [['view', 'terminal'], ['add', 'ETH', '1h'], ['dialog', 'ETH', '1h']]);

  // 停留榜单页：新鲜只更新年龄文本不重扫
  harness.setRows(rows, Date.now() - 5 * 60000); harness.setTryAt(0); scanCalls = 0;
  harness.huntBoardTick();
  ok('停留时年龄文本更新', sumEl.textContent.includes('5分钟前'));
  eq('未过期不重扫', scanCalls, 0);
  // 过期自动重扫，且节流不重复扫
  harness.setRows(rows, Date.now() - 16 * 60000);
  harness.huntBoardTick(); harness.huntBoardTick();
  eq('过期自动重扫且不重复扫', scanCalls, 1);
  ok('bindHuntBoard 起30秒定时检查',
    app.includes('huntAgeTimer = setInterval(huntBoardTick, 30000)'));
}

(async () => {
  await agentAnswerTests();
  await agentCommandTests();
  await explainTests();
  await huntScanTests();
  huntBoardTests();
  console.log('test-v359-agent:', n, 'passed');
})().catch(e => { console.error(e); process.exit(1); });
