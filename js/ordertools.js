/* 链上雷达 ChainRadar v3 · 四功能下单引擎（抢新开盘 / 趋势线下单 / 三键下单 / 智能拆单）
 * v3 新增：模拟账户（现金/预留保证金/权益/资金曲线）、限价·触发挂单、强平模拟、部分平仓、
 * 拆单计划预览/冰山露出比/TWAP 抖动、趋势单过期、三键档位切换；真实单经 CopyTrade.manualOrder
 * （Binance/Hyperliquid，未实盘验证）发送。
 * 纯 vanilla JS，无 CDN；浏览器暴露 window.OrderTools，Node 可 require 自测。
 *
 * 接口契约（UI 按此调用）：
 *   OrderTools.init({getPrice, getSymbol, onEvent, toast, fetchFn?, setTimeoutFn?,
 *                    clearTimeoutFn?, setIntervalFn?, clearIntervalFn?, copyTrade?, risk?})
 *   OrderTools.getState() -> {mode, realArmed, positions, history, logs,
 *                             newListing, trendOrders, splitJobs, quick, ...}
 *   OrderTools.setMode(mode, {confirmed, confirmText})
 *   OrderTools.execute(order) -> Promise<{ok, reason?, position?, unverified?}>
 *   OrderTools.closePosition(id, price?), closeAll(priceMap?), killAll()
 *   OrderTools.updatePrices(prices) -> Promise<{ok, events, trendTriggered}>
 *   OrderTools.newListing.{configure, arm, triggerNow, startMonitor, stopMonitor, checkNow}
 *   OrderTools.trend.{add, remove, list, setEnabled}
 *   OrderTools.quick.{getConfig, configure, press}
 *   OrderTools.split.{start, pause, resume, cancel, list}
 *   OrderTools.getLogs(n), exportLogs('csv'|'json') -> 字符串（下载由 UI 做）
 *   OrderTools.on(ev, fn) 事件订阅，返回取消订阅函数
 *
 * 安全底线：
 *  - 默认 sim（模拟）；切 real 必须输入确认词「我确认风险」，刷新后 real 不自动恢复 armed；
 *  - 每单先过风控：优先读 CopyTrade.getState().auto.risk（单笔上限 / 杠杆上限 /
 *    最多持仓=本引擎+CopyTrade auto 持仓 / 单日熔断=本引擎今日已实现+浮动 / halted 拒绝），
 *    无 CopyTrade 时用内置默认风控（可用 setRisk 调整）；超限拒绝并记日志；
 *  - ⚠ 真实下单未实盘验证：real 模式经 CopyTrade.manualOrder 发送（需在自动跟单中解锁密钥，
 *    Binance 关闭提币权限 / Hyperliquid 只填 API wallet 私钥）；找不到该入口时如实返回
 *    {ok:false, unverified:true, reason:'真实下单未实盘验证且需在自动跟单中解锁密钥…'}，
 *    绝不伪造下单成功。真实单仍受风控上限约束并标记 unverified:true，逐单到交易所核对；
 *  - 不承诺收益；模拟盈亏为估算（含手续费估算，不含资金费/滑点/强平差异）；
 *  - 状态与日志存 localStorage（Node 无 localStorage 时内存兜底），日志完整可导出。
 */
  /* v3.51 日志保留档位上限：无限制=Infinity，大容量=×4，自动清理=原上限 */
  function logCap(base) {
    try {
      var G = global.CRStorageGuard;
      if (G && typeof localStorage !== 'undefined') return G.capFor(base, G.getMode(localStorage));
    } catch (e) {}
    return base;
  }
