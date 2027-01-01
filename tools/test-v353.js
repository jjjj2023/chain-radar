/* v3.53 每日自查审计修复行为测试：高4项 + 中/低各项，用真实模块与抽取代码跑 */
const assert = require('assert'), fs = require('fs'), path = require('path'), vm = require('vm');
const G = require('../js/storage-guard.js');
const V = require('../js/v327.js');
const DC = require('../js/decision-core.js');
const H = require('../js/hunting.js');
const V329 = require('../js/v329.js');
let n = 0; const ok = (name, fn) => { const r = fn(); if (r && r.then) return r.then(() => { n++; console.log('ok -', name); }); n++; console.log('ok -', name); };

function fakeStorage() {
  const map = {};
  return {
    _map: map,
    get length() { return Object.keys(map).length; },
    key(i) { return Object.keys(map)[i] || null; },
    getItem(k) { return k in map ? map[k] : null; },
    setItem(k, v) { map[k] = String(v); },
    removeItem(k) { delete map[k]; }
  };
}
/* 从 app.js 抽取真实函数源码（括号配平，跳过字符串/注释） */
function extractFn(src, name) {
  const start = src.indexOf('function ' + name + '(');
  assert.ok(start >= 0, 'app.js 应有函数 ' + name);
  let i = src.indexOf('{', start), depth = 0, inStr = null, inLine = false, inBlock = false;
  for (; i < src.length; i++) {
    const c = src[i], d = src[i + 1];
    if (inLine) { if (c === '\n') inLine = false; continue; }
    if (inBlock) { if (c === '*' && d === '/') { inBlock = false; i++; } continue; }
    if (inStr) { if (c === '\\') i++; else if (c === inStr) inStr = null; continue; }
    if (c === '/' && d === '/') { inLine = true; i++; continue; }
    if (c === '/' && d === '*') { inBlock = true; i++; continue; }
    if (c === "'" || c === '"' || c === '`') { inStr = c; continue; }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error('extractFn 未闭合 ' + name);
}
const appSrc = fs.readFileSync(path.join(__dirname, '..', 'js/app.js'), 'utf8');
const DAY = 86400000, NOW = Date.UTC(2026, 11, 29, 6, 0, 0);
function mkBars(nBars, drift, seed) {
  let s = seed || 42, p = 100; const out = [];
  const lastOpen = Math.floor(NOW / DAY) * DAY - DAY;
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
const others = () => Array.from({ length: 9 }, (_, i) =>
  ({ symbol: 'C' + i, rows: mkBars(260, 0.004, 100 + i), funding: 0.0001 }));

/* 高1：拦截只认 localStorage，sessionStorage 走原始方法 */
ok('高1 sessionStorage 不被劫持（看门狗标记写对地方）', () => {
  function Storage() { this._map = {}; }
  Object.defineProperty(Storage.prototype, 'length', { get() { return Object.keys(this._map).length; } });
  Storage.prototype.key = function (i) { return Object.keys(this._map)[i] || null; };
  Storage.prototype.getItem = function (k) { return k in this._map ? this._map[k] : null; };
  Storage.prototype.setItem = function (k, v) { this._map[k] = String(v); };
  Storage.prototype.removeItem = function (k) { delete this._map[k]; };
  const local = new Storage(), session = new Storage();
  const win = { localStorage: local, sessionStorage: session };
  const ctx = vm.createContext({ window: win, console });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'js/storage-guard.js'), 'utf8'), ctx);
  session.setItem('crBootReloadAt', '12345');
  assert.strictEqual(session.getItem('crBootReloadAt'), '12345');
  assert.strictEqual(local.getItem('crBootReloadAt'), null, '不应写进 localStorage');
  session.removeItem('crBootReloadAt');
  assert.strictEqual(session.getItem('crBootReloadAt'), null);
  local.setItem('chainradar.ui.v2', '{"layout":2}');
  assert.strictEqual(local.getItem('chainradar.ui.v2'), '{"layout":2}');
});

/* 高2：新在前日志删旧/瘦身保留头部最新 */
ok('高2 deleteOldLogs/slimValue 新在前留头部最新', () => {
  const st = fakeStorage();
  const newestFirst = Array.from({ length: 100 }, (_, i) => ({ id: 100 - i }));
  st.setItem('chainradar.copytrade.log.v2', JSON.stringify(newestFirst));
  st.setItem('chainradar.feedback.v312', JSON.stringify(newestFirst));
  G.deleteOldLogs(st, 0.2);
  const log = JSON.parse(st.getItem('chainradar.copytrade.log.v2'));
  assert.strictEqual(log.length, 20);
  assert.strictEqual(log[0].id, 100, '最新一条必须保留');
  assert.strictEqual(log[19].id, 81);
  const fb = JSON.parse(st.getItem('chainradar.feedback.v312'));
  assert.strictEqual(fb[0].id, 100); assert.strictEqual(fb[19].id, 81);
  const slimmed = JSON.parse(G.slimValue('chainradar.ordertools.v2', JSON.stringify({
    logs: Array.from({ length: 400 }, (_, i) => ({ id: 400 - i })),
    history: Array.from({ length: 900 }, (_, i) => ({ id: i }))
  }), 'auto'));
  assert.strictEqual(slimmed.logs.length, 300);
  assert.strictEqual(slimmed.logs[0].id, 400, 'ordertools.logs 最新在头部');
  assert.strictEqual(slimmed.logs[299].id, 101);
  assert.strictEqual(slimmed.history[slimmed.history.length - 1].id, 899, 'history 时间正序留尾部');
  const capped = G.capArrayBytes(newestFirst.map(x => ({ id: x.id, pad: 'x'.repeat(50) })), 2000, 5, true);
  assert.strictEqual(capped[0].id, 100, 'capArrayBytes headFirst 保留头部');
});

/* 高3：焦点币不足200根强制弃权 */
ok('高3 焦点币120根强制弃权并写清根数，池覆盖不冒充', () => {
  const ev = V.evaluateDaily({ now: NOW, symbol: 'ACH', risk: riskOk,
    candidates: [{ symbol: 'ACH', rows: mkBars(120, 0.008, 7), funding: 0.0001 }].concat(others()) });
  assert.strictEqual(ev.poolCoverage, 0.9);
  assert.ok(ev.focusCoverage < 0.9, '焦点覆盖=' + ev.focusCoverage);
  assert.strictEqual(ev.focusSufficient, false);
  assert.strictEqual(ev.action, 'ABSTAIN');
  assert.strictEqual(ev.decision.action, 'ABSTAIN');
  assert.ok(/120 根/.test(ev.insufficientReason) && /200/.test(ev.insufficientReason), ev.insufficientReason);
  const m = V.buildModel({ now: NOW, symbol: 'ACH', daily: ev,
    autosim: { equity: 10000, positions: [], trades: [], shadowLog: [], config: { stopLossPct: 6 } } });
  assert.ok(V.plainConclusion(m).includes('120'), V.plainConclusion(m));
});

/* 高4 + 10：funding 8h 口径 + trendScore 钳制（抽取 app.js 真实函数） */
ok('高4/10 huntFunding=fundingPct8h/100，trendScore 钳制±100', () => {
  const ctx = vm.createContext({ num: v => (v == null || v === '' ? null : (isFinite(Number(v)) ? Number(v) : null)), console });
  vm.runInContext(extractFn(appSrc, 'huntFunding') + '\n' + extractFn(appSrc, 'huntTrendScore'), ctx);
  assert.strictEqual(ctx.huntFunding({ fundingPct8h: 0.05, funding: 0.0000625 }), 0.0005);
  assert.strictEqual(ctx.huntFunding({ funding: 0.0001 }), null, '无 fundingPct8h 不拿小时费率冒充');
  assert.strictEqual(ctx.huntTrendScore({ change: 50 }), 100);
  assert.strictEqual(ctx.huntTrendScore({ change: -50 }), -100);
  assert.strictEqual(ctx.huntTrendScore({ change: 3 }), 6); /* v3.55 24h涨跌降权，不冒充趋势 */
  /* hunting 侧：0.0005 的 8h 小数应触发费率拥挤分项（旧小时口径 0.0000625 不触发） */
  const cs = mkBars(80, 0.001, 3).map(b => ({ ...b, open: b.open }));
  const comp = H.composite(cs, { funding: ctx.huntFunding({ fundingPct8h: 0.05 }), trendScore: 0 });
  const fee = comp.parts.find(p => p.name === '资金费率');
  assert.strictEqual(fee.dir, 'short'); assert.ok(fee.pts > 0, JSON.stringify(fee));
});