(function (global) {
'use strict';

/* ================= 基础：存储（浏览器 localStorage / Node 内存兜底） ================= */
var LS = 'chainradar.ordertools.v2';
var memStore = {};
var storage = {
  get: function (k) {
    try { if (typeof localStorage !== 'undefined') return localStorage.getItem(k); } catch (e) {}
    return Object.prototype.hasOwnProperty.call(memStore, k) ? memStore[k] : null;
  },
  set: function (k, v) {
    try { if (typeof localStorage !== 'undefined') { localStorage.setItem(k, v); return; } } catch (e) {}
    memStore[k] = v;
  },
  remove: function (k) {
    try { if (typeof localStorage !== 'undefined') localStorage.removeItem(k); } catch (e) {}
    delete memStore[k];
  }
};
function load(k, d) { try { var v = storage.get(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }
function save(k, v) { try { storage.set(k, JSON.stringify(v)); } catch (e) {} }
function now() { return (opts.nowFn ? opts.nowFn() : Date.now()); }
function uid(p) { return p + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
function num(v, d) { if (v == null || v === '') return d; var n = Number(v); return isFinite(n) ? n : d; }
function pick(v, d) { return v == null ? d : v; }
function clone(o) { return o == null ? o : JSON.parse(JSON.stringify(o)); }
function today() { var d = new Date(now()); return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); } /* v3.32 本地日期 */
function normCoin(c) { return String(c || '').trim().toUpperCase().replace(/USDT$/, ''); }
function normSide(s) {
  s = String(s || '').toLowerCase();
  if (['long', 'buy', '做多', '多', 'b'].indexOf(s) >= 0) return 'long';
  if (['short', 'sell', '做空', '空', 's'].indexOf(s) >= 0) return 'short';
  return null;
}
function round6(n) { return Math.round(n * 1e6) / 1e6; }

/* ================= 注入项（init 传入，便于 UI 接线与测试 mock） ================= */
var opts = {
  getPrice: null, getSymbol: null, onEvent: null, toast: null,
  fetchFn: null, setTimeoutFn: null, clearTimeoutFn: null,
  setIntervalFn: null, clearIntervalFn: null, nowFn: null,
  randomFn: null, copyTrade: undefined // undefined=用全局 CopyTrade；null=明确不用
};
function getPriceSafe(coin) {
  coin = normCoin(coin);
  if (opts.getPrice) {
    try {
      var v = opts.getPrice(coin);
      var p = num(v && typeof v === 'object' ? (v.price != null ? v.price : v.px) : v, null);
      if (p != null && p > 0) return p;
    } catch (e) {}
  }
  var m = S.lastPrices[coin];
  return m && m.price > 0 ? m.price : null;
}
function getSymbolSafe() {
  if (opts.getSymbol) { try { var c = normCoin(opts.getSymbol()); if (c) return c; } catch (e) {} }
  return null;
}
function toast(msg) { if (opts.toast) { try { opts.toast(msg); } catch (e) {} } }
function copyTrade() {
  if (opts.copyTrade !== undefined) return opts.copyTrade;
  return (typeof global !== 'undefined' && global.CopyTrade) ? global.CopyTrade : null;
}
function setTimeoutSafe(fn, ms) {
  var f = opts.setTimeoutFn || (typeof setTimeout !== 'undefined' ? setTimeout : null);
  if (!f) return null;
  var h = f(fn, ms);
  if (h && typeof h.unref === 'function') { try { h.unref(); } catch (e) {} }
  return h;
}
function clearTimeoutSafe(h) {
  var f = opts.clearTimeoutFn || (typeof clearTimeout !== 'undefined' ? clearTimeout : null);
  if (f && h != null) { try { f(h); } catch (e) {} }
}
function setIntervalSafe(fn, ms) {
  var f = opts.setIntervalFn || (typeof setInterval !== 'undefined' ? setInterval : null);
  if (!f) return null;
  var h = f(fn, ms);
  if (h && typeof h.unref === 'function') { try { h.unref(); } catch (e) {} }
  return h;
}
function clearIntervalSafe(h) {
  var f = opts.clearIntervalFn || (typeof clearInterval !== 'undefined' ? clearInterval : null);
  if (f && h != null) { try { f(h); } catch (e) {} }
}

/* ================= 事件 ================= */
var listeners = {};
function on(ev, fn) {
  (listeners[ev] = listeners[ev] || []).push(fn);
  return function () { listeners[ev] = (listeners[ev] || []).filter(function (f) { return f !== fn; }); };
}
function emit(ev, data) {
  (listeners[ev] || []).slice().forEach(function (f) { try { f(data); } catch (e) {} });
  (listeners['*'] || []).slice().forEach(function (f) { try { f(ev, data); } catch (e) {} });
  if (ev !== 'log' && opts.onEvent) { try { opts.onEvent(ev, data); } catch (e) {} }
}

/* ================= 默认配置 ================= */
var CONFIRM_TEXT = '我确认风险';
var FEE_RATE = 0.0005; // 手续费估算费率（单边，按名义价值）
var DEFAULT_RISK = { // 与 autocopy.js 默认风控一致；有 CopyTrade 时以其 auto.risk 为准
  maxOrderUsd: 100, maxLeverage: 3, maxPositions: 3,
  dailyLossLimit: 50, stopLossPct: 5, takeProfitPct: 0
};
var DEFAULT_NEW_LISTING = {
  enabled: false, autoTrigger: false, marginUsd: 50, leverage: 1, side: 'long',
  limitPrice: null, maxDeviationPct: 5, maxSlippagePct: 1,
  watchCoins: [], pollIntervalMs: 30000
};
var DEFAULT_QUICK = {
  amounts: [10, 50, 100], amountIndex: 0, leverage: 1, confirm: false,
  keys: { long: 'q', short: 'w', closeAll: 'e' },
  actions: { q: 'long', w: 'short', e: 'closeAll' } // 键 -> 动作，可自定义（如 r:'split'）
};

var DEFAULT_ACCOUNT = { initialBalance: 10000 };
function freshState() {
  return {
    version: 3,
    account: { initialBalance: DEFAULT_ACCOUNT.initialBalance, cash: DEFAULT_ACCOUNT.initialBalance },
    orders: [], equityCurve: [],
    mode: 'sim', realArmed: false,
    halted: false, haltReason: '',
    riskOverride: null, // 无 CopyTrade 时的内置风控调整（setRisk）
    positions: [], history: [], logs: [],
    daily: { date: today(), pnl: 0 },
    lastPrices: {},
    newListing: {
      config: clone(DEFAULT_NEW_LISTING), known: [], events: [],
      baselineBySource: { hyperliquid: false, binance: false },
      armedCoin: null, lastCheckAt: null, lastError: null
    },
    trendOrders: [],
    splitJobs: [],
    quick: clone(DEFAULT_QUICK)
  };
}
var S = freshState();
(function restore() {
  var saved = load(LS, null);
  if (!saved || (saved.version !== 2 && saved.version !== 3)) return;
  S = Object.assign(freshState(), saved); S.version = 3;
  if (!Array.isArray(S.orders)) S.orders = [];
  if (!Array.isArray(S.equityCurve)) S.equityCurve = [];
  if (!saved.account) { // v2 迁移：现金 = 初始资金 - 已占保证金（近似，不追溯手续费）
    var lockedV2 = (S.positions || []).reduce(function (a, x) { return a + (x.marginUsd || 0); }, 0);
    S.account = { initialBalance: DEFAULT_ACCOUNT.initialBalance,
                  cash: Math.max(0, DEFAULT_ACCOUNT.initialBalance - lockedV2) };
  }
  S.newListing = Object.assign(freshState().newListing, saved.newListing || {});
  S.newListing.config = Object.assign(clone(DEFAULT_NEW_LISTING), (saved.newListing || {}).config || {});
  S.newListing.baselineBySource = Object.assign(
    { hyperliquid: false, binance: false }, (saved.newListing || {}).baselineBySource || {});
  S.quick = Object.assign(clone(DEFAULT_QUICK), saved.quick || {});
  S.quick.keys = Object.assign(clone(DEFAULT_QUICK.keys), (saved.quick || {}).keys || {});
  S.quick.actions = Object.assign(clone(DEFAULT_QUICK.actions), (saved.quick || {}).actions || {});
  /* 安全：刷新后 real 不自动恢复 armed，必须重新输入确认词；mode 保留以便 UI 提示 */
  S.realArmed = false;
  if (S.mode !== 'real') S.mode = 'sim';
  /* 定时器不持久化：恢复时运行中的拆单降为暂停，等用户手动 resume，避免刷新后偷偷继续下单 */
  (S.splitJobs || []).forEach(function (j) {
    if (j.status === 'running') { j.status = 'paused'; j.interrupted = true; }
    j.legs = j.details;
  });
  if (!S.daily || !S.daily.date) S.daily = { date: today(), pnl: 0 };
})();
var monitorTimer = null, monitoring = false, checkInFlight = null, lastMonitorErrKey = '';
var splitTimers = {}; // jobId -> timer handle（不持久化）

function persist() {
  if (S.logs.length > logCap(300)) S.logs = S.logs.slice(0, logCap(300)); /* v3.51 */
  if (S.history.length > logCap(800)) S.history = S.history.slice(-logCap(800));
  if (S.newListing.events.length > 200) S.newListing.events = S.newListing.events.slice(0, 200);
  save(LS, S);
}
function rollDay() {
  if (S.daily.date !== today()) {
    S.daily = { date: today(), pnl: 0 };
    if (S.halted && /熔断/.test(S.haltReason || '')) { S.halted = false; S.haltReason = ''; }
  }
}

/* ================= 日志 ================= */
function log(type, msg, extra) {
  var entry = { t: now(), type: type, msg: msg, extra: extra || null };
  S.logs.unshift(entry);
  persist();
  emit('log', entry);
  return entry;
}
function getLogs(n) { return clone(n ? S.logs.slice(0, n) : S.logs); }
function exportLogs(format) {
  format = String(format || 'csv').toLowerCase();
  var logs = S.logs.slice().reverse(); // 时间正序导出；只返回字符串，浏览器下载由 UI 做
  if (format === 'json') return JSON.stringify(logs, null, 2);
  return '\ufeff时间,类型,内容,详情\n' + logs.map(function (l) {
    return new Date(l.t).toISOString() + ',' + l.type + ',"' +
      String(l.msg).replace(/"/g, '""') + '","' +
      (l.extra ? JSON.stringify(l.extra).replace(/"/g, '""') : '') + '"';
  }).join('\n');
}

/* ================= 风控 ================= */
function copyAutoState() {
  var ct = copyTrade();
  if (!ct || typeof ct.getState !== 'function') return null;
  try { var st = ct.getState(); return st && st.auto ? st.auto : null; } catch (e) { return null; }
}
function effectiveRisk() {
  var auto = copyAutoState();
  if (auto && auto.risk) {
    return { risk: Object.assign(clone(DEFAULT_RISK), auto.risk), source: 'copytrade',
             copyHalted: !!auto.halted, copyPositions: (auto.positions || []).length };
  }
  return { risk: Object.assign(clone(DEFAULT_RISK), S.riskOverride || {}), source: 'builtin',
           copyHalted: false, copyPositions: 0 };
}
function setRisk(partial) { // 仅无 CopyTrade 时生效；有 CopyTrade 请改其 auto.risk
  S.riskOverride = Object.assign({}, S.riskOverride || {}, partial || {});
  persist();
  var eff = effectiveRisk();
  log('risk-configure', '内置风控已更新（单笔上限 $' + eff.risk.maxOrderUsd + '，杠杆≤' +
    eff.risk.maxLeverage + 'x，持仓≤' + eff.risk.maxPositions + '，单日熔断 $' +
    eff.risk.dailyLossLimit + '；风控来源：' + (eff.source === 'copytrade' ? 'CopyTrade' : '内置') + '）', eff.risk);
  return { ok: true, risk: eff.risk, source: eff.source };
}
function dirSign(side) { return side === 'long' ? 1 : -1; }
function unrealized(p, mark) {
  if (!mark || !p.entry) return 0;
  return dirSign(p.side) * (mark - p.entry) / p.entry * p.marginUsd * p.leverage;
}
function unrealizedTotal() {
  return S.positions.reduce(function (a, p) {
    return a + unrealized(p, getPriceSafe(p.coin) || p.entry);
  }, 0);
}
function dailyEffectivePnl() { rollDay(); return S.daily.pnl + unrealizedTotal(); }
var MMR = 0.005;
function liqPriceOf(p) {
  if (!(p.entry > 0) || !(p.leverage >= 1)) return null;
  var liq = p.side === 'long' ? p.entry * (1 - 1 / p.leverage + MMR)
                              : p.entry * (1 + 1 / p.leverage - MMR);
  return liq > 0 ? liq : 0;
}
function reservedMargin() {
  return (S.orders || []).reduce(function (a, o) {
    return a + (o.status === 'pending' ? o.marginUsd + (o.reservedFee || 0) : 0);
  }, 0);
}
function accountState() {
  var locked = S.positions.reduce(function (a, p) { return a + p.marginUsd; }, 0);
  var reserved = reservedMargin(), up = unrealizedTotal();
  return { initialBalance: S.account.initialBalance, cash: S.account.cash,
    availableBalance: S.account.cash, lockedMargin: locked, reservedMargin: reserved,
    unrealizedPnl: up, equity: S.account.cash + locked + reserved + up,
    totalPnl: S.account.cash + locked + reserved + up - S.account.initialBalance };
}
function sampleEquity() {
  var a = accountState();
  var pt = { t: now(), equity: a.equity, cash: a.cash, pnl: a.totalPnl };
  var c = S.equityCurve;
  if (c.length && c[c.length - 1].t === pt.t) c[c.length - 1] = pt; else c.push(pt);
  if (c.length > 500) S.equityCurve = c.slice(-500);
  return pt;
}
function riskReasons(o, price) {
  var eff = effectiveRisk(), r = eff.risk, reasons = [];
  rollDay();
  if (S.halted) reasons.push('本引擎已全停/熔断（' + (S.haltReason || 'halted') + '），拒绝下单');
  if (eff.copyHalted) reasons.push('CopyTrade 自动跟单已熔断/一键全停（halted），拒绝下单');
  if (!o.coin) reasons.push('缺币种 coin');
  if (!o.side) reasons.push('方向 side 须为 long/short');
  if (!(o.marginUsd > 0)) reasons.push('保证金 marginUsd 须大于 0');
  if (!(o.leverage >= 1)) reasons.push('杠杆 leverage 须 ≥1');
  if (!(price > 0)) reasons.push('暂无现价（price/getPrice 均为空），无法下单');
  if (o.marginUsd > num(r.maxOrderUsd, DEFAULT_RISK.maxOrderUsd))
    reasons.push('单笔保证金 $' + o.marginUsd + ' 超过单笔上限 $' + r.maxOrderUsd);
  if (o.leverage > num(r.maxLeverage, DEFAULT_RISK.maxLeverage))
    reasons.push('杠杆 ' + o.leverage + 'x 超过杠杆上限 ' + r.maxLeverage + 'x');
  var pendingCount = (S.orders || []).filter(function (x) { return x.status === 'pending'; }).length;
  var openCount = S.positions.length + pendingCount + eff.copyPositions;
  if (openCount >= num(r.maxPositions, DEFAULT_RISK.maxPositions))
    reasons.push('已达最多持仓 ' + r.maxPositions + '（本引擎 ' + S.positions.length +
      ' + 挂单 ' + pendingCount + ' + CopyTrade auto ' + eff.copyPositions + '）');
  if (S.mode === 'sim' && o.marginUsd > 0 &&
      o.marginUsd + o.marginUsd * Math.max(1, o.leverage) * FEE_RATE > S.account.cash)
    reasons.push('模拟可用余额不足（需 $' +
      (o.marginUsd * (1 + Math.max(1, o.leverage) * FEE_RATE)).toFixed(2) +
      '，可用 $' + S.account.cash.toFixed(2) + '）');
  var limit = num(r.dailyLossLimit, 0);
  if (limit > 0 && dailyEffectivePnl() <= -limit)
    reasons.push('已达单日熔断（今日已实现+浮动 $' + dailyEffectivePnl().toFixed(2) +
      ' ≤ -$' + limit + '），拒绝下单');
  /* 限价滑点保护（不利方向）：做多现价高于限价*(1+滑点%) 或做空现价低于限价*(1-滑点%) 拒绝 */
  if (o.limitPrice > 0 && o.maxSlippagePct != null && price > 0) {
    var slip = num(o.maxSlippagePct, 0);
    if (o.side === 'long' && price > o.limitPrice * (1 + slip / 100))
      reasons.push('现价 ' + price + ' 高于限价 ' + o.limitPrice + ' 超滑点容忍 ' + slip + '%，拒绝（防追高插针）');
    if (o.side === 'short' && price < o.limitPrice * (1 - slip / 100))
      reasons.push('现价 ' + price + ' 低于限价 ' + o.limitPrice + ' 超滑点容忍 ' + slip + '%，拒绝（防追空插针）');
  }
  return { reasons: reasons, risk: r, source: eff.source };
}
function checkBreaker() {
  if (S.halted) return false;
  var r = effectiveRisk().risk, limit = num(r.dailyLossLimit, 0);
  if (!(limit > 0)) return false;
  rollDay();
  if (dailyEffectivePnl() > -limit) return false;
  S.halted = true; S.haltReason = '单日熔断（今日亏损达 $' + limit + '）';
  log('halt', '⛔ 单日熔断：今日已实现+浮动 $' + dailyEffectivePnl().toFixed(2) +
    ' 达熔断线 -$' + limit + '，平模拟仓并拒绝新单');
  toast('⛔ 单日熔断已触发，模拟仓已平，今日拒绝新单');
  S.positions.filter(function (p) { return p.mode === 'sim'; }).slice()
    .forEach(function (p) { closeSimPosition(p, getPriceSafe(p.coin) || p.entry, '单日熔断', true); });
  S.positions.filter(function (p) { return p.mode === 'real'; })
    .forEach(function (p) { log('warn', '⚠ 熔断：真实持仓 ' + p.coin + ' 请立即到交易所手动平仓核对', p); });
  persist();
  emit('halt', { reason: S.haltReason });
  return true;
}

/* ================= 持仓呈现 / 平仓 ================= */
function presentPosition(p) {
  var mark = getPriceSafe(p.coin) || p.entry;
  var up = unrealized(p, mark);
  var liq = liqPriceOf(p);
  return Object.assign({}, clone(p), {
    qty: p.entry > 0 ? p.marginUsd * p.leverage / p.entry : 0,
    markPrice: mark, unrealizedPnl: up,
    unrealizedPct: p.marginUsd ? up / p.marginUsd * 100 : 0,
    liquidationPrice: liq,
    liquidationDistancePct: liq != null && mark > 0 ? Math.abs(mark - liq) / mark * 100 : null
  });
}
function closeSimPosition(pos, exitPrice, why, skipBreaker, fraction) {
  var f = fraction == null ? 1 : Math.min(1, Math.max(0.0001, num(fraction, 1)));
  var marginPart = pos.marginUsd * f;
  var gross = unrealized(pos, exitPrice) * f;
  var openFeePart = (pos.openFee || 0) * f;
  var closeFee = marginPart * pos.leverage * FEE_RATE;
  var credit = Math.max(0, marginPart + gross - closeFee); // 强平亏损封顶，现金不为负
  var pnl = credit - marginPart - openFeePart;
  var liquidated = /强平/.test(why || '');
  S.account.cash += credit;
  rollDay(); S.daily.pnl += pnl;
  if (f >= 1) S.positions = S.positions.filter(function (p) { return p.id !== pos.id; });
  else {
    pos.marginUsd -= marginPart; pos.openFee -= openFeePart;
    pos.notionalUsd = pos.marginUsd * pos.leverage;
  }
  var rec = Object.assign({}, clone(pos), {
    marginUsd: marginPart, exitPrice: exitPrice, closeTime: now(), closeReason: why,
    grossPnl: gross, openFee: openFeePart, closeFee: closeFee, pnl: pnl,
    pnlPct: marginPart ? pnl / marginPart * 100 : 0, win: pnl > 0, status: 'closed',
    partial: f < 1, fraction: f, liquidated: liquidated
  });
  S.history.push(rec);
  sampleEquity(); persist();
  log(liquidated ? 'order-liquidation' : 'order-close',
    (liquidated ? '⚠ 模拟强平' : '模拟平仓') + '（' + why + (f < 1 ? '，部分 ' + Math.round(f * 100) + '%' : '') +
    '）' + (pos.side === 'long' ? '做多 ' : '做空 ') + pos.coin +
    ' @ ' + exitPrice + ' 盈亏 $' + pnl.toFixed(2) + '（来源 ' + (pos.source || 'manual') + '）', rec);
  emit('order-close', rec);
  if (liquidated) emit('order-liquidation', rec);
  if (!skipBreaker) checkBreaker();
  return rec;
}
function closePosition(id, price, opts) {
  var pos = S.positions.filter(function (p) { return p.id === id; })[0];
  if (!pos) return { ok: false, reason: '持仓不存在：' + id };
  if (pos.mode === 'real')
    return { ok: false, unverified: true, position: presentPosition(pos),
             reason: '真实持仓请到交易所手动平仓核对（未实盘验证）' };
  opts = opts || {};
  var fraction = opts.fraction != null ? opts.fraction
    : (opts.marginUsd != null ? num(opts.marginUsd, 0) / pos.marginUsd : 1);
  var exit = num(price, null) || getPriceSafe(pos.coin) || pos.entry;
  return { ok: true, record: closeSimPosition(pos, exit, '手动平仓', false, fraction) };
}
function cancelOrder(id, why) {
  var od = (S.orders || []).filter(function (x) { return x.id === id; })[0];
  if (!od || od.status !== 'pending') return { ok: false, reason: '挂单不存在或已结束：' + id };
  od.status = 'cancelled'; od.cancelledAt = now();
  S.account.cash += od.marginUsd + (od.reservedFee || 0);
  sampleEquity(); persist();
  log('order-cancel', '模拟撤单 ' + od.coin + ' ' + od.type + '（' + (why || '手动撤单') + '，保证金已退回）', clone(od));
  emit('order-cancel', clone(od));
  return { ok: true, order: clone(od) };
}
function listOrders(status) {
  return clone((S.orders || []).filter(function (o) { return !status || o.status === status; }));
}
function normalizePrices(prices) {
  var out = {};
  if (!prices) return out;
  if (Array.isArray(prices)) {
    prices.forEach(function (x) {
      var coin = normCoin(x.coin || x.symbol);
      var p = num(x.price != null ? x.price : x.px, null);
      if (coin && p > 0) out[coin] = p;
    });
  } else if (typeof prices === 'object') {
    Object.keys(prices).forEach(function (k) {
      var v = prices[k];
      var p = num(v && typeof v === 'object' ? (v.price != null ? v.price : v.px) : v, null);
      if (p > 0) out[normCoin(k)] = p;
    });
  }
  return out;
}
function closeAll(priceMap) {
  var norm = normalizePrices(priceMap);
  Object.keys(norm).forEach(function (c) { S.lastPrices[c] = { price: norm[c], t: now() }; });
  var records = [], realOpen = [];
  S.positions.slice().forEach(function (p) {
    if (p.mode === 'real') {
      realOpen.push(presentPosition(p));
      log('warn', '⚠ 一键全平：真实持仓 ' + p.coin + ' ' + p.side + ' 请到交易所手动平仓（自动平仓未实盘验证）', p);
    } else {
      records.push(closeSimPosition(p, norm[p.coin] || getPriceSafe(p.coin) || p.entry, '一键全平', true));
    }
  });
  persist();
  log('close-all', '一键全平完成：模拟平仓 ' + records.length + ' 笔，真实持仓待手动平 ' + realOpen.length + ' 笔');
  var result = { ok: true, closed: records.length, records: records, realPositionsNeedManualClose: realOpen };
  emit('close-all', result);
  checkBreaker();
  return result;
}

/* ================= 模式 ================= */
function setMode(mode, confirmOpts) {
  confirmOpts = confirmOpts || {};
  mode = mode === 'real' ? 'real' : 'sim';
  if (mode === 'sim') {
    S.mode = 'sim'; S.realArmed = false;
    if (S.halted && /一键全停/.test(S.haltReason || '')) { S.halted = false; S.haltReason = ''; }
    persist();
    log('mode-change', '已切换到模拟模式（sim，不动真钱）');
    emit('mode-change', { mode: 'sim', realArmed: false });
    return { ok: true, mode: 'sim', realArmed: false };
  }
  /* real：必须输入确认词；confirmed 显式为 false 时同样拒绝 */
  if (confirmOpts.confirmText !== CONFIRM_TEXT || confirmOpts.confirmed === false) {
    log('warn', '真实模式待二次确认（需输入确认词「' + CONFIRM_TEXT + '」），尚未开启');
    return { ok: false, needsConfirmation: true, confirmText: CONFIRM_TEXT, mode: S.mode,
             realArmed: false,
             reason: '真实模式需二次确认：请输入「' + CONFIRM_TEXT + '」。真实下单未实盘验证，可能快速亏损。' };
  }
  S.mode = 'real'; S.realArmed = true;
  if (S.halted && /一键全停/.test(S.haltReason || '')) { S.halted = false; S.haltReason = ''; }
  persist();
  log('mode-change', '⚠ 已切换到真实模式并 armed（真实下单未实盘验证；刷新页面后需重新确认）');
  toast('⚠ 真实模式已开启（未实盘验证）');
  emit('mode-change', { mode: 'real', realArmed: true });
  return { ok: true, mode: 'real', realArmed: true, unverified: true,
           warning: '真实下单未实盘验证；请先在自动跟单中解锁密钥并用测试网验证，逐单到交易所核对。' };
}

/* ================= 核心下单 execute ================= */
function manualRealEntry() {
  var ct = copyTrade();
  if (!ct) return null;
  var names = ['manualOrder', 'placeOrder', 'executeOrder', 'manualTrade'];
  for (var i = 0; i < names.length; i++) {
    if (typeof ct[names[i]] === 'function') return { fn: ct[names[i]], ctx: ct, name: names[i] };
    if (ct.auto && typeof ct.auto[names[i]] === 'function')
      return { fn: ct.auto[names[i]], ctx: ct.auto, name: 'auto.' + names[i] };
  }
  return null;
}
async function execute(order) {
  order = order || {};
  var o = {
    coin: normCoin(order.coin || order.symbol),
    side: normSide(order.side),
    marginUsd: num(order.marginUsd != null ? order.marginUsd : order.amountUsd, 0),
    leverage: num(order.leverage, 1),
    source: order.source || 'manual',
    stopLossPct: order.stopLossPct == null ? null : num(order.stopLossPct, null),
    takeProfitPct: order.takeProfitPct == null ? null : num(order.takeProfitPct, null),
    limitPrice: num(order.limitPrice != null ? order.limitPrice
      : (order.type === 'limit' ? order.price : null), null),
    triggerPrice: num(order.triggerPrice != null ? order.triggerPrice
      : (order.type === 'stop' ? order.price : null), null),
    type: ['market','limit','stop'].indexOf(order.type) >= 0 ? order.type : 'market',
    expiresAt: order.expiresAt ? num(order.expiresAt, null) : null,
    maxSlippagePct: order.maxSlippagePct == null ? null : num(order.maxSlippagePct, null)
  };
  var price = num(order.price, null) || (o.coin ? getPriceSafe(o.coin) : null);
  /* 限价/触发单无现价时以挂单价做风控校验（撮合等 updatePrices） */
  if (!(price > 0) && o.type !== 'market') price = o.limitPrice || o.triggerPrice;
  if (o.type === 'limit' && !(o.limitPrice > 0))
    return { ok: false, reason: '限价单需 limitPrice > 0' };
  if (o.type === 'stop' && !(o.triggerPrice > 0))
    return { ok: false, reason: '触发单需 triggerPrice > 0' };
  if (o.coin && price > 0) S.lastPrices[o.coin] = { price: price, t: now() };

  var check = riskReasons(o, price);
  if (check.reasons.length) {
    var reason = check.reasons.join('；');
    log('order-reject', '拒绝下单 ' + (o.coin || '?') + '（来源 ' + o.source + '）：' + reason,
        Object.assign({}, o, { price: price }));
    emit('order-reject', { order: o, price: price, reasons: check.reasons });
    return { ok: false, reason: reason, reasons: check.reasons };
  }
  var risk = check.risk;
  var slPct = o.stopLossPct == null ? num(risk.stopLossPct, 0) : o.stopLossPct;
  var tpPct = o.takeProfitPct == null ? num(risk.takeProfitPct, 0) : o.takeProfitPct;

  if (S.mode === 'real') {
    if (!S.realArmed) {
      var r1 = '真实模式未 armed：请先 setMode(\'real\', {confirmText:\'' + CONFIRM_TEXT + '\'}) 二次确认（刷新后需重新确认）';
      log('order-reject', '拒绝真实下单 ' + o.coin + '：' + r1, o);
      return { ok: false, unverified: true, reason: r1 };
    }
    var entry = manualRealEntry();
    if (!entry) {
      /* autocopy.js 未对外暴露手动真实下单接口（placeRealOrder 为内部函数），如实返回，不伪造成功 */
      var r2 = '真实下单未实盘验证且需在自动跟单中解锁密钥：当前 CopyTrade 未暴露手动真实下单接口，' +
        '本单未发送。请切回模拟模式，或在自动跟单中解锁密钥后用测试网验证真实路径，逐单到交易所核对。';
      log('warn', '⚠ 真实下单未发送 ' + o.coin + '：' + r2, o);
      toast('⚠ 真实下单未实盘验证，本单未发送');
      emit('order-reject', { order: o, price: price, reasons: [r2], unverified: true });
      return { ok: false, unverified: true, reason: r2 };
    }
    try {
      var res = await entry.fn.call(entry.ctx, Object.assign({}, o, {
        price: price, stopLossPct: slPct, takeProfitPct: tpPct,
        confirmed: true, confirmText: CONFIRM_TEXT })); // realArmed 已在本引擎二次确认
      var ok = !!(res && res.ok);
      log(ok ? 'real-open' : 'order-reject',
        (ok ? '⚠ 真实下单请求已发送（经 CopyTrade.' + entry.name + '，未实盘验证，请立即到交易所核对） '
            : '真实下单被拒绝（CopyTrade.' + entry.name + '） ') +
        o.coin + ' $' + o.marginUsd + (res && res.reason ? '：' + res.reason : ''), o);
      var tracked = null;
      if (ok) { // 本地跟踪真实仓（供全平/killAll 提醒手动核对；不代表交易所已成交）
        tracked = {
          id: (res.position && res.position.id) || uid('otreal_'), book: 'ordertools',
          mode: 'real', status: 'open', coin: o.coin, side: o.side,
          marginUsd: o.marginUsd, leverage: o.leverage, notionalUsd: o.marginUsd * o.leverage,
          entry: price, entryPrice: price, markPrice: price,
          stopLossPct: slPct, takeProfitPct: tpPct,
          stopPrice: slPct > 0 ? (o.side === 'long' ? price * (1 - slPct / 100) : price * (1 + slPct / 100)) : null,
          takePrice: tpPct > 0 ? (o.side === 'long' ? price * (1 + tpPct / 100) : price * (1 - tpPct / 100)) : null,
          openFee: 0, source: o.source, openTime: now(), exchangeOrder: res.exchangeOrder || null
        };
        S.positions.push(tracked); persist();
      }
      return { ok: ok, unverified: true, mode: 'real',
               position: tracked ? presentPosition(tracked) : (res && res.position),
               reason: res && res.reason };
    } catch (e) {
      log('error', '真实下单失败 ' + o.coin + '：' + (e.message || e), o);
      return { ok: false, unverified: true, reason: String(e.message || e) };
    }
  }

  /* sim 挂单：限价未穿越 / 触发未到达时预留保证金等待撮合 */
  var markNow = o.coin ? getPriceSafe(o.coin) : null;
  var marketable = o.type === 'market' ||
    (o.type === 'limit' && markNow > 0 &&
      ((o.side === 'long' && markNow <= o.limitPrice) || (o.side === 'short' && markNow >= o.limitPrice))) ||
    (o.type === 'stop' && markNow > 0 &&
      ((o.side === 'long' && markNow >= o.triggerPrice) || (o.side === 'short' && markNow <= o.triggerPrice)));
  if (!marketable) {
    var rFee = o.marginUsd * o.leverage * FEE_RATE;
    S.account.cash -= (o.marginUsd + rFee);
    var od = { id: uid('otord_'), type: o.type, status: 'pending', coin: o.coin, side: o.side,
      marginUsd: o.marginUsd, leverage: o.leverage, limitPrice: o.limitPrice,
      triggerPrice: o.triggerPrice, stopLossPct: slPct, takeProfitPct: tpPct,
      reservedFee: rFee, source: o.source, createdAt: now(), expiresAt: o.expiresAt };
    S.orders.push(od); sampleEquity(); persist();
    log('order-pending', '模拟挂单 ' + o.type + ' ' + (o.side === 'long' ? '做多 ' : '做空 ') + o.coin +
      ' 保证金 $' + o.marginUsd.toFixed(2) + ' ' + o.leverage + 'x @ ' +
      (o.limitPrice || o.triggerPrice) + '（已预留保证金，来源 ' + o.source + '）', clone(od));
    emit('order-pending', clone(od));
    return { ok: true, mode: 'sim', pending: true, order: clone(od) };
  }
  if (o.type === 'limit') price = o.limitPrice; // 保守按限价成交
  /* sim：开模拟仓（同步完成，调用方不 await 也已落仓） */
  var fee = o.marginUsd * o.leverage * FEE_RATE;
  S.account.cash -= (o.marginUsd + fee);
  var pos = {
    id: uid('ot_'), book: 'ordertools', mode: 'sim', status: 'open',
    coin: o.coin, side: o.side, marginUsd: o.marginUsd, leverage: o.leverage,
    notionalUsd: o.marginUsd * o.leverage,
    entry: price, entryPrice: price, markPrice: price,
    stopLossPct: slPct, takeProfitPct: tpPct,
    stopPrice: slPct > 0 ? (o.side === 'long' ? price * (1 - slPct / 100) : price * (1 + slPct / 100)) : null,
    takePrice: tpPct > 0 ? (o.side === 'long' ? price * (1 + tpPct / 100) : price * (1 - tpPct / 100)) : null,
    openFee: fee, feeEstimate: fee * 2,
    source: o.source, openTime: now(), unrealizedPnl: 0, unrealizedPct: 0
  };
  pos.qty = price > 0 ? o.marginUsd * o.leverage / price : 0;
  pos.liquidationPrice = liqPriceOf(pos);
  S.positions.push(pos);
  sampleEquity(); persist();
  log('order-open', '模拟开仓 ' + (o.side === 'long' ? '做多 ' : '做空 ') + o.coin +
    ' 保证金 $' + o.marginUsd.toFixed(2) + ' ' + o.leverage + 'x @ ' + price +
    (pos.stopPrice ? ' 止损 ' + pos.stopPrice.toFixed(4) : '') +
    (pos.takePrice ? ' 止盈 ' + pos.takePrice.toFixed(4) : '') +
    '（来源 ' + o.source + '，手续费估算 $' + pos.feeEstimate.toFixed(4) + '）', pos);
  var presented = presentPosition(pos);
  emit('order-open', presented);
  return { ok: true, mode: 'sim', position: presented };
}

/* ================= 价格更新：止损/止盈/熔断/趋势线 ================= */
async function updatePrices(prices) {
  var norm = normalizePrices(prices);
  Object.keys(norm).forEach(function (c) { S.lastPrices[c] = { price: norm[c], t: now() }; });
  var events = [];
  /* 挂单撮合：限价穿越按限价成交，触发单按现价成交 */
  for (var oi = 0; oi < S.orders.length; oi++) {
    var od = S.orders[oi];
    if (od.status !== 'pending') continue;
    if (od.expiresAt && now() > od.expiresAt) {
      cancelOrder(od.id, '挂单过期');
      events.push({ why: '过期撤单', order: clone(od) });
      continue;
    }
    var om = norm[od.coin]; if (om == null) continue;
    var hit = od.type === 'limit'
      ? (od.side === 'long' ? om <= od.limitPrice : om >= od.limitPrice)
      : (od.side === 'long' ? om >= od.triggerPrice : om <= od.triggerPrice);
    if (!hit) continue;
    od.status = 'filled'; od.filledAt = now();
    od.fillPrice = od.type === 'limit' ? od.limitPrice : om;
    S.account.cash += od.marginUsd + (od.reservedFee || 0); // 退回预留后走正常开仓扣款
    var fillRes = await execute({ coin: od.coin, side: od.side, marginUsd: od.marginUsd,
      leverage: od.leverage, price: od.fillPrice, source: od.source || 'pending',
      stopLossPct: od.stopLossPct, takeProfitPct: od.takeProfitPct });
    od.positionId = fillRes.position ? fillRes.position.id : null;
    if (!fillRes.ok) { // 风控拒绝则保证金留在现金（已退回），挂单作废并记录
      od.status = 'failed'; od.reason = fillRes.reason;
    }
    persist();
    events.push({ why: od.type === 'limit' ? '限价成交' : '触发成交', order: clone(od), result: fillRes });
  }
  S.positions.slice().forEach(function (p) {
    if (p.mode !== 'sim') return;
    var mark = norm[p.coin]; if (mark == null) return;
    var liq = liqPriceOf(p);
    if (liq != null && ((p.side === 'long' && mark <= liq) || (p.side === 'short' && mark >= liq))) {
      events.push({ why: '强平模拟', record: closeSimPosition(p, liq, '强平模拟', true) });
      return;
    }
    var why = null;
    /* 1e-9 相对容差，避免止盈价浮点误差（如 110.00000000000001）导致到价不触发 */
    if (p.stopPrice != null && ((p.side === 'long' && mark <= p.stopPrice * (1 + 1e-9)) ||
        (p.side === 'short' && mark >= p.stopPrice * (1 - 1e-9)))) why = '止损';
    else if (p.takePrice != null && ((p.side === 'long' && mark >= p.takePrice * (1 - 1e-9)) ||
        (p.side === 'short' && mark <= p.takePrice * (1 + 1e-9)))) why = '止盈';
    if (why) events.push({ why: why, record: closeSimPosition(p, mark, why, true) });
  });
  checkBreaker();
  var trendTriggered = await evaluateTrendOrders(norm);
  if (S.positions.length || S.equityCurve.length) sampleEquity();
  persist();
  return { ok: true, events: events, trendTriggered: trendTriggered,
           halted: S.halted, positions: S.positions.map(presentPosition) };
}

/* ================= 1) 抢新开盘 newListing ================= */
var HL_URL = 'https://api.hyperliquid.xyz/info';
var BN_URL = 'https://data-api.binance.vision/api/v3/exchangeInfo';
function nlConfig() { return S.newListing.config; }
function nlConfigure(cfg) {
  cfg = cfg || {};
  var c = nlConfig();
  ['autoTrigger', 'marginUsd', 'leverage', 'limitPrice', 'maxDeviationPct',
   'maxSlippagePct', 'pollIntervalMs'].forEach(function (k) {
    if (cfg[k] !== undefined) c[k] = cfg[k];
  });
  if (cfg.side !== undefined) c.side = normSide(cfg.side) || c.side;
  if (cfg.watchCoins !== undefined)
    c.watchCoins = (cfg.watchCoins || []).map(normCoin).filter(Boolean);
  if (cfg.enabled !== undefined) c.enabled = !!cfg.enabled;
  persist();
  log('new-listing-configure', '抢新开盘参数已更新（启用 ' + c.enabled + '，自动触发 ' + c.autoTrigger +
    '，保证金 $' + c.marginUsd + '，' + c.leverage + 'x，' + c.side +
    (c.limitPrice ? '，限价 ' + c.limitPrice + '，偏离上限 ' + c.maxDeviationPct + '%' : '') +
    (c.watchCoins.length ? '，关注 ' + c.watchCoins.join('/') : '') + '）', clone(c));
  if (c.enabled && !monitoring) nlStartMonitor();       // 启用即开始轮询（首次只建基线）
  if (!c.enabled && monitoring) nlStopMonitor();
  return { ok: true, config: clone(c) };
}
function nlArm(coinOrCfg, maybeCfg) {
  var cfg = {};
  if (coinOrCfg && typeof coinOrCfg === 'object') cfg = coinOrCfg;
  else if (coinOrCfg) cfg.coin = coinOrCfg;
  if (maybeCfg) cfg = Object.assign(cfg, maybeCfg);
  var coin = normCoin(cfg.coin || cfg.armedCoin);
  delete cfg.coin; delete cfg.armedCoin;
  if (Object.keys(cfg).length) nlConfigure(cfg);
  var c = nlConfig();
  if (coin) {
    S.newListing.armedCoin = coin;
    if (c.watchCoins.indexOf(coin) < 0) c.watchCoins.push(coin);
  }
  c.autoTrigger = true; c.enabled = true;
  persist();
  log('new-listing-arm', '抢新开盘已预设' + (coin ? '：关注 ' + coin : '（任意新币）') +
    '，保证金 $' + c.marginUsd + '，' + c.leverage + 'x，' + c.side +
    (c.limitPrice ? '，限价 ' + c.limitPrice + '，偏离超 ' + c.maxDeviationPct + '% 拒绝（防插针）' : ''));
  if (!monitoring) nlStartMonitor();
  return { ok: true, armedCoin: S.newListing.armedCoin, config: clone(c), monitoring: monitoring };
}
async function nlTriggerNow(coin, price) {
  coin = normCoin(coin);
  var c = nlConfig();
  var px = num(price, null) || (coin ? getPriceSafe(coin) : null);
  if (!coin) return { ok: false, reason: '缺币种 coin' };
  if (!(px > 0)) {
    var r0 = '暂无 ' + coin + ' 现价，无法抢单（等价格源更新后再试）';
    log('new-listing-reject', '抢新开盘拒绝 ' + coin + '：' + r0);
    return { ok: false, reason: r0 };
  }
  /* 防插针：现价偏离预设限价超 maxDeviationPct 直接拒绝 */
  if (c.limitPrice > 0 && c.maxDeviationPct != null) {
    var dev = Math.abs(px - c.limitPrice) / c.limitPrice * 100;
    if (dev > num(c.maxDeviationPct, 0)) {
      var r1 = '现价 ' + px + ' 偏离预设限价 ' + c.limitPrice + ' 已达 ' + dev.toFixed(2) +
        '%，超过上限 ' + c.maxDeviationPct + '%，拒绝抢单（防插针）';
      log('new-listing-reject', '抢新开盘拒绝 ' + coin + '：' + r1);
      emit('new-listing-reject', { coin: coin, price: px, reason: r1 });
      return { ok: false, reason: r1, deviationPct: dev };
    }
  }
  log('new-listing-trigger', '抢新开盘触发 ' + coin + ' @ ' + px + '（' + c.side + ' $' + c.marginUsd + ' ' + c.leverage + 'x）');
  return execute({
    coin: coin, side: c.side, marginUsd: num(c.marginUsd, 0), leverage: num(c.leverage, 1),
    price: px, source: 'new-listing',
    limitPrice: c.limitPrice, maxSlippagePct: c.maxSlippagePct
  });
}
function fetchFnSafe() {
  if (opts.fetchFn) return opts.fetchFn;
  return typeof fetch !== 'undefined' ? fetch : null;
}
async function fetchJson(f, url, init) {
  var resp = await f(url, init);
  if (resp && typeof resp.json === 'function') {
    if (resp.ok === false) throw new Error('HTTP ' + (resp.status || '?'));
    return resp.json();
  }
  return resp; // 测试 mock 可直接返回数据对象
}
function parseHyperliquid(data) {
  var uni = (data && data.universe) || [];
  return uni.map(function (x) {
    var name = typeof x === 'string' ? x : (x && (x.name || x.coin || x.symbol));
    return name ? { coin: normCoin(name), symbol: String(name).toUpperCase() } : null;
  }).filter(Boolean);
}
function parseBinance(data) {
  var syms = (data && data.symbols) || [];
  return syms.filter(function (x) {
    if (!x || !x.symbol) return false;
    if (x.quoteAsset && x.quoteAsset !== 'USDT') return false;
    if (!/USDT$/.test(x.symbol)) return false;
    if (x.status && x.status !== 'TRADING') return false;
    return true;
  }).map(function (x) { return { coin: normCoin(x.symbol), symbol: String(x.symbol).toUpperCase() }; });
}
function nlCheckNow() {
  if (checkInFlight) return checkInFlight; // 并发调用合并，避免基线竞态/重复事件
  checkInFlight = (async function () {
    var f = fetchFnSafe();
    var nl = S.newListing, errors = [], created = [], baselines = {}, success = 0;
    var sources = [
      { key: 'hyperliquid', label: 'Hyperliquid',
        run: function () {
          return fetchJson(f, HL_URL, { method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ type: 'meta' }) });
        }, parse: parseHyperliquid },
      { key: 'binance', label: 'Binance 现货',
        run: function () { return fetchJson(f, BN_URL, { method: 'GET' }); },
        parse: parseBinance }
    ];
    if (!f) {
      nl.lastError = 'fetch 不可用（当前环境无 fetch 且未注入 fetchFn）';
      nl.lastCheckAt = now(); persist();
      if (lastMonitorErrKey !== 'nofetch') {
        lastMonitorErrKey = 'nofetch';
        log('new-listing-error', '抢新开盘检查失败：' + nl.lastError);
      }
      return { ok: false, reason: nl.lastError, newCoins: [], events: [],
               knownCount: nl.known.length, errors: [nl.lastError] };
    }
    for (var i = 0; i < sources.length; i++) {
      var src = sources[i];
      try {
        var list = src.parse(await src.run());
        success++;
        var knownSet = {};
        nl.known.forEach(function (k) { knownSet[k] = true; });
        var isBaseline = !nl.baselineBySource[src.key];
        baselines[src.key] = isBaseline;
        var fresh = [];
        list.forEach(function (item) {
          var key = src.key + ':' + item.symbol;
          if (!knownSet[key]) { knownSet[key] = true; nl.known.push(key); fresh.push(item); }
        });
        if (isBaseline) {
          nl.baselineBySource[src.key] = true;
          log('new-listing-baseline', '抢新开盘基线已建立（' + src.label + ' ' + list.length +
            ' 个，首次只建基线不误报）');
        } else {
          fresh.forEach(function (item) {
            var ev = { id: uid('nl_'), t: now(), source: src.key, coin: item.coin,
                       symbol: item.symbol, autoResult: null };
            nl.events.unshift(ev);
            created.push(ev);
            log('new-listing', '🆕 新币上线（' + src.label + '）：' + item.symbol, ev);
            toast('🆕 新币上线（' + src.label + '）：' + item.symbol);
            emit('new-listing', clone(ev));
          });
        }
      } catch (e) {
        errors.push(src.label + '：' + (e.message || e));
      }
    }
    nl.lastCheckAt = now();
    nl.lastError = errors.length ? errors.join('；') : null;
    if (errors.length) {
      var key = errors.join('|');
      if (lastMonitorErrKey !== key) { // 同一错误不刷屏
        lastMonitorErrKey = key;
        log('new-listing-error', '抢新开盘检查部分失败：' + nl.lastError + '（不影响其他功能）');
      }
    } else lastMonitorErrKey = '';
    persist();

    /* 自动触发：关注名单为空=任意新币；非空=只抢名单内（含 arm 的币） */
    var c = nlConfig();
    if (c.autoTrigger && created.length) {
      for (var j = 0; j < created.length; j++) {
        var ev2 = created[j];
        var watched = !c.watchCoins.length || c.watchCoins.indexOf(ev2.coin) >= 0 ||
                      S.newListing.armedCoin === ev2.coin;
        if (!watched) {
          ev2.autoResult = { ok: false, reason: ev2.coin + ' 不在关注名单，未自动抢单' };
          continue;
        }
        var res = await nlTriggerNow(ev2.coin);
        ev2.autoResult = { ok: !!res.ok, reason: res.reason || null,
                           positionId: res.position ? res.position.id : null,
                           unverified: !!res.unverified };
      }
      persist();
    }
    return { ok: success > 0, baseline: baselines, newCoins: clone(created),
             events: clone(created), knownCount: nl.known.length, errors: errors };
  })();
  var clear = function () { checkInFlight = null; };
  checkInFlight.then(clear, clear);
  return checkInFlight;
}
async function nlStartMonitor(arg) {
  var intervalMs = num(arg && typeof arg === 'object' ? arg.intervalMs : arg, null) ||
                   num(nlConfig().pollIntervalMs, 30000);
  nlConfig().enabled = true;
  if (monitoring) { persist(); return { ok: true, monitoring: true, alreadyRunning: true }; }
  monitoring = true;
  monitorTimer = setIntervalSafe(function () { nlCheckNow().catch(function () {}); }, intervalMs);
  persist();
  log('new-listing-monitor', '抢新开盘监控已开启（每 ' + Math.round(intervalMs / 1000) +
    ' 秒轮询 Hyperliquid + Binance 现货；首次只建基线）');
  var initial = null;
  try { initial = await nlCheckNow(); } catch (e) { initial = { ok: false, reason: String(e.message || e) }; }
  return { ok: true, monitoring: monitoring, intervalMs: intervalMs, initial: initial };
}
function nlStopMonitor() {
  if (monitorTimer != null) clearIntervalSafe(monitorTimer);
  monitorTimer = null; monitoring = false;
  nlConfig().enabled = false;
  persist();
  log('new-listing-monitor', '抢新开盘监控已停止');
  return { ok: true, monitoring: false };
}

/* ================= 2) 趋势线下单 trend ================= */
function normTime(t) {
  var n = num(t, null);
  if (n == null) return null;
  return n > 0 && n < 1e11 ? n * 1000 : n; // 秒级时间戳自动转毫秒
}
function trendAdd(spec) {
  spec = spec || {};
  var type = spec.type === 'hline' ? 'hline' : 'trend';
  var p1 = spec.p1 || {}, p2 = spec.p2 || spec.p1 || {};
  var order = {
    id: uid('trend_'), coin: normCoin(spec.coin || spec.symbol), type: type,
    p1: { t: normTime(p1.t) || now(), price: num(p1.price, null) },
    p2: { t: normTime(p2.t) || now(), price: num(p2.price, null) },
    side: normSide(spec.side) || 'long',
    marginUsd: num(spec.marginUsd != null ? spec.marginUsd : spec.amountUsd, 0),
    leverage: num(spec.leverage, 1),
    trigger: ['touch', 'break_up', 'break_down'].indexOf(spec.trigger) >= 0 ? spec.trigger : 'touch',
    stopLossPct: spec.stopLossPct == null ? null : num(spec.stopLossPct, null),
    takeProfitPct: spec.takeProfitPct == null ? null : num(spec.takeProfitPct, null),
    repeat: !!spec.repeat, enabled: spec.enabled !== false,
    expiresAt: spec.expiresAt ? normTime(spec.expiresAt) : null,
    status: 'active', createdAt: now(),
    triggerCount: 0, lastTriggeredAt: null, lastTrigger: null, triggers: [],
    lastPrice: null, lastLinePrice: null, lastSide: null
  };
  if (!order.coin) return { ok: false, reason: '缺币种 coin' };
  if (!(order.p1.price > 0) || !(order.p2.price > 0))
    return { ok: false, reason: '趋势线需要 p1.price 与 p2.price（hline 只需 p1.price）' };
  if (!(order.marginUsd > 0)) return { ok: false, reason: '保证金 marginUsd 须大于 0' };
  S.trendOrders.push(order);
  persist();
  log('trend-add', '趋势线下单已添加：' + order.coin + ' ' + (type === 'hline' ? '水平线' : '趋势线') +
    ' @ ' + order.p1.price + (type === 'trend' ? ' → ' + order.p2.price : '') +
    '，' + order.trigger + ' 触发 ' + order.side + ' $' + order.marginUsd + ' ' + order.leverage + 'x' +
    (order.repeat ? '（可重复，冷却 60 秒）' : '（一次性）'), order);
  return Object.assign({ ok: true }, clone(order));
}
function trendRemove(id) {
  var before = S.trendOrders.length;
  S.trendOrders = S.trendOrders.filter(function (o) { return o.id !== id; });
  persist();
  if (S.trendOrders.length === before) return { ok: false, reason: '趋势线单不存在：' + id };
  log('trend-remove', '趋势线下单已删除：' + id);
  return { ok: true, remaining: S.trendOrders.length };
}
function trendSetEnabled(id, enabled) {
  var o = S.trendOrders.filter(function (x) { return x.id === id; })[0];
  if (!o) return { ok: false, reason: '趋势线单不存在：' + id };
  o.enabled = !!enabled;
  if (o.enabled) { // 重新启用视为重新武装：清穿越状态与一次性触发标记
    o.status = 'active'; o.lastSide = null; o.lastPrice = null;
  } else o.status = 'disabled';
  persist();
  log('trend-' + (o.enabled ? 'enable' : 'disable'), '趋势线下单已' + (o.enabled ? '启用' : '停用') + '：' + o.coin + ' ' + id);
  return { ok: true, order: clone(o) };
}
function trendLinePrice(o, t) {
  if (o.type === 'hline') return o.p1.price;
  if (o.p2.t === o.p1.t) return o.p2.price;
  return o.p1.price + (o.p2.price - o.p1.price) * (t - o.p1.t) / (o.p2.t - o.p1.t);
}
async function evaluateTrendOrders(norm) {
  var triggered = [], t = now();
  for (var i = 0; i < S.trendOrders.length; i++) {
    var o = S.trendOrders[i];
    if (!o.enabled) continue;
    if (o.expiresAt && t > o.expiresAt) {
      o.enabled = false; o.status = 'expired'; persist();
      log('trend-expired', '趋势线下单已过期停用：' + o.coin + ' ' + o.id);
      continue;
    }
    var price = norm[o.coin];
    if (price == null) continue;
    var line = trendLinePrice(o, t);
    if (!(line > 0)) continue; // 外推到非正价位不触发
    var rel = price > line * 1.001 ? 1 : (price < line * 0.999 ? -1 : 0); // 容差 0.1%
    var prev = o.lastSide;
    var hit = false;
    if (o.trigger === 'touch') hit = rel === 0 && prev !== 0;         // 进入容差带（含首次观测在带内）
    else if (o.trigger === 'break_up') hit = rel === 1 && prev !== 1; // 上破（含首次观测已在上方）
    else if (o.trigger === 'break_down') hit = rel === -1 && prev !== -1;
    o.lastPrice = price; o.lastLinePrice = line; o.lastSide = rel;     // 先消费穿越，避免重复触发
    if (!hit) continue;
    if (o.repeat && o.lastTriggeredAt && t - o.lastTriggeredAt < 60000) {
      log('trend-cooldown', '趋势线触发但在 60 秒冷却内，跳过：' + o.coin + ' 现价 ' + price + ' 线价 ' + line.toFixed(4));
      continue;
    }
    var res = await execute({
      coin: o.coin, side: o.side, marginUsd: o.marginUsd, leverage: o.leverage,
      price: price, source: 'trend',
      stopLossPct: o.stopLossPct, takeProfitPct: o.takeProfitPct
    });
    o.triggerCount++;
    o.lastTriggeredAt = t;
    var rec = { t: t, price: price, linePrice: line, trigger: o.trigger,
                ok: !!res.ok, reason: res.reason || null,
                positionId: res.position ? res.position.id : null };
    o.lastTrigger = rec;
    o.triggers.push(rec);
    if (o.triggers.length > 50) o.triggers = o.triggers.slice(-50);
    if (res.ok && !o.repeat) { o.enabled = false; o.status = 'triggered'; }
    else if (!res.ok) o.status = 'trigger-failed'; // 失败保留启用，等下一次穿越再试（不逐 tick 重试）
    persist();
    log('trend-trigger', '📐 趋势线触发：' + o.coin + ' 现价 ' + price + ' 线价 ' + line.toFixed(4) +
      '（' + o.trigger + '）→ ' + (res.ok ? '已下单 ' + o.side + ' $' + o.marginUsd : '下单失败：' + res.reason), rec);
    toast('📐 趋势线触发 ' + o.coin + (res.ok ? '，已下单' : '，下单失败'));
    var payload = { order: clone(o), price: price, linePrice: line, result: res };
    emit('trend-trigger', payload);
    triggered.push(payload);
  }
  return triggered;
}

/* ================= 3) 三键下单 quick ================= */
var QUICK_ACTIONS = ['long', 'short', 'closeAll', 'split', 'cycleAmount'];
function quickSelectedAmount() {
  var q = S.quick;
  var idx = Math.min(Math.max(0, Math.floor(num(q.amountIndex, 0))), q.amounts.length - 1);
  return q.amounts[idx];
}
function quickGetConfig() {
  return Object.assign(clone(S.quick), { selectedAmount: quickSelectedAmount() });
}
function quickConfigure(cfg) {
  cfg = cfg || {};
  var q = S.quick;
  if (Array.isArray(cfg.amounts)) {
    var amounts = cfg.amounts.map(function (a) { return num(a, 0); }).filter(function (a) { return a > 0; });
    if (amounts.length) q.amounts = amounts;
  }
  if (cfg.amountIndex != null) q.amountIndex = Math.floor(num(cfg.amountIndex, 0));
  if (cfg.selectedAmount != null) {
    var si = q.amounts.indexOf(num(cfg.selectedAmount, -1));
    if (si >= 0) q.amountIndex = si;
  }
  q.amountIndex = Math.min(Math.max(0, q.amountIndex), q.amounts.length - 1);
  if (cfg.leverage != null) q.leverage = Math.max(1, num(cfg.leverage, 1));
  if (cfg.confirm != null) q.confirm = !!cfg.confirm;
  if (cfg.keys && typeof cfg.keys === 'object') {
    Object.keys(cfg.keys).forEach(function (a) {
      var k = String(cfg.keys[a] || '').toLowerCase();
      if (k) { q.keys[a] = k; q.actions[k] = a; }
    });
  }
  if (cfg.actions && typeof cfg.actions === 'object') {
    Object.keys(cfg.actions).forEach(function (k) {
      var v = cfg.actions[k];
      if (QUICK_ACTIONS.indexOf(v) >= 0) {          // {键: 动作}，如 {r:'split'}
        q.actions[String(k).toLowerCase()] = v;
        if (q.keys[v] === undefined) q.keys[v] = String(k).toLowerCase();
      } else if (QUICK_ACTIONS.indexOf(k) >= 0 && typeof v === 'string') { // {动作: 键}
        q.keys[k] = v.toLowerCase(); q.actions[v.toLowerCase()] = k;
      }
    });
  }
  persist();
  log('quick-configure', '三键下单参数已更新（档位 $' + q.amounts.join('/$') + '，当前 $' +
    quickSelectedAmount() + '，' + q.leverage + 'x，防误触确认 ' + (q.confirm ? '开' : '关') +
    '，键位 ' + JSON.stringify(q.keys) + '）', quickGetConfig());
  return { ok: true, config: quickGetConfig() };
}
async function quickPress(action, pressOpts) {
  pressOpts = pressOpts || {};
  var q = S.quick;
  var act = action;
  if (act === 'close') act = 'closeAll';
  if (QUICK_ACTIONS.indexOf(act) < 0) { // 传的是键位字符，按映射解析
    var key = String(action || '').toLowerCase();
    act = q.actions[key] || null;
    if (!act) {
      Object.keys(q.keys).forEach(function (a) { if (q.keys[a] === key) act = a; });
    }
  }
  if (!act || QUICK_ACTIONS.indexOf(act) < 0)
    return { ok: false, reason: '未知三键动作：' + action + '（支持 long/short/closeAll/split 或已映射键位）' };
  if (pressOpts.amountIndex != null) {
    q.amountIndex = Math.min(Math.max(0, Math.floor(num(pressOpts.amountIndex, 0))), q.amounts.length - 1);
    persist();
  }
  var coin = normCoin(pressOpts.coin) || getSymbolSafe();
  var amount = num(pressOpts.marginUsd != null ? pressOpts.marginUsd :
               (pressOpts.amountUsd != null ? pressOpts.amountUsd : pressOpts.amount), null) ||
               quickSelectedAmount();
  var leverage = num(pressOpts.leverage, q.leverage);
  if (q.confirm && !pressOpts.confirmed) {
    var need = { ok: false, needsConfirm: true, action: act, coin: coin,
                 amountUsd: amount, leverage: leverage,
                 reason: '防误触确认已开启：请确认' +
                   (act === 'closeAll' ? '一键全平' : act === 'split' ? '智能拆单' :
                    (act === 'long' ? '做多 ' : '做空 ') + (coin || '') + ' $' + amount + ' ' + leverage + 'x') +
                   ' 后再执行（传 confirmed:true）' };
    log('quick-confirm', '三键下单待防误触确认：' + act + ' ' + (coin || '') + ' $' + amount);
    emit('quick-confirm', need);
    return need;
  }
  var result;
  if (act === 'cycleAmount') {
    q.amountIndex = (q.amountIndex + 1) % q.amounts.length; persist();
    result = { ok: true, action: act, config: quickGetConfig(),
               amountUsd: quickSelectedAmount() };
    emit('quick', result);
    return result;
  }
  if (act === 'long' || act === 'short') {
    if (!coin) return { ok: false, action: act, reason: '缺币种 coin 且 getSymbol 无结果' };
    result = await execute({
      coin: coin, side: act, marginUsd: amount, leverage: leverage,
      price: num(pressOpts.price, null), source: 'quick',
      stopLossPct: pressOpts.stopLossPct, takeProfitPct: pressOpts.takeProfitPct,
      limitPrice: pressOpts.limitPrice, maxSlippagePct: pressOpts.maxSlippagePct
    });
    result = Object.assign({}, result, { action: act, coin: coin, amountUsd: amount, leverage: leverage });
  } else if (act === 'closeAll') {
    var priceMap = pressOpts.priceMap || null;
    if (!priceMap && coin && pressOpts.price != null) { priceMap = {}; priceMap[coin] = pressOpts.price; }
    result = Object.assign({}, closeAll(priceMap), { action: 'closeAll', coin: coin });
  } else { // split
    var spec = pressOpts.split || {
      coin: coin, side: pressOpts.side || 'long',
      totalUsd: num(pressOpts.totalUsd, amount), parts: num(pressOpts.parts, 3),
      intervalSec: num(pressOpts.intervalSec, 10), strategy: pressOpts.strategy || 'equal',
      leverage: leverage, maxDeviationPct: pressOpts.maxDeviationPct,
      refPrice: pressOpts.refPrice != null ? pressOpts.refPrice : pressOpts.price
    };
    var job = splitStart(spec);
    result = job && job.id
      ? { ok: true, action: 'split', coin: spec.coin, job: job }
      : { ok: false, action: 'split', coin: spec.coin, reason: (job && job.reason) || '拆单启动失败' };
  }
  log('quick', '三键下单回执：' + act + (coin ? ' ' + coin : '') + ' $' + amount +
    ' → ' + (result.ok ? '成功' : '失败：' + (result.reason || '')));
  emit('quick', result);
  return result;
}

/* ================= 4) 智能拆单 split ================= */
function splitPlanAmounts(total, parts, strategy) {
  var amounts = [], i;
  if (strategy === 'random') {
    var weights = [], sumW = 0;
    for (i = 0; i < parts; i++) {
      var w = opts.randomFn ? num(opts.randomFn(), 0) : Math.random();
      w = Math.max(0.01, w); weights.push(w); sumW += w;
    }
    var acc = 0;
    for (i = 0; i < parts - 1; i++) {
      var a = round6(total * weights[i] / sumW);
      amounts.push(a); acc += a;
    }
    amounts.push(round6(total - acc)); // 最后一笔补齐，总和严格等于总额
  } else { // equal / twap / iceberg 均等额（差异在节奏与露出量）
    var each = round6(total / parts), acc2 = 0;
    for (i = 0; i < parts - 1; i++) { amounts.push(each); acc2 += each; }
    amounts.push(round6(total - acc2));
  }
  return amounts;
}
function splitRecompute(job) {
  var filled = 0, filledUsd = 0, weighted = 0, done = 0, skipped = 0, failed = 0, cancelled = 0;
  job.details.forEach(function (d) {
    if (d.status === 'done') {
      filled++; done++; filledUsd += d.amountUsd;
      if (d.price > 0) weighted += d.price * d.amountUsd;
    } else if (d.status === 'skipped') { skipped++; done++; }
    else if (d.status === 'failed') { failed++; done++; }
    else if (d.status === 'cancelled') cancelled++;
  });
  job.progress = {
    done: done, total: job.details.length, filled: filled,
    skipped: skipped, failed: failed, cancelled: cancelled,
    filledUsd: round6(filledUsd),
    remainingUsd: round6(Math.max(0, job.totalUsd - filledUsd)),
    avgPrice: filledUsd > 0 ? weighted / filledUsd : null
  };
  return job.progress;
}
function splitSnapshot(job) { var s = clone(job); return s; }
function splitFind(id) { return S.splitJobs.filter(function (j) { return j.id === id; })[0] || null; }
function splitSchedule(job, delayMs) {
  if (splitTimers[job.id] != null) clearTimeoutSafe(splitTimers[job.id]);
  splitTimers[job.id] = setTimeoutSafe(function () {
    delete splitTimers[job.id];
    splitRunPart(job.id);
  }, Math.max(0, delayMs));
}
async function splitRunPart(id) {
  var job = splitFind(id);
  if (!job || job.status !== 'running') return;
  var detail = null;
  for (var i = 0; i < job.details.length; i++) {
    if (job.details[i].status === 'pending') { detail = job.details[i]; break; }
  }
  if (!detail) { splitFinish(job); return; }
  var price = getPriceSafe(job.coin);
  detail.executedAt = now();
  if (job.refPrice > 0 && job.maxDeviationPct != null && price > 0) {
    var dev = Math.abs(price - job.refPrice) / job.refPrice * 100;
    if (dev > num(job.maxDeviationPct, 0)) {
      detail.status = 'skipped'; detail.price = price;
      detail.reason = '现价 ' + price + ' 偏离参考价 ' + job.refPrice + ' 已达 ' + dev.toFixed(2) +
        '%，超过上限 ' + job.maxDeviationPct + '%，跳过该笔';
      splitRecompute(job); persist();
      log('split-skip', '智能拆单跳过第 ' + (detail.index + 1) + '/' + job.details.length +
        ' 笔（' + job.coin + '）：' + detail.reason, { jobId: job.id, detail: clone(detail) });
      emit('split-progress', { job: splitSnapshot(job), detail: clone(detail) });
      splitAfterPart(job);
      return;
    }
  }
  var res = await execute({
    coin: job.coin, side: job.side, marginUsd: detail.amountUsd, leverage: job.leverage,
    price: price, source: 'split',
    stopLossPct: job.stopLossPct, takeProfitPct: job.takeProfitPct
  });
  if (res.ok) {
    detail.status = 'done';
    detail.price = res.position ? res.position.entry : price;
    detail.positionId = res.position ? res.position.id : null;
  } else {
    detail.status = 'failed'; detail.price = price; detail.reason = res.reason || '下单失败';
  }
  splitRecompute(job); persist();
  log('split-part', '智能拆单第 ' + (detail.index + 1) + '/' + job.details.length + ' 笔（' +
    job.strategy + ' ' + job.coin + ' $' + detail.amountUsd +
    (job.strategy === 'iceberg' ? '，露出 $' + detail.displayUsd : '') + '）→ ' +
    (res.ok ? '已成交（模拟）@ ' + detail.price : '失败：' + detail.reason) +
    '；进度 ' + job.progress.done + '/' + job.progress.total +
    '，已填 $' + job.progress.filledUsd +
    (job.progress.avgPrice ? '，均价 ' + job.progress.avgPrice.toFixed(4) : ''),
    { jobId: job.id, detail: clone(detail), progress: clone(job.progress) });
  emit('split-progress', { job: splitSnapshot(job), detail: clone(detail) });
  splitAfterPart(job);
}
function splitAfterPart(job) {
  var pending = job.details.some(function (d) { return d.status === 'pending'; });
  if (!pending) { splitFinish(job); return; }
  if (job.status === 'running') {
    var delay = job.intervalMsEffective;
    if (job.jitterPct > 0) {
      var rnd = opts.randomFn ? num(opts.randomFn(), 0.5) : Math.random();
      delay = Math.max(0, delay * (1 + (rnd * 2 - 1) * job.jitterPct / 100));
    }
    splitSchedule(job, delay);
  }
  // paused/cancelled：不再调度，暂停/取消即时生效（resume 时再调度）
}
function splitFinish(job) {
  if (job.status === 'cancelled') return;
  job.status = 'done'; job.finishedAt = now();
  splitRecompute(job); persist();
  log('split-done', '智能拆单完成（' + job.strategy + ' ' + job.coin + '）：成交 ' +
    job.progress.filled + '/' + job.progress.total + ' 笔，已填 $' + job.progress.filledUsd +
    '/' + job.totalUsd + (job.progress.avgPrice ? '，均价 ' + job.progress.avgPrice.toFixed(4) : '') +
    (job.progress.skipped ? '，跳过 ' + job.progress.skipped + ' 笔' : '') +
    (job.progress.failed ? '，失败 ' + job.progress.failed + ' 笔' : ''), splitSnapshot(job));
  emit('split-done', { job: splitSnapshot(job) });
}
function splitStart(spec) {
  spec = spec || {};
  var coin = normCoin(spec.coin || spec.symbol) || getSymbolSafe();
  var side = normSide(spec.side) || 'long';
  var totalUsd = num(spec.totalUsd != null ? spec.totalUsd : spec.total, 0);
  var parts = Math.floor(num(spec.parts, 0));
  var strategy = ['equal', 'random', 'twap', 'iceberg'].indexOf(spec.strategy) >= 0
    ? spec.strategy : 'equal';
  if (!coin) return { ok: false, reason: '缺币种 coin' };
  if (!(totalUsd > 0)) return { ok: false, reason: '拆单总额 totalUsd 须大于 0' };
  if (!(parts >= 1)) return { ok: false, reason: '拆单份数 parts 须 ≥1' };
  var intervalSec = num(spec.intervalSec, 10);
  var intervalMsEffective = spec.intervalMs != null
    ? Math.max(0, num(spec.intervalMs, 0))          // intervalMs 覆盖，便于测试加速
    : Math.max(0, intervalSec * 1000);
  var refPrice = num(spec.refPrice != null ? spec.refPrice : spec.price, null) || getPriceSafe(coin);
  var amounts = splitPlanAmounts(totalUsd, parts, strategy);
  var displayRatio = Math.min(1, Math.max(0.01, num(spec.displayRatio, 0.2)));
  var jitterPct = Math.max(0, num(spec.jitterPct, 0)); // TWAP 间隔抖动 %
  var t0 = now();
  var details = amounts.map(function (a, i) {
    return {
      index: i, amountUsd: a, marginUsd: a,
      displayUsd: strategy === 'iceberg' ? round6(a * displayRatio) : a, // 冰山只露 displayRatio
      hiddenUsd: strategy === 'iceberg' ? round6(a * (1 - displayRatio)) : 0,
      scheduledAt: t0 + i * intervalMsEffective, // twap 记录计划时间（其余策略同样记录）
      status: 'pending', price: null, positionId: null, reason: null, executedAt: null
    };
  });
  var job = {
    id: uid('split_'), coin: coin, side: side, totalUsd: totalUsd, parts: parts,
    strategy: strategy, leverage: num(spec.leverage, 1),
    intervalSec: intervalSec, intervalMs: spec.intervalMs != null ? num(spec.intervalMs, null) : null,
    intervalMsEffective: intervalMsEffective,
    displayRatio: displayRatio, jitterPct: jitterPct,
    maxDeviationPct: spec.maxDeviationPct == null ? null : num(spec.maxDeviationPct, null),
    refPrice: refPrice,
    stopLossPct: spec.stopLossPct == null ? null : num(spec.stopLossPct, null),
    takeProfitPct: spec.takeProfitPct == null ? null : num(spec.takeProfitPct, null),
    status: 'running', createdAt: t0, startedAt: t0, finishedAt: null,
    details: details, legs: details, progress: null
  };
  splitRecompute(job);
  S.splitJobs.push(job);
  persist();
  log('split-start', '智能拆单已启动（' + strategy + ' ' + side + ' ' + coin + ' 总额 $' + totalUsd +
    ' 分 ' + parts + ' 笔，间隔 ' + (intervalMsEffective / 1000) + ' 秒，' + job.leverage + 'x' +
    (refPrice ? '，参考价 ' + refPrice : '') +
    (job.maxDeviationPct != null ? '，偏离超 ' + job.maxDeviationPct + '% 跳过该笔' : '') + '）',
    splitSnapshot(job));
  emit('split-start', { job: splitSnapshot(job) });
  splitSchedule(job, 0); // 第一笔立即（经定时器，pause/cancel 可即时拦截）
  return Object.assign({ ok: true }, splitSnapshot(job));
}
function splitPlan(spec) { // 纯预览：不下单，返回每笔金额/露出量/计划时间
  spec = spec || {};
  var totalUsd = num(spec.totalUsd != null ? spec.totalUsd : spec.total, 0);
  var parts = Math.floor(num(spec.parts, 0));
  var strategy = ['equal','random','twap','iceberg'].indexOf(spec.strategy) >= 0 ? spec.strategy : 'equal';
  if (!(totalUsd > 0) || !(parts >= 1)) return { ok: false, reason: '需 totalUsd > 0 且 parts ≥ 1' };
  var displayRatio = Math.min(1, Math.max(0.01, num(spec.displayRatio, 0.2)));
  var intervalMs = spec.intervalMs != null ? num(spec.intervalMs, 0) : num(spec.intervalSec, 10) * 1000;
  var amounts = splitPlanAmounts(totalUsd, parts, strategy);
  var t0 = now();
  return { ok: true, strategy: strategy, totalUsd: totalUsd, parts: parts,
    details: amounts.map(function (a, i) {
      return { index: i, amountUsd: a,
        displayUsd: strategy === 'iceberg' ? round6(a * displayRatio) : a,
        scheduledAt: t0 + i * intervalMs };
    }) };
}
function splitPause(id) {
  var job = splitFind(id);
  if (!job) return { ok: false, reason: '拆单任务不存在：' + id };
  if (job.status === 'running') {
    job.status = 'paused';
    if (splitTimers[id] != null) { clearTimeoutSafe(splitTimers[id]); delete splitTimers[id]; }
    persist();
    log('split-pause', '智能拆单已暂停：' + job.coin + '（进度 ' + job.progress.done + '/' + job.progress.total + '）');
    emit('split-pause', { job: splitSnapshot(job) });
  }
  return { ok: true, job: splitSnapshot(job) };
}
function splitResume(id) {
  var job = splitFind(id);
  if (!job) return { ok: false, reason: '拆单任务不存在：' + id };
  if (job.status === 'paused') {
    job.status = 'running'; job.interrupted = false;
    persist();
    log('split-resume', '智能拆单已恢复：' + job.coin + '（进度 ' + job.progress.done + '/' + job.progress.total + '）');
    emit('split-resume', { job: splitSnapshot(job) });
    splitSchedule(job, 0);
  }
  return { ok: true, job: splitSnapshot(job) };
}
function splitCancel(id) {
  var job = splitFind(id);
  if (!job) return { ok: false, reason: '拆单任务不存在：' + id };
  if (job.status === 'running' || job.status === 'paused') {
    job.status = 'cancelled'; job.finishedAt = now();
    if (splitTimers[id] != null) { clearTimeoutSafe(splitTimers[id]); delete splitTimers[id]; }
    job.details.forEach(function (d) { if (d.status === 'pending') d.status = 'cancelled'; });
    splitRecompute(job); persist();
    log('split-cancel', '智能拆单已取消：' + job.coin + '（已成交 ' + job.progress.filled +
      ' 笔 $' + job.progress.filledUsd + '，剩余取消）');
    emit('split-cancel', { job: splitSnapshot(job) });
  }
  return { ok: true, job: splitSnapshot(job) };
}

/* ================= 一键全停 killAll ================= */
function killAll() {
  var pendingCancelled = 0;
  (S.orders || []).filter(function (o) { return o.status === 'pending'; }).slice()
    .forEach(function (o) { if (cancelOrder(o.id, '一键全停').ok) pendingCancelled++; });
  var splitCancelled = 0;
  S.splitJobs.slice().forEach(function (j) {
    if (j.status === 'running' || j.status === 'paused') { splitCancel(j.id); splitCancelled++; }
  });
  var trendDisabled = 0;
  S.trendOrders.forEach(function (o) {
    if (o.enabled) { o.enabled = false; o.status = 'disabled'; trendDisabled++; }
  });
  nlConfig().autoTrigger = false;      // 抢新自动触发关
  if (monitoring) nlStopMonitor();     // 停轮询
  nlConfig().enabled = false;
  var closed = closeAll();             // 平本引擎模拟仓（真实仓提示手动）
  var copyResult = null;
  var ct = copyTrade();
  if (ct && ct.auto && typeof ct.auto.killAll === 'function') {
    try { copyResult = ct.auto.killAll(); }
    catch (e) { log('error', '调用 CopyTrade.auto.killAll() 失败：' + (e.message || e)); }
  }
  S.halted = true; S.haltReason = '一键全停';
  S.realArmed = false;
  persist();
  log('kill', '⛔ 一键全停完成：取消拆单 ' + splitCancelled + ' 个，停用趋势线单 ' + trendDisabled +
    ' 个，抢新自动触发已关，模拟平仓 ' + closed.closed + ' 笔' +
    (copyResult ? '，CopyTrade 已同步全停' : '') +
    '。恢复交易请 setMode(\'sim\') 后重新启用各功能。');
  toast('⛔ 已一键全停（拆单/趋势线/抢新自动触发/模拟仓）');
  var result = { ok: true, closed: closed.closed, records: closed.records,
                 pendingCancelled: pendingCancelled,
                 splitCancelled: splitCancelled, trendDisabled: trendDisabled,
                 realPositionsNeedManualClose: closed.realPositionsNeedManualClose,
                 copyTrade: copyResult };
  emit('kill', result);
  return result;
}
function resume() { // 解除一键全停的 halted（熔断仍由单日亏损检查把关）
  if (S.halted && /一键全停/.test(S.haltReason || '')) {
    S.halted = false; S.haltReason = ''; persist();
    log('resume', '已解除一键全停状态（各功能需手动重新启用）');
  }
  return { ok: true, halted: S.halted };
}

/* ================= 状态 / 初始化 / 重置 ================= */
function getState() {
  rollDay();
  var eff = effectiveRisk();
  return {
    version: 3, mode: S.mode, realArmed: S.realArmed,
    account: accountState(), orders: listOrders(),
    pendingOrders: listOrders('pending'), equityCurve: clone(S.equityCurve),
    halted: S.halted, haltReason: S.haltReason,
    risk: eff.risk, riskSource: eff.source,
    daily: { date: S.daily.date, realizedPnl: S.daily.pnl,
             unrealizedPnl: unrealizedTotal(), effectivePnl: dailyEffectivePnl() },
    positions: S.positions.map(presentPosition),
    history: clone(S.history.slice().reverse()),
    logs: clone(S.logs.slice(0, 200)),
    lastPrices: clone(S.lastPrices),
    newListing: {
      config: clone(nlConfig()), known: S.newListing.known.slice(),
      events: clone(S.newListing.events),
      baselineBySource: clone(S.newListing.baselineBySource),
      baselineDone: !!(S.newListing.baselineBySource.hyperliquid &&
                       S.newListing.baselineBySource.binance),
      armedCoin: S.newListing.armedCoin, monitoring: monitoring,
      lastCheckAt: S.newListing.lastCheckAt, lastError: S.newListing.lastError
    },
    trendOrders: clone(S.trendOrders),
    splitJobs: clone(S.splitJobs),
    quick: quickGetConfig(),
    confirmText: CONFIRM_TEXT,
    disclaimer: '默认模拟；真实下单未实盘验证，不承诺收益。模拟盈亏为估算，真实成交以交易所为准。'
  };
}
function init(initOpts) {
  initOpts = initOpts || {};
  ['getPrice', 'getSymbol', 'onEvent', 'toast', 'fetchFn', 'setTimeoutFn',
   'clearTimeoutFn', 'setIntervalFn', 'clearIntervalFn', 'nowFn', 'randomFn']
    .forEach(function (k) { if (k in initOpts) opts[k] = initOpts[k]; });
  if ('copyTrade' in initOpts) opts.copyTrade = initOpts.copyTrade;
  if (initOpts.risk) setRisk(initOpts.risk);
  log('init', '四功能下单引擎已初始化（模式 ' + S.mode + (S.realArmed ? '，real armed' : '') +
    '；默认模拟，真实下单未实盘验证）');
  return { ok: true, state: getState() };
}
function configureAccount(cfg) {
  cfg = cfg || {};
  if (cfg.initialBalance != null && !S.positions.length && !listOrders('pending').length) {
    S.account.initialBalance = Math.max(0, num(cfg.initialBalance, DEFAULT_ACCOUNT.initialBalance));
    S.account.cash = S.account.initialBalance;
    S.equityCurve = []; sampleEquity(); persist();
    log('account-configure', '模拟账户初始资金已设为 $' + S.account.initialBalance);
  }
  return { ok: true, account: accountState() };
}
function resetAll(initialBalance) { // 测试/用户重置用：清状态与日志（保留 init 注入项）
  Object.keys(splitTimers).forEach(function (id) { clearTimeoutSafe(splitTimers[id]); });
  splitTimers = {};
  if (monitorTimer != null) clearIntervalSafe(monitorTimer);
  monitorTimer = null; monitoring = false; checkInFlight = null; lastMonitorErrKey = '';
  S = freshState();
  if (initialBalance != null) {
    S.account.initialBalance = Math.max(0, num(initialBalance, DEFAULT_ACCOUNT.initialBalance));
    S.account.cash = S.account.initialBalance;
  }
  sampleEquity(); persist();
  log('reset', '四功能下单引擎状态已重置（默认模拟，初始资金 $' + S.account.initialBalance + '）');
  return { ok: true };
}

/* ================= 导出 ================= */
var OrderTools = {
  init: init,
  getState: getState,
  setMode: setMode,
  execute: execute,
  closePosition: closePosition,
  closeAll: closeAll,
  killAll: killAll,
  resume: resume,
  updatePrices: updatePrices,
  setRisk: setRisk,
  getRisk: function () { var e = effectiveRisk(); return { risk: e.risk, source: e.source }; },
  getLogs: getLogs,
  exportLogs: exportLogs,
  on: on,
  resetAll: resetAll,
  CONFIRM_TEXT: CONFIRM_TEXT,
  DEFAULT_RISK: clone(DEFAULT_RISK),
  newListing: {
    configure: nlConfigure, arm: nlArm, triggerNow: nlTriggerNow,
    startMonitor: nlStartMonitor, stopMonitor: nlStopMonitor, checkNow: nlCheckNow,
    getState: function () { return getState().newListing; }
  },
  trend: {
    add: trendAdd, remove: trendRemove, setEnabled: trendSetEnabled,
    list: function () { return clone(S.trendOrders); }
  },
  quick: {
    getConfig: quickGetConfig, configure: quickConfigure, press: quickPress
  },
  split: {
    start: splitStart, pause: splitPause, resume: splitResume, cancel: splitCancel,
    plan: splitPlan,
    get: function (id) { var j = splitFind(id); return j ? splitSnapshot(j) : null; },
    list: function () { return clone(S.splitJobs); }
  },
  cancelOrder: cancelOrder,
  listOrders: listOrders,
  configureAccount: configureAccount,
  getAccount: accountState,
  /* 顶层别名（与命名空间等价，方便 UI 不同接法） */
  startMonitor: nlStartMonitor, stopMonitor: nlStopMonitor,
  checkNewListings: nlCheckNow, triggerNewListing: nlTriggerNow,
  addTrendOrder: trendAdd, removeTrendOrder: trendRemove,
  listTrendOrders: function () { return clone(S.trendOrders); },
  quickPress: quickPress, press: quickPress,
  startSplit: splitStart, pauseSplit: splitPause,
  resumeSplit: splitResume, cancelSplit: splitCancel,
  listSplits: function () { return clone(S.splitJobs); }
};
global.OrderTools = OrderTools;
if (typeof module !== 'undefined' && module.exports) module.exports = OrderTools;
})(typeof window !== 'undefined' ? window : globalThis);