/* 中5：分片代次原子切换，失败旧值可读 */
ok('中5 分片写入中途失败旧值完整可读，缩小失败不丢旧数据', () => {
  const st = fakeStorage();
  const bigA = JSON.stringify(Array.from({ length: 3000 }, (_, i) => ({ id: i, msg: 'A'.repeat(120) })));
  const bigB = JSON.stringify(Array.from({ length: 3000 }, (_, i) => ({ id: i, msg: 'B'.repeat(120) })));
  assert.ok(bigA.length > 262144);
  G.writeValue(st, 'chainradar.signalHistory.v2', bigA);
  assert.strictEqual(G.readValue(st, 'chainradar.signalHistory.v2'), bigA);
  const origSet = st.setItem.bind(st); let shardWrites = 0;
  st.setItem = (k, v) => {
    if (/__shardg/.test(k) && ++shardWrites === 2) {
      const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e;
    }
    origSet(k, v);
  };
  assert.throws(() => G.writeValue(st, 'chainradar.signalHistory.v2', bigB), /quota/);
  assert.strictEqual(G._shardCache, null, '失败清分片缓存');
  st.setItem = origSet;
  assert.strictEqual(G.readValue(st, 'chainradar.signalHistory.v2'), bigA, '旧分片值完整可读');
  /* 缩小为普通值时主键写失败，旧分片不丢 */
  st.setItem = (k, v) => { if (k === 'chainradar.signalHistory.v2') throw new Error('quota2'); origSet(k, v); };
  assert.throws(() => G.writeValue(st, 'chainradar.signalHistory.v2', '[]'), /quota2/);
  st.setItem = origSet;
  assert.strictEqual(G.readValue(st, 'chainradar.signalHistory.v2'), bigA);
  /* 成功缩小后旧分片清干净 */
  G.writeValue(st, 'chainradar.signalHistory.v2', '[]');
  assert.strictEqual(st.getItem('chainradar.signalHistory.v2'), '[]');
  assert.ok(!Object.keys(st._map).some(k => /__shard/.test(k)));
});

/* 中6：signalAlert protected，huntlog 归 log */
ok('中6 清空日志不删监控配置，猎杀日志计入统计并清空', () => {
  assert.strictEqual(G.classify('chainradar.signalAlert.v1').cat, 'protected');
  assert.strictEqual(G.classify('chainradar.huntlog.v1').cat, 'log');
  const st = fakeStorage();
  st.setItem('chainradar.signalAlert.v1', JSON.stringify({ config: { scope: 'all' }, monitors: [{ symbol: 'BTC' }] }));
  st.setItem('chainradar.huntlog.v1', JSON.stringify([{ symbol: 'BTC' }, { symbol: 'ETH' }]));
  const stats = G.logStats(st);
  assert.strictEqual(stats.count, 2, 'huntlog 计入日志条数，signalAlert 不计');
  G.clearLogs(st);
  assert.ok(st.getItem('chainradar.signalAlert.v1'), '监控配置保留');
  assert.strictEqual(st.getItem('chainradar.huntlog.v1'), null, 'huntlog 被清空');
});

/* 中7：多图删除/清空同步放大状态 + activeChart（抽取 app.js 真实函数） */
ok('中7 多图删除清放大状态、activeChart 递减跟随同一币', () => {
  const els = {};
  const mkEl = () => { const set = new Set(); return { hidden: false,
    classList: { add: c => set.add(c), remove: c => set.delete(c), contains: c => set.has(c) } }; };
  els.chartWrap = mkEl(); els.chartWrap.classList.add('zoom');
  for (let i = 1; i <= 6; i++) { els['chartCell' + i] = mkEl(); els['chartCell' + i].classList.add('zoomed'); }
  els.btnBackMulti = mkEl();
  const state = { layout: 4, mainSymbol: 'BTC', mainPeriod: '1h',
    subSymbols: ['ETH', 'SOL', 'DOGE', 'XRP', 'BNB'], subPeriods: ['1h', '4h', '1d', '1h', '1h'],
    activeChart: 2, symbol: 'SOL', period: '4h', cellViewedAt: [1, 2, 3, 4, 0, 0],
    prevLayout: 4, chartData: [{}, {}, {}, {}, {}, {}], openTabs: [] };
  const ctx = vm.createContext({ state, console, esc: s => String(s),
    $: id => els[id] || null, persist() {}, loadChart() {}, renderHeader() {},
    toast() {}, showUndoBar() {}, setLayout(n) { state.layout = n; } });
  ['clearZoomState', 'cellSymbols', 'snapshotMulti', 'applyCells', 'deleteChartCell', 'clearMultiCharts']
    .forEach(f => vm.runInContext(extractFn(appSrc, f), ctx));
  ctx.deleteChartCell(0); /* 删当前(SOL,下标2)之前的 BTC */
  assert.strictEqual(state.layout, 3);
  assert.strictEqual(state.activeChart, 1, 'activeChart 递减');
  assert.strictEqual(state.symbol, 'SOL', '仍跟随同一币');
  assert.strictEqual(els.btnBackMulti.hidden, true, '返回多图按钮隐藏');
  assert.strictEqual(state.prevLayout, 0);
  assert.ok(!els.chartWrap.classList.contains('zoom'));
  /* 清空多图同样清放大状态 */
  state.prevLayout = 3; els.btnBackMulti.hidden = false; els.chartWrap.classList.add('zoom');
  ctx.clearMultiCharts();
  assert.strictEqual(state.layout, 1);
  assert.strictEqual(state.symbol, 'SOL');
  assert.strictEqual(els.btnBackMulti.hidden, true);
  assert.strictEqual(state.prevLayout, 0);
});

/* 中8：冲突弃权账本记最终 ABSTAIN + calibration 接成绩单 */
ok('中8 综合冲突账本入账 ABSTAIN（非 LONG），calibration 非恒0', () => {
  const focus = mkBars(260, 0.0018, 1);
  const last = focus[259];
  last.high = last.close * 1.08; last.open = last.close * 0.999; last.low = last.close * 0.998;
  const ev = V.evaluateDaily({ now: NOW, symbol: 'ACH', risk: riskOk,
    candidates: [{ symbol: 'ACH', rows: focus, funding: 0.02 }].concat(others()) });
  assert.strictEqual(ev.compositeConflict, true, JSON.stringify(ev.composite));
  assert.strictEqual(ev.rawDecision.action, 'LONG');
  assert.strictEqual(ev.action, 'ABSTAIN');
  assert.strictEqual(ev.decision.action, 'ABSTAIN');
  assert.strictEqual(ev.decision.rawAction, 'LONG');
  const st = fakeStorage();
  const info = V.ensureTodayRecorded(st, DC,
    V.finalDecisionForLedger({ decision: ev.rawDecision, daily: ev }), NOW, true);
  assert.strictEqual(info.appended, true);
  const entries = DC.ledgerFromJSON(st.getItem(V.LEDGER_KEY)).entries();
  assert.strictEqual(entries[entries.length - 1].payload.decision.action, 'ABSTAIN', '账本记最终动作');
  /* calibration：成绩单样本数 */
  const autosim = { config: { stopLossPct: 6 }, trades: Array.from({ length: 35 }, (_, i) =>
    ({ pnl: i % 2 ? 5 : -3, amountUsd: 50, closeAt: NOW })).concat([{ pnl: null, amountUsd: 50 }]) };
  assert.strictEqual(V.calibrationSampleSize(autosim), 35);
  const ev2 = V.evaluateDaily({ now: NOW, symbol: 'ACH', risk: riskOk,
    calibration: { sampleSize: V.calibrationSampleSize(autosim) },
    candidates: [{ symbol: 'ACH', rows: mkBars(260, 0.004, 7), funding: 0.0001 }].concat(others()) });
  assert.strictEqual(ev2.calibrationSample, 35);
  assert.strictEqual(ev2.calibrationNeed, 0);
});

/* 中9：huntCache TTL（抽取 app.js 真实函数） */
ok('中9 huntFresh 15分钟 TTL，过期视为无数据', () => {
  const ctx = vm.createContext({ console });
  vm.runInContext('var huntCache = {}; var HUNT_CACHE_TTL_MS = 15 * 60000;\n' +
    extractFn(appSrc, 'huntFresh'), ctx);
  const t0 = 1700000000000;
  ctx.huntCache['BTC|1h'] = /* v3.55 缓存分周期 */ { at: t0, z: { symbol: 'BTC', tooClose: true } };
  assert.ok(ctx.huntFresh('BTC', t0 + 14 * 60000), '14分钟内有效');
  assert.strictEqual(ctx.huntFresh('BTC', t0 + 16 * 60000), null, '16分钟过期不拦模拟');
  assert.strictEqual(ctx.huntFresh('ETH', t0), null);
});

/* 中11：已分片日志 slim 不跳过 */
ok('中11 已分片日志按全长瘦身（主键清单短不跳过）', () => {
  const st = fakeStorage();
  const rows = Array.from({ length: 2000 }, (_, i) => ({ id: 2000 - i, msg: 'x'.repeat(150) }));
  G.writeValue(st, 'chainradar.copytrade.log.v2', JSON.stringify(rows));
  assert.ok(st.getItem('chainradar.copytrade.log.v2').length < 500, '主键只是短清单');
  G.slim(st, 'auto');
  const back = JSON.parse(G.readValue(st, 'chainradar.copytrade.log.v2'));
  assert.strictEqual(back.length, 300);
  assert.strictEqual(back[0].id, 2000, '留头部最新');
});

/* 中12：compactValue 不去重 */
ok('中12 compactValue 只紧凑不去重删条目', () => {
  const dup = Array.from({ length: 100 }, () => ({ a: 1 }));
  assert.strictEqual(JSON.parse(G.compactValue(JSON.stringify(dup))).length, 100);
  const st = fakeStorage();
  const bigDup = JSON.stringify(Array.from({ length: 3000 }, () => ({ msg: 'y'.repeat(120) })));
  G.writeValue(st, 'chainradar.signalHistory.v2', bigDup);
  assert.strictEqual(JSON.parse(G.readValue(st, 'chainradar.signalHistory.v2')).length, 3000,
    '分片写入不静默删重复条目');
});

/* 中13：v329.sim 瘦身截 closed + ledgerJson 轮转保验链 */
ok('中13 v329.sim 截 closed，ledgerJson 轮转后仍可验链', () => {
  const ledger = DC.createLedger();
  for (let i = 0; i < 1100; i++) ledger.append('X', { i }, 1700000000000 + i);
  const out = JSON.parse(G.slimValue('chainradar.v329.sim', JSON.stringify({
    closed: Array.from({ length: 800 }, (_, i) => ({ id: i, pnlUsd: 1 })),
    signals: Array.from({ length: 400 }, (_, i) => ({ id: i })),
    equityCurve: Array.from({ length: 600 }, (_, i) => ({ at: i, equity: 1000 })),
    ledgerJson: ledger.toJSON()
  }), 'auto'));
  assert.strictEqual(out.closed.length, 500);
  assert.strictEqual(out.closed[out.closed.length - 1].id, 799, 'closed 留最近');
  assert.strictEqual(out.signals.length, 300);
  const rotated = DC.ledgerFromJSON(out.ledgerJson);
  assert.ok(rotated.length() <= 1001, 'ledger 轮转上限，实际 ' + rotated.length());
  assert.strictEqual(rotated.verify().ok, true, '轮转后哈希链仍可验');
  /* serialize 侧上限：超1500条轮转留1000（浏览器启动瘦身时核心未加载的兜底） */
  const big = DC.createLedger();
  for (let i = 0; i < 1600; i++) big.append('X', { i }, 1700000000000 + i);
  const sim = V329.createMultiSim({}, { ledgerJson: big.toJSON(), closed: [], signals: [], equityCurve: [] });
  const ser = sim.serialize();
  const serLedger = DC.ledgerFromJSON(ser.ledgerJson);
  assert.ok(serLedger.length() <= 1001, 'serialize 轮转后 ' + serLedger.length());
  assert.strictEqual(serLedger.verify().ok, true);
});

/* 低14：hunting OI 方向 */
ok('低14 OI 无趋势不给方向分，大跌 flat 展示分0', () => {
  const cs = mkBars(80, 0.001, 3);
  const noTrend = H.composite(cs, { funding: 0, oiChangePct: 10 });
  const oi1 = noTrend.parts.find(p => p.name === 'OI变化');
  assert.strictEqual(oi1.dir, 'flat'); assert.strictEqual(oi1.pts, 0);
  const drop = H.composite(cs, { funding: 0, trendScore: 50, oiChangePct: -10 });
  const oi2 = drop.parts.find(p => p.name === 'OI变化');
  assert.strictEqual(oi2.dir, 'flat'); assert.strictEqual(oi2.pts, 0, 'OI大跌不带展示分');
  const rise = H.composite(cs, { funding: 0, trendScore: -50, oiChangePct: 10 });
  assert.strictEqual(rise.parts.find(p => p.name === 'OI变化').dir, 'short');
});

/* 低15：normBar 数组行秒级时间戳 */
ok('低15 数组行秒级时间戳转毫秒', () => {
  const sec = Math.floor(NOW / 1000) - 3 * 86400;
  const bar = V.normBar([sec, 1, 2, 0.5, 1.5, 100]);
  assert.strictEqual(bar.t, sec * 1000);
  const ms = V.normBar([NOW - 3 * DAY, 1, 2, 0.5, 1.5, 100]);
  assert.strictEqual(ms.t, NOW - 3 * DAY, '毫秒时间戳不重复乘');
  const closed = V.closedDailyBars([[sec, 1, 2, 0.5, 1.5, 100]], NOW);
  assert.strictEqual(closed.bars.length, 1);
});

/* 版本标识 */
ok('版本 v3.55', () => {
  assert.match(G.VERSION, /^3\.\d+$/);
  assert.match(V.VERSION, /^3\.\d+$/);
  assert.match(appSrc, /var APP_VERSION = '3\.\d+'/);
});

console.log('test-v353: ' + n + ' passed');
