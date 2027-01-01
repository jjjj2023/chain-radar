/* ═══════════ 链上雷达 ChainRadar v3 · 主界面逻辑（机构终端） ═══════════
   接口约定（并行模块实现，本文件容错调用，缺失时骨架/暂不可用不报错）：
   DataAPI / ChartEngine / SmartMoney / CopyTrade
   布局、自选、周期、指标、标记筛选、面板状态持久化 localStorage。 */
(function () {
'use strict';
var $ = function (id) { return document.getElementById(id); };
var $$ = function (sel, el) { return Array.prototype.slice.call((el || document).querySelectorAll(sel)); };
/* v3.5 空守卫绑定：元素不存在直接跳过，根治 renderMine 类 null onclick 严重错误 */
function onEl(id, fn) { var el = $(id); if (el) el.onclick = fn; return el; }
function load(k, d) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }
function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function num(v) { if (v == null || v === '') return null; var n = Number(v); return isFinite(n) ? n : null; }
function pick(o, keys) { if (!o) return null; for (var i = 0; i < keys.length; i++) if (o[keys[i]] != null) return o[keys[i]]; return null; }
function fmtPrice(n) { n = num(n); if (n == null) return '--'; var a = Math.abs(n);
  if (a >= 10000) return n.toLocaleString('en-US', { maximumFractionDigits: 0 });
  if (a >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 1 });
  if (a >= 10) return n.toFixed(2); if (a >= 1) return n.toFixed(3);
  if (a >= 0.01) return n.toFixed(4);
  if (a > 0) { var d = Math.min(12, Math.max(6, Math.ceil(-Math.log10(a)) + 3));
    return n.toFixed(d); }
  return '0'; }
function fmtUsd(n) { n = num(n); if (n == null) return '--'; var a = Math.abs(n), s = n < 0 ? '-' : '';
  if (a >= 1e9) return s + '$' + (a / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return s + '$' + (a / 1e6).toFixed(2) + 'M';
  if (a >= 1e3) return s + '$' + (a / 1e3).toFixed(1) + 'K';
  return s + '$' + a.toFixed(0); }
function fmtPct(n, d) { n = num(n); if (n == null) return '--'; return (n > 0 ? '+' : '') + n.toFixed(d == null ? 2 : d) + '%'; }
function fmtQty(n) { n = num(n); if (n == null) return '--'; var a = Math.abs(n);
  if (a >= 1e6) return (n / 1e6).toFixed(2) + 'M'; if (a >= 1e3) return (n / 1e3).toFixed(2) + 'K';
  return n.toFixed(a >= 100 ? 1 : a >= 1 ? 3 : 5); }
function cls(n) { n = num(n); return n > 0 ? 'up' : n < 0 ? 'down' : ''; }
function shortAddr(a) { a = String(a || ''); return a.length > 12 ? a.slice(0, 6) + '…' + a.slice(-4) : a; }
function timeStr(t) { var d = new Date(t); if (isNaN(d)) return '--';
  return d.toLocaleTimeString('zh-CN', { hour12: false }); }
function dateTimeStr(t) { var d = new Date(t); if (isNaN(d)) return '--';
  return d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }); }
var toastTimer = null;
function toast(msg) { var now = Date.now();
  if (toast._last === msg && now - (toast._at || 0) < 60000) return; /* 同文案1分钟内不重复弹 */
  toast._last = msg; toast._at = now;
  var t = $('toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.classList.remove('show'); }, 3000); }
/* v3.51 存储安全阀提示：真写满降级清理时中文提示，30分钟最多一次不刷屏 */
var _degradeToastAt = 0;
window.onStorageDegrade = function (d) {
  if (Date.now() - _degradeToastAt < 1800000) return;
  _degradeToastAt = Date.now();
  try { toast(d.text); } catch (e) {}
};
/* v3.51 断网提示降频：VPN抖动时接口反复失败，30分钟最多提醒一次，
   其余时间只看顶栏连接状态，不弹窗刷屏。 */
function netToast(msg) { var now = Date.now();
  if (now - (netToast._at || 0) < 30 * 60 * 1000) return;
  netToast._at = now; toast(msg || '网络不稳（可能与VPN有关），已自动重试，数据为缓存'); }
window.netToast = netToast;
function skeleton(n) { var h = ''; for (var i = 0; i < (n || 5); i++)
  h += '<span class="skl skl-line ' + ['w70', 'w55', 'w40'][i % 3] + '"></span>'; return h; }
function emptyBox(msg) { return '<div class="empty"><svg class="ic"><use href="#i-radar"/></svg><p>' + esc(msg) + '</p></div>'; }
function naBox(what) { return '<div class="empty"><p>' + esc(what) + '暂不可用<br><span class="small">数据模块未就绪或接口无此字段，稍后自动重试</span></p></div>'; }
async function safe(fn, fallback) { try { var r = await fn(); return r == null ? fallback : r; } catch (e) { return fallback; } }

/* ── 设置与状态（布局保存） ── */
var PERIODS = ['1m', '3m', '5m', '15m', '30m', '1h', '4h', '1d'];
var S = load('chainradar.ui.v2', {});
var settings = Object.assign({ cnColors: true, refreshSec: 8, largeUsd: 50000, anomalyLargeUsd: 800000, theme: 'dark', density: 'compact', autoModelExplain: true, aiManagerMode: 'assist' }, S.settings || {});
/* v3.32 聪明钱新开多/开空提醒开关（横幅/声音/震动各自可关，默认开） */
settings.smartOpenAlert = Object.assign({ enabled: true, banner: true, sound: true, vibrate: true }, settings.smartOpenAlert || {});
settings.kronosEndpoint = settings.kronosEndpoint || ''; /* v3.32 Kronos-mini 自备接口（空=未配置） */
var state = {
  symbol: S.symbol || 'BTC', period: S.period || '1h', view: S.view || 'home',
  layout: [1, 2, 3, 4, 5, 6].indexOf(S.layout) >= 0 ? S.layout : 1, cellViewedAt: [0,0,0,0,0,0], alertMarkers: {}, launchMarkers: {}, activeChart: 0, prevLayout: 0, openTabs: S.openTabs || ['BTC','ETH','SOL'], mainSymbol: S.mainSymbol || S.symbol || 'BTC', mainPeriod: S.mainPeriod || S.period || '1h',
  subSymbols: (S.subSymbols || []).concat(['ETH','SOL','HYPE','DOGE','XRP']).slice(0,5), subPeriods: (S.subPeriods || []).concat(['15m','1h','4h','1d','15m']).slice(0,5),
  indicators: (S.indicators || ['MA', 'BOLL', 'VOL', 'VWAP', 'RSI'])
    .filter(function (x) { return x !== 'MACD' && x !== 'KDJ'; }), /* v3.62 删MACD/KDJ重复换皮 */
  markerFilter: S.markerFilter || 'all', markerLimit: S.markerLimit == null ? 300 : S.markerLimit,
  leftSeg: S.leftSeg || 'watch', bottomTab: S.bottomTab || 'positions', bottomCollapsed: !!S.bottomCollapsed,
  tier: 'all', hideMM: false, sortKey: 'pnl', sortDir: -1, bookSeg: 'book', bookPrec: 0,
  leftSort: S.leftSort || 'watch', hideNeutral: S.hideNeutralResetV343 ? !!S.hideNeutral : false, exchangeFilter: S.exchangeFilter || '全部', leftW: Math.max(292, S.leftW || 300), rightW: S.rightW || 336,
  comboFilter: S.comboFilter || (S.exchangeFilter && S.exchangeFilter !== '全部'
    ? { exchanges: [S.exchangeFilter] } : {}),
  bottomH: S.bottomH || 238, briefCollapsed: S.briefCollapsed == null ? true : !!S.briefCollapsed /* v3.62 简报默认折叠，K线回第一屏 */, collapsedSecs: S.collapsedSecs || {},
  chartHeightPct: S.chartHeightPct || 100, aiSignals: S.aiSignals !== false,
  kopt: Object.assign({ preset: 'trend', density: 'sparse', threshold: 70 }, S.kopt || {}, S.koptV37 ? {} : { density: 'sparse' }),
  latencyMs: null, wsState: '连接中', flowItems: [], signalScore: null,
  watchlist: load('chainradar.watchlist.v2', ['BTC', 'ETH', 'SOL', 'HYPE', 'DOGE', 'XRP', 'BNB', 'PEPE']),
  tickers: {}, tickerList: [], prevPrices: {}, deriv: null, prevOI: null, oiBase: {},
  candles: [], markers: [], trades: [], book: null, consensus: null, fng: null,
  leaders: load('chainradar.leadersCache.v1', []), leadersAt: load('chainradar.leadersAt.v1', 0), smartError: '',
  smartActivity: null, smartActivityAt: 0, smartFlowWin: '4h', smartAnomalyState: load('chainradar.smartAnomaly.v39', {}), news: [], alerts: load('chainradar.alerts.v2', []),
  priceAlerts: load('chainradar.priceAlerts.v2', []), unread: 0,
  charts: [null,null,null,null,null,null], chartData: [{},{},{},{},{},{}], drawerAddr: null, connected: false
};
function persist() {
  save('chainradar.ui.v2', { settings: settings, symbol: state.symbol, period: state.period, view: state.view,
    layout: state.layout, openTabs: state.openTabs, mainSymbol: state.mainSymbol, mainPeriod: state.mainPeriod, subSymbols: state.subSymbols, subPeriods: state.subPeriods, indicators: state.indicators,
    markerFilter: state.markerFilter, markerLimit: state.markerLimit, leftSeg: state.leftSeg,
    bottomTab: state.bottomTab, bottomCollapsed: state.bottomCollapsed, leftSort: state.leftSort,
    hideNeutral: state.hideNeutral, hideNeutralResetV343: true, exchangeFilter: state.exchangeFilter, comboFilter: state.comboFilter,
    leftW: state.leftW, rightW: state.rightW, bottomH: state.bottomH,
    chartHeightPct: state.chartHeightPct, aiSignals: state.aiSignals, kopt: state.kopt,
    briefCollapsed: state.briefCollapsed, collapsedSecs: state.collapsedSecs, koptV37: true });
  save('chainradar.watchlist.v2', state.watchlist);
  if (window.ChainRadarNative && settings.nativeMonitor) syncNativeConfig();
}
function applyColors() { document.body.classList.toggle('intl', !settings.cnColors);
  $$('#colorSeg button').forEach(function (b) { b.classList.toggle('on', (b.dataset.colors === 'cn') === settings.cnColors); }); }

/* ── 模块适配层：新接口优先，旧全局兜底 ── */
var API = {
  getTickers: function () { if (window.DataAPI && DataAPI.getTickers) return DataAPI.getTickers();
    if (window.CRData && CRData.getPrices) return CRData.getPrices(); return Promise.reject(new Error('no-data')); },
  getKlines: function (s, i, l, o) { if (window.DataAPI && DataAPI.getKlines) return DataAPI.getKlines(s, i, l, o);
    if (window.CRData && CRData.getCandles) return CRData.getCandles(s, i, l); return Promise.reject(new Error('no-data')); },
  getDerivatives: function (s) { if (window.DataAPI && DataAPI.getDerivatives) return DataAPI.getDerivatives(s);
    if (window.CRData && CRData.getDerivatives) return CRData.getDerivatives(s); return Promise.resolve(null); },
  getLargeTrades: function (s, t) { if (window.DataAPI && DataAPI.getLargeTrades) return DataAPI.getLargeTrades(s, t);
    if (window.CRData && CRData.getLargeTrades) return CRData.getLargeTrades(s, t); return Promise.resolve(null); },
  getOrderBook: function (s) { if (window.DataAPI && DataAPI.getOrderBook) return DataAPI.getOrderBook(s);
    if (window.CRData && CRData.getOrderBook) return CRData.getOrderBook(s); return Promise.resolve(null); },
  getFearGreed: function () { if (window.DataAPI && DataAPI.getFearGreed) return DataAPI.getFearGreed();
    if (window.CRData && CRData.getFearGreed) return CRData.getFearGreed(); return Promise.resolve(null); },
  searchSymbols: function (q) { if (window.DataAPI && DataAPI.searchSymbols) return DataAPI.searchSymbols(q);
    return Promise.resolve(null); },
  /* v3 新能力（特性检测，缺失优雅降级）：WS 状态/延迟、实时流订阅 */
  status: function () { var d = window.DataAPI; if (!d) return null;
    try { if (d.getRealtimeStats) { var st=d.getRealtimeStats(); var hl=(st.sources&&st.sources.hyperliquid)||st.hyperliquid||{};
      /* v3.62 根源修复：lastMsgAgeMs是距上次消息时长不是延迟，旧版拿它冒充延迟越等越大(135154ms)。
         延迟只认avg/last且封顶10秒，超限显示未知；降级带人话原因+下次重试倒计时 */
        var _lat = hl.avgLatencyMs != null ? hl.avgLatencyMs : hl.lastLatencyMs;
        _lat = (_lat != null && isFinite(_lat) && _lat >= 0 && _lat <= 10000) ? Math.round(_lat) : null;
        return { state: hl.state||'connecting', latencyMs: _lat, degraded: hl.degraded, note: hl.note,
          nextRetryInMs: hl.nextRetryInMs, attempt: Math.min(hl.attempt||0, 99),
          consecutiveFails: Math.min(hl.consecutiveFails||0, 99) }; }
      if (d.getStatus) return d.getStatus(); if (d.getConnectionStatus) return d.getConnectionStatus();
      if (d.status) return typeof d.status === 'function' ? d.status() : d.status; } catch (e) {}
    return null; },
  subscribe: function (cb) { var d = window.DataAPI; if (!d) return false;
    try { if (d.on) { d.on('trades', function(ev){ (ev.trades||ev.rows||[]).forEach(function(t){ cb({symbol:ev.symbol||t.symbol||t.coin, price:t.price||t.px, qty:t.qty||t.sz, time:t.time||t.ts}); }); });
        d.on('price', function(ev){ cb({symbol:ev.symbol||ev.coin, price:ev.price||ev.midPx||ev.px, time:ev.time||ev.ts}); }); return true; }
      if (d.onTick) { d.onTick(cb); return true; }
      if (d.subscribe) { d.subscribe(cb); return true; }
      if (d.onMessage) { d.onMessage(cb); return true; } } catch (e) {}
    return false; }
};
var SM = {
  leaderboard: function () { if (window.SmartMoney && SmartMoney.getLeaderboard) return SmartMoney.getLeaderboard();
    if (window.CRSmart && CRSmart.getLeaderboard) return CRSmart.getLeaderboard(); return Promise.resolve(null); },
  profile: function (a) { if (window.SmartMoney && SmartMoney.getAddressProfile) return SmartMoney.getAddressProfile(a);
    if (window.CRSmart && CRSmart.getAddressProfile) return CRSmart.getAddressProfile(a); return Promise.resolve(null); },
  markers: function (s, l) { if (window.SmartMoney && SmartMoney.getWhaleMarkers) return SmartMoney.getWhaleMarkers(s, l);
    if (window.CRSmart && CRSmart.getWhaleMarkers) return CRSmart.getWhaleMarkers(s, l); return Promise.resolve(null); },
  consensus: function (s) { if (window.SmartMoney && SmartMoney.getConsensus) return SmartMoney.getConsensus(s);
    return Promise.resolve(null); },
  watchList: function () { if (window.SmartMoney && SmartMoney.watchlist && SmartMoney.watchlist.list)
      return Promise.resolve(SmartMoney.watchlist.list());
    if (window.CRSmart && CRSmart.getWatchlist) return Promise.resolve(CRSmart.getWatchlist());
    return Promise.resolve(load('chainradar.watchAddr.v2', [])); },
  watchAdd: function (a) { if (window.SmartMoney && SmartMoney.watchlist && SmartMoney.watchlist.add) return SmartMoney.watchlist.add(a);
    if (window.CRSmart && CRSmart.addWatch) return CRSmart.addWatch(a);
    var l = load('chainradar.watchAddr.v2', []); if (l.indexOf(a) < 0) l.push(a); save('chainradar.watchAddr.v2', l); },
  watchRemove: function (a) { if (window.SmartMoney && SmartMoney.watchlist && SmartMoney.watchlist.remove) return SmartMoney.watchlist.remove(a);
    if (window.CRSmart && CRSmart.removeWatch) return CRSmart.removeWatch(a);
    save('chainradar.watchAddr.v2', load('chainradar.watchAddr.v2', []).filter(function (x) { return x !== a; })); },
  activity: function () { if (window.SmartMoney && SmartMoney.getSmartActivity) return SmartMoney.getSmartActivity({ addressCount: 60 });
    return Promise.resolve(null); },
  checkAlerts: function () { if (window.SmartMoney && SmartMoney.checkAlerts) return SmartMoney.checkAlerts();
    if (window.CRSmart && CRSmart.checkWatchedMovements) return CRSmart.checkWatchedMovements();
    return Promise.resolve(null); }
};
function copyMod() { return window.CopyTrade || null; }

/* ── 数据归一化（字段容错） ── */
function normTicker(raw, keySym) {
  if (!raw || typeof raw !== 'object') return null;
  var sym = String(pick(raw, ['symbol', 'coin', 'name', 'base', 'asset']) || keySym || '').toUpperCase().replace(/[-_/]?USDT?$/i, '');
  if (!sym) return null;
  /* v3.62 funding 统一为每小时小数：原始 funding/fundingRate 在 HL 是每小时、
     在 Bybit 是每期(8h)，同名异义差8倍；有 fundingPct8h(8h百分数)时一律
     由它派生 funding=pct8h/800 覆盖原始值，无 pct8h 才保留原始值。 */
  var pct8h = num(raw.fundingPct8h);
  var funding = pct8h != null ? pct8h / 800 : num(pick(raw, ['funding', 'fundingRate']));
  return { symbol: sym, name: pick(raw, ['fullName', 'displayName']) || '',
    price: num(pick(raw, ['price', 'last', 'lastPrice', 'markPx', 'midPx', 'close'])),
    change: num(pick(raw, ['change24hPct', 'changePct', 'percentChange24h', 'priceChangePercent', 'change24h'])),
    volume: num(pick(raw, ['volume24hUsd', 'volume24h', 'quoteVolume', 'dayNtlVlm', 'volume'])),
    high: num(pick(raw, ['high24h', 'high', 'dayHigh'])), low: num(pick(raw, ['low24h', 'low', 'dayLow'])),
    funding: funding, oi: num(pick(raw, ['openInterest', 'oi'])),
    oiUsd: num(raw.openInterestUsd) != null ? num(raw.openInterestUsd)
      : (num(pick(raw, ['openInterest', 'oi'])) != null && num(pick(raw, ['price','last','lastPrice','markPx','midPx','close'])) != null
        ? num(pick(raw, ['openInterest', 'oi'])) * num(pick(raw, ['price','last','lastPrice','markPx','midPx','close'])) : null),
    fundingPct8h: pct8h, premiumPct: num(raw.premiumPct),
    oiChangePct: num(pick(raw, ['oiChangePct', 'openInterestChangePct', 'oiChangePercent'])),
    high: num(pick(raw, ['high24h', 'high', 'dayHigh'])), low: num(pick(raw, ['low24h', 'low', 'dayLow'])),
    source: raw.source || '' };
}
function normTickers(raw) {
  var list = [];
  if (Array.isArray(raw)) list = raw.map(function (r) { return normTicker(r); });
  else if (raw && typeof raw === 'object') {
    var arr = pick(raw, ['tickers', 'data', 'list', 'items']);
    if (Array.isArray(arr)) list = arr.map(function (r) { return normTicker(r); });
    else Object.keys(raw).forEach(function (k) { var t = normTicker(raw[k], k); if (t) list.push(t); });
  }
  return list.filter(function (t) { return t && t.price != null; });
}
function normCandles(raw) {
  var arr = Array.isArray(raw) ? raw : (raw && pick(raw, ['candles', 'klines', 'data', 'list'])) || [];
  return arr.map(function (c) {
    if (Array.isArray(c)) return { time: num(c[0]), open: num(c[1]), high: num(c[2]), low: num(c[3]), close: num(c[4]), volume: num(c[5]) || 0 };
    return { time: num(pick(c, ['time', 't', 'timestamp', 'openTime'])), open: num(pick(c, ['open', 'o'])),
      high: num(pick(c, ['high', 'h'])), low: num(pick(c, ['low', 'l'])), close: num(pick(c, ['close', 'c'])),
      volume: num(pick(c, ['volume', 'v', 'vol'])) || 0 };
  }).filter(function (c) { return c.time && c.close != null; })
    .map(function (c) { if (c.time < 1e12) c.time *= 1000; return c; })
    .sort(function (a, b) { return a.time - b.time; })
    .filter(function (c, idx, arr) { return idx === 0 || c.time !== arr[idx - 1].time; });
}
function normTrade(r) {
  if (!r || typeof r !== 'object') return null;
  var sideRaw = String(pick(r, ['side', 'dir', 'direction', 'type']) || '').toLowerCase();
  var price = num(pick(r, ['price', 'px'])), qty = num(pick(r, ['size', 'qty', 'amount', 'sz', 'quantity']));
  var usd = num(pick(r, ['usd', 'notional', 'valueUsd', 'amountUsd', 'value']));
  if (usd == null && price != null && qty != null) usd = price * qty;
  var t = num(pick(r, ['time', 'timestamp', 't', 'ts']));
  return { time: t && t < 1e12 ? t * 1000 : t, symbol: String(pick(r, ['symbol', 'coin']) || state.symbol).toUpperCase(),
    side: /sell|short|ask|^s$|^a$/.test(sideRaw) ? 'sell' : 'buy', price: price, qty: qty, usd: usd,
    addr: pick(r, ['address', 'addr', 'user', 'wallet']) };
}
function normBook(raw) {
  if (!raw) return null;
  var src = pick(raw, ['data', 'book']) || raw;
  function side(arr) { return (Array.isArray(arr) ? arr : []).map(function (l) {
      if (Array.isArray(l)) return { price: num(l[0]), qty: num(l[1]) };
      return { price: num(pick(l, ['price', 'px'])), qty: num(pick(l, ['qty', 'size', 'sz', 'amount'])) };
    }).filter(function (l) { return l.price != null && l.qty != null; }); }
  var bids = side(pick(src, ['bids', 'bid', 'buys'])), asks = side(pick(src, ['asks', 'ask', 'sells']));
  if (!bids.length && !asks.length && Array.isArray(src.levels)) { bids = side(src.levels[0]); asks = side(src.levels[1]); }
  if (!bids.length && !asks.length) return null;
  bids.sort(function (a, b) { return b.price - a.price; }); asks.sort(function (a, b) { return a.price - b.price; });
  return { bids: bids, asks: asks };
}
function normLeader(r, i) {
  if (!r || typeof r !== 'object') return null;
  var addr = pick(r, ['address', 'addr', 'user', 'wallet', 'ethAddress']);
  if (!addr) return null;
  var win = num(pick(r, ['winRate', 'winrate', 'win_rate']));
  if (win != null && win <= 1) win *= 100;
  var roi = num(pick(r, ['roi', 'returnPct', 'pnlPct']));
  if (roi == null && num(r.roiMonth) != null) roi = num(r.roiMonth) * 100; /* 排行榜 roiMonth 为小数 */
  if (roi != null && Math.abs(roi) <= 5 && pick(r, ['roiIsRatio'])) roi *= 100;
  return { rank: num(pick(r, ['rank'])) || i + 1, address: String(addr),
    pnl: num(pick(r, ['pnl', 'profit', 'totalPnl', 'pnl30d', 'monthPnl', 'pnlMonth'])),
    pnlMonth: num(pick(r, ['pnlMonth', 'pnl', 'monthPnl'])), pnlWeek: num(r.pnlWeek),
    roiMonth: num(r.roiMonth), roi: roi, winRate: win,
    accountValue: num(pick(r, ['accountValue', 'equity', 'balance', 'account_value', 'value'])),
    trades: num(pick(r, ['trades', 'tradeCount', 'txCount', 'count'])),
    /* 胜率样本数：smart 路提供 sample/sampleSize，缺失退到 trades，再缺失为 null 显示 --，不编造 */
    sample: num(pick(r, ['sample', 'sampleSize', 'winRateSample', 'winSample', 'closedTrades', 'trades', 'tradeCount'])) };
}
function tierOf(l) { /* 地址分层：巨鲸 / 聪明钱 / 疑似做市 */
  if (l.trades != null && l.trades >= 2000 && (l.roi == null || Math.abs(l.roi) < 15)) return 'mm';
  if (l.trades != null && l.trades >= 600) return 'hf';
  if (l.accountValue != null && l.accountValue >= 1000000) return 'whale';
  if ((l.winRate != null && l.winRate >= 55) || (l.pnl != null && l.pnl > 0)) return 'smart';
  return 'smart';
}
var TIER_CN = { whale: '巨鲸', smart: '聪明钱', hf: '高频', mm: '疑似做市' };

/* ── 行情带 + 左侧列表 + 币种头 ── */
function flash(el, dir) { if (!el || !dir) return; el.classList.remove('flash-up', 'flash-down');
  void el.offsetWidth; el.classList.add(dir > 0 ? 'flash-up' : 'flash-down'); }
function renderTape() {
  var syms = (state.watchlist.length ? state.watchlist : state.tickerList.slice(0, 14).map(function (t) { return t.symbol; }))
    .filter(function (x) { return /^[A-Za-z0-9]{2,10}$/.test(x); }).slice(0, 20);
  $('tapeInner').innerHTML = syms.map(function (s) { var t = state.tickers[s];
    if (!t) return '<span class="tape-item" data-sym="' + esc(s) + '"><b>' + esc(s) + '</b><span class="tp num">--</span></span>';
    return '<span class="tape-item' + (s === state.symbol ? ' on' : '') + '" data-sym="' + esc(s) + '"><b>' + esc(s) +
      '</b><span class="tp num">' + fmtPrice(t.price) + '</span><span class="tc num ' + cls(t.change) + '">' + fmtPct(t.change) + '</span></span>';
  }).join('') || '<span class="muted" style="padding:0 10px">行情暂不可用</span>';
  $$('#tapeInner .tape-item').forEach(function (el) { el.onclick = function () { selectSymbol(el.dataset.sym); }; });
}
var symRowsCache = [];
function symRowH() { return document.documentElement.dataset.density === 'cozy' ? 56 : isMobile() ? 52 : 46; }
function renderSymbolList() {
  var q = ($('leftSearch').value || '').trim();
  var rows;
  if (state.leftSeg === 'watch') rows = state.watchlist.map(function (s) { return state.tickers[s] || { symbol: s }; });
  else rows = state.tickerList.slice();
  var totalBeforeCombo = rows.length;
  if (state.leftSort === 'long' || state.leftSort === 'short')
    rows = window.CRAnalysis.sortByDirection(rows, state.leftSort);
  else if (state.leftSort === 'change') rows.sort(function (a, b) { return Math.abs(b.change || 0) - Math.abs(a.change || 0); });
  else if (state.leftSort === 'volume') rows.sort(function (a, b) { return (b.volume || 0) - (a.volume || 0); });
  else if (state.leftSort === 'name') rows.sort(function (a, b) { return a.symbol < b.symbol ? -1 : 1; });
  else if (state.leftSort === 'gainers') rows.sort(function (a, b) { return (b.change || -999) - (a.change || -999); });
  else if (state.leftSort === 'losers') rows.sort(function (a, b) { return (a.change || 999) - (b.change || 999); });
  else if (state.leftSort === 'price') rows.sort(function (a, b) { return (b.price || 0) - (a.price || 0); });
  else if (state.leftSort === 'funding') rows.sort(function (a, b) { /* v3.62 用统一8h口径排序，原始 funding 跨所异义差8倍；无数据排最后 */
    var fa = a.fundingPct8h == null ? -1 : Math.abs(a.fundingPct8h);
    var fb = b.fundingPct8h == null ? -1 : Math.abs(b.fundingPct8h);
    return fb - fa; });
  else if (state.leftSort === 'oi') rows.sort(function (a, b) { return (b.oi || 0) - (a.oi || 0); });
  else if (state.leftSort === 'amplitude') rows.sort(function (a, b) { var amp = function (x) { return x.high && x.low && x.price ? (x.high - x.low) / x.price : 0; }; return amp(b) - amp(a); });
  else if (state.leftSeg !== 'watch') rows.sort(function (a, b) { return (b.volume || 0) - (a.volume || 0); });
  if (q) { var hit = {}; window.CRAnalysis.matchSymbols(q, rows, 9999)
      .forEach(function (r) { hit[r.symbol] = 1; });
    rows = rows.filter(function (t) { return hit[t.symbol]; }); }
  var hiddenNeutralN = 0;
  if (state.hideNeutral) { var beforeHN = rows.length;
    rows = rows.filter(function (x) {
      var d = window.CRAnalysis.scoreDirection(x).direction;
      return d === '做多' || d === '做空'; });
    hiddenNeutralN = beforeHN - rows.length; }
  /* v3.14 组合筛选：AI强度+成交量+涨跌幅+交易所多选+仅自选，条件保存 */
  rows = window.CRAnalysis.applyComboFilter(rows, state.comboFilter, state.watchlist);
  var comboCnt = $('comboCount');
  if (comboCnt) {
    var activeN = window.CRAnalysis.comboFilterActiveCount(state.comboFilter);
    var extra = [];
    if (state.hideNeutral) extra.push('隐藏中性已挡' + hiddenNeutralN + '个');
    if (q) extra.push('搜索「' + q + '」');
    comboCnt.textContent = (activeN || extra.length)
      ? '显示 ' + rows.length + ' / ' + totalBeforeCombo + '（' +
        [activeN ? window.CRAnalysis.describeComboFilter(state.comboFilter) : ''].concat(extra).filter(Boolean).join(' · ') + '）'
      : '共 ' + rows.length + ' 个';
  }
  var hnBtn = $('btnHideNeutral');
  if (hnBtn) { hnBtn.classList.toggle('on', !!state.hideNeutral);
    hnBtn.textContent = state.hideNeutral ? '中性已隐藏·点恢复' : '隐藏中性'; }
  symRowsCache = rows;
  $('watchCnt').textContent = state.watchlist.length;
  var box = $('symbolList');
  if (!rows.length) {
    var filteredOut = totalBeforeCombo > 0;
    var msg = filteredOut
      ? (state.leftSeg === 'watch' ? '自选有 ' + totalBeforeCombo + ' 个，但都被筛选挡住了' : '全部行情有 ' + totalBeforeCombo + ' 个，但都被筛选挡住了') +
        (state.hideNeutral ? '：「隐藏中性」开着，中性/数据不足的币不显示' : '') +
        (q ? '；搜索词「' + q + '」无匹配' : '') + '。点下面按钮一键恢复显示全部。'
      : state.leftSeg === 'watch'
        ? (q ? '没找到「' + q + '」，试试 BTC / 比特币 / bitebi' : '自选为空，在上方搜索任意币种添加（不限数量）')
        : (q ? '没找到「' + q + '」，换个关键词试试' : '行情数据暂不可用，稍后自动重试');
    box.innerHTML = emptyBox(msg) +
    '<div style="text-align:center;display:flex;gap:8px;justify-content:center;flex-wrap:wrap">' +
    (filteredOut ? '<button class="btn sm" onclick="window.clearSymbolFilters&&window.clearSymbolFilters()">显示全部（清除筛选）</button>' : '') +
    '<button class="btn sm" onclick="document.getElementById(\'globalSearch\').focus()">搜索添加币种</button></div>'; return; }
  if (!box.querySelector('.sym-spacer')) {
    box.innerHTML = '<div class="sym-spacer"></div>';
    box.onscroll = function () { requestAnimationFrame(paintSymbolWindow); };
    box.onclick = function (e) {
      var aiEl = e.target.closest('[data-ai]');
      if (aiEl) { e.stopPropagation(); openAiDetail(aiEl.dataset.ai); return; }
      var tg = e.target.closest('[data-toggle]');
      if (tg) { e.stopPropagation(); toggleWatch(tg.dataset.toggle); return; }
      if (box._lpFired) { box._lpFired = false; return; }
      var row = e.target.closest('.sym-row');
      if (row) { quickOpenSymbol(row.dataset.sym); if (isMobile()) setMobileTab('chart'); } };
    box.addEventListener('pointerdown', function (e) {
      if (state.leftSeg !== 'watch') return;
      var row = e.target.closest('.sym-row');
      if (!row || e.target.closest('[data-ai]') || e.target.closest('[data-toggle]')) return;
      box._lpTimer = setTimeout(function () { box._lpFired = true; toggleWatch(row.dataset.sym); }, 650);
    });
    ['pointerup', 'pointercancel', 'pointermove'].forEach(function (ev) {
      box.addEventListener(ev, function () { clearTimeout(box._lpTimer); }); });
  }
  paintSymbolWindow();
}
function paintSymbolWindow() {
  var box = $('symbolList'), spacer = box && box.querySelector('.sym-spacer');
  if (!spacer) return;
  var rows = symRowsCache, rh = symRowH();
  spacer.style.height = rows.length * rh + 'px';
  var start = Math.max(0, Math.floor(box.scrollTop / rh) - 4);
  var count = Math.ceil((box.clientHeight || 600) / rh) + 9;
  var slice = rows.slice(start, start + count);
  spacer.innerHTML = slice.map(function (t, i) {
    var inWatch = state.watchlist.indexOf(t.symbol) >= 0;
    var prev = state.prevPrices[t.symbol];
    var flashCls = prev != null && t.price != null && t.price !== prev ? (t.price > prev ? ' flash-up' : ' flash-down') : '';
    var barW = t.change == null ? 0 : Math.min(100, Math.abs(t.change) * 8);
    var ai = window.CRAnalysis.scoreDirection(t);
    var aiCls = ai.direction === '做多' ? 'long' : ai.direction === '做空' ? 'short'
      : ai.direction === '中性' ? 'neutral' : 'na';
    var aiTx = ai.strength != null ? ai.direction + ' ' + ai.strength : ai.direction;
    return '<div class="sym-row' + (t.symbol === state.symbol ? ' on' : '') + '" data-sym="' + esc(t.symbol) +
      '" role="button" tabindex="0" style="top:' + (start + i) * rh + 'px;height:' + rh + 'px">' +
      '<span class="s-name">' + esc(t.symbol) + '<small>' + (t.volume ? fmtUsd(t.volume) : esc(t.name || '--')) + '</small></span>' +
      '<span class="s-price num' + flashCls + '">' + fmtPrice(t.price) + '</span>' +
      '<span class="s-chg num ' + cls(t.change) + '">' + fmtPct(t.change) + '<i style="width:' + barW + '%"></i></span>' +
      '<span class="s-ai ' + aiCls + '" data-ai="' + esc(t.symbol) + '" title="影子对照（旧追涨评分，不决定下单）；点击看解释，正式方向看综合强度/决策页">' + esc(aiTx) + '</span>' +
      '<span class="s-x" data-toggle="' + esc(t.symbol) + '" title="' + (inWatch ? '移出自选' : '加入自选') + '">' +
      '<svg class="ic"><use href="#' + (inWatch ? 'i-x' : 'i-plus') + '"/></svg></span></div>';
  }).join('');
}
var undoTimer = null;
function showUndo(msg, fn) {
  var bar = $('undoBar');
  if (!bar) { bar = document.createElement('div'); bar.id = 'undoBar';
    bar.innerHTML = '<span id="undoMsg"></span><button id="btnUndo">撤销</button>';
    document.body.appendChild(bar); }
  $('undoMsg').textContent = msg;
  bar.classList.add('show');
  onEl('btnUndo', function () { bar.classList.remove('show'); clearTimeout(undoTimer); fn(); });
  clearTimeout(undoTimer);
  undoTimer = setTimeout(function () { bar.classList.remove('show'); }, 6000);
}
function toggleWatch(sym) {
  var i = state.watchlist.indexOf(sym);
  if (i >= 0) {
    var r = window.CRAnalysis.removeWatchSymbol(state.watchlist, sym);
    state.watchlist = r.list;
    showUndo(sym + ' 已移出自选', function () {
      state.watchlist = window.CRAnalysis.undoRemoveWatch(state.watchlist, r.removed, r.index);
      persist(); renderSymbolList(); renderTape(); syncStar(); fillSubSelects();
      toast(sym + ' 已恢复到自选');
    });
  } else { state.watchlist.push(sym); toast(sym + ' 已加入自选（共 ' + state.watchlist.length + ' 个）'); }
  persist(); renderSymbolList(); renderTape(); syncStar(); fillSubSelects();
}
function syncStar() { $('btnStarCur').classList.toggle('on', state.watchlist.indexOf(state.symbol) >= 0); }
function renderHeader() {
  var t = state.tickers[state.symbol], d = state.deriv || {};
  $('curSymbol').textContent = state.symbol;
  $('chartTag1').textContent = state.symbol + ' · ' + state.period;
  $('consensusSym').textContent = state.symbol;
  if ($('consensusSym2')) $('consensusSym2').textContent = state.symbol;
  syncStar();
  if (!t) { $('curPrice').textContent = '--'; $('curChange').textContent = '--'; $('curMeta').textContent = '行情暂不可用'; return; }
  var prev = state.prevPrices[state.symbol];
  $('curPrice').textContent = fmtPrice(t.price);
  $('curPrice').className = 'big-price num ' + cls(t.change);
  if (prev != null && t.price !== prev) flash($('curPrice'), t.price > prev ? 1 : -1);
  $('curChange').textContent = fmtPct(t.change); $('curChange').className = 'num ' + cls(t.change);
  var abs = (t.price != null && t.change != null) ? t.price - t.price / (1 + t.change / 100) : null;
  $('curChangeAbs').textContent = abs == null ? '' : (abs > 0 ? '+' : '') + fmtPrice(abs) + ' (24h)';
  $('curMeta').textContent = '24h 成交额 ' + fmtUsd(t.volume);
  if (t.high) $('stHigh').textContent = fmtPrice(t.high);
  if (t.low) $('stLow').textContent = fmtPrice(t.low);
  $('stVol').textContent = fmtUsd(t.volume);
  var fi = fundingInfo(d, t);
  var oi = num(pick(d, ['openInterestUsd', 'openInterest', 'oi'])) != null ? num(pick(d, ['openInterestUsd', 'openInterest', 'oi'])) : t.oi;
  var ls = num(pick(d, ['longShortRatio', 'lsRatio', 'longShort']));
  $('stFunding').textContent = fi == null ? '--' : fi.text;
  $('stFunding').title = fi == null ? '' : fi.annualText;
  $('stFunding').className = cls(fi && fi.pct8h);
  $('stOI').textContent = oi == null ? '--' : fmtUsd(oi);
  $('stLS').textContent = ls == null ? '--' : ls.toFixed(2);
  $('topFunding').textContent = $('stFunding').textContent; $('topFunding').className = 'num ' + cls(fi && fi.pct8h);
  $('topOI').textContent = $('stOI').textContent;
}


/* ── 资金费率统一口径（v3.8）──
   deriv.funding / ticker.funding = Hyperliquid 每小时原始小数费率；
   fundingPct8h = 每 8 小时百分数（已换算）；fundingAnnualizedPct = 年化百分数；
   仅有 fundingRate 时按 Binance 8h 原始小数处理（pct8h = fundingRate*100）。
   中性基准：HL 基准费率年化约 +11%（8h 约 +0.01%），不是 0。
   拥挤阈值统一用年化：年化 > +55%（8h > +0.05%）多头拥挤；
   年化 < -22%（8h < -0.02%）空头拥挤；异常提醒年化 > +100% 或 < -50%。 */
var FUNDING_NEUTRAL_ANNUAL = 11, FUNDING_LONG_CROWD_ANNUAL = 55, FUNDING_SHORT_CROWD_ANNUAL = -22;
function fundingInfo(d, t) {
  d = d || {}; t = t || {};
  var pct8h = num(d.fundingPct8h); if (pct8h == null) pct8h = num(t.fundingPct8h);
  var annual = num(d.fundingAnnualizedPct);
  var hourly = num(d.funding); if (hourly == null) hourly = num(t.funding);
  if (pct8h == null && hourly != null) pct8h = hourly * 8 * 100; /* 每小时小数 -> 8h 百分数 */
  if (pct8h == null && num(d.fundingRate) != null) pct8h = num(d.fundingRate) * 100; /* Binance 8h 小数 -> 百分数 */
  /* v3.62 deriv.binance.fundingRate 是 Binance 8h 小数（HL 无数据时兜底） */
  if (pct8h == null && d.binance && num(d.binance.fundingRate) != null)
    pct8h = num(d.binance.fundingRate) * 100;
  if (pct8h == null) return null;
  hourly = pct8h / 800; /* 与 pct8h 同源派生，防原始 funding 跨所异义串口径 */
  if (annual == null) annual = pct8h * 3 * 365; /* 8h 百分数 -> 年化百分数 */
  return { pct8h: pct8h, annualPct: annual, hourly: hourly,
    crowded: annual > FUNDING_LONG_CROWD_ANNUAL ? 'long' : annual < FUNDING_SHORT_CROWD_ANNUAL ? 'short' : null,
    text: pct8h.toFixed(4) + '%（8h）',
    annualText: '年化 ' + (annual > 0 ? '+' : '') + annual.toFixed(1) + '%（中性约 +11%）' };
}

/* v3.53 猎杀区入参统一口径：funding 传 8h 小数（fundingPct8h/100），
   与 v327 日线路径一致；旧版传 ticker.funding（HL 每小时小数）小 8 倍，
   费率拥挤阈值/分项全错位。trendScore 无 aiScore 字段，用 24h 涨跌*4
   兜底并钳制 ±100（旧版大涨币可达数百，分项权重失真）。 */
function huntFunding(t) {
  return t && num(t.fundingPct8h) != null ? num(t.fundingPct8h) / 100 : null;
}
function huntTrendScore(t, cs) {
  t = t || {};
  /* v3.62 趋势分改K线EMA20/50+斜率，24h涨跌只占小权重；
     旧版24h涨跌*4冒充趋势，大涨后恒给追多分。 */
  if (cs && cs.length >= 55) {
    function ema(n) { var k = 2 / (n + 1), e = cs[cs.length - n].close;
      for (var i = cs.length - n + 1; i < cs.length; i++) e = cs[i].close * k + e * (1 - k); return e; }
    var e20 = ema(20), e50 = ema(50), last = cs[cs.length - 1].close;
    var gap = (e20 - e50) / e50 * 100, pos = (last - e20) / e20 * 100;
    return Math.max(-100, Math.min(100, Math.round(gap * 18 + pos * 8 + (t.change || 0) * 0.8)));
  }
  return Math.max(-100, Math.min(100, (t.change || 0) * 2));
}
function huntSmartOi(sym) {
  /* 当前币才有聪明钱共识/OI变化；其它币明示未知，不拿当前币数据串币。 */
  if (sym !== state.symbol) return {};
  var d = (state.deriv && (!state.deriv._symbol || state.deriv._symbol === sym)) ? state.deriv : {};
  var consOk = state.consensus && (!state.consensus.symbol || state.consensus.symbol === sym);
  return { smartScore: consOk ? num(state.consensus.score) : null,
    oiChangePct: num(pick(d, ['oiChangePct', 'openInterestChangePct'])) };
}

/* ── 阶段1 数据真实化接线：真实(HL)清算缓存 + 年龄/覆盖徽章 + 过期弃权 ── */
var hlRealState = { data: null, error: null, inflight: null, lastTryAt: 0 };
function hlRealFor(sym) {
  var d = hlRealState.data;
  return d && d.byCoin && d.byCoin[sym] ? d.byCoin[sym] : null;
}
function refreshHLReal(force) {
  if (!window.SmartMoney || !SmartMoney.getHLRealLiquidation) return Promise.resolve(null);
  var now = Date.now();
  if (hlRealState.inflight) return hlRealState.inflight;
  if (!force && hlRealState.data && now - (hlRealState.data.updatedAt || 0) < 5 * 60000)
    return Promise.resolve(hlRealState.data);
  if (!force && now - hlRealState.lastTryAt < 60000) return Promise.resolve(hlRealState.data);
  hlRealState.lastTryAt = now;
  hlRealState.inflight = safe(function () {
    return SmartMoney.getHLRealLiquidation({ target: 300, scanBatch: 72, force: !!force });
  }, null).then(function (res) {
    hlRealState.inflight = null;
    if (res && !res.error && res.byCoin) {
      hlRealState.data = res; hlRealState.error = res.degraded ? res.note : null;
      /* 真实带到达后更新榜单行与缓存，不等下一轮扫描 */
      if (typeof huntRowsCache !== 'undefined' && huntRowsCache) {
        huntRowsCache.forEach(function (r) {
          if (r && !r.unknown && res.byCoin[r.symbol]) {
            r.real = res.byCoin[r.symbol];
            r.realLabel = r.real.available ? '真实(HL)' : '真实(HL)未知';
          }
        });
        if (state.view === 'hunt' && typeof renderHuntRows === 'function') renderHuntRows();
      }
      if (state.view === 'smart') renderSmartPoolReport();
    } else {
      hlRealState.error = (res && (res.message || res.note)) || 'HL真实仓位拉取失败';
    }
    return hlRealState.data;
  });
  return hlRealState.inflight;
}
function dataBadgeHTML(meta) {
  return window.CRDataTruth ? CRDataTruth.badgeHTML(meta) : '';
}
function huntDataMeta(hz, candleCount, period) {
  var perMs = typeof huntPeriodMs === 'function' ? huntPeriodMs(period || '1h') : 3600000;
  var closeAt = hz && hz.dataAt ? hz.dataAt + perMs : null;
  return { source: 'K线' + (period || '1h') + '+' +
      (hz && hz.real && hz.real.available ? '真实(HL)' : '估算'),
    kind: hz && hz.real && hz.real.available ? 'real-hl' : 'estimate',
    updatedAt: closeAt, ttlMs: Math.max(15 * 60000, perMs),
    coverage: { have: Math.min(candleCount || 0, 120), need: 120 } };
}
function gateHuntComp(comp, hz, candleCount, period) {
  if (!window.CRDataTruth || !comp) return comp;
  return CRDataTruth.gateConclusion(comp, huntDataMeta(hz, candleCount, period));
}
function huntRealText(r) {
  var real = r && r.real;
  if (!real) return '真实(HL)未知：' +
    (hlRealState.error ? '拉取失败降级估算（' + hlRealState.error + '）'
      : '扫描中/未接通') + '，覆盖只HL一所样本';
  if (!real.available) return '真实(HL)未知：' + (real.reason || '样本无可用清算价') +
    '，覆盖只HL一所样本';
  function band(b, sign) {
    return b ? sign + b.distPct.toFixed(2) + '% ' + fmtUsd(b.notionalUsd) +
      '（' + b.count + '仓）' : '无';
  }
  return '真实(HL) 上方空清 ' + band(real.nearest.upper, '+') +
    ' · 下方多清 ' + band(real.nearest.lower, '-') +
    ' · 共' + real.usedPositions + '仓/' + fmtUsd(real.totalNotionalUsd) +
    '（只HL样本）';
}
var poolReportInflight = null;
function renderSmartPoolReport() {
  var box = $('smartPoolReport'); if (!box) return;
  if (!window.SmartMoney || !SmartMoney.getSmartPoolReport ||
      !window.SmartPro || !SmartPro.buildPoolReportView) {
    box.innerHTML = '<div class="pool-report"><b>聪明钱池：未知</b>' +
      '<p class="muted small">池报表模块未就绪，不编造地址与盈亏。</p></div>';
    return;
  }
  if (poolReportInflight) return;
  box.innerHTML = '<div class="pool-report"><b>🧠 聪明钱池报表</b>' +
    '<p class="muted small">正在按S/A/B/C分级统计有效池（目标300+）…</p></div>';
  poolReportInflight = safe(function () {
    return SmartMoney.getSmartPoolReport({ target: 300 });
  }, null).then(function (report) {
    poolReportInflight = null;
    var el = $('smartPoolReport'); if (!el) return;
    el.innerHTML = SmartPro.buildPoolReportView(report).html;
  });
}

/* ── 共识（共识分）/ 分歧 / 信号可信度与风险 / 一句话解读 ── */
function normConsensus(raw) {
  if (raw == null) return null;
  if (typeof raw === 'number') return { score: raw, longPct: raw >= 0 ? 50 + raw / 2 : 50 + raw / 2 };
  var score = num(pick(raw, ['score', 'consensusScore', 'biasScore', 'netScore']));
  var longPct = num(pick(raw, ['longPct', 'longPercent', 'longRatio', 'longShare']));
  if (longPct != null && longPct <= 1) longPct *= 100;
  var longN = num(pick(raw, ['longCount', 'longs', 'bullCount'])), shortN = num(pick(raw, ['shortCount', 'shorts', 'bearCount']));
  if (longPct == null && longN != null && shortN != null && longN + shortN > 0) longPct = longN / (longN + shortN) * 100;
  if (score == null && longPct != null) score = Math.round((longPct - 50) * 2);
  if (score == null && longPct == null) return null;
  return { score: score, longPct: longPct, longCount: longN, shortCount: shortN,
    sampleSize: num(pick(raw, ['sampleSize'])), requestedSample: num(pick(raw, ['requestedSample'])),
    source: pick(raw, ['source']), updatedAt: num(pick(raw, ['updatedAt'])),
    whaleLongPct: (function () { var v = num(pick(raw, ['whaleLongPct', 'whaleLongRatio'])); return v != null && v <= 1 ? v * 100 : v; })(),
    smartLongPct: (function () { var v = num(pick(raw, ['smartLongPct', 'smartLongRatio'])); return v != null && v <= 1 ? v * 100 : v; })(),
    netFlow: num(pick(raw, ['netFlow', 'netInflow', 'flowUsd'])),
    note: pick(raw, ['note', 'summary', 'text']) };
}
function consensusHTML(c) {
  if (!c) return naBox('聪明钱共识');
  var longPct = c.longPct == null ? 50 : Math.max(0, Math.min(100, c.longPct));
  var bias = c.score > 15 ? ['long', '偏多'] : c.score < -15 ? ['short', '偏空'] : ['flat', '中性观望'];
  return '<div class="consensus-box"><div class="cons-top"><span class="cons-score num ' + cls(c.score) + '">' +
    (c.score > 0 ? '+' : '') + Math.round(c.score) + '</span><span class="cons-bias ' + bias[0] + '">' + bias[1] + '</span>' +
    '<span class="muted small">共识分 -100 ~ +100</span></div>' +
    '<div class="cons-bar"><i class="cl" style="width:' + longPct + '%"></i><i class="cs" style="width:' + (100 - longPct) + '%"></i></div>' +
    '<div class="cons-meta num"><span class="up">多头 ' + longPct.toFixed(0) + '%' + (c.longCount != null ? '（' + c.longCount + ' 户）' : '') + '</span>' +
    '<span class="down">空头 ' + (100 - longPct).toFixed(0) + '%' + (c.shortCount != null ? '（' + c.shortCount + ' 户）' : '') + '</span></div>' +
    (c.netFlow != null ? '<div class="cons-note num">净资金流 ' + fmtUsd(c.netFlow) + '</div>' : '') +
    (c.stale ? '<div class="cons-note">缓存数据' + (c.updatedAt ? ' · 更新于 ' + timeStr(c.updatedAt) : '') + '，接口恢复后自动刷新</div>' : '') +
    (c.note ? '<div class="cons-note">' + esc(c.note) + '</div>' : '') +
    '<div class="cons-note">' + dataBadgeHTML({ source: c.source || 'Hyperliquid聪明钱持仓样本',
      updatedAt: c.updatedAt, ttlMs: 10 * 60000,
      coverage: c.sampleSize != null && c.requestedSample
        ? { have: c.sampleSize, need: c.requestedSample } : undefined }) + '</div></div>';
}
function renderConsensus() {
  var html = consensusHTML(state.consensus);
  $('consensusBox').innerHTML = html;
  if ($('consensusBox2')) $('consensusBox2').innerHTML = html;
  /* 分歧面板：巨鲸 vs 聪明钱方向差 */
  var c = state.consensus, dv = $('divergenceBox');
  if (dv) {
    if (!c) dv.innerHTML = naBox('分歧数据');
    else {
      var w = c.whaleLongPct, s2 = c.smartLongPct;
      if (w == null && s2 == null) dv.innerHTML = '<p class="cons-note">分层方向数据暂不可用；当前整体' +
        (Math.abs(c.score) > 40 ? '高度一致（' + (c.score > 0 ? '一致看多' : '一致看空') + '），一致性过高时反转风险上升。'
          : Math.abs(c.score) > 15 ? '方向温和一致，分歧不大。' : '多空分歧明显，方向未定，宜等确认。') + '</p>';
      else {
        var diff = (w != null && s2 != null) ? Math.abs(w - s2) : null;
        dv.innerHTML = '<div class="cons-meta num"><span>巨鲸多头 ' + (w == null ? '--' : w.toFixed(0) + '%') +
          '</span><span>聪明钱多头 ' + (s2 == null ? '--' : s2.toFixed(0) + '%') + '</span></div>' +
          '<p class="cons-note">' + (diff == null ? '' : diff >= 25 ? '两层资金方向明显背离（差 ' + diff.toFixed(0) + ' 个百分点），以巨鲸仓位变化为准、降低信号权重。'
            : '两层资金方向基本一致（差 ' + diff.toFixed(0) + ' 个百分点），信号更可信。') + '</p>';
      }
    }
  }
  renderSignal(); renderInterpret();
}
function signalScores() {
  var c = (state.consensus && (!state.consensus.symbol || state.consensus.symbol === state.symbol))
    ? state.consensus : null;
  var t = state.tickers[state.symbol] || {};
  var d = (state.deriv && (!state.deriv._symbol || state.deriv._symbol === state.symbol)) ? state.deriv : {};
  var fi = fundingInfo(d, t);
  /* v3.62 无任何输入时未知，不再基线40/35冒充可信度/风险 */
  if (!c && !state.trades.length && t.change == null && !fi && !state.fng)
    return { cred: null, risk: null, unknown: true };
  var cred = 40, risk = 35;
  if (c) { cred += Math.min(35, Math.abs(c.score) * 0.45); if (Math.abs(c.score) > 65) risk += 18; }
  if (state.trades.length) { var big = state.trades.filter(function (x) { return x.usd >= settings.largeUsd; }).length;
    cred += Math.min(15, big * 2); }
  if (t.change != null && Math.abs(t.change) > 8) risk += 20; else if (t.change != null && Math.abs(t.change) > 4) risk += 10;
  if (fi && fi.crowded) risk += 15;
  if (state.fng && (state.fng.value <= 20 || state.fng.value >= 80)) risk += 12;
  if (!c) cred = Math.min(cred, 45);
  return { cred: Math.round(Math.max(5, Math.min(96, cred))), risk: Math.round(Math.max(5, Math.min(97, risk))) };
}
function renderSignal() {
  var el = $('signalBox'); if (!el) return;
  var sc = signalScores(), c = state.consensus;
  var dirScore = signalScoreValue();
  var direction = dirScore > 10 ? '做多' : dirScore < -10 ? '做空' : null;
  var conf = (typeof currentConfidence === 'function' && direction)
    ? currentConfidence(direction, 50 + Math.abs(dirScore) / 2) : null;
  var bt = typeof currentSignalBacktest === 'function' ? currentSignalBacktest() : null;
  el.innerHTML = '<div class="cons-top"><span class="cons-score num">' + (sc.cred == null ? '--' : sc.cred) + '</span>' +
    '<span class="muted small">信号可信度 / 100</span><span class="cons-bias ' + (sc.risk >= 65 ? 'short' : sc.risk >= 45 ? 'flat' : 'long') +
    '">风险 ' + (sc.risk == null ? '未知' : sc.risk) + '</span>' +
    (conf ? gradeBadge(conf.grade) + '<span class="muted small">置信度 ' + esc(conf.label) + '</span>' : '') +
    '</div>' +
    (bt && bt.samples ? '<p class="cons-note num">同类信号历史验证：' + bt.samples + ' 次 · 胜率 ' + bt.winRate +
      '% · 盈亏比 ' + (bt.payoffRatio == null ? '--' : bt.payoffRatio) + ' · 亏损 ' + bt.losses +
      ' 次（如实计入）</p>' : '<p class="cons-note">同类信号历史样本不足，置信度封顶，不编造胜率。</p>') +
    (conf ? '<p class="cons-note">失效条件：' + esc(conf.invalidation) + '。</p>' : '') +
    '<p class="cons-note">' +
    (!c ? '共识数据暂不可用，可信度仅基于价格与大额成交，权重已下调。'
      : '信号可信度/风险（0~100）与共识分、信号方向分是三套不同的分，不要混看。') + '</p>' +
    '<div class="btn-row"><button class="btn sm" id="btnSignalAdvisor">AI参谋+成绩单</button></div>';
  onEl('btnSignalAdvisor', function () { openAdvisor(); });
}
function renderInterpret() {
  var t = state.tickers[state.symbol], c = state.consensus, d = state.deriv || {};
  var fi = fundingInfo(d, t || {});
  var bigBuy = 0, bigSell = 0;
  state.trades.forEach(function (x) { if (x.usd >= settings.largeUsd) { if (x.side === 'buy') bigBuy += x.usd; else bigSell += x.usd; } });
  var parts = [];
  if (c) parts.push('聪明钱' + (c.score > 15 ? '偏多（共识 +' + Math.round(c.score) + '）' : c.score < -15 ? '偏空（共识 ' + Math.round(c.score) + '）' : '多空分歧、方向未定'));
  if (bigBuy + bigSell > 0) parts.push('大额成交' + (bigBuy > bigSell * 1.3 ? '以主动买入为主' : bigSell > bigBuy * 1.3 ? '以主动卖出为主' : '买卖接近平衡'));
  if (fi) parts.push('资金费率 ' + fi.text + '，' + fi.annualText + (fi.crowded === 'long' ? '，多头拥挤'
    : fi.crowded === 'short' ? '，空头拥挤' : '，接近中性'));
  if (t && t.change != null) parts.push('24h ' + fmtPct(t.change));
  $('interpretText').innerHTML = parts.length
    ? '<b>' + esc(state.symbol) + '</b>：' + esc(parts.join('，')) + '。' +
      (c && Math.abs(c.score) > 40 ? '方向一致时更要防反转，仓位别打满。' : '等方向确认再动手，别追单。')
    : '雷达解读暂不可用：等待行情与聪明钱数据返回。';
  var sc = signalScores();
  $('credBar').style.width = (sc.cred || 0) + '%'; $('credVal').textContent = sc.cred == null ? '--' : sc.cred;
  $('riskBar').style.width = (sc.risk || 0) + '%'; $('riskVal').textContent = sc.risk == null ? '--' : sc.risk;
  renderSignalGauge(); }

/* ── 信号方向分（-100 空 ~ +100 多）：与共识分、信号可信度是三套不同的分 ──
   外部 getSignalScore 可能是异步：只同步读缓存，异步刷新单独节流（60s/币），
   渲染路径绝不每次触发拉取。本地兜底按因子名取权重（缺因子不串位）。 */
var extSignalCache = { symbol: null, value: null, at: 0, pending: false };
function refreshExtSignalScore() {
  var now = Date.now();
  if (extSignalCache.pending) return;
  if (extSignalCache.symbol === state.symbol && now - extSignalCache.at < 60000) return;
  var fn = null;
  try { var I = window.Intelligence;
    if (I && I.getSignalScore) fn = function () { return I.getSignalScore(state.symbol); };
    else if (I && I.scoreSignal) fn = function () { return I.scoreSignal(state.symbol); };
    else if (window.SmartMoney && SmartMoney.getSignalScore)
      fn = function () { return SmartMoney.getSignalScore(state.symbol); };
  } catch (e) {}
  if (!fn) { extSignalCache = { symbol: state.symbol, value: null, at: now, pending: false }; return; }
  var sym = state.symbol;
  extSignalCache.pending = true; extSignalCache.at = now; /* 先占节流位，失败也不高频重试 */
  Promise.resolve().then(fn).then(function (ext) {
    var v = (ext != null && typeof ext === 'object') ? num(pick(ext, ['score', 'value', 'signalScore'])) : num(ext);
    if (sym === state.symbol) {
      extSignalCache = { symbol: sym, value: v == null ? null : Math.max(-100, Math.min(100, Math.round(v))),
        at: Date.now(), pending: false };
      renderSignalGauge();
    } else extSignalCache.pending = false;
  }, function () { extSignalCache.pending = false; });
}
function signalScoreValue() {
  refreshExtSignalScore(); /* 节流异步刷新；本函数只同步读缓存/本地因子 */
  if (extSignalCache.symbol === state.symbol && extSignalCache.value != null) return extSignalCache.value;
  var weights = { '聪明钱共识': 3, '大额资金流': 2, '价格动量24h': 1.5, '资金费率': 1, '情绪(恐贪)': 1 };
  var sum = 0, tw = 0;
  signalFactors().forEach(function (x) {
    if (x.value == null) return;
    var w = weights[x.name] == null ? 1 : weights[x.name]; /* 按名取权重，缺失因子不让后面的权重错位 */
    sum += x.value * w; tw += w;
  });
  if (!tw) return null;
  return Math.max(-100, Math.min(100, Math.round(sum / tw)));
}
function renderSignalGauge() {
  var v = signalScoreValue(); state.signalScore = v;
  var bar = $('signalGaugeBar'), val = $('signalScoreVal'), dir = $('signalDir');
  if (!bar) return;
  if (v == null) { val.textContent = '--'; dir.textContent = '待判定'; dir.className = 'cons-bias flat'; bar.style.left = '50%'; return; }
  val.textContent = (v > 0 ? '+' : '') + v;
  val.className = 'num ' + cls(v);
  bar.style.left = 'calc(' + (50 + v / 2) + '% - 1px)';
  dir.textContent = v > 25 ? '偏多' : v < -25 ? '偏空' : v > 8 ? '弱多' : v < -8 ? '弱空' : '中性';
  dir.className = 'cons-bias ' + (v > 8 ? 'long' : v < -8 ? 'short' : 'flat');
}
/* ── 机构指标：CVD / 基差 / OI变化 / 清算热力 ── */
function renderInst() {
  var d = state.deriv || {}, t = state.tickers[state.symbol] || {};
  var fi = fundingInfo(d, t);
  var basis = num(pick(d, ['basis', 'basisPct', 'premium', 'markIndexDiffPct']));
  if (basis == null) { var mark = num(pick(d, ['markPrice', 'markPx'])), idx = num(pick(d, ['indexPrice', 'oraclePx', 'indexPx']));
    if (mark && idx) basis = (mark - idx) / idx * 100; }
  var oi = num(pick(d, ['openInterestUsd', 'openInterest', 'oi'])) != null ? num(pick(d, ['openInterestUsd', 'openInterest', 'oi'])) : t.oi;
  var oiChg = num(pick(d, ['oiChangePct', 'openInterestChangePct']));
  if (oiChg == null && oi != null && state.oiBase[state.symbol]) oiChg = (oi - state.oiBase[state.symbol]) / state.oiBase[state.symbol] * 100;
  if (oi != null && !state.oiBase[state.symbol]) state.oiBase[state.symbol] = oi;
  /* CVD：优先模块字段，否则由成交带主动买卖量累计 */
  var cvd = num(pick(d, ['cvd', 'cumulativeVolumeDelta']));
  var buyVol = 0, sellVol = 0;
  state.trades.forEach(function (x) { if (x.usd) { if (x.side === 'buy') buyVol += x.usd; else sellVol += x.usd; } });
  if (cvd == null && buyVol + sellVol > 0) cvd = buyVol - sellVol;
  var total = buyVol + sellVol, buyPct = total > 0 ? buyVol / total * 100 : 50;
  /* 清算热力：模块字段优先，无数据明确占位不编造 */
  var liq = pick(d, ['liquidationHeatmap', 'liqHeatmap', 'liquidations']);
  var liqHTML;
  if (Array.isArray(liq) && liq.length) {
    var vals = liq.map(function (x) { return typeof x === 'object' ? num(pick(x, ['usd', 'value', 'amount'])) || 0 : num(x) || 0; });
    var max = Math.max.apply(null, vals.concat([1]));
    liqHTML = '<div class="liq-heat">' + vals.slice(0, 16).map(function (v) {
      var r = v / max, k = r > 0.75 ? 'hot3' : r > 0.45 ? 'hot2' : r > 0.2 ? 'hot1' : '';
      return '<span class="liq-cell ' + k + '" title="' + fmtUsd(v) + '">' + (v ? fmtUsd(v).replace('$', '') : '·') + '</span>';
    }).join('') + '</div>';
  } else liqHTML = '<div class="liq-heat">' + new Array(9).join('<span class="liq-cell">--</span>') +
    '</div><div class="na">清算热力暂不可用（接口未返回）</div>';
  function cell(label, val, sub, c) { return '<div class="inst-cell"><label>' + label + '</label><b class="num ' + (c || '') + '">' +
    val + '</b>' + (sub ? '<small class="num">' + sub + '</small>' : '') + '</div>'; }
  $('instBox').innerHTML =
    '<div class="inst-grid">' +
    cell('资金费率（8h）', fi == null ? '--' : fi.text, fi == null ? '暂不可用' : fi.annualText, cls(fi && fi.pct8h)) +
    cell('基差', basis == null ? '--' : fmtPct(basis, 3), basis == null ? '暂不可用' : '永续-现货', cls(basis)) +
    cell('持仓量 OI', oi == null ? '--' : fmtUsd(oi), (oiChg == null || Math.abs(oiChg) > 500) ? '变化暂不可用' : '变化 ' + fmtPct(oiChg), '') +
    cell('多空比', num(pick(d, ['longShortRatio', 'lsRatio'])) == null ? '--' : num(pick(d, ['longShortRatio', 'lsRatio'])).toFixed(2), '', '') +
    '</div>' +
    '<div class="cvd-row"><label>主动买卖 / CVD</label><div class="cvd-bar">' +
    '<i style="left:0;width:' + buyPct + '%;background:var(--up)"></i>' +
    '<i style="right:0;width:' + (100 - buyPct) + '%;background:var(--down)"></i></div>' +
    '<b class="num ' + cls(cvd) + '">' + (cvd == null ? '暂不可用' : fmtUsd(cvd)) + '</b></div>' +
    '<div class="cvd-row"><label>清算热力</label><span class="muted small">现价上下清算密集区</span></div>' + liqHTML;
}

/* ── K线：ChartEngine 优先，内置兜底渲染 ── */
function chartOpts() { return { symbol: state.symbol, period: state.period, indicators: state.indicators.slice(),
  cnColors: settings.cnColors, theme: settings.theme || 'dark',
  onMarkerClick: function (m) { if (m && m.kind === 'ai-signal') openAiSignalDetail(m);
    else if (m) openSmartMarkerDetail(m); },
  onMarkerClusterClick: function (list) { if (list && list.length) openSmartMarkerDetail(list[0], list); },
  onCrosshair: function (info) { var el = $('ohlcReadout'); if (!el) return;
    if (!info || !info.candle) return; var c = info.candle;
    el.textContent = state.symbol + ' ' + state.period + '  开 ' + fmtPrice(c.open != null ? c.open : c.o) +
      '  高 ' + fmtPrice(c.high != null ? c.high : c.h) + '  低 ' + fmtPrice(c.low != null ? c.low : c.l) +
      '  收 ' + fmtPrice(c.close != null ? c.close : c.c) +
      (info.changePct != null ? '  ' + (info.changePct >= 0 ? '+' : '') + info.changePct.toFixed(2) + '%' : '') +
      '  量 ' + fmtQty(c.volume != null ? c.volume : c.v); } }; }
function openAiSignalDetail(m) {
  var t = state.tickers[state.symbol] || { symbol: state.symbol };
  openAiDetail(state.symbol);
  var body = $('aiDetailBody');
  if (body) body.innerHTML = '<p class="ai-why">' + esc(m.label || m.direction) + ' · ' +
    esc(state.symbol) + ' ' + esc(state.period) + '</p><p>' + esc(m.detail || '') + '</p>' +
    (m.trigger ? '<p><b>触发时机：</b>' + esc(m.timeLabel || '') + ' · ' +
      esc(m.trigger.conditions.join('；')) + '</p>' : '') +
    (m.watchZone ? '<p><b>建议观察价位区：</b>' + fmtPrice(m.watchZone[0]) + ' ~ ' +
      fmtPrice(m.watchZone[1]) + ' · <b>失效价位：</b>' + fmtPrice(m.invalidationPrice) + '</p>' : '') +
    (m.outcome ? '<p><b>历史回看：</b>标注后 ' + m.outcome.afterCandles + ' 根走势 ' +
      (m.outcome.changePct >= 0 ? '+' : '') + m.outcome.changePct + '%（' + esc(m.outcome.verdict) +
      '，不代表未来）</p>' : '') +
    (function () {
      if (typeof currentConfidence !== 'function' || !m.direction) return '';
      var conf = currentConfidence(m.direction, m.strength);
      var bt = currentSignalBacktest();
      var sub = bt ? bt.trades.filter(function (x) { return x.direction === m.direction; }) : [];
      var wins = sub.filter(function (x) { return x.pnlPct > 0; }).length;
      return '<div class="adv-conf">' + gradeBadge(conf.grade) + '<b>置信度 ' + esc(conf.label) +
        ' · ' + conf.score + ' 分</b><span class="muted small">' + esc(conf.reasons.join('；')) + '</span></div>' +
        '<p class="num"><b>历史验证（同方向）：</b>' + (sub.length
          ? sub.length + ' 次 · 胜率 ' + Math.round(wins / sub.length * 100) + '% · 亏损 ' + (sub.length - wins) + ' 次'
          : '样本不足，不编造胜率') + '</p>' +
        '<p><b>失效条件：</b>' + esc(conf.invalidation) + '</p>';
    })() +
    '<p><b>信号价：</b>' + fmtPrice(m.entryPrice || m.price) + ' · 现价 ' + fmtPrice(t.price) + '</p>' +
    body.innerHTML;
}
function openSmartMarkerDetail(m, cluster) {
  openAiDetail(state.symbol);
  var body = $('aiDetailBody'); if (!body) return;
  var V = window.CRV328;
  var list = (cluster && cluster.length > 1) ? cluster.slice() : null;
  var head = V ? V.alertText(m).replace('聪明钱新', '聪明钱') : (m.label || '聪明钱标记');
  var rows = V ? V.detailRows(m) : [];
  var html = '<p class="ai-why">' + esc(head) + ' · ' + esc(state.symbol) + '</p>' +
    rows.map(function (r) {
      return '<div class="pro-stat"><span>' + esc(r.label) + '</span><b class="num" style="word-break:break-all;text-align:right">' + esc(r.value) + '</b></div>'; }).join('');
  if (list) {
    var opens = list.filter(function (x) { return V && V.isOpenMarker(x); })
      .sort(function (a, b) { return (V.markerUsd(b) || 0) - (V.markerUsd(a) || 0); });
    html += '<p class="muted small" style="margin-top:8px">此处聚合 ' + list.length + ' 笔标记' +
      (opens.length ? '，其中开多/开空 ' + opens.length + ' 笔（按金额）：' : '：') + '</p>' +
      (opens.length ? opens.slice(0, 12).map(function (x) {
        return '<div class="pro-stat"><span>' + esc(V.labelText(x)) + '</span><b class="num">' +
          esc(fmtPrice(x.price)) + '</b></div>'; }).join('') : '');
  }
  if (V && annotLog && V.isOpenMarker(m)) {
    var key = V.markerKey(m), logged = null, vs = [];
    annotLog.entries().forEach(function (e) {
      if (e.type === 'ANNOTATION' && e.payload.key === key) logged = e;
      if (e.type === 'VERDICT' && e.payload.key === key) vs.push(e.payload);
    });
    html += '<div class="pro-stat"><span>标注日志</span><b class="num" style="text-align:right">' +
      (logged ? '已入账 #' + logged.seq + '（哈希锁定，记录于 ' + esc(dateTimeStr(logged.payload.recordedAt)) + '）' +
        (vs.length ? '；' + vs.map(function (v) { return v.horizon + '判定' + v.verdict; }).join('；')
          : '；未到期判定')
        : '未入账（历史标注不回填，防马后炮）') + '</b></div>';
  }
  var addr = pick(m, ['address', 'addr', 'user']) || '';
  if (addr) html += '<div class="btn-row"><button class="btn sm" id="proMarkerProfile">看地址画像 ' +
    esc(shortAddr(addr)) + '</button><button class="btn ghost sm" id="proMarkerCopy">复制完整地址</button></div>';
  body.innerHTML = html + body.innerHTML;
  onEl('proMarkerProfile', function () { var mm = $('aiDetailModal'); if (mm) mm.classList.remove('open'); openProfile(addr); });
  onEl('proMarkerCopy', function () {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(addr).then(function () { toast('地址已复制'); },
        function () { toast('复制失败，地址见上方详情'); });
    } else toast('当前环境不支持一键复制，地址见上方详情');
  });
}
/* ── v3.32 聪明钱新开多/开空提醒 ──
   数据复用 loadChart 已拉的 getWhaleMarkers markers，不另发请求。
   首次拉取某币只登记不提醒（防历史刷屏）；之后新出现的开多/开空
   （30 分钟新鲜窗）提醒一次，去重键持久化，重启不重报。 */
var smartOpenSeen = load('chainradar.smartOpenSeen.v328', { keys: [], seeded: {} });
if (!smartOpenSeen || !Array.isArray(smartOpenSeen.keys)) smartOpenSeen = { keys: [], seeded: {} };
if (!smartOpenSeen.seeded) smartOpenSeen.seeded = {};
/* v3.32 标注日志（只追加哈希链）：实时标注入账、到期判定、成绩含错 */
var annotLog = null, annotLogError = '';
(function initAnnotLog() {
  if (!window.CRV328) { annotLogError = '标注日志模块未加载'; return; }
  var raw = null;
  try { raw = localStorage.getItem('chainradar.smartAnnotLog.v328'); } catch (e) {}
  var log = CRV328.createAnnotationLog(raw || null);
  if (!log.ok) {
    annotLogError = log.error;
    try { if (raw && !localStorage.getItem('chainradar.smartAnnotLog.v328.corrupt-backup'))
      localStorage.setItem('chainradar.smartAnnotLog.v328.corrupt-backup', raw); } catch (e) {}
    return;
  }
  annotLog = log;
})();
var annotLogSaveWarned = false;
function saveAnnotLog() {
  if (!annotLog) return;
  try { /* v3.51 标注账本按日志档位轮转：无限制不轮转，大容量×4，自动清理原口径 */
    var _lm = window.CRStorageGuard ? CRStorageGuard.getMode(localStorage) : 'auto';
    var _cap = window.CRStorageGuard ? CRStorageGuard.capFor(1500, _lm) : 1500;
    if (annotLog.entries().length > _cap && annotLog.rotate)
      annotLog.rotate(window.CRStorageGuard ? CRStorageGuard.capFor(1000, _lm) : 1000);
  } catch (e) {}
  try { localStorage.setItem('chainradar.smartAnnotLog.v328', annotLog.toJSON()); }
  catch (e) { if (!annotLogSaveWarned) { annotLogSaveWarned = true;
    toast('标注日志保存失败（本机存储满？），本页内仍继续记录'); } }
}
var PERIOD_MS = { '1m': 60e3, '3m': 180e3, '5m': 300e3, '15m': 900e3, '30m': 1800e3,
  '1h': 3600e3, '4h': 14400e3, '1d': 86400e3 };
function candlePriceAt(coin, targetMs) {
  if (coin !== state.symbol || !state.candles || !state.candles.length) return null;
  var span = PERIOD_MS[state.period] || 3600e3, best = null;
  for (var i = 0; i < state.candles.length; i++) {
    var c = state.candles[i];
    if (c.time <= targetMs && targetMs < c.time + span) return c.close;
    if (c.time <= targetMs) best = c;
  }
  /* 目标在最后一根之后：还没到期数据，不拿现价冒充到期价 */
  return null;
}
function processAnnotLog(markers) {
  if (!annotLog || !Array.isArray(markers)) return;
  var now = Date.now(), changed = false;
  markers.forEach(function (m) {
    var r = annotLog.appendAnnotation(m, now);
    if (r.appended) changed = true;
  });
  var verdicts = annotLog.appendDueVerdicts(candlePriceAt, now);
  verdicts.forEach(function (e) {
    changed = true;
    var v = e.payload;
    pushAlert('[标注判定] ' + v.coin + ' 聪明钱' + v.direction + ' ' + v.horizon + '后判定：' +
      v.verdict + '（方向涨跌 ' + (v.dirPct >= 0 ? '+' : '') + v.dirPct.toFixed(2) + '%）', v.coin);
  });
  if (changed) { saveAnnotLog(); if (state.bottomTab === 'klineopt') renderKlineOpt(); }
}
function annotLogCardHTML() {
  var V = window.CRV328;
  if (!V) return '';
  if (!annotLog) return '<div class="pane-card"><h3>聪明钱标注日志 <span class="ver-badge">v3.63</span></h3>' +
    '<p class="muted small">' + esc(annotLogError || '标注日志暂不可用') + '</p></div>';
  var entries = annotLog.entries(), sc = V.scorecard(entries), ver = annotLog.verify();
  function aggTx(a) { return a.total ? ('对 ' + a.correct + ' / 错 ' + a.wrong +
    (a.flat ? ' / 平 ' + a.flat : '') + ' · 对率 ' + a.winRate.toFixed(1) + '% · 平均方向 ' +
    (a.avgDirPct >= 0 ? '+' : '') + a.avgDirPct.toFixed(2) + '%') : '样本不足（未到期判定）'; }
  var verdictByKey = {};
  entries.forEach(function (e) { if (e.type === 'VERDICT')
    (verdictByKey[e.payload.key] = verdictByKey[e.payload.key] || []).push(e.payload); });
  var anns = entries.filter(function (e) { return e.type === 'ANNOTATION'; }).slice(-12).reverse();
  var rows = anns.map(function (e) {
    var a = e.payload, vs = verdictByKey[a.key] || [];
    var cur = a.coin === state.symbol && state.tickers[a.coin] ? state.tickers[a.coin].price : null;
    var inter = V.interim(a, cur);
    var status = vs.length ? vs.map(function (v) { return v.horizon + '判定' + v.verdict +
        '（' + (v.dirPct >= 0 ? '+' : '') + v.dirPct.toFixed(2) + '%）'; }).join('；')
      : inter ? '进行中 · ' + inter.state + '（方向 ' + (inter.dirPct >= 0 ? '+' : '') +
        inter.dirPct.toFixed(2) + '%）' : '进行中 · 待数据';
    return '<div class="pro-stat"><span>' + esc(dateTimeStr(a.markerTime)) + ' ' + esc(a.coin) +
      ' <b class="' + (a.direction === '开多' ? 'dir-long' : 'dir-short') + '">' + esc(a.direction) +
      '</b> ' + esc(fmtUsd(a.sizeUsd)) + ' ' + esc(shortAddr(a.address)) + '</span>' +
      '<b class="num" style="text-align:right">' + esc(status) + '</b></div>';
  }).join('');
  return '<div class="pane-card"><h3>聪明钱标注日志 · 回测对错 <span class="ver-badge">v3.63</span></h3>' +
    '<p class="muted small">只追加哈希链防马后炮：标注首次见到即锁定方向/时间/金额/地址，事后改不了' +
    '（校验 ' + (ver.ok ? '通过 ✓' : '失败：' + esc(ver.reason || '')) + '，账本头 ' +
    esc(String(annotLog.head()).slice(0, 12)) + '…）。只记实时标注（10分钟内），历史不回填；' +
    '到期 1h/4h/24h 按K线收盘价判定，成绩对错全计入。方向对错非收益，未扣费滑点。</p>' +
    '<div class="pro-stat"><span>已记录标注</span><b class="num">' + sc.annotations + ' 笔</b></div>' +
    '<div class="pro-stat"><span>总成绩（已判定 ' + sc.verdicts + ' 次）</span><b class="num">' + esc(aggTx(sc.overall)) + '</b></div>' +
    V.HORIZONS.map(function (hz) { return '<div class="pro-stat"><span>' + hz.label + '后</span><b class="num">' +
      esc(aggTx(sc.byHorizon[hz.key])) + '</b></div>'; }).join('') +
    '<div class="pro-stat"><span>开多 / 开空</span><b class="num">' + esc(aggTx(sc.long)) + ' ｜ ' + esc(aggTx(sc.short)) + '</b></div>' +
    (rows || '<p class="muted small">暂无标注：当前币出现聪明钱新开多/开空后自动入账，之后实时显示暂时对/错，到期判定进成绩。</p>') +
    '<div class="btn-row" style="margin-top:9px"><button class="btn ghost sm" id="annotLogExport">导出标注日志</button></div></div>';
}
/* v3.32 影子模型 A/B：A现有AI / B LightGBM本地 / C融合(含Kronos接口)。
   每根已收盘K线记一条预测入哈希链，到期判定；影子不下单不跟单。 */
var shadowState = { probUp: null, direction: '', at: 0, kronosProb: null, kronosAt: 0 };
function processShadow() {
  if (!annotLog || !window.CRShadow || !state.candles || state.candles.length < 70) return;
  var cs = state.candles, idx = cs.length - 2; /* 最后一根未收盘，用已收盘那根 */
  var candle = cs[idx], periodMs = PERIOD_MS[state.period] || 3600e3;
  var key = state.symbol + '|' + state.period + '|' + candle.time;
  var entries = annotLog.entries(), changed = false;
  /* 到期判定 */
  var judged = {};
  entries.forEach(function (e) { if (e.type === 'SHADOW_VERDICT') judged[e.payload.key] = 1; });
  entries.filter(function (e) { return e.type === 'SHADOW_PREDICTION'; }).forEach(function (e) {
    var pr = e.payload;
    if (judged[pr.key] || pr.coin !== state.symbol || pr.period !== state.period) return;
    var targetTime = pr.candleTime + pr.horizonCandles * periodMs;
    var target = null;
    for (var i = 0; i < cs.length; i++) if (cs[i].time === targetTime) { target = cs[i]; break; }
    if (!target || Date.now() < targetTime + periodMs) return; /* 目标K线收盘后才判定 */
    var changePct = (target.close - pr.price) / pr.price * 100;
    annotLog.ledger.append('SHADOW_VERDICT', { key: pr.key, coin: pr.coin, period: pr.period,
      candleTime: pr.candleTime, verdictAt: Date.now(), entryPrice: pr.price,
      verdictPrice: target.close, changePct: Math.round(changePct * 10000) / 10000,
      aVerdict: CRShadow.verdictOf(pr.aProb, changePct),
      bVerdict: CRShadow.verdictOf(pr.bProb, changePct),
      cVerdict: pr.cProb == null ? '弃权' : CRShadow.verdictOf(pr.cProb, changePct) }, Date.now());
    changed = true;
  });
  /* 新预测（同币同周期同K线只记一次） */
  var exists = entries.some(function (e) {
    return e.type === 'SHADOW_PREDICTION' && e.payload.key === key; });
  var pred = CRShadow.predictLgbm(cs, idx);
  if (pred) { shadowState.probUp = pred.probUp; shadowState.direction = pred.direction;
    shadowState.at = candle.time; }
  if (!exists && pred) {
    var base = null;
    try { if (window.CRAnalysis && CRAnalysis.scoreDirection && state.tickers[state.symbol])
      base = CRAnalysis.scoreDirection(state.tickers[state.symbol]); } catch (e) {}
    var aProb = base && base.score != null && base.direction !== '中性'
      ? Math.max(0.05, Math.min(0.95, 0.5 + base.score / 200)) : null;
    var record = function (kronosProb) {
      var cProb = kronosProb == null ? null : CRShadow.blend(pred.probUp, kronosProb);
      annotLog.ledger.append('SHADOW_PREDICTION', { key: key, coin: state.symbol,
        period: state.period, candleTime: candle.time, recordedAt: Date.now(),
        price: candle.close, horizonCandles: CRShadow.HORIZON_CANDLES,
        aProb: aProb, aDirection: base ? base.direction : '数据不足',
        bProb: Math.round(pred.probUp * 10000) / 10000,
        kronosProb: kronosProb, cProb: cProb == null ? null : Math.round(cProb * 10000) / 10000,
        note: '影子对照不下单' }, Date.now());
      saveAnnotLog();
      if (state.bottomTab === 'klineopt') renderKlineOpt();
    };
    if (settings.kronosEndpoint) {
      CRShadow.fetchKronos(settings.kronosEndpoint, state.symbol, state.period, cs.slice(0, idx + 1))
        .then(function (k) {
          shadowState.kronosProb = k ? k.probUp : null; shadowState.kronosAt = Date.now();
          record(k ? k.probUp : null);
        });
    } else record(null);
    changed = true;
  }
  if (changed) saveAnnotLog();
}
function shadowCardHTML() {
  if (!window.CRShadow) return '';
  var meta = CRShadow.modelMeta(), ks = CRShadow.kronosStatus(settings.kronosEndpoint);
  var ab = annotLog ? CRShadow.abScorecard(annotLog.entries()) : null;
  function armTx(name, a) { return '<div class="pro-stat"><span>' + name + '</span><b class="num">' +
    (a && a.total ? '对 ' + a.correct + ' / 错 ' + a.wrong + ' · 对率 ' + a.winRate.toFixed(1) + '%' +
      (a.abstain ? '（弃权 ' + a.abstain + '）' : '') : '样本不足（待到期判定）') + '</b></div>'; }
  var cur = shadowState.probUp == null ? '数据不足（需70根K线）'
    : shadowState.direction + ' · 涨概率 ' + (shadowState.probUp * 100).toFixed(1) +
      '%（未来4根K线）' + (shadowState.kronosProb != null
        ? ' · Kronos涨概率 ' + (shadowState.kronosProb * 100).toFixed(1) + '%' : '');
  return '<div class="pane-card"><h3>Kronos + LightGBM 影子模型 <span class="ver-badge">v3.63</span></h3>' +
    '<p class="muted small">影子对照<b>不下单、不跟单</b>，只记预测到期验对错。LightGBM 本地真跑：' +
    esc(meta ? meta.trainedOn + '，' + meta.trees + '棵小树；' + meta.validation : '模型未加载') + '。</p>' +
    '<div class="pro-stat"><span>当前影子预测（' + esc(state.symbol) + ' ' + esc(state.period) +
    '）</span><b class="num">' + esc(cur) + '</b></div>' +
    '<p class="muted small">' + esc(ks.text) + '</p>' +
    (ab ? armTx('A 现有AI方向', ab.A) + armTx('B LightGBM影子', ab.B) +
      armTx('C 融合(含Kronos)', ab.C) +
      '<div class="pro-stat"><span>A/B增量（B-A / C-B）</span><b class="num">' +
      (ab.deltaBA == null ? '样本不足' : (ab.deltaBA >= 0 ? '+' : '') + ab.deltaBA.toFixed(1) + '个百分点') +
      ' / ' + (ab.deltaCB == null ? '无Kronos数据' : (ab.deltaCB >= 0 ? '+' : '') + ab.deltaCB.toFixed(1) + '个百分点') +
      '（已判定 ' + ab.judged + ' / 预测 ' + ab.predictions + '）</b></div>' : '') +
    '<div class="inline-form" style="margin-top:9px"><input id="kronosEndpoint" type="url" ' +
    'placeholder="Kronos-mini接口地址（自备服务器，可空）" value="' + esc(settings.kronosEndpoint) + '">' +
    '<button class="btn sm" id="kronosSave">保存接口</button></div>' +
    '<p class="muted small">接口约定：POST {symbol,period,candles} 返回 {probUp} 或 {forecastClose}。' +
    '没有服务器就留空，LightGBM影子照常跑，C组不计。</p></div>';
}
function processSmartOpenAlerts(markers, sym) {
  var V = window.CRV328;
  if (!V || !Array.isArray(markers) || !markers.length) return 0;
  var r = V.collectNewOpens(markers, smartOpenSeen.keys,
    { seeded: !!smartOpenSeen.seeded[sym], now: Date.now() });
  smartOpenSeen.keys = r.seenKeys.slice(-2000);
  smartOpenSeen.seeded[sym] = 1;
  save('chainradar.smartOpenSeen.v328', smartOpenSeen);
  if (!r.fresh.length || !settings.smartOpenAlert.enabled) return 0;
  showSmartOpenAlert(r.fresh, sym);
  return r.fresh.length;
}
function showSmartOpenAlert(fresh, sym) {
  var V = window.CRV328, cfg = settings.smartOpenAlert;
  var top = fresh[0], dir = V.openDirection(top);
  var title = fresh.length > 1
    ? sym + ' 聪明钱新开仓 ' + fresh.length + ' 笔（最大 ' + dir + ' ' + V.fmtUsd(V.markerUsd(top)) + '）'
    : V.alertText(top);
  var body = fresh.slice(0, 3).map(function (m) { return V.labelText(m); }).join('；') +
    (fresh.length > 3 ? ' 等' : '') + ' · 点开看详情（图上已标注）';
  pushAlert('[聪明钱开仓] ' + title + '：' + body, sym);
  if (cfg.banner) {
    var el = $('signalBanner');
    if (el) {
      el.innerHTML = '<button class="sb-close" id="signalBannerClose" aria-label="关闭">✕</button>' +
        '<div class="sb-title ' + (dir === '开多' ? 'dir-long' : 'dir-short') + '">' + esc(title) +
        '</div><div class="sb-sub">' + esc(body) + '</div>';
      el.hidden = false;
      el.onclick = function () { el.hidden = true; gotoSymbolChart(sym); openSmartMarkerDetail(top, fresh); };
      onEl('signalBannerClose', function (e) { e.stopPropagation(); el.hidden = true; });
      clearTimeout(signalBannerTimer);
      signalBannerTimer = setTimeout(function () { el.hidden = true; }, 12000);
    }
  }
  if (cfg.sound) {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (AC) { var ctx = showSmartOpenAlert._ctx || (showSmartOpenAlert._ctx = new AC());
        if (ctx.state === 'suspended' && ctx.resume) ctx.resume();
        var o = ctx.createOscillator(), g = ctx.createGain();
        o.frequency.value = dir === '开多' ? 880 : 520;
        g.gain.setValueAtTime(0.12, ctx.currentTime);
        g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
        o.connect(g); g.connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.36); }
    } catch (e) {}
  }
  if (cfg.vibrate && navigator.vibrate &&
      !(window.CR314 && CR314.vibrateOn && !CR314.vibrateOn(2))) {
    try { navigator.vibrate(dir === '开多' ? [180, 80, 180] : [300, 100, 300]); } catch (e) {}
  }
}
function ensureChart(i) {
  if (state.charts[i]) return state.charts[i];
  var el = $('chartEl' + (i + 1));
  var inst = null;
  if (window.ChartEngine && ChartEngine.create) { try { inst = ChartEngine.create(el, chartOpts()); } catch (e) { inst = null; } }
  if (!inst && window.CRChart && CRChart.create) { try { inst = CRChart.create(el, chartOpts()); } catch (e) { inst = null; } }
  if (!inst) inst = fallbackChart(el);
  state.charts[i] = inst; return inst;
}
function fallbackChart(el) { /* 模块缺失时的极简蜡烛渲染，保证外壳可用 */
  var canvas = document.createElement('canvas'); el.appendChild(canvas);
  var data = [], markers = [];
  function draw() {
    var w = el.clientWidth, h = el.clientHeight; if (!w || !h) return;
    var dpr = window.devicePixelRatio || 1;
    canvas.width = w * dpr; canvas.height = h * dpr; canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
    var ctx = canvas.getContext('2d'); ctx.scale(dpr, dpr);
    ctx.fillStyle = settings.theme === 'light' ? '#ffffff' : '#0d121b'; ctx.fillRect(0, 0, w, h);
    if (!data.length) { ctx.fillStyle = '#6b778c'; ctx.font = '13px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('K线数据暂不可用', w / 2, h / 2); return; }
    var padR = 64, padB = 22, volH = h * 0.14, priceH = h - padB - volH;
    var hi = -Infinity, lo = Infinity, vmax = 0;
    data.forEach(function (c) { hi = Math.max(hi, c.high); lo = Math.min(lo, c.low); vmax = Math.max(vmax, c.volume || 0); });
    var span = (hi - lo) || 1; hi += span * 0.06; lo -= span * 0.06;
    var cw = (w - padR) / data.length, bw = Math.max(1, cw * 0.65);
    var upC = settings.cnColors ? '#f6465d' : '#0ecb81', dnC = settings.cnColors ? '#0ecb81' : '#f6465d';
    ctx.strokeStyle = 'rgba(45,55,73,.5)'; ctx.fillStyle = '#6b778c'; ctx.font = '10px monospace'; ctx.textAlign = 'left';
    for (var g = 0; g <= 4; g++) { var y = priceH * g / 4, p = hi - (hi - lo) * g / 4;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w - padR, y); ctx.stroke();
      ctx.fillText(fmtPrice(p), w - padR + 6, y + 3); }
    function Y(p) { return (hi - p) / (hi - lo) * priceH; }
    data.forEach(function (c, i) { var x = i * cw + cw / 2, col = c.close >= c.open ? upC : dnC;
      ctx.strokeStyle = col; ctx.fillStyle = col;
      ctx.beginPath(); ctx.moveTo(x, Y(c.high)); ctx.lineTo(x, Y(c.low)); ctx.stroke();
      var y1 = Y(Math.max(c.open, c.close)), y2 = Y(Math.min(c.open, c.close));
      ctx.fillRect(x - bw / 2, y1, bw, Math.max(1, y2 - y1));
      if (vmax) { var vh = (c.volume || 0) / vmax * volH; ctx.globalAlpha = 0.55;
        ctx.fillRect(x - bw / 2, priceH + volH - vh, bw, vh); ctx.globalAlpha = 1; } });
    var t0 = data[0].time, t1 = data[data.length - 1].time;
    markers.forEach(function (m) { var mt = num(pick(m, ['time', 't', 'timestamp'])); if (!mt) return;
      if (mt < 1e12) mt *= 1000; if (mt < t0 || mt > t1) return;
      var x = (mt - t0) / Math.max(1, t1 - t0) * (w - padR);
      var buy = /buy|long|open_long/i.test(String(pick(m, ['side', 'dir', 'type']) || 'buy'));
      var mp = num(pick(m, ['price', 'px'])); var y = mp ? Y(mp) : (buy ? priceH - 14 : 14);
      ctx.fillStyle = buy ? upC : dnC; ctx.beginPath();
      if (buy) { ctx.moveTo(x, y - 6); ctx.lineTo(x - 5, y + 3); ctx.lineTo(x + 5, y + 3); }
      else { ctx.moveTo(x, y + 6); ctx.lineTo(x - 5, y - 3); ctx.lineTo(x + 5, y - 3); }
      ctx.closePath(); ctx.fill(); });
  }
  var ro = window.ResizeObserver ? new ResizeObserver(draw) : null;
  if (ro) ro.observe(el);
  return { setData: function (c, m) { data = c || []; markers = m || []; draw(); },
    setIndicators: function () {}, setDrawingTool: function () {}, setMarkerFilter: function () {},
    resize: draw, destroy: function () { if (ro) ro.disconnect(); canvas.remove(); } };
}
function filteredMarkers() {
  if (typeof proCfg !== 'undefined' && proCfg && proCfg.smartLayer === false) return [];
  var list = Array.isArray(state.markers) ? state.markers.slice() : [];
  if (state.markerFilter === 'off') return [];
  if (state.markerFilter === 'open') list = list.filter(function (m) {
    return /open/i.test(String(pick(m, ['type', 'action', 'kind']) || '')) || m.isOpen; });
  if (state.markerFilter === 'large') list = list.filter(function (m) {
    var u = num(pick(m, ['sizeUsd', 'usd', 'notional', 'valueUsd'])); return u != null && u >= settings.largeUsd; });
  if (state.markerFilter === 'watched') list = list.filter(function (m) { return m.watched || m.isWatched || m.watch; });
  if (state.markerLimit > 0 && list.length > state.markerLimit) list = list.slice(-state.markerLimit);
  return list;
}
function applyChart(i) {
  var inst = ensureChart(i), d = state.chartData[i];
  var aiMk = (i === 0 && state.aiSignals && window.CRAnalysis.chartTimingMarkers)
    ? window.CRAnalysis.chartTimingMarkers(d.candles || [],
        { density: state.kopt.density, threshold: state.kopt.threshold }) : [];
  if (i === 0) state.timingMarkers = aiMk;
  var liveMk = (i === 0 && state.liveMarker && state.aiSignals &&
    !aiMk.some(function (m) { return m.time === state.liveMarker.time && m.direction === state.liveMarker.direction; }))
    ? [state.liveMarker] : [];
  /* v3.32 K线修复：图表实例只创建一次，旧版切换周期/币种从不通知图表，
     图表周期冻结在创建时刻（如1d），setData把30m数据擅自聚合成日线，
     只剩十几根、指标全--。每次喂数据前先同步周期与币种。 */
  try { if (inst.setPeriod) inst.setPeriod(i === 0 ? state.mainPeriod : state.subPeriods[i - 1]); } catch (e) {}
  try { if (inst.setSymbolInfo) inst.setSymbolInfo({ symbol: i === 0 ? state.mainSymbol : state.subSymbols[i - 1],
    interval: i === 0 ? state.mainPeriod : state.subPeriods[i - 1] }); } catch (e) {}
  try { var subMk = i === 0 ? [] : (window.CRAnalysis.chartTimingMarkers
      ? CRAnalysis.chartTimingMarkers(d.candles || [], { density: state.kopt.density, threshold: state.kopt.threshold }) : []);
    var cellSym = i === 0 ? state.mainSymbol : state.subSymbols[i - 1];
    var am = state.alertMarkers && state.alertMarkers[cellSym];
    var lastC = (d.candles || [])[(d.candles || []).length - 1];
    var alertMk = (am && lastC) ? [{ time: lastC.time != null ? lastC.time : lastC.t,
      price: am.direction === '做空' ? lastC.high : lastC.low, side: am.direction === '做空' ? 'sell' : 'buy',
      kind: 'ai-signal', direction: am.direction, strength: am.strength,
      label: (am.direction === '做空' ? '▼做空 ' : '▲做多 ') + (am.strength || '') + ' 提醒',
      detail: '信号提醒加入多图：' + cellSym + ' ' + am.direction + ' 强度' + (am.strength || '') }] : [];
    var lm = state.launchMarkers && state.launchMarkers[cellSym];
    var launchMk = (lm && lastC) ? [{ time: lm.time || (lastC.time != null ? lastC.time : lastC.t),
      price: lm.price || lastC.close, side: lm.stage === '危险顶' ? 'sell' : 'buy',
      kind: 'ai-signal', direction: lm.stage === '危险顶' ? '做空' : '做多', strength: lm.score,
      label: '🚀' + lm.stage + '点 ' + (lm.score || ''),
      detail: '启动雷达：' + cellSym + ' ' + lm.stage + ' 证据分' + (lm.score || '') + '（证据分非胜率，只提醒不下单）' }] : [];
    var wickMk = [];
    try {
      if (window.CRWick && (d.candles || []).length >= 30) {
        var _ws = CRWick.scan(d.candles || [], { excludeLast: true });
        wickMk = (_ws.signals || []).slice(0, 12).map(function (sg) {
          return { time: sg.time, price: sg.tip,
            side: sg.dir === '做空' ? 'sell' : 'buy', kind: 'ai-signal',
            direction: sg.dir, strength: sg.score,
            label: '📌' + sg.kind + ' ' + sg.score,
            detail: '插针指标：' + cellSym + ' ' + sg.evidence +
              '（证据分非胜率，只提醒不下单）' };
        });
      }
    } catch (e) { wickMk = []; }
    inst.setData(d.candles || [], (i === 0 ? filteredMarkers().concat(aiMk, liveMk)
      : subMk.concat((state.subSymbols[i-1] === state.symbol) ? filteredMarkers() : [])).concat(alertMk, launchMk, wickMk)); } catch (e) {}
  try { if (inst.setIndicators) inst.setIndicators(state.indicators.slice()); } catch (e) {}
  try { /* v3.51 猎杀区带：每张图按自身K线算，缓存供信号卡/Amani/模拟用 */
    var hSym = i === 0 ? state.mainSymbol : state.subSymbols[i - 1];
    var hT = state.tickers[hSym] || {};
    var hPer = i === 0 ? state.mainPeriod : state.subPeriods[i - 1];
    refreshHLReal(false); /* 阶段1 真实(HL)后台匀速扫描，缓存5分钟不重复打 */
    var hz = window.CRHunting ? CRHunting.compute(d.candles || [],
      { price: hT.price, funding: huntFunding(hT), excludeLast: true,
        symbol: hSym, hlReal: hlRealFor(hSym), hlRealError: hlRealState.error }) : null;
    if (hz) { hz.symbol = hSym; hz.period = hPer;
      var _lc = (d.candles || [])[(d.candles || []).length - 1];
      hz.dataAt = _lc ? (_lc.time != null ? _lc.time : _lc.t) : null;
      hz.comp = gateHuntComp(CRHunting.composite(d.candles || [], Object.assign({ hunt: hz, funding: huntFunding(hT),
        excludeLast: true, trendScore: huntTrendScore(hT, d.candles || []) }, huntSmartOi(hSym))),
        hz, (d.candles || []).length, hPer);
      hz.dataMeta = hz.comp ? hz.comp.dataMeta : null;
      huntCache[hSym + '|' + hPer] = { at: Date.now(), z: hz };
    } else { delete huntCache[hSym + '|' + hPer]; } /* 无区清旧缓存，不报旧距离 */
    if (inst.setHuntingZones) inst.setHuntingZones(hz);
  } catch (e) { try { if (inst.setHuntingZones) inst.setHuntingZones(null); } catch (e2) {} }
  try { if (inst.setMarkerFilter) inst.setMarkerFilter(state.markerFilter); } catch (e) {}
  if (i === 0) $('markerCnt').textContent = state.markerFilter === 'off' ? '' :
    '标记 ' + filteredMarkers().length + (state.markerLimit ? '/' + state.markerLimit : '（不限）');
  var last = (d.candles || [])[(d.candles || []).length - 1];
  if (i === 0 && last) $('ohlcReadout').textContent = state.symbol + ' ' + state.period +
    '  开 ' + fmtPrice(last.open) + '  高 ' + fmtPrice(last.high) + '  低 ' + fmtPrice(last.low) +
    '  收 ' + fmtPrice(last.close) + '  量 ' + fmtQty(last.volume) + '   ·   滚轮缩放 / 拖动平移 / 双击复位';
}
var chartLoadSeq = [0,0,0,0,0,0];
var chartCache = {}, chartInflight = {}; /* v3.51 多图共用缓存+请求合并：同币同周期30秒内不重复请求 */
/* v3.63 chartCache 存最长：条目记根数 n 与请求上限 reqLimit，120根的缓存
   不许喂160/500根的需求（旧版只按币|周期命中，短缓存冒充长数据）；
   请求过 limit 仍只拿到更少根数=该币就这么多，reqLimit 命中不反复重拉。 */
function chartRawCount(raw) { try { return normCandles(raw).length; } catch (e) { return 0; } }
function chartCachePut(ck, raw, reqLimit) {
  if (!raw) return;
  var n = chartRawCount(raw); if (!n) return;
  var old = chartCache[ck];
  if (old && (old.n || 0) > n && Date.now() - old.at < 300000) {
    old.reqLimit = Math.max(old.reqLimit || 0, reqLimit || 0); return; /* 保留更长一份 */
  }
  chartCache[ck] = { at: Date.now(), raw: raw, n: n, reqLimit: reqLimit || n };
}
function chartCacheHit(ck, limit, ttlMs) {
  var cc = chartCache[ck];
  if (!cc || !cc.raw || Date.now() - cc.at >= ttlMs) return null;
  if (cc.n == null) cc.n = chartRawCount(cc.raw);
  return (cc.n >= limit || (cc.reqLimit || 0) >= limit) ? cc.raw : null;
}
function chartFetch(sym, per, limit, ttlMs, hint) {
  var ck = sym + '|' + per;
  var hit = chartCacheHit(ck, limit, ttlMs);
  if (hit) return Promise.resolve(hit);
  var inf = chartInflight[ck];
  if (inf && (inf.limit || 0) >= limit) return inf.promise;
  /* 在途请求根数不够：等它结束再按大 limit 补拉，不拿短数据凑数 */
  var base = inf ? inf.promise.catch(function () { return null; }) : Promise.resolve(null);
  var prom = base.then(function () {
    var hit2 = chartCacheHit(ck, limit, ttlMs);
    if (hit2) return hit2;
    return safe(function () { return API.getKlines(sym, per, limit, { source: hint }); }, null);
  }).then(function (r) {
    if (chartInflight[ck] && chartInflight[ck].promise === prom) delete chartInflight[ck];
    if (r) chartCachePut(ck, r, limit);
    return r;
  });
  chartInflight[ck] = { promise: prom, limit: limit };
  return prom;
}
async function loadChart(i) {
  var seq = ++chartLoadSeq[i]; /* v3.32 长运行/快速切币：旧请求晚回不许覆盖新图 */
  var sym = i === 0 ? state.mainSymbol : state.subSymbols[i - 1];
  var per = i === 0 ? state.mainPeriod : state.subPeriods[i - 1];
  var st = $('chartState' + (i + 1));
  var had = state.chartData[i].candles && state.chartData[i].candles.length;
  if (!had) { st.innerHTML = '<div class="chart-loading"><p>正在获取 ' + esc(sym) + ' ' + esc(per) +
    ' K线（多交易所自动补位）…</p><div style="width:70%">' + skeleton(6) + '</div></div>';
    st.classList.add('show'); }
  var hint = state.tickers[sym] && state.tickers[sym].source;
  var ck = sym + '|' + per, cc = chartCache[ck];
  if (cc && cc.raw) { var _c0 = normCandles(cc.raw);
    if (_c0.length) { state.chartData[i].candles = _c0; applyChart(i);
      if (i === 0) { try { if (window.CRPerf) CRPerf.chartShown(sym); } catch (e) {} }
      st.classList.remove('show'); } } /* 先出缓存图再刷新，不白屏打转 */
  var raw = await chartFetch(sym, per, 500, 30000, hint); /* v3.63 短缓存不喂500根 */
  var candles = normCandles(raw);
  if (seq !== chartLoadSeq[i]) return;
  if (i === 0 && sym !== state.mainSymbol) return;
  if (!candles.length) {
    var msg = (raw && raw.message) || (sym + ' K线获取失败：各交易所均无数据或网络受限。');
    if (had) { st.innerHTML = '<div class="chart-error"><p>' + esc(msg) +
        '</p><p class="muted small">已保留上一批K线继续显示。</p>' +
        '<button class="btn sm" data-chart-retry="' + i + '">重试获取</button></div>';
    } else {
      state.chartData[i] = { candles: [] }; applyChart(i);
      st.innerHTML = '<div class="chart-error"><p><b>' + esc(sym) + ' K线暂无数据</b></p><p>' +
        esc(msg) + '</p><button class="btn sm" data-chart-retry="' + i + '">重试获取</button></div>';
    }
    st.classList.add('show');
    var rb = st.querySelector('[data-chart-retry]');
    if (rb) rb.onclick = function () { loadChart(i); };
    return;
  }
  st.classList.remove('show'); st.innerHTML = '';
  state.chartData[i].candles = candles;
  state.chartData[i].source = (raw && raw.source) || '';
  state.chartData[i].note = (raw && raw.note) || '';
  if (i === 0) { state.candles = candles; state.klineSource = state.chartData[i].source;
    var day = candles.filter(function (c) { return c.time >= Date.now() - 864e5; });
    if (day.length) { $('stHigh').textContent = fmtPrice(Math.max.apply(null, day.map(function (c) { return c.high; })));
      $('stLow').textContent = fmtPrice(Math.min.apply(null, day.map(function (c) { return c.low; }))); } }
  applyChart(i);
  if (i === 0) { try { if (window.CRPerf) CRPerf.chartShown(sym); } catch (e) {} }
  if (i === 0) processShadow();
  if (i === 0) {
    if (state.chartData[0].note) $('ohlcReadout').textContent += ' · ' + state.chartData[0].note;
    else if (state.klineSource) $('ohlcReadout').textContent += ' · K线来源 ' + state.klineSource;
    if (state.bottomTab === 'klineopt') renderKlineOpt();
    var mk = await safe(function () { return SM.markers(sym, state.markerLimit || 1000); }, null);
    if (sym !== state.mainSymbol) return;
    state.markers = Array.isArray(mk) ? mk : (mk && pick(mk, ['markers', 'data', 'list'])) || [];
    applyChart(0); liveSignalTick((state.tickers[sym] || {}).price, true);
    processSmartOpenAlerts(state.markers, sym); /* v3.32 新开多/开空提醒（去重） */
    processAnnotLog(state.markers); /* v3.32 标注入账+到期判定 */
    feedCopySignals(state.markers); /* 聪明钱新信号喂跟单引擎（新鲜+去重，见 feedCopySignals） */
  }
}
function setLayout(n) {
  if (window.innerWidth <= 768 && n > 2) n = 2; /* 手机只单/双图上下排 */
  state.layout = n; persist();
  if ([1,2,4,6].indexOf(n) >= 0) $('layoutSel').value = String(n);
  var wrap = $('chartWrap');
  wrap.classList.remove('zoom');
  for (var zi = 0; zi < 6; zi++) { var zc = $('chartCell' + (zi + 1)); if (zc) zc.classList.remove('zoomed'); }
  wrap.classList.toggle('dual', n === 2); wrap.classList.toggle('tri', n === 3);
  wrap.classList.toggle('quad', n === 4); wrap.classList.toggle('five', n === 5);
  wrap.classList.toggle('six', n === 6);
  for (var i = 1; i < 6; i++) { var c = $('chartCell' + (i + 1)); if (c) c.hidden = i >= n; }
  fillSubSelects(); updateCellTags();
  requestAnimationFrame(function () {
    for (var i = 0; i < n; i++) { var inst = ensureChart(i);
      try { if (inst.resize) inst.resize(); } catch (e) {} applyChart(i); }
    for (var j = 1; j < n; j++) loadChart(j);
  });
}
function updateCellTags() {
  for (var i = 1; i < 6; i++) {
    var sym = state.subSymbols[i - 1], t = state.tickers[sym];
    var px = $('cellPx' + (i + 1));
    if (px) px.textContent = t ? fmtPrice(t.price) + ' ' + fmtPct(t.change) : '';
    var cell = $('chartCell' + (i + 1));
    if (cell) cell.classList.toggle('active', state.activeChart === i);
  }
  var c0 = $('chartCell1'); if (c0) c0.classList.toggle('active', state.activeChart === 0);
  var tag1 = $('chartTag1'); if (tag1) tag1.textContent = state.mainSymbol + ' · ' + state.mainPeriod;
  var mt = state.tickers[state.mainSymbol], mpx = $('cellPx1');
  if (mpx) mpx.textContent = mt ? fmtPrice(mt.price) + ' ' + fmtPct(mt.change) : '';
  /* v3.51 删除入口：多图时每版块红色「× 删除」可见，只剩一张隐藏防删到零图；清空多图同步显隐 */
  $$('[data-delcell]').forEach(function (b) { b.hidden = state.layout <= 1; });
  var cb = $('btnClearMulti'); if (cb) cb.hidden = state.layout <= 1;
  renderOpenTabs();
}
function renderOpenTabs() {
  var box = $('openTabs'); if (!box) return;
  box.innerHTML = state.openTabs.map(function (sym) {
    return '<button class="open-tab' + (sym === state.symbol ? ' on' : '') +
      '" data-tab="' + esc(sym) + '">' + esc(sym) +
      '<span class="x" data-tabclose="' + esc(sym) + '">×</span></button>'; }).join('');
  box.querySelectorAll('[data-tab]').forEach(function (b) { b.onclick = function (e) {
    if (e.target.dataset.tabclose) return; quickOpenSymbol(b.dataset.tab); }; });
  box.querySelectorAll('[data-tabclose]').forEach(function (x) { x.onclick = function (e) {
    e.stopPropagation(); state.openTabs = state.openTabs.filter(function (y) {
      return y !== x.dataset.tabclose; }); persist(); renderOpenTabs(); }; });
}
function quickOpenSymbol(sym) { /* 币安式点击快速查看：换当前版块，其他版块不变 */
  sym = String(sym || '').toUpperCase(); if (!sym) return;
  if (state.openTabs.indexOf(sym) < 0) state.openTabs.push(sym);
  if (state.layout > 1 && state.activeChart > 0) {
    state.subSymbols[state.activeChart - 1] = sym; state.symbol = sym;
    state.chartData[state.activeChart] = {}; resetCurrentContext(sym); persist(); fillSubSelects();
    updateCellTags(); renderOpenTabs(); loadChart(state.activeChart);
  } else { persist(); renderOpenTabs(); selectSymbol(sym); }
  prefetchCharts();
}
function prefetchCharts() { /* 常用币预取：错峰300ms，复用缓存/合并，不打风暴 */
  state.watchlist.slice(0, 8).forEach(function (sym, idx) {
    if (chartCacheHit(sym + '|' + state.period, 500, 30000)) return;
    setTimeout(function () { chartFetch(sym, state.period, 500, 30000); }, idx * 300);
  });
}
function resetCurrentContext(sym) {
  /* v3.62 切当前币必清旧币共识/衍生/成交/盘口并重拉，防AI拿A币解释B币 */
  state.contextSymbol = sym;
  state.deriv = null; state.consensus = null; state.trades = []; state.book = null;
  state.liveMarker = null; state.liveSignal = null;
  try { refreshDeriv(); refreshBookTrades(); refreshConsensus(); } catch (e) {}
}
function activateCell(i) { /* 点版块设当前：Amani/监控此币跟随 */
  var prevSym = state.symbol;
  state.activeChart = i; state.cellViewedAt[i] = Date.now();
  if (i > 0) { state.symbol = state.subSymbols[i - 1]; state.period = state.subPeriods[i - 1]; }
  else { state.symbol = state.mainSymbol; state.period = state.mainPeriod; }
  if (state.symbol !== prevSym) resetCurrentContext(state.symbol);
  persist(); updateCellTags();
  if (typeof renderHeader === 'function') renderHeader();
}
/* v3.51 放大单个版块：只放大被点的那张图（含副图币），不换成主图；
   返回多图恢复原布局与原位置。旧版 setLayout(1) 永远显示主图币。 */
function expandCell(i) {
  if (state.layout <= 1) return;
  state.prevLayout = state.layout; activateCell(i);
  var wrap = $('chartWrap'); if (!wrap) return;
  wrap.classList.add('zoom');
  for (var j = 0; j < 6; j++) { var c = $('chartCell' + (j + 1));
    if (c) c.classList.toggle('zoomed', j === i); }
  var back = $('btnBackMulti'); if (back) back.hidden = false;
  requestAnimationFrame(function () { var inst = ensureChart(i);
    try { if (inst.resize) inst.resize(); } catch (e) {} applyChart(i); });
  toast('已放大 ' + cellSymbols()[i] + ' 单图，点「返回多图」回去');
}
function unexpandCell() {
  var wrap = $('chartWrap');
  if (wrap) { wrap.classList.remove('zoom');
    for (var j = 0; j < 6; j++) { var c = $('chartCell' + (j + 1));
      if (c) c.classList.remove('zoomed'); } }
  var back = $('btnBackMulti'); if (back) back.hidden = true;
  if (state.prevLayout > 1) setLayout(state.prevLayout);
}
function addChartSymbol(sym, period) { /* 点+添加另一种币：原图保留，新版块并排 */
  var max = window.innerWidth <= 768 ? 2 : 6;
  if (state.layout >= max) { toast('最多同时看 ' + max + ' 个币，先点红色「删除」关掉一个再添加'); return false; }
  var idx = state.layout; /* 新版块下标 */
  state.subSymbols[idx - 1] = sym;
  state.subPeriods[idx - 1] = PERIODS.indexOf(period) >= 0 ? period : (state.period || '1h');
  state.cellViewedAt[idx] = Date.now();
  state.chartData[idx] = {}; state.activeChart = idx; state.symbol = sym; state.period = state.subPeriods[idx - 1]; resetCurrentContext(sym);
  if (state.openTabs.indexOf(sym) < 0) state.openTabs.push(sym);
  persist(); setLayout(idx + 1); toast('已添加 ' + sym + ' 并排显示，原图保留');
  return true;
}

function cellSymbols() {
  return [state.mainSymbol].concat(state.subSymbols.slice(0, Math.max(0, state.layout - 1)));
}
function flashCell(i) {
  var cell = $('chartCell' + (i + 1)); if (!cell) return;
  cell.classList.remove('cell-flash'); void cell.offsetWidth;
  cell.classList.add('cell-flash');
  setTimeout(function () { cell.classList.remove('cell-flash'); }, 2400);
  try { cell.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) {}
}
function replaceCell(i, sym, period) {
  var old = cellSymbols()[i];
  if (i === 0) { state.mainSymbol = sym; if (PERIODS.indexOf(period) >= 0) state.mainPeriod = period; }
  else { state.subSymbols[i - 1] = sym; if (PERIODS.indexOf(period) >= 0) state.subPeriods[i - 1] = period; }
  state.chartData[i] = {}; state.activeChart = i; state.symbol = sym;
  state.period = i === 0 ? state.mainPeriod : state.subPeriods[i - 1]; resetCurrentContext(sym);
  state.cellViewedAt[i] = Date.now();
  if (state.openTabs.indexOf(sym) < 0) state.openTabs.push(sym);
  persist(); setLayout(state.layout); loadChart(i); flashCell(i);
  toast('多图已满：已用 ' + sym + ' 替换 ' + old + ' 版块，其他图保留');
}
function showFullChartDialog(sym, period) {
  var old = $('fullChartDialog'); if (old) old.remove();
  var cells = cellSymbols();
  var cur = Math.min(state.activeChart, cells.length - 1);
  var least = 0;
  for (var i = 1; i < cells.length; i++) {
    if ((state.cellViewedAt[i] || 0) < (state.cellViewedAt[least] || 0)) least = i;
  }
  var box = document.createElement('div');
  box.id = 'fullChartDialog'; box.className = 'full-chart-dialog';
  box.innerHTML = '<div class="fcd-card"><b>多图已满（' + cells.length + ' 个）</b>' +
    '<p>' + esc(sym) + ' 还没加入。选一个版块替换，或取消后点红色「删除」关掉一个再点提醒。</p>' +
    '<button class="btn primary" data-fcd="least">替换最久未看：' + esc(cells[least]) + '</button>' +
    '<button class="btn" data-fcd="cur">替换当前版块：' + esc(cells[cur]) + '</button>' +
    '<button class="btn" data-fcd="cancel">取消，不加入</button></div>';
  document.body.appendChild(box);
  box.querySelectorAll('[data-fcd]').forEach(function (b) {
    b.onclick = function () {
      box.remove();
      if (b.dataset.fcd === 'least') replaceCell(least, sym, period);
      else if (b.dataset.fcd === 'cur') replaceCell(cur, sym, period);
      else toast('已取消，' + sym + ' 未加入多图，原图保留');
    };
  });
}
/* v3.51 点击提醒加入多图：等同点币名旁「+」选了提醒币，原图保留；
   已在版块里不重复加只定位；满了弹窗二选一，不静默失败。 */
function addAlertToMultiChart(a) {
  var sym = String((a && (a.symbol || a.coin)) || a || '').toUpperCase().trim();
  if (!sym) return false;
  var period = a && PERIODS.indexOf(a.period) >= 0 ? a.period
    : (state.activeChart === 0 ? state.mainPeriod : state.subPeriods[state.activeChart - 1]) || state.period || '1h';
  if (a && a.direction) state.alertMarkers[sym] = { direction: a.direction, strength: a.strength, time: a.time || Date.now() };
  if (isMobile()) setMobileTab('chart'); else setView('terminal');
  var cells = cellSymbols(), idx = cells.indexOf(sym);
  if (idx >= 0) {
    activateCell(idx);
    if (idx === 0) { state.symbol = sym; state.period = state.mainPeriod; }
    updateCellTags(); flashCell(idx); applyChart(idx);
    toast(sym + ' 已在多图里，已定位到该版块');
    return true;
  }
  if (addChartSymbol(sym, period)) { flashCell(state.activeChart); return true; }
  showFullChartDialog(sym, period);
  return false;
}
window.addAlertToMultiChart = addAlertToMultiChart;
/* v3.51 多图删除：每版块红色「× 删除」立即删+5秒撤销；主图可删下一版块变主图；
   只剩一张不删防零图白屏；顶部「清空多图」只留当前图，同样可撤销。 */
function snapshotMulti() {
  return { layout: state.layout, mainSymbol: state.mainSymbol, mainPeriod: state.mainPeriod,
    subSymbols: state.subSymbols.slice(), subPeriods: state.subPeriods.slice(),
    activeChart: state.activeChart, symbol: state.symbol, period: state.period,
    cellViewedAt: state.cellViewedAt.slice() };
}
function clearZoomState() { /* v3.53 删除/清空多图同步放大状态 */
  var wrap = $('chartWrap');
  if (wrap) { wrap.classList.remove('zoom');
    for (var j = 0; j < 6; j++) { var c = $('chartCell' + (j + 1));
      if (c) c.classList.remove('zoomed'); } }
  var back = $('btnBackMulti'); if (back) back.hidden = true;
  state.prevLayout = 0;
}
function restoreMulti(snap) {
  if (!snap) return;
  clearZoomState();
  state.layout = snap.layout; state.mainSymbol = snap.mainSymbol; state.mainPeriod = snap.mainPeriod;
  state.subSymbols = snap.subSymbols.slice(); state.subPeriods = snap.subPeriods.slice();
  state.activeChart = snap.activeChart; state.symbol = snap.symbol; state.period = snap.period;
  state.cellViewedAt = snap.cellViewedAt.slice();
  state.chartData = [{},{},{},{},{},{}];
  persist(); setLayout(state.layout); loadChart(0);
  toast('已撤销，恢复 ' + state.layout + ' 张图');
}
function showUndoBar(msg, snap) {
  var old = $('undoBar'); if (old) old.remove();
  var bar = document.createElement('div'); bar.id = 'undoBar';
  bar.innerHTML = '<span>' + esc(msg) + '</span><button id="undoMultiBtn">撤销</button>';
  document.body.appendChild(bar);
  var timer = setTimeout(function () { bar.remove(); }, 5000);
  bar.querySelector('#undoMultiBtn').onclick = function () {
    clearTimeout(timer); bar.remove(); restoreMulti(snap); };
}
function applyCells(syms, pers, active) {
  state.mainSymbol = syms[0]; state.mainPeriod = pers[0];
  state.subSymbols = syms.slice(1).concat(['ETH','SOL','DOGE','XRP','BNB']).slice(0, 5);
  state.subPeriods = pers.slice(1).concat(['1h','1h','1h','1h','1h']).slice(0, 5);
  state.activeChart = Math.max(0, Math.min(active, syms.length - 1));
  state.symbol = syms[state.activeChart]; state.period = pers[state.activeChart];
  state.chartData = [{},{},{},{},{},{}];
  persist(); setLayout(syms.length); loadChart(0);
  if (typeof renderHeader === 'function') renderHeader();
}
function deleteChartCell(i) {
  if (state.layout <= 1) { toast('只剩一张图了，不能再删；点橙色 + 可添加另一种币'); return false; }
  var syms = cellSymbols();
  var pers = [state.mainPeriod].concat(state.subPeriods.slice(0, state.layout - 1));
  if (i < 0 || i >= syms.length) return false;
  var snap = snapshotMulti(), gone = syms[i];
  syms.splice(i, 1); pers.splice(i, 1);
  state.cellViewedAt.splice(i, 1); state.cellViewedAt.push(0);
  clearZoomState(); /* 删后不能靠「返回多图」复活已删版块 */
  /* v3.53 activeChart 修正：删当前之前的版块时递减跟随同一币；
   * 删当前版块停在同下标（下一版块）或末尾。 */
  var active = state.activeChart;
  if (i < active) active -= 1;
  else if (i === active) active = Math.min(i, syms.length - 1);
  applyCells(syms, pers, active);
  showUndoBar('已删除 ' + gone + ' 版块，还剩 ' + syms.length + ' 张图', snap);
  return true;
}
function clearMultiCharts() {
  if (state.layout <= 1) { toast('现在只有一张图，不用清空'); return false; }
  var snap = snapshotMulti();
  var sym = cellSymbols()[state.activeChart] || state.mainSymbol;
  var per = state.activeChart === 0 ? state.mainPeriod : state.subPeriods[state.activeChart - 1];
  clearZoomState(); /* 清空后隐藏返回多图、清 prevLayout，防复活旧版块 */
  applyCells([sym], [per || '1h'], 0);
  showUndoBar('已清空多图，只留 ' + sym, snap);
  return true;
}
function closeChartCell(i) { return deleteChartCell(i); }
window.deleteChartCell = deleteChartCell;
window.clearMultiCharts = clearMultiCharts;
window.restoreMulti = restoreMulti;
function renderPicker(q) {
  q = String(q || '').trim().toUpperCase();
  var strong = state.tickerList.slice().sort(function (a, b) {
    return Math.abs(b.change || 0) - Math.abs(a.change || 0); }).map(function (t) { return t.symbol; });
  var list = Array.from(new Set(state.watchlist.concat(strong,
    state.tickerList.map(function (t) { return t.symbol; }))))
    .filter(function (x) { return !q || x.indexOf(q) >= 0; }).slice(0, 30);
  $('pickerList').innerHTML = list.map(function (sym) {
    var t = state.tickers[sym] || {};
    return '<button class="picker-row" data-pick="' + esc(sym) + '"><b>' + esc(sym) +
      '</b><span class="num">' + fmtPrice(t.price) + ' ' + fmtPct(t.change) + '</span></button>';
  }).join('') || '<p class="muted">没找到，换个字母试试</p>';
  $$('#pickerList [data-pick]').forEach(function (b) { b.onclick = function () {
    if (addChartSymbol(b.dataset.pick)) $('addChartPicker').hidden = true; }; });
}
function openAddPicker() {
  var max = window.innerWidth <= 768 ? 2 : 6;
  if (state.layout >= max) { toast('最多同时看 ' + max + ' 个币，先点红色「删除」关掉一个再添加'); return; }
  $('addChartPicker').hidden = false; renderPicker('');
  var inp = $('pickerSearch'); inp.value = ''; inp.focus();
}
function presetSameCoin() {
  var sym = state.symbol;
  state.subSymbols = [sym, sym, sym, state.subSymbols[3], state.subSymbols[4]];
  state.period = '15m'; state.mainSymbol = sym; state.mainPeriod = '15m'; state.subPeriods = ['1h', '4h', '1d', state.subPeriods[3], state.subPeriods[4]];
  state.chartData = [{},{},{},{},{},{}]; persist(); setLayout(4); loadChart(0);
  toast(sym + ' 同币四周期：15m/1h/4h/1d');
}
function presetMainCoins() {
  var strong = state.tickerList.slice().sort(function (a, b) {
    return Math.abs(b.change || 0) - Math.abs(a.change || 0); })
    .map(function (t) { return t.symbol; })
    .filter(function (x) { return ['BTC','ETH','SOL'].indexOf(x) < 0; })[0] || 'DOGE';
  state.symbol = 'BTC'; state.mainSymbol = 'BTC'; state.subSymbols = ['ETH', 'SOL', strong, state.subSymbols[3], state.subSymbols[4]];
  state.chartData = [{},{},{},{},{},{}]; persist(); setLayout(4); loadChart(0);
  toast('主流四币：BTC/ETH/SOL/' + strong);
}
function fillSubSelects() {
  var syms = Array.from(new Set(state.watchlist.concat(
    state.tickerList.map(function (t) { return t.symbol; }), state.subSymbols)));
  var dl = $('symDatalist');
  if (dl) dl.innerHTML = syms.map(function (x) { return '<option value="' + esc(x) + '">'; }).join('');
  [['dualSymbol', 0], ['sym3', 1], ['sym4', 2], ['sym5', 3], ['sym6', 4]].forEach(function (pair) {
    var el = $(pair[0]); if (el && document.activeElement !== el) el.value = state.subSymbols[pair[1]] || '';
  });
  [['dualPeriod', 0], ['per3', 1], ['per4', 2], ['per5', 3], ['per6', 4]].forEach(function (pair) {
    var el = $(pair[0]); if (!el) return;
    el.innerHTML = PERIODS.map(function (pp) { return '<option' +
      (pp === state.subPeriods[pair[1]] ? ' selected' : '') + '>' + pp + '</option>'; }).join('');
  });
}

/* ── 盘口 / 大单墙 / 成交带 ── */
function mergeBook(levels, precPct) {
  if (!precPct) return levels;
  var map = {};
  levels.forEach(function (l) { var step = l.price * precPct / 100; var k = Math.round(l.price / step) * step;
    if (!map[k]) map[k] = { price: k, qty: 0 }; map[k].qty += l.qty; });
  return Object.values(map);
}
function renderBook() {
  var box = $('orderBook'), wall = $('wallBox'); requestAnimationFrame(drawDepth);
  box.hidden = state.bookSeg !== 'book'; wall.hidden = state.bookSeg !== 'walls';
  if (!state.book) { box.innerHTML = naBox('盘口'); wall.innerHTML = naBox('大单墙'); return; }
  var prec = [0, 0.1, 0.5][state.bookPrec] || 0;
  var asks = mergeBook(state.book.asks, prec).sort(function (a, b) { return a.price - b.price; }).slice(0, 5);
  var bids = mergeBook(state.book.bids, prec).sort(function (a, b) { return b.price - a.price; }).slice(0, 5);
  var maxCum = 0, cum = 0;
  asks.forEach(function (l) { cum += l.qty; l.cum = cum; }); maxCum = Math.max(maxCum, cum); cum = 0;
  bids.forEach(function (l) { cum += l.qty; l.cum = cum; }); maxCum = Math.max(maxCum, cum, 1e-9);
  function row(l, side) { return '<div class="book-row ' + side + '"><i class="depth" style="width:' +
    (l.cum / maxCum * 100).toFixed(1) + '%"></i><span class="bp-' + side + '">' + fmtPrice(l.price) +
    '</span><span class="r">' + fmtQty(l.qty) + '</span><span class="r muted">' + fmtQty(l.cum) + '</span></div>'; }
  var mid = asks.length && bids.length ? (asks[0].price + bids[0].price) / 2 : null;
  var spread = asks.length && bids.length && mid ? (asks[0].price - bids[0].price) / mid * 100 : null;
  box.innerHTML = asks.slice().reverse().map(function (l) { return row(l, 'ask'); }).join('') +
    '<div class="book-mid num"><b>' + fmtPrice(mid) + '</b><span>价差 ' + (spread == null ? '--' : spread.toFixed(3) + '%') + '</span></div>' +
    bids.map(function (l) { return row(l, 'bid'); }).join('');
  /* 大单墙：两侧最大挂单 */
  var walls = state.book.asks.map(function (l) { return { side: 'ask', price: l.price, usd: l.price * l.qty }; })
    .concat(state.book.bids.map(function (l) { return { side: 'bid', price: l.price, usd: l.price * l.qty }; }))
    .sort(function (a, b) { return b.usd - a.usd; }).slice(0, 10);
  var wmax = walls.length ? walls[0].usd : 1;
  wall.innerHTML = walls.length ? walls.map(function (w) {
    return '<div class="wall-row ' + w.side + '"><span class="wall-tag">' + (w.side === 'ask' ? '卖墙' : '买墙') +
      '</span><span><span class="num">' + fmtPrice(w.price) + '</span><span class="w-bar" style="display:block;margin-top:3px"><i style="width:' +
      (w.usd / wmax * 100).toFixed(0) + '%"></i></span></span><b class="num">' + fmtUsd(w.usd) + '</b></div>';
  }).join('') + '<p class="cons-note" style="padding:6px 12px">大单墙为当前盘口最大挂单，可能是真实支撑/压力，也可能是诱饵单，撤单即失效。</p>'
    : naBox('大单墙');
}
function drawDepth() {
  var cv = $('depthCanvas'); if (!cv || !state.book) return;
  var w = cv.clientWidth; if (!w) return;
  var dpr = window.devicePixelRatio || 1, h = 54;
  cv.width = w * dpr; cv.height = h * dpr;
  var ctx = cv.getContext('2d'); ctx.scale(dpr, dpr); ctx.clearRect(0, 0, w, h);
  var bids = state.book.bids.slice(0, 40), asks = state.book.asks.slice(0, 40);
  if (!bids.length || !asks.length) return;
  var cum = 0, bCum = bids.map(function (l) { cum += l.qty; return cum; });
  cum = 0; var aCum = asks.map(function (l) { cum += l.qty; return cum; });
  var max = Math.max(bCum[bCum.length - 1], aCum[aCum.length - 1], 1e-9);
  var lo = bids[bids.length - 1].price, hi = asks[asks.length - 1].price, mid = (bids[0].price + asks[0].price) / 2;
  var span = Math.max(hi - mid, mid - lo, 1e-9);
  function X(p) { return w / 2 + (p - mid) / span * (w / 2 - 4); }
  function Y(c) { return h - 4 - c / max * (h - 12); }
  var upC = settings.cnColors ? '#f6465d' : '#0ecb81', dnC = settings.cnColors ? '#0ecb81' : '#f6465d';
  function area(levels, cums, color) {
    ctx.beginPath(); ctx.moveTo(X(levels[0].price), h - 4);
    levels.forEach(function (l, i) { ctx.lineTo(X(l.price), Y(cums[i])); });
    ctx.lineTo(X(levels[levels.length - 1].price), h - 4); ctx.closePath();
    ctx.globalAlpha = 0.28; ctx.fillStyle = color; ctx.fill(); ctx.globalAlpha = 1;
    ctx.beginPath();
    levels.forEach(function (l, i) { if (i === 0) ctx.moveTo(X(l.price), Y(cums[i])); else ctx.lineTo(X(l.price), Y(cums[i])); });
    ctx.strokeStyle = color; ctx.lineWidth = 1.6; ctx.stroke(); }
  area(bids, bCum, upC); area(asks, aCum, dnC);
  ctx.strokeStyle = 'rgba(128,140,160,.55)'; ctx.setLineDash([3, 3]);
  ctx.beginPath(); ctx.moveTo(w / 2, 2); ctx.lineTo(w / 2, h - 4); ctx.stroke(); ctx.setLineDash([]);
  ctx.fillStyle = 'rgba(128,140,160,.95)'; ctx.font = '10px monospace'; ctx.textAlign = 'center';
  ctx.fillText(fmtPrice(mid), w / 2, 11);
}
function renderTapeTrades() {
  var el = $('tradeTape');
  if (!state.trades.length) { el.innerHTML = naBox('实时成交'); return; }
  el.innerHTML = state.trades.slice(0, 60).map(function (t) {
    var big = t.usd != null && t.usd >= settings.largeUsd;
    return '<div class="trade-row ' + t.side + (big ? ' big' : '') + ' num">' +
      '<span><span class="t-time">' + timeStr(t.time) + '</span> <span class="t-side">' + (t.side === 'buy' ? '买' : '卖') + '</span></span>' +
      '<span class="t-price">' + fmtPrice(t.price) + '</span><span class="t-usd">' + fmtUsd(t.usd) + '</span></div>';
  }).join('');
}

/* ── 聪明钱排行榜 / 关注 / 地址画像 ── */
var watchAddrs = [];
async function refreshWatchAddrs() {
  var list = await safe(function () { return SM.watchList(); }, []);
  watchAddrs = (Array.isArray(list) ? list : []).map(function (x) {
    return typeof x === 'string' ? x : String(pick(x, ['address', 'addr']) || ''); }).filter(Boolean);
  renderWatchAddrs(); renderLeaders();
}
function isWatched(a) { return watchAddrs.indexOf(a) >= 0; }
function renderWatchAddrs() {
  $('watchAddrCnt').textContent = watchAddrs.length;
  $('watchAddrList').innerHTML = watchAddrs.length ? watchAddrs.map(function (a) {
    return '<div class="watch-row"><span class="w-addr" data-addr="' + esc(a) + '">' + esc(shortAddr(a)) + '</span>' +
      '<button class="mini-btn" data-unwatch="' + esc(a) + '">取消关注</button></div>';
  }).join('') : emptyBox('还没有关注地址，在排行榜点「关注」添加，不限数量');
  $$('#watchAddrList [data-addr]').forEach(function (el) { el.onclick = function () { openProfile(el.dataset.addr); }; });
  $$('#watchAddrList [data-unwatch]').forEach(function (el) { el.onclick = async function () {
    await safe(function () { return SM.watchRemove(el.dataset.unwatch); }); refreshWatchAddrs(); toast('已取消关注'); }; });
}
/* ── v3.14 聪明钱价值第一屏：结论+强信号+资金流（版块顶部）── */
function gradeCell(l) {
  if (!window.SmartValue || !SmartValue.gradeAddress) return '--';
  var g = SmartValue.gradeAddress(l);
  return '<span class="grade-tag g' + g.grade + '" title="' + esc((g.reasons || []).join('；')) + '">' +
    g.grade + ' ' + g.score + '</span>';
}
async function refreshSmartActivity() {
  var raw = await safe(function () { return SM.activity(); }, null);
  if (!raw || raw.error || !Array.isArray(raw.actions)) {
    if (!state.smartActivity) renderSmartValue(raw && raw.message);
    return;
  }
  var prices = {};
  Object.keys(state.tickers).forEach(function (k) { prices[k] = state.tickers[k].price; });
  var leaders = (raw.leaders && raw.leaders.length ? raw.leaders : state.leaders).map(function (r, i) {
    return r.pnlMonth != null || r.roiMonth != null ? r : normLeader(r, i); }).filter(Boolean);
  if (!window.SmartValue) return;
  var prev = state.smartActivity;
  var act = SmartValue.buildActivity({ actions: raw.actions, leaders: leaders, prices: prices, now: Date.now() });
  act.addressCount = raw.addressCount; act.sampleInfo = raw.sampleInfo || null;
  act.degraded = !!raw.degraded; act.stale = !!raw.stale; act.degradedMsg = raw.message || '';
  state.smartActions = raw.actions;
  act.updatedAt = raw.updatedAt || Date.now();
  state.smartActivity = act; state.smartActivityAt = Date.now();
  try {
    var det = SmartValue.detectAnomalies(prev, act, { bigUsd: 500000, cooldownState: state.smartAnomalyState });
    state.smartAnomalyState = det.state || state.smartAnomalyState;
    save('chainradar.smartAnomaly.v39', state.smartAnomalyState);
    (det.alerts || []).slice(0, 2).forEach(function (a) {
      pushAlert('[聪明钱异动] ' + a.title + '：' + a.text, a.coin || state.symbol);
      showSignalAlert({ symbol: a.coin || state.symbol, direction: /空/.test(a.text) ? '做空' : '做多',
        strength: '', basis: a.title + ' ' + a.text, time: Date.now() });
    });
  } catch (e) {}
  renderSmartValue();
}
function renderSmartValue(errMsg) {
  var el = $('smartValue'); if (!el) return;
  var act = state.smartActivity;
  if (!act) {
    el.innerHTML = '<div class="sv-concl">聪明钱现在在干什么 <span class="ver-badge">v3.63</span></div>' +
      '<p class="sv-meta">' + esc(errMsg || '正在汇总聪明钱地址近24h开平仓动作，稍后自动刷新…') +
      ' <button class="mini-btn" id="svRetry">立即重试</button></p>';
    onEl('svRetry', function () { refreshSmartActivity(); toast('正在刷新聪明钱动作…'); });
    return;
  }
  var win = state.smartFlowWin || '4h';
  var flows = (act.flows && act.flows[win]) || [];
  var maxFlow = flows.reduce(function (m, f) { return Math.max(m, Math.abs(f.netUsd || 0)); }, 1);
  var sigHtml = (act.signals || []).slice(0, 8).map(function (sg, i) {
    var dirZh = sg.direction === 'long' ? '开多' : '开空';
    return '<article class="sv-card ' + sg.direction + '"><h4>' + esc(sg.coin) + ' ' + dirZh +
      ' <span class="sv-lvl">' + esc(sg.level) + '信号 ' + sg.score + '</span></h4>' +
      '<p class="num">' + sg.people + ' 个聪明钱地址 · ' + fmtUsd(sg.usd) + '</p>' +
      '<p class="num">均价 ' + fmtPrice(sg.avgEntry) + ' · 现价 ' + fmtPrice(sg.price) +
      (sg.deviationPct == null ? '' : ' · 偏离 ' + fmtPct(sg.deviationPct)) + '</p>' +
      '<p>' + esc(sg.reason || '') + '</p>' +
      '<div class="sv-actions"><button class="btn sm" data-sv-chart="' + i + '">看K线</button>' +
      '<button class="btn ghost sm" data-sv-paper="' + i + '">模拟跟单</button>' +
      '<button class="btn ghost sm" data-sv-alert="' + i + '">设提醒</button></div></article>';
  }).join('');
  el.innerHTML =
    '<div class="sv-concl">聪明钱现在在干什么：<span class="sv-stance">' + esc(act.stance) + '</span> · ' +
    esc(act.conclusion) + ' <span class="ver-badge">v3.63</span></div>' +
    '<p class="sv-meta"><b>真实样本：地址池 ' + (act.addressCount || '--') + ' 个地址 · 近24h活跃 ' +
    (act.sample ? act.sample.addresses : '--') + ' 个</b> · ' + esc((act.sampleInfo && act.sampleInfo.tierNote) ||
      ('聪明钱地址池 ' + (act.addressCount || (act.sample ? act.sample.addresses : '--')) + ' 个')) +
    '，近24h有动作 ' + (act.sample ? act.sample.addresses : '--') + ' 个' +
    ((act.sample && act.sample.addresses < 5) ? '（活跃样本偏小，结论打折看）' : '') +
    (act.updatedAt ? ' · 更新于 ' + timeStr(act.updatedAt) : '') +
    (act.degraded ? ' · <b>' + esc(act.degradedMsg || '部分地址拉取失败已降级，其余数据正常') + '</b>' : '') +
    ' · 只有开多/开空计方向流，平仓是离场 · 历史盈利不代表未来，不承诺收益</p>' +
    (sigHtml ? '<div class="sv-signals">' + sigHtml + '</div>'
      : '<p class="sv-meta">近24h暂无达到门槛的共识信号，下面看资金流向。</p>') +
    '<div class="sv-win"><b style="font-size:13px">资金净流入排行</b>' +
    ['1h', '4h', '24h'].map(function (w) {
      return '<button data-sv-win="' + w + '"' + (w === win ? ' class="on"' : '') + '>' + w + '</button>'; }).join('') +
    '<span class="muted small">条向右=净开多，向左=净开空，点币看K线</span></div>' +
    '<div class="sv-flows">' + (flows.length ? flows.slice(0, 8).map(function (f) {
      var pct = Math.min(50, Math.abs(f.netUsd || 0) / maxFlow * 50);
      return '<div class="sv-flow-row" data-sv-coin="' + esc(f.coin) + '"><b>' + esc(f.coin) + '</b>' +
        '<span class="sv-flow-bar"><i class="' + (f.netUsd >= 0 ? 'pos' : 'neg') + '" style="width:' + pct + '%"></i></span>' +
        '<span class="num ' + cls(f.netUsd) + '">' + (f.netUsd > 0 ? '+' : '') + fmtUsd(f.netUsd) + ' · ' + f.people + '人</span></div>';
    }).join('') : '<p class="sv-meta">该时间窗暂无方向流数据</p>') + '</div>';
  $$('#smartValue [data-sv-win]').forEach(function (b) { b.onclick = function () {
    state.smartFlowWin = b.dataset.svWin; renderSmartValue(); }; });
  $$('#smartValue [data-sv-coin]').forEach(function (b) { b.onclick = function () {
    selectSymbol(b.dataset.svCoin); if (isMobile()) setMobileTab('chart'); else setView('terminal'); }; });
  $$('#smartValue [data-sv-chart]').forEach(function (b) { b.onclick = function () {
    var sg = act.signals[Number(b.dataset.svChart)]; if (!sg) return;
    selectSymbol(sg.coin); if (isMobile()) setMobileTab('chart'); else setView('terminal'); }; });
  $$('#smartValue [data-sv-alert]').forEach(function (b) { b.onclick = function () {
    var sg = act.signals[Number(b.dataset.svAlert)]; if (!sg) return;
    var px = sg.price || (state.tickers[sg.coin] || {}).price;
    if (!px) { toast('暂无现价，稍后再设提醒'); return; }
    var target = sg.direction === 'long' ? px * 1.03 : px * 0.97;
    state.priceAlerts.push({ symbol: sg.coin, price: target, dir: sg.direction === 'long' ? 'above' : 'below' });
    save('chainradar.priceAlerts.v2', state.priceAlerts); renderAlertsPane();
    toast('已设提醒：' + sg.coin + (sg.direction === 'long' ? ' 涨到 ' : ' 跌到 ') + fmtPrice(target) + '（现价±3%）'); }; });
  $$('#smartValue [data-sv-paper]').forEach(function (b) { b.onclick = async function () {
    var sg = act.signals[Number(b.dataset.svPaper)]; if (!sg) return;
    var m = copyMod();
    if (!m || !m.paper || !m.paper.start) { toast('模拟跟单模块暂不可用'); return; }
    var st = copyState();
    if (!(st && st.paper && st.paper.running)) {
      var r = await safe(function () { return m.paper.start(); }, null);
      if (r && r.ok === false) { toast('模拟跟单开启失败：' + (r.reason || r.error || '')); return; }
    }
    var fed = feedCopySignals(sg.actions || []);
    toast(fed ? '模拟跟单已开启，已喂入 ' + fed + ' 条新鲜信号（假钱，不下真单）'
      : '模拟跟单已开启；该信号动作已超过10分钟不回放开仓，等新信号自动进单');
    if (isMobile()) setMobileTab('order'); setBottomTab('paper'); refreshCopyUI(); }; });
}
/* ── v3.21 跟单员模式：选聪明钱地址一键跟单（默认模拟，真实默认关） ── */
var copyFollowStore = window.CopyTrader ? CopyTrader.createFollowStore() : null;
var okxTradersState = null, okxTradersLoading = false;
function refreshOkxTraders() {
  if (okxTradersLoading || !window.CopyTrader) return;
  okxTradersLoading = true;
  CopyTrader.fetchOkxLeadTraders(null, 20).then(function (r) {
    okxTradersLoading = false; okxTradersState = r;
    if ($('copyTrader')) renderCopyTrader();
  });
}
function syncFollowWhitelists() {
  var m = copyMod(); if (!m || !copyFollowStore) return;
  var simAddrs = copyFollowStore.follows().filter(function (f) { return f.mode === 'sim'; })
    .map(function (f) { return f.address; });
  var realAddrs = copyFollowStore.follows().filter(function (f) { return f.mode === 'real'; })
    .map(function (f) { return f.address; });
  var risk = copyFollowStore.risk();
  if (m.paper && m.paper.configure) m.paper.configure({
    sizing: risk.sizing, sizeRatio: risk.sizeRatio,
    maxOrderUsd: risk.capUsd, orderUsd: Math.min(risk.capUsd, 100), maxLeverage: risk.levCap,
    dailyLossLimit: risk.dailyLossUsd,
    filters: { whitelist: simAddrs, minSizeUsd: 50000, minWinRate: 55 } });
  if (m.auto && m.auto.configure) m.auto.configure({ whitelist: realAddrs,
    risk: { maxOrderUsd: risk.capUsd, maxLeverage: risk.levCap,
      dailyLossLimit: risk.dailyLossUsd, maxPositions: risk.maxPositions } });
}
function toggleFollow(addr) {
  if (!copyFollowStore) { toast('跟单员模块暂不可用'); return; }
  if (copyFollowStore.isFollowing(addr)) {
    copyFollowStore.unfollow(addr); syncFollowWhitelists();
    toast('已取消跟单 ' + shortAddr(addr)); renderLeaders(); return;
  }
  copyFollowStore.follow(addr, 'sim'); /* 默认模拟跟单 */
  syncFollowWhitelists();
  var m = copyMod();
  if (m && m.paper && m.paper.start) m.paper.start();
  toast('已一键模拟跟单 ' + shortAddr(addr) + '（假钱，真实跟单默认关）');
  renderLeaders();
}
var ctQuery = '';
function renderCopyTrader() {
  var el = $('copyTrader'); if (!el || !window.CopyTrader || !copyFollowStore) return;
  var _sv = document.getElementById('smartView'); var _scrollTop = _sv ? _sv.scrollTop : 0;
  var ranked = CopyTrader.rankTraders(state.leaders).slice(0, 10);
  var follows = copyFollowStore.follows();
  var risk = copyFollowStore.risk();
  var m = copyMod(), st = copyState();
  var dash = null; try { if (m && m.paper && m.paper.getDashboard) dash = m.paper.getDashboard(); } catch (e) {}
  var stats = copyFollowStore.statsByAddress(
    (dash && dash.history) || [], (dash && dash.positions) || []);
  var paperRunning = !!(st && st.paper && st.paper.running);
  var realOn = copyFollowStore.realEnabled();
  el.innerHTML = '<div class="pane-card"><h3>跟单员模式 <span class="ver-badge">v3.63</span>' +
    '<span class="tag ' + (paperRunning ? 'on' : 'off') + '">模拟跟单' + (paperRunning ? '运行中' : '未开启') + '</span>' +
    '<span class="tag ' + (realOn ? 'off' : 'on') + '">真实跟单' + (realOn ? '已开启' : '默认关') + '</span></h3>' +
    '<p class="muted small">跟单员按评级分排序（胜率样本加权+30天盈亏+ROI+账户规模）。点「一键跟单」默认<b>模拟跟单</b>（假钱）；' +
    '真实跟单默认关，手动开启需确认，风控：单笔上限 $' + risk.capUsd + ' · 杠杆上限 ' + risk.levCap +
    'x · 单日熔断 $' + risk.dailyLossUsd + ' · 最多 ' + risk.maxPositions + ' 仓。历史盈利不代表未来。</p>' +
    '<div class="ct-search"><input id="ctSearch" type="search" enterkeyhint="search" placeholder="搜带单员：中文名 / 拼音首字母 / UID / 0x地址" value="' + esc(ctQuery) + '">' +
    '<button class="btn sm" id="ctSearchAdd">添加自选带单员</button>' +
    '<span class="muted small" id="ctSearchCnt"></span></div>' +
    '<details class="ct-guide"><summary>如何自己在其他平台找到带单员？点开看步骤</summary>' +
    '<p><b>币安</b>：App 首页「更多」→「跟单交易」→ 排行榜按收益率/胜率筛选，点带单员看胜率、最大回撤、跟单人数、带单天数，复制其昵称/UID 回来添加。</p>' +
    '<p><b>欧易 OKX</b>：交易页「跟单」→「带单员」列表，本页上方已自动提取欧易带单员可直接加入；也可自己在欧易看详情后复制昵称/UID。</p>' +
    '<p><b>Bybit</b>：「跟单交易」→ 交易员排行，看 ROI、胜率、回撤与跟单人数，复制昵称/UID 添加。</p>' +
    '<p><b>挑选标准</b>：胜率≥55%且样本多、最大回撤越小越好、跟单人数多、带单天数≥90天、收益曲线平稳不靠一两笔暴利。历史盈利不代表未来。</p>' +
    '<p><b>添加方法</b>：在上方搜索框粘贴 0x 地址点「添加自选带单员」可自动跟单（模拟默认）；只有昵称/UID 的先记录，再补 0x 地址才能自动同步开平仓。</p></details>' +
    '<div class="btn-row"><span class="muted small">跟单金额：</span>' +
    '<select id="ctSizing"><option value="fixed"' + (risk.sizing === 'fixed' ? ' selected' : '') +
    '>固定金额 $' + Math.min(risk.capUsd, 100) + '</option><option value="proportional"' +
    (risk.sizing === 'proportional' ? ' selected' : '') + '>按比例 ' +
    (risk.sizeRatio * 100) + '%（上限 $' + risk.capUsd + '）</option></select>' +
    '<span class="muted small">选定跟单员开/平仓自动同步，延迟与滑点(5bps)记日志</span></div>' +
    '<div class="btn-row"><button class="btn ghost sm" id="ctRealToggle">' +
    (realOn ? '关闭真实跟单' : '手动开启真实跟单') + '</button>' +
    '<button class="btn ghost sm" id="ctKill">一键全停</button>' +
    '<span class="muted small">正在跟 ' + follows.length + ' 个地址</span></div>' +
    (ranked.length ? '<div class="ct-list">' + ranked.map(function (l, i) {
      var f = follows.filter(function (x) { return x.address === l.address; })[0];
      var s = stats[l.address];
      return '<div class="ct-row" data-ct-search="' + esc(CopyTrader.searchText(l.name, l.address)) + '"><b>#' + (i + 1) + '</b> <span class="grade-tag g' + l.traderGrade + '">' +
        l.traderGrade + ' ' + l.traderScore + '</span> <span class="addr-cell" data-ct-addr="' + esc(l.address) + '">' +
        esc(shortAddr(l.address)) + '</span><span class="num">胜率 ' +
        (l.winRate == null ? '--' : Number(l.winRate).toFixed(1) + '%') + ' · 30天 ' + fmtUsd(l.pnl) +
        ' · ROI ' + fmtPct(l.roi, 1) + '</span>' +
        (f ? '<span class="tag on">跟单中（' + (f.mode === 'real' ? '真实' : '模拟') + '）</span>' : '') +
        (s ? '<span class="num ' + cls(s.pnl) + '">跟单盈亏 ' + fmtUsd(s.pnl) + '（' + s.trades +
          '笔胜率' + (s.winRate == null ? '--' : s.winRate + '%') + '，持仓' + s.open + '）</span>' : '') +
        '<button class="mini-btn' + (f ? ' on' : '') + '" data-ct-follow="' + esc(l.address) + '">' +
        (f ? '取消跟单' : '一键跟单') + '</button></div>';
    }).join('') + '</div>' : '<p class="muted small">跟单员列表加载中（聪明钱排行榜数据到达后按评级排序显示）…</p>') +
    (function () {
      var fl = copyFollowStore.followLog(10);
      return fl.length ? '<p class="small" style="margin-top:8px"><b>自动跟单日志（延迟/滑点）：</b></p>' +
        fl.map(function (x) {
          return '<div class="log-item num"><span>' + timeStr(x.at) + ' ' + esc(shortAddr(x.address || '')) +
            ' ' + esc(x.coin) + ' ' + esc(x.side) + ' ' + esc(x.kind) + '（' +
            (x.mode === 'real' ? '真实' : '模拟') + '·' + (x.sizing === 'proportional' ? '按比例' : '固定金额') +
            '）</span><span style="margin-left:auto">延迟 ' +
            (x.delayMs == null ? '--' : Math.round(x.delayMs / 1000) + '秒') + ' · 滑点 ' +
            x.slippageBps + 'bps</span></div>'; }).join('') : '';
    })() +
    (function () {
      var logs = [];
      follows.forEach(function (f) { var s = stats[f.address];
        if (s) s.log.forEach(function (x) { logs.push({ addr: f.address, x: x }); }); });
      logs.sort(function (a, b) { return (b.x.closeTime || 0) - (a.x.closeTime || 0); });
      return logs.length ? '<p class="small" style="margin-top:8px"><b>跟单盈亏日志：</b></p>' +
        logs.slice(0, 10).map(function (r) {
          return '<div class="log-item num"><span>' + esc(shortAddr(r.addr)) + ' ' + esc(r.x.coin || '') +
            ' ' + esc(r.x.side || '') + '</span><span class="' + cls(r.x.pnl) + '" style="margin-left:auto">' +
            fmtUsd(r.x.pnl) + ' · ' + esc(r.x.reason || '') + '</span></div>'; }).join('')
        : '<p class="muted small">暂无跟单成交日志，模拟跟单开启后新信号进单会在这里记录盈亏。</p>';
    })() +
    '<p class="small" style="margin-top:10px"><b>欧易带单员（自动提取 · 综合信用分排序）</b>' +
    (okxTradersState && okxTradersState.updatedAt
      ? ' <span class="muted">更新于 ' + timeStr(okxTradersState.updatedAt) +
        (okxTradersState.stale ? '（缓存）' : '') + '</span>' : '') +
    ' <button class="mini-btn" id="ctOkxRefresh">刷新</button></p>' +
    (okxTradersState && okxTradersState.traders && okxTradersState.traders.length
      ? '<div class="ct-list">' + okxTradersState.traders.slice(0, 10).map(function (tr, i) {
          return '<div class="ct-row" data-ct-search="' + esc(CopyTrader.searchText(tr.name, tr.uid)) + '"><b>#' + (i + 1) + '</b> <span class="grade-tag g' + tr.creditGrade + '">' +
            tr.creditGrade + ' ' + tr.creditScore + '</span> <b>' + esc(tr.name) + '</b>' +
            '<span class="num">盈亏 ' + fmtUsd(tr.pnl) + ' · 收益率 ' +
            (tr.pnlRatio == null ? '--' : tr.pnlRatio.toFixed(1) + '%') + ' · 跟单 ' +
            (tr.copiers == null ? '--' : tr.copiers) + '人 · 带单 ' +
            (tr.leadDays == null ? '--' : tr.leadDays) + '天 · 回撤估算 ' +
            (tr.maxDrawdownPct == null ? '--' : tr.maxDrawdownPct + '%') + '</span>' +
            '<span class="muted small">' + esc(tr.source) + '，胜率欧易未公开</span>' +
            '<button class="mini-btn" data-ct-manual-add="' + i + '">加入我的跟单员</button></div>';
        }).join('') + '</div>'
      : '<p class="muted small">' + esc((okxTradersState && okxTradersState.error) ||
          '正在从欧易公开接口提取带单员…') + '（失败自动用缓存/Hyperliquid/手动添加兜底，不空白）</p>') +
    '<p class="muted small">' + CopyTrader.SOURCE_NOTES.map(esc).join('<br>') + '</p>' +
    (function () {
      var mined = CopyTrader.mineCandidates(state.smartActions || [], 100000).slice(0, 5);
      return mined.length ? '<p class="small" style="margin-top:10px"><b>链上大额地址挖掘候选</b></p>' +
        mined.map(function (c) {
          var f = copyFollowStore.isFollowing(c.address);
          return '<div class="ct-row" data-ct-search="' + esc(CopyTrader.searchText(c.name, c.address)) + '"><span class="grade-tag g' + c.creditGrade + '">' + c.creditGrade + ' ' +
            c.creditScore + '</span><b>' + esc(c.name) + '</b><span class="num">近24h大额开仓 ' +
            fmtUsd(c.totalUsd) + ' · ' + c.trades + '笔 · ' + esc(c.coins.join('/')) + '</span>' +
            '<span class="muted small">来源：链上大额地址挖掘，胜率未知</span>' +
            '<button class="mini-btn' + (f ? ' on' : '') + '" data-ct-follow="' + esc(c.address) + '">' +
            (f ? '跟单中' : '一键跟单') + '</button></div>';
        }).join('') : '';
    })() +
    '<p class="small" style="margin-top:10px"><b>我的跟单员（手动添加，本地保存）</b></p>' +
    '<div class="btn-row"><input id="ctManName" placeholder="中文昵称（如 稳中求赚）" style="flex:1;min-width:90px">' +
    '<input id="ctManUid" placeholder="UID（币安/欧易）" style="flex:1;min-width:110px">' +
    '<input id="ctManAddr" placeholder="0x地址（可自动跟单）" style="flex:2;min-width:160px">' +
    '<button class="btn sm" id="ctManAdd">添加跟单员</button></div>' +
    (copyFollowStore.manualList().length ? copyFollowStore.manualList().map(function (rec) {
      var f = rec.address && copyFollowStore.isFollowing(rec.address);
      return '<div class="ct-row" data-ct-search="' + esc(CopyTrader.searchText(rec.name, rec.uid, rec.address)) + '"><b>' + esc(rec.name) + '</b>' +
        (rec.uid ? '<span class="num">UID ' + esc(rec.uid) + '</span>' : '') +
        (rec.address ? '<span class="num">' + esc(shortAddr(rec.address)) + '</span>' : '') +
        '<span class="muted small">' + esc(rec.source) + '</span>' +
        (rec.address
          ? '<button class="mini-btn' + (f ? ' on' : '') + '" data-ct-follow="' + esc(rec.address) + '">' +
            (f ? '跟单中' : '一键跟单') + '</button>'
          : '<span class="muted small">无地址，仅记录，不能自动跟单</span>') +
        '<button class="mini-btn" data-ct-man-edit="' + esc(rec.id) + '">编辑</button>' +
        '<button class="mini-btn" data-ct-man-del="' + esc(rec.id) + '">删除</button></div>';
    }).join('') : '<p class="muted small">暂无手动跟单员，粘贴地址/UID/昵称即可添加。</p>') +
    '</div>';
  $$('#copyTrader [data-ct-follow]').forEach(function (b) {
    b.onclick = function () { toggleFollow(b.dataset.ctFollow); }; });
  $$('#copyTrader [data-ct-addr]').forEach(function (b) {
    b.onclick = function () { openProfile(b.dataset.ctAddr); }; });
  onEl('ctKill', function () { killAll(); });
  if ($('ctSizing')) $('ctSizing').onchange = function () {
    copyFollowStore.setRisk({ sizing: $('ctSizing').value });
    syncFollowWhitelists();
    toast('跟单金额方式已切换：' + ($('ctSizing').value === 'proportional' ? '按比例' : '固定金额'));
    renderCopyTrader(); };
  onEl('ctOkxRefresh', function () { okxTradersState = null; refreshOkxTraders(); toast('正在提取欧易带单员…'); });
  if (!okxTradersState && !okxTradersLoading) refreshOkxTraders();
  $$('#copyTrader [data-ct-manual-add]').forEach(function (b) { b.onclick = function () {
    var tr = okxTradersState && okxTradersState.traders[Number(b.dataset.ctManualAdd)];
    if (!tr) return;
    var r = copyFollowStore.addManual({ name: tr.name, uid: tr.uid || '', source: tr.source });
    toast(r.ok ? '已加入我的跟单员：' + tr.name : r.reason); renderCopyTrader(); }; });
  onEl('ctManAdd', function () {
    var r = copyFollowStore.addManual({ name: $('ctManName').value,
      uid: $('ctManUid').value, address: $('ctManAddr').value.trim() });
    toast(r.ok ? '已添加跟单员 ' + r.record.name : r.reason);
    if (r.ok) renderCopyTrader(); });
  $$('#copyTrader [data-ct-man-del]').forEach(function (b) { b.onclick = function () {
    copyFollowStore.removeManual(b.dataset.ctManDel); toast('已删除'); renderCopyTrader(); }; });
  $$('#copyTrader [data-ct-man-edit]').forEach(function (b) { b.onclick = function () {
    var rec = copyFollowStore.manualList().filter(function (x) { return x.id === b.dataset.ctManEdit; })[0];
    if (!rec) return;
    var name = window.prompt('昵称', rec.name); if (name == null) return;
    var uid = window.prompt('UID（币安/欧易，可空）', rec.uid || ''); if (uid == null) return;
    var addr = window.prompt('0x地址（可空，有地址才能自动跟单）', rec.address || ''); if (addr == null) return;
    var r = copyFollowStore.updateManual(rec.id, { name: name, uid: uid, address: addr.trim() });
    toast(r.ok ? '已保存' : r.reason); if (r.ok) renderCopyTrader(); }; });
  function ctFilter() {
    var q = ctQuery.trim(), shown = 0, total = 0;
    $$('#copyTrader [data-ct-search]').forEach(function (row) {
      total++; var hit = CopyTrader.matchQuery(q, row.dataset.ctSearch);
      row.style.display = hit ? '' : 'none'; if (hit) shown++; });
    var cnt = $('ctSearchCnt');
    if (cnt) cnt.textContent = q ? ('找到 ' + shown + ' / ' + total + ' 个带单员') : '';
  }
  if ($('ctSearch')) { bindImeSafe($('ctSearch'), { onInput: function (v) { ctQuery = v; ctFilter(); } }); ctFilter(); }
  onEl('ctSearchAdd', function () {
    var q = ($('ctSearch') ? $('ctSearch').value : '').trim();
    if (!q) { toast('先在搜索框输入中文名 / UID / 0x地址'); return; }
    if (/^0x[0-9a-fA-F]{40}$/.test(q)) {
      var r = copyFollowStore.addManual({ name: '自选带单员', address: q });
      toast(r.ok ? '已添加自选带单员，点「一键跟单」开始模拟跟单' : r.reason);
      if (r.ok) { ctQuery = q; renderCopyTrader(); } return;
    }
    if (/^[\u4e00-\u9fff]/.test(q) || !/^\d+$/.test(q)) {
      var r2 = copyFollowStore.addManual({ name: q });
      toast(r2.ok ? '已添加中文名带单员：' + q + '（补 0x 地址后可自动跟单）' : r2.reason);
      if (r2.ok) { ctQuery = q; renderCopyTrader(); } return;
    }
    if ($('ctManUid')) $('ctManUid').value = q;
    var addBtn = $('ctManAdd');
    if (addBtn) addBtn.scrollIntoView({ behavior: 'smooth', block: 'center' });
    toast('已填入下方「我的跟单员」，补上昵称/地址点添加');
  });
  if (_sv && _scrollTop) _sv.scrollTop = _scrollTop;
  onEl('ctRealToggle', function () {
    if (copyFollowStore.realEnabled()) {
      copyFollowStore.setRealEnabled(false);
      var mm = copyMod(); if (mm && mm.auto && mm.auto.stop) mm.auto.stop();
      toast('真实跟单已关闭'); renderCopyTrader(); return;
    }
    if (!window.confirm('真实跟单可能快速亏损且未实盘验证。风控：单笔上限 $' + risk.capUsd +
      '、杠杆上限 ' + risk.levCap + 'x、单日熔断 $' + risk.dailyLossUsd + '。确认手动开启？')) return;
    var word = window.prompt('输入「我确认风险」确认开启真实跟单：', '');
    if (word !== '我确认风险') { toast('已取消开启真实跟单'); return; }
    copyFollowStore.setRealEnabled(true, true);
    follows.forEach(function (f) { copyFollowStore.follow(f.address, 'real'); });
    syncFollowWhitelists();
    var m2 = copyMod();
    if (m2 && m2.auto && m2.auto.start) {
      var r = m2.auto.start({ confirmed: true, confirmText: word });
      toast(r && r.ok ? '真实跟单已开启，请盯盘核对交易所持仓' : '真实跟单开启失败：' + ((r && r.reason) || '需先连接交易所'));
    }
    renderCopyTrader();
  });
}
function renderLeaders() {
  var rows = state.leaders.slice();
  if (state.tier !== 'all') rows = rows.filter(function (l) { return tierOf(l) === state.tier; });
  if (state.hideMM) rows = rows.filter(function (l) { return tierOf(l) !== 'mm'; });
  rows.sort(function (a, b) { var va = a[state.sortKey], vb = b[state.sortKey];
    if (va == null) return 1; if (vb == null) return -1; return (va - vb) * state.sortDir; });
  $$('#leaderTable th.sortable').forEach(function (th) {
    var base = th.textContent.replace(/ [▲▼]$/, '');
    th.innerHTML = esc(base) + (th.dataset.sort === state.sortKey
      ? ' <span class="arr">' + (state.sortDir < 0 ? '▼' : '▲') + '</span>' : '');
  });
  var banner = $('smartStaleBanner');
  if (banner) {
    var showBanner = !!state.smartError || (state.leadersAt && Date.now() - state.leadersAt > 15 * 60e3);
    banner.hidden = !showBanner;
    if (showBanner) banner.innerHTML = esc(state.smartError || '聪明钱数据为缓存') +
      (state.leadersAt ? ' · 更新于 ' + timeStr(state.leadersAt) : '') +
      ' <button class="mini-btn" id="btnSmartRetry">重试</button>';
    var rb = $('btnSmartRetry'); if (rb) rb.onclick = function () { refreshSmart(); refreshConsensus(); toast('正在重试聪明钱数据…'); };
  }
  renderCopyTrader();
  if (!rows.length) { $('leaderBody').innerHTML = '<tr><td colspan="9">' +
    (state.leaders.length ? emptyBox('当前分层筛选下无地址')
      : '<div class="empty"><p>聪明钱排行榜加载中/接口限流<br><span class="small">' +
        esc(state.smartError || '正在获取数据，稍后自动重试') +
        '</span></p><button class="btn sm" id="btnSmartRetry2">立即重试</button></div>') + '</td></tr>';
    var rb2 = $('btnSmartRetry2'); if (rb2) rb2.onclick = function () { refreshSmart(); refreshConsensus(); };
    return; }
  $('leaderBody').innerHTML = rows.slice(0, 200).map(function (l, i) {
    var tier = tierOf(l), watched = isWatched(l.address);
    return '<tr><td class="num muted">' + (i + 1) + '</td>' +
      '<td><span class="addr-cell" data-addr="' + esc(l.address) + '">' + esc(shortAddr(l.address)) + '</span>' +
      '<span class="tier-tag ' + tier + '">' + TIER_CN[tier] + '</span></td>' +
      '<td class="r num ' + cls(l.pnl) + '">' + fmtUsd(l.pnl) + '</td>' +
      '<td class="r num ' + cls(l.roi) + '">' + fmtPct(l.roi, 1) + '</td>' +
      '<td class="r num">' + (l.winRate == null ? '--' : l.winRate.toFixed(1) + '%') +
      '<small class="muted"> 样本 ' + (l.sample == null ? '--' : Math.round(l.sample)) + '</small></td>' +
      '<td class="r num">' + fmtUsd(l.accountValue) + '</td>' +
      '<td class="r num muted">' + (l.trades == null ? '--' : l.trades) + '</td>' +
      '<td class="r">' + gradeCell(l) + '</td>' +
      '<td class="r"><button class="mini-btn' + (watched ? ' on' : '') + '" data-watch="' + esc(l.address) + '">' +
      (watched ? '已关注' : '关注') + '</button> <button class="mini-btn' +
      (copyFollowStore && copyFollowStore.isFollowing(l.address) ? ' on' : '') +
      '" data-follow="' + esc(l.address) + '">' +
      (copyFollowStore && copyFollowStore.isFollowing(l.address) ? '跟单中' : '一键跟单') + '</button></td></tr>';
  }).join('');
  $$('#leaderBody [data-addr]').forEach(function (el) { el.onclick = function () { openProfile(el.dataset.addr); }; });
  $$('#leaderBody [data-follow]').forEach(function (el) { el.onclick = function () { toggleFollow(el.dataset.follow); }; });
  $$('#leaderBody [data-watch]').forEach(function (el) { el.onclick = async function () {
    var a = el.dataset.watch;
    if (isWatched(a)) await safe(function () { return SM.watchRemove(a); });
    else { await safe(function () { return SM.watchAdd(a); }); toast('已关注 ' + shortAddr(a)); }
    refreshWatchAddrs(); }; });
}
async function openProfile(addr) {
  state.drawerAddr = addr;
  $('drawerAddr').textContent = addr;
  $('btnDrawerWatch').textContent = isWatched(addr) ? '已关注' : '关注';
  $('drawerBody').innerHTML = skeleton(8);
  $('drawerMask').hidden = false; $('profileDrawer').classList.add('open');
  var raw = await safe(function () { return SM.profile(addr); }, null);
  if (state.drawerAddr !== addr) return;
  if (!raw) { $('drawerBody').innerHTML = naBox('地址画像') +
    '<p class="muted small">没查到这个地址的数据：可能该地址在 Hyperliquid 无持仓/无交易，或接口暂时不可用。地址没错的话稍后点查询重试。</p>';
    toast('地址画像暂无数据，已在画像面板说明原因'); return; }
  var p = pick(raw, ['data', 'profile']) || raw;
  var pnl = num(pick(p, ['pnl', 'totalPnl', 'profit'])), win = num(pick(p, ['winRate', 'winrate']));
  if (win != null && win <= 1) win *= 100;
  var equity = num(pick(p, ['accountValue', 'equity', 'balance', 'marginSummary']));
  if (equity == null && p.marginSummary) equity = num(p.marginSummary.accountValue);
  var positions = pick(p, ['positions', 'assetPositions', 'openPositions']) || [];
  var history = pick(p, ['history', 'trades', 'recentTrades', 'fills']) || [];
  function gauge(label, val, c) { return '<div class="gauge"><label>' + label + '</label><b class="num ' + (c || '') + '">' + val + '</b></div>'; }
  var html = '<div class="prof-stats">' + gauge('账户规模', fmtUsd(equity)) +
    gauge('累计盈亏', fmtUsd(pnl), cls(pnl)) +
    gauge('胜率（样本 ' + (num(pick(p, ['sample', 'sampleSize', 'winRateSample', 'winSample', 'closedTrades', 'trades', 'tradeCount'])) == null
      ? '--' : Math.round(num(pick(p, ['sample', 'sampleSize', 'winRateSample', 'winSample', 'closedTrades', 'trades', 'tradeCount'])))) + '）',
      win == null ? '--' : win.toFixed(1) + '%') + '</div>';
  html += '<div class="drawer-sec"><h3>当前持仓（' + positions.length + '）</h3>';
  html += positions.length ? '<table class="tbl"><thead><tr><th>币种</th><th>方向</th><th class="r">规模</th><th class="r">浮盈</th></tr></thead><tbody>' +
    positions.map(function (pos) { var q = pos.position || pos;
      var sym = pick(q, ['symbol', 'coin', 'asset']) || '--';
      var size = num(pick(q, ['size', 'szi', 'qty', 'positionValue', 'notional']));
      var upnl = num(pick(q, ['unrealizedPnl', 'uPnl', 'pnl']));
      var side = pick(q, ['side', 'direction']) || (size != null && size < 0 ? '空' : '多');
      return '<tr><td><b>' + esc(String(sym).toUpperCase()) + '</b></td><td class="' +
        (/空|short/i.test(String(side)) ? 'down' : 'up') + '">' + esc(side) + '</td><td class="r num">' +
        fmtUsd(Math.abs(size || 0)) + '</td><td class="r num ' + cls(upnl) + '">' + fmtUsd(upnl) + '</td></tr>';
    }).join('') + '</tbody></table>' : emptyBox('当前无持仓或持仓数据暂不可用');
  html += '</div><div class="drawer-sec"><h3>最近交易（' + history.length + '）</h3>';
  html += history.length ? history.slice(0, 30).map(function (h) { var t = normTrade(h) || {};
      return '<div class="log-item num"><span class="l-time">' + dateTimeStr(t.time) + '</span>' +
        '<span class="' + (t.side === 'buy' ? 'up' : 'down') + '">' + esc(t.symbol || '') + ' ' + (t.side === 'buy' ? '买入' : '卖出') + '</span>' +
        '<span style="margin-left:auto">' + fmtPrice(t.price) + ' · ' + fmtUsd(t.usd) + '</span></div>';
    }).join('') : emptyBox('历史交易暂不可用');
  html += '</div><p class="muted small">历史盈利不代表未来，跟单前先看回撤与持仓集中度。</p>';
  $('drawerBody').innerHTML = html;
}
function closeDrawers() { $('drawerMask').hidden = true;
  $('profileDrawer').classList.remove('open'); $('settingsDrawer').classList.remove('open');
  $('helpMask').hidden = true; }

/* ── 快讯 / 提醒 ── */
function buildNews() {
  var items = [];
  state.trades.filter(function (t) { return t.usd >= settings.largeUsd; }).slice(0, 14).forEach(function (t) {
    items.push({ time: t.time || Date.now(), symbol: t.symbol, side: t.side,
      title: t.symbol + ' 出现 ' + fmtUsd(t.usd) + ' 大额' + (t.side === 'buy' ? '主动买入' : '主动卖出'),
      sub: '成交价 ' + fmtPrice(t.price) + (t.addr ? ' · 地址 ' + shortAddr(t.addr) : '') + '，点击查看 K 线标记' });
  });
  var c = state.consensus;
  if (c && Math.abs(c.score) >= 25) items.push({ time: Date.now(), symbol: state.symbol,
    side: c.score > 0 ? 'buy' : 'sell',
    title: state.symbol + ' 聪明钱共识' + (c.score > 0 ? '转多' : '转空') + '（' + (c.score > 0 ? '+' : '') + Math.round(c.score) + '）',
    sub: '多头占比 ' + (c.longPct == null ? '--' : c.longPct.toFixed(0) + '%') + '，分歧与分层方向见聪明钱视图' });
  state.tickerList.filter(function (t) { return t.change != null && Math.abs(t.change) >= 6; })
    .sort(function (a, b) { return Math.abs(b.change) - Math.abs(a.change); }).slice(0, 6).forEach(function (t) {
      items.push({ time: Date.now(), symbol: t.symbol, side: t.change > 0 ? 'buy' : 'sell',
        title: t.symbol + ' 24h ' + (t.change > 0 ? '大涨 ' : '大跌 ') + fmtPct(t.change),
        sub: '现价 ' + fmtPrice(t.price) + ' · 24h 量 ' + fmtUsd(t.volume) });
    });
  if (state.fng && (state.fng.value <= 25 || state.fng.value >= 75)) items.push({
    time: Date.now(), symbol: 'BTC', side: 'info',
    title: '恐惧贪婪指数 ' + state.fng.value + '（' + (state.fng.label || '') + '），情绪进入极端区',
    sub: '极端情绪常伴随反转或加速，控制杠杆与仓位' });
  items.sort(function (a, b) { return b.time - a.time; });
  state.news = items; try { if (window.CRAnalysis && CRAnalysis.ingestPublicSignals) CRAnalysis.ingestPublicSignals(items.map(function(n){return {side:n.side==='buy'?'利多':n.side==='sell'?'利空':'提示',time:n.time,credibility:70};})); } catch(e) {} renderNews(); if (state.bottomTab === 'flow') renderFlow();
}
function newsHTML(list) {
  if (!list.length) return emptyBox('暂无快讯，大额成交与异动出现后自动生成');
  return list.map(function (n) {
    return '<button class="news-item" data-news-sym="' + esc(n.symbol) + '">' +
      '<span class="news-time num">' + timeStr(n.time) + '</span>' +
      '<span class="news-body"><span class="news-title"><span class="ns">' + esc(n.symbol) + '</span> ' +
      esc(n.title.replace(new RegExp('^' + n.symbol + '\\s*'), '')) + '</span>' +
      '<span class="news-sub" style="display:block">' + esc(n.sub || '') + '</span></span>' +
      '<span class="news-badge ' + n.side + '">' + (n.side === 'buy' ? '利多' : n.side === 'sell' ? '利空' : '提示') + '</span></button>';
  }).join('');
}
function renderFlow() {
  var el = $('bp-flow'); if (!el) return;
  var anoms = detectAnomalies();
  var big = state.trades.filter(function (t) { return t.usd >= settings.largeUsd; }).slice(0, 16);
  el.innerHTML = '<div class="flow-grid">' +
    '<div class="pane-card"><h3><svg class="ic"><use href="#i-flow"/></svg>实时异动流' + helpBtn('flow') +
    '<span class="tag">规则分级</span></h3><div class="flow-list">' +
    (anoms.length ? anoms.map(function (a) {
      return '<button class="anomaly-item" data-flow-sym="' + esc(a.symbol) + '"><span class="anomaly-lvl l' +
        Math.min(3, Math.max(1, a.level)) + '">' + ['一般', '重要', '紧急'][Math.min(3, Math.max(1, a.level)) - 1] +
        '</span><span>' + esc(a.text) + '</span><span class="a-time num">' + timeStr(a.time) + '</span></button>'; }).join('')
      : emptyBox('暂无异动，监测中：大额成交 / 涨跌异动 / 费率异常 / 共识极端 / 情绪极端')) +
    '</div></div>' +
    '<div class="pane-card"><h3>大额成交流（' + esc(state.symbol) + ' ≥ ' + fmtUsd(settings.largeUsd) + '）</h3>' +
    (big.length ? big.map(function (t) {
      return '<div class="trade-row ' + t.side + ' big num"><span><span class="t-time">' + timeStr(t.time) +
        '</span> <span class="t-side">' + (t.side === 'buy' ? '主动买入' : '主动卖出') + '</span></span>' +
        '<span class="t-price">' + fmtPrice(t.price) + '</span><span class="t-usd">' + fmtUsd(t.usd) + '</span></div>'; }).join('')
      : emptyBox('近期无大额成交，或成交数据暂不可用')) +
    '<p class="cons-note">异动为公开数据的规则检测，不预测涨跌；点击异动可跳转对应币种 K 线。</p></div></div>';
  $$('#bp-flow [data-flow-sym]').forEach(function (b) { b.onclick = function () {
    selectSymbol(b.dataset.flowSym); if (isMobile()) setMobileTab('chart'); }; });
}
function renderNews() {
  $('newsList').innerHTML = (window.CR314 ? CR314.listingHTML() : '') + newsHTML(state.news);
  var bp = $('bp-news'); if (bp) bp.innerHTML = (window.CR314 ? CR314.listingHTML() : '') + newsHTML(state.news.slice(0, 20));
  $$('[data-news-sym]').forEach(function (el) { el.onclick = function () {
    selectSymbol(el.dataset.newsSym); setView('terminal'); if (isMobile()) setMobileTab('chart'); }; });
}
function pushAlert(text, symbol, grade) {
  var g = grade || (window.CRV312 ? CRV312.anomalyGrade(
    { usd: 0, consensusFlip: /翻转|转向/.test(String(text)), watched: /关注/.test(String(text)) },
    { largeUsd: settings.largeUsd }) : { level: 1, label: '一般' });
  state.alerts.unshift({ time: Date.now(), text: text, symbol: symbol || state.symbol,
    level: g.level, levelLabel: g.label });
  state.alerts = state.alerts.slice(0, 100); state.unread++;
  save('chainradar.alerts.v2', state.alerts); renderAlertBadges(); renderAlertsPane();
  if (g.level >= 3 && window.CR314 && CR314.showUrgent) CR314.showUrgent(text);
}
function renderAlertBadges() {
  var b = $('alertBadge'); b.hidden = !state.unread; b.textContent = state.unread > 99 ? '99+' : state.unread;
  var c = $('alertCnt'); c.hidden = !state.unread; c.textContent = state.unread;
}
function checkPriceAlerts() {
  if (!state.priceAlerts.length) return;
  var changed = false;
  /* 遍历全部提醒币种逐个查价（不只当前币）；无行情的提醒保留不误删 */
  state.priceAlerts = state.priceAlerts.filter(function (a) {
    var t = state.tickers[String(a.symbol || '').toUpperCase()];
    if (!t || t.price == null) return true;
    var hit = a.dir === 'above' ? t.price >= a.price : t.price <= a.price;
    if (hit) { changed = true;
      pushAlert(a.symbol + ' 价格已' + (a.dir === 'above' ? '涨破' : '跌破') + ' ' + fmtPrice(a.price) +
        '（现价 ' + fmtPrice(t.price) + '）', a.symbol);
      toast('价格提醒：' + a.symbol + ' ' + fmtPrice(t.price)); }
    return !hit;
  });
  if (changed) { save('chainradar.priceAlerts.v2', state.priceAlerts); renderAlertsPane(); }
}
function renderAlertsPane() {
  var el = $('bp-alerts'); if (!el) return;
  el.innerHTML = '<div class="pane-grid"><div class="pane-card"><h3>提醒记录' + helpBtn('flow') +
    '<button class="mini-btn" id="btnClearAlerts" style="margin-left:auto">清空</button></h3>' +
    (state.alerts.length ? state.alerts.map(function (a) {
      return '<div class="alert-item"><span class="anomaly-lvl l' + (a.level || 1) + '">' +
        esc(a.levelLabel || '一般') + '</span><span>' + esc(a.text) +
        '</span><span class="muted num" style="margin-left:auto;flex:none">' + dateTimeStr(a.time) + '</span></div>';
    }).join('') : emptyBox('暂无提醒：价格提醒、关注地址异动、风控熔断会出现在这里')) + '</div>' +
    '<div class="pane-card"><h3>价格提醒' + helpBtn('price-alert') + '（' + esc(state.symbol) + '）</h3>' +
    '<div class="inline-form"><input id="alertPrice2" type="number" step="any" placeholder="目标价 USD">' +
    '<button class="btn sm" id="btnAddAlert2">添加</button></div>' +
    (state.priceAlerts.length ? state.priceAlerts.map(function (a, i) {
      return '<div class="alert-item num"><span>' + esc(a.symbol) + ' ' + (a.dir === 'above' ? '≥' : '≤') + ' ' + fmtPrice(a.price) +
        '</span><button class="mini-btn" data-del-alert="' + i + '" style="margin-left:auto">删除</button></div>';
    }).join('') : '<p class="muted small" style="margin-top:9px">暂无价格提醒</p>') + '</div></div>';
  onEl('btnClearAlerts', function () { state.alerts = []; save('chainradar.alerts.v2', []); renderAlertsPane(); });
  onEl('btnAddAlert2', function () { addPriceAlert($('alertPrice2').value); });
  $$('#bp-alerts [data-del-alert]').forEach(function (b) { b.onclick = function () {
    state.priceAlerts.splice(Number(b.dataset.delAlert), 1);
    save('chainradar.priceAlerts.v2', state.priceAlerts); renderAlertsPane(); }; });
}
function addPriceAlert(v) {
  var price = num(v), t = state.tickers[state.symbol];
  if (!price || price <= 0) { toast('请输入有效目标价'); return; }
  state.priceAlerts.push({ symbol: state.symbol, price: price,
    dir: t && t.price != null && price < t.price ? 'below' : 'above' });
  save('chainradar.priceAlerts.v2', state.priceAlerts);
  toast('已添加 ' + state.symbol + ' 价格提醒 ' + fmtPrice(price)); renderAlertsPane();
}

/* ═══ 智能层：简报 / 信号因子 / 市场状态 / 异常分级 / 自然语言查询 ═══
   原理明示：全部为公开数据的规则与统计合成（共识分、大额流向、资金费率、
   波动与情绪阈值），不夸大预测、不保证命中、非投资建议。
   window.Intelligence 若提供 getBrief/getSignal/getAnomalies/getRegime/
   answerQuery/getReview，优先采用其结果，缺失时本地规则兜底。 */
function intel() { return window.Intelligence || null; }
function marketRegime() {
  var t = state.tickers[state.symbol] || {}, c = state.candles;
  var chg = Math.abs(t.change || 0);
  var vol = null;
  if (c.length > 20) { var rets = [];
    for (var i = c.length - 20; i < c.length; i++) if (c[i - 1] && c[i - 1].close)
      rets.push(Math.abs(c[i].close / c[i - 1].close - 1) * 100);
    vol = rets.reduce(function (a, b) { return a + b; }, 0) / Math.max(1, rets.length); }
  if (state.fng && (state.fng.value <= 18 || state.fng.value >= 82))
    return { key: 'extreme', label: '极端情绪', focus: '情绪极端区，防反转与连环清算，杠杆降到最低' };
  if (chg >= 7 || (vol != null && vol >= 1.2))
    return { key: 'volatile', label: '高波动', focus: '波动放大，止损距离放宽、仓位减小，避开追单' };
  if (chg >= 2.5) return { key: 'trend', label: (t.change > 0 ? '上升趋势' : '下降趋势'),
    focus: '顺势观察回调/反抽确认，逆势单只做小仓位试探' };
  return { key: 'range', label: '震荡', focus: '区间内高抛低吸为主，突破放量再跟方向' };
}
function signalFactors() {
  var c = state.consensus, t = state.tickers[state.symbol] || {}, d = state.deriv || {};
  var fi = fundingInfo(d, t);
  var buy = 0, sell = 0;
  state.trades.forEach(function (x) { if (x.usd) { if (x.side === 'buy') buy += x.usd; else sell += x.usd; } });
  var flow = buy + sell > 0 ? Math.round((buy - sell) / (buy + sell) * 100) : null;
  return [
    { name: '聪明钱共识', value: c ? Math.round(c.score) : null, note: c ? '多头 ' + (c.longPct == null ? '--' : c.longPct.toFixed(0) + '%') : '暂不可用' },
    { name: '大额资金流', value: flow, note: buy + sell > 0 ? '买 ' + fmtUsd(buy) + ' / 卖 ' + fmtUsd(sell) : '暂不可用' },
    { name: '价格动量24h', value: t.change == null ? null : Math.max(-100, Math.min(100, Math.round(t.change * 6))), note: fmtPct(t.change) },
    /* 费率因子：以年化中性 +11% 为零点，年化每高 1 个百分点约 -0.36 分（年化+55%≈-16，年化-22%≈+12），过高偏空 */
    { name: '资金费率', value: fi == null ? null : Math.max(-100, Math.min(100,
        Math.round(-(fi.annualPct - FUNDING_NEUTRAL_ANNUAL) * 0.36))),
      note: fi == null ? '暂不可用' : fi.text + ' · ' + fi.annualText + (fi.crowded === 'long' ? ' · 多头拥挤'
        : fi.crowded === 'short' ? ' · 空头拥挤' : ' · 接近中性') },
    { name: '情绪(恐贪)', value: state.fng ? Math.round((50 - state.fng.value) * 1.2) : null,
      note: state.fng ? state.fng.value + ' ' + (state.fng.label || '') + '（极端反向）' : '暂不可用' }
  ];
}
function factorRowsHTML(factors) {
  return '<div class="factor-rows">' + factors.map(function (f) {
    var v = f.value, w = v == null ? 0 : Math.min(50, Math.abs(v) / 2);
    var style = v == null ? '' : (v >= 0
      ? 'left:50%;width:' + w + '%;background:var(--up)' : 'right:50%;width:' + w + '%;background:var(--down)');
    return '<div class="factor-row"><span>' + esc(f.name) + '</span><span class="bar"><i style="' + style + '"></i></span>' +
      '<b class="num ' + cls(v) + '">' + (v == null ? '--' : (v > 0 ? '+' : '') + v) + '</b></div>';
  }).join('') + '</div>';
}
async function renderBrief() {
  var regime = marketRegime();
  var ext = intel() && intel().getRegime ? await safe(function () { return intel().getRegime(state.symbol); }, null) : null;
  if (ext && ext.label) regime = { key: ext.key || regime.key, label: ext.label, focus: ext.focus || regime.focus };
  ['regimeBadge', 'regimeBadge2'].forEach(function (id) { var el = $(id);
    if (el) { el.textContent = regime.label; el.className = 'regime-badge ' + regime.key; } });
  var factors = signalFactors(), sc = signalScores();
  var c = (state.consensus && (!state.consensus.symbol || state.consensus.symbol === state.symbol))
    ? state.consensus : null;
  var consDir = c && c.score > 15 ? '偏多' : c && c.score < -15 ? '偏空' : '中性';
  var fScore = signalScoreValue();
  var factDir = fScore == null ? '未知' : fScore > 8 ? '偏多' : fScore < -8 ? '偏空' : '中性';
  var dirConflict = (consDir === '偏多' && factDir === '偏空') || (consDir === '偏空' && factDir === '偏多');
  var dir = dirConflict ? '冲突弃权' : consDir !== '中性' ? consDir : factDir;
  var brief = intel() && intel().getBrief ? await safe(function () { return intel().getBrief(state.symbol); }, null) : null;
  var text = typeof brief === 'string' ? brief : brief && pick(brief, ['text', 'brief', 'summary']);
  if (!text) {
    var top = factors.filter(function (f) { return f.value != null; })
      .sort(function (a, b) { return Math.abs(b.value) - Math.abs(a.value); })[0];
    text = '【结论】' + state.symbol + ' ' + dir + ' · ' + regime.label + ' · 风险' +
      (sc.risk == null ? '未知' : sc.risk + (sc.risk>=65?'（高，降杠杆缩仓）':sc.risk>=45?'（中）':'（低）')) +
      '。聪明钱共识方向' + consDir + '，因子方向' + factDir +
      (dirConflict ? '，两套方向冲突，弃权等确认，不单边喊单' : '') +
      '（可信度 ' + (sc.cred == null ? '未知' : sc.cred) + '，风险 ' + (sc.risk == null ? '未知' : sc.risk) + '）。' +
      (top ? '最强因子是' + top.name + '（' + (top.value > 0 ? '+' : '') + top.value + '，' + top.note + '）。' : '关键因子数据暂不可用，先等数据返回。') +
      '观察重点：' + regime.focus + '。';
  }
  $('briefText').innerHTML = esc(text).replace(esc(state.symbol), '<b>' + esc(state.symbol) + '</b>');
  $('briefTime').textContent = '更新 ' + timeStr(Date.now());
  $('briefFactors').innerHTML = factors.map(function (f) {
    return '<span class="factor-chip ' + (f.value > 10 ? 'pos' : f.value < -10 ? 'neg' : '') + '">' +
      esc(f.name) + ' <b>' + (f.value == null ? '--' : (f.value > 0 ? '+' : '') + f.value) + '</b></span>';
  }).join('');
  /* 信号评分卡补因子拆解（覆盖 renderSignal 的基础版） */
  var sig = $('signalBox');
  if (sig) sig.innerHTML = '<div class="cons-top"><span class="cons-score num">' + (sc.cred == null ? '--' : sc.cred) + '</span>' +
    '<span class="cons-bias ' + (dir === '偏多' ? 'long' : dir === '偏空' ? 'short' : 'flat') + '">方向' + dir + '</span>' +
     '<span class="muted small">可信度 · 风险 ' + (sc.risk == null ? '未知' : sc.risk + '（' + (sc.risk >= 65 ? '高' : sc.risk >= 45 ? '中' : '低') + '）') + '</span></div>' +
    factorRowsHTML(factors) +
    '<p class="cons-note">因子为规则/统计合成，正值偏多、负值偏空；不保证命中，非投资建议。</p>';
}
function detectAnomalies() {
  var out = [], now = Date.now();
  state.trades.filter(function (t) { return t.usd >= (settings.anomalyLargeUsd || 800000); }).slice(0, 4).forEach(function (t) {
    var ag = window.CRV312 ? CRV312.anomalyGrade({ usd: t.usd, watched: !!t.watched },
      { largeUsd: settings.anomalyLargeUsd || 800000 }) : { level: 2 };
    out.push({ level: Math.max(2, ag.level), time: t.time || now, symbol: t.symbol,
      text: t.symbol + ' 超大额' + (t.side === 'buy' ? '买入' : '卖出') + ' ' + fmtUsd(t.usd) }); });
  state.tickerList.filter(function (t) { return t.change != null && Math.abs(t.change) >= 10; }).slice(0, 3).forEach(function (t) {
    out.push({ level: 3, time: now, symbol: t.symbol, text: t.symbol + ' 24h 异动 ' + fmtPct(t.change) }); });
  var fi = fundingInfo(state.deriv || {}, state.tickers[state.symbol] || {});
  /* 异常阈值（年化口径）：年化 > +100% 或 < -50%（中性约 +11%） */
  if (fi && (fi.annualPct > 100 || fi.annualPct < -50)) out.push({ level: 2, time: now, symbol: state.symbol,
    text: state.symbol + ' 资金费率异常 ' + fi.text + '，' + fi.annualText + '，' +
      (fi.annualPct > 0 ? '多头拥挤' : '空头拥挤') });
  if (state.consensus && Math.abs(state.consensus.score) >= 60) out.push({ level: 2, time: now, symbol: state.symbol,
    text: state.symbol + ' 聪明钱高度一致' + (state.consensus.score > 0 ? '看多' : '看空') + '（' + Math.round(state.consensus.score) + '），防一致性反转' });
  if (state.fng && (state.fng.value <= 15 || state.fng.value >= 85)) out.push({ level: 3, time: now, symbol: 'BTC',
    text: '恐惧贪婪极端值 ' + state.fng.value + '（' + (state.fng.label || '') + '）' });
  state.tickerList.filter(function (t) { return t.change != null && Math.abs(t.change) >= 5 && Math.abs(t.change) < 10; })
    .slice(0, 3).forEach(function (t) { out.push({ level: 1, time: now, symbol: t.symbol,
      text: t.symbol + ' 波动放大 ' + fmtPct(t.change) }); });
  return out.sort(function (a, b) { return b.level - a.level || b.time - a.time; }).slice(0, 12);
}
async function renderAnomalies() {
  var ext = intel() && intel().getAnomalies ? await safe(function () { return intel().getAnomalies(); }, null) : null;
  var list = Array.isArray(ext) && ext.length ? ext.map(function (a) {
    return { level: num(pick(a, ['level', 'severity'])) || 1, time: num(pick(a, ['time', 'timestamp'])) || Date.now(),
      symbol: String(pick(a, ['symbol', 'coin']) || state.symbol).toUpperCase(),
      text: String(pick(a, ['text', 'title', 'message']) || '') }; }).filter(function (a) { return a.text; })
    : detectAnomalies();
  var el = $('anomalyList'); if (!el) return;
  el.innerHTML = list.length ? list.map(function (a) {
    return '<button class="anomaly-item" data-anom-sym="' + esc(a.symbol) + '">' +
      '<span class="anomaly-lvl l' + Math.min(3, Math.max(1, a.level)) + '">' + ['一般', '重要', '紧急'][Math.min(3, Math.max(1, a.level)) - 1] + '</span>' +
      '<span>' + esc(a.text) + '</span><span class="a-time num">' + timeStr(a.time) + '</span></button>';
  }).join('') : '<p class="cons-note" style="padding:6px 12px">暂无异常，规则监测中（大额成交 / 涨跌异动 / 费率 / 共识极端 / 情绪极端）。</p>';
  $$('#anomalyList [data-anom-sym]').forEach(function (b) { b.onclick = function () {
    selectSymbol(b.dataset.anomSym); if (isMobile()) setMobileTab('chart'); }; });
}
async function answerNL(q) {
  var box = $('nlAnswer'); box.hidden = false;
  box.innerHTML = '雷达思考中…<span class="nl-src">正在汇总公开数据</span>';
  if (intel() && intel().answerQuery) {
    var r = await safe(function () { return intel().answerQuery(q); }, null);
    var text = typeof r === 'string' ? r : r && pick(r, ['answer', 'text', 'reply']);
    if (text) { box.innerHTML = esc(text) + '<span class="nl-src">智能层基于公开数据的规则/统计回答，非投资建议</span>'; return; }
  }
  /* 本地兜底：按问题关键词用现有数据作答 */
  var symMatch = q.toUpperCase().match(/[A-Z]{2,10}/);
  var sym = symMatch && state.tickers[symMatch[0]] ? symMatch[0] : state.symbol;
  var t = state.tickers[sym] || {}, c = state.consensus, regime = marketRegime();
  var ans;
  if (/大额|买入|卖出|资金/.test(q)) {
    var big = state.trades.filter(function (x) { return x.usd >= settings.largeUsd; });
    var buy = big.filter(function (x) { return x.side === 'buy'; }).reduce(function (a, x) { return a + x.usd; }, 0);
    var sell = big.filter(function (x) { return x.side === 'sell'; }).reduce(function (a, x) { return a + x.usd; }, 0);
    ans = state.symbol + ' 近期大额成交：买入 ' + fmtUsd(buy) + '、卖出 ' + fmtUsd(sell) + '，' +
      (buy > sell * 1.3 ? '主动买入占优。' : sell > buy * 1.3 ? '主动卖出占优。' : '买卖接近平衡。');
  } else if (/风险|杠杆|爆仓|仓位/.test(q)) {
    var sc = signalScores();
    ans = sym + ' 当前风险评分 ' + sc.risk + '/100，市场状态「' + regime.label + '」。' + regime.focus +
      '。杠杆越高强平距离越近，先在「风险仪表盘」看总敞口与熔断状态。';
  } else {
    ans = sym + ' 现价 ' + fmtPrice(t.price) + '（24h ' + fmtPct(t.change) + '），市场状态「' + regime.label + '」' +
      (sym === state.symbol && c ? '，聪明钱共识 ' + (c.score > 0 ? '+' : '') + Math.round(c.score) +
        '（多头 ' + (c.longPct == null ? '--' : c.longPct.toFixed(0) + '%') + '）' : '') +
      '。观察重点：' + regime.focus + '。';
  }
  box.innerHTML = esc(ans) + '<span class="nl-src">本地规则兜底回答（智能问答模块暂不可用时）· 非投资建议</span>';
}

/* ── 底部面板：持仓 / 模拟 / 自动 / 风险 / 复盘 / 日志 ── */
function copyState() { var m = copyMod();
  if (!m || !m.getState) return null;
  try { return m.getState() || {}; } catch (e) { return null; } }

/* ── v3.8 跟单接线：聪明钱信号 -> CopyTrade.onSignal，实时价格 -> CopyTrade.updatePrices ──
   信号源：巨鲸标记（loadChart 后）与关注地址异动（refreshSmart 后），字段按 autocopy
   normalizeSignal 期望组装 {address,coin,side,kind,sizeUsd,price,time,winRate,leverage,reason}。
   只喂 10 分钟内新鲜信号（历史标记不回放开仓）；app 侧持久去重（重启不重喂），
   引擎未开启时不标记去重，开启后新鲜信号仍可进单。 */
var COPY_SIGNAL_FRESH_MS = 10 * 60 * 1000;
var copyFedKeys = load('chainradar.copyFed.v1', []);
if (!Array.isArray(copyFedKeys)) copyFedKeys = [];
var copyFedSet = {}; copyFedKeys.forEach(function (k) { copyFedSet[k] = 1; });
function copyEngineRunning() {
  var st = copyState();
  return !!(st && ((st.paper && st.paper.running) || (st.auto && st.auto.enabled)));
}
function copySignalFrom(raw) {
  if (!raw || typeof raw !== 'object') return null;
  var kind = String(pick(raw, ['kind', 'type', 'action']) || 'open').toLowerCase();
  var sideRaw = String(pick(raw, ['side', 'dir', 'direction']) || '').toLowerCase();
  var side = null;
  if (/open_long|flip_to_long|close_short/.test(kind)) side = 'long';
  else if (/open_short|flip_to_short|close_long/.test(kind)) side = 'short';
  else if (['long', 'buy', '做多', '多', 'b'].indexOf(sideRaw) >= 0) side = 'long';
  else if (['short', 'sell', '做空', '空', 's'].indexOf(sideRaw) >= 0) side = 'short';
  var coin = String(pick(raw, ['coin', 'symbol']) || '').toUpperCase().replace(/[-_/]?USDT?$/i, '');
  var price = num(pick(raw, ['price', 'px', 'entryPrice']));
  if (price == null && coin && state.tickers[coin]) price = state.tickers[coin].price;
  var sizeUsd = num(pick(raw, ['sizeUsd', 'usd', 'notional', 'valueUsd', 'amountUsd']));
  var qty = num(pick(raw, ['sz', 'qty', 'size', 'amount']));
  if (sizeUsd == null && qty != null && price != null) sizeUsd = Math.abs(qty) * price;
  var time = num(pick(raw, ['time', 't', 'timestamp', 'ts']));
  if (time != null && time < 1e12) time *= 1000;
  var address = String(pick(raw, ['address', 'addr', 'user', 'wallet']) || '').toLowerCase();
  var winRate = num(pick(raw, ['winRate', 'winrate', 'win_rate']));
  if (winRate == null && address) {
    var leader = state.leaders.filter(function (l) { return String(l.address).toLowerCase() === address; })[0];
    if (leader) winRate = leader.winRate;
  }
  return { address: address, coin: coin, side: side, kind: kind,
    sizeUsd: sizeUsd == null ? 0 : sizeUsd, price: price, time: time,
    winRate: winRate, leverage: num(pick(raw, ['leverage', 'lev'])),
    reason: String(pick(raw, ['reason', 'label', 'actionZh']) || '聪明钱信号') };
}
function feedCopySignals(list) {
  var m = copyMod();
  if (!m || !m.onSignal || !Array.isArray(list) || !list.length) return 0;
  var st = copyState();
  var paperRunning = !!(st && st.paper && st.paper.running);
  var auto = (st && st.auto) || {};
  if (!paperRunning && !auto.enabled) return 0; /* 未开启不喂、不占去重位 */
  var risk = auto.risk || {}, now = Date.now(), fed = 0, dirty = false;
  list.forEach(function (raw) {
    var rawTime = raw && num(pick(raw, ['time', 't', 'timestamp', 'ts']));
    if (rawTime != null && rawTime < 1e12) rawTime *= 1000;
    if (rawTime == null || now - rawTime > COPY_SIGNAL_FRESH_MS || rawTime - now > 60000) return;
    var sig = copySignalFrom(raw);
    if (!sig || !sig.coin || !sig.side || !(sig.price > 0) || !sig.time) return;
    if (now - sig.time > COPY_SIGNAL_FRESH_MS || sig.time - now > 60000) return; /* 只喂新鲜信号 */
    var isClose = /close|reduce|exit|平/.test(sig.kind);
    if (!paperRunning && auto.enabled && !isClose) {
      /* 明显会被引擎风控拒绝的先跳过（不占去重位，调参/平仓后新鲜信号仍可进），避免日志刷屏 */
      if (risk.minSignalUsd != null && sig.sizeUsd < risk.minSignalUsd) return;
      if (risk.minWinRate != null && sig.winRate != null && sig.winRate < risk.minWinRate) return;
      if (risk.maxPositions != null && (auto.positions || []).length >= risk.maxPositions) return;
      if ((auto.whitelist || []).length && auto.whitelist.indexOf(sig.address) < 0) return;
      if ((auto.blacklist || []).indexOf(sig.address) >= 0) return;
    }
    var key = [sig.address, sig.coin, sig.kind, sig.side, sig.time,
      Math.round(sig.sizeUsd), sig.price].join('|');
    if (copyFedSet[key]) return;
    copyFedSet[key] = 1; copyFedKeys.push(key); dirty = true; fed++;
    if (copyFollowStore && copyFollowStore.isFollowing(sig.address)) {
      copyFollowStore.logFollow({ address: sig.address, coin: sig.coin, side: sig.side,
        kind: sig.kind, mode: paperRunning ? 'sim' : 'real', signalAt: sig.time,
        slippageBps: 5, amountUsd: sig.sizeUsd, sizing: copyFollowStore.risk().sizing,
        note: '选定跟单员' + (isClose ? '平仓' : '开仓') + '自动同步' });
    }
    try {
      var r = m.onSignal(sig);
      if (r && r.catch) r.catch(function () {});
    } catch (e) {}
  });
  if (dirty) {
    if (copyFedKeys.length > 2000) copyFedKeys = copyFedKeys.slice(-2000);
    save('chainradar.copyFed.v1', copyFedKeys);
    setTimeout(refreshCopyUISafe, 350);
  }
  return fed;
}
/* 价格喂送：合并待发价格，至少间隔 1 秒喂一次 CopyTrade（止损/熔断监控不每 tick 轰炸） */
var copyPricePending = {}, copyPriceTimer = null, copyPriceLastAt = 0;
function flushCopyPrices() {
  copyPriceTimer = null;
  var prices = copyPricePending; copyPricePending = {};
  if (!Object.keys(prices).length) return;
  copyPriceLastAt = Date.now();
  var m = copyMod();
  if (m && m.updatePrices) { try { m.updatePrices(prices); } catch (e) {} }
}
function copyPushPrices(prices, immediate) {
  if (!prices) return;
  Object.keys(prices).forEach(function (k) {
    if (prices[k] != null && isFinite(prices[k])) copyPricePending[k] = prices[k];
  });
  if (immediate) { if (copyPriceTimer) clearTimeout(copyPriceTimer); flushCopyPrices(); return; }
  var wait = 1000 - (Date.now() - copyPriceLastAt);
  if (wait <= 0) flushCopyPrices();
  else if (!copyPriceTimer) copyPriceTimer = setTimeout(flushCopyPrices, wait);
}
function currentPriceMap() {
  var prices = {};
  Object.keys(state.tickers).forEach(function (sym) {
    if (state.tickers[sym] && state.tickers[sym].price != null) prices[sym] = state.tickers[sym].price;
  });
  return prices;
}
function refreshCopyUISafe() {
  var ae = document.activeElement;
  var tag = ae && (ae.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return; /* 不打断正在填的参数 */
  if (['positions', 'paper', 'auto', 'risk', 'logs'].indexOf(state.bottomTab) >= 0) refreshCopyUI();
}
/* 模式映射（界面 -> 引擎）：paper->sim；live->real；testnet->real+测试网标志
   （测试网不是模拟：走真实下单通道但连测试网账户，界面明示，绝不静默当 sim/real 主网） */
function copyModeFromUi(v) { return v === 'paper' ? 'sim' : 'real'; }
function copyUiModeLabel(v) {
  return v === 'testnet' ? '测试网（真实通道·测试网账户）'
    : v === 'live' ? '真实（主网）' : '模拟（纸面）';
}
var acUiMode = load('chainradar.acMode.v1', 'paper');
if (['paper', 'testnet', 'live'].indexOf(acUiMode) < 0) acUiMode = 'paper';
async function closeCopyPosition(book, id, sym) {
  var label = { auto: '自动跟单', paper: '模拟跟单', manual: '手动真实' }[book] || book;
  if (!window.confirm('确认平仓 ' + sym + '（' + label + '）？\n' +
    (book === 'manual' ? '这是真实持仓，平仓请求会发到交易所（未实盘验证，请到交易所核对）。'
      : '平仓后按现价结算该笔盈亏。'))) return;
  var m = copyMod();
  if (!m) { toast('跟单模块暂不可用'); return; }
  var price = state.tickers[sym] && state.tickers[sym].price;
  try {
    var r = null;
    if (book === 'manual') {
      /* 签名 manual.close(id, price, opts)：已弹确认框，带 {confirm:true,confirmed:true}；
         无确认时引擎返回 {ok:false,needConfirm:true} 不发送；熔断时还需 force，二次确认后才带 */
      r = await m.manual.close(id, price, { confirm: true, confirmed: true });
      if (r && (r.needConfirm || r.needsConfirmation)) {
        if (!window.confirm('引擎要求再次确认：平仓 ' + sym + '（手动真实）？')) return;
        r = await m.manual.close(id, price, { confirm: true, confirmed: true });
      }
      if (r && r.needForce) {
        if (!window.confirm('当前已熔断/一键全停。仍要强制发送平仓 ' + sym + '（手动真实）？')) return;
        r = await m.manual.close(id, price, { confirm: true, confirmed: true, force: true });
      }
    } else if (book === 'auto') {
      r = await m.auto.closePosition(id, price, { confirm: true, confirmed: true });
      if (r && (r.needConfirm || r.needsConfirmation)) {
        if (!window.confirm('引擎要求再次确认：平仓 ' + sym + '（自动跟单）？')) return;
        r = await m.auto.closePosition(id, price, { confirm: true, confirmed: true });
      }
    }
    else if (book === 'paper') r = await m.paper.closePosition(id, price);
    if (r && r.ok === false) toast('平仓失败：' + (r.reason || r.error || '引擎拒绝'));
    else toast('已提交平仓：' + sym + (book === 'manual' ? '，请到交易所核对是否已平' : ''));
  } catch (e) { toast('平仓失败：' + (e && e.message ? e.message : e)); }
  refreshCopyUI();
}


function positionsOf(st) {
  var out = [];
  if (!st) return out;
  function add(arr, book, label) {
    (Array.isArray(arr) ? arr : []).forEach(function (p) {
      out.push(Object.assign({}, p, { _book: book, _bookLabel: label }));
    });
  }
  var auto = st.auto || {};
  add(auto.positions, 'auto', auto.mode === 'real' ? '自动·真实' : '自动·模拟');
  var m = copyMod(), dash = null;
  try { if (m && m.paper && m.paper.getDashboard) dash = m.paper.getDashboard(); } catch (e) {}
  add(dash && dash.positions, 'paper', '模拟跟单');
  add(st.manual && st.manual.positions, 'manual', '手动真实');
  return out;
}
function renderPositions() {
  var st = copyState(), pos = positionsOf(st);
  $('bp-positions').innerHTML = !st ? naBox('持仓（跟单模块）')
    : pos.length ? '<table class="tbl"><thead><tr><th>币种</th><th>来源</th><th>方向</th><th class="r">保证金</th><th class="r">开仓价</th><th class="r">现价</th><th class="r">浮动盈亏</th><th class="r">杠杆</th><th class="r">操作</th></tr></thead><tbody>' +
      pos.map(function (p) { var sym = String(pick(p, ['symbol', 'coin']) || '--').toUpperCase();
        var side = pick(p, ['side', 'direction']) || '--';
        var sideCn = /short|sell|空/i.test(String(side)) ? '做空' : '做多';
        var pnl = num(pick(p, ['unrealizedPnl', 'uPnl', 'pnl', 'profit']));
        var mark = num(pick(p, ['markPrice'])) != null ? num(pick(p, ['markPrice']))
          : (state.tickers[sym] && state.tickers[sym].price);
        return '<tr><td><b>' + esc(sym) + '</b></td><td>' + esc(p._bookLabel) + '</td>' +
          '<td class="' + (sideCn === '做空' ? 'down' : 'up') + '">' + sideCn + '</td>' +
          '<td class="r num">' + fmtUsd(num(pick(p, ['marginUsd', 'notionalUsd', 'notional', 'sizeUsd', 'value']))) + '</td>' +
          '<td class="r num">' + fmtPrice(num(pick(p, ['entryPrice', 'entry', 'openPrice']))) + '</td>' +
          '<td class="r num">' + fmtPrice(mark) + '</td>' +
          '<td class="r num ' + cls(pnl) + '">' + fmtUsd(pnl) + '</td>' +
          '<td class="r num">' + (num(pick(p, ['leverage', 'lev'])) == null ? '--' : num(pick(p, ['leverage', 'lev'])) + 'x') + '</td>' +
          '<td class="r"><button class="mini-btn" data-copy-close="' + esc(p.id == null ? '' : p.id) +
          '" data-copy-book="' + esc(p._book) + '" data-copy-sym="' + esc(sym) + '">平仓</button></td></tr>';
      }).join('') + '</tbody></table>'
    : emptyBox('暂无持仓。开启「模拟跟单」或「自动跟单」后，10 分钟内的聪明钱新信号会自动进单，持仓显示在这里');
  $$('#bp-positions [data-copy-close]').forEach(function (b) {
    b.onclick = function () { closeCopyPosition(b.dataset.copyBook, b.dataset.copyClose, b.dataset.copySym); };
  });
}

/* ── v3.2 交易所自动连接卡（只读同步；真实下单默认关闭隔离） ── */
function connStatus() {
  var m = copyMod();
  return m && m.connection ? m.connection.status() : { status: 'unconfigured' };
}
var CONN_LABEL = { unconfigured: '未配置', locked: '已保存 · 待解锁', connecting: '连接中…',
  connected: '已连接', error: '连接失败' };
function connCardHtml() {
  var c = connStatus(), m = copyMod();
  var cred = m && m.credentials ? m.credentials.status() : { saved: false };
  var exName = c.exchange === 'hyperliquid' ? 'Hyperliquid' : c.exchange === 'binance' ? 'Binance 合约' : '';
  var html = '<div class="pane-card conn-card"><h3>交易所自动连接' +
    '<span class="tag ' + (c.status === 'connected' ? 'on' : 'off') + '">' + (CONN_LABEL[c.status] || c.status) + '</span></h3>' +
    '<p class="muted small">保存并解锁后自动连接、只读同步余额/持仓/挂单，断线自动重连。' +
    '<b>自动连接不等于自动下单</b>：真实下单默认关闭，需手动开启二次确认，先模拟再测试网。' +
    '密钥口令加密只存本机、不上传不回显；<b>不要开启提现权限</b>，Hyperliquid 只填 API wallet 私钥绝不填主钱包私钥。</p>';
  if (c.status === 'connected') {
    html += '<div class="conn-sync num"><span>' + esc(exName) + (c.testnet ? ' 测试网' : '') + '</span>' +
      '<span>余额 <b>' + fmtUsd(c.balance) + '</b></span><span>可用 <b>' + fmtUsd(c.available) + '</b></span>' +
      '<span>持仓 <b>' + (c.positions || []).length + '</b></span><span>挂单 <b>' + (c.openOrders || []).length + '</b></span>' +
      '<span>同步 ' + timeStr(c.lastSyncAt) + '</span></div>' +
      ((c.positions || []).length ? '<div class="autosim-log">' + c.positions.map(function (x) {
        return '<div>' + esc(x.symbol) + ' ' + esc(x.side) + ' ' + esc(x.qty) + ' @ ' + fmtPrice(x.entry) +
          ' 浮盈 ' + fmtUsd(x.pnl) + '</div>'; }).join('') + '</div>' : '');
  } else if (c.error) html += '<p class="na">' + esc(c.error) + '</p>';
  else if (c.hint) html += '<p class="na">' + esc(c.hint) + '</p>';
  html += '<div class="kv" style="margin-top:10px">' +
    '<span>交易所</span><select id="exConnExchange"><option value="binance">Binance 合约</option>' +
    '<option value="hyperliquid">Hyperliquid</option></select>' +
    '<span>API Key / 主地址</span><input id="exConnKey" type="text" autocomplete="off" placeholder="Binance 填 API Key；Hyperliquid 填主账户地址">' +
    '<span>Secret / API wallet 私钥</span><input id="exConnSecret" type="password" autocomplete="off" placeholder="只存本机加密，不回显">' +
    '<span>加密口令</span><input id="exConnPass" type="password" autocomplete="off" placeholder="至少6位，重启后输一次解锁自动连接">' +
    '<span>测试网</span><label class="bar-label"><input type="checkbox" id="exConnTestnet"> 使用测试网（建议先开）</label></div>' +
    '<div class="btn-row"><button class="btn sm" id="btnExSave">保存并自动连接</button>' +
    '<button class="btn ghost sm" id="btnExUnlock">解锁并连接</button>' +
    '<button class="btn ghost sm" id="btnExSync">重新连接/同步</button>' +
    (cred.saved ? '<button class="btn ghost sm" id="btnExClear">删除本机密钥</button>' : '') +
    '</div></div>';
  return html;
}
function bindConnCard() {
  var m = copyMod(); if (!m) return;
  if ($('exConnExchange') && connStatus().exchange) $('exConnExchange').value = connStatus().exchange;
  if ($('btnExSave')) $('btnExSave').onclick = async function () {
    try {
      await m.credentials.save({ exchange: $('exConnExchange').value,
        apiKey: $('exConnKey').value.trim(), apiSecret: $('exConnSecret').value.trim(),
        testnet: $('exConnTestnet').checked }, $('exConnPass').value);
      $('exConnSecret').value = ''; $('exConnPass').value = '';
      toast('已加密保存，正在自动连接…');
      setTimeout(function () { renderAuto(); }, 600);
    } catch (e) { toast('保存失败：' + e.message); }
  };
  if ($('btnExUnlock')) $('btnExUnlock').onclick = async function () {
    try { await m.credentials.unlock($('exConnPass').value); $('exConnPass').value = '';
      toast('已解锁，正在自动连接…'); setTimeout(function () { renderAuto(); }, 600); }
    catch (e) { toast('解锁失败：口令不对或本机没有保存的密钥'); }
  };
  if ($('btnExSync')) $('btnExSync').onclick = async function () {
    toast('正在连接同步…'); await m.connection.connect(); renderAuto(); };
  if ($('btnExClear')) $('btnExClear').onclick = function () {
    if (window.confirm('删除本机保存的交易所密钥？')) { m.credentials.clear(); renderAuto(); toast('已删除本机密钥'); } };
}

/* ── v3.2 自动模拟下单（纯模拟，默认关，与真实开关隔离） ── */
var autoSim = window.CRAnalysis.createAutoSim();
function autoSimCardHtml() {
  var cfg = autoSim.config(), st = autoSim.stats(), pos = autoSim.positions(), tr = autoSim.trades();
  function f(label, id, val, step) { return '<span>' + label + '</span><input id="' + id +
    '" type="number" step="' + (step || 'any') + '" value="' + val + '">'; }
  return '<div class="pane-card" style="grid-column:1/-1"><h3>自动模拟下单' +
    '<span class="tag ' + (cfg.enabled ? 'on' : 'off') + '">' + (cfg.enabled ? '运行中（纯模拟）' : '已关闭') + '</span></h3>' +
    '<p class="muted small">按 AI 多空强度自动模拟开平仓，<b>纯模拟、绝不连真实资金</b>，开启它不会开启真实交易。' +
    '打开软件自动执行（手动关过才停）。v3.27 保护：做空阈值+6（有效82）/确认240秒、同币每日1次、拉黑/连亏暂停已退役（v3.32，不靠躲避美化胜率）、强度分层仓位（<80半仓/80-84七成半/85+全仓）、流动性/振幅/费率拥挤过滤、浮盈5%保本止损、信号转弱早退、止损每2秒检查按止损价封顶结算（模拟口径）。亏损全计入不美化，自动模拟不等于真实收益，过去胜率不保证未来。<b>止损/止盈为保证金口径</b>：价格反向变动% × 杠杆 = 保证金盈亏%，' +
    '如 3x 杠杆价格跌 1% ≈ 保证金 -3%（与自动跟单的止损价格口径不同，别混）。</p>' +
    '<div class="autosim-stats num">' +
    '<div class="autosim-stat"><label>总笔数</label><b>' + st.total + '</b></div>' +
    '<div class="autosim-stat"><label>胜率</label><b>' + st.winRate + '%</b></div>' +
    '<div class="autosim-stat"><label>总盈亏</label><b class="' + cls(st.totalPnl) + '">' + fmtUsd(st.totalPnl) + '</b></div>' +
    '<div class="autosim-stat"><label>盈亏比</label><b>' + (st.profitFactor == null ? '无亏损' : st.profitFactor) + '</b></div>' +
    '<div class="autosim-stat"><label>最大回撤</label><b>' + st.maxDrawdownPct + '%</b></div>' +
    '<div class="autosim-stat"><label>模拟权益</label><b>' + fmtUsd(st.equity) + '</b></div>' +
    '<div class="autosim-stat"><label>当前持仓</label><b>' + pos.length + '</b></div></div>' +
    '<div class="kv">' + f('强度阈值（50~99）', 'asThreshold', cfg.threshold, '1') +
    f('单笔模拟金额 $', 'asAmount', cfg.amountUsd) + f('模拟杠杆 x', 'asLev', cfg.leverage, '1') +
    f('止损 %（保证金口径）', 'asStop', cfg.stopLossPct) + f('止盈 %（保证金口径）', 'asTake', cfg.takeProfitPct) +
    f('最多持仓（1~20）', 'asMaxPos', cfg.maxPositions, '1') +
    '<span>方向</span><select id="asDir"><option value="both">双向</option><option value="做多">只做多</option>' +
    '<option value="做空">只做空</option></select></div>' +
    '<div class="btn-row"><button class="btn sm" id="btnAsToggle">' + (cfg.enabled ? '关闭自动模拟' : '开启自动模拟') + '</button>' +
    '<button class="btn ghost sm" id="btnAsSave">保存参数</button>' +
    '<button class="btn ghost sm" id="btnAsCloseAll">模拟全平</button>' +
    '<button class="btn sm" id="btnAsShare">一键反馈给 Amani</button>' +
    '<button class="btn ghost sm" id="btnAsCopy">复制反馈</button>' +
    '<button class="btn ghost sm" id="btnAsExport">导出日志</button>' +
    '<button class="btn ghost sm" id="btnAsClear">清空日志</button></div>' +
    (pos.length ? '<p class="small" style="margin-top:9px"><b>持仓：</b>' + pos.map(function (x) {
      return esc(x.symbol) + ' ' + esc(x.direction) + ' 强度' + esc(x.strength) + ' @ ' + fmtPrice(x.entry); }).join(' · ') + '</p>' : '') +
    '<div class="autosim-log" style="margin-top:9px">' + (tr.slice(-30).reverse().map(function (x) {
      return '<div class="' + (x.pnl > 0 ? 'win' : 'lose') + '">' + dateTimeStr(x.closeAt) + ' ' + esc(x.symbol) +
        ' ' + esc(x.direction) + ' 强度' + esc(x.strength) + ' 入' + fmtPrice(x.entry) + ' 出' + fmtPrice(x.exit) +
        ' 盈亏 ' + fmtUsd(x.pnl) + ' · ' + esc(x.reason) + '</div>'; }).join('') ||
      '<span class="muted">暂无模拟交易记录，开启后按强度信号自动模拟。</span>') + '</div></div>';
}
function autoSimFeedback() {
  return autoSim.markdown({ device: (isMobile() ? '安卓' : 'PC') + ' · ' + window.innerWidth + 'x' + window.innerHeight,
    exportedAt: Date.now() });
}
function bindAutoSimCard() {
  if (!$('btnAsToggle')) return;
  $('asDir').value = autoSim.config().direction;
  function readCfg() {
    /* 与引擎 setConfig 钳制一致：threshold 50~99、maxPositions 1~20；超限钳制并提示。
       金额/杠杆须为正数，止损/止盈（保证金口径）不得为负，非法输入拒绝保存不静默改默认。 */
    var raw = { threshold: num($('asThreshold').value), amountUsd: num($('asAmount').value),
      leverage: num($('asLev').value), stopLossPct: num($('asStop').value),
      takeProfitPct: num($('asTake').value), maxPositions: num($('asMaxPos').value) };
    if (raw.threshold == null || raw.amountUsd == null || raw.leverage == null ||
        raw.stopLossPct == null || raw.takeProfitPct == null || raw.maxPositions == null) {
      toast('保存失败：自动模拟参数有空值或非数字，未保存'); return null;
    }
    if (!(raw.amountUsd > 0) || !(raw.leverage > 0) || raw.stopLossPct < 0 || raw.takeProfitPct < 0) {
      toast('保存失败：单笔金额/杠杆须大于 0，止损/止盈（保证金口径）不得为负，未保存'); return null;
    }
    var cfg = { threshold: Math.max(50, Math.min(99, raw.threshold)),
      amountUsd: raw.amountUsd, leverage: raw.leverage,
      stopLossPct: raw.stopLossPct, takeProfitPct: raw.takeProfitPct,
      maxPositions: Math.max(1, Math.min(20, Math.floor(raw.maxPositions))),
      direction: $('asDir').value };
    var clamped = [];
    if (cfg.threshold !== raw.threshold) clamped.push('强度阈值钳制到 ' + cfg.threshold + '（50~99）');
    if (cfg.maxPositions !== raw.maxPositions) clamped.push('最多持仓钳制到 ' + cfg.maxPositions + '（1~20）');
    if (clamped.length) toast('参数超限已钳制：' + clamped.join('；'));
    return cfg;
  }
  onEl('btnAsSave', function () { var c = readCfg(); if (!c) return;
    autoSim.setConfig(c); toast('自动模拟参数已保存（止损/止盈为保证金口径）'); renderPaper(); });
  if ($('btnAsToggle')) $('btnAsToggle').onclick = function () {
    var cfg = readCfg(); if (!cfg) return;
    cfg.enabled = !autoSim.config().enabled;
    autoSim.setConfig(cfg);
    try { if (cfg.enabled) localStorage.removeItem('chainradar.autoSim.manualOff');
      else localStorage.setItem('chainradar.autoSim.manualOff', '1'); } catch (e) {}
    toast(cfg.enabled ? '自动模拟已开启（纯模拟，不碰真实资金），已自动加入跟单队列（模拟）' : '自动模拟已关闭');
    if (cfg.enabled) { try { var cm = copyMod(); if (cm && cm.auto && cm.auto.start) cm.auto.start({ mode: 'paper' }); } catch (e) {} autoSimTick(); }
    renderPaper();
  };
  onEl('btnAsCloseAll', function () { autoSim.closeAll(state.tickerList); toast('模拟持仓已全平'); renderPaper(); });
  if ($('btnAsShare')) $('btnAsShare').onclick = function () {
    shareToAmani('链上雷达自动模拟胜率反馈（请优化下一版）', autoSimFeedback()); };
  onEl('btnAsCopy', function () { copyText(autoSimFeedback()); });
  onEl('btnAsExport', function () { downloadText('链上雷达-自动模拟日志胜率-v3.62.md', autoSimFeedback()); });
  if ($('btnAsClear')) $('btnAsClear').onclick = function () {
    if (window.confirm('清空自动模拟日志与胜率？')) { autoSim.clear(); renderPaper(); toast('已清空'); } };
}
function autoSimStopCheck() {
  if (!state.tickerList.length || !autoSim.positions().length) return;
  var events = autoSim.checkStops(state.tickerList, Date.now());
  events.forEach(function (e) { toast('自动模拟平仓 ' + e.trade.symbol + ' 盈亏 ' + fmtUsd(e.trade.pnl) + '（' + e.trade.reason + '）'); });
  if (events.length && state.bottomTab === 'paper') renderPaper();
}
/* v3.51 打开软件自动执行自动模拟：默认自动开启（纯模拟，不碰真实资金），
   只有手动关过才不自动开；开后立刻跑一轮并加入模拟跟单队列。 */
function autoStartAutoSim() {
  try {
    if (localStorage.getItem('chainradar.autoSim.manualOff') === '1') return;
    if (!autoSim.config().enabled) {
      var cfg = autoSim.config(); cfg.enabled = true; autoSim.setConfig(cfg);
      toast('自动模拟已自动开启（纯模拟，不碰真实资金）');
    }
    try { var cm = copyMod(); if (cm && cm.auto && cm.auto.start) cm.auto.start({ mode: 'paper' }); } catch (e) {}
    autoSimTick();
  } catch (e) {}
}
window.autoStartAutoSim = autoStartAutoSim;
function autoSimTick() {
  autoSimStopCheck(); /* 进单前先结算过期/超止损持仓 */
  if (!autoSim.config().enabled || !state.tickerList.length) return;
  var huntUnknownN = 0;
  var simList = state.tickerList.filter(function (t) {
    var hz2 = huntFresh(t.symbol);
    if (!hz2) { huntUnknownN++; return true; } /* 未知明示计数，不假装有风控 */
    var sigDir = window.CRAnalysis ? CRAnalysis.scoreDirection(t).direction : null;
    if (sigDir !== '做多' && sigDir !== '做空') return true;
    var comp = hz2.comp;
    /* v3.62 方向感知拦截：综合反向才拦；同向但证据<55拦；
       同侧区太近未确认拦，已扫确认豁免（确认正是入场时机）。 */
    if (comp && comp.dir !== '弃权' && comp.dir !== sigDir) return false;
    if (comp && comp.dir === sigDir && comp.score < 55) return false;
    var sideZone = sigDir === '做多' ? hz2.lower : hz2.upper;
    if (sideZone && sideZone.tooClose && !sideZone.confirm && !sideZone.broke) {
      if (!autoSimTick._huntLog) autoSimTick._huntLog = {};
      if (Date.now() - (autoSimTick._huntLog[t.symbol] || 0) > 1800000) {
        autoSimTick._huntLog[t.symbol] = Date.now();
        try { pushAlert('[自动模拟弃权] ' + t.symbol + ' ' + sigDir + '同侧' + sideZone.name +
          '太近（带边' + sideZone.distPct.toFixed(2) + '%）未扫完，本轮不进单', t.symbol); } catch (e) {}
      }
      return false;
    }
    return true;
  });
  autoSimTick._huntUnknown = huntUnknownN;
  var events = autoSim.tick(simList, Date.now(), { regime: marketRegime().key });
  events.forEach(function (e) {
    if (e.type === 'open') toast('自动模拟开仓 ' + e.position.symbol + ' ' + e.position.direction + ' 强度' + e.position.strength);
    else if (e.type === 'close') toast('自动模拟平仓 ' + e.trade.symbol + ' 盈亏 ' + fmtUsd(e.trade.pnl) + '（' + e.trade.reason + '）');
    /* v3.27 shadow 事件只记录对照、不弹窗不下单 */
  });
  if (events.length && state.bottomTab === 'paper') renderPaper();
}


function renderPaper() {
  var m = copyMod(), st = copyState();
  var paper = (st && st.paper) || {};
  var running = !!paper.running;
  var dash = null;
  try { if (m && m.paper && m.paper.getDashboard) dash = m.paper.getDashboard(); } catch (e) {}
  dash = dash || {};
  $('bp-paper').innerHTML = '<div class="pane-grid">' + autoSimCardHtml() + '<div class="pane-card"><h3>模拟跟单（纸面交易）' + helpBtn('paper') +
    '<span class="tag ' + (running ? 'on' : 'off') + '">' + (running ? '运行中' : '未启动') + '</span></h3>' +
    '<p class="muted small">按聪明钱信号记模拟单、跟踪盈亏，不下单、不碰私钥、不托管资金。' +
    '信号已接线：开启后 10 分钟内的巨鲸标记/关注地址新信号自动进单，实时价格喂给引擎监控止损/熔断；' +
    '没有新信号时不会进单。先用模拟验证信号，再考虑真实资金。</p>' +
    '<div class="btn-row"><button class="btn" id="btnPaperStart" ' + (!m ? 'disabled' : '') + '>开始模拟</button>' +
    '<button class="btn ghost" id="btnPaperStop" ' + (!m ? 'disabled' : '') + '>停止模拟</button></div>' +
    (!m ? '<p class="na" style="margin-top:8px">跟单模块暂不可用</p>' : '') + '</div>' +
    '<div class="pane-card"><h3>模拟账户（引擎真实状态）</h3><div class="kv num">' +
    '<span>模拟权益</span><b>' + fmtUsd(num(dash.equity)) + '</b>' +
    '<span>可用现金</span><b>' + fmtUsd(num(dash.cash)) + '</b>' +
    '<span>累计盈亏</span><b class="' + cls(num(dash.totalPnl)) + '">' + fmtUsd(num(dash.totalPnl)) + '</b>' +
    '<span>当日盈亏</span><b class="' + cls(num(paper.dailyPnl)) + '">' + fmtUsd(num(paper.dailyPnl)) + '</b>' +
    '<span>持仓数</span><b>' + (dash.openCount == null ? (dash.positions || []).length : dash.openCount) + '</b></div></div></div>';
  bindAutoSimCard();
  if ($('btnPaperStart')) $('btnPaperStart').onclick = async function () {
    var r = await safe(function () { return m.paper.start(); }, null);
    if (!r || r.ok === false) { toast('模拟跟单开启失败：' + ((r && (r.reason || r.error)) || '模块暂不可用')); return; }
    copyPushPrices(currentPriceMap(), true);
    var fed = feedCopySignals(state.markers);
    toast('模拟跟单已开始，等待聪明钱新信号' + (fed ? '（已喂入 ' + fed + ' 条新鲜信号）' : ''));
    refreshCopyUI(); };
  if ($('btnPaperStop')) $('btnPaperStop').onclick = async function () {
    var r = await safe(function () { return m.paper.stop(); }, null);
    if (!r || r.ok === false) { toast('模拟跟单停止失败：' + ((r && (r.reason || r.error)) || '模块暂不可用')); return; }
    toast('模拟跟单已停止进单（已有模拟持仓保留，止损监控继续）'); refreshCopyUI(); };
}
function renderAuto() {
  var m = copyMod(), st = copyState();
  var auto = (st && st.auto) || {};
  var risk = auto.risk || auto.riskConfig || {};
  var running = !!auto.enabled;
  var breakerObj = (auto.breaker && typeof auto.breaker === 'object') ? auto.breaker : {};
  var halted = !!(auto.halted || auto.breakerTripped || auto.circuitBreaker || breakerObj.halted || breakerObj.tripped);
  var haltReason = auto.haltReason || breakerObj.reason || breakerObj.haltReason || '';
  var dailyPnl = num(auto.dailyPnl) != null ? num(auto.dailyPnl) : num(auto.daily && auto.daily.pnl);
  var unreal = num(auto.unrealizedPnl);
  var equity = num(pick(auto, ['equity', 'equityUsd', 'accountEquity', 'accountEquityUsd',
    'totalEquity', 'netEquity', 'equityBaseUsd', 'balance', 'accountValue']));
  var autoPositions = auto.positions || auto.openPositions || [];
  var conn = connStatus();
  /* 运行中下拉必须与引擎对齐；未运行时保留用户上次选择 */
  var engineTestnet = auto.testnet != null ? !!auto.testnet : !!conn.testnet;
  var selMode = running ? (auto.mode === 'real' ? (engineTestnet ? 'testnet' : 'live') : 'paper') : acUiMode;
  if (running) acUiMode = selMode;
  function field(label, id, val, step) { return '<span>' + label + '</span><input id="' + id +
    '" type="number" step="' + (step || 'any') + '" value="' + (val == null ? '' : esc(val)) + '">'; }
  $('bp-auto').innerHTML = '<div class="risk-note"><b>自动跟单可能快速亏损，不保证盈利。</b>' +
    '默认关闭、默认模拟；真实模式前务必先跑模拟与测试网。API 只开交易权限、关闭提币权限。风控参数全部可调，一键全停随时可用。</div>' +
    '<div class="pane-grid">' + connCardHtml() + '<div class="pane-card"><h3>自动跟单' + helpBtn('auto') +
    '<span class="tag ' + (running ? 'on' : 'off') + '">' + (running
      ? '运行中（' + copyUiModeLabel(selMode) + '）' : halted ? '已熔断/全停' : '已关闭') + '</span></h3>' +
    '<p class="muted small">模式映射：模拟=引擎 sim；测试网=引擎 real + 测试网账户（真实下单通道、测试网资金，不是模拟）；' +
    '真实=引擎 real + 主网账户。信号已接线：开启后 10 分钟内的聪明钱新信号自动喂给引擎，实时价格监控止损/熔断。' +
    '止损保护：Binance 真实单下交易所保护单；<b>Hyperliquid 无交易所止损、仅本地监控</b>（App 关闭/断网时不触发），请勿重仓依赖。</p>' +
    '<div class="kv"><span>模式</span><select id="acMode">' +
    '<option value="paper"' + (selMode === 'paper' ? ' selected' : '') + '>模拟（纸面）</option>' +
    '<option value="testnet"' + (selMode === 'testnet' ? ' selected' : '') + '>测试网（真实通道·测试网账户）</option>' +
    '<option value="live"' + (selMode === 'live' ? ' selected' : '') + '>真实（主网，自担风险）</option></select>' +
    field('单笔最大金额 USD（保证金）', 'acMaxOrder', risk.maxOrderUsd) +
    field('最大杠杆 x（1~20，超限引擎钳制）', 'acMaxLev', risk.maxLeverage, '1') +
    field('最多同时持仓', 'acMaxPos', risk.maxPositions, '1') +
    field('单日亏损熔断 USD（0=关）', 'acDailyLoss', risk.dailyLossLimit) +
    field('止损 %（价格变动口径，0=关）', 'acStop', risk.stopLossPct) +
    field('信号金额门槛 USD', 'acMinSignal', risk.minSignalUsd) +
    field('胜率门槛 %（0~100）', 'acMinWin', risk.minWinRate) + '</div>' +
    '<div id="acConfirmBox" ' + (selMode === 'paper' ? 'hidden' : '') + '>' +
    '<input id="acConfirmText" type="text" autocomplete="off" placeholder="输入确认词（不在界面显示，见使用说明）" style="width:100%;margin-top:8px">' +
    '<p class="muted small">测试网/真实开启需输入确认词并已保存解锁对应账户密钥；确认词不在界面显示。</p></div>' +
    '<label class="check-line"><input type="checkbox" id="acRiskAck"><span>我已理解自动跟单可能快速亏损、盈亏自担</span></label>' +
    '<div class="btn-row"><button class="btn ghost" id="btnAcSave" ' + (!m ? 'disabled' : '') + '>保存风控</button>' +
    '<button class="btn" id="btnAcStart" ' + (!m ? 'disabled' : '') + '>开启自动跟单</button>' +
    '<button class="btn ghost" id="btnAcStop" ' + (!m ? 'disabled' : '') + '>关闭</button>' +
    '<button class="btn danger" id="btnAcKill">一键全停</button></div>' +
    (!m ? '<p class="na" style="margin-top:8px">跟单模块暂不可用，参数仅供预览</p>' : '') +
    '</div><div class="pane-card"><h3>运行状态（引擎真实状态）</h3><div class="kv num">' +
    '<span>引擎模式</span><b>' + esc(auto.mode || '--') + (auto.mode === 'real' ? (engineTestnet ? '（测试网）' : '（主网）') : '') + '</b>' +
    '<span>引擎状态</span><b>' + esc(auto.state || '--') + '</b>' +
    '<span>当日盈亏（已实现）</span><b class="' + cls(dailyPnl) + '">' + fmtUsd(dailyPnl) + '</b>' +
    '<span>浮动盈亏</span><b class="' + cls(unreal) + '">' + fmtUsd(unreal) + '</b>' +
    '<span>权益</span><b>' + (equity == null ? '--（引擎未提供）' : fmtUsd(equity)) + '</b>' +
    '<span>熔断状态</span><b>' + (halted ? '已熔断' + (haltReason ? '：' + esc(haltReason) : '') : '正常') + '</b>' +
    '<span>持仓数</span><b>' + autoPositions.length + '</b>' +
    '<span>风控</span><b>单笔≤' + fmtUsd(num(risk.maxOrderUsd)) + ' · 杠杆≤' + (risk.maxLeverage == null ? '--' : esc(risk.maxLeverage) + 'x') +
    ' · 持仓≤' + (risk.maxPositions == null ? '--' : esc(risk.maxPositions)) +
    ' · 熔断 ' + fmtUsd(num(risk.dailyLossLimit)) + ' · 止损 ' + (risk.stopLossPct == null ? '--' : esc(risk.stopLossPct) + '%（价格口径）') + '</b>' +
    '</div></div></div>';
  function readCfg() {
    var raw = { maxOrderUsd: num($('acMaxOrder').value), maxLeverage: num($('acMaxLev').value),
      maxPositions: num($('acMaxPos').value), dailyLossLimit: num($('acDailyLoss').value),
      stopLossPct: num($('acStop').value), minSignalUsd: num($('acMinSignal').value),
      minWinRate: num($('acMinWin').value) };
    var keys = Object.keys(raw);
    for (var i = 0; i < keys.length; i++) {
      if (raw[keys[i]] == null) { toast('保存失败：风控参数「' + keys[i] + '」为空或不是数字，未保存'); return null; }
    }
    var cfg = { maxOrderUsd: Math.max(1, raw.maxOrderUsd),
      maxLeverage: Math.max(1, Math.min(125, raw.maxLeverage)),
      maxPositions: Math.max(1, Math.floor(raw.maxPositions)),
      dailyLossLimit: Math.max(0, raw.dailyLossLimit),
      stopLossPct: Math.max(0, Math.min(100, raw.stopLossPct)),
      minSignalUsd: Math.max(0, raw.minSignalUsd),
      minWinRate: Math.max(0, Math.min(100, raw.minWinRate)) };
    var clamped = keys.filter(function (k) { return cfg[k] !== raw[k]; });
    if (clamped.length) toast('参数超限已钳制：' + clamped.join('、') + '（按引擎范围）');
    return cfg;
  }
  function applyConfigure(sel, cfg) {
    var mapped = copyModeFromUi(sel);
    /* 直接传界面模式 paper/testnet/live，引擎 normalizeMode 映射 sim/real 并设 testnet 标志 */
    var r = m.auto.configure({ mode: sel, risk: cfg });
    if (r && r.ok === false) throw new Error(r.reason || r.error || '引擎拒绝保存');
    if (r && r.modeIgnored) throw new Error(r.warning || '运行中模式切换被忽略，未保存模式');
    var st2 = copyState(), auto2 = (st2 && st2.auto) || {};
    if (auto2.mode !== mapped) throw new Error('引擎模式未对齐（期望 ' + mapped + '，实际 ' + (auto2.mode || '未知') + '）');
    if (auto2.testnet != null && !!auto2.testnet !== (sel === 'testnet'))
      throw new Error('引擎测试网标志未对齐（期望 ' + (sel === 'testnet') + '，实际 ' + !!auto2.testnet + '）');
    return mapped;
  }
  if ($('acMode')) $('acMode').onchange = function () {
    acUiMode = $('acMode').value; save('chainradar.acMode.v1', acUiMode);
    if ($('acConfirmBox')) $('acConfirmBox').hidden = acUiMode === 'paper';
  };
  if ($('btnAcSave')) $('btnAcSave').onclick = function () {
    if (!m) { toast('保存失败：跟单模块暂不可用'); return; }
    var cfg = readCfg(); if (!cfg) return;
    var sel = $('acMode').value, mapped = copyModeFromUi(sel);
    var cur = copyState(), curAuto = (cur && cur.auto) || {};
    var curUiMode = curAuto.mode === 'real'
      ? ((curAuto.testnet != null ? !!curAuto.testnet : !!connStatus().testnet) ? 'testnet' : 'live') : 'paper';
    if (curAuto.enabled && sel !== curUiMode) {
      /* 运行中改模式（含测试网<->主网）明确拒绝，绝不静默停掉正在跑的跟单 */
      toast('保存失败：自动跟单运行中（' + copyUiModeLabel(curUiMode) + '），下拉模式与引擎不一致，未保存、未停机；请先关闭跟单再切换模式');
      renderAuto(); return;
    }
    try {
      applyConfigure(sel, cfg);
      toast('风控参数已保存（模式：' + copyUiModeLabel(sel) + '）');
    } catch (e) { toast('保存失败：' + (e && e.message ? e.message : e) + '，请检查后重试'); }
    refreshCopyUI();
  };
  if ($('btnAcStart')) $('btnAcStart').onclick = async function () {
    if (!m) { toast('开启失败：跟单模块暂不可用'); return; }
    if (!$('acRiskAck').checked) { toast('请先勾选风险确认'); return; }
    var cfg = readCfg(); if (!cfg) return;
    var sel = $('acMode').value, mapped = copyModeFromUi(sel);
    var cur = copyState();
    if (cur && cur.auto && cur.auto.enabled) { toast('自动跟单已在运行（' + copyUiModeLabel(selMode) + '）'); return; }
    var confirmText = '';
    if (mapped === 'real') {
      var cred = (m.credentials && m.credentials.status()) || {};
      var connNow = connStatus();
      var isTestnet = connNow.testnet != null ? !!connNow.testnet : (cred.testnet == null ? null : !!cred.testnet);
      if (sel === 'testnet' && isTestnet !== true) {
        toast('开启失败：选了测试网，但已保存密钥不是测试网账户。请在上方连接卡勾选「使用测试网」保存并解锁后再开启，未开启'); return;
      }
      if (sel === 'live' && isTestnet === true) {
        toast('开启失败：选了真实（主网），但已保存密钥是测试网账户。请改选测试网，或保存主网密钥后再开启，未开启'); return;
      }
      confirmText = $('acConfirmText') ? $('acConfirmText').value.trim() : '';
      if (!confirmText) { toast('开启失败：请输入确认词（不在界面显示，见使用说明）'); return; }
    }
    try { applyConfigure(sel, cfg); }
    catch (e) { toast('开启失败：' + (e && e.message ? e.message : e)); return; }
    var r = await safe(function () {
      return m.auto.start(mapped === 'real'
        ? { mode: sel, confirmed: true, confirmText: confirmText, testnet: sel === 'testnet' }
        : { mode: sel });
    }, null);
    if ($('acConfirmText')) $('acConfirmText').value = '';
    if (!r || r.ok === false) {
      toast('开启失败：' + (!r ? '模块暂不可用'
        : r.needsConfirmation || r.needConfirm ? '确认词不正确，未开启'
        : r.needsCredential ? '请先保存并解锁 API 密钥，未开启'
        : (r.reason || r.error || '引擎拒绝开启')));
      refreshCopyUI(); return;
    }
    copyPushPrices(currentPriceMap(), true);
    var fed = feedCopySignals(state.markers);
    toast('自动跟单已开启（' + copyUiModeLabel(sel) + '），等待聪明钱新信号' +
      (fed ? '（已喂入 ' + fed + ' 条新鲜信号）' : ''));
    refreshCopyUI();
  };
  if ($('btnAcStop')) $('btnAcStop').onclick = async function () {
    var r = await safe(function () { return m.auto.stop(); }, null);
    if (!r || r.ok === false) { toast('关闭失败：' + ((r && (r.reason || r.error)) || '模块暂不可用')); return; }
    toast('自动跟单已关闭进单（已有持仓保留，止损/熔断监控继续）'); refreshCopyUI(); };
  onEl('btnAcKill', killAll);
  bindConnCard();
}

async function killAll() {
  try { if (v329.sim) { var _pm={}; state.tickerList.forEach(function(t){_pm[t.symbol]=t.price;}); v329.sim.stopAll(_pm, Date.now()); v329Persist(); } } catch (e) {}
  otKill();
  var m = copyMod();
  if (m && m.auto && m.auto.killAll) await safe(function () { return m.auto.killAll(); });
  else if (m) { if (m.auto && m.auto.stop) await safe(function () { return m.auto.stop(); });
    if (m.paper && m.paper.stop) await safe(function () { return m.paper.stop(); }); }
  pushAlert('已执行一键全停：模拟、自动跟单与下单工具均已停止');
  toast('已一键全停（跟单 + 下单工具）');
  refreshCopyUI();
}

function renderRisk() {
  var st = copyState(), pos = positionsOf(st);
  var auto = (st && st.auto) || {}, risk = auto.risk || {};
  var rd = (st && st.riskDashboard) || {};
  var exposure = num(rd.totalExposureUsd);
  var equity = num(rd.equityBaseUsd);
  var lev = num(rd.effectiveLeverage);
  var liqDist = rd.nearestLiquidation ? num(rd.nearestLiquidation.distancePct) : null;
  var dayPnl = num(auto.dailyPnl), unreal = num(auto.unrealizedPnl);
  var effPnl = dayPnl == null ? null : dayPnl + (unreal || 0);
  var limit = num(risk.dailyLossLimit);
  var breaker = (rd.daily && rd.daily.breaker) || {};
  var used = num(breaker.usedPct);
  if (used == null) used = effPnl != null && effPnl < 0 && limit ? Math.min(100, -effPnl / limit * 100) : 0;
  var tripped = !!(auto.halted || auto.breakerTripped || auto.circuitBreaker || breaker.halted);
  function gauge(label, val, sub, pct, kind) { return '<div class="gauge"><label>' + label + '</label><b class="num">' + val +
    '</b><small>' + sub + '</small>' + (pct == null ? '' : '<div class="bar"><i class="' + (kind || '') +
    '" style="width:' + Math.max(0, Math.min(100, pct)) + '%"></i></div>') + '</div>'; }
  $('bp-risk').innerHTML = !st ? naBox('风险仪表盘（跟单模块）') :
    '<h3 style="font-size:14px;margin-bottom:9px">风险仪表盘' + helpBtn('riskdash') + helpBtn('liquidation') + '</h3><div class="gauge-grid">' +
    gauge('总敞口', fmtUsd(exposure), equity ? '权益基数 ' + fmtUsd(equity) + '（模拟权益+自动保证金）' : '权益基数暂不可用',
      exposure != null && equity ? exposure / equity * 33 : null, lev > 3 ? 'bad' : lev > 1.5 ? 'warn' : 'good') +
    gauge('有效杠杆', lev == null ? '--' : lev.toFixed(2) + 'x', '敞口 / 权益基数', lev == null ? null : lev * 20,
      lev > 3 ? 'bad' : lev > 1.5 ? 'warn' : 'good') +
    gauge('强平距离（最近）', liqDist == null ? '--' : liqDist.toFixed(1) + '%',
      liqDist == null ? '无持仓或数据暂不可用' : liqDist < 10 ? '危险：接近强平' : '安全边际',
      liqDist, liqDist != null && liqDist < 10 ? 'bad' : liqDist != null && liqDist < 25 ? 'warn' : 'good') +
    gauge('自动跟单当日盈亏', fmtUsd(effPnl), '已实现 ' + fmtUsd(dayPnl) + ' + 浮动 ' + fmtUsd(unreal) +
      (limit ? ' · 熔断线 -' + fmtUsd(limit) : ' · 未设熔断线'), used, used > 80 ? 'bad' : used > 50 ? 'warn' : 'good') +
    gauge('熔断状态', tripped ? '已熔断' : '正常',
      tripped ? '已停止新开仓' + (auto.haltReason ? '：' + esc(auto.haltReason) : '，需手动恢复') : '触及单日亏损线自动停', null) +
    gauge('持仓数', String(pos.length), '自动 ' + (auto.positions || []).length + ' · 全部来源合计 ' + pos.length, null) +
    '</div><div class="btn-row"><button class="btn danger" id="btnKillRisk">一键全停</button></div>';
  onEl('btnKillRisk', killAll);
}

async function renderReview() {
  var el = $('bp-review');
  var ext = intel() && intel().getReview ? await safe(function () { return intel().getReview(); }, null) : null;
  var st = copyState();
  var stats = ext || (st && pick(st, ['review', 'stats', 'performance']));
  if (!stats) { el.innerHTML = '<div class="pane-card"><h3>信号复盘命中率</h3>' +
    '<p class="muted small">复盘数据暂不可用：模拟跟单运行并积累信号后，这里显示命中率、平均盈亏比与最大回撤。' +
    '命中率是历史统计，不代表未来表现。</p><div class="btn-row">' +
    '<button class="btn sm" id="btnGoPaper">去开模拟跟单积累样本</button></div></div>';
    if ($('btnGoPaper')) $('btnGoPaper').onclick = function () { setBottomTab('paper'); }; return; }
  var hit = num(pick(stats, ['hitRate', 'winRate', 'accuracy']));
  if (hit != null && hit <= 1) hit *= 100;
  function gauge(label, val, sub) { return '<div class="gauge"><label>' + label + '</label><b class="num">' + val +
    '</b><small>' + sub + '</small></div>'; }
  el.innerHTML = '<div class="hit-grid">' +
    gauge('信号命中率', hit == null ? '--' : hit.toFixed(1) + '%', '样本 ' + (num(pick(stats, ['samples', 'count', 'total'])) || '--') + ' 次') +
    gauge('平均盈亏比', num(pick(stats, ['profitFactor', 'payoffRatio'])) == null ? '--' : num(pick(stats, ['profitFactor', 'payoffRatio'])).toFixed(2), '总盈利 / 总亏损') +
    gauge('最大回撤', fmtPct(num(pick(stats, ['maxDrawdownPct', 'maxDrawdown'])), 1), '历史最差阶段') +
    gauge('累计盈亏', fmtUsd(num(pick(stats, ['totalPnl', 'pnl']))), '模拟/跟单合计') +
    '</div><p class="muted small" style="margin-top:10px">复盘为历史统计，样本越小越不可靠；不代表未来收益，非投资建议。</p>';
}

function renderLogs() {
  var m = copyMod();
  var render = function (arr) {
    if (!$('bp-logs')) return;
    $('bp-logs').innerHTML = arr && arr.length ? arr.slice(0, 120).map(function (l) {
      var o = typeof l === 'string' ? { text: l } : (l || {});
      var lvl = String(pick(o, ['level', 'type']) || 'info').toLowerCase();
      /* 日志时间字段兼容 t 与 time（及 timestamp/ts），秒级自动转毫秒 */
      var lt = num(pick(o, ['t', 'time', 'timestamp', 'ts']));
      if (lt != null && lt < 1e12) lt *= 1000;
      return '<div class="log-item"><span class="l-time num">' + (lt == null ? '--' : dateTimeStr(lt)) +
        '</span><span class="l-lvl ' + (/err|fail|halt|reject/.test(lvl) ? 'err' : /ok|success|open|enable/.test(lvl) ? 'ok' : '') + '">' +
        esc(lvl.toUpperCase()) + '</span><span>' + esc(pick(o, ['msg', 'text', 'message']) || '') + '</span></div>';
    }).join('') : emptyBox('暂无日志，跟单与风控事件会记录在这里');
  };
  if (m && m.getLogs) safe(function () { return m.getLogs(120); }, []).then(render);
  else render([]);
}

/* ═══ v3.1 AI 自动分析：Bug 总结 / 加密货币优化总结 ═══
   一键分享为主入口：总结后点「一键分享给 Amani」，选 Muse/微信等发出去，
   Amani 收到后优化下一版本。App 本身不能在后台直接联系 Amani 或自动触发打包，
   需要用户点一次发送；复制/导出为备用。导出前自动脱敏。 */
var analysisTab = 'bug'; /* bug | opt */
var lastOptimization = null;
var analysisAiNote = '';
function analysisMeta() {
  var ua = (navigator.userAgent || '').slice(0, 140);
  var dev = /Android/i.test(ua) ? '安卓' : /Windows/i.test(ua) ? 'Windows PC' : '浏览器';
  return { version: APP_VERSION, device: dev + ' · ' + window.innerWidth + 'x' + window.innerHeight + ' · ' + ua,
    exportedAt: Date.now(), range: '本地记录全部（Bug 去重后最多保留 200 类）' };
}
function currentOptimization() {
  var m = copyMod(), paper = null;
  try { if (m && m.paper && m.paper.getDashboard) paper = m.paper.getDashboard(); } catch (e) {}
  var d = state.deriv || {}, sc = signalScores();
  var liq = pick(d, ['liquidationHeatmap', 'liqHeatmap', 'liquidations']);
  lastOptimization = window.CRAnalysis.buildOptimization({
    symbol: state.symbol, regime: marketRegime(), factors: signalFactors(),
    consensus: state.consensus, signalScore: signalScoreValue(),
    credibility: sc.cred, risk: sc.risk,
    /* funding 保持 HL 每小时原始小数（兼容 analysis 旧字段）；统一口径另给 pct8h/年化 */
    funding: num(d.funding),
    fundingPct8h: (function () { var f2 = fundingInfo(d, state.tickers[state.symbol] || {}); return f2 ? f2.pct8h : null; })(),
    fundingAnnualizedPct: (function () { var f3 = fundingInfo(d, state.tickers[state.symbol] || {}); return f3 ? f3.annualPct : null; })(),
    liquidation: Array.isArray(liq) && liq.length ? liq : null,
    anomalies: detectAnomalies(), tickers: state.tickerList,
    paper: paper, largeUsd: settings.anomalyLargeUsd || 800000, whaleFlow: null });
  return lastOptimization;
}
function bugReportText() { return window.CRAnalysis.bugMarkdown(window.CRAnalysis.store, analysisMeta()); }
/* v3.21 出错直接反馈修复：自动捕获已记录，生成脱敏反馈包一键三通道提交。
   没有服务器不能后台自动发给 Amani；提交到 GitHub Issue 后，Amani 每日自查时查 Issues 修复更新。 */
function feedbackPackage(note) {
  var meta = analysisMeta(); meta.symbol = state.symbol; meta.period = state.period; meta.note = note || '';
  return window.CRFeedback.buildPackage(window.CRAnalysis.store.summarize(), meta);
}
function feedbackIssue() {
  var pkg = feedbackPackage();
  var url = window.CRFeedback.issueUrl(pkg);
  try { window.open(url, '_blank'); } catch (e) { location.href = url; }
  toast('已打开 GitHub 反馈页，标题正文已填好，点 Submit 提交即可，Amani 每日自查会看并修复');
}
function feedbackCopyTg() {
  copyText(feedbackPackage().text, '反馈已复制，粘贴发到飞机群即可');
  try { window.open(window.CRFeedback.TG_GROUP, '_blank'); } catch (e) {}
}
function feedbackShare() { shareToAmani(feedbackPackage().title, feedbackPackage().text); }
function feedbackBarHTML() {
  return '<div class="ana-share"><button class="btn ana-share-main" id="btnFbIssue">出错一键反馈修复</button>' +
    '<button class="btn ghost sm" id="btnFbTg">复制发飞机群</button>' +
    '<button class="btn ghost sm" id="btnFbShare">分享反馈</button>' +
    '<span class="muted small">出错会自动记录并生成脱敏反馈包（版本/设备/错误摘要）。点「出错一键反馈修复」打开 GitHub 反馈页，标题正文已填好，你点一下提交；没有服务器，App 不能后台自动发给 Amani，Amani 每天自查时会查反馈并修复更新。也可以复制发飞机群或分享。</span></div>';
}
function bindFeedbackBar(scope) {
  onEl('btnFbIssue', feedbackIssue); onEl('btnFbTg', feedbackCopyTg); onEl('btnFbShare', feedbackShare);
}
function showCrashFeedback(msg) {
  var old = document.getElementById('crashFbBar'); if (old) old.remove();
  var bar = document.createElement('div'); bar.id = 'crashFbBar';
  bar.style.cssText = 'position:fixed;left:10px;right:10px;bottom:76px;z-index:9999;background:#7f1d1d;color:#fff;border-radius:12px;padding:10px 12px;font-size:13px;box-shadow:0 8px 30px rgba(0,0,0,.5)';
  bar.innerHTML = '<b>刚才出错了，已自动记录。</b><div style="opacity:.85;margin:3px 0 8px;word-break:break-all">' + esc(msg) + '</div>' +
    '<button id="crashFbGo" style="background:#fff;color:#7f1d1d;border:0;border-radius:8px;padding:7px 14px;font-weight:700">一键反馈修复</button> ' +
    '<button id="crashFbClose" style="background:transparent;color:#fff;border:1px solid rgba(255,255,255,.6);border-radius:8px;padding:7px 12px">先不管</button>';
  document.body.appendChild(bar);
  document.getElementById('crashFbGo').onclick = function () { bar.remove(); feedbackIssue(); };
  document.getElementById('crashFbClose').onclick = function () { bar.remove(); };
  setTimeout(function () { if (bar.parentNode) bar.remove(); }, 30000);
}
function optReportText() { return window.CRAnalysis.optimizationMarkdown(currentOptimization(), analysisMeta()); }
function copyText(text, okMsg) {
  function done() { toast(okMsg || '已复制，发给 Amani 即可优化下一版本'); }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text); done(); });
  } else { fallbackCopy(text); done(); }
}
function fallbackCopy(text) {
  var ta = document.createElement('textarea');
  ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); } catch (e) {}
  ta.remove();
}
function downloadText(filename, text) {
  var blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
  toast('已导出 ' + filename + '，发给 Amani 即可优化下一版本');
}
/* 一键分享：安卓原生分享面板 > 系统 Web Share > PC 复制+打开邮件 */
function shareToAmani(title, text) {
  if (window.ChainRadarNative && window.ChainRadarNative.shareText) {
    try { window.ChainRadarNative.shareText(title, text);
      toast('在分享面板里选 Muse / 微信发给 Amani，收到后优化下一版'); return; } catch (e) {}
  }
  if (navigator.share) {
    navigator.share({ title: title, text: text }).then(function () {
      toast('已调起分享，发给 Amani 后优化下一版');
    }, function () { /* 用户取消不算错误 */ });
    return;
  }
  copyText(text, '总结已复制：粘贴发给 Amani 即可优化下一版本');
  try {
    var mail = 'mailto:?subject=' + encodeURIComponent(title) + '&body=' +
      encodeURIComponent('总结全文已复制到剪贴板，请在此粘贴后发送给 Amani 优化下一版本。');
    window.open(mail, '_blank');
  } catch (e) {}
}
function renderHealth() {
  var btn = $('btnHealth'); if (!btn || !window.CRAnalysis) return;
  var h = window.CRAnalysis.store.health();
  btn.className = 'health-pill ' + h.level;
  $('healthLabel').textContent = '健康·' + h.label.replace('有严重错误', '严重').replace('有警告', '警告');
  btn.title = 'App 健康状态：' + h.label + '（严重 ' + h.severe + ' 类 / 重要 ' + h.important +
    ' 类），点开看 AI Bug 总结';
}
function openAnalysis(tab) {
  analysisTab = tab || analysisTab;
  if (isMobile()) { setMobileTab('analysis'); }
  setBottomTab('analysis');
  renderAnalysis();
}
function analysisShareBar(kind) {
  return '<div class="ana-share">' +
    '<button class="btn ana-share-main" data-ana-share="' + kind + '">一键分享给 Amani</button>' +
    '<button class="btn ghost sm" data-ana-copy="' + kind + '">复制给 Amani</button>' +
    '<button class="btn ghost sm" data-ana-export="' + kind + '">导出文件</button>' +
    '<span class="muted small">总结后点一键分享，选 Muse / 微信发给 Amani，收到后优化下一版本。' +
    'App 不能在后台直接联系 Amani 或自动打包，需要你点一次发送；复制/导出是备用。导出前自动脱敏，不含密钥/私钥/完整地址。</span></div>';
}

/* ── v3.3 K线优化版块 + 做多/做空时机提醒 ── */
var signalAlerter = window.CRAnalysis && CRAnalysis.createSignalAlerter
  ? CRAnalysis.createSignalAlerter() : null;
function openKlineOpt() {
  if (isMobile()) setMobileTab('klineopt');
  setBottomTab('klineopt');
}
function applyIndicatorPreset(id) {
  var presets = window.CRAnalysis && CRAnalysis.INDICATOR_PRESETS;
  if (!presets || !presets[id]) return;
  state.kopt.preset = id;
  state.indicators = presets[id].indicators.slice();
  persist();
  $$('#indicatorToggles button').forEach(function (b) {
    b.classList.toggle('on', state.indicators.indexOf(b.dataset.ind) >= 0); });
  applyChart(0);
}
function renderKlineOpt() {
  var el = $('bp-klineopt'); if (!el) return;
  var cfg = signalAlerter ? signalAlerter.config() : {};
  var presets = (window.CRAnalysis && CRAnalysis.INDICATOR_PRESETS) || {};
  var marks = state.timingMarkers || [];
  function row(label, ctrl) { return '<div class="kopt-row"><span>' + label + '</span>' + ctrl + '</div>'; }
  el.innerHTML = '<div class="kopt-grid">' +
    '<div class="pane-card"><h3>K线优化 · 图表设置' + helpBtn('kline-opt') + '</h3>' +
    row('周期', '<span class="kopt-periods">' + PERIODS.map(function (p) {
      return '<button data-kopt-period="' + p + '"' + (p === state.period ? ' class="on"' : '') + '>' + p + '</button>';
    }).join('') + '</span>') +
    row('指标组合预设', '<span class="kopt-presets">' + Object.keys(presets).map(function (id) {
      return '<button data-kopt-preset="' + id + '"' + (id === state.kopt.preset ? ' class="on"' : '') + '>' +
        esc(presets[id].label) + '</button>'; }).join('') + '</span>') +
    row('K线高度', '<input type="range" id="koptHeight" min="40" max="100" step="2" value="' + state.chartHeightPct + '">') +
    row('时机标注显示', '<input type="checkbox" id="koptShowMarks"' + (state.aiSignals ? ' checked' : '') + '>') +
    row('标注密度', '<select id="koptDensity"><option value="sparse">稀疏（不糊图）</option>' +
      '<option value="normal">标准</option><option value="dense">密集</option></select>') +
    row('标注强度阈值', '<input type="number" id="koptThreshold" min="55" max="95" value="' + state.kopt.threshold + '">') +
    '<p class="muted small" style="margin-top:8px">当前 ' + esc(state.symbol) + ' ' + esc(state.period) +
    ' · K线来源 ' + esc(state.klineSource || '获取中') +
    '。v3.27 盘中实时：WS实时价节流1.5秒重算形成中K线，强度突破阈值立即出「形成中」预信号标注+提醒（未收盘可能消失、误报风险更高），收盘确认后升级，跌回阈值或超时自动过期移除；小周期先行、大周期同向显示多周期共振。及时不等于准确，仅供参考、不承诺收益，默认模拟。</p></div>' +
    '<div class="pane-card"><h3>做多/做空提醒</h3>' +
    row('开启提醒', '<input type="checkbox" id="koptAlertOn"' + (cfg.enabled ? ' checked' : '') + '>') +
    row('监控模式', '<select id="koptAlertScope">' +
      '<option value="all">全行情监控（默认·扫所有币）</option>' +
      '<option value="watch">自选监控（只扫自选）</option>' +
      '<option value="single">单币监控（可选·只盯监控列表）</option></select>') +
    '<p class="muted small" id="koptScopeDesc" style="margin:4px 0 8px"></p>' +
    row('全行情异动提醒', '<input type="checkbox" id="koptAnomalyOn"' + (cfg.anomalyOn !== false ? ' checked' : '') + '> 24h涨跌≥<input type="number" id="koptAnomalyPct" min="1" max="30" step="0.5" value="' + ((cfg.anomalyMovePct || 3) * 2) + '" style="width:56px">% 提醒') +
    row('提醒强度阈值', '<input type="number" id="koptAlertThreshold" min="55" max="95" value="' + (cfg.threshold || 75) + '">') +
    row('防重复冷却（分钟）', '<input type="number" id="koptCooldown" min="1" max="1440" value="' + (cfg.cooldownMin || 60) + '">') +
    row('横幅提醒', '<input type="checkbox" id="koptBanner"' + (cfg.banner ? ' checked' : '') + '>') +
    row('声音', '<input type="checkbox" id="koptSound"' + (cfg.sound ? ' checked' : '') + '>') +
    row('震动', '<input type="checkbox" id="koptVibrate"' + (cfg.vibrate ? ' checked' : '') + '>') +
    row('安卓系统通知', '<input type="checkbox" id="koptSysNotify"' + (cfg.systemNotify ? ' checked' : '') + '>') +
    row('聪明钱新开仓提醒', '<input type="checkbox" id="koptSmartOpenOn"' + (settings.smartOpenAlert.enabled ? ' checked' : '') + '> 当前币新开多/开空时提醒') +
    row('· 横幅 / 声音 / 震动', '<label><input type="checkbox" id="koptSmartOpenBanner"' + (settings.smartOpenAlert.banner ? ' checked' : '') + '> 横幅</label> ' +
      '<label><input type="checkbox" id="koptSmartOpenSound"' + (settings.smartOpenAlert.sound ? ' checked' : '') + '> 声音</label> ' +
      '<label><input type="checkbox" id="koptSmartOpenVibrate"' + (settings.smartOpenAlert.vibrate ? ' checked' : '') + '> 震动</label>') +
    '<div class="btn-row" style="margin-top:9px"><button class="btn sm" id="koptSaveAlert">保存提醒设置</button>' +
    '<button class="btn ghost sm" id="koptTestAlert">测试提醒</button></div>' +
    '<p class="muted small" style="margin-top:8px">与行情 AI 多空、自动模拟同口径。点提醒直达该币K线标注处。提醒依赖App运行/后台保活，不等于自动下单。</p></div>' +
    '<div class="pane-card"><h3>' + esc(state.symbol) + ' 时机标注（历史可回看）</h3>' +
    '<div class="timing-list">' + (marks.length ? marks.slice().reverse().map(function (m, i) {
      return '<button class="timing-item" data-timing-idx="' + (marks.length - 1 - i) + '">' +
        '<span class="ti-head"><span class="' + (m.direction === '做多' ? 'dir-long' : 'dir-short') + '">' +
        esc(m.label) + '</span><span class="muted">' + esc(m.timeLabel || '') + '</span>' +
        (m.outcome ? '<span class="muted">之后 ' + (m.outcome.changePct >= 0 ? '+' : '') +
          m.outcome.changePct + '% · ' + esc(m.outcome.verdict) + '</span>' : '<span class="muted">进行中</span>') +
        '</span><span class="ti-sub">观察区 ' + fmtPrice(m.watchZone[0]) + ' ~ ' + fmtPrice(m.watchZone[1]) +
        ' · 失效 ' + fmtPrice(m.invalidationPrice) + ' · ' + esc(m.trigger.conditions[0]) + '</span></button>';
    }).join('') : '<p class="muted small">当前周期暂无达标时机标注（中性/数据不足不标）。可降低阈值或换周期再看。</p>') +
    '</div></div>' +
    shadowCardHTML() +
    annotLogCardHTML() +
    '<div class="pane-card"><h3>最近提醒记录</h3><div class="timing-list">' +
    ((signalAlerter && signalAlerter.history().length) ? signalAlerter.history().slice(0, 20).map(function (a) {
      return '<button class="timing-item" data-alert-sym="' + esc(a.symbol) + '"><span class="ti-head">' +
        '<span class="' + (a.direction === '做多' ? 'dir-long' : 'dir-short') + '">' + esc(a.symbol) + ' ' +
        esc(a.direction) + ' ' + a.strength + '</span><span class="muted">' + dateTimeStr(a.time) + '</span></span>' +
        '<span class="ti-sub">' + esc(a.basis) + '</span></button>';
    }).join('') : '<p class="muted small">暂无提醒记录，强度达标时会出现在这里。</p>') +
    '</div></div></div>';
  $('koptDensity').value = state.kopt.density;
  $('koptAlertScope').value = cfg.scope || 'all';
  renderScopeDesc(); renderCoinMonitor();
  $('koptAlertScope').onchange = renderScopeDesc;
  $$('#bp-klineopt [data-kopt-period]').forEach(function (b) {
    b.onclick = function () { setPeriod(b.dataset.koptPeriod); renderKlineOpt(); }; });
  $$('#bp-klineopt [data-kopt-preset]').forEach(function (b) {
    b.onclick = function () { applyIndicatorPreset(b.dataset.koptPreset); renderKlineOpt();
      toast('指标预设：' + presets[b.dataset.koptPreset].label); }; });
  $('koptHeight').oninput = function (e) { state.chartHeightPct = Number(e.target.value);
    persist(); applyChartHeight(); resizeCharts();
    if ($('chartHeightRange')) $('chartHeightRange').value = state.chartHeightPct; };
  $('koptShowMarks').onchange = function (e) { state.aiSignals = e.target.checked; persist();
    if ($('chkAiSignals')) $('chkAiSignals').checked = state.aiSignals; applyChart(0); renderKlineOpt(); };
  $('koptDensity').onchange = function (e) { state.kopt.density = e.target.value; persist();
    applyChart(0); renderKlineOpt(); };
  $('koptThreshold').onchange = function (e) {
    state.kopt.threshold = Math.max(55, Math.min(95, Number(e.target.value) || 70));
    persist(); applyChart(0); renderKlineOpt(); };
  if ($('koptSaveAlert')) $('koptSaveAlert').onclick = function () {
    if (!signalAlerter) return;
    signalAlerter.setConfig({ enabled: $('koptAlertOn').checked, scope: $('koptAlertScope').value,
      threshold: Number($('koptAlertThreshold').value) || 75,
      cooldownMin: Number($('koptCooldown').value) || 60,
      anomalyOn: $('koptAnomalyOn').checked,
      anomalyMovePct: Math.max(0.5, (Number($('koptAnomalyPct').value) || 6) / 2),
      banner: $('koptBanner').checked, sound: $('koptSound').checked,
      vibrate: $('koptVibrate').checked, systemNotify: $('koptSysNotify').checked });
    if ($('koptSmartOpenOn')) {
      settings.smartOpenAlert = { enabled: $('koptSmartOpenOn').checked,
        banner: $('koptSmartOpenBanner').checked, sound: $('koptSmartOpenSound').checked,
        vibrate: $('koptSmartOpenVibrate').checked };
      persist();
      var sc = $('chkSmartOpenAlert'); if (sc) sc.checked = settings.smartOpenAlert.enabled;
    }
    toast('监控提醒设置已保存：' + scopeLabel()); renderCoinMonitor(); };
  if ($('koptTestAlert')) $('koptTestAlert').onclick = function () {
    showSignalAlert({ symbol: state.symbol, direction: '做多', strength: 80, price: state.tickers[state.symbol] && state.tickers[state.symbol].price,
      time: Date.now(), basis: '测试提醒：点横幅直达K线' }, true); };
  $$('#bp-klineopt [data-timing-idx]').forEach(function (b) {
    b.onclick = function () { var m = marks[Number(b.dataset.timingIdx)];
      if (m) openAiSignalDetail(m); }; });
  $$('#bp-klineopt [data-alert-sym]').forEach(function (b) {
    b.onclick = function () { gotoSymbolChart(b.dataset.alertSym); }; });
  onEl('kronosSave', function () {
    var v = ($('kronosEndpoint') || {}).value || '';
    settings.kronosEndpoint = v.trim(); persist();
    toast(settings.kronosEndpoint ? 'Kronos接口已保存，下一根收盘K线起接入影子对照'
      : 'Kronos接口已清空，本地LightGBM影子照常跑');
    renderKlineOpt();
  });
  onEl('annotLogExport', function () {
    if (annotLog && window.CRV328)
      downloadText('链上雷达-聪明钱标注日志-v3.62.md',
        CRV328.logExportText(annotLog.entries(), annotLog.head()));
  });
}
/* ── v3.21 监控提醒：默认全行情扫描所有币；单币监控可选（监控此币/列表增删切换） ── */
function scopeLabel() {
  var cfg = signalAlerter ? signalAlerter.config() : {};
  var scopes = (window.CRAnalysis && CRAnalysis.ALERT_SCOPES) || {};
  return (scopes[cfg.scope || 'all'] || {}).label || '全行情监控（默认）';
}
function renderScopeDesc() {
  var el = $('koptScopeDesc'); if (!el) return;
  var sel = $('koptAlertScope');
  var scopes = (window.CRAnalysis && CRAnalysis.ALERT_SCOPES) || {};
  var cur = scopes[sel ? sel.value : 'all'] || {};
  el.textContent = '区别：' + (cur.desc || '') +
    '。全行情=所有币异动/信号都扫（默认）；单币=只盯你单独添加的币，其他币不提醒。';
}
/* v3.51 提示改侧边：监控胶囊/信号卡/更新卡右侧堆叠，不再整行横幅挡K线 */
function ensureSideStack() {
  var stack = $('sideStack');
  if (!stack) { stack = document.createElement('div'); stack.id = 'sideStack';
    document.body.appendChild(stack); }
  ['coinMonitorBar','liveSigBar','signalBanner','updateBar'].forEach(function (id) {
    var el = $(id); if (el && el.parentNode !== stack) stack.appendChild(el); });
  return stack;
}
window.ensureSideStack = ensureSideStack;
function sideCapsuleState() {
  try { return JSON.parse(localStorage.getItem('chainradar.sideCapsule') || '{}'); }
  catch (e) { return {}; }
}
function saveSideCapsule(patch) {
  var st = sideCapsuleState();
  Object.keys(patch).forEach(function (k) { st[k] = patch[k]; });
  try { localStorage.setItem('chainradar.sideCapsule', JSON.stringify(st)); } catch (e) {}
  return st;
}
function applyCapsulePos(bar) {
  var st = sideCapsuleState();
  bar.classList.toggle('capsule-collapsed', !!st.collapsed);
  if (st.x != null && st.y != null) {
    bar.classList.add('capsule-dragged');
    bar.style.left = Math.max(4, Math.min(window.innerWidth - 60, st.x)) + 'px';
    bar.style.top = Math.max(4, Math.min(window.innerHeight - 60, st.y)) + 'px';
  }
}
function bindCapsuleDrag(bar) {
  var head = bar.querySelector('.cm-capsule'); if (!head || head._dragBound) return;
  head._dragBound = true;
  head.addEventListener('pointerdown', function (e) {
    if (/BUTTON/.test(e.target.tagName) && !e.target.classList.contains('cm-cap-main')) return;
    var sx = e.clientX, sy = e.clientY, r = bar.getBoundingClientRect(), moved = false;
    function mv(ev) {
      var dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (Math.abs(dx) + Math.abs(dy) > 6) moved = true;
      if (!moved) return;
      bar.classList.add('capsule-dragged');
      bar.style.left = Math.max(4, Math.min(window.innerWidth - 60, r.left + dx)) + 'px';
      bar.style.top = Math.max(4, Math.min(window.innerHeight - 60, r.top + dy)) + 'px';
    }
    function up(ev) {
      document.removeEventListener('pointermove', mv);
      document.removeEventListener('pointerup', up);
      if (moved) { var rr = bar.getBoundingClientRect();
        saveSideCapsule({ x: Math.round(rr.left), y: Math.round(rr.top) }); }
      else if (e.target.closest('.cm-cap-main')) {
        var d = bar.querySelector('.cm-detail'); if (d) d.hidden = !d.hidden; }
    }
    document.addEventListener('pointermove', mv);
    document.addEventListener('pointerup', up);
  });
}
function renderCoinMonitor() {
  var bar = $('coinMonitorBar'); if (!bar || !signalAlerter) return;
  var cfg = signalAlerter.config();
  var mons = signalAlerter.monitors();
  var cur = signalAlerter.isMonitored(state.symbol);
  var btnTx = $('btnMonitorCoinTx');
  if (btnTx) btnTx.textContent = cur ? '已监控此币 ✓' : '监控此币';
  var modeTx = cfg.scope === 'all' ? '全行情监控中：扫描全部 ' + (state.tickerList.length || '') +
      ' 个币种异动/信号，不用打开某个币的K线图'
    : cfg.scope === 'watch' ? '自选监控中：只扫自选 ' + state.watchlist.length + ' 个币'
    : '单币监控中：只盯监控列表 ' + mons.filter(function (m) { return m.enabled; }).length + ' 个币，其他币不提醒';
  ensureSideStack();
  var capTx = cfg.scope === 'all' ? '全行情监控中 · ' + (state.tickerList.length || 0) + '币'
    : cfg.scope === 'watch' ? '自选监控中 · ' + state.watchlist.length + '币'
    : '单币监控中 · ' + mons.filter(function (m) { return m.enabled; }).length + '币';
  var detailWasOpen = bar.querySelector('.cm-detail') && !bar.querySelector('.cm-detail').hidden;
  bar.innerHTML = '<div class="cm-capsule"><button class="cm-cap-main" title="点开看详情，可拖动位置">' +
    '<span class="cm-dot"></span><span class="cm-cap-tx">' + esc(capTx) + '</span></button>' +
    '<button class="cm-cap-btn" data-cm-collapse title="收起成小圆点/展开">–</button></div>' +
    '<div class="cm-detail"' + (detailWasOpen ? '' : ' hidden') + '><div class="cm-mode' +
    (cfg.scope === 'all' ? ' cm-all' : '') + '">' + esc(modeTx) +
    ' <span class="ver-badge">v3.63</span></div>' +
    (mons.length ? '<div class="cm-list">' + mons.map(function (m) {
      return '<span class="cm-chip' + (m.symbol === state.symbol ? ' on' : '') +
        (m.enabled ? '' : ' off') + '"><button data-cm-goto="' + esc(m.symbol) + '" title="切换到该币K线">' +
        esc(m.symbol) + ' ' + esc(m.period) + '</button>' +
        '<button data-cm-toggle="' + esc(m.symbol) + '" title="' + (m.enabled ? '暂停监控' : '恢复监控') + '">' +
        (m.enabled ? '⏸' : '▶') + '</button>' +
        '<button data-cm-del="' + esc(m.symbol) + '" title="删除监控">✕</button></span>';
    }).join('') + '</div>' : '<div class="muted small">单币列表为空（可选）：在K线图点「监控此币」添加</div>') + '</div>';
  applyCapsulePos(bar); bindCapsuleDrag(bar);
  var colBtn = bar.querySelector('[data-cm-collapse]');
  if (colBtn) colBtn.onclick = function (e) { e.stopPropagation();
    var st = saveSideCapsule({ collapsed: !sideCapsuleState().collapsed });
    bar.classList.toggle('capsule-collapsed', !!st.collapsed); };
  $$('#coinMonitorBar [data-cm-goto]').forEach(function (b) {
    b.onclick = function () { gotoSymbolChart(b.dataset.cmGoto); }; });
  $$('#coinMonitorBar [data-cm-toggle]').forEach(function (b) {
    b.onclick = function () { signalAlerter.toggleMonitor(b.dataset.cmToggle, state.period);
      renderCoinMonitor(); }; });
  $$('#coinMonitorBar [data-cm-del]').forEach(function (b) {
    b.onclick = function () { signalAlerter.removeMonitor(b.dataset.cmDel);
      toast('已删除单币监控 ' + b.dataset.cmDel); renderCoinMonitor(); }; });
}
function bindMonitorCoinBtn() {
  onEl('btnMonitorCoin', function () {
    if (!signalAlerter) return;
    var px = state.tickers[state.symbol] && state.tickers[state.symbol].price;
    var r = signalAlerter.toggleMonitor(state.symbol, state.period, px);
    toast(r.monitored ? '已加入单币监控：' + state.symbol + '（价格/信号/异动）' +
        (signalAlerter.config().scope !== 'single' ? '；当前仍是' + scopeLabel() + '，切单币模式在K线优化里选' : '')
      : '已暂停单币监控：' + state.symbol);
    renderCoinMonitor();
  });
}
function gotoSymbolChart(sym) {
  selectSymbol(sym);
  if (isMobile()) setMobileTab('chart'); else setView('terminal');
}
var signalBannerTimer = null;

/* ═══ v3.51 全市场猎杀区榜：共用K线缓存/请求合并，错峰扫描不打风暴 ═══ */
var huntCache = {}, huntRowsCache = null, huntRowsAt = 0, huntScanning = false;
var huntAgeTimer = null, huntScanTryAt = 0;
/* v3.53 猎杀区缓存 TTL 15 分钟：过期视为无数据——不拦自动模拟、
   不在提醒/Amani 里报旧距离（旧版无 TTL，几小时前的猎杀区还生效）。 */
var HUNT_CACHE_TTL_MS = 15 * 60000;
var HUNT_TTL_BY_PERIOD = { '1m': 3 * 60000, '3m': 5 * 60000, '5m': 5 * 60000,
  '15m': 10 * 60000, '30m': 15 * 60000, '1h': 30 * 60000, '2h': 60 * 60000,
  '4h': 2 * 3600000, '6h': 3 * 3600000, '12h': 6 * 3600000, '1d': 12 * 3600000, '3d': 36 * 3600000, '1w': 3 * 86400000 };
function huntFresh(sym, period, now) {
  if (typeof period === 'number') { now = period; period = null; }
  period = period || '1h';
  var e = huntCache[sym + '|' + period];
  if (!e || !e.z) return null;
  var ttl = (typeof HUNT_TTL_BY_PERIOD !== 'undefined' && HUNT_TTL_BY_PERIOD[period]) || HUNT_CACHE_TTL_MS;
  var tNow = now || Date.now();
  if (tNow - e.at > ttl) return null;
  if (e.z.dataAt && typeof huntPeriodMs === 'function' && tNow - e.z.dataAt > ttl + 2 * huntPeriodMs(period)) return null;
  return e.z;
}
function huntPeriodMs(per) {
  var m = { '1m': 60000, '3m': 180000, '5m': 300000, '15m': 900000, '30m': 1800000,
    '1h': 3600000, '2h': 7200000, '4h': 14400000, '6h': 21600000, '12h': 43200000,
    '1d': 86400000, '3d': 259200000, '1w': 604800000 };
  return m[per] || 3600000;
}
function huntFmtZone(z, sign) {
  if (!z) return '<span class="muted">无明显区</span>';
  return sign + z.distPct.toFixed(2) + '% 强度' + z.strength +
    (z.confirm ? ' ' + z.confirm : z.broke ? ' 已突破' : z.swept ? ' 已扫' : '') +
    (z.near === '贴身' && !z.broke && !z.confirm ? ' ⚠贴身' : z.near === '太近' && !z.broke && !z.confirm ? ' ·近' : '');
}
function huntSummaryText() {
  var ageMin = huntRowsAt ? Math.max(0, Math.round((Date.now() - huntRowsAt) / 60000)) : null;
  var _cf = 0, _ab = 0; (huntRowsCache || []).forEach(function (r) { if (r.unknown) return;
    if (r.upper && r.upper.confirm || r.lower && r.lower.confirm) _cf++;
    if (r.comp && r.comp.dir === '弃权') _ab++; });
  var _realN = (huntRowsCache || []).filter(function (r) { return r.real && r.real.available; }).length;
  var _realTx = hlRealState.data ? '真实(HL)覆盖' + hlRealState.data.coveredCoins + '币(榜内' + _realN + '币有带,只HL样本)'
    : hlRealState.error ? '真实(HL)失败降级估算' : '真实(HL)扫描中';
  return '成交额前60 · 1h · 估算猎杀带+' + _realTx + ' · 已确认' + _cf + ' · 弃权' + _ab + '(等确认,非看空)' +
    (ageMin == null ? '' : ' · ' + ageMin + '分钟前' + (ageMin >= 15 ? '已过期，自动重扫中' : '')) +
    ' · 点一行切到K线页按1h看图';
}
/* v3.62 停留在榜单页时：年龄文本每30秒更新，过期(>15分钟)自动重扫；
   huntScanning 守卫+5分钟尝试节流，防失败时每30秒打一轮请求。 */
function huntBoardTick() {
  if (state.view !== 'hunt' || document.hidden || huntScanning) return;
  var sumEl = $('huntSummary');
  if (sumEl && huntRowsCache) { var tx = huntSummaryText();
    if (sumEl.textContent !== tx) sumEl.textContent = tx; }
  var stale = !huntRowsCache || Date.now() - huntRowsAt > 15 * 60000;
  if (stale && Date.now() - huntScanTryAt >= 5 * 60000) scanHuntingBoard();
}
function renderHuntRows() {
  var box = $('huntRows'); if (!box) return;
  if (!huntRowsCache || !huntRowsCache.length) {
    box.innerHTML = '<p class="muted small">暂无结果：行情数据未就绪或网络受限，稍后点刷新（中文降级，不编造）。</p>'; return;
  }
  var sumEl = $('huntSummary'); if (sumEl) sumEl.textContent = huntSummaryText();
  var noteEl = $('huntNoteBody'); if (noteEl) noteEl.textContent =
    '上方红带=空头猎杀区，下方绿带=多头猎杀区（估算带），距离为带边/中心；黄色真实(HL)行来自样本地址真实仓位清算价聚合，覆盖只Hyperliquid一所样本、非全市场，两者分开标注。综合强度=证据分（非胜率），单族不判方向，数据过期/覆盖不足自动弃权。' + huntScorecardText();
  var mode = ($('huntSort') && $('huntSort').value) || 'rank';
  var rows = CRHunting.rankRows(huntRowsCache, mode).slice(0, 60);
  box.innerHTML = rows.map(function (r) {
    if (r.unknown) return '<div class="hunt-row hunt-unknown"><span class="hunt-sym">' + esc(r.symbol) +
      '</span><span class="muted hunt-unknown-tx">猎杀区未知：' +
      esc(r.reason || 'K线拉取失败') + '，点刷新重试</span></div>';
    return '<button class="hunt-row" data-huntsym="' + esc(r.symbol) + '" title="点一行按1h加入多图K线">' +
      '<span class="hunt-row-top"><b class="hunt-sym">' + esc(r.symbol) + '</b>' +
      '<span class="hunt-comp">综合 ' + (r.comp ? r.comp.score + ' · ' + esc(r.comp.dir) + (r.comp.dir === '弃权' && r.comp.rawDir && r.comp.rawDir !== '弃权' ? '(偏' + (r.comp.rawDir === '做多' ? '多' : '空') + ')' : '') : '--') + '</span></span>' +
      '<span class="hunt-zones"><span class="hunt-up">估算空猎 ' + huntFmtZone(r.upper, '+') + '</span>' +
      '<span class="hunt-dn">估算多猎 ' + huntFmtZone(r.lower, '-') + '</span></span>' +
      '<span class="' + (r.real && r.real.available ? 'hunt-real' : 'hunt-real-unknown') + '">' +
      esc(huntRealText(r)) + '</span>' +
      '<span class="hunt-foot muted">风险 ' + r.risk + ' · ' + esc(r.crowd) +
      (r.funding != null ? ' · 费率 ' + (r.funding * 100).toFixed(3) + '%' : '') + '</span>' +
      (r.dataMeta ? dataBadgeHTML({ source: r.dataMeta.source, updatedAt: r.dataMeta.updatedAt,
        ttlMs: r.dataMeta.ttlMs, coveragePct: r.dataMeta.coveragePct }) : '') + '</button>';
  }).join('');
  box.querySelectorAll('[data-huntsym]').forEach(function (b) {
    b.onclick = function () {
      var sym = b.dataset.huntsym;
      /* v3.62 点行先切回K线页再定位/加入，旧版只加多图不切页，用户看不到图 */
      if (isMobile()) setMobileTab('chart'); else setView('terminal');
      var idx = cellSymbols().indexOf(sym);
      if (idx >= 0) { activateCell(idx); setPeriod('1h'); flashCell(idx);
        toast(sym + ' 已在多图里，已定位并对齐1h（与榜单口径一致）'); return; }
      if (addChartSymbol(sym, '1h')) { flashCell(state.activeChart);
        toast(sym + ' 已按1h加入多图（与榜单口径一致），红绿为估算带、黄虚线为真实(HL)带'); }
      else showFullChartDialog(sym, '1h'); /* 满格弹窗替换也用1h，不静默换当前图 */
    };
  });
}

function huntLogEvent(sym, z, comp) { /* 猎杀确认日志防马后炮：1h/4h/24h到期判定 */
  try {
    var key = 'chainradar.huntlog.v1';
    var log = JSON.parse(localStorage.getItem(key) || '[]');
    var now = Date.now();
    log.forEach(function (e) { /* 到期判定：只在到期后30分钟内用现价，迟到标错过不拿3天后价格冒充1h */
      if (e.judged) return;
      var t = state.tickers[e.symbol]; if (!t || !t.price) return;
      [['h1', 3600e3], ['h4', 4 * 3600e3], ['h24', 24 * 3600e3]].forEach(function (w) {
        if (e[w[0]] != null || e[w[0] + 'Missed']) return;
        var due = e.at + w[1];
        if (now >= due && now <= due + 1800000)
          e[w[0]] = +(((t.price - e.price) / e.price * 100) * (e.dir === '做空' ? -1 : 1)).toFixed(2);
        else if (now > due + 1800000) e[w[0] + 'Missed'] = true;
      });
      if (e.h24 != null || e.h24Missed) e.judged = true;
    });
    var confirm = comp && comp.dir === '做空' ? (z.upper && z.upper.confirm)
      : comp && comp.dir === '做多' ? (z.lower && z.lower.confirm) : null;
    if (confirm && comp && comp.dir === (confirm === '猎杀空' ? '做空' : '做多')) {
      var dup = log.some(function (e) { return e.symbol === sym && e.confirm === confirm && now - e.at < 4 * 3600e3; });
      var cz = confirm === '猎杀空' ? z.upper : z.lower;
      if (!dup) log.push({ at: now, confirmAt: now - (cz.confirmAge || 0) * 3600000,
        symbol: sym, confirm: confirm, dir: comp.dir,
        score: comp.score, price: z.price, h1: null, h4: null, h24: null });
    }
    if (log.length > 300) log = log.slice(-300);
    localStorage.setItem(key, JSON.stringify(log));
  } catch (e) {}
}
function huntScorecardText() {
  try {
    var log = JSON.parse(localStorage.getItem('chainradar.huntlog.v1') || '[]');
    var done = log.filter(function (e) { return e.h24 != null; });
    if (done.length < 20) return '猎杀综合强度成绩单：已判定 ' + done.length +
      ' 笔（样本不足20，不下结论），日志共 ' + log.length + ' 条，1h/4h/24h自动判定。';
    function band(lo, hi) { var a = done.filter(function (e) { return e.score >= lo && e.score < hi; });
      return a.length ? Math.round(a.filter(function (e) { return e.h24 > 0; }).length / a.length * 100) + '%(' + a.length + '笔)' : '无样本'; }
    var avg = done.reduce(function (a, e) { return a + e.h24; }, 0) / done.length;
    var missed = log.filter(function (e) { return e.h24Missed; }).length;
    return '猎杀综合强度24h胜率分层：55-69 ' + band(55, 70) + '，70-84 ' + band(70, 85) + '，85+ ' + band(85, 101) +
      '；平均24h方向收益 ' + avg.toFixed(2) + '%（扣0.2%成本后 ' + (avg - 0.2).toFixed(2) + '%）' +
      (missed ? '，错过判定' + missed + '笔不计入' : '') + '。';
  } catch (e) { return ''; }
}
async function scanHuntingBoard() {
  if (huntScanning || !window.CRHunting) return;
  refreshHLReal(false); /* 真实(HL)并行匀速扫描，到达后自动更新行 */
  huntScanning = true; huntScanTryAt = Date.now();
  var _perfScanT0 = window.CRPerf ? CRPerf.now() : 0;
  /* v3.62 全程 try/catch/finally：任一 worker 抛错也复位 huntScanning，
     旧版抛错后标志永不复位，榜单从此再也扫不了。 */
  try {
    var box = $('huntRows');
    var list = (state.tickerList || []).slice()
      .sort(function (a, b) { return (b.volume || b.quoteVolume || 0) - (a.volume || a.quoteVolume || 0); })
      .slice(0, 60);
    if (!list.length) { renderHuntRows(); return; }
    if (box) box.innerHTML = '<p class="muted small">正在扫描 ' + list.length + ' 个币的猎杀区（共用缓存、错峰请求）…</p>';
    var rows = [], idx = 0;
    async function worker() {
      while (idx < list.length) {
        var t = list[idx++], sym = t.symbol;
        try {
          var raw = await chartFetch(sym, '1h', 200, 300000);
          var cs = normCandles(raw);
          var z = cs.length ? CRHunting.compute(cs, { price: t.price, funding: huntFunding(t), excludeLast: true,
            symbol: sym, hlReal: hlRealFor(sym), hlRealError: hlRealState.error }) : null;
          if (z) { z.symbol = sym; z.funding = huntFunding(t); z.oi = t.oi;
            z.period = '1h';
            var _lc2 = cs[cs.length - 1]; z.dataAt = _lc2 ? (_lc2.time != null ? _lc2.time : _lc2.t) : null;
            z.comp = gateHuntComp(CRHunting.composite(cs, Object.assign({ hunt: z, funding: huntFunding(t),
              excludeLast: true, trendScore: huntTrendScore(t, cs) }, huntSmartOi(sym))), z, cs.length, '1h');
            z.dataMeta = z.comp ? z.comp.dataMeta : null;
            huntLogEvent(sym, z, z.comp);
            huntCache[sym + '|1h'] = { at: Date.now(), z: z }; rows.push(z);
          } else { delete huntCache[sym + '|1h'];
            /* 失败原因分清：没拉到K线 vs 拉到了但根数不够算猎杀区 */
            rows.push({ symbol: sym, unknown: true, nearest: null, risk: 0, rankScore: -1,
              reason: cs.length ? 'K线不足（仅' + cs.length + '根，至少30根）' : 'K线拉取失败' }); }
        } catch (e) {
          rows.push({ symbol: sym, unknown: true, nearest: null, risk: 0, rankScore: -1,
            reason: '扫描异常：' + ((e && e.message) || '未知错误') });
        }
      }
    }
    await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
    huntRowsCache = rows; huntRowsAt = Date.now(); renderHuntRows();
    toast('猎杀区榜扫描完成：' + rows.filter(function (r) { return !r.unknown; }).length + '/' + list.length + ' 个币（估算带+真实(HL)带分开标注，只HL样本）');
  } catch (e) {
    renderHuntRows();
    toast('猎杀区榜扫描失败：' + ((e && e.message) || '未知错误') + '，稍后点刷新重试');
  } finally { huntScanning = false;
    try { if (window.CRPerf) CRPerf.record('scanHunt', CRPerf.now() - _perfScanT0); } catch (e) {} }
}
function bindHuntBoard() {
  if (!huntAgeTimer && typeof setInterval === 'function')
    huntAgeTimer = setInterval(huntBoardTick, 30000);
  var btn = $('btnHuntBoard'); if (!btn || btn._bound) return; btn._bound = true;
  btn.onclick = function () { gotoView('hunt'); };
  $('huntClose').onclick = function () { gotoView('home'); };
  $('huntRefresh').onclick = scanHuntingBoard;
  $('huntSort').onchange = renderHuntRows;
}
window.scanHuntingBoard = scanHuntingBoard;
window.CRHuntDebug = { state: function () { return state; }, cache: function () { return chartCache; }, apply: applyChart, hunt: function () { return huntCache; } };
/* ═══ v3.62 🚀启动雷达独立版块：全市场扫描 MAGMA 类启动货币 ═══
 * 独立页面（顶部入口直达），结论卡/阶段筛选/提醒设置/模拟账本同页。
 * 只提醒不自动下单；证据分非胜率；数据拿不到标未知+中文原因+缓存年龄；
 * 请求走 chartCache/chartInflight 合并 + 数据层闸门，深度扫描节流3分钟。 */
var launchState = { cfg: null, ledger: [], results: {}, scanning: false, lastScanAt: 0,
  lastAlert: {}, filter: '全部', query: '', scanNote: '尚未扫描', candidates: 0, scanned: 0,
  derivCache: {}, prevStage: {} };
function launchPersistCfg() {
  save('chainradar.launch.v1', { cfg: launchState.cfg, lastAlert: launchState.lastAlert });
}
function launchPersistLedger() { save('chainradar.launchLedger.v1', launchState.ledger); }
function launchInit() {
  if (!window.CRLaunch) return;
  var saved = load('chainradar.launch.v1', {});
  launchState.cfg = CRLaunch.mergeConfig(saved.cfg);
  launchState.lastAlert = saved.lastAlert || {};
  launchState.ledger = load('chainradar.launchLedger.v1', []);
  if (!Array.isArray(launchState.ledger)) launchState.ledger = [];
  launchJudge();
}
function launchJudge() {
  if (!window.CRLaunch || !launchState.ledger.length) return;
  var out = CRLaunch.judgeLedger(launchState.ledger, function (sym) {
    return state.tickers[sym] && state.tickers[sym].price;
  }, Date.now());
  if (out.changed) { launchState.ledger = out.list; launchPersistLedger(); }
}
function launchAgeText(at) {
  if (!at) return '无缓存';
  var sec = Math.max(0, Math.round((Date.now() - at) / 1000));
  return sec < 60 ? sec + '秒前' : sec < 3600 ? Math.round(sec / 60) + '分钟前' : (sec / 3600).toFixed(1) + '小时前';
}
function launchFetchCandles(sym, period, limit, ttlMs) {
  /* v3.63 走 chartFetch：缓存根数<limit 不命中（如120根不喂160根插针需求） */
  return chartFetch(sym, period, limit, ttlMs);
}
async function launchDeepScanOne(t, withDeriv) {
  var sym = t.symbol, reasons = {};
  var raw1m = await launchFetchCandles(sym, '1m', 180, 90000);
  var raw1h = await launchFetchCandles(sym, '1h', 200, 300000);
  var raw15 = await launchFetchCandles(sym, '15m', 120, 120000);
  var cs1m = normCandles(raw1m), cs1h = normCandles(raw1h), cs15 = normCandles(raw15);
  if (cs1m.length < 12) reasons.candles1m = '1分钟K线只拿到' + cs1m.length + '根（接口无数据或网络受限）';
  if (cs1h.length < 3) reasons.candles1h = '1h K线只拿到' + cs1h.length + '根（接口无数据或网络受限）';
  var shortPct = null, oiSeries = null, funding8h = num(t.fundingPct8h);
  if (withDeriv && window.DataAPI) {
    var dc = launchState.derivCache[sym];
    if (!dc || Date.now() - dc.at > 300000) {
      var deriv = DataAPI.getDerivatives ? await safe(function () { return DataAPI.getDerivatives(sym); }, null) : null;
      var oiHist = DataAPI.getOpenInterestHistory
        ? await safe(function () { return DataAPI.getOpenInterestHistory(sym, { period: '1h', limit: 48 }); }, null) : null;
      dc = { at: Date.now(), deriv: deriv, oiHist: oiHist };
      launchState.derivCache[sym] = dc;
    }
    if (dc.deriv) {
      shortPct = num(dc.deriv.shortAccountPct);
      if (funding8h == null) funding8h = num(dc.deriv.fundingPct8h);
      if (shortPct == null) reasons.longShort = (dc.deriv.notes || []).join('；') || '多空账户比暂不可用';
    } else reasons.longShort = '合约衍生数据请求失败（网络受限）';
    if (dc.oiHist && Array.isArray(dc.oiHist.series) && dc.oiHist.series.length >= 2) {
      oiSeries = dc.oiHist.series.map(function (x) {
        return { time: x.time, oiCoins: num(x.openInterest), oiUsd: num(x.openInterestUsd), price: num(x.price) };
      });
      if (oiSeries.length && oiSeries[oiSeries.length - 1].price == null)
        oiSeries[oiSeries.length - 1].price = t.price;
      if (dc.oiHist.note) reasons.oiNote = dc.oiHist.note;
    } else reasons.oi = (dc.oiHist && dc.oiHist.message) || '持仓量历史暂不可用（本地累积中）';
  } else {
    reasons.longShort = '本轮未深扫该币（防限流，只深扫候选前列）';
    reasons.oi = '本轮未深扫该币（防限流，只深扫候选前列）';
  }
  var liq = null;
  if (window.DataAPI && DataAPI.getLiquidations) {
    var lq = await safe(function () { return DataAPI.getLiquidations(sym); }, null);
    if (lq) liq = { available: !!lq.available, shortUsd: lq.shortLiquidatedUsd || 0,
      longUsd: lq.longLiquidatedUsd || 0,
      shortCount: (lq.rows || []).filter(function (r) { return r.side === 'short'; }).length,
      reason: lq.reason || lq.note || '', rows: lq.rows || lq.events || null, windowMin: lq.windowMin || null };
  }
  var hunt = null;
  try {
    hunt = window.CRHunting ? CRHunting.compute(cs1h, { price: t.price, funding: huntFunding(t), excludeLast: true, oiSeries: oiSeries,
      symbol: sym, hlReal: hlRealFor(sym), hlRealError: hlRealState.error }) : null;
    if (hunt) { hunt.period = '1h'; hunt.symbol = sym;
      var _lc3 = cs1h[cs1h.length - 1]; hunt.dataAt = _lc3 ? (_lc3.time != null ? _lc3.time : _lc3.t) : null;
      hunt.comp = gateHuntComp(CRHunting.composite(cs1h, Object.assign({ hunt: hunt, funding: huntFunding(t),
        excludeLast: true, trendScore: huntTrendScore(t, cs1h) }, huntSmartOi(sym))), hunt, cs1h.length, '1h');
      hunt.dataMeta = hunt.comp ? hunt.comp.dataMeta : null;
      huntCache[sym + '|1h'] = { at: Date.now(), z: hunt }; }
  } catch (e) {}
  if (t.volume == null) reasons.volume = '24h成交量拿不到';
  if (funding8h == null) reasons.funding = '资金费率拿不到（行情源未返回）';
  var res = CRLaunch.classify({ symbol: sym, price: t.price, change24hPct: t.change,
    volume24hUsd: t.volume, oiUsd: t.oiUsd, fundingPct8h: funding8h,
    candles1m: cs1m, candles15m: cs15, candles1h: cs1h, oiSeries: oiSeries, shortAccountPct: shortPct,
    liquidations: liq, hunt: hunt, reasons: reasons, now: Date.now() });
  res.tickerAt = state.tickersAt || Date.now();
  res.candidateScore = CRLaunch.candidateScore(t);
  return res;
}
function launchHandleResult(res) {
  var sym = res.symbol, prev = launchState.prevStage[sym] || null;
  launchState.results[sym] = res;
  var key = sym + '|' + res.stage;
  /* v3.62 只有真发出提醒才更新 prevStage，被冷却/关闭压下可补提醒；
     测试注入不入账（appendLedger 守卫 + injected 标记）。 */
  var plan = CRLaunch.planHandle(prev, res, launchState.cfg,
    launchState.lastAlert[key], Date.now());
  if (res.stage && !res.injected) {
    var ap = CRLaunch.appendLedger(launchState.ledger, { at: res.at, symbol: sym,
      stage: res.stage, score: res.score, price: res.metrics.price,
      evidence: res.evidence, unknowns: res.unknowns, metrics: res.metrics,
      injected: !!res.injected });
    if (ap.added) { launchState.ledger = ap.list; launchPersistLedger(); }
  }
  if (plan.alert) {
    launchState.lastAlert[key] = Date.now(); launchPersistCfg();
    showLaunchAlert(res);
  }
  launchState.prevStage[sym] = plan.nextPrevStage;
}
async function launchScan(force) {
  if (!window.CRLaunch || launchState.scanning) return;
  if (!force && Date.now() - launchState.lastScanAt < 180000) return;
  if (!state.tickerList.length) { launchState.scanNote = '行情未就绪，等全市场行情加载后自动扫描'; return; }
  launchState.scanning = true;
  launchState.lastScanAt = Date.now();
  var _perfLaunchT0 = window.CRPerf ? CRPerf.now() : 0;
  var cands = CRLaunch.pickCandidates(state.tickerList, 40);
  launchState.candidates = cands.length; launchState.scanned = 0;
  launchState.scanNote = '正在全市场扫描：候选 ' + cands.length + ' 个币（共用缓存、错峰请求防限流）…';
  if (state.view === 'launch') renderLaunch();
  var idx = 0;
  async function worker() {
    while (idx < cands.length) {
      var myIdx = idx++, t = cands[myIdx];
      try {
        var res = await launchDeepScanOne(t, myIdx < 15 || CRLaunch.candidateScore(t) >= 30);
        launchHandleResult(res);
      } catch (e) {
        var old = launchState.results[t.symbol];
        if (old) { old.staleReason = '本轮扫描失败（网络受限），显示缓存结果'; }
      }
      launchState.scanned++;
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  launchState.scanning = false;
  launchState.results = CRLaunch.pruneResults(launchState.results,
    { candidates: cands, now: Date.now() });
  var inStage = Object.keys(launchState.results).filter(function (k) { return launchState.results[k].stage; }).length;
  launchState.scanNote = '全市场 ' + state.tickerList.length + ' 个币预筛，候选 ' + cands.length +
    ' 个深扫 ' + launchState.scanned + ' 个，其中 ' + inStage + ' 个在阶段中 · ' + timeStr(Date.now()) + ' 更新';
  launchJudge();
  try { if (window.CRPerf) CRPerf.record('scanLaunch', CRPerf.now() - _perfLaunchT0,
    { cands: cands.length }); } catch (e) {}
  if (state.view === 'launch') renderLaunch();
}
function launchTick() {
  launchJudge();
  if (launchState.cfg && launchState.cfg.enabled) launchScan(false);
}
function enterLaunch() {
  renderLaunch();
  launchScan(Date.now() - launchState.lastScanAt > 60000);
}
function launchZoneText(res) {
  var h = res.hunt;
  if (!h) return '猎杀区：未知（K线不足算不出估算带）';
  var parts = [];
  if (h.upper) parts.push('上方空头猎杀区 +' + h.upper.distPct.toFixed(2) + '% 强度' + h.upper.strength +
    (h.upper.confirm ? ' ' + h.upper.confirm : h.upper.broke ? ' 已突破' : ''));
  if (h.lower) parts.push('下方多头猎杀区 -' + h.lower.distPct.toFixed(2) + '% 强度' + h.lower.strength);
  return '猎杀区（估算）：' + (parts.join(' · ') || '无明显区') + '；' + huntRealText(h);
}
function openLaunchInMulti(res) {
  if (!res) return;
  state.launchMarkers[res.symbol] = { stage: res.stage || '观察', score: res.score,
    time: res.at, price: res.metrics.price };
  addAlertToMultiChart({ symbol: res.symbol, period: '15m',
    direction: res.stage === '危险顶' ? '做空' : '做多', strength: res.score, time: res.at });
  toast(res.symbol + ' 已加入多图K线，图上标🚀' + (res.stage || '观察') + '点与猎杀区带');
}
function showLaunchAlert(res) {
  var cfg = launchState.cfg || CRLaunch.defaultConfig();
  var icon = CRLaunch.STAGE_ICON[res.stage] || '🚀';
  var title = (res.stage === '危险顶' ? '▼做空/保命' : res.stage === '挤空' ? '👀观望' : '▲观察做多') +
    ' ' + res.symbol + ' ' + icon + res.stage + ' · 证据分' + res.score;
  var body = res.evidence.join('；') + ' · ' + launchZoneText(res) +
    ' · 证据分非胜率，只提醒不自动下单 · 点卡加入多图K线';
  pushAlert('[启动雷达] ' + title + '：' + res.evidence.join('；'), res.symbol);
  ensureSideStack();
  var box = $('signalBanner'); box.hidden = false;
  var card = document.createElement('div');
  card.className = 'sb-card' + (res.stage === '挤空' || res.stage === '危险顶' ? ' sb-urgent' : '');
  card.innerHTML = '<button class="sb-close" aria-label="关闭">✕</button>' +
    '<div class="sb-title">' + esc(title) + '</div>' +
    '<button class="sb-more" title="展开详情">详情▾</button>' +
    '<div class="sb-sub" hidden>' + esc(body) + '</div>';
  box.appendChild(card);
  while (box.children.length > 4) box.removeChild(box.firstChild);
  card.onclick = function () { card.remove(); if (!box.children.length) box.hidden = true; openLaunchInMulti(res); };
  card.querySelector('.sb-close').onclick = function (e) { e.stopPropagation();
    card.remove(); if (!box.children.length) box.hidden = true; };
  card.querySelector('.sb-more').onclick = function (e) { e.stopPropagation();
    var sub = card.querySelector('.sb-sub'); sub.hidden = !sub.hidden; };
  setTimeout(function () { card.remove(); if (!box.children.length) box.hidden = true; }, 15000);
  if (cfg.vibrate && navigator.vibrate) {
    var level = res.stage === '堆空' ? 1 : res.stage === '启动' ? 2 : 3;
    if (!(window.CR314 && CR314.vibrateOn && !CR314.vibrateOn(level))) {
      try { navigator.vibrate(CRLaunch.VIBRATE[res.stage] || [180, 80, 180]); } catch (e) {}
    }
  }
  if (cfg.sound) {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (AC) { var ctx = showLaunchAlert._ctx || (showLaunchAlert._ctx = new AC());
        var o = ctx.createOscillator(), g = ctx.createGain();
        o.frequency.value = res.stage === '危险顶' ? 420 : 960;
        g.gain.setValueAtTime(0.12, ctx.currentTime);
        g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
        o.connect(g); g.connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.36); }
    } catch (e) {}
  }
  if (cfg.systemNotify && window.ChainRadarNative && ChainRadarNative.notify) {
    try { ChainRadarNative.notify(title, body, res.symbol); } catch (e) {}
  } else if (cfg.systemNotify && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    try {
      var n = new Notification(title, { body: body, tag: 'cr-launch-' + res.symbol });
      n.onclick = function () { try { n.close(); window.focus(); } catch (e) {}
        if (window.ChainRadarDesktop && ChainRadarDesktop.focusWindow) {
          try { ChainRadarDesktop.focusWindow(); } catch (e) {} }
        openLaunchInMulti(res); };
    } catch (e) {}
  }
}
function launchCardHtml(res) {
  var stage = res.stage || '观察中';
  var items = res.stage ? res.stages[res.stage].items
    : CRLaunch.STAGES.reduce(function (a, s) { return a.concat(res.stages[s].items.filter(function (x) { return x.hit; })); }, []);
  var ev = items.map(function (x) {
    return '<div class="' + (x.hit ? 'hit' : '') + '">' + (x.hit === true ? '✓ ' : x.hit === false ? '· ' : '? ') + esc(x.text) + '</div>';
  }).join('') || '<div>暂无命中证据</div>';
  var unk = res.unknowns.length
    ? '<div class="lc-unk">未知项（不编造）：' + esc(res.unknowns.slice(0, 3).join('；')) +
      (res.unknowns.length > 3 ? ' 等' + res.unknowns.length + '项' : '') + '</div>' : '';
  return '<button class="launch-card" data-launchsym="' + esc(res.symbol) + '" title="点卡加入多图K线并标启动点与猎杀区">' +
    '<div class="lc-top"><span class="lc-sym">' + esc(res.symbol) + '</span>' +
    '<span class="lc-stage lc-' + esc(stage) + '">' + (CRLaunch.STAGE_ICON[stage] || '👀') + stage + (res.level ? '·' + esc(res.level) : '') + '</span>' +
    '<span class="lc-tier">' + esc(res.tier ? res.tier.label : '') + '</span>' +
    '<span class="num">' + fmtPrice(res.metrics.price) + ' ' + fmtPct(res.metrics.change24hPct) + '</span>' +
    '<span class="lc-score">证据分 ' + res.score + '</span></div>' +
    '<div class="lc-ev">' + ev + '</div>' + unk +
    '<div class="lc-zone">' + esc(launchZoneText(res)) + '</div>' +
    '<div class="lc-unk">数据 ' + launchAgeText(res.at) + (res.staleReason ? ' · ' + esc(res.staleReason) : '') +
    ' · 点卡加入多图K线（标启动点+猎杀区）· 只提醒不下单</div></button>';
}
function renderLaunch() {
  var el = $('launchBody'); if (!el || !window.CRLaunch) return;
  if (!launchState.cfg) launchInit();
  var cfg = launchState.cfg;
  var all = Object.keys(launchState.results).map(function (k) { return launchState.results[k]; });
  var staged = CRLaunch.sortConclusion(all);
  var counts = {}; CRLaunch.STAGES.forEach(function (s) { counts[s] = 0; });
  staged.forEach(function (r) { counts[r.stage]++; });
  var concl = CRLaunch.conclusionText(all);
  var q = launchState.query.trim().toUpperCase();
  var shown = all.filter(function (r) {
    if (launchState.filter !== '全部' && r.stage !== launchState.filter) return false;
    if (q && r.symbol.indexOf(q) < 0) return false;
    return r.stage || r.score >= 30;
  }).sort(function (a, b) {
    return (b.stage ? 1 : 0) - (a.stage ? 1 : 0) || b.score - a.score;
  }).slice(0, 40);
  var filters = ['全部'].concat(CRLaunch.STAGES).map(function (f) {
    var n = f === '全部' ? staged.length : counts[f];
    return '<button data-launchfilter="' + f + '" class="' + (launchState.filter === f ? 'on' : '') + '">' +
      (CRLaunch.STAGE_ICON[f] || '') + f + ' ' + n + '</button>';
  }).join('');
  var sc = CRLaunch.scorecard(launchState.ledger);
  function scCell(st) {
    if (!st.n) return '已判定0笔';
    return st.insufficient
      ? '已判定' + st.n + '笔（样本不足20，还差' + st.need + '，不报胜率）均方向收益' + st.avgRet + '%'
      : '胜率' + st.winRate + '%（' + st.wins + '/' + st.n + '）均方向收益' + st.avgRet + '%';
  }
  var ledgerRows = launchState.ledger.slice(-12).reverse().map(function (e) {
    function j(v, missed) { return missed ? '错过判定（迟到不拿现价冒充）'
      : v == null ? '待判定' : (v >= 0 ? '+' : '') + v + '%'; }
    return '<div class="launch-ledger-row"><b>' + esc(e.symbol) + '</b>' +
      '<span class="lc-stage lc-' + esc(e.stage) + '">' + esc(e.stage) + '</span>' +
      '<span class="num">证据分' + e.score + ' · ' + fmtPrice(e.price) + ' · ' + dateTimeStr(e.at) + '</span>' +
      '<span class="num">1h ' + j(e.h1, e.h1Missed) + ' · 4h ' + j(e.h4, e.h4Missed) +
      ' · 24h ' + j(e.h24, e.h24Missed) + '</span></div>';
  }).join('') || '<p class="muted small">账本为空：有币进入阶段并提醒时，证据快照自动入账（不可改），1h/4h/24h到期判定。</p>';
  el.innerHTML = '<div class="launch-wrap">' +
    '<div class="launch-head"><h2>🚀启动雷达 <span class="ver-badge">v3.63</span></h2>' +
    '<span class="muted small">全市场监控 MAGMA 类启动货币：启动→堆空→挤空→危险顶。只提醒不自动下单，证据分非胜率，默认模拟真实关。</span>' +
    '<button class="btn sm" id="launchRefresh" style="margin-left:auto">' +
    (launchState.scanning ? '扫描中…' : '立即全市场扫描') + '</button></div>' +
    '<div class="launch-concl"><b>' + esc(concl) + '</b>' +
    '<div class="muted small" style="margin-top:4px">' + esc(launchState.scanNote) +
    '<br><b>真实口径不粉饰：</b>历史74事件/36币，启动确认后1h/4h/24h中位数 -1.0%/-2.2%/-0.8%，假启动52.7%；样本不含MAGMA极薄小币，极薄阈值为推测。价值在早发现+分阶段跟踪，不在触发价追多。' +
    '<details><summary>阈值口径（2026-12-31研究校准，按24h成交额三层）</summary>' +
    '启动=15m涨≥8%量≥10倍预警观察/1h涨≥15%量≥8倍确认（极薄层收紧为25%，推测未校准）/≥25%强启动（量比只作门槛不加分）；' +
    '堆空=多空比降≥30%或&lt;1.5且持仓币数+20%（极薄+100%推测）；挤空=多空比破1.0/持仓达1.3倍/空头爆仓1h≥持仓1%（实验性）；' +
    '危险顶=资金费/8h 大币拥挤≥0.10%危险≥0.20%、薄层≥0.20%/≥0.40%、极薄≥0.30%/≥0.60%直达/累计涨≥100%（极薄≥300%）/峰值回撤≥20%（极薄35%）/持仓塌陷≥25%/末段单小时≥50%。</details></div></div>' +
    '<div class="launch-filters">' + filters +
    '<input id="launchQuery" type="search" placeholder="在本页筛币：输字母即筛" value="' + esc(launchState.query) + '" autocomplete="off"></div>' +
    '<div class="launch-grid">' + (shown.length ? shown.map(launchCardHtml).join('')
      : '<p class="muted">当前筛选下暂无结论卡。' + (launchState.scanning ? '正在扫描…' : '点「立即全市场扫描」或等自动扫描。') + '</p>') + '</div>' +
    '<section class="launch-sec"><h3>提醒设置（分级可关 · 带震动）</h3><div class="launch-cfg">' +
    '<label><input type="checkbox" id="lcEnabled"' + (cfg.enabled ? ' checked' : '') + '> 启动雷达提醒总开关</label>' +
    CRLaunch.STAGES.map(function (s) {
      return '<label><input type="checkbox" data-lcstage="' + s + '"' + (cfg.stages[s] ? ' checked' : '') + '> ' +
        CRLaunch.STAGE_ICON[s] + s + '提醒</label>';
    }).join('') +
    '<label><input type="checkbox" id="lcVibrate"' + (cfg.vibrate ? ' checked' : '') + '> 震动（按阶段不同节奏）</label>' +
    '<label><input type="checkbox" id="lcSound"' + (cfg.sound ? ' checked' : '') + '> 声音</label>' +
    '<label><input type="checkbox" id="lcSys"' + (cfg.systemNotify ? ' checked' : '') + '> 系统通知（点开加入多图）</label>' +
    '<label>同币同阶段冷却 <select id="lcCooldown">' +
    [30, 60, 120, 240].map(function (m) {
      return '<option value="' + m + '"' + (cfg.cooldownMin === m ? ' selected' : '') + '>' + m + '分钟</option>';
    }).join('') + '</select></label>' +
    '<button class="btn ghost sm" id="lcTest">测试提醒（非当前币）</button></div>' +
    '<p class="muted small">提醒走右侧侧边小卡，不挡K线图；点卡加入多图并标启动点与猎杀区。只提醒，绝不自动下单。</p></section>' +
    '<section class="launch-sec"><h3>模拟账本成绩（不可变 · 防马后炮）</h3>' +
    '<table class="launch-tbl"><thead><tr><th>范围</th><th>1h判定</th><th>4h判定</th><th>24h判定</th></tr></thead><tbody>' +
    '<tr><td><b>全部</b>（入账' + sc.total + '条）</td><td>' + scCell(sc.h1) + '</td><td>' + scCell(sc.h4) + '</td><td>' + scCell(sc.h24) + '</td></tr>' +
    CRLaunch.STAGES.map(function (s) {
      var b = sc.byStage[s];
      return '<tr><td>' + CRLaunch.STAGE_ICON[s] + s + '（' + b.total + '条）</td><td>' + scCell(b.h1) +
        '</td><td>' + scCell(b.h4) + '</td><td>' + scCell(b.h24) + '</td></tr>';
    }).join('') + '</tbody></table>' +
    '<p class="muted small">' + esc(sc.note) + ' 账本哈希链校验：' +
    (CRLaunch.verifyChain(launchState.ledger).ok ? '✓ 完整' : '⚠ 链断裂') + '。</p>' +
    ledgerRows +
    '<div class="btn-row"><button class="btn ghost sm" id="lcExport">导出账本</button></div></section>' +
    '</div>';
  el.querySelectorAll('[data-launchfilter]').forEach(function (b) {
    b.onclick = function () { launchState.filter = b.dataset.launchfilter; renderLaunch(); };
  });
  el.querySelectorAll('[data-launchsym]').forEach(function (b) {
    b.onclick = function () { openLaunchInMulti(launchState.results[b.dataset.launchsym]); };
  });
  var qi = $('launchQuery');
  if (qi) qi.oninput = function () {
    launchState.query = qi.value;
    var pos = qi.selectionStart; renderLaunch();
    var nq = $('launchQuery'); if (nq) { nq.focus(); try { nq.setSelectionRange(pos, pos); } catch (e) {} }
  };
  onEl('launchRefresh', function () { launchScan(true); });
  function bindCfg() {
    cfg.enabled = $('lcEnabled').checked; cfg.vibrate = $('lcVibrate').checked;
    cfg.sound = $('lcSound').checked; cfg.systemNotify = $('lcSys').checked;
    cfg.cooldownMin = Number($('lcCooldown').value) || 120;
    el.querySelectorAll('[data-lcstage]').forEach(function (c) { cfg.stages[c.dataset.lcstage] = c.checked; });
    launchPersistCfg(); toast('启动雷达提醒设置已保存');
  }
  ['lcEnabled', 'lcVibrate', 'lcSound', 'lcSys', 'lcCooldown'].forEach(function (id) {
    var n = $(id); if (n) n.onchange = bindCfg;
  });
  el.querySelectorAll('[data-lcstage]').forEach(function (c) { c.onchange = bindCfg; });
  onEl('lcTest', function () { launchInjectTest(); });
  onEl('lcExport', function () {
    downloadText('链上雷达-启动雷达账本-v3.62.md',
      '# 🚀启动雷达模拟账本（不可变，哈希链）\n\n' + launchState.ledger.map(function (e) {
        return '- ' + dateTimeStr(e.at) + ' ' + e.symbol + ' ' + e.stage + ' 证据分' + e.score +
          ' 价格' + e.price + ' 1h:' + e.h1 + ' 4h:' + e.h4 + ' 24h:' + e.h24 +
          '\n  证据：' + (e.evidence || []).join('；');
      }).join('\n'));
  });
}
/* 注入测试：用非当前币构造启动触发，走真实提醒+账本+多图链路（截图验收用） */
function launchInjectTest(sym, stage) {
  sym = String(sym || (state.symbol === 'MAGMA' ? 'AKE' : 'MAGMA')).toUpperCase();
  stage = stage || '启动';
  var t = state.tickers[sym] || { symbol: sym, price: 1.234, change: 38.5, volume: 3200000, oiUsd: 2100000, fundingPct8h: -0.02 };
  if (!(t.price > 0)) t = Object.assign({}, t, { price: 1.234 });
  /* v3.62 按现价比例构造:旧版写死0.9/1.0,现价远离1的币(BTC/小币)构造K线
     与现价脱节,分类器判不出启动,测试提醒失效 */
  var P = t.price, base = P / 1.234;
  var now = Date.now();
  var cs1m = [], cs1h = [], cs15 = [];
  for (var k = 0; k < 40; k++) cs15.push({ time: now - (40 - k) * 900000, open: 0.9 * base, high: 0.91 * base, low: 0.89 * base, close: 0.9 * base, volume: 20000 });
  cs15.push({ time: now, open: 1.05 * base, high: P * 1.02, low: 1.05 * base, close: P, volume: 400000 });
  for (var i = 0; i < 90; i++) cs1m.push({ time: now - (89 - i) * 60000, open: base, high: 1.01 * base, low: 0.99 * base, close: base, volume: 1000 });
  cs1m.push({ time: now, open: base, high: 1.25 * base, low: base, close: P, volume: 82000 });
  for (var j = 0; j < 30; j++) cs1h.push({ time: now - (29 - j) * 3600e3, open: 0.9 * base, high: 0.92 * base, low: 0.88 * base, close: 0.9 * base, volume: 50000 });
  cs1h.push({ time: now, open: 0.95 * base, high: P * 1.02, low: 0.95 * base, close: P, volume: 900000 });
  var res = CRLaunch.classify({ symbol: sym, price: t.price, change24hPct: t.change,
    volume24hUsd: t.volume, oiUsd: t.oiUsd, fundingPct8h: t.fundingPct8h,
    candles1m: cs1m, candles15m: cs15, candles1h: cs1h, oiSeries: null, shortAccountPct: null,
    liquidations: { available: false, reason: '注入测试：爆仓源未接' },
    hunt: window.CRHunting ? CRHunting.compute(cs1h, { price: t.price, funding: huntFunding(t), excludeLast: true }) : null,
    reasons: { oi: '注入测试未提供持仓历史', longShort: '注入测试未提供多空比' }, now: now });
  if (stage !== '启动') { res.stage = stage; }
  res.injected = true;
  launchState.prevStage[sym] = null;
  launchHandleResult(res);
  if (state.view === 'launch') renderLaunch();
  return res;
}
window.launchScan = launchScan; window.renderLaunch = renderLaunch;
window.launchInjectTest = launchInjectTest;
window.CRLaunchDebug = { state: function () { return launchState; }, scan: launchScan,
  inject: launchInjectTest, render: renderLaunch };

/* ═══ v3.62 📌插针指标独立版块：ATR通道+影线刺穿收回+量比确认 ═══
 * 黄金插针逻辑加密化：参数ATR归一不照搬黄金点数；全市场扫成交额前列+
 * 异动币 15m K线；收盘确认才提醒/入账，形成中只标未确认；证据分非
 * 胜率，只提醒不自动下单；山寨下插针(做多向)只作风险提示不触发多单。 */
var wickState = { cfg: null, ledger: [], results: {}, scanning: false,
  lastScanAt: 0, lastAlert: {}, filter: '全部', query: '',
  scanNote: '尚未扫描', candidates: 0, scanned: 0 };
function wickPersistCfg() {
  save('chainradar.wick.v1', { cfg: wickState.cfg, lastAlert: wickState.lastAlert });
}
function wickPersistLedger() { save('chainradar.wickLedger.v1', wickState.ledger); }
function wickInit() {
  if (!window.CRWick) return;
  var saved = load('chainradar.wick.v1', {});
  wickState.cfg = CRWick.mergeConfig(saved.cfg);
  wickState.lastAlert = saved.lastAlert || {};
  wickState.ledger = load('chainradar.wickLedger.v1', []);
  if (!Array.isArray(wickState.ledger)) wickState.ledger = [];
  wickJudge();
}
function wickJudge() {
  if (!window.CRWick || !wickState.ledger.length) return;
  var out = CRWick.judgeLedger(wickState.ledger, function (sym) {
    return state.tickers[sym] && state.tickers[sym].price;
  }, Date.now());
  if (out.changed) { wickState.ledger = out.list; wickPersistLedger(); }
}
var MAINSTREAM_WICK = { BTC: 1, ETH: 1, SOL: 1 };
function wickHandleResult(res) {
  var sym = res.symbol;
  wickState.results[sym] = res;
  var sig = res.latest;
  if (!sig || res.injected) return;
  var key = sym + '|' + sig.kind;
  if (sig.ageBars <= 1) {
    var ap = CRWick.appendLedger(wickState.ledger, { at: sig.at || sig.closeTime || (sig.time ? sig.time + 900000 : res.at),
      symbol: sym, kind: sig.kind, dir: sig.dir, score: sig.score,
      price: sig.price, evidence: [sig.evidence],
      metrics: { wickRatio: +sig.wickRatio.toFixed(3), volRatio: sig.volRatio,
        rangeAtr: +sig.rangeAtr.toFixed(2), pierceAtr: +sig.pierceAtr.toFixed(2), volSamples: sig.volSamples, confirmed: sig.confirmed !== false,
        atrPct: +sig.atrPct.toFixed(2), period: '15m' } });
    if (ap.added) { wickState.ledger = ap.list; wickPersistLedger(); }
  }
  if (CRWick.shouldAlert(wickState.cfg, sig, wickState.lastAlert[key], Date.now())) {
    wickState.lastAlert[key] = Date.now(); wickPersistCfg();
    showWickAlert(res);
  }
}
async function wickScanOne(t) {
  var raw = await launchFetchCandles(t.symbol, '15m', 160, 120000);
  var cs = normCandles(raw);
  var scan = CRWick.scan(cs, { excludeLast: true });
  return { symbol: t.symbol, price: t.price, change: t.change, volume: t.volume,
    at: Date.now(), latest: scan.latest, forming: scan.forming,
    signals: scan.signals, base: scan.base, unknown: scan.unknown || null,
    bars: cs.length };
}
async function wickScan(force) {
  if (!window.CRWick || wickState.scanning) return;
  if (!force && Date.now() - wickState.lastScanAt < 180000) return;
  if (!state.tickerList.length) {
    wickState.scanNote = '行情未就绪，等全市场行情加载后自动扫描';
    if (state.view === 'wick') renderWick(); return;
  }
  wickState.scanning = true; wickState.lastScanAt = Date.now();
  var cands = CRWick.pickCandidates(state.tickerList, 60);
  wickState.candidates = cands.length; wickState.scanned = 0;
  wickState.scanNote = '正在全市场扫插针：候选 ' + cands.length +
    ' 个币（成交额前列+异动币，15m K线，共用缓存防限流）…';
  if (state.view === 'wick') renderWick();
  var idx = 0, okN = 0, failN = 0;
  async function worker() {
    while (idx < cands.length) {
      var t = cands[idx++];
      try {
        var resW = await wickScanOne(t);
        if (resW.bars >= 30) okN++; else failN++; /* K线拉不到/不足=数据失败，不算无针 */
        wickHandleResult(resW);
      } catch (e) {
        failN++;
        var old = wickState.results[t.symbol];
        if (old) old.staleReason = '本轮扫描失败（网络受限），显示缓存结果';
      }
      wickState.scanned++;
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  wickState.scanning = false; wickState.scanOk = okN; wickState.scanFail = failN;
  var candSet = {}; cands.forEach(function (c) { candSet[c.symbol] = 1; });
  Object.keys(wickState.results).forEach(function (k) {
    if (!candSet[k]) delete wickState.results[k];
  });
  var withSig = Object.keys(wickState.results)
    .filter(function (k) { return wickState.results[k].latest; }).length;
  wickState.scanNote = '全市场 ' + state.tickerList.length + ' 个币预筛，候选 ' +
    cands.length + ' 个扫 15m 插针，其中 ' + withSig + ' 个近端有针 · 成功 ' + okN +
    ' 个、失败 ' + failN + ' 个' +
    (failN > 0 ? ' ⚠' + failN + ' 个数据失败，本轮结论不完整，不能当作无插针' : '') +
    ' · ' + timeStr(Date.now()) + ' 更新';
  wickJudge();
  if (state.view === 'wick') renderWick();
}
function wickTick() {
  wickJudge();
  if (wickState.cfg && wickState.cfg.enabled) wickScan(false);
}
function enterWick() {
  renderWick();
  wickScan(Date.now() - wickState.lastScanAt > 60000);
}
function openWickInMulti(res) {
  if (!res) return;
  state.wickMarkers = state.wickMarkers || {};
  if (res.latest) state.wickMarkers[res.symbol] = res.latest;
  addAlertToMultiChart({ symbol: res.symbol, period: '15m',
    direction: res.latest ? res.latest.dir : '做多',
    strength: res.latest ? res.latest.score : 0,
    time: res.latest ? res.latest.time : Date.now() });
  toast(res.symbol + ' 已加入多图K线，图上标📌插针点');
}
function showWickAlert(res) {
  var cfg = wickState.cfg || CRWick.defaultConfig();
  var sig = res.latest;
  /* v3.63 山寨做多向只推👀风险提示，不推▲做多（山寨只做空规矩）；证据/账本保留 */
  var altLongW = sig.dir === '做多' && !MAINSTREAM_WICK[res.symbol];
  var title = (altLongW ? '👀风险提示' : sig.dir === '做多' ? '▲做多' : '▼做空') +
    ' ' + res.symbol + ' ' + sig.kind + ' · 证据分' + sig.score;
  var altNote = sig.dir === '做多' && !MAINSTREAM_WICK[res.symbol]
    ? '山寨下插针只作风险提示，不触发模拟多单；' : '';
  var body = sig.evidence + ' · 止损参考针尖外 ' + fmtPrice(sig.stop) +
    '，目标通道中轴 ' + fmtPrice(sig.target) + ' · ' + altNote +
    '证据分非胜率，只提醒不自动下单 · 点卡加入多图K线';
  pushAlert('[插针指标] ' + title + '：' + sig.evidence, res.symbol);
  ensureSideStack();
  var box = $('signalBanner'); box.hidden = false;
  var card = document.createElement('div');
  card.className = 'sb-card';
  card.innerHTML = '<button class="sb-close" aria-label="关闭">✕</button>' +
    '<div class="sb-title">' + esc(title) + '</div>' +
    '<button class="sb-more" title="展开详情">详情▾</button>' +
    '<div class="sb-sub" hidden>' + esc(body) + '</div>';
  box.appendChild(card);
  while (box.children.length > 4) box.removeChild(box.firstChild);
  card.onclick = function () { card.remove();
    if (!box.children.length) box.hidden = true; openWickInMulti(res); };
  card.querySelector('.sb-close').onclick = function (e) { e.stopPropagation();
    card.remove(); if (!box.children.length) box.hidden = true; };
  card.querySelector('.sb-more').onclick = function (e) { e.stopPropagation();
    var sub = card.querySelector('.sb-sub'); sub.hidden = !sub.hidden; };
  setTimeout(function () { card.remove();
    if (!box.children.length) box.hidden = true; }, 15000);
  if (cfg.vibrate && navigator.vibrate) {
    try { navigator.vibrate(sig.score >= 75 ? [300, 100, 300] : [180, 80, 180]); } catch (e) {}
  }
  if (cfg.sound) {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (AC) { var ctx = showWickAlert._ctx || (showWickAlert._ctx = new AC());
        var o = ctx.createOscillator(), g = ctx.createGain();
        o.frequency.value = sig.dir === '做空' ? 520 : 880;
        g.gain.setValueAtTime(0.12, ctx.currentTime);
        g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
        o.connect(g); g.connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.36); }
    } catch (e) {}
  }
  if (cfg.systemNotify && window.ChainRadarNative && ChainRadarNative.notify) {
    try { ChainRadarNative.notify(title, body, res.symbol); } catch (e) {}
  } else if (cfg.systemNotify && typeof Notification !== 'undefined' &&
      Notification.permission === 'granted') {
    try {
      var n = new Notification(title, { body: body, tag: 'cr-wick-' + res.symbol });
      n.onclick = function () { try { n.close(); window.focus(); } catch (e) {}
        openWickInMulti(res); };
    } catch (e) {}
  }
}
function wickCardHtml(res) {
  var sig = res.latest;
  var head = '<div class="lc-top"><span class="lc-sym">' + esc(res.symbol) + '</span>' +
    '<span class="num">' + fmtPrice(res.price) + ' ' + fmtPct(res.change) + '</span>';
  if (!sig) {
    return '<button class="launch-card" data-wicksym="' + esc(res.symbol) + '">' + head +
      '<span class="lc-tier">近端无确认插针</span></div>' +
      '<div class="lc-ev"><div>' + esc(res.unknown ||
        (res.forming ? '盘中刺穿未确认：等这根15m收盘收回才算针' :
          'ATR通道内正常波动，未达刺穿收回+影线占比+量比三重门槛')) + '</div></div>' +
      '<div class="lc-unk">数据 ' + launchAgeText(res.at) + ' · 点卡看K线</div></button>';
  }
  var altNote = sig.dir === '做多' && !MAINSTREAM_WICK[res.symbol]
    ? '<div class="lc-unk">山寨下插针只作风险提示（山寨只做空规矩），不触发模拟多单</div>' : '';
  return '<button class="launch-card" data-wicksym="' + esc(res.symbol) +
    '" title="点卡加入多图K线并标插针点">' + head +
    '<span class="lc-stage">' + (sig.dir === '做多' ? '📌下插针·做多向' : '📌上插针·做空向') + '</span>' +
    '<span class="lc-score">证据分 ' + sig.score + '</span></div>' +
    '<div class="lc-ev"><div class="hit">✓ ' + esc(sig.evidence) + '</div>' +
    '<div>针尖 ' + fmtPrice(sig.tip) + ' · 止损参考 ' + fmtPrice(sig.stop) +
    ' · 目标中轴 ' + fmtPrice(sig.target) + ' · ' +
    (sig.ageBars === 0 ? '刚收盘确认' : sig.ageBars + '根15m前确认') + '</div></div>' +
    altNote +
    '<div class="lc-unk">数据 ' + launchAgeText(res.at) +
    (res.staleReason ? ' · ' + esc(res.staleReason) : '') +
    ' · 点卡加入多图K线（标📌插针点）· 只提醒不下单</div></button>';
}
function renderWick() {
  var el = $('wickBody'); if (!el || !window.CRWick) return;
  if (!wickState.cfg) wickInit();
  var cfg = wickState.cfg;
  var all = Object.keys(wickState.results).map(function (k) { return wickState.results[k]; });
  var withSig = all.filter(function (r) { return r.latest; });
  var concl = CRWick.conclusionText(all) +
    (wickState.scanFail > 0 ? ' ⚠本轮 ' + wickState.scanFail + ' 个币数据失败（成功 ' +
      (wickState.scanOk || 0) + ' 个），结论不完整，失败的币不能当作无插针。' : '');
  var q = wickState.query.trim().toUpperCase();
  var shown = all.filter(function (r) {
    if (wickState.filter === '下插针' && !(r.latest && r.latest.kind === '下插针')) return false;
    if (wickState.filter === '上插针' && !(r.latest && r.latest.kind === '上插针')) return false;
    if (q && r.symbol.indexOf(q) < 0) return false;
    return true;
  }).sort(function (a, b) {
    return ((b.latest ? b.latest.score : 0) - (a.latest ? a.latest.score : 0)) ||
      ((b.volume || 0) - (a.volume || 0));
  }).slice(0, 60);
  var filters = ['全部', '下插针', '上插针'].map(function (f) {
    var n = f === '全部' ? withSig.length
      : withSig.filter(function (r) { return r.latest.kind === f; }).length;
    return '<button data-wickfilter="' + f + '" class="' +
      (wickState.filter === f ? 'on' : '') + '">📌' + f + ' ' + n + '</button>';
  }).join('');
  var sc = CRWick.scorecard(wickState.ledger);
  function scCell(st) {
    if (!st.n) return '已判定0笔';
    return st.insufficient
      ? '已判定' + st.n + '笔（样本不足20，还差' + st.need + '，不报胜率）均方向收益' + st.avgRet + '%'
      : '胜率' + st.winRate + '%（' + st.wins + '/' + st.n + '）均方向收益' + st.avgRet + '%';
  }
  var ledgerRows = wickState.ledger.slice(-12).reverse().map(function (e) {
    function j(v, missed) { return missed ? '错过判定（迟到不拿现价冒充）'
      : v == null ? '待判定' : (v >= 0 ? '+' : '') + v + '%'; }
    return '<div class="launch-ledger-row"><b>' + esc(e.symbol) + '</b>' +
      '<span class="lc-stage">' + esc(e.kind) + '</span>' +
      '<span class="num">证据分' + e.score + ' · ' + fmtPrice(e.price) + ' · ' + dateTimeStr(e.at) + '</span>' +
      '<span class="num">1h ' + j(e.h1, e.h1Missed) + ' · 4h ' + j(e.h4, e.h4Missed) +
      ' · 24h ' + j(e.h24, e.h24Missed) + '</span></div>';
  }).join('') || '<p class="muted small">账本为空：全市场扫到刚收盘确认的插针时，证据快照自动入账（不可改），1h/4h/24h到期判定。</p>';
  el.innerHTML = '<div class="launch-wrap">' +
    '<div class="launch-head"><h2>📌插针指标 <span class="ver-badge">v3.63</span></h2>' +
    '<span class="muted small">黄金插针逻辑加密化：ATR通道刺穿收回+影线占比+量比确认，全市场扫15m。只提醒不自动下单，证据分非胜率，默认模拟真实关。</span>' +
    '<button class="btn sm" id="wickRefresh" style="margin-left:auto">' +
    (wickState.scanning ? '扫描中…' : '立即全市场扫插针') + '</button></div>' +
    '<div class="launch-concl"><b>' + esc(concl) + '</b>' +
    '<div class="muted small" style="margin-top:4px">' + esc(wickState.scanNote) +
    '<br><b>怎么算（大白话）：</b>EMA20中轴上下各加1.6×ATR画通道；价格一根15m砸穿下轨又收盘收回、下影线占整根≥55%、量比≥1.3倍=下插针（扫多头止损被买回）；冲穿上轨收回=上插针。' +
    '加密波动比黄金大，参数全部按ATR归一、不照搬黄金点数；通道只用信号根之前的K线算，不偷看未来；形成中只标未确认。' +
    '<details><summary>参数口径</summary>EMA20 · ATR14(Wilder) · 通道±1.6×ATR · 影线占比≥55% · 振幅≥0.8×ATR · ' +
    '刺穿深度≥0.12×ATR · 量比≥1.3（对前20根中位量）· 止损参考针尖外0.15×ATR · 目标通道中轴。' +
    '山寨下插针只作风险提示不触发模拟多单（山寨只做空规矩）。</details></div></div>' +
    '<div class="launch-filters">' + filters +
    '<input id="wickQuery" type="search" placeholder="在本页筛币：输字母即筛" value="' +
    esc(wickState.query) + '" autocomplete="off"></div>' +
    '<div class="launch-grid">' + (shown.length ? shown.map(wickCardHtml).join('')
      : '<p class="muted">当前筛选下暂无卡片。' +
        (wickState.scanning ? '正在扫描…' : '点「立即全市场扫插针」或等自动扫描。') + '</p>') + '</div>' +
    '<section class="launch-sec"><h3>提醒设置（可关 · 带震动）</h3><div class="launch-cfg">' +
    '<label><input type="checkbox" id="wkEnabled"' + (cfg.enabled ? ' checked' : '') + '> 插针提醒总开关</label>' +
    '<label><input type="checkbox" id="wkLong"' + (cfg.dirs['做多'] ? ' checked' : '') + '> 下插针提醒</label>' +
    '<label><input type="checkbox" id="wkShort"' + (cfg.dirs['做空'] ? ' checked' : '') + '> 上插针提醒</label>' +
    '<label><input type="checkbox" id="wkVibrate"' + (cfg.vibrate ? ' checked' : '') + '> 震动</label>' +
    '<label><input type="checkbox" id="wkSound"' + (cfg.sound ? ' checked' : '') + '> 声音</label>' +
    '<label><input type="checkbox" id="wkSys"' + (cfg.systemNotify ? ' checked' : '') + '> 系统通知（点开加入多图）</label>' +
    '<label>最低证据分 <select id="wkMinScore">' +
    [0, 55, 65, 75].map(function (m) {
      return '<option value="' + m + '"' + (cfg.minScore === m ? ' selected' : '') + '>' + m + '分</option>';
    }).join('') + '</select></label>' +
    '<label>同币同向冷却 <select id="wkCooldown">' +
    [30, 60, 120, 240].map(function (m) {
      return '<option value="' + m + '"' + (cfg.cooldownMin === m ? ' selected' : '') + '>' + m + '分钟</option>';
    }).join('') + '</select></label>' +
    '<button class="btn ghost sm" id="wkTest">测试提醒（非当前币）</button></div>' +
    '<p class="muted small">提醒走右侧侧边小卡，不挡K线图；点卡加入多图并标📌插针点。只提醒，绝不自动下单。</p></section>' +
    '<section class="launch-sec"><h3>插针成绩单（不可变账本 · 防马后炮）</h3>' +
    '<table class="launch-tbl"><thead><tr><th>范围</th><th>1h判定</th><th>4h判定</th><th>24h判定</th></tr></thead><tbody>' +
    '<tr><td><b>全部</b>（入账' + sc.total + '条）</td><td>' + scCell(sc.h1) + '</td><td>' + scCell(sc.h4) + '</td><td>' + scCell(sc.h24) + '</td></tr>' +
    ['下插针', '上插针'].map(function (k) {
      var b = sc.byKind[k];
      return '<tr><td>📌' + k + '（' + b.total + '条）</td><td>' + scCell(b.h1) +
        '</td><td>' + scCell(b.h4) + '</td><td>' + scCell(b.h24) + '</td></tr>';
    }).join('') + '</tbody></table>' +
    '<p class="muted small">' + esc(sc.note) + ' 账本哈希链校验：' +
    (CRWick.verifyChain(wickState.ledger).ok ? '✓ 完整' : '⚠ 链断裂') + '。</p>' +
    ledgerRows +
    '<div class="btn-row"><button class="btn ghost sm" id="wkExport">导出账本</button></div></section>' +
    '</div>';
  el.querySelectorAll('[data-wickfilter]').forEach(function (b) {
    b.onclick = function () { wickState.filter = b.dataset.wickfilter; renderWick(); };
  });
  el.querySelectorAll('[data-wicksym]').forEach(function (b) {
    b.onclick = function () { openWickInMulti(wickState.results[b.dataset.wicksym]); };
  });
  var qi = $('wickQuery');
  if (qi) qi.oninput = function () {
    wickState.query = qi.value;
    var pos = qi.selectionStart; renderWick();
    var nq = $('wickQuery'); if (nq) { nq.focus(); try { nq.setSelectionRange(pos, pos); } catch (e) {} }
  };
  onEl('wickRefresh', function () { wickScan(true); });
  function bindCfg() {
    cfg.enabled = $('wkEnabled').checked; cfg.vibrate = $('wkVibrate').checked;
    cfg.sound = $('wkSound').checked; cfg.systemNotify = $('wkSys').checked;
    cfg.dirs['做多'] = $('wkLong').checked; cfg.dirs['做空'] = $('wkShort').checked;
    cfg.minScore = Number($('wkMinScore').value) || 0;
    cfg.cooldownMin = Number($('wkCooldown').value) || 60;
    wickPersistCfg(); toast('插针提醒设置已保存');
  }
  ['wkEnabled', 'wkLong', 'wkShort', 'wkVibrate', 'wkSound', 'wkSys',
   'wkMinScore', 'wkCooldown'].forEach(function (id) {
    var n = $(id); if (n) n.onchange = bindCfg;
  });
  onEl('wkTest', function () { wickInjectTest(); });
  onEl('wkExport', function () {
    downloadText('链上雷达-插针账本-v3.62.md',
      '# 📌插针指标账本（不可变，哈希链）\n\n' + wickState.ledger.map(function (e) {
        return '- ' + dateTimeStr(e.at) + ' ' + e.symbol + ' ' + e.kind + ' 证据分' + e.score +
          ' 价格' + e.price + ' 1h:' + e.h1 + ' 4h:' + e.h4 + ' 24h:' + e.h24 +
          '\n  证据：' + (e.evidence || []).join('；');
      }).join('\n'));
  });
}
/* 注入测试：构造下插针K线走真实判定+提醒链路（不入账，截图验收用） */
function wickInjectTest(sym) {
  sym = String(sym || (state.symbol === 'MAGMA' ? 'AKE' : 'MAGMA')).toUpperCase();
  var t = state.tickers[sym] || { symbol: sym, price: 1.0, change: 2.5, volume: 5000000 };
  var P = t.price > 0 ? t.price : 1.0, now = Date.now(), cs = [];
  for (var i = 0; i < 60; i++) {
    var c = P * (1 + (i % 2 ? 0.001 : -0.001));
    cs.push({ time: now - (60 - i) * 900000, open: P, high: Math.max(P, c) * 1.002,
      low: Math.min(P, c) * 0.998, close: c, volume: 1000 });
  }
  cs.push({ time: now, open: P, high: P * 1.003, low: P * 0.94, close: P * 1.001, volume: 3000 });
  var scan = CRWick.scan(cs, {});
  var res = { symbol: sym, price: P, change: t.change, volume: t.volume,
    at: now, latest: scan.latest, forming: null, signals: scan.signals,
    base: scan.base, unknown: scan.unknown || null, bars: cs.length, injected: true };
  wickState.results[sym] = res;
  if (res.latest) showWickAlert(res);
  if (state.view === 'wick') renderWick();
  return res;
}
window.wickScan = wickScan; window.renderWick = renderWick;
window.wickInjectTest = wickInjectTest;
window.CRWickDebug = { state: function () { return wickState; }, scan: wickScan,
  inject: wickInjectTest, render: renderWick };

/* ═══ v3.62 🔥极端共振榜 + 🧭周期仪表盘 + AI强度提醒 ═══
 * 共振：费率/OI/爆仓/RSI背离/量价背离/CVD背离/布林带宽/量比/均线偏离/VWAP/插针 十二因子（含SMC结构BOS/CHoCH/FVG/订单块/等高低扫荡/溢价折价/鲸鱼K线）打分，
 * ≥3极端同向≥70%才标共振；触发后AI综合强度分析（方向/强度/依据/
 * 触发/失效）侧边小卡推送，分级震动可关，点卡进多图，冷却去重防刷屏。
 * 周期：BTC MVRV/NUPL/SOPR/Puell/Mayer（bitcoin-data免费源标日期年龄）
 * +恐惧贪婪+基差(HL溢价)；交易所净流无免费源标未知不编。 */
var extremeState = { cfg: null, results: {}, scanning: false, lastScanAt: 0,
  lastAlert: {}, filter: '全部', query: '', scanNote: '尚未扫描',
  candidates: 0, scanned: 0 };
function extremePersistCfg() {
  save('chainradar.extreme.v1', { cfg: extremeState.cfg, lastAlert: extremeState.lastAlert });
}
function extremeDefaultCfg() {
  return { enabled: true, vibrate: true, sound: true, systemNotify: true,
    cooldownMin: 120, minScore: 60 };
}
function extremeInit() {
  var saved = load('chainradar.extreme.v1', {});
  extremeState.cfg = Object.assign(extremeDefaultCfg(), saved.cfg || {});
  extremeState.lastAlert = saved.lastAlert || {};
}
/* AI综合强度分析：共振证据 + 猎杀综合 + 趋势，冲突降分明示 */
function extremeAiAnalysis(res) {
  var r = res.res;
  var huntComp = null;
  try {
    var hz = huntCache[res.symbol + '|1h'];
    if (hz && hz.z && hz.z.comp) huntComp = hz.z.comp;
  } catch (e) {}
  var score = r.score, conflicts = [];
  var dir = r.dir;
  if (huntComp && huntComp.dir !== '弃权') {
    if (huntComp.dir === dir) score = Math.min(100, score + 8);
    else { score = Math.max(0, score - 15);
      conflicts.push('猎杀综合' + huntComp.dir + huntComp.score + '分与共振方向冲突，已降分'); }
  }
  if (dir === '做多' && !MAINSTREAM_WICK[res.symbol])
    conflicts.push('山寨做多向只作风险提示（山寨只做空规矩），不触发模拟多单');
  var trigger = dir === '做多'
    ? '等15m收盘站上最近小高点/下插针确认后再评估做多（模拟），别接飞刀'
    : dir === '做空'
      ? '等15m收盘跌破最近小低点/上插针确认后再评估做空（模拟），别追空在针尖'
      : '未达共振方向，等极端因子同向凑齐再评估';
  var invalidation = dir === '做多'
    ? '跌破近期插针针尖/前低且费率转极正，共振失效'
    : dir === '做空'
      ? '突破近期插针针尖/前高且费率转极负，共振失效'
      : '—';
  var basis = r.parts.filter(function (p) { return p.extreme; })
    .map(function (p) { return p.name + '：' + p.note; });
  return { dir: dir, score: score, basis: basis, conflicts: conflicts,
    trigger: trigger, invalidation: invalidation,
    huntComp: huntComp ? { dir: huntComp.dir, score: huntComp.score } : null };
}
function extremeHandleResult(res) {
  extremeState.results[res.symbol] = res;
  var r = res.res;
  if (!r.resonant || res.injected) return;
  var cfg = extremeState.cfg || extremeDefaultCfg();
  var ai = extremeAiAnalysis(res);
  res.ai = ai;
  if (!cfg.enabled || ai.score < cfg.minScore) return;
  var key = res.symbol + '|' + ai.dir;
  if (extremeState.lastAlert[key] &&
      Date.now() - extremeState.lastAlert[key] < cfg.cooldownMin * 60000) return;
  extremeState.lastAlert[key] = Date.now(); extremePersistCfg();
  showExtremeAlert(res, ai);
}
async function extremeScanOne(t) {
  var raw = await launchFetchCandles(t.symbol, '1h', 200, 300000);
  /* v3.63 排除形成中末根再判共振：未收盘K线随时变，拿它推送=盘中假共振 */
  var csAll = normCandles(raw);
  var cs = csAll.length > 1 ? csAll.slice(0, -1) : csAll;
  var wickRes = wickState.results[t.symbol];
  var liq = null;
  if (window.DataAPI && DataAPI.getLiquidations &&
      Math.abs(num(t.fundingPct8h) || 0) >= 0.05) {
    var lq = await safe(function () { return DataAPI.getLiquidations(t.symbol); }, null);
    if (lq) liq = { available: !!lq.available,
      shortUsd: lq.shortLiquidatedUsd || 0, longUsd: lq.longLiquidatedUsd || 0,
      reason: lq.reason || lq.note || '', rows: lq.rows || lq.events || null, windowMin: lq.windowMin || null };
  }
  var res = CRExtreme.resonance({ candles: cs, fundingPct8h: num(t.fundingPct8h),
    oiChangePct: num(t.oiChangePct), change24hPct: t.change, oiUsd: t.oiUsd,
    liquidations: liq,
    wick: wickRes && wickRes.latest && wickRes.latest.ageBars <= 4
      ? { kind: wickRes.latest.kind, score: wickRes.latest.score } : null });
  return { symbol: t.symbol, price: t.price, change: t.change, volume: t.volume,
    at: Date.now(), res: res, bars: cs.length };
}
async function extremeScan(force) {
  if (!window.CRExtreme || extremeState.scanning) return;
  if (!force && Date.now() - extremeState.lastScanAt < 300000) return;
  if (!state.tickerList.length) {
    extremeState.scanNote = '行情未就绪，等全市场行情加载后自动扫描';
    if (state.view === 'extreme') renderExtreme(); return;
  }
  extremeState.scanning = true; extremeState.lastScanAt = Date.now();
  var cands = CRWick.pickCandidates(state.tickerList, 40);
  extremeState.candidates = cands.length; extremeState.scanned = 0;
  extremeState.scanNote = '正在扫极端共振：候选 ' + cands.length +
    ' 个币（1h K线十二因子，共用缓存防限流）…';
  if (state.view === 'extreme') renderExtreme();
  var idx = 0, okN = 0, failN = 0;
  async function worker() {
    while (idx < cands.length) {
      var t = cands[idx++];
      try {
        var resE = await extremeScanOne(t);
        if (resE.bars >= 30) okN++; else failN++; /* K线拉不到/不足=数据失败，不算无共振 */
        extremeHandleResult(resE);
      } catch (e) {
        failN++;
        var old = extremeState.results[t.symbol];
        if (old) old.staleReason = '本轮扫描失败（网络受限），显示缓存结果';
      }
      extremeState.scanned++;
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  extremeState.scanning = false; extremeState.scanOk = okN; extremeState.scanFail = failN;
  var candSet = {}; cands.forEach(function (c) { candSet[c.symbol] = 1; });
  Object.keys(extremeState.results).forEach(function (k) {
    if (!candSet[k]) delete extremeState.results[k];
  });
  var reson = Object.keys(extremeState.results)
    .filter(function (k) { return extremeState.results[k].res.resonant; }).length;
  extremeState.scanNote = '全市场 ' + state.tickerList.length + ' 个币预筛，候选 ' +
    cands.length + ' 个扫共振，其中 ' + reson + ' 个达极端共振 · 成功 ' + okN +
    ' 个、失败 ' + failN + ' 个' +
    (failN > 0 ? ' ⚠' + failN + ' 个数据失败，本轮结论不完整，不能当作无共振' : '') +
    ' · ' + timeStr(Date.now()) + ' 更新';
  if (state.view === 'extreme') renderExtreme();
}
function extremeTick() {
  if (extremeState.cfg && extremeState.cfg.enabled) extremeScan(false);
}
function enterExtreme() {
  renderExtreme();
  extremeScan(Date.now() - extremeState.lastScanAt > 60000);
}
function openExtremeInMulti(res) {
  if (!res) return;
  addAlertToMultiChart({ symbol: res.symbol, period: '1h',
    direction: res.res.dir === '中性' ? '做多' : res.res.dir,
    strength: res.ai ? res.ai.score : res.res.score, time: res.at });
  toast(res.symbol + ' 已加入多图K线（极端共振' + res.res.dir + '）');
}
function showExtremeAlert(res, ai) {
  var cfg = extremeState.cfg || extremeDefaultCfg();
  /* v3.63 山寨做多向共振只推👀风险提示，不推▲做多；卡片证据保留 */
  var altLongE = ai.dir === '做多' && !MAINSTREAM_WICK[res.symbol];
  var title = (ai.dir === '中性' ? '👀观望' : altLongE ? '👀风险提示'
      : ai.dir === '做多' ? '▲做多' : '▼做空') +
    ' ' + res.symbol + ' 极端共振 · AI强度' + ai.score;
  var body = '依据：' + ai.basis.join('；') +
    (ai.conflicts.length ? ' · 冲突：' + ai.conflicts.join('；') : '') +
    ' · 触发：' + ai.trigger + ' · 失效：' + ai.invalidation +
    ' · 证据分非胜率，只提醒不自动下单 · 点卡加入多图K线';
  pushAlert('[极端共振] ' + title + '：' + ai.basis.join('；'), res.symbol);
  ensureSideStack();
  var box = $('signalBanner'); box.hidden = false;
  var card = document.createElement('div');
  card.className = 'sb-card' + (ai.score >= 80 ? ' sb-urgent' : '');
  card.innerHTML = '<button class="sb-close" aria-label="关闭">✕</button>' +
    '<div class="sb-title">' + esc(title) + '</div>' +
    '<button class="sb-more" title="展开AI分析">AI分析▾</button>' +
    '<div class="sb-sub" hidden>' + esc(body) + '</div>';
  box.appendChild(card);
  while (box.children.length > 4) box.removeChild(box.firstChild);
  card.onclick = function () { card.remove();
    if (!box.children.length) box.hidden = true; openExtremeInMulti(res); };
  card.querySelector('.sb-close').onclick = function (e) { e.stopPropagation();
    card.remove(); if (!box.children.length) box.hidden = true; };
  card.querySelector('.sb-more').onclick = function (e) { e.stopPropagation();
    var sub = card.querySelector('.sb-sub'); sub.hidden = !sub.hidden; };
  setTimeout(function () { card.remove();
    if (!box.children.length) box.hidden = true; }, 20000);
  if (cfg.vibrate && navigator.vibrate) {
    var pat = ai.score >= 80 ? [400, 100, 400, 100, 400]
      : ai.score >= 65 ? [250, 90, 250] : [150, 70, 150];
    try { navigator.vibrate(pat); } catch (e) {}
  }
  if (cfg.sound) {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (AC) { var ctx = showExtremeAlert._ctx || (showExtremeAlert._ctx = new AC());
        var o = ctx.createOscillator(), g = ctx.createGain();
        o.frequency.value = ai.dir === '做空' ? 460 : 980;
        g.gain.setValueAtTime(0.12, ctx.currentTime);
        g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
        o.connect(g); g.connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.41); }
    } catch (e) {}
  }
  if (cfg.systemNotify && window.ChainRadarNative && ChainRadarNative.notify) {
    try { ChainRadarNative.notify(title, body, res.symbol); } catch (e) {}
  } else if (cfg.systemNotify && typeof Notification !== 'undefined' &&
      Notification.permission === 'granted') {
    try {
      var n = new Notification(title, { body: body, tag: 'cr-extreme-' + res.symbol });
      n.onclick = function () { try { n.close(); window.focus(); } catch (e) {}
        openExtremeInMulti(res); };
    } catch (e) {}
  }
}
function extremeCardHtml(res) {
  var r = res.res;
  var ai = res.ai || (r.resonant ? extremeAiAnalysis(res) : null);
  var parts = r.parts.map(function (p) {
    return '<div class="' + (p.extreme ? 'hit' : '') + '">' +
      (p.extreme ? '🔥 ' : p.signed == null ? '? ' : '· ') +
      esc(p.name) + '：' + esc(p.note) + '</div>';
  }).join('');
  return '<button class="launch-card" data-extremesym="' + esc(res.symbol) +
    '" title="点卡加入多图K线">' +
    '<div class="lc-top"><span class="lc-sym">' + esc(res.symbol) + '</span>' +
    '<span class="num">' + fmtPrice(res.price) + ' ' + fmtPct(res.change) + '</span>' +
    '<span class="lc-stage">' + (r.resonant ? '🔥共振' : '观察') + r.dir + '</span>' +
    '<span class="lc-score">共振分 ' + r.score + (ai ? ' · AI强度 ' + ai.score : '') + '</span></div>' +
    '<div class="lc-ev">' + parts + '</div>' +
    (ai ? '<div class="lc-zone">AI分析：触发 ' + esc(ai.trigger) +
      ' · 失效 ' + esc(ai.invalidation) +
      (ai.conflicts.length ? ' · 冲突 ' + esc(ai.conflicts.join('；')) : '') + '</div>' : '') +
    '<div class="lc-unk">极端因子 ' + r.extremeCount + ' 个 · 覆盖 ' + r.coverage +
    ' · 数据 ' + launchAgeText(res.at) +
    (res.staleReason ? ' · ' + esc(res.staleReason) : '') +
    ' · 点卡加入多图 · 只提醒不下单</div></button>';
}
function renderExtreme() {
  var el = $('extremeBody'); if (!el || !window.CRExtreme) return;
  if (!extremeState.cfg) extremeInit();
  var cfg = extremeState.cfg;
  var all = Object.keys(extremeState.results)
    .map(function (k) { return extremeState.results[k]; });
  var reson = all.filter(function (r) { return r.res.resonant; });
  var q = extremeState.query.trim().toUpperCase();
  var shown = all.filter(function (r) {
    if (extremeState.filter === '共振' && !r.res.resonant) return false;
    if (extremeState.filter === '做多' && r.res.dir !== '做多') return false;
    if (extremeState.filter === '做空' && r.res.dir !== '做空') return false;
    if (q && r.symbol.indexOf(q) < 0) return false;
    return true;
  }).sort(function (a, b) {
    return (b.res.resonant - a.res.resonant) || (b.res.score - a.res.score);
  }).slice(0, 40);
  var filters = ['全部', '共振', '做多', '做空'].map(function (f) {
    var n = f === '全部' ? all.length : f === '共振' ? reson.length
      : all.filter(function (r) { return r.res.dir === f; }).length;
    return '<button data-extremefilter="' + f + '" class="' +
      (extremeState.filter === f ? 'on' : '') + '">🔥' + f + ' ' + n + '</button>';
  }).join('');
  var concl = (reson.length
    ? '现在结论：' + reson.length + ' 个币达极端共振（≥3极端因子同向≥70%），' +
      '最强 ' + reson.slice().sort(function (a, b) { return b.res.score - a.res.score; })[0].symbol +
      '。共振触发会自动AI强度分析推送提醒。证据分非胜率，只提醒不下单。'
    : '现在结论：暂无币达极端共振（需≥3个极端因子同向≥70%，单指标极端不判方向，不硬凑）。扫描持续进行。') +
    (extremeState.scanFail > 0 ? ' ⚠本轮 ' + extremeState.scanFail + ' 个币数据失败（成功 ' +
      (extremeState.scanOk || 0) + ' 个），结论不完整，失败的币不能当作无共振。' : '');
  el.innerHTML = '<div class="launch-wrap">' +
    '<div class="launch-head"><h2>🔥极端共振榜 <span class="ver-badge">v3.63</span></h2>' +
    '<span class="muted small">费率/OI/爆仓/RSI背离/量价背离/CVD背离/布林带宽/量比/均线偏离/VWAP/插针 十二因子（含SMC结构BOS/CHoCH/FVG/订单块/等高低扫荡/溢价折价/鲸鱼K线），极端同向共振才提醒。默认模拟真实关。</span>' +
    '<button class="btn sm" id="extremeRefresh" style="margin-left:auto">' +
    (extremeState.scanning ? '扫描中…' : '立即扫共振') + '</button></div>' +
    '<div class="launch-concl"><b>' + esc(concl) + '</b>' +
    '<div class="muted small" style="margin-top:4px">' + esc(extremeState.scanNote) +
    '<br><b>怎么算：</b>每因子打 signed 分（正做多向/负做空向），极端因子≥3且同向≥70%标共振；' +
    '触发后AI综合强度分析（共振+猎杀综合，冲突降分）推送侧边小卡，分级震动，点卡进多图，同币同向冷却防刷屏。' +
    '数据缺失因子标未知不给分。</div></div>' +
    '<div class="launch-filters">' + filters +
    '<input id="extremeQuery" type="search" placeholder="在本页筛币：输字母即筛" value="' +
    esc(extremeState.query) + '" autocomplete="off"></div>' +
    '<div class="launch-grid">' + (shown.length ? shown.map(extremeCardHtml).join('')
      : '<p class="muted">当前筛选下暂无卡片。' +
        (extremeState.scanning ? '正在扫描…' : '点「立即扫共振」或等自动扫描。') + '</p>') + '</div>' +
    '<section class="launch-sec"><h3>AI提醒设置（分级震动 · 可关）</h3><div class="launch-cfg">' +
    '<label><input type="checkbox" id="exEnabled"' + (cfg.enabled ? ' checked' : '') + '> 共振AI提醒总开关</label>' +
    '<label><input type="checkbox" id="exVibrate"' + (cfg.vibrate ? ' checked' : '') + '> 分级震动（AI强度越高震越强）</label>' +
    '<label><input type="checkbox" id="exSound"' + (cfg.sound ? ' checked' : '') + '> 声音</label>' +
    '<label><input type="checkbox" id="exSys"' + (cfg.systemNotify ? ' checked' : '') + '> 系统通知（点开加入多图）</label>' +
    '<label>最低AI强度 <select id="exMinScore">' +
    [50, 60, 70, 80].map(function (m) {
      return '<option value="' + m + '"' + (cfg.minScore === m ? ' selected' : '') + '>' + m + '分</option>';
    }).join('') + '</select></label>' +
    '<label>同币同向冷却 <select id="exCooldown">' +
    [60, 120, 240, 480].map(function (m) {
      return '<option value="' + m + '"' + (cfg.cooldownMin === m ? ' selected' : '') + '>' + m + '分钟</option>';
    }).join('') + '</select></label>' +
    '<button class="btn ghost sm" id="exTest">测试AI提醒（非当前币）</button></div>' +
    '<p class="muted small">提醒含AI方向/强度/依据/触发/失效，走右侧侧边小卡不挡图；冷却去重防刷屏。只提醒，绝不自动下单。</p></section>' +
    '</div>';
  el.querySelectorAll('[data-extremefilter]').forEach(function (b) {
    b.onclick = function () { extremeState.filter = b.dataset.extremefilter; renderExtreme(); };
  });
  el.querySelectorAll('[data-extremesym]').forEach(function (b) {
    b.onclick = function () { openExtremeInMulti(extremeState.results[b.dataset.extremesym]); };
  });
  var qi = $('extremeQuery');
  if (qi) qi.oninput = function () {
    extremeState.query = qi.value;
    var pos = qi.selectionStart; renderExtreme();
    var nq = $('extremeQuery'); if (nq) { nq.focus(); try { nq.setSelectionRange(pos, pos); } catch (e) {} }
  };
  onEl('extremeRefresh', function () { extremeScan(true); });
  function bindCfg() {
    cfg.enabled = $('exEnabled').checked; cfg.vibrate = $('exVibrate').checked;
    cfg.sound = $('exSound').checked; cfg.systemNotify = $('exSys').checked;
    cfg.minScore = Number($('exMinScore').value) || 60;
    cfg.cooldownMin = Number($('exCooldown').value) || 120;
    extremePersistCfg(); toast('共振AI提醒设置已保存');
  }
  ['exEnabled', 'exVibrate', 'exSound', 'exSys', 'exMinScore', 'exCooldown']
    .forEach(function (id) { var n = $(id); if (n) n.onchange = bindCfg; });
  onEl('exTest', function () { extremeInjectTest(); });
}
function extremeInjectTest(sym) {
  sym = String(sym || (state.symbol === 'MAGMA' ? 'AKE' : 'MAGMA')).toUpperCase();
  var t = state.tickers[sym] || { symbol: sym, price: 1.0, change: -18, volume: 8000000 };
  var P = t.price > 0 ? t.price : 1.0, now = Date.now(), cs = [], p = P * 1.6;
  for (var i = 0; i < 120; i++) {
    var r = i < 90 ? 0.001 : -0.012, o = p; p = p * (1 + r);
    cs.push({ time: now - (120 - i) * 3600000, open: o,
      high: Math.max(o, p) * 1.003, low: Math.min(o, p) * 0.997,
      close: p, volume: i === 119 ? 4000 : 1000 });
  }
  var res = { symbol: sym, price: P, change: t.change, volume: t.volume, at: now,
    injected: true,
    res: CRExtreme.resonance({ candles: cs, fundingPct8h: -0.05, oiChangePct: 25,
      change24hPct: -15, wick: { kind: '下插针', score: 85 },
      liquidations: { available: true, shortUsd: 100000, longUsd: 3000000 },
      oiUsd: 100000000 }) };
  res.ai = extremeAiAnalysis(res);
  extremeState.results[sym] = res;
  showExtremeAlert(res, res.ai);
  if (state.view === 'extreme') renderExtreme();
  return res;
}
window.extremeScan = extremeScan; window.renderExtreme = renderExtreme;
window.extremeInjectTest = extremeInjectTest;
window.CRExtremeDebug = { state: function () { return extremeState; },
  scan: extremeScan, inject: extremeInjectTest, render: renderExtreme };

/* ── 🧭周期仪表盘 ── */
var cycleState = { items: null, at: 0, loading: false, note: '尚未加载' };
/* 周期源核实(2027-01-01)：bitcoin-data.com免费API无CORS浏览器拉不到，
 * 改 CoinMetrics Community 免费API（CORS*）：MVRV直取，NUPL=1-1/MVRV
 * 公式推导，Puell=当日发行USD/365日均值，Mayer=价/200日均线；
 * SOPR无免费CORS源标未知。 */
/* v3.63 周期核心指标：缺任一不许锁6小时缓存，下次进入重试失败项 */
function cycleCoreOk(items) {
  if (!Array.isArray(items)) return false;
  return ['mvrv', 'puell', 'mayer', 'fng'].every(function (k) {
    var it = items.filter(function (x) { return x.key === k; })[0];
    return it && it.value != null;
  });
}
async function cycleFetch() {
  if (cycleState.loading) return;
  var cached = load('chainradar.cycle.v1', null);
  if (cached && Date.now() - cached.at < 6 * 3600000 && cycleCoreOk(cached.items)) {
    cycleState.items = cached.items; cycleState.at = cached.at;
    cycleState.note = '缓存数据（6小时内）· ' + timeStr(cached.at) + ' 拉取';
    return;
  }
  cycleState.loading = true;
  try { /* v3.63 finally 复位 loading，任一环节抛错不许永久卡加载中 */
  var items = [];
  function defOf(k) {
    return CRExtreme.CYCLE_DEFS.filter(function (d) { return d.key === k; })[0];
  }
  function pushItem(key, value, date, at, source, unknown) {
    var def = defOf(key);
    var zone = value != null ? CRExtreme.cycleZone(def, value) : null;
    items.push({ key: key, name: def.name, desc: def.desc, value: value,
      date: date, at: at, zone: zone ? zone.label : '未知',
      score: zone ? zone.score : null, source: source, unknown: unknown || null });
  }
  var cmError = null, rows = null;
  try {
    var start = new Date(Date.now() - 400 * 86400000).toISOString().slice(0, 10);
    var url = 'https://community-api.coinmetrics.io/v4/timeseries/asset-metrics' +
      '?assets=btc&metrics=CapMVRVCur,IssTotUSD,PriceUSD&frequency=1d' +
      '&start_time=' + start + '&page_size=10000';
    var ctrlC = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timerC = ctrlC ? setTimeout(function () { ctrlC.abort(); }, 10000) : null;
    var resp;
    try { resp = await fetch(url, ctrlC ? { signal: ctrlC.signal } : undefined); }
    finally { if (timerC) clearTimeout(timerC); }
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    var json = await resp.json();
    rows = (json && json.data) || [];
    if (!rows.length) throw new Error('无数据点');
  } catch (e) { cmError = (e && e.message) || '网络受限'; }
  if (rows && rows.length) {
    var last = rows[rows.length - 1];
    var lastDate = String(last.time || '').slice(0, 10);
    var lastAt = Date.parse(last.time);
    var mvrv = num(last.CapMVRVCur);
    pushItem('mvrv', mvrv, lastDate, lastAt, 'CoinMetrics Community免费API',
      mvrv == null ? '最新点无MVRV值' : null);
    pushItem('nupl', mvrv > 0 ? 1 - 1 / mvrv : null, lastDate, lastAt,
      '由MVRV公式推导 NUPL=1-1/MVRV（CoinMetrics数据）',
      mvrv > 0 ? null : 'MVRV缺失无法推导');
    var iss = rows.map(function (r) { return num(r.IssTotUSD); })
      .filter(function (v) { return v != null && v > 0; });
    var puell = iss.length >= 300
      ? iss[iss.length - 1] / (iss.slice(-365).reduce(function (a, b) { return a + b; }, 0) /
          Math.min(365, iss.length)) : null;
    pushItem('puell', puell, lastDate, lastAt,
      'CoinMetrics发行USD推导（当日/365日均值，样本' + iss.length + '天）',
      puell == null ? '发行数据不足300天' : null);
    var prices = rows.map(function (r) { return num(r.PriceUSD); })
      .filter(function (v) { return v != null && v > 0; });
    var mayer = prices.length >= 200
      ? prices[prices.length - 1] / (prices.slice(-200)
          .reduce(function (a, b) { return a + b; }, 0) / 200) : null;
    pushItem('mayer', mayer, lastDate, lastAt,
      'CoinMetrics价格推导（价/200日均线，样本' + prices.length + '天）',
      mayer == null ? '价格数据不足200天' : null);
  } else {
    ['mvrv', 'nupl', 'puell', 'mayer'].forEach(function (k) {
      pushItem(k, null, null, null, 'CoinMetrics Community免费API',
        '拉取失败：' + cmError);
    });
  }
  pushItem('sopr', null, null, null, '无免费CORS源',
    'SOPR免费源(bitcoin-data)无CORS浏览器拉不到、Glassnode付费，标未知不编造');
  try {
    var fg = window.DataAPI && DataAPI.getFearGreed
      ? await Promise.race([DataAPI.getFearGreed(2),
          new Promise(function (_, rej) {
            setTimeout(function () { rej(new Error('恐惧贪婪请求超时10秒')); }, 10000); })])
      : null;
    if (fg && fg.value != null) {
      var fdef = defOf('fng');
      var fzone = CRExtreme.cycleZone(fdef, fg.value);
      items.push({ key: 'fng', name: fdef.name, desc: fdef.desc, value: fg.value,
        date: fg.updatedAt ? dateTimeStr(fg.updatedAt) : null, at: fg.updatedAt,
        zone: fzone.label + (fg.labelZh ? '（' + fg.labelZh + '）' : ''),
        score: fzone.score, source: 'alternative.me 免费API' });
    } else throw new Error('恐惧贪婪暂不可用');
  } catch (e) {
    pushItem('fng', null, null, null, 'alternative.me 免费API',
      '拉取失败：' + ((e && e.message) || '网络受限'));
  }
  var btc = state.tickers.BTC || {};
  var basis = num(btc.premiumPct);
  pushItem('basis', basis, basis != null ? timeStr(Date.now()) : null,
    basis != null ? Date.now() : null, 'Hyperliquid永续溢价（基差近似口径）',
    basis == null ? 'BTC溢价数据暂未就绪' : null);
  items.push({ key: 'netflow', name: '交易所净流', value: null, zone: '未知',
    score: null, source: '无免费源（CryptoQuant/Glassnode付费）',
    desc: 'BTC进出交易所净流量：净流入偏卖压、净流出偏囤币',
    unknown: '免费源核实无可用接口，标未知不编造；接付费源后可启用' });
  cycleState.items = items; cycleState.at = Date.now();
  cycleState.note = timeStr(Date.now()) + ' 拉取（日频指标有滞后，看每卡数据日期）' +
    (cycleCoreOk(items) ? '' : ' · ⚠核心指标有缺失，不锁6小时缓存，下次进入自动重试');
  save('chainradar.cycle.v1', { at: cycleState.at, items: items });
  } finally { cycleState.loading = false; }
}
function enterCycle() {
  renderCycle();
  cycleFetch().then(function () { if (state.view === 'cycle') renderCycle(); });
}
function renderCycle() {
  var el = $('cycleBody'); if (!el || !window.CRExtreme) return;
  var items = cycleState.items || [];
  var comp = CRExtreme.cycleComposite(items);
  var cards = items.map(function (it) {
    var age = it.at ? launchAgeText(it.at) : '';
    var val = it.value == null ? '未知'
      : it.key === 'fng' ? String(it.value)
      : it.key === 'basis' ? it.value.toFixed(4) + '%'
      : it.value.toFixed(it.key === 'nupl' || it.key === 'sopr' ? 3 : 2);
    return '<div class="launch-card" style="cursor:default">' +
      '<div class="lc-top"><span class="lc-sym">' + esc(it.name) + '</span>' +
      '<span class="lc-stage">' + esc(it.zone) + '</span>' +
      '<span class="lc-score">' + esc(val) + '</span></div>' +
      '<div class="lc-ev"><div>' + esc(it.desc) + '</div>' +
      (it.unknown ? '<div>? ' + esc(it.unknown) + '</div>' : '') + '</div>' +
      '<div class="lc-unk">来源 ' + esc(it.source) +
      (it.date ? ' · 数据日期 ' + esc(it.date) : '') +
      (age ? ' · ' + age : '') + '</div></div>';
  }).join('');
  el.innerHTML = '<div class="launch-wrap">' +
    '<div class="launch-head"><h2>🧭周期仪表盘 <span class="ver-badge">v3.63</span></h2>' +
    '<span class="muted small">BTC现在在周期什么位置：MVRV/NUPL/SOPR/Puell/Mayer/恐惧贪婪/基差，免费源标来源与数据年龄，拿不到标未知。</span>' +
    '<button class="btn sm" id="cycleRefresh" style="margin-left:auto">' +
    (cycleState.loading ? '加载中…' : '刷新周期数据') + '</button></div>' +
    '<div class="launch-concl"><b>周期分 ' +
    (comp.score == null ? '未知' : comp.score + ' / 100 · ' + comp.label) +
    '</b>（覆盖 ' + comp.coverage + '）' +
    '<div class="muted small" style="margin-top:4px">' + esc(comp.note) +
    '<br>' + esc(cycleState.note) +
    '<br>用法：周期分低=历史底部区适合分批布局观察、高=顶部区注意减仓保命；是位置不是信号，不单独下单。</div></div>' +
    '<div class="launch-grid">' + (cards ||
      '<p class="muted">正在加载周期指标…</p>') + '</div></div>';
  onEl('cycleRefresh', function () {
    save('chainradar.cycle.v1', null); cycleState.items = null;
    cycleFetch().then(function () { renderCycle(); }); renderCycle();
  });
}
window.renderCycle = renderCycle; window.cycleFetch = cycleFetch;






function showSignalAlert(a, isTest) {
  var cfg = signalAlerter ? signalAlerter.config() : {};
  /* 全行情信号提醒：币种+方向+强度+价格，点击跳K线；震动按强度分级可关 */
  var px = a.price != null ? a.price : (state.tickers[a.symbol] && state.tickers[a.symbol].price);
  var level = a.strength >= 90 ? 3 : a.strength >= 80 ? 2 : 1;
  var title = a.type === 'anomaly' ? a.symbol + ' 异动提醒' + (px != null ? ' · ' + fmtPrice(px) : '')
    : a.symbol + ' ' + a.direction + '信号 强度' + a.strength + (px != null ? ' · 价格 ' + fmtPrice(px) : '');
  var body = dateTimeStr(a.time) + ' · ' + a.basis + ' · 点开加入多图K线';
  try { var hz1 = huntFresh(a.symbol);
    if (hz1 && hz1.tooClose) body += ' · ⚠猎杀区太近·风险高（' + hz1.nearest.name + ' ' +
      hz1.nearest.distPct.toFixed(2) + '%）：' + hz1.waitText;
    else if (hz1 && hz1.nearest) body += ' · 最近猎杀区 ' + hz1.nearest.name + ' ' +
      hz1.nearest.distPct.toFixed(2) + '% 强度' + hz1.nearest.strength;
    var comp1 = hz1 && hz1.comp;
    if (comp1) body += ' · AI综合强度' + comp1.score + ' ' + comp1.dir + '（证据分非胜率）分项：' +
      comp1.parts.map(function (pt) { return pt.name + (pt.dir === 'long' ? '多+' : pt.dir === 'short' ? '空+' : '') + pt.pts; }).join(' ') +
      (comp1.conflicts.length ? ' 冲突：' + comp1.conflicts.join('；') : '') +
      ' 触发：' + comp1.trigger + (comp1.invalidation ? ' 失效位' + fmtPrice(comp1.invalidation) : '');
  } catch (e) {}
  if (!isTest) pushAlert('[' + (a.type === 'anomaly' ? '全行情异动' : '做多做空提醒') + '] ' + title + '：' + a.basis, a.symbol);
  if (cfg.banner !== false || isTest) {
    /* v3.51 信号提醒改右侧小卡堆叠：一行币种/方向/强度/价格，详情折叠，
       点卡加入多图；不再上方中央大卡挡行情。最多堆4张，12秒自动消失。 */
    ensureSideStack();
    var box = $('signalBanner'); box.hidden = false;
    var card = document.createElement('div');
    card.className = 'sb-card' + (level >= 3 ? ' sb-urgent' : '');
    card.innerHTML = '<button class="sb-close" aria-label="关闭">✕</button>' +
      '<div class="sb-title ' + (a.direction === '做多' ? 'dir-long' : 'dir-short') + '">' +
      esc(title) + '</div><button class="sb-more" title="展开详情">详情▾</button>' +
      '<div class="sb-sub" hidden>' + esc(body) + '</div>';
    box.appendChild(card);
    while (box.children.length > 4) box.removeChild(box.firstChild);
    card.onclick = function () { card.remove(); if (!box.children.length) box.hidden = true;
      addAlertToMultiChart(a); };
    card.querySelector('.sb-close').onclick = function (e) { e.stopPropagation();
      card.remove(); if (!box.children.length) box.hidden = true; };
    card.querySelector('.sb-more').onclick = function (e) { e.stopPropagation();
      var sub = card.querySelector('.sb-sub'); sub.hidden = !sub.hidden; };
    setTimeout(function () { card.remove();
      if (!box.children.length) box.hidden = true; }, 12000);
  }
  if (cfg.sound !== false) {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (AC) { var ctx = showSignalAlert._ctx || (showSignalAlert._ctx = new AC());
        var o = ctx.createOscillator(), g = ctx.createGain();
        o.frequency.value = a.direction === '做多' ? 880 : 520;
        g.gain.setValueAtTime(0.12, ctx.currentTime);
        g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
        o.connect(g); g.connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.36); }
    } catch (e) {}
  }
  if (cfg.vibrate !== false && navigator.vibrate &&
      !(window.CR314 && CR314.vibrateOn && !CR314.vibrateOn(level))) {
    var pat = level >= 3 ? [300, 100, 300, 100, 300] : level === 2 ? [180, 80, 180] : [60];
    try { navigator.vibrate(pat); } catch (e) {} }
  if (cfg.systemNotify !== false && window.ChainRadarNative && ChainRadarNative.notify) {
    try { ChainRadarNative.notify(title, body, a.symbol); } catch (e) {}
  } else if (cfg.systemNotify !== false && typeof Notification !== 'undefined') {
    /* v3.32 电脑系统通知点击跳K线：旧版只弹通知没绑onclick，点了没反应。
       点击→关通知+窗口置前（桌面版经 preload 恢复最小化）+跳该币K线图。 */
    var fireNotify = function () {
      try {
        var n = new Notification(title, { body: body, tag: 'cr-signal-' + a.symbol });
        n.onclick = function () {
          try { n.close(); } catch (e) {}
          try { window.focus(); } catch (e) {}
          if (window.ChainRadarDesktop && ChainRadarDesktop.focusWindow) {
            try { ChainRadarDesktop.focusWindow(); } catch (e) {}
          }
          addAlertToMultiChart(a);
        };
      } catch (e) {}
    };
    if (Notification.permission === 'granted') fireNotify();
    else if (Notification.permission === 'default' && Notification.requestPermission) {
      try {
        Notification.requestPermission().then(function (p) { if (p === 'granted') fireNotify(); });
      } catch (e) {}
    }
  }
}
window.showSignalAlert = showSignalAlert;
function signalAlertTick() {
  if (!signalAlerter || !state.tickerList.length) return;
  var alerts = signalAlerter.check(state.tickerList, state.watchlist, Date.now());
  var anoms = signalAlerter.checkAnomalies ? signalAlerter.checkAnomalies(state.tickerList, state.watchlist, Date.now()) : [];
  alerts.slice(0, 3).forEach(function (a) { showSignalAlert(a); });
  anoms.slice(0, 2).forEach(function (a) { showSignalAlert(a); });
  renderCoinMonitor();
  if (alerts.length && state.bottomTab === 'klineopt') renderKlineOpt();
}

/* ── v3.14 盘中实时信号：WS 价驱动，不等收盘/不等45s轮询 ──
 * 延迟根源（旧）：K线45s轮询重拉+15s缓存+标注只在重拉时按收盘K算，
 * 1h周期信号最迟可晚约一根K线。现：WS tick 节流1.5s重算形成中K线，
 * 预信号标「形成中」立即标注+提醒，收盘确认升级，跌回阈值/超时自动过期。 */
var liveTracker = null, liveSigAt = 0, liveLower = { at: 0, period: '', signal: null, resonance: null };
var LOWER_PERIOD = { '3m': '1m', '5m': '1m', '15m': '5m', '30m': '5m', '1h': '15m', '4h': '1h', '1d': '4h' };
function liveAgeText(ms) {
  if (ms == null || !isFinite(ms)) return '';
  var sec = Math.max(0, Math.round(ms / 1000));
  return sec < 60 ? sec + '秒前' : Math.round(sec / 60) + '分钟前';
}
function renderLiveSigBar(sig) {
  var el = $('liveSigBar'); if (!el) return;
  if (!state.aiSignals || !sig || sig.state === 'none' || !sig.marker) { el.hidden = true; el.innerHTML = ''; return; }
  var m = sig.marker, forming = sig.state === 'forming';
  var res = liveLower.resonance;
  el.hidden = false;
  el.className = 'live-sig-bar ' + (sig.direction === '做多' ? 'lsb-long' : 'lsb-short') +
    (forming ? ' lsb-forming' : ' lsb-confirmed');
  el.innerHTML = '<b>' + esc(state.symbol) + ' ' + esc(state.period) + ' ' +
    (sig.direction === '做多' ? '▲做多' : '▼做空') + ' ' + sig.strength + '</b>' +
    '<span class="lsb-state">' + (forming ? '形成中·未收盘' : '已确认') + '</span>' +
    (sig.counterTrend ? '<span class="lsb-state">逆势</span>' : '') +
    (res && res.resonant ? '<span class="lsb-state">' + esc(res.label || '多周期共振') + '</span>' : '') +
    (res && res.conflict ? '<span class="lsb-state">小周期反向·谨慎</span>' : '') +
    '<span class="lsb-meta num">触发 ' + timeStr(m.triggerTime || Date.now()) +
    ' · ' + liveAgeText(Date.now() - (m.triggerTime || Date.now())) +
    ' · 现价 ' + fmtPrice(sig.price) + '</span>' +
    (forming ? '<span class="lsb-meta">预信号可能随收盘消失，误报风险高于确认信号</span>' : '');
  el.onclick = function () { openAiSignalDetail(m); };
}
function liveAlertEvent(ev) {
  var m = ev.marker; if (!m) return;
  var cfg = signalAlerter ? signalAlerter.config() : {};
  if (cfg.enabled === false) return;
  if (cfg.scope === 'watch' && state.watchlist.indexOf(state.symbol) < 0) return;
  if (cfg.scope === 'single' && !(signalAlerter && signalAlerter.isMonitored(state.symbol))) return;
  if (m.strength < (cfg.threshold || 75)) return;
  showSignalAlert({ symbol: state.symbol, direction: m.direction, strength: m.strength,
    time: m.triggerTime || Date.now(),
    basis: (ev.type === 'forming' ? '盘中预信号（形成中，未收盘可能消失）' : '收盘确认信号') +
      ' · ' + state.period + ' · 触发后' + liveAgeText(Date.now() - (m.triggerTime || Date.now())) +
      ' · ' + ((m.trigger && m.trigger.conditions && m.trigger.conditions[0]) || '') });
}
async function refreshLowerPeriodSignal() {
  var lp = LOWER_PERIOD[state.period];
  if (!lp || !window.CRAnalysis || !CRAnalysis.liveTimingSignal) { liveLower.resonance = null; return; }
  if (Date.now() - liveLower.at < 60000 && liveLower.period === lp) return;
  liveLower.at = Date.now(); liveLower.period = lp;
  var sym = state.symbol;
  var raw = await safe(function () { return API.getKlines(sym, lp, 200, {}); }, null);
  if (sym !== state.symbol) return;
  var cs = normCandles(raw);
  if (!cs.length) return;
  var px = state.tickers[sym] && state.tickers[sym].price;
  liveLower.signal = CRAnalysis.liveTimingSignal(cs,
    { threshold: state.kopt.threshold, period: lp, now: Date.now(), livePrice: px });
}
function liveSignalTick(price, force) {
  if (!window.CRAnalysis || !CRAnalysis.createLiveSignalTracker) return;
  var now = Date.now();
  if (!force && now - liveSigAt < 1500) return;
  liveSigAt = now;
  if (!state.candles || state.candles.length < 30) return;
  if (!liveTracker) liveTracker = CRAnalysis.createLiveSignalTracker({ threshold: state.kopt.threshold });
  var px = price != null ? price : (state.tickers[state.symbol] || {}).price;
  var out = liveTracker.update({ symbol: state.symbol, period: state.period,
    candles: state.candles, price: px, now: now });
  if (!out) return;
  var sig = out.signal;
  /* 多周期共振：小周期先行提示，大周期同向升级 */
  refreshLowerPeriodSignal();
  if (CRAnalysis.multiPeriodResonance && sig && liveLower.signal) {
    liveLower.resonance = CRAnalysis.multiPeriodResonance([
      { period: liveLower.period, direction: liveLower.signal.direction,
        strength: liveLower.signal.strength, state: liveLower.signal.state },
      { period: state.period, direction: sig.direction, strength: sig.strength, state: sig.state }]);
  } else liveLower.resonance = null;
  var prevKey = state.liveMarker ? state.liveMarker.time + state.liveMarker.direction + state.liveMarker.forming : '';
  state.liveMarker = sig && sig.marker ? sig.marker : null;
  state.liveSignal = sig;
  (out.events || []).forEach(function (ev) {
    if (ev.type === 'forming' || ev.type === 'confirmed') liveAlertEvent(ev);
  });
  renderLiveSigBar(sig);
  var nextKey = state.liveMarker ? state.liveMarker.time + state.liveMarker.direction + state.liveMarker.forming : '';
  if (nextKey !== prevKey) applyChart(0);
}
function liveCandleBoundaryCheck() {
  /* 跨周期边界立即重拉K线，不等45s轮询 */
  if (!window.CRAnalysis || !CRAnalysis.periodMs || !state.candles.length) return;
  var pm = CRAnalysis.periodMs(state.period); if (!pm) return;
  var last = state.candles[state.candles.length - 1];
  var t = last.time < 1e12 ? last.time * 1000 : last.time;
  if (Date.now() >= t + pm && Date.now() - (liveCandleBoundaryCheck._at || 0) > 10000) {
    liveCandleBoundaryCheck._at = Date.now();
    loadChart(0).then(function () { liveSignalTick(null, true); });
  }
}

function renderAnalysis() {
  var el = $('bp-analysis'); if (!el || !window.CRAnalysis) return;
  renderHealth();
  var A = window.CRAnalysis;
  var head = '<div class="ana-head"><div class="seg ana-seg">' +
    '<button data-ana-tab="bug" class="' + (analysisTab === 'bug' ? 'on' : '') + '">Bug 总结</button>' +
    '<button data-ana-tab="opt" class="' + (analysisTab === 'opt' ? 'on' : '') + '">优化总结</button></div>' +
    '<span class="muted small">链上雷达 v3.62 · AI 自动分析 · 当前 ' + esc(state.symbol) + ' ' + esc(state.period) + ' · 本地规则引擎' +
    (aiConfig() && aiConfig().url ? '（已配置外部 AI，可点润色）' : '（未配置外部 AI，不联网）') + '</span>' +
    '<span class="spacer"></span><button class="btn sm" id="btnAnaExplain">AI 解读当前K线</button>' +
    '<button class="btn ghost sm" id="btnAnaRefresh">重新生成</button></div>' +
    '<div class="pane-card" style="margin-bottom:10px"><h3>' + esc(state.symbol) + ' ' + esc(state.period) +
    ' 当前图解读（v3.62）</h3><p class="ana-line" style="white-space:pre-line">' + esc(explainCurrentChart('解读当前K线图和币种')) + '</p></div>';
  var body = '';
  if (analysisTab === 'bug') {
    var s = A.store.summarize(), h = s.health;
    body = '<div class="ana-grid"><div class="pane-card ana-main"><h3>AI 自动分析 · App Bug 总结' +
      helpBtn('bug-summary') + '<span class="tag ' + (h.level === 'ok' ? 'on' : 'off') + '">健康：' + esc(h.label) + '</span></h3>' +
      '<p class="ana-conclusion">' + esc(s.conclusion) + '</p>' +
      '<div class="ana-stats num"><span>问题类 <b>' + s.groups.length + '</b></span><span>累计 <b>' + h.totalCount +
      '</b> 次</span><span>严重 <b>' + h.severe + '</b> 类</span><span>重要 <b>' + h.important + '</b> 类</span>' +
      Object.keys(s.byModule).map(function (m) { return '<span>' + esc(m) + ' <b>' + s.byModule[m] + '</b></span>'; }).join('') + '</div>' +
      feedbackBarHTML() +
      analysisShareBar('bug') +
      '<div class="btn-row"><button class="btn ghost sm" id="btnAnaMark">手动标记一个问题</button>' +
      '<button class="btn ghost sm" id="btnAnaClear">清空 Bug 日志</button>' +
      (aiConfig() && aiConfig().url ? '<button class="btn ghost sm" id="btnAnaAiBug">用外部 AI 润色总结</button>' : '') + '</div>' +
      (analysisAiNote ? '<p class="ana-ai-note">' + esc(analysisAiNote) + '</p>' : '') + '</div>' +
      '<div class="pane-card ana-list"><h3>问题清单（建议修复顺序）</h3>' +
      (s.fixOrder.length ? s.fixOrder.slice(0, 30).map(function (f) {
        var g = s.groups[f.order - 1];
        return '<div class="ana-item"><span class="ana-sev ' + (f.severity === '严重' ? 'bad' : f.severity === '重要' ? 'warn' : '') +
          '">' + esc(f.severity) + '</span><div><b>' + esc(f.module) + '</b> · ' + esc(f.message) +
          '<small class="num">×' + f.count + ' · 最近 ' + A.fmtTime(g.lastAt) + ' · 首次 ' + A.fmtTime(g.firstAt) + '</small>' +
          '<small>可能原因：' + esc(f.cause) + ' 临时绕过：' + esc(f.workaround) + '</small></div></div>';
      }).join('') : '<p class="muted small">暂未记录到错误。JS 异常、接口失败、连接断开、卡顿会自动收集到这里。</p>') +
      '</div>' + (s.fixedArchived && s.fixedArchived.length
        ? '<details class="pane-card" style="margin-top:10px"><summary>已修复归档（' + s.fixedArchived.length +
          ' 类，不再反馈）</summary>' + s.fixedArchived.map(function (g) {
            return '<p class="ana-line muted">' + esc(g.message) + ' ×' + g.count + '，最近 ' +
              A.fmtTime(g.lastAt) + '（旧版遗留，已修复）</p>'; }).join('') + '</details>' : '') + '</div>';
  } else {
    var o = currentOptimization();
    body = '<div class="ana-grid"><div class="pane-card ana-main"><h3>AI 自动分析 · 加密货币优化总结' +
      helpBtn('crypto-optimize') + '<span class="tag">' + esc(o.symbol) + ' · ' + esc(o.regime.label) + '</span></h3>' +
      '<p class="ana-conclusion">' + esc(o.headline) + '</p>' +
      '<div class="ana-stats num"><span>信号方向分（-100~+100） <b>' + (o.signalScore == null ? '--' : o.signalScore) +
      '</b></span><span>可信度 <b>' + (o.credibility == null ? '--' : o.credibility) +
      '</b></span><span>风险 <b>' + (o.risk == null ? '--' : o.risk) + '</b></span>' +
      (o.paperSummary ? '<span>模拟 <b>' + o.paperSummary.totalTrades + ' 笔</b></span><span>胜率 <b>' +
        (o.paperSummary.winRate == null ? '--' : o.paperSummary.winRate.toFixed(1) + '%') +
        '</b></span><span>回撤 <b>' + (o.paperSummary.maxDrawdownPct == null ? '--' :
        o.paperSummary.maxDrawdownPct.toFixed(1) + '%') + '</b></span>' : '') + '</div>' +
      '<div class="ana-factors">' + o.factors.map(function (f) {
        return '<span class="factor-chip ' + (f.value > 10 ? 'pos' : f.value < -10 ? 'neg' : '') + '">' +
          esc(f.name) + ' <b>' + (f.value == null ? '--' : (f.value > 0 ? '+' : '') + f.value) + '</b></span>'; }).join('') + '</div>' +
      (o.rankingAvailable ? '<p class="ana-line"><b>强：</b>' + o.strong.map(function (t) {
          return esc(t.symbol) + ' ' + t.change.toFixed(1) + '%'; }).join(' · ') +
        '<br><b>弱：</b>' + o.weak.map(function (t) { return esc(t.symbol) + ' ' + t.change.toFixed(1) + '%'; }).join(' · ') +
        '<small class="muted">（24h 涨跌+成交额口径）</small></p>'
        : '<p class="ana-line muted">多币种数据不足，暂不做强弱排行。</p>') +
      o.consistency.concat(o.conflicts).map(function (x) { return '<p class="ana-line">' + esc(x) + '</p>'; }).join('') +
      o.risks.map(function (x) { return '<p class="ana-line warn-tx">' + esc(x) + '</p>'; }).join('') +
      (o.missing.length ? '<p class="ana-line muted">数据不足（未编造）：缺 ' + esc(o.missing.join('、')) + '</p>' : '') +
      analysisShareBar('opt') +
      '<p class="muted small" style="margin-top:8px">仅供分析参考，不承诺收益；默认模拟，不要靠交易还债。' +
      '参数建议只能应用到模拟盘/提醒阈值，真实交易参数不会自动改。</p>' +
      (analysisAiNote ? '<p class="ana-ai-note">' + esc(analysisAiNote) + '</p>' : '') + '</div>' +
      '<div class="pane-card ana-list"><h3>参数优化建议（确认后才应用）</h3>' +
      (o.suggestions.length ? o.suggestions.map(function (sg, i) {
        return '<div class="ana-item"><div style="flex:1"><b>' + esc(sg.title) + '</b>：' + esc(sg.current) +
          ' → <b>' + esc(sg.proposed) + '</b><small>依据：' + esc(sg.basis) + '</small>' +
          '<small>预期：' + esc(sg.expected) + ' 风险：' + esc(sg.risk) + '</small></div>' +
          '<button class="btn sm" data-ana-apply="' + i + '">应用到' +
          (sg.apply.type === 'reminder' ? '提醒' : '模拟盘') + '</button></div>';
      }).join('') : '<p class="muted small">暂无需要调整的参数建议（数据不足或参数已在合理范围）。先跑模拟积累样本再刷新。</p>') +
      '</div></div>';
  }
  el.innerHTML = head + body;
  $$('#bp-analysis [data-ana-tab]').forEach(function (b) { b.onclick = function () {
    analysisTab = b.dataset.anaTab; analysisAiNote = ''; renderAnalysis(); }; });
  onEl('btnAnaRefresh', function () { analysisAiNote = ''; renderAnalysis(); toast('总结已重新生成'); });
  bindFeedbackBar();
  onEl('btnAnaExplain', function () { openAgent(); });
  $$('#bp-analysis [data-ana-share]').forEach(function (b) { b.onclick = function () {
    var kind = b.dataset.anaShare;
    shareToAmani(kind === 'bug' ? '链上雷达 Bug 总结（请优化下一版）' : '链上雷达加密货币优化总结（请优化下一版）',
      kind === 'bug' ? bugReportText() : optReportText()); }; });
  $$('#bp-analysis [data-ana-copy]').forEach(function (b) { b.onclick = function () {
    copyText(b.dataset.anaCopy === 'bug' ? bugReportText() : optReportText()); }; });
  $$('#bp-analysis [data-ana-export]').forEach(function (b) { b.onclick = function () {
    var kind = b.dataset.anaExport;
    downloadText('链上雷达-' + (kind === 'bug' ? 'Bug总结' : '优化总结') + '-v3.62.md',
      kind === 'bug' ? bugReportText() : optReportText()); }; });
  if ($('btnAnaMark')) $('btnAnaMark').onclick = function () {
    var t = window.prompt('简单说一下哪里有问题（如：点下单没反应、K线重叠）：', '');
    if (t) { window.CRAnalysis.store.markManual(t); renderAnalysis(); toast('已标记，会进 Bug 总结'); } };
  if ($('btnAnaClear')) $('btnAnaClear').onclick = function () {
    if (window.confirm('清空全部 Bug 日志？清空后健康状态恢复正常。')) {
      window.CRAnalysis.store.clear(); analysisAiNote = ''; renderAnalysis(); toast('Bug 日志已清空'); } };
  if ($('btnAnaAiBug')) $('btnAnaAiBug').onclick = async function () {
    toast('正在用已配置的外部 AI 润色（只发脱敏总结）…');
    var r = await externalAI('请把以下 App Bug 总结润色成更清晰的修复清单，不要编造新问题：\n' + bugReportText(), { manual: true });
    analysisAiNote = r ? '外部 AI 润色：' + r : '外部 AI 调用失败，已保留本地规则总结。';
    renderAnalysis(); };
  $$('#bp-analysis [data-ana-apply]').forEach(function (b) { b.onclick = function () {
    var sg = lastOptimization && lastOptimization.suggestions[Number(b.dataset.anaApply)];
    if (!sg) return;
    if (!window.confirm('确认应用到' + (sg.apply.type === 'reminder' ? '提醒阈值' : '模拟盘') + '？\n' +
      sg.title + '：' + sg.current + ' → ' + sg.proposed + '\n真实交易参数不会被改动。')) return;
    if (sg.apply.type === 'reminder') {
      settings.largeUsd = sg.apply.patch.largeUsd; persist();
      if ($('largeThreshold')) $('largeThreshold').value = String(settings.largeUsd);
      renderTapeTrades();
    } else {
      var m = copyMod();
      if (m && m.paper && m.paper.configure) m.paper.configure(sg.apply.patch);
      else { toast('模拟盘模块暂不可用，未应用'); return; }
    }
    toast('已应用：' + sg.title + '（仅模拟/提醒）');
    refreshCopyUI(); renderAnalysis();
  }; });
}

function refreshCopyUI() {
  renderPositions(); renderPaper(); renderAuto(); renderRisk(); renderReview(); renderLogs();
  var st = copyState();
  var auto = (st && st.auto) || {}, paper = (st && st.paper) || {};
  var running = !!(auto.enabled || paper.running);
  var el = $('copyStatus'); if (!el) return;
  el.textContent = '跟单：' + (!copyMod() ? '模块暂不可用'
    : auto.enabled ? '自动运行中（' + (auto.mode === 'real' ? '真实通道' : '模拟') + '）'
    : paper.running ? '模拟运行中' : auto.halted ? '已熔断/全停' : '未启动');
  el.classList.toggle('running', running);
}
/* v3.62 底部14页签退役：旧 setBottomTab 深链兼容映射到新版块+子页签，
   只搬入口不动引擎/账本 key，pane id 原样保留。 */
var BOTTOM_MAP = {
  positions: ['copy', 'positions'], paper: ['copy', 'paper'], auto: ['copy', 'auto'],
  risk: ['copy', 'positions'], order: ['trade', null], flow: ['news', 'flow'],
  alerts: ['news', 'alerts'], news: ['news', 'news'], analysis: ['analysis', 'analysis'],
  advisor: ['analysis', 'advisor'], pro: ['analysis', 'pro'], review: ['decision', null],
  logs: ['mine', null], klineopt: ['klineopt', null]
};
function activateSubtab(view, sub) {
  if (!sub) return;
  var bar = document.querySelector('[data-subtabs="' + view + '"]');
  if (bar) bar.querySelectorAll('[data-subtab]').forEach(function (b) {
    b.classList.toggle('on', b.dataset.subtab === sub); });
  var viewEl = $(view + 'View');
  if (viewEl) viewEl.querySelectorAll('[data-subpane]').forEach(function (pn) {
    pn.classList.toggle('sub-on', pn.dataset.subpane === sub); });
  state.subtab = state.subtab || {}; state.subtab[view] = sub;
}
function bindSubtabs() {
  $$('[data-subtabs]').forEach(function (bar) {
    if (bar._bound) return; bar._bound = true;
    var view = bar.dataset.subtabs;
    bar.querySelectorAll('[data-subtab]').forEach(function (b) {
      b.onclick = function () {
        activateSubtab(view, b.dataset.subtab);
        if (view === 'news' && b.dataset.subtab === 'news') renderNews();
        if (view === 'news' && b.dataset.subtab === 'flow') renderFlow();
        if (view === 'news' && b.dataset.subtab === 'alerts') { state.unread = 0; renderAlertBadges(); renderAlertsPane(); }
        if (view === 'analysis' && b.dataset.subtab === 'advisor') renderAdvisor();
        if (view === 'analysis' && b.dataset.subtab === 'analysis') renderAnalysis();
        if (view === 'analysis' && b.dataset.subtab === 'pro') renderPro();
        if (view === 'copy') refreshCopyUI();
        if (view === 'smart' && b.dataset.subtab === 'board') renderLeaders();
      };
    });
    var first = bar.querySelector('[data-subtab].on') || bar.querySelector('[data-subtab]');
    if (first) activateSubtab(view, first.dataset.subtab);
  });
}
function gotoView(view, sub) {
  if (isMobile()) setMobileTab(view); else setView(view);
  if (sub) activateSubtab(view, sub);
}
window.gotoView = gotoView;
function setBottomTab(tab) {
  state.bottomTab = tab; persist();
  var map = BOTTOM_MAP[tab] || ['terminal', null];
  gotoView(map[0], map[1]);
  if (tab === 'alerts') { state.unread = 0; renderAlertBadges(); renderAlertsPane(); }
  if (tab === 'news') renderNews();
  if (tab === 'flow') renderFlow();
  if (tab === 'analysis') renderAnalysis();
  if (tab === 'klineopt') renderKlineOpt();
  if (tab === 'pro') renderPro();
  if (tab === 'advisor') renderAdvisor();
  if (tab === 'review') renderReview();
  if (tab === 'logs') renderLogs();
  if (tab === 'order' || tab === 'auto') { var cm = copyMod();
    if (cm && cm.connection) cm.connection.connect().then(function () {
      if (state.bottomTab === 'auto') renderAuto(); }); }
  if (tab === 'order') otRender();
  otSetPolling(tab === 'order');
}

/* ── 视图 / 移动端 / 选币 ── */
function isMobile() { return window.innerWidth <= 768; }
/* v3.27 首页减法：机会/自选异动/风险 + 可信度/成绩单/费率表/证据/安全/叙事/回放 */
var replay324 = null, replayTimer = null;
function homeRows324() {
  return state.tickerList.map(function (t) {
    var ai = window.CRAnalysis ? CRAnalysis.scoreDirection(t) : {};
    return { symbol: t.symbol, price: t.price, change24h: t.change, volume24h: t.volume,
      fundingRatePct: t.fundingPct8h, openInterestUsd: t.oiUsd, aiScore: ai.strength, score: ai.score,
      direction: ai.direction, strength: ai.strength, source: t.source, updatedAt: state.tickersAt };
  });
}

/* ── v3.32 山寨只做空 · 80分证据门槛 · 多币并行模拟 ──
   只做空山寨（排除BTC/ETH/SOL/稳定/包装币）；80分是证据门槛不是80%胜率保证；
   >=80才报告/提醒/模拟开仓，<80只记影子。默认模拟，真实默认关、无真实下单路径。
   取数：Binance现货镜像+合约K线主动买卖量为主源，OKX逐笔/费率为备源/跨所源，
   OI/盘口/爆仓复用DataAPI；任一核心源缺失则覆盖率不足弃权，不编造。 */
settings.v329Source = settings.v329Source || 'auto'; /* auto|binance|okx 可切换主源 */
var v329 = { results: load('chainradar.v329.results', []), at: load('chainradar.v329.at', 0),
  error: '', running: false, query: '', sim: null, simError: '' };
(function initV329Sim() {
  if (!window.CRV329) { v329.simError = 'v3.32模块未加载'; return; }
  try {
    var saved = load('chainradar.v329.sim', null);
    v329.sim = CRV329.createMultiSim({}, saved);
  } catch (e) { v329.simError = '模拟账本校验失败，已保留原数据未覆盖：' + (e && e.message || e); }
})();
function v329Persist() {
  if (v329.sim) save('chainradar.v329.sim', v329.sim.serialize());
  save('chainradar.v329.results', v329.results.slice(0, 20));
  save('chainradar.v329.at', v329.at);
}
function v329Pair(sym) { /* 合约对：千倍币 1000PEPEUSDT */
  var k = { PEPE: '1000PEPE', SHIB: '1000SHIB', BONK: '1000BONK', FLOKI: '1000FLOKI',
    LUNC: '1000LUNC', XEC: '1000XEC', SATS: '1000SATS', RATS: '1000RATS' };
  return (k[sym] || sym) + 'USDT';
}
function v329SpotPair(sym) { /* v3.32：现货无 1000 前缀对（PEPEUSDT），旧版拿合约对查现货必失败 */
  return sym + 'USDT';
}
/* v3.51 网络降噪（正式并入源码，自动更新不再丢）：
   1) OKX跨所扫描熔断：连续2次源级失败打开，暂停2→4→8→16→30分钟，
      期间零请求、用上次成功缓存并在结果source里标明缓存/降级与年龄，
      到期只放一个探针。覆盖funding-rate与market/trades两条裸打路径。
   2) Binance无此币-1121缓存6小时：同交易对不再重复请求、不记Bug；
      502等真错误照抛不缓存。 */
var v329OkxCircuit = { fails: 0, opens: 0, openUntil: 0, probing: false, lastOkAt: 0 };
var v329OkxCache = {}; /* url -> {at,json} */
var v329BinanceNoSymbol = {}; /* pair -> until */
var V329_OKX_OPEN_MS = [2, 4, 8, 16, 30].map(function (m) { return m * 60 * 1000; });
function v329OkxNote() {
  var now = Date.now();
  if (v329OkxCircuit.openUntil > now) return 'OKX跨所源熔断降级中（约' +
    Math.max(1, Math.ceil((v329OkxCircuit.openUntil - now) / 60000)) +
    '分钟后单探针恢复，期间用缓存/其他源，不冒充实时）';
  return '';
}
async function v329FetchJsonCore(url) {
  var isOkx = /okx\.com/.test(url), isBinance = /binance\.(com|vision)/.test(url);
  var pairM = url.match(/[?&]symbol=([^&]+)/), pair = pairM ? decodeURIComponent(pairM[1]) : '';
  if (isBinance && pair && v329BinanceNoSymbol[pair] > Date.now()) {
    var ce = new Error('Binance无此交易对（-1121，已缓存不重复请求）');
    ce.code = 'BINANCE_NO_SYMBOL'; ce.cached = true; throw ce;
  }
  if (isOkx && v329OkxCircuit.openUntil > Date.now()) {
    var c0 = v329OkxCache[url];
    if (c0) { var j0 = JSON.parse(JSON.stringify(c0.json));
      j0.__staleAgeMs = Date.now() - c0.at; return j0; }
    var oe = new Error('OKX跨所源熔断降级中，未发请求');
    oe.code = 'OKX_CIRCUIT_OPEN'; oe.cached = true; throw oe;
  }
  if (isOkx && v329OkxCircuit.openUntil && v329OkxCircuit.openUntil <= Date.now()) {
    if (v329OkxCircuit.probing) { var pe = new Error('OKX探针进行中，未发请求');
      pe.code = 'OKX_CIRCUIT_OPEN'; pe.cached = true; throw pe; }
    v329OkxCircuit.probing = true;
  }
  var ctrl = window.AbortController ? new AbortController() : null;
  var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 6000) : null;
  try {
    var r = await fetch(url, ctrl ? { signal: ctrl.signal } : {});
    var j = null; try { j = await r.json(); } catch (e2) {}
    if (!r.ok) {
      var err = new Error('HTTP ' + r.status); err.status = r.status;
      err.apiCode = j && j.code;
      if (isBinance && r.status === 400 && Number(j && j.code) === -1121) {
        if (pair) v329BinanceNoSymbol[pair] = Date.now() + 6 * 3600 * 1000;
        err.code = 'BINANCE_NO_SYMBOL';
      }
      throw err;
    }
    if (isOkx) { v329OkxCircuit.fails = 0; v329OkxCircuit.opens = 0;
      v329OkxCircuit.openUntil = 0; v329OkxCircuit.probing = false;
      v329OkxCircuit.lastOkAt = Date.now(); v329OkxCache[url] = { at: Date.now(), json: j }; }
    return j;
  } catch (e) {
    if (isOkx && e && e.code !== 'BINANCE_NO_SYMBOL') {
      var counts = !(e.status === 400 || e.status === 404 || e.status === 422);
      v329OkxCircuit.probing = false;
      if (counts) {
        v329OkxCircuit.fails++;
        if (v329OkxCircuit.fails >= 2) {
          v329OkxCircuit.opens++;
          v329OkxCircuit.openUntil = Date.now() +
            V329_OKX_OPEN_MS[Math.min(v329OkxCircuit.opens - 1, V329_OKX_OPEN_MS.length - 1)];
        }
      }
      var c1 = v329OkxCache[url];
      if (c1 && v329OkxCircuit.openUntil > Date.now()) {
        var j1 = JSON.parse(JSON.stringify(c1.json));
        j1.__staleAgeMs = Date.now() - c1.at; return j1;
      }
    }
    throw e;
  } finally { if (timer) clearTimeout(timer); }
}
var v329Inflight = {}; /* v3.51 同URL并发合并，3个扫描worker不重复打同一请求 */
function v329FetchJson(url) {
  if (v329Inflight[url]) return v329Inflight[url];
  var p = v329FetchJsonCore(url).then(function (v) { delete v329Inflight[url]; return v; },
    function (e) { delete v329Inflight[url]; throw e; });
  v329Inflight[url] = p; return p;
}
window.__v329Net = { okxCircuit: v329OkxCircuit, binanceNoSymbol: v329BinanceNoSymbol,
  fetchJson: v329FetchJson, okxNote: v329OkxNote };
async function v329OkxDelta(instId) {
  var j = await v329FetchJson('https://www.okx.com/api/v5/market/trades?instId=' +
    encodeURIComponent(instId) + '&limit=500');
  var rows = (j && j.data || []).map(function (t) {
    return { side: t.side, price: num(t.px), sz: num(t.sz), time: num(t.ts) };
  });
  return CRV329.deltaFromTrades(rows);
}
async function v329ScanCandidate(cand) {
  var sym = cand.symbol, pair = v329Pair(sym), src = settings.v329Source;
  var spotWin = null, perpWin = null, spotDelta = null, perpDelta = null;
  var spotZ = null, perpZ = null, spotClose = null, change1h = null, change4h = null;
  var breakout = null, notes = [];
  if (src !== 'okx') {
    try {
      var spotK = await v329FetchJson('https://data-api.binance.vision/api/v3/klines?symbol=' +
        v329SpotPair(sym) + '&interval=5m&limit=96');
      var spotSeries = CRV329.deltaSeriesFromKlines(spotK);
      spotWin = CRV329.windowDelta(spotSeries, 12);
      if (spotWin) { spotDelta = spotWin.deltaNorm; spotZ = spotWin.z;
        spotClose = spotWin.lastClose; change1h = spotWin.changePct; breakout = spotWin.breakout; }
      if (spotSeries.length >= 49) {
        var a = spotSeries[spotSeries.length - 49], b = spotSeries[spotSeries.length - 1];
        if (a.open && b.close) change4h = (b.close - a.open) / a.open * 100;
      }
    } catch (e) { notes.push(e && e.code === 'BINANCE_NO_SYMBOL' ? 'Binance现货无此币（-1121已缓存，降级）' : 'Binance现货K线不可用'); }
    try {
      var perpK = await v329FetchJson('https://fapi.binance.com/fapi/v1/klines?symbol=' +
        pair + '&interval=5m&limit=96');
      perpWin = CRV329.windowDelta(CRV329.deltaSeriesFromKlines(perpK), 12);
      if (perpWin) { perpDelta = perpWin.deltaNorm; perpZ = perpWin.z; }
    } catch (e) { notes.push(e && e.code === 'BINANCE_NO_SYMBOL' ? 'Binance合约无此币（-1121已缓存，降级）' : 'Binance合约K线不可用（地区限制时自动切OKX逐笔）'); }
  }
  if ((spotDelta == null || perpDelta == null) && src !== 'binance') {
    /* v3.32：任一边缺失就两边都取 OKX 逐笔同窗口比较；旧版一边 Binance
       1小时窗口、一边 OKX 最近500笔，窗口不一致背离分失真。z-score
       只在 Binance 双边齐全时保留，OKX 路径无 z 明示。 */
    try {
      var os = await v329OkxDelta(sym + '-USDT').catch(function () { return null; });
      var op = await v329OkxDelta(sym + '-USDT-SWAP').catch(function () { return null; });
      if (os && op) {
        spotDelta = os.deltaNorm; perpDelta = op.deltaNorm;
        spotZ = null; perpZ = null;
        notes.push('现货/永续Delta均来自OKX逐笔同窗口（无z-score）');
      } else {
        if (spotDelta == null && os) { spotDelta = os.deltaNorm; notes.push('现货Delta来自OKX逐笔'); }
        if (perpDelta == null && op) { perpDelta = op.deltaNorm; notes.push('永续Delta来自OKX逐笔'); }
        if (!os && !op) notes.push(v329OkxNote() || 'OKX逐笔不可用');
      }
    } catch (e) { notes.push('OKX逐笔不可用'); }
  }
  var oiChange1h = null;
  try {
    if (window.DataAPI && DataAPI.getOpenInterestHistory) {
      var oi = await DataAPI.getOpenInterestHistory(sym, { period: '5m', limit: 24 });
      if (oi) oiChange1h = num(oi.change1hPct);
      if (oiChange1h == null && oi && oi.series && oi.series.length >= 13) {
        var s0 = oi.series[oi.series.length - 13], s1 = oi.series[oi.series.length - 1];
        var v0 = num(s0.openInterestUsd), v1 = num(s1.openInterestUsd);
        if (v0 && v1) oiChange1h = (v1 - v0) / v0 * 100;
      }
    }
  } catch (e) {}
  var book = null;
  try {
    if (window.DataAPI && DataAPI.getOrderBook) {
      var bk = await DataAPI.getOrderBook(sym);
      if (bk) book = CRV329.bookStats(bk.bids, bk.asks);
    }
  } catch (e) {}
  var fundingSpread = null;
  try {
    var fj = await v329FetchJson('https://www.okx.com/api/v5/public/funding-rate?instId=' +
      encodeURIComponent(sym + '-USDT-SWAP'));
    var fr = fj && fj.data && fj.data[0] && num(fj.data[0].fundingRate);
    if (fr != null && cand.fundingPct8h != null) {
      fundingSpread = Math.abs(fr * 100 - cand.fundingPct8h);
    }
  } catch (e) { notes.push(v329OkxNote() || 'OKX跨所费率不可用'); }
  var liqEx = null;
  try {
    if (window.DataAPI && DataAPI.getLiquidations) {
      var lq = await DataAPI.getLiquidations(sym);
      if (lq && lq.available && lq.rows && lq.rows.length) {
        var ex = CRV329.liquidationExhaustion(lq.rows, Date.now());
        if (ex) liqEx = ex.score;
      }
    }
  } catch (e) {}
  var follow = spotDelta == null ? null
    : Math.max(0, Math.min(1, (spotDelta + 0.2) / 0.6));
  /* v3.32：千倍币 cand.price 是 kPEPE/1000PEPE 报价（现货1000倍），
     算基差/冲突前先除倍率，否则 PEPE 类永远误判多源冲突弃权。 */
  var spotEquiv = cand.price ? cand.price / CRV329.priceScale(sym) : null;
  var basis = (spotClose && spotEquiv) ? (spotEquiv - spotClose) / spotClose * 100 : null;
  var conflict = !!(spotClose && spotEquiv &&
    Math.abs(spotEquiv - spotClose) / spotClose * 100 > 2);
  var r = CRV329.scoreShort({
    symbol: sym, price: cand.price, change1hPct: change1h, change4hPct: change4h,
    change24hPct: cand.change24hPct, spotDeltaNorm: spotDelta, perpDeltaNorm: perpDelta,
    spotDeltaZ: spotZ, perpDeltaZ: perpZ, spotFollowRatio: follow, breakout: breakout,
    oiChange1hPct: oiChange1h, oiUsd: cand.oiUsd, volume24hUsd: cand.volume24hUsd,
    fundingPct8h: cand.fundingPct8h, fundingSpreadPct8h: fundingSpread, basisPct: basis,
    liqExhaustion: liqEx, bookImbalance: book ? book.imbalance : null,
    spreadBps: book ? book.spreadBps : null,
    dataAgeMs: state.tickersAt ? Date.now() - state.tickersAt : null,
    sourceConflict: conflict,
    source: '聚合行情+Binance/OKX官方公开源' + (notes.length ? '（' + notes.join('；') + '）' : '')
  });
  r.watched = cand.watched; r.change24hPct = cand.change24hPct;
  r.fundingPct8h = cand.fundingPct8h; r.volume24hUsd = cand.volume24hUsd;
  return r;
}
async function v329Scan(force) {
  if (!window.CRV329 || v329.running || !state.tickerList.length) return;
  if (!force && Date.now() - v329.at < 55000) return;
  v329.running = true;
  try {
    var rows = state.tickerList.map(function (t) {
      return { symbol: t.symbol, price: t.price, change24hPct: t.change,
        volume24hUsd: t.volume, fundingPct8h: t.fundingPct8h, oiUsd: t.oiUsd,
        source: t.source };
    });
    var cands = CRV329.selectCandidates(rows, state.watchlist, 12);
    var results = [], idx = 0;
    async function worker() {
      while (idx < cands.length) {
        var c = cands[idx++];
        try { results.push(await v329ScanCandidate(c)); }
        catch (e) {
          results.push(CRV329.scoreShort({ symbol: c.symbol, price: c.price,
            volume24hUsd: c.volume24hUsd, fundingPct8h: c.fundingPct8h,
            source: '扫描失败：' + (e && e.message || e) }));
        }
      }
    }
    await Promise.all([worker(), worker(), worker()]);
    results.sort(function (a, b) {
      return (b.reportable - a.reportable) || (b.score - a.score);
    });
    v329.results = results; v329.at = Date.now(); v329.error = '';
    if (v329.sim) {
      var ing = v329.sim.ingest(results, Date.now());
      ing.reported.forEach(function (rec) {
        pushAlert('山寨做空80分信号：' + rec.symbol + ' 证据分' + rec.score +
          '（80分是证据门槛，不是80%胜率保证）已排队模拟开仓', rec.symbol);
        toast('80分做空信号 ' + rec.symbol + '（' + rec.score + '分）模拟排队');
        try { if (navigator.vibrate) navigator.vibrate([120, 60, 120]); } catch (e) {}
      });
    }
    v329Persist();
  } catch (e) {
    v329.error = '扫描失败：' + (e && e.message || e) + '，已显示缓存结果，点重试';
  } finally {
    v329.running = false;
    renderDecisionIfActive();
  }
}
function v329Tick() {
  if (!window.CRV329 || !state.tickerList.length) return;
  var priceMap = {};
  state.tickerList.forEach(function (t) { priceMap[t.symbol] = t.price; });
  if (v329.sim) {
    var events = v329.sim.onPrices(priceMap, Date.now());
    if (events.length) {
      v329Persist();
      events.forEach(function (ev) {
        if (ev.type === 'open' && ev.pos) toast('模拟做空开仓 ' + ev.pos.symbol + ' @ ' + fmtPrice(ev.pos.entryPrice));
        if (ev.type === 'close' && ev.trade) toast('模拟平仓 ' + ev.trade.symbol + ' ' + ev.trade.exitReason + ' 净盈亏$' + ev.trade.pnlUsd);
      });
      if (state.view === 'home') renderHome();
    }
  }
  v329Scan(false);
}
function v329CardHtml() {
  if (!window.CRV329) return '<section class="home-card v329-card"><h3>山寨做空80分 <span class="ver-badge">v3.63</span></h3><p class="muted small">模块未加载，点刷新重试。</p></section>';
  var sc = v329.sim ? v329.sim.scorecard() : null;
  var pos = v329.sim ? v329.sim.positions() : [];
  var pend = v329.sim ? v329.sim.pending() : [];
  var reported = v329.results.filter(function (r) { return r.reportable; });
  var shadow = v329.results.filter(function (r) { return !r.reportable; });
  function rowHtml(r) {
    var why = r.reportable ? (r.reasons || []).join('；')
      : ((r.vetoes || []).join('；') || '证据分未达80');
    return '<button class="home-row v329-row" data-v329-sym="' + esc(r.symbol) + '">' +
      '<b>' + esc(r.symbol) + '</b><span class="v329-score' + (r.reportable ? ' hit' : '') + '">' +
      r.score + '分</span><span class="muted small v329-why">' + esc(why) + '</span>' +
      '<span class="r num">' + fmtPrice(r.price) + '<br><span class="' + cls(r.change24hPct) + '">' +
      fmtPct(r.change24hPct) + '</span></span></button>';
  }
  var ageTx = v329.at ? Math.max(0, Math.round((Date.now() - v329.at) / 1000)) + '秒前扫描' : '尚未扫描';
  var html = '<section class="home-card v329-card" aria-label="山寨做空80分">' +
    '<h3>山寨只做空 · 80分才报 <span class="ver-badge">v3.63</span></h3>' +
    '<p class="v329-note"><b>80分是证据门槛，不是80%胜率保证。</b>只做空山寨，排除BTC/ETH/SOL/稳定/包装币；' +
    '&lt;80只记影子不报不开仓。默认模拟、真实默认关，多币并行（上限5仓）。' + ageTx +
    (v329.running ? ' · 扫描中…' : '') + '</p>' +
    (v329.error ? '<p class="v329-err">' + esc(v329.error) + '（缓存结果如下）</p>' : '') +
    (v329.simError ? '<p class="v329-err">' + esc(v329.simError) + '</p>' : '') +
    (sc ? '<p class="num v329-sc">模拟成绩：样本 <b>' + sc.sampleSize + '</b> · 胜率 <b>' +
      (sc.winRate == null ? '样本不足' : sc.winRate + '%') + '</b> · 平均盈亏/扣成本期望 <b>' +
      (sc.expectancyUsd == null ? '样本不足' : '$' + sc.expectancyUsd + '/笔') + '</b> · PF <b>' +
      (sc.profitFactor == null ? '样本不足' : sc.profitFactor === Infinity ? '∞（暂无亏损样本）' : sc.profitFactor) + '</b> · 最大回撤 <b>' +
      sc.maxDrawdownPct + '%</b> · 总盈亏 <b>$' + sc.totalPnlUsd + '</b> · 持仓 ' + sc.openPositions +
      ' · 待入场 ' + sc.pendingEntries + ' · 影子 ' + sc.shadowSignals +
      (sc.halted ? ' · <b class="bad">' + esc(sc.haltReason) + '</b>' : '') + '</p>' : '') +
    (pos.length ? '<p class="num small">模拟持仓：' + pos.map(function (p) {
      var cur = state.tickers[p.symbol] && state.tickers[p.symbol].price;
      var pnl = cur ? (p.entryPrice - cur) / p.entryPrice * p.notionalUsd : null;
      return esc(p.symbol) + ' 空@' + fmtPrice(p.entryPrice) + (pnl == null ? '' :
        ' 浮盈$' + pnl.toFixed(2));
    }).join(' · ') + '</p>' : '') +
    (pend.length ? '<p class="num small">待入场（下一根1m开盘/60s VWAP）：' +
      pend.map(function (p) { return esc(p.symbol); }).join(' · ') + '</p>' : '') +
    '<div class="v329-tools"><input id="v329Search" type="search" placeholder="搜山寨：输1个字母即筛" ' +
    'autocomplete="off" value="' + esc(v329.query) + '">' +
    '<select id="v329Source" title="主源切换"><option value="auto">主源:自动</option>' +
    '<option value="binance">主源:Binance</option><option value="okx">主源:OKX</option></select>' +
    '<button class="btn sm" id="v329Refresh">刷新扫描</button>' +
    '<button class="btn ghost sm" id="v329ToggleSim">' +
    (v329.sim && v329.sim.config().enabled ? '模拟:开' : '模拟:关') + '</button>' +
    '<button class="btn ghost sm" id="v329Stop">一键全停</button>' +
    (sc && sc.halted ? '<button class="btn ghost sm" id="v329Resume">恢复模拟</button>' : '') +
    '<button class="btn ghost sm" id="v329Export">导出成绩单</button></div>' +
    '<h4 class="v329-sub">80分信号（报告/提醒/模拟开仓）</h4><div id="v329List">' +
    (reported.length ? reported.map(rowHtml).join('')
      : '<p class="muted small">暂无80分信号（不硬凑）。数据不足/拥挤/逼空风险都会弃权，原因见下。</p>') +
    '</div><h4 class="v329-sub">弃权 / 影子（&lt;80不报告不开仓，只记录判定）</h4>' +
    '<div class="v329-scroll">' +
    (shadow.length ? shadow.map(rowHtml).join('')
      : '<p class="muted small">暂无扫描结果，点「刷新扫描」；失败会显示缓存与中文原因，不会纯黑空白。</p>') +
    '</div></section>';
  return html;
}
function bindV329() {
  var sel = $('v329Source');
  if (sel) { sel.value = settings.v329Source;
    sel.onchange = function () { settings.v329Source = sel.value; persist();
      v329.at = 0; v329Scan(true); }; }
  var inp = $('v329Search');
  if (inp) inp.oninput = function () {
    v329.query = inp.value;
    var keep = CRV329.fuzzySearch(v329.results.map(function (r) { return r.symbol; }), inp.value);
    $$('.v329-row').forEach(function (n) {
      n.style.display = keep.indexOf(n.dataset.v329Sym) >= 0 ? '' : 'none';
    });
  };
  onEl('v329Refresh', function () { v329.at = 0; v329Scan(true); });
  onEl('v329ToggleSim', function () {
    if (!v329.sim) return;
    v329.sim.setEnabled(!v329.sim.config().enabled); v329Persist(); renderDecisionIfActive();
    toast('多币并行模拟已' + (v329.sim.config().enabled ? '开启（真实仍关）' : '关闭'));
  });
  onEl('v329Stop', function () {
    if (!v329.sim) return;
    var pm = {}; state.tickerList.forEach(function (t) { pm[t.symbol] = t.price; });
    v329.sim.stopAll(pm, Date.now()); v329Persist(); renderDecisionIfActive();
    toast('已一键全停：模拟仓全平、待入场取消');
  });
  onEl('v329Resume', function () {
    if (!v329.sim) return;
    v329.sim.resume(Date.now()); v329Persist(); renderDecisionIfActive(); toast('模拟已恢复（真实仍关）');
  });
  onEl('v329Export', function () {
    if (v329.sim) downloadText('链上雷达-山寨做空80分成绩单-v3.62.md', v329.sim.exportText());
  });
  $$('[data-v329-sym]').forEach(function (n) {
    n.onclick = function () { selectSymbol(n.dataset.v329Sym); setMobileTab('chart'); setView('terminal'); };
  });
}

function stopReplayTimer() { if (replayTimer) { clearInterval(replayTimer); replayTimer = null; } if (replay324) replay324.pause(); }
function renderHome() {
  var el = $('homeBody'); if (!el || !window.CRV324) return;
  var prevRp = $('rpState') ? $('rpState').textContent : null;
  var rows = homeRows324();
  var cred = CRV324.credibilityBar({ sources: rows.length ? [rows[0].source || '公开行情接口'] : [],
    updatedAt: state.tickersAt || null, sampleSize: rows.length || null, sampleLabel: '个币种行情', latencyMs: state.latencyMs });
  var sec = CRV324.homeSections({ rows: rows, watchlist: state.watchlist, limit: 6 });
  var bt = null; try { bt = currentSignalBacktest(); } catch (e) {}
  var card = CRV324.signalScorecard(bt && bt.trades ? bt.trades.map(function (t) {
    return { direction: t.direction, pnlPct: t.pnlPct, status: 'closed', reason: t.reason }; }) : []);
  var mkt = CRV324.marketTable(rows, { sortBy: 'oi', limit: 15 });
  var evWallets = (state.smartActions || []).map(function (a) {
    return { address: a.address, side: /空|short/i.test(a.dirZh || a.dir || '') ? 'short' : /多|long/i.test(a.dirZh || a.dir || '') ? 'long' : '',
      amountUsd: a.usd, label: a.coin }; });
  var ev = CRV324.smartMoneyEvidence(evWallets);
  var safety = CRV324.tokenSafety({});
  var heat = CRV324.narrativeHeat(state.news || []);
  function rowBtn(r, extra) {
    return '<button class="home-row" data-home-sym="' + esc(r.symbol) + '"><b>' + esc(r.symbol) + '</b>' +
      '<span class="muted small">' + esc(extra || '') + '</span><span class="r num">' +
      (r.price != null ? fmtPrice(r.price) : '--') + '<br><span class="' + cls(r.change24h) + '">' +
      fmtPct(r.change24h) + '</span></span></button>';
  }
  var opp = sec.opportunities.length ? sec.opportunities.map(function (r) {
    return rowBtn(r, (r.direction || '') + ' ' + (r.strength != null ? Math.round(r.strength) : '') + ' · ' + (r.reasons || []).join('；')); }).join('')
    : '<p class="muted small">暂无明确机会（数据不足或强度不够，不硬凑）。</p>';
  var watch = sec.watchlistMoves.length ? sec.watchlistMoves.map(function (r) {
    return rowBtn(r, r.isAnomaly ? '异动' : '平稳'); }).join('')
    : '<p class="muted small">自选暂无行情。</p>';
  var risk = sec.risks.length ? sec.risks.map(function (r) {
    return rowBtn(r, r.reasons.join('；')); }).join('')
    : '<p class="muted small">暂无高风险项（费率极端/大跌/拥挤均未触发）。</p>';
  var mktRows = mkt.rows.map(function (r) {
    return '<tr data-home-sym="' + esc(r.symbol) + '"><td><b>' + esc(r.symbol) + '</b></td><td class="num">' +
      fmtPrice(r.price) + '</td><td class="num ' + cls(r.change24h) + '">' + fmtPct(r.change24h) +
      '</td><td class="num">' + (r.fundingRatePct == null ? '未知' : r.fundingRatePct.toFixed(4) + '%') +
      '</td><td class="num">' + (r.openInterestUsd == null ? '未知' : fmtUsd(r.openInterestUsd)) +
      '</td><td class="num">' + (r.liquidationUsd == null ? '未知' : fmtUsd(r.liquidationUsd)) + '</td></tr>';
  }).join('');
  el.innerHTML = '<div class="home-wrap">' +
    '<div class="home-head"><h2>首页 <span class="ver-badge">v3.63</span></h2>' +
    '<span class="muted small">机会 · 自选异动 · 风险 · 功能宫格。默认模拟，真实默认关。</span>' +
    '<button class="btn sm" id="homeRefresh" style="margin-left:auto">刷新</button></div>' +
    '<section class="home-card decision-concl"><h3>🎯今日决策</h3>' +
    '<p class="muted small">决策三屏、山寨80分、成绩单、复盘、回放已搬到「今日决策」独立版块；门槛不过就弃权，不编分。</p>' +
    '<div class="btn-row"><button class="btn sm" data-goto="decision">进入今日决策</button>' +
    '<button class="btn ghost sm" data-goto="launch">🚀启动雷达</button></div></section>' +
    '<nav class="home-grid-nav" aria-label="功能入口宫格">' +
    [['decision','🎯','今日决策'],['launch','🚀','启动雷达'],['copy','👥','跟单中心'],['trade','💹','交易'],
     ['analysis','🤖','AI分析'],['models','🧠','模型中心'],['news','🔔','消息'],['hunt','🎯','猎杀区榜'],['wick','📌','插针指标'],['extreme','🔥','极端共振'],['cycle','🧭','周期仪表']]
     .map(function (g) { return '<button class="home-nav-btn" data-goto="' + g[0] + '"><span>' + g[1] +
       '</span><b>' + g[2] + '</b></button>'; }).join('') + '</nav>' +
    '<div class="cred-bar"><b>数据可信度 ' + (cred.score == null ? '未知' : esc(cred.label || cred.score + '分')) + '</b>' +
    cred.segments.map(function (s) { return '<span>' + esc(s.label) + '：' + esc(s.detail) + '</span>'; }).join('') +
    (cred.missing && cred.missing.length ? '<span class="bad">缺失：' + esc(cred.missing.join('、')) + '</span>' : '') + '</div>' +
    '<div class="home-grid">' +
    '<section class="home-card"><h3>现在机会</h3>' + opp + '</section>' +
    '<section class="home-card"><h3>自选异动</h3>' + watch + '</section>' +
    '<section class="home-card"><h3>风险提醒</h3>' + risk + '</section></div>' +
    '</div>';
  el.querySelectorAll('[data-home-sym]').forEach(function (n) {
    n.onclick = function () { selectSymbol(n.dataset.homeSym); setMobileTab('chart'); setView('terminal'); }; });
  onEl('homeRefresh', function () { refreshTickers(); renderHome(); }); bindGotoButtons(el);
  onEl('homeGoChart', function () { setMobileTab('chart'); setView('terminal'); });
  onEl('homeGoAdvisor', function () { gotoView('analysis', 'advisor'); });
  onEl('homeGoSmart', function () { setMobileTab('smart'); });
}
function bindGotoButtons(root) {
  (root || document).querySelectorAll('[data-goto]').forEach(function (b) {
    if (b._gotoBound) return; b._gotoBound = true;
    b.onclick = function () {
      if (b.dataset.goto === 'hunt') { gotoView('hunt'); return; }
      gotoView(b.dataset.goto, b.dataset.gotosub || null);
    };
  });
}
function bindReplay(el) {
  function rpShow() {
    var s = $('rpState'); if (!s || !replay324) return;
    var st = replay324.state(), c = st.current;
    s.textContent = '第 ' + (st.index + 1) + '/' + st.total + ' 根 · ' +
      (c ? '收盘 ' + fmtPrice(c.close) : '--') + ' · 决策 ' + st.decisionCount + ' 次' +
      (st.atEnd ? ' · 已到末尾' : '') + ' · ' + replay324.decisionSummary().label;
  }
  onEl('rpStart', function () {
    if (!state.candles.length) { toast('先打开K线加载数据再回放'); return; }
    stopReplayTimer(); replay324 = CRV324.createReplay(state.candles); rpShow(); });
  onEl('rpPrev', function () { if (replay324) { replay324.prev(); rpShow(); } });
  onEl('rpNext', function () { if (replay324) { replay324.next(); rpShow(); } });
  onEl('rpPlay', function () {
    if (!replay324) return;
    if (replayTimer) { clearInterval(replayTimer); replayTimer = null; replay324.pause(); }
    else { replay324.play(); replayTimer = setInterval(function () {
      replay324.tick(); rpShow();
      if (replay324.state().atEnd) { clearInterval(replayTimer); replayTimer = null; } }, 800); }
    rpShow(); });
  el.querySelectorAll('[data-rp]').forEach(function (b) {
    b.onclick = function () { if (replay324) { replay324.decide(b.dataset.rp); rpShow(); } }; });
}
/* 🎯今日决策独立版块：v327 三屏注入 decisionBody + v329 卡 + 成绩单/费率表/回放 */
function renderDecision() {
  var el = $('decisionBody'); if (!el || !window.CRV324) return;
  var prevRp = $('rpState') ? $('rpState').textContent : null;
  var rows = homeRows324();
  var bt = null; try { bt = currentSignalBacktest(); } catch (e) {}
  var card = CRV324.signalScorecard(bt && bt.trades ? bt.trades.map(function (t) {
    return { direction: t.direction, pnlPct: t.pnlPct, status: 'closed', reason: t.reason }; }) : []);
  var mkt = CRV324.marketTable(rows, { sortBy: 'oi', limit: 15 });
  var mktRows = mkt.rows.map(function (r) {
    return '<tr data-home-sym="' + esc(r.symbol) + '"><td><b>' + esc(r.symbol) + '</b></td><td class="num">' +
      fmtPrice(r.price) + '</td><td class="num ' + cls(r.change24h) + '">' + fmtPct(r.change24h) +
      '</td><td class="num">' + (r.fundingRatePct == null ? '未知' : r.fundingRatePct.toFixed(4) + '%') +
      '</td><td class="num">' + (r.openInterestUsd == null ? '未知' : fmtUsd(r.openInterestUsd)) +
      '</td><td class="num">' + (r.liquidationUsd == null ? '未知' : fmtUsd(r.liquidationUsd)) + '</td></tr>';
  }).join('');
  el.innerHTML = '<div id="decisionV327"></div>' + v329CardHtml() +
    '<section class="home-card"><h3>信号成绩单 · ' + esc(state.symbol) + ' ' + esc(state.period) + '</h3>' +
    (card.total ? '<p class="num">样本 <b>' + card.total + '</b> · 胜率 <b>' + (card.winRate == null ? '未知' : card.winRate + '%') +
      '</b> · 盈亏比 <b>' + (card.profitFactor == null ? '未知' : card.profitFactor) + '</b> · 失效 <b>' +
      (card.invalidated || 0) + '</b> · ' + esc(card.label || '') + '</p>'
      : '<p class="muted small">样本不足：先打开K线加载历史，成绩单不编造。代币安全暂无数据源，未知不冒充安全。</p>') +
    '<div class="btn-row"><button class="btn ghost sm" data-goto="terminal">看K线</button>' +
    '<button class="btn ghost sm" data-goto="analysis" data-gotosub="advisor">AI参谋</button></div></section>' +
    '<details class="home-card"><summary><b>全市场费率 / OI / 爆仓表</b>（点开展开）</summary>' +
    '<div class="tbl324-wrap"><table class="tbl324"><thead><tr><th>币种</th><th>价格</th><th>24h%</th><th>费率8h</th><th>OI</th><th>爆仓</th></tr></thead><tbody>' +
    (mktRows || '<tr><td colspan="6">暂无行情，稍后自动重试。</td></tr>') + '</tbody></table></div>' +
    '<p class="muted small">' + esc(mkt.summary && mkt.summary.label || '爆仓无全市场免费源时标未知，不估算冒充。') + '</p></details>' +
    '<section class="home-card"><h3>K线回放训练 · ' + esc(state.symbol) + ' ' + esc(state.period) + '</h3>' +
    '<p class="muted small">逐根回放不偷看未来，点做多/做空/观望记录决策，最后看对错。</p>' +
    '<div class="replay-bar"><button class="btn sm" id="rpStart">开始回放</button>' +
    '<button class="btn ghost sm" id="rpPrev">上一根</button><button class="btn ghost sm" id="rpNext">下一根</button>' +
    '<button class="btn ghost sm" id="rpPlay">播放/暂停</button>' +
    '<button class="btn ghost sm" data-rp="long">做多</button><button class="btn ghost sm" data-rp="short">做空</button>' +
    '<button class="btn ghost sm" data-rp="skip">观望</button></div>' +
    '<p class="num" id="rpState">未开始（需先加载K线）</p></section>';
  if (prevRp && replay324 && $('rpState')) $('rpState').textContent = prevRp;
  bindV329(); bindReplay(el); bindGotoButtons(el);
  el.querySelectorAll('[data-home-sym]').forEach(function (n) {
    n.onclick = function () { selectSymbol(n.dataset.homeSym); gotoView('terminal'); }; });
  if (window.CRV327 && CRV327.ensureMounted) { try { CRV327.ensureMounted(document, localStorage); } catch (e) {} }
}
function renderDecisionIfActive() { if (state.view === 'decision') renderDecision(); }

var VIEW_IDS = { home: 'homeView', launch: 'launchView', smart: 'smartView', news: 'newsView',
  amani: 'amaniView', decision: 'decisionView', copy: 'copyView', trade: 'tradeView',
  analysis: 'analysisView', klineopt: 'klineoptView', models: 'modelsView', mine: 'mineView', hunt: 'huntView', wick: 'wickView', extreme: 'extremeView', cycle: 'cycleView' };
function updateTradeMini() {
  var el = $('tradeMini'); if (!el) return;
  var t = state.tickers[state.symbol] || {};
  el.textContent = state.symbol + ' ' + (t.price != null ? fmtPrice(t.price) : '--') + ' ' +
    fmtPct(t.change) + (t.fundingPct8h != null ? ' · 费率' + t.fundingPct8h.toFixed(4) + '%/8h' : '');
}
function setView(v) {
  if (v !== 'decision' && typeof stopReplayTimer === 'function') stopReplayTimer();
  state.view = v; persist(); document.body.dataset.view = v;
  $$('#viewTabs button').forEach(function (b) { b.classList.toggle('on', b.dataset.view === v); });
  var term = v === 'terminal';
  $('leftPanel').style.display = term ? '' : 'none';
  $('centerPanel').style.display = term ? '' : 'none';
  $('rightPanel').style.display = term ? '' : 'none';
  /* v3.62 独立版块顶部黑带修复:非终端版块两个splitter全藏,
     否则5px分隔条占满一行把版块内容顶下去 */
  ['splitLeft', 'splitRight'].forEach(function (id) {
    var sp = $(id); if (sp) sp.style.display = term ? '' : 'none'; });
  Object.keys(VIEW_IDS).forEach(function (k) {
    var el = $(VIEW_IDS[k]); if (el) el.hidden = k !== v;
  });
  bindSubtabs(); bindGotoButtons(document);
  if (v === 'amani') enterAmani();
  if (v === 'home') renderHome();
  if (v === 'launch') enterLaunch();
  if (v === 'wick') enterWick();
  if (v === 'extreme') enterExtreme();
  if (v === 'cycle') enterCycle();
  if (v === 'hunt') { bindHuntBoard();
    if (!huntRowsCache || Date.now() - huntRowsAt > 15 * 60000) scanHuntingBoard(); else renderHuntRows(); }
  if (v === 'decision') { renderDecision(); renderReview(); }
  if (v === 'models') renderModels();
  if (v === 'mine') renderMine();
  if (v === 'copy') { renderCopyTrader(); refreshCopyUI(); }
  if (v === 'trade') { updateTradeMini(); try { otRender(); } catch(e){ var _o=$('bp-order'); if(_o&&!_o.innerHTML)_o.innerHTML='<div class="trade-intro"><b>交易工具加载失败。</b>默认模拟、真实下单关闭；点返回K线后重试，或刷新软件。</div>'; } otSetPolling(true); }
  else otSetPolling(false);
  if (v === 'analysis') {
    var sub = (state.subtab && state.subtab.analysis) || 'advisor';
    try {
      if (sub === 'advisor') { var _p=$('bp-advisor'); if(_p&&!_p.innerHTML)_p.innerHTML='<div class="trade-intro"><b>AI分析加载中…</b>当前 '+esc(state.symbol)+' '+esc(state.period)+'；数据不足会标未知，不会空白。</div>'; renderAdvisor(); }
      else if (sub === 'pro') renderPro();
      else renderAnalysis();
    } catch(e) { var _q=$('bp-advisor'); if(_q)_q.innerHTML='<div class="trade-intro"><b>AI分析暂时失败。</b>当前 '+esc(state.symbol)+' '+esc(state.period)+'，结论未知；请点上方子页签重试。</div>'; }
  }
  if (v === 'klineopt') renderKlineOpt();
  if (v === 'terminal') requestAnimationFrame(function () {
    for (var i = 0; i < state.layout; i++) { var inst = ensureChart(i);
      try { if (inst.resize) inst.resize(); } catch (e) {} } });
  if (v === 'smart') { renderLeaders(); renderConsensus(); renderSmartValue(); renderSmart2();
    renderSmartPoolReport(); refreshHLReal(false);
    if (Date.now() - state.smartActivityAt > 120000) refreshSmartActivity(); }
  if (v === 'news') {
    var nsub = (state.subtab && state.subtab.news) || 'alerts';
    if (nsub === 'flow') renderFlow();
    else if (nsub === 'news') renderNews();
    else renderAlertsPane();
  }
}
function setMobileTab(tab) {
  /* 旧 mtab 兼容：order->交易，advisor/analysis/pro->AI分析子页签，copy->跟单中心 */
  var legacy = { order: ['trade', null], advisor: ['analysis', 'advisor'], pro: ['analysis', 'pro'] };
  if (legacy[tab]) { setMobileTab(legacy[tab][0]); if (legacy[tab][1]) activateSubtab(legacy[tab][0], legacy[tab][1]); return; }
  if (typeof tipGuard === 'function' && !tipGuard(tab)) return;
  document.body.dataset.mtab = tab;
  $$('#mobileNav button').forEach(function (b) { b.classList.toggle('on', b.dataset.mtab === tab); });
  if (tab === 'market' || tab === 'chart') setView('terminal');
  else if (VIEW_IDS[tab]) setView(tab);
  else setView('terminal');
  if (tab === 'chart') requestAnimationFrame(function () {
    for (var i = 0; i < state.layout; i++) { var inst = ensureChart(i);
      try { if (inst.resize) inst.resize(); } catch (e) {} applyChart(i); } });
}
/* v3.51 日志占用卡：保留档位（默认无限制）+ 占用条数 + 手动删除（二次确认） */
function storageCardHTML() {
  var G = window.CRStorageGuard;
  if (!G) return '';
  var u, ls, mode;
  try { u = G.usage(localStorage); ls = G.logStats(localStorage); mode = G.getMode(localStorage); }
  catch (e) { return ''; }
  var rows = u.groups.slice(0, 6).map(function (g) {
    return '<div style="display:flex;justify-content:space-between"><span>' + esc(g.label) +
      '</span><b class="num">' + G.fmtBytes(g.bytes) + '</b></div>';
  }).join('');
  function modeBtn(m, label, desc) {
    var on = mode === m;
    return '<button class="btn sm' + (on ? '' : ' ghost') + '" data-logmode="' + m + '"' +
      (on ? ' style="background:#f97316;color:#fff;border-color:#f97316"' : '') + '>' +
      label + (on ? ' ✓' : '') + '</button><span class="muted small">' + desc + '</span>';
  }
  var degrade = G.lastDegrade
    ? '<p class="muted small" style="color:#fbbf24">⚠ ' + esc(G.lastDegrade.text) + '</p>' : '';
  return '<div class="mine-card" id="storageCard"><h3>日志占用与保留 <span class="ver-badge">v3.63</span></h3>' +
    '<p class="muted small">本机存储共 <b class="num">' + G.fmtBytes(u.total) + '</b>；其中日志 <b class="num">' +
    ls.count + ' 条 · ' + G.fmtBytes(ls.bytes) + '</b>。默认<b>无限制</b>保留，日志太多你自己删；' +
    '只有本机存储真写满时才自动清理最旧缓存/日志并提示，保证软件能打开。设置、自选、模拟持仓、成绩单和账本永不自动删除。</p>' +
    '<div style="display:grid;grid-template-columns:auto 1fr;gap:6px 10px;align-items:center;margin:8px 0">' +
    modeBtn('unlimited', '无限制', '不主动删日志（默认），大日志自动分片存放') +
    modeBtn('large', '大容量', '上限放大约 4 倍，超了只留最近') +
    modeBtn('auto', '自动清理', '原口径自动轮转，占用最小') +
    '</div>' + degrade +
    '<div class="muted small" style="display:grid;gap:2px;margin:6px 0">' + rows + '</div>' +
    '<div class="btn-row"><button class="btn sm" id="mineDeleteOldLogs">删除旧日志（只留最近20%）</button>' +
    '<button class="btn sm" id="mineClearLogs" style="background:#dc2626;color:#fff;border-color:#dc2626">清空日志</button>' +
    '<button class="btn ghost sm" id="mineCleanLogs">一键清理缓存</button></div>' +
    '<p class="muted small" id="mineCleanResult"></p></div>';
}
function renderModels() {
  var el = $('modelsBody'); if (!el) return;
  /* v3.62 防闪烁:已建好就只增量 render,不整页重建 DOM */
  if (el.__modelsBuilt && $('cr332Models')) {
    try { if (window.CRV332) CRV332.render($('cr332Models')); } catch (e) {}
    return;
  }
  el.__modelsBuilt = true;
  el.innerHTML = '<div id="cr332Models"></div>' +
    '<div class="mine-card"><h3>影子模型状态</h3><p class="muted small">LightGBM 主判 + Kronos 形态 + Chronos 风险 + Qwen 解释均为影子证据：' +
    '下载并启用后参与 AI 调度巡检与解释，不直接下单、不冒充推理。模型文件存本机大容量盘，更新软件自动找回不用重下。</p></div>';
  try { if (window.CRV332) CRV332.render($('cr332Models')); } catch (e) {}
}
function renderMine() {
  $('mineBody').innerHTML =
    '<div class="mine-big-cards">' +
    '<button class="mine-big" data-goto="models"><span>🧠</span><b>模型中心</b><small>下载 / 启用 / 自动加载</small></button>' +
    '<button class="mine-big" data-goto="copy"><span>👥</span><b>跟单中心</b><small>跟单员 / 模拟 / 自动 / 持仓</small></button></div>' +
    '<details class="mine-card storage-fold"><summary><b>存储与日志</b>（默认无限制，自己删；点开管理）</summary>' +
    storageCardHTML() + '<div class="b-pane" id="bp-logs"></div></details>' +
    '<div class="mine-card"><h3>飞机群组 <span class="ver-badge">v3.63</span></h3>' +
    '<p class="muted small">交流行情、反馈问题、获取更新消息。</p>' +
    '<div class="btn-row"><a class="btn sm" style="background:#229ed9;color:#fff;text-decoration:none" href="https://t.me/lianshangleida" target="_blank" rel="noopener"><svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style="vertical-align:-3px;margin-right:7px"><path d="M21.9 4.4 19 19.1c-.2 1-.8 1.2-1.7.8l-4.6-3.4-2.2 2.1c-.3.3-.5.5-1 .5l.4-4.7L18.4 7c.4-.3-.1-.5-.6-.2L7.3 13.4 2.8 12c-1-.3-1-1 .2-1.4l17.7-6.8c.8-.3 1.5.2 1.2.6z"/></svg>点我加入飞机群组</a></div></div>' +
    '<div class="mine-card"><h3>出错反馈修复 <span class="ver-badge">v3.63</span></h3>' +
    '<p class="muted small">出错/崩溃会自动记录并生成脱敏反馈包。点一下提交，Amani 每天自查时查看并修复更新；没有服务器，不能后台自动发送，需要你点一次提交。</p>' +
    '<div class="btn-row"><button class="btn sm" id="mineFbIssue">出错一键反馈修复</button>' +
    '<button class="btn ghost sm" id="mineFbTg">复制发飞机群</button>' +
    '<button class="btn ghost sm" id="mineFbShare">分享反馈</button></div></div>' +
    '<div class="mine-card"><h3>我的自选（' + state.watchlist.length + '）</h3><p class="muted small">' +
    esc(state.watchlist.join(' · ') || '暂无') + '</p><div class="btn-row">' +
    '<button class="btn ghost sm" id="mineGoMarket">管理自选</button></div></div>' +
    '<div class="mine-card"><h3>关注地址（' + watchAddrs.length + '）</h3><p class="muted small">' +
    (watchAddrs.length ? watchAddrs.map(function (a) { return esc(shortAddr(a)); }).join(' · ') : '暂无，去聪明钱榜添加') + '</p></div>' +
    '<div class="mine-card"><h3>下单工具</h3><p class="muted small">抢新开盘 · 趋势线下单 · 三键下单 · 智能拆单，默认模拟模式。</p>' +
    '<div class="btn-row"><button class="btn sm" id="mineGoOrder">打开下单工具</button>' +
    '<button class="btn ghost sm" id="mineGoHelp">功能百科</button>' +
    '<button class="btn ghost sm" id="mineGoAutoSim">自动模拟胜率</button>' +
     '<button class="btn ghost sm" id="mineGoConn">交易所连接</button>' +
    '<button class="btn ghost sm" id="mineGoKopt">K线优化</button>' +
    '<button class="btn ghost sm" id="mineGoBug">AI Bug总结</button>' +
    '<button class="btn ghost sm" id="mineGoOpt">AI 优化总结</button>' +
    '<button class="btn sm" id="mineGoAdvisor">AI参谋</button>' +
    '<button class="btn ghost sm" id="mineGoScore">信号成绩单</button></div></div>' +
    '<div class="mine-card"><h3>更多功能（低频收纳）</h3><p class="muted small">底部只留行情/K线/聪明钱/AI参谋/我的；其余在这里两步直达。推荐路径：组合筛选找强币 → K线成绩单 → 聪明钱共识 → AI参谋 → 自动模拟跑50笔。</p><div class="btn-row">' +
    '<button class="btn ghost sm" id="mineMoreKopt">K线优化</button>' +
    '<button class="btn ghost sm" id="mineMoreAnalysis">AI分析</button>' +
    '<button class="btn ghost sm" id="mineMoreOrder">下单</button>' +
    '<button class="btn ghost sm" id="mineMorePro">专业</button>' +
    '<button class="btn ghost sm" id="mineMoreAlerts">提醒中心</button></div></div>' +
    '<div class="mine-card"><h3>新手与支持 <span class="ver-badge">v3.63</span></h3>' +
    '<p class="muted small">新手引导 5 步 · 功能百科 · 更新日志 · 意见反馈，收费级配套齐全。</p>' +
    '<div class="btn-row"><button class="btn sm" id="mineOnboard">新手引导</button>' +
     '<button class="btn ghost sm" id="mineChangelog">更新日志</button>' +
    '<button class="btn sm" id="mineCheckUpdate">检查更新</button>' +
    '<button class="btn ghost sm" id="mineFeedback">意见反馈</button>' +
    '<button class="btn ghost sm" id="mineHelp2">功能百科</button></div>' +
    '<p class="muted small num" style="margin-top:8px">性能：' + esc(perfSummaryText()) + '</p></div>' +
    (window.CRPerf && CRPerf.cardHTML ? CRPerf.cardHTML() : '') +
    '<div class="mine-card"><h3>提醒</h3><p class="muted small">未读 ' + state.unread + ' 条 · 价格提醒 ' +
    state.priceAlerts.length + ' 个</p><div class="btn-row"><button class="btn ghost sm" id="mineGoAlerts">查看提醒中心</button></div></div>' +
    '<div class="mine-card"><h3>设置</h3><div class="btn-row">' +
    '<button class="btn ghost sm" id="mineSettings">涨跌颜色 / 刷新 / 常亮</button>' +
    '<button class="btn sm" id="mineAgent">打开 Amani 智能体</button></div>' +
    '<p class="muted small" style="margin-top:9px">全部功能免费开放、无数量限制；数据为公开接口展示，非投资建议。</p>' +
    '<button class="btn ghost sm" id="mineTip">打赏支持 / 解锁</button>' +
    '<p class="muted small" style="margin-top:6px">当前版本：<b>链上雷达 ChainRadar v3.62 · ' +
    '试用+打赏解锁' + '</b></p></div>';
  bindGotoButtons($('mineBody')); renderLogs();
  try { if (window.CRPerf && CRPerf.bindCard) CRPerf.bindCard(document); } catch (e) {}
  onEl('mineGoMarket', function () { setMobileTab('market'); });
  document.querySelectorAll('[data-logmode]').forEach(function (b) {
    b.onclick = function () {
      var G = window.CRStorageGuard; if (!G) return;
      var m = G.setMode(localStorage, b.dataset.logmode);
      toast('日志保留已设为「' + G.MODES[m].label + '」' +
        (m === 'unlimited' ? '：不主动删日志，存储真满才降级清理' : ''));
      renderMine();
    };
  });
  onEl('mineDeleteOldLogs', function () {
    var G = window.CRStorageGuard; if (!G) return;
    var st = G.logStats(localStorage);
    if (!st.count) { toast('现在没有日志可删'); return; }
    if (!confirm('删除旧日志？\n当前日志 ' + st.count + ' 条 · ' + G.fmtBytes(st.bytes) +
      '，每类只留最近 20%。\n设置、自选、模拟持仓、成绩单和账本不会动。')) return;
    var r = G.deleteOldLogs(localStorage, 0.2);
    renderMine();
    var el = $('mineCleanResult');
    if (el) el.textContent = '已删除旧日志 ' + r.removed + ' 条，释放 ' + G.fmtBytes(r.freed) +
      '；剩余日志 ' + r.after.count + ' 条 · ' + G.fmtBytes(r.after.bytes) + '。';
    toast('旧日志已删除，释放 ' + G.fmtBytes(r.freed));
  });
  onEl('mineClearLogs', function () {
    var G = window.CRStorageGuard; if (!G) return;
    var st = G.logStats(localStorage);
    if (!st.count) { toast('现在没有日志可删'); return; }
    if (!confirm('清空全部日志？\n当前日志 ' + st.count + ' 条 · ' + G.fmtBytes(st.bytes) +
      '，删后不能恢复。\n设置、自选、模拟持仓、成绩单和账本不会动。')) return;
    var r = G.clearLogs(localStorage);
    renderMine();
    var el = $('mineCleanResult');
    if (el) el.textContent = '日志已清空 ' + r.removed + ' 条，释放 ' + G.fmtBytes(r.freed) + '。';
    toast('日志已清空，释放 ' + G.fmtBytes(r.freed));
  });
  onEl('mineCleanLogs', function () {
    var G = window.CRStorageGuard; if (!G) return;
    var before = G.usage(localStorage).total;
    var freed = G.cleanup(localStorage, 0, { cacheOnly: true });
    var after = G.usage(localStorage).total;
    toast('已清理缓存，释放 ' + G.fmtBytes(Math.max(freed, before - after)));
    renderMine();
    var r = $('mineCleanResult');
    if (r) r.textContent = '缓存清理完成：' + G.fmtBytes(before) + ' → ' + G.fmtBytes(after) +
      '，释放 ' + G.fmtBytes(Math.max(0, before - after)) + '。日志/设置/自选/账本未动。';
  });
  onEl('mineFbIssue', feedbackIssue); onEl('mineFbTg', feedbackCopyTg); onEl('mineFbShare', feedbackShare);
  onEl('mineMoreKopt', function () { openKlineOpt(); });
  onEl('mineMoreAnalysis', function () { gotoView('analysis', 'analysis'); });
  onEl('mineMoreOrder', function () { gotoView('trade'); });
  onEl('mineMorePro', function () { gotoView('analysis', 'pro'); });
  onEl('mineMoreAlerts', function () { gotoView('news', 'alerts'); });
  onEl('mineGoOrder', function () { gotoView('trade'); });
  onEl('mineGoAutoSim', function () { gotoView('copy', 'paper'); });
  onEl('mineGoConn', function () { gotoView('copy', 'auto'); });
  onEl('mineGoKopt', function () { openKlineOpt(); });
  onEl('mineGoHelp', function () { openHelp(null); });
  onEl('mineGoBug', function () { openAnalysis('bug'); });
  onEl('mineGoOpt', function () { openAnalysis('opt'); });
  onEl('mineGoAlerts', function () { gotoView('news', 'alerts'); });
  onEl('mineVibToggle', function () { try { var off = localStorage.getItem('cr314-vibrate') === 'off';
    localStorage.setItem('cr314-vibrate', off ? 'on' : 'off'); toast('提醒震动已' + (off ? '开启' : '关闭')); } catch (e) {} });
  [3,2,1].forEach(function (lv) { onEl('mineVib' + lv, function () {
    try { var k = 'cr314-vibrate-' + lv, off = localStorage.getItem(k) === 'off';
      localStorage.setItem(k, off ? 'on' : 'off');
      toast(['','一般','重要','紧急'][lv] + '震动已' + (off ? '开启' : '关闭')); } catch (e) {} }); });
  onEl('mineVibTest3', function () { if (window.CR314) CR314.testVibrate(3); });
  onEl('mineVibTest2', function () { if (window.CR314) CR314.testVibrate(2); });
  onEl('mineVibTest1', function () { if (window.CR314) CR314.testVibrate(1); });
  onEl('mineTip', function () { openTipModal(); });
  onEl('mineGoAdvisor', function () { openAdvisor(); });
  onEl('mineGoScore', function () { openAdvisor(); });
  onEl('mineOnboard', function () { showOnboarding(true); });
  onEl('mineChangelog', function () { openChangelog(); });
  onEl('mineCheckUpdate', function () { checkForUpdate(true); });
  onEl('mineFeedback', function () { openFeedback(); });
  onEl('mineHelp2', function () { openHelp(null); });
  onEl('mineSettings', openSettings);
  onEl('mineAgent', function () { openAgent(); });
}
async function selectSymbol(sym) {
  sym = String(sym || '').toUpperCase().replace(/[-_/]?USDT?$/i, '');
  try { if (window.CRPerf) CRPerf.expectChart(sym, 'switch'); } catch (e) {}
  if (!sym || sym === state.symbol && state.candles.length) { if (sym) { renderHeader(); } }
  state.symbol = sym; state.mainSymbol = sym; state.activeChart = 0; try { if (window.CRData && CRData.setFocusSymbol) CRData.setFocusSymbol(sym, state.interval||'1m'); } catch(e) {} state.deriv = null; state.consensus = null; state.trades = []; state.book = null;
  state.chartData[0] = {}; state.liveMarker = null; state.liveSignal = null;
  if (liveTracker) liveTracker.reset(); liveLower = { at: 0, period: '', signal: null, resonance: null };
  renderLiveSigBar(null); persist(); renderCoinMonitor();
  renderTape(); renderSymbolList(); renderHeader(); renderConsensus(); renderInst();
  renderBook(); renderTapeTrades(); renderAlertsPane();
  await Promise.all([loadChart(0), refreshDeriv(), refreshBookTrades(), refreshConsensus()]);
  buildNews(); renderBrief(); renderAnomalies();
}
function setPeriod(p) {
  state.period = p; if (state.activeChart === 0) state.mainPeriod = p; else state.subPeriods[state.activeChart - 1] = p; state.liveMarker = null; state.liveSignal = null;
  if (liveTracker) liveTracker.reset(); liveLower = { at: 0, period: '', signal: null, resonance: null };
  renderLiveSigBar(null); persist();
  $$('#periodTabs button').forEach(function (b) { b.classList.toggle('on', b.dataset.period === p); });
  $('chartTag1').textContent = state.mainSymbol + ' · ' + state.mainPeriod; renderCoinMonitor();
  loadChart(state.activeChart || 0);
}

/* ── 搜索添加任意币 + 输入法组字守卫 ──
   中文输入法组字（拼音候选未上屏）期间：不触发搜索重渲染、不丢焦点/光标、
   回车选候选词不误判为确认；compositionend 后再防抖搜索。 */
function bindImeSafe(input, opts) {
  opts = opts || {};
  if (!input || input._imeSafe) return input && input._imeGuard;
  var guard = window.CRAnalysis.createImeGuard();
  input._imeSafe = true; input._imeGuard = guard;
  input.addEventListener('compositionstart', function () { guard.start(); });
  input.addEventListener('compositionend', function (e) {
    guard.end();
    if (opts.onInput) opts.onInput(input.value, e);
  });
  input.addEventListener('input', function (e) {
    if (!guard.shouldHandleInput(e)) return;
    if (opts.onInput) opts.onInput(input.value, e);
  });
  input.addEventListener('keydown', function (e) {
    if (!guard.shouldConfirm(e)) return; /* 组字中回车/方向键归输入法，不拦截 */
    if (opts.onKeydown) opts.onKeydown(e);
  });
  return guard;
}
function imeComposing(input, e) {
  return !!(input && input._imeGuard && input._imeGuard.isComposing(e));
}
var searchTimer = null, searchSeq = 0;
async function doSearch(q, dropEl) {
  var drop = dropEl || $('searchDrop'), seq = ++searchSeq;
  q = String(q || '').trim();
  if (!q) { drop.hidden = true; drop.innerHTML = ''; return; }
  var universe = state.tickerList.concat(state.watchlist.map(function (x) { return { symbol: x }; }));
  var results = window.CRAnalysis.matchSymbols(q, universe, 12);
  renderSearchDrop(drop, results, q, universe); /* v3.14 输入即出候选，不等外部接口/不用回车 */
  var ext = await safe(function () { return API.searchSymbols(q.toUpperCase()); }, null);
  if (seq !== searchSeq) return; /* 已有更新输入/已清空，丢弃过期结果，不重开下拉 */
  if (Array.isArray(ext) && ext.length) {
    var seen = {};
    results.forEach(function (r) { seen[r.symbol] = 1; });
    ext.forEach(function (r) {
      var sym = String(typeof r === 'string' ? r : pick(r, ['symbol', 'coin']) || '').toUpperCase();
      if (sym && !seen[sym] && sym.indexOf(q.toUpperCase()) >= 0) {
        seen[sym] = 1; results.push({ symbol: sym, name: (r && r.name) || '' });
      }
    });
    results = results.slice(0, 12);
  }
  renderSearchDrop(drop, results, q, universe);
}
function renderSearchDrop(drop, results, q, universe) {
  var resolved = window.CRAnalysis.resolveSymbolQuery(q, universe);
  var html = results.map(function (r, i) { var t = state.tickers[r.symbol] || r;
    return '<button class="search-item' + (i === 0 ? ' sel' : '') + '" data-add="' + esc(r.symbol) + '"><b>' + esc(r.symbol) + '</b>' +
      '<span class="nm">' + esc(r.name || '') + '</span><span class="num">' + fmtPrice(t.price) + '</span>' +
      '<span class="num ' + cls(t.change) + '">' + fmtPct(t.change) + '</span></button>'; }).join('');
  if (resolved && !results.some(function (r) { return r.symbol === resolved; }))
    html += '<button class="search-item" data-add="' + esc(resolved) + '"><b>' + esc(resolved) + '</b>' +
      '<span class="nm">直接添加该币种（任意币，不限数量）</span><span class="num muted">回车</span></button>';
  drop.innerHTML = html || '<div class="search-empty">没找到「' + esc(q) +
    '」，试试币种代码（如 BTC）、中文名（如 比特币）或拼音（如 bitebi）</div>';
  drop.hidden = false;
  $$('#' + drop.id + ' [data-add]').forEach(function (el) {
    el.onclick = function () { addAndSelect(el.dataset.add); };
  });
}
function addAndSelect(sym) {
  sym = window.CRAnalysis.resolveSymbolQuery(sym, state.tickerList) || String(sym || '').toUpperCase();
  if (!sym) { toast('没找到这个币，试试 BTC / 比特币 / bitebi'); return; }
  if (state.watchlist.indexOf(sym) < 0) state.watchlist.push(sym);
  persist(); $('searchDrop').hidden = true; if ($('leftDrop')) $('leftDrop').hidden = true;
  $('globalSearch').value = ''; if ($('leftSearch')) $('leftSearch').value = '';
  if (document.activeElement) document.activeElement.blur();
  selectSymbol(sym); toast(sym + ' 已添加并切换');
  if (isMobile()) setMobileTab('chart');
}

/* ═══ Amani 智能体：对话 / 指令执行 / 主动推送 / 外部 AI 配置 ═══ */
var agentUnread = 0, agentSeenAnomalies = {};
function aiConfig() { return load('chainradar.aiConfig.v2', null); }
function agentModeText() { var c = aiConfig();
  return c && c.url ? '外部模型模式（' + (c.model || '自定义模型') + '）· 密钥只存本机' : '内置规则智能引擎'; }

var agentHistory = [], agentCtxKey = '';
function currentAIContext() {
  var t = state.tickers[state.symbol] || {}, sc = signalScores();
  var fi = fundingInfo(state.deriv || {}, t);
  var pos = [];
  try { pos = positionsOf(copyState()).map(function (x) {
    return { symbol: x.symbol || x.coin, direction: x.direction || x.side, source: x.source }; }); } catch (e) {}
  var sim = null;
  try { var st = autoSim.stats(); sim = { enabled: autoSim.config().enabled,
    trades: st.totalTrades, winRate: st.winRate, positions: autoSim.positions().length }; } catch (e) {}
  return window.CRAnalysis.buildChartContext({
    symbol: state.symbol, period: state.period, ticker: t,
    candles: (state.chartData[state.activeChart || 0] || {}).candles || state.candles || [],
    consensus: state.consensus, funding: fi ? fi.text + '，' + fi.annualText : null,
    signalScore: signalScoreValue(), credibility: sc.cred, risk: sc.risk,
    markers: state.timingMarkers || [], positions: pos, autoSim: sim,
    source: state.klineSource || '' });
}
/* v3.62 Amani答非所问修复:问题里写明的币种优先于当前币。
   巡检实测:当前MAGMA问「ETH 这个币能不能做空」旧版答MAGMA——
   「这个币」分支抢先且符号正则只认第一个大写词。 */
function agentExplicitSymbols(q) {
  /* v3.62 按提问顺序返回全部明示币种：匹配按出现位置排序、同位置长
     别名优先（比特币现金=BCH 不被比特币=BTC 抢、以太坊经典=ETC 不被
     以太坊=ETH 抢），重叠的短匹配丢弃；英文/拼音全称（bitcoin/
     ethereum/solana/bitebi）按词边界匹配，optimism 里的 op 之类子串
     不误伤；1000PEPE 保留数字前缀，不降级成 PEPE。 */
  var raw = String(q || ''), lower = raw.toLowerCase();
  var stop = { AI: 1, USDT: 1, USD: 1, BUG: 1, API: 1, WS: 1, RSI: 1, MACD: 1,
    MA: 1, OK: 1, K: 1, U: 1, HL: 1, OI: 1, ATR: 1, EMA: 1, SMA: 1, APP: 1 };
  var aliases = (window.CRAnalysis && CRAnalysis.COIN_ALIASES) || {};
  function known(sym) {
    return !!(state.tickers[sym] || state.watchlist.indexOf(sym) >= 0 || aliases[sym]);
  }
  var hits = [];
  /* 代码 token：可带数字前缀（1000PEPE），可带 USDT/PERP 后缀 */
  var tokRe = /[0-9]*[A-Za-z][A-Za-z0-9]{1,11}/g, m;
  while ((m = tokRe.exec(raw))) {
    var t = m[0].toUpperCase().replace(/USDT$/, '').replace(/PERP$/, '');
    if (!t || stop[t]) continue;
    var base = t.replace(/^[0-9]+/, '');
    if (known(t) || (/^[0-9]+[A-Z]{2,}$/.test(t) && known(base)))
      hits.push({ sym: t, pos: m.index, len: m[0].length });
  }
  /* 中文别名：子串匹配（靠长别名优先+重叠丢弃防抢） */
  /* 英文/拼音别名：词边界匹配，别名内允许空格/连字符（bitcoin cash） */
  Object.keys(aliases).forEach(function (sym) {
    (aliases[sym] || []).forEach(function (al) {
      if (/[\u4e00-\u9fff]/.test(al)) {
        var i = raw.indexOf(al);
        if (i >= 0) hits.push({ sym: sym, pos: i, len: al.length });
      } else {
        var pat = al.toLowerCase().split('').map(function (ch) {
          return ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        }).join('[\\s\\-_]*');
        var mm = new RegExp('(^|[^a-z0-9])(' + pat + ')(?![a-z0-9])').exec(lower);
        if (mm) hits.push({ sym: sym, pos: mm.index + mm[1].length, len: mm[2].length });
      }
    });
  });
  hits.sort(function (a, b) { return a.pos - b.pos || b.len - a.len; });
  var out = [], spans = [];
  hits.forEach(function (h) {
    if (out.indexOf(h.sym) >= 0) return;
    for (var i = 0; i < spans.length; i++)
      if (h.pos < spans[i][1] && spans[i][0] < h.pos + h.len) return; /* 与已选重叠 */
    out.push(h.sym); spans.push([h.pos, h.pos + h.len]);
  });
  return out;
}
function agentExplicitSymbol(q) {
  var list = agentExplicitSymbols(q);
  return list.length ? list[0] : null;
}
function agentMultiNote(symbols) {
  if (!symbols || symbols.length < 2) return '';
  return '你问了 ' + symbols.join(' 和 ') + '，本次先答 ' + symbols[0] +
    '，' + symbols.slice(1).join('、') + ' 请单独问，我不会拿 ' +
    symbols[0] + ' 的数据冒充其它币。\n';
}
/* v3.62 问句周期解析：15分钟/1小时/4小时/日线/15m/4h 等，取最先出现的；
   24小时里的4小时、115分钟里的15分钟不误判（数字前置守卫）。 */
function agentParsePeriod(q) {
  var raw = String(q || ''), cands = [];
  var zhNum = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '十五': 15, '三十': 30 };
  var re = /(^|[^0-9])(1|3|5|15|30)\s*分钟|(^|[^0-9])(1|4)\s*(?:小时|h\b)|(^|[^0-9])(十五|三十|一|二|三|四|五)\s*(分钟|小时)|日线|日K|日k|(^|[^0-9a-zA-Z])(1m|3m|5m|15m|30m|1h|4h|1d)(?![a-zA-Z0-9])/gi, m;
  while ((m = re.exec(raw))) {
    var p = null;
    if (m[2]) p = m[2] + 'm';
    else if (m[4]) p = m[4] + 'h';
    else if (m[6]) { var n = zhNum[m[6]];
      p = m[7] === '分钟' ? (PERIODS.indexOf(n + 'm') >= 0 ? n + 'm' : null)
        : (PERIODS.indexOf(n + 'h') >= 0 ? n + 'h' : null); }
    else if (m[9]) p = m[9].toLowerCase();
    else p = '1d'; /* 日线/日K */
    if (p && PERIODS.indexOf(p) >= 0) cands.push({ pos: m.index, period: p });
  }
  cands.sort(function (a, b) { return a.pos - b.pos; });
  return cands.length ? cands[0].period : null;
}
/* v3.62 资金费率按问的币答：其它币只用该币 ticker，不借当前币 deriv */
function agentFundingAnswer(sym) {
  var t = state.tickers[sym] || {};
  var d = sym === state.symbol ? (state.deriv || {}) : {};
  var fi = fundingInfo(d, t);
  if (!fi) return sym + ' 资金费率未知：当前行情里没有 ' + sym +
    ' 的费率数据，我不拿当前币 ' + state.symbol + ' 的费率冒充。切到 ' +
    sym + ' 或等行情刷新后再问。';
  return sym + ' 资金费率 ' + fi.text + '，' + fi.annualText +
    (fi.crowded === 'long' ? '。多头付费偏高，多头拥挤，追多防回调。'
      : fi.crowded === 'short' ? '。空头付费偏高，空头拥挤，追空防轧空。'
      : '。费率在中性附近。');
}
function huntContextText(hz) {
  if (!hz) return '猎杀区未知（数据不足或缓存过期），不编造距离。';
  return '猎杀区（' + (hz.period || '1h') + '周期，' + hz.source + '）：' +
    huntRealText(hz) + '；估算带：' +
    (hz.upper ? '上方空头猎杀区 带边+' + hz.upper.distPct.toFixed(2) + '%/中心+' +
      (hz.upper.centerDistPct == null ? hz.upper.distPct : hz.upper.centerDistPct).toFixed(2) +
      '% 强度' + hz.upper.strength + (hz.upper.confirm ? ' ' + hz.upper.confirm + '确认' : hz.upper.intradayPierce ? ' 盘中刺穿未确认' : '') : '上方无明显猎杀区') + '；' +
    (hz.lower ? '下方多头猎杀区 带边-' + hz.lower.distPct.toFixed(2) + '%/中心-' +
      (hz.lower.centerDistPct == null ? hz.lower.distPct : hz.lower.centerDistPct).toFixed(2) +
      '% 强度' + hz.lower.strength + (hz.lower.confirm ? ' ' + hz.lower.confirm + '确认' : hz.lower.intradayPierce ? ' 盘中刺穿未确认' : '') : '下方无明显猎杀区') +
    '。' + hz.waitText + '。只认已收盘刺穿深入带内后收回为确认，碰边/盘中不算。' +
    (hz.dataMeta ? '数据：' + hz.dataMeta.label + '。' : '数据年龄/覆盖未知。') +
    (hz.comp ? '\nAI综合强度 ' + hz.comp.score + ' ' + hz.comp.dir + '（证据分非胜率，单族不判方向）分项：' +
      hz.comp.parts.map(function (pt) { return pt.name + ' ' + pt.note + (pt.pts ? ' ' + (pt.dir === 'long' ? '多+' : '空+') + pt.pts : ''); }).join('；') +
      (hz.comp.conflicts.length ? '。冲突：' + hz.comp.conflicts.join('；') : '') +
      '。触发：' + hz.comp.trigger + (hz.comp.invalidation ? '，失效位 ' + fmtPrice(hz.comp.invalidation) : '') + '。' : '');
}
/* 问别的币:拉该币K线单独解读,不拿当前币冒充;拉不到明说 */
async function explainSymbolChart(sym, q, period) {
  /* v3.62 按问句周期拉K线解读，回答头明示实际周期；没问周期用当前周期 */
  var per = PERIODS.indexOf(period) >= 0 ? period : state.period;
  var t = state.tickers[sym] || { symbol: sym };
  var isCur = sym === state.symbol;
  var raw = await safe(function () { return API.getKlines(sym, per, 200, {}); }, null);
  var cs = normCandles(raw);
  if (!cs.length) return sym + ' 现价 ' + fmtPrice(t.price) + '（24h ' + fmtPct(t.change) +
    '）。你问的是 ' + sym + ' ' + per + ' 周期' +
    (isCur ? '' : '，不是当前币 ' + state.symbol) +
    '，但 ' + sym + ' 的 ' + per + ' K线暂时拉不到，我不拿' +
    (isCur ? '其它周期' : '当前币') + '数据冒充。点搜索切到 ' + sym + ' 后我再按图解读。';
  var fi = fundingInfo(isCur ? (state.deriv || {}) : {}, t);
  var ctx = window.CRAnalysis.buildChartContext({ symbol: sym, period: per,
    ticker: t, candles: cs, consensus: null,
    funding: fi ? fi.text + '，' + fi.annualText : null,
    signalScore: null, credibility: null, risk: null, markers: [], positions: [],
    source: (raw && raw.source) || '' });
  var hz = null;
  try { hz = window.CRHunting ? CRHunting.compute(cs,
    { price: t.price, funding: huntFunding(t), excludeLast: true,
      symbol: sym, hlReal: hlRealFor(sym), hlRealError: hlRealState.error }) : null;
    if (hz) { hz.symbol = sym; hz.period = per;
      var _lc4 = cs[cs.length - 1]; hz.dataAt = _lc4 ? (_lc4.time != null ? _lc4.time : _lc4.t) : null;
      hz.comp = gateHuntComp(CRHunting.composite(cs, { hunt: hz, funding: huntFunding(t),
        excludeLast: true, trendScore: huntTrendScore(t, cs) }), hz, cs.length, per);
      hz.dataMeta = hz.comp ? hz.comp.dataMeta : null; }
  } catch (e) {}
  return '（你问的是 ' + sym + ' ' + per + ' 周期，以下按 ' + sym + ' ' + per +
    ' K线解读' + (isCur ? '，当前图周期是 ' + state.period + '，未切换你的图表'
      : '，不是当前币 ' + state.symbol) +
    '；聪明钱共识只对当前币有数据，此处标未知不串币）\n' +
    window.CRAnalysis.explainChartContext(ctx, q) + '\n' + huntContextText(hz);
}
function explainCurrentChart(q) {
  var base = window.CRAnalysis.explainChartContext(currentAIContext(), q || '解读当前K线图和币种');
  try { base += '\n' + huntContextText(huntFresh(state.symbol, state.period)); } catch (e) {}
  try { if (window.SmartPro) { var fi2 = SmartPro.interpretFunds(proFundInput());
    if (fi2 && fi2.conclusion) base += '\n资金面：' + fi2.conclusion; } } catch (e) {}
  try { if (window.SmartValue && state.smartActivity) {
    var sv = SmartValue.conclusionForCoin(state.smartActivity, state.symbol);
    if (sv) base += '\n聪明钱：' + sv; } } catch (e) {}
  return base;
}
function enterAmani() {
  agentUnread = 0; renderAgentBadges();
  var am=$('agentMode'); if(am) am.textContent = 'v3.62 · ' + state.symbol + ' ' + state.period + ' · ' + agentModeText();
  var tg=$('autoModelToggle'); if(tg) tg.checked = settings.autoModelExplain !== false;
  aiManagerRun('进入Amani版块', true);
  var chat=$('agentChat'); if(chat) chat.scrollTop = chat.scrollHeight;
  requestAnimationFrame(function(){ var board=$('aiAnswerBoard'); if(board) board.scrollIntoView({block:'start'}); });
}

var autoModelBusy = false, autoModelLastAt = 0, autoModelLastKey = '';
function autoModelContextKey() {
  var t = state.tickers[state.symbol] || {}, sc = signalScores();
  var priceBucket = t.price ? Math.round(Math.log(t.price) * 200) : 0;
  return [state.symbol, state.period, Math.round((signalScoreValue() || 0) / 10),
    Math.round((sc.risk || 0) / 10), priceBucket].join('|');
}
function setAutoModelState(text) { var el = $('autoModelState'); if (el) el.textContent = text; }
async function localModelExplain(q) {
  var bridge = window.ChainRadarDesktop;
  if (!bridge || !bridge.localModelExplain) return null;
  try {
    var r = await bridge.localModelExplain({ question: q,
      system: window.CRAnalysis.chartContextPrompt(currentAIContext(), q) + '\n' + huntContextText(huntFresh(state.symbol, state.period)) + '\n结论必须与综合强度一致：综合弃权时不得给做多/做空结论，只能说弃权等确认。',
      symbol: state.symbol, period: state.period });
    if (r && r.ok && r.text) return { text: r.text, source: r.source || '本地Qwen模型' };
    if (r && r.reason) setAutoModelState(r.reason);
  } catch (e) { setAutoModelState('本地模型调用失败，已自动兜底'); }
  return null;
}
async function modelExplain(q, manual) {
  var local = await localModelExplain(q);
  if (local) return local;
  /* 默认自动路径（自动解释/调度巡检）：熔断封禁期直接返回不发请求 */
  var ext = await externalAI(q, { manual: !!manual });
  if (ext) return { text: ext, source: '已配置外部AI模型' };
  return { text: explainCurrentChart(q), source: '内置LightGBM/规则模型' };
}
async function autoModelExplain(reason, force) {
  if (settings.autoModelExplain === false || autoModelBusy) return false;
  var key = autoModelContextKey(), now = Date.now();
  if (!force && key === autoModelLastKey) return false;
  if (!force && now - autoModelLastAt < 20000) return false;
  autoModelBusy = true; autoModelLastAt = now; autoModelLastKey = key;
  setAutoModelState('模型解释中…');
  try {
    var q = '随时自动解释当前K线图和币种：给结论、依据数字、关键位、触发与失效条件，少套话。触发原因：' + (reason || '行情变化');
    var r = await modelExplain(q);
    agentSay('【自动模型解释 · ' + r.source + '】\n' + r.text, 'amani', 'push');
    setAutoModelState('模型已解释 ' + timeStr(Date.now()));
    var up = $('agentUpdated'); if (up) up.textContent = timeStr(Date.now());
    return true;
  } catch (e) {
    setAutoModelState('模型解释失败，等待下次自动重试');
    return false;
  } finally { autoModelBusy = false; }
}

/* ═══ v3.51 AI 调度中心：多模型并行 + 各功能并行巡检 + 安全动作 ═══ */
var aiManagerBusy = false, aiManagerLastAt = 0, aiManagerLastKey = '', aiManagerLastRefreshAt = 0;
function aiManagerCandles() {
  return (state.chartData[state.activeChart || 0] && state.chartData[state.activeChart || 0].candles) || state.candles || [];
}
function aiManagerEnabled() {
  try { return window.CRV332 ? CRV332.enabledModels() : ['lightgbm']; }
  catch (e) { return ['lightgbm']; }
}
function renderAiManagerBoard(result, running) {
  var el = $('aiManagerBoard'); if (!el) return;
  var mode = settings.aiManagerMode || 'assist';
  var modeTx = mode === 'off' ? '已关' : mode === 'observe' ? '观察模式（只报告不动手）' : '辅助模式（自动刷新/提醒，不真实下单）';
  if (running) {
    el.innerHTML = '<div class="aim-head"><b>AI 调度中心 v3.62</b><span class="aim-running">多模型与各功能并行运行中…</span></div>' +
      '<p class="muted small">' + esc(modeTx) + ' · LightGBM / Kronos / Chronos / CryptoBERT / Qwen解释 / 行情 / 聪明钱 / 风险 / 跟单 / 数据 / 快讯同时跑，单车道超时不阻塞其他。</p>';
    return;
  }
  if (!result) {
    el.innerHTML = '<div class="aim-head"><b>AI 调度中心 v3.62</b><span>' + esc(modeTx) + '</span></div>' +
      '<p class="muted small">点「立即并行巡检」或对 Amani 说「AI调度全面巡检」，这里会逐条显示每个模型和功能车道的状态、耗时与结论。</p>';
    return;
  }
  var f = result.fusion;
  el.innerHTML = '<div class="aim-head"><b>AI 调度中心 v3.62</b><span>' + esc(modeTx) + '</span></div>' +
    '<div class="aim-decision"><b>' + esc(state.symbol) + ' ' + esc(f.decision) + '</b>' +
    '<span>证据分 ' + f.score + ' · 置信 ' + f.confidence + ' · 覆盖 ' + f.coverage + '% · 冲突 ' +
    Math.round(f.conflict * 100) + '% · 风险 ' + (f.risk == null ? '--' : f.risk) + '</span>' +
    '<span class="muted small">' + esc(f.why.join('；')) + ' · 并行总耗时 ' + result.totalMs + 'ms · ' +
    result.okCount + '/' + result.lanes.length + ' 车道可用 · ' + timeStr(result.at) + '</span></div>' +
    '<div class="aim-grid">' + result.lanes.map(function (x) {
      return '<div class="aim-lane ' + esc(x.status) + '"><b>' + esc(x.label) + '</b>' +
        '<span class="aim-ms num">' + x.ms + 'ms</span><p>' + esc(x.summary) + '</p></div>';
    }).join('') + '</div>' +
    '<p class="aim-actions"><b>调度动作：</b>' + esc(result.actions.map(function (a) { return a.label; }).join('；')) +
    (result.executed.length ? '<br><b>已自动执行：</b>' + esc(result.executed.join('；')) : '') +
    '<br><span class="muted small">安全边界：只刷新/渲染/提醒/模拟风控提示；不自动真实下单、不改真实交易参数、不承诺收益。下载模型未接运行时会明示，不冒充推理。</span></p>';
}
async function aiManagerRun(reason, force) {
  if (!window.CROrchestrator || aiManagerBusy) return false;
  if ((settings.aiManagerMode || 'assist') === 'off' && !force) return false;
  var now = Date.now();
  if (!force && now - aiManagerLastAt < 20000) return false;
  aiManagerBusy = true; aiManagerLastAt = now;
  renderAiManagerBoard(null, true); setAutoModelState('AI并行调度中…');
  try {
    var candles = aiManagerCandles(), enabled = aiManagerEnabled();
    var has = function (id) { return enabled.indexOf(id) >= 0; };
    var sc = signalScores(), factors = signalFactors();
    var tasks = [
      { id: 'lightgbm', label: 'LightGBM 主判断', timeoutMs: 8000, run: async function () {
          var r = window.CRShadow ? CRShadow.predictLgbm(candles) : null;
          if (!r) return { ok: false, summary: 'K线不足60根，暂不可用' };
          return { ok: true, family: 'trend', vote: (r.probUp - 0.5) * 2, weight: 3,
            summary: '未来4根上涨概率 ' + Math.round(r.probUp * 100) + '%，' + r.direction +
              '（本地真推理，样本外53.5%弱信号）' };
        } },
      { id: 'kronos', label: 'Kronos K线形态', timeoutMs: 12000, run: async function () {
          if (settings.kronosEndpoint && window.CRShadow) {
            var kr = await CRShadow.fetchKronos(settings.kronosEndpoint, state.symbol, state.period, candles);
            if (kr) return { ok: true, family: 'trend', vote: (kr.probUp - 0.5) * 2, weight: 2.2,
              summary: '接口推理上涨概率 ' + Math.round(kr.probUp * 100) + '%，' + kr.direction };
          }
          var tp = CROrchestrator.trendProxy(candles);
          if (!tp) return { ok: false, summary: 'K线不足，形态暂不可用' };
          var dl = has('kronos-base') || has('kronos-small');
          return { ok: true, family: 'trend', vote: tp.vote, weight: 1.1,
            summary: (dl ? '已下载已启用，运行时未接入；' : '未下载/未启用；') +
              '形态规则代理：' + tp.structure + '，10根动量 ' + tp.mom10Pct + '%（不冒充Kronos推理）' };
        } },
      { id: 'chronos', label: 'Chronos 波动风险', timeoutMs: 8000, run: async function () {
          var vp = CROrchestrator.volatilityProxy(candles);
          if (!vp) return { ok: false, summary: 'K线不足，波动暂不可用' };
          var dl = has('chronos-2') || has('chronos-bolt-small');
          return { ok: true, risk: vp.risk, weight: 0,
            summary: (dl ? '已下载已启用，运行时未接入；' : '未下载/未启用；') +
              '波动规则代理：' + vp.level + '，近20根波动 ' + vp.volPct + '%，风险 ' + vp.risk };
        } },
      { id: 'cryptobert', label: 'CryptoBERT 新闻情绪', timeoutMs: 8000, run: async function () {
          var texts = (state.news || []).map(function (n) { return n.text || n.title || ''; });
          var sp = CROrchestrator.sentimentProxy(state.fng && state.fng.value, texts);
          if (!sp) return { ok: false, summary: '情绪/快讯数据暂不可用' };
          return { ok: true, family: 'sentiment', vote: sp.vote, weight: 0.8,
            summary: (has('cryptobert') ? '已下载已启用，运行时未接入；' : '未下载/未启用；') +
              '情绪规则代理：' + sp.note + '（不冒充CryptoBERT推理）' };
        } },
      { id: 'factors', label: '证据因子融合', timeoutMs: 8000, run: async function () {
          var usable = factors.filter(function (x) { return x.value != null; });
          if (!usable.length) return { ok: false, summary: '共识/资金流/费率因子暂不可用' };
          var avg = usable.reduce(function (s2, x) { return s2 + x.value; }, 0) / usable.length;
          return { ok: true, family: 'positioning', vote: Math.max(-1, Math.min(1, avg / 70)), weight: 2.6, risk: sc.risk,
            summary: usable.map(function (x) { return x.name + ' ' + (x.value > 0 ? '+' : '') + x.value; }).join(' · ') };
        } },
      { id: 'explain', label: 'Qwen/外部AI解释', timeoutMs: 35000, run: async function () {
          if (settings.autoModelExplain === false) return { ok: false, summary: '自动解释已关' };
          var r = await modelExplain('AI调度并行解释当前K线图和币种：结论、依据数字、关键位、触发与失效条件。触发：' + (reason || '巡检'));
          return { ok: true, summary: r.source + '：' + String(r.text).replace(/\s+/g, ' ').slice(0, 180) };
        } },
      { id: 'market', label: '行情功能', timeoutMs: 8000, run: async function () {
          var list = state.tickerList || [];
          var extremes = list.filter(function (t) { return t.change != null && Math.abs(t.change) >= 10; }).length;
          return { ok: list.length > 0, summary: list.length ? ('已接入 ' + list.length + ' 个交易对，24h异动≥10% 共 ' + extremes + ' 个') : '行情暂不可用，等待刷新' };
        } },
      { id: 'smart', label: '聪明钱功能', timeoutMs: 8000, run: async function () {
          var c = state.consensus;
          return { ok: !!c, family: 'positioning', vote: c ? Math.max(-1, Math.min(1, c.score / 80)) : null, weight: c ? 1.6 : 0,
            summary: c ? ('共识 ' + (c.score > 0 ? '+' : '') + Math.round(c.score) + '，多头 ' +
              (c.longPct == null ? '--' : c.longPct.toFixed(0) + '%') + (c.stale ? '（缓存）' : '')) : '共识暂不可用' };
        } },
      { id: 'risk', label: '风险/持仓功能', timeoutMs: 8000, run: async function () {
          var pos = []; try { pos = positionsOf(copyState()); } catch (e) {}
          return { ok: true, risk: sc.risk, summary: '风险 ' + (sc.risk == null ? '未知' : sc.risk + '/100') + '，可信度 ' + (sc.cred == null ? '未知' : sc.cred) +
            '，跟单持仓 ' + pos.length + ' 个' + (sc.risk >= 85 ? '，高风险建议降杠杆缩仓' : '') };
        } },
      { id: 'copy', label: '跟单/模拟功能', timeoutMs: 8000, run: async function () {
          var st = copyState() || {}, auto = st.auto || {}, simOn = false, simTx = '';
          try { simOn = autoSim.config().enabled; var ss = autoSim.stats();
            simTx = '自动模拟' + (simOn ? '开' : '关') + '，' + ss.totalTrades + '笔胜率' +
              (ss.winRate == null ? '--' : Math.round(ss.winRate) + '%'); } catch (e) { simTx = '自动模拟状态暂不可用'; }
          return { ok: true, summary: simTx + '；自动跟单' + (auto.enabled ? ('开（' + (auto.mode === 'real' ? '真实通道' : '模拟') + '）') : '关') + '，调度不自动改真实参数' };
        } },
      { id: 'data', label: '数据连接功能', timeoutMs: 8000, run: async function () {
          var age = state.tickersAt ? Math.round((Date.now() - state.tickersAt) / 1000) : null;
          return { ok: !!state.connected, summary: (state.connected ? '已连接' : '重连中') +
            '，延迟 ' + (state.latencyMs == null ? '--' : state.latencyMs + 'ms') +
            '，行情年龄 ' + (age == null ? '--' : age + '秒') };
        } },
      { id: 'news', label: '快讯/异动功能', timeoutMs: 8000, run: async function () {
          var an = detectAnomalies();
          return { ok: true, summary: an.length ? ('异动 ' + an.length + ' 条，最高' +
            ['一般', '重要', '紧急'][Math.max.apply(null, an.map(function (a) { return a.level; })) - 1] +
            '：' + an[0].text) : '暂无重要异动，常驻监测中' };
        } },
      { id: 'models', label: '本地模型管理', timeoutMs: 8000, run: async function () {
          return { ok: true, summary: '已启用 ' + enabled.length + ' 个：' + enabled.join('、') +
            '；未接运行时的大模型只作状态+规则代理' };
        } }
    ];
    var parallel = await CROrchestrator.runParallel(tasks);
    var fusion = CROrchestrator.fuseEvidence(parallel.lanes);
    var anomalies = detectAnomalies();
    var missing = ['kronos-base', 'chronos-2', 'cryptobert'].filter(function (id) {
      return enabled.indexOf(id) < 0 && !(id === 'kronos-base' && has('kronos-small')) &&
        !(id === 'chronos-2' && has('chronos-bolt-small')); });
    var actions = CROrchestrator.planActions({
      dataStale: !state.connected || !state.tickersAt || Date.now() - state.tickersAt > 90000,
      smartStale: !state.leadersAt || Date.now() - state.leadersAt > 600000,
      anomalyLevel: anomalies.length ? Math.max.apply(null, anomalies.map(function (a) { return a.level; })) : 0,
      risk: fusion.risk, modelsMissing: missing });
    var executed = [];
    if ((settings.aiManagerMode || 'assist') === 'assist') {
      var needRefresh = actions.some(function (a) { return a.id === 'refresh-data' || a.id === 'refresh-smart'; });
      if (needRefresh && Date.now() - aiManagerLastRefreshAt > 120000) {
        aiManagerLastRefreshAt = Date.now();
        await Promise.allSettled([refreshTickers(), refreshDeriv(), refreshBookTrades(),
          refreshConsensus(), refreshFng(), refreshSmart()]);
        executed.push('已并行刷新行情/盘口/共识/情绪/聪明钱');
      }
      try { buildNews(); renderBrief(); renderAnomalies(); if (state.view === 'home') renderHome(); } catch (e) {}
      executed.push('已更新简报/异动/首页');
      if (fusion.risk != null && fusion.risk >= 85) {
        pushAlert('AI调度高风险警告：' + state.symbol + ' 风险' + fusion.risk + '，建议降杠杆缩仓，是否全停由你决定', state.symbol);
        executed.push('高风险已进提醒中心（未自动全停）');
      }
    }
    var result = { lanes: parallel.lanes, totalMs: parallel.totalMs, okCount: parallel.okCount,
      fusion: fusion, actions: actions, executed: executed, at: Date.now(), reason: reason || '' };
    renderAiManagerBoard(result, false);
    setAutoModelState('AI调度完成 ' + timeStr(Date.now()));
    var key = [state.symbol, state.period, fusion.decision, Math.round(fusion.score * 5),
      anomalies.length ? anomalies[0].level : 0].join('|');
    if (force || key !== aiManagerLastKey) {
      aiManagerLastKey = key;
      var explainLane = parallel.lanes.filter(function (x) { return x.id === 'explain'; })[0];
      agentSay('【AI并行调度 · ' + (reason || '巡检') + '】\n结论：' + state.symbol + ' ' + fusion.decision +
        '，证据分 ' + fusion.score + '，置信 ' + fusion.confidence + '，覆盖 ' + fusion.coverage +
        '%，冲突 ' + Math.round(fusion.conflict * 100) + '%，风险 ' + (fusion.risk == null ? '--' : fusion.risk) +
        '。' + fusion.why.join('；') + '。\n并行 ' + parallel.lanes.length + ' 车道，总耗时 ' +
        parallel.totalMs + 'ms，可用 ' + parallel.okCount + ' 条。调度动作：' +
        actions.map(function (a) { return a.label; }).join('；') +
        (executed.length ? '。已执行：' + executed.join('；') : '') +
        (explainLane && explainLane.ok ? '\n模型解释：' + explainLane.summary : '') +
        '\n各模型/功能明细在上方调度中心逐条显示。', 'amani', 'push');
    }
    var up = $('agentUpdated'); if (up) up.textContent = timeStr(Date.now());
    return true;
  } catch (e) {
    setAutoModelState('AI调度失败，等待下次巡检');
    return false;
  } finally { aiManagerBusy = false; }
}

function openAgent() {
  if (isMobile()) setMobileTab('amani'); else setView('amani');
}
function renderAgentBadges() {
  [$('agentBadge'), $('agentFabBadge')].forEach(function (b) {
    if (b) { b.hidden = !agentUnread; b.textContent = agentUnread > 99 ? '99+' : agentUnread; } });
}
/* v3.51 AI回答板块：最新回答固定置顶，输入后先显示正在回答，答完闪烁定位 */
var agentPendingQuestion = '', agentManualAnswerAt = 0;
function flashLatestAnswer() {
  var box = $('agentLatestAnswer'); if (!box) return;
  box.scrollTop = 0;
  box.classList.remove('aab-flash'); void box.offsetWidth; box.classList.add('aab-flash');
  /* 不 scrollIntoView：手机端会把回答板块标题滚出可视区，板块本身已置顶 */
}
function showLatestAnswer(text, kind, question) {
  var label = $('agentLatestLabel'), qEl = $('agentLatestQuestion'),
      tx = $('agentLatestText'), meta = $('agentLatestMeta');
  if (!tx) return;
  if (label) label.textContent = kind === 'push' ? '最新自动回答' :
    kind === 'receipt' ? '最新执行结果' : '最新回答';
  if (qEl) { qEl.hidden = !question; qEl.textContent = question ? '你问：' + question : ''; }
  tx.textContent = text;
  var t = state.tickers[state.symbol] || {};
  if (meta) meta.textContent = 'v3.62 · ' + state.symbol + ' ' + state.period +
    ' 现价 ' + fmtPrice(t.price) + ' · ' + timeStr(Date.now()) + ' · ' + agentModeText() +
    '。本地模型快且隐私，API通常更聪明；来源以回答内标注为准。';
  flashLatestAnswer();
}
function showAnswerPending(q) {
  agentPendingQuestion = q;
  var label = $('agentLatestLabel'), qEl = $('agentLatestQuestion'),
      tx = $('agentLatestText'), meta = $('agentLatestMeta');
  if (label) label.textContent = '正在回答…';
  if (qEl) { qEl.hidden = false; qEl.textContent = '你问：' + q; }
  if (tx) tx.textContent = 'AI正在思考，回答出来后会固定显示在这个板块，不用翻找。';
  if (meta) meta.textContent = '正在调用本地模型 / 已配置API / 内置模型，完成后标明来源。';
  flashLatestAnswer();
}
function agentSay(text, who, kind) {
  var chat = $('agentChat'), div = document.createElement('div');
  div.className = 'msg ' + (who === 'me' ? 'me' : 'amani') + (kind ? ' ' + kind : '');
  div.textContent = text;
  if (who !== 'me') { var src = document.createElement('span'); src.className = 'm-src';
    var t = state.tickers[state.symbol] || {};
    src.textContent = 'v3.62 · 依据 ' + state.symbol + ' ' + state.period + ' 现价 ' + fmtPrice(t.price) +
      ' · ' + timeStr(Date.now()) + ' · ' + agentModeText();
    div.appendChild(src); }
  chat.appendChild(div);
  while (chat.children.length > 100) chat.removeChild(chat.firstChild); /* v3.32 长运行DOM封顶 */
  chat.scrollTop = chat.scrollHeight;
  if (who !== 'me') {
    /* 手动提问优先：正在回答或刚答完2分钟内，自动巡检/异动只进历史，不抢最新回答板块 */
    var autoPush = kind === 'push' &&
      (agentPendingQuestion || Date.now() - agentManualAnswerAt < 120000);
    if (!autoPush) {
      var pendingQ = agentPendingQuestion; agentPendingQuestion = '';
      if (pendingQ) agentManualAnswerAt = Date.now();
      showLatestAnswer(text, kind, pendingQ);
    }
  }
  if (who !== 'me' && document.body.dataset.view !== 'amani') { agentUnread++; renderAgentBadges(); }
  return div;
}
/*EXTAI_BREAKER_START*/
/* v3.63 外部AI熔断状态机（纯逻辑，tools/test-v363-app.js 抽取验证）：
   401/402/403 硬封禁6小时（改配置清封禁）；429 退避5→10→20→40→60分钟；
   5xx/网络/其他失败退避1→2→4→…→30分钟；成功全清。
   自动调用封禁期直接拒绝不发请求；手动提问允许试一次。 */
function extAiBreakerNew() {
  return { blockedUntil: 0, kind: '', reason: '', fails429: 0, failsNet: 0,
    toastedKey: '', inflight: null, inflightQ: '', cfgSig: '' };
}
function extAiBreakerDecision(st, now, manual) {
  if (!st || !st.blockedUntil || now >= st.blockedUntil)
    return { allow: true, trial: false };
  if (manual) return { allow: true, trial: true };
  return { allow: false, trial: false, retryAt: st.blockedUntil, reason: st.reason };
}
function extAiBreakerFail(st, status, now, manual) {
  var mins, kind, reason;
  if (status === 401 || status === 402 || status === 403) {
    kind = 'hard'; mins = 360;
    reason = status === 402 ? '外部AI余额不足（402），自动调用已暂停6小时；充值或改配置后恢复，手动提问可试一次'
      : '外部AI密钥无效或无权限（' + status + '），自动调用已暂停6小时；改配置后恢复，手动提问可试一次';
    st.fails429 = 0; st.failsNet = 0;
  } else if (status === 429) {
    kind = 'rate'; st.fails429 = (st.fails429 || 0) + 1;
    mins = Math.min(60, 5 * Math.pow(2, st.fails429 - 1));
    reason = '外部AI限流（429），自动调用退避' + mins + '分钟；手动提问可试一次';
  } else {
    kind = 'net'; st.failsNet = (st.failsNet || 0) + 1;
    mins = Math.min(30, Math.pow(2, st.failsNet - 1));
    reason = '外部AI服务/网络失败' + (status ? '（' + status + '）' : '') +
      '，自动调用退避' + mins + '分钟；手动提问可试一次';
  }
  st.kind = kind; st.reason = reason; st.blockedUntil = now + mins * 60000;
  /* toast 只提示一次：同一封禁期不重复弹；手动试失败形成新封禁期再提示。
     429/网络的自动失败不弹（防巡检刷屏），手动失败才弹。 */
  var key = kind + '|' + st.blockedUntil, toastMsg = null;
  if (st.toastedKey !== key && (kind === 'hard' || manual)) {
    st.toastedKey = key; toastMsg = reason;
  }
  return { blockedUntil: st.blockedUntil, mins: mins, kind: kind,
    reason: reason, toast: toastMsg };
}
function extAiBreakerSuccess(st) {
  st.blockedUntil = 0; st.kind = ''; st.reason = '';
  st.fails429 = 0; st.failsNet = 0; st.toastedKey = '';
}
function extAiBreakerReset(st) { /* 保存/清除AI配置时调用 */
  extAiBreakerSuccess(st); st.cfgSig = '';
}
/*EXTAI_BREAKER_END*/
var extAiBreaker = extAiBreakerNew();
function resetExtAiBreaker() { extAiBreakerReset(extAiBreaker); }
function extAiCfgSig(c) { /* 配置指纹只存哈希，不记录/输出密钥 */
  var raw = (c.url || '') + '|' + (c.model || '') + '|' + (c.key || '');
  var h = 5381;
  for (var i = 0; i < raw.length; i++) h = ((h * 33) ^ raw.charCodeAt(i)) >>> 0;
  return 's' + h.toString(16) + ':' + raw.length;
}
async function externalAI(q, opts) {
  var manual = !!(opts && opts.manual);
  var c = aiConfig(); if (!c || !c.url) return null;
  var sig = extAiCfgSig(c);
  if (extAiBreaker.cfgSig && extAiBreaker.cfgSig !== sig)
    extAiBreakerSuccess(extAiBreaker); /* 配置变更清封禁 */
  extAiBreaker.cfgSig = sig;
  /* 同刻 inflight 合并：同问题共用一个请求；不同问题等在途结束再判熔断，
     避免自动巡检+手动提问同刻双发（也避免拿A的回答冒充B） */
  while (extAiBreaker.inflight) {
    if (extAiBreaker.inflightQ === q) return extAiBreaker.inflight;
    try { await extAiBreaker.inflight; } catch (e) {}
  }
  var dec = extAiBreakerDecision(extAiBreaker, Date.now(), manual);
  if (!dec.allow) return null; /* 自动调用封禁期：不发请求，静默走本地兜底 */
  var prom = (async function () {
    var ctx = currentAIContext();
    var msgs = [{ role: 'system', content: window.CRAnalysis.chartContextPrompt(ctx, q) + '\n' + huntContextText(huntFresh(state.symbol, state.period)) + '\n结论必须与综合强度一致：综合弃权时不得给做多/做空结论，只能说弃权等确认。' }]
      .concat(agentHistory.slice(-6)).concat([{ role: 'user', content: q }]);
    var status = 0;
    try {
      var ctrl = new AbortController(); var timer = setTimeout(function () { ctrl.abort(); }, 30000);
      var res;
      try {
        res = await fetch(c.url.replace(/\/$/, '') + '/chat/completions', {
          method: 'POST', signal: ctrl.signal,
          headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + (c.key || '') },
          body: JSON.stringify({ model: c.model || 'gpt-4o-mini', messages: msgs }) });
      } finally { clearTimeout(timer); }
      status = res.status;
      if (!res.ok) throw new Error('HTTP ' + status);
      var data = await res.json();
      var content = data.choices && data.choices[0] && data.choices[0].message &&
        data.choices[0].message.content;
      if (content && String(content).trim()) {
        extAiBreakerSuccess(extAiBreaker); /* 手动试成功清封禁 */
        return content;
      }
      throw new Error('外部AI返回空内容');
    } catch (e) {
      var f = extAiBreakerFail(extAiBreaker, status, Date.now(), manual);
      if (f.toast) toast(f.toast);
      return null;
    }
  })();
  extAiBreaker.inflight = prom; extAiBreaker.inflightQ = q;
  try { return await prom; }
  finally {
    if (extAiBreaker.inflight === prom) {
      extAiBreaker.inflight = null; extAiBreaker.inflightQ = '';
    }
  }
}
async function agentAnswer(q) {
  /* v3.62 多币问题开头明示先答哪个，不静默丢掉后面的币 */
  var note = agentMultiNote(agentExplicitSymbols(q));
  var ans = await agentAnswerInner(q);
  return note + ans;
}
async function agentAnswerInner(q) {
  var isChartQ = /这个币|当前|K线|k线|标注|标记|支撑|阻力|做多|做空|能不能|为什么|为啥|趋势|解读|分析|看看|机会|风险|仓位|刚才/.test(q);
  var explicitSyms = agentExplicitSymbols(q);
  var explicitSym = explicitSyms.length ? explicitSyms[0] : null;
  var otherSym = explicitSym && explicitSym !== state.symbol ? explicitSym : null;
  var askedPeriod = agentParsePeriod(q);
  var periodDiff = askedPeriod && askedPeriod !== state.period;
  /* v3.62 资金费率按问的币答（旧版「ETH资金费率多少」落入大额分支答当前币）；
     带做多/做空/分析的复合问走K线解读，解读里含该币费率。 */
  if (/资金费率|资金费|费率/.test(q) && !/做多|做空|能不能|分析|解读|趋势/.test(q))
    return agentFundingAnswer(explicitSym || state.symbol);
  if (!/bug|Bug|报错|优化总结|异常|异动/.test(q)) {
    /* 问别的币/多币/问句周期与当前图不同时，不走当前币上下文的模型解释，
       避免答非所问或按当前周期冒充问句周期 */
    if (!otherSym && explicitSyms.length < 2 && !periodDiff) {
      var local = await localModelExplain(q);
      if (local && String(local.text).trim()) return local.text;
      var ext = await externalAI(q, { manual: true }); /* 用户手动提问：封禁期允许试一次 */
      if (ext && String(ext).trim()) return ext;
    }
    if (isChartQ) return otherSym ? explainSymbolChart(otherSym, q, askedPeriod)
      : periodDiff ? explainSymbolChart(state.symbol, q, askedPeriod)
      : explainCurrentChart(q);
  }
  /* 本地规则回答（复用简报/因子/异常） */
  var sym = explicitSym || state.symbol;
  var t = state.tickers[sym] || {};
  var c = (!otherSym && state.consensus && (!state.consensus.symbol || state.consensus.symbol === sym))
    ? state.consensus : null;
  var sc = signalScores(), regime = marketRegime();
  if (/bug|Bug|报错|错误总结/.test(q)) { var bs = window.CRAnalysis.store.summarize();
    return bs.conclusion + '\n打开「🤖AI分析」版块 → Bug 总结点「一键分享给 Amani」，选 Muse/微信发出去，Amani 收到后优化下一版。App 不能在后台自动发送，需要你点一次。'; }
  if (/优化总结|优化参数/.test(q)) { var oo = currentOptimization();
    return oo.headline + (oo.suggestions.length ? '\n参数建议 ' + oo.suggestions.length + ' 条（只应用到模拟/提醒）：' +
      oo.suggestions.map(function (x) { return x.title; }).join('、') : '\n暂无参数建议，数据不足或参数合理。') +
      '\n打开「🤖AI分析」版块 → 优化总结可一键分享给 Amani 优化下一版。仅供参考，不承诺收益。'; }
  if (/异常|异动/.test(q)) { var an = detectAnomalies();
    /* v3.62 问其它币只报该币的异常，没有就明说，不拿当前币异常冒充 */
    if (otherSym) { var mine = an.filter(function (a) { return a.symbol === otherSym; });
      return mine.length ? otherSym + ' 异常（分级）：\n' + mine.slice(0, 6).map(function (a) {
          return '· [' + ['一般', '重要', '紧急'][a.level - 1] + '] ' + a.text; }).join('\n')
        : otherSym + ' 暂未检测到重要异常（全市场涨跌异动扫描里没有它；大额成交/费率/共识异常只对当前币 ' +
          state.symbol + ' 有数据，' + otherSym + ' 这部分标未知不串币）。切到 ' + otherSym + ' 后可查全项。'; }
    return an.length ? '当前异常（分级）：\n' + an.slice(0, 6).map(function (a) {
      return '· [' + ['一般', '重要', '紧急'][a.level - 1] + '] ' + a.text; }).join('\n')
      : '当前未检测到重要异常，规则监测中（大额成交/涨跌/费率/共识/情绪）。'; }
  if (/偏多|偏空|聪明钱|共识|方向/.test(q)) {
    if (window.SmartValue && state.smartActivity) {
      var svq = SmartValue.conclusionForCoin(state.smartActivity, sym);
      if (svq) return svq + '（样本为月盈亏前列聪明钱地址近24h动作，非全市场）';
    }
    return sym + ' 聪明钱共识 ' + (c ? (c.score > 0 ? '+' : '') + Math.round(c.score) +
      '（多头 ' + (c.longPct == null ? '--' : c.longPct.toFixed(0) + '%') + '），方向' +
      (c.score > 15 ? '偏多' : c.score < -15 ? '偏空' : '中性分歧') : '暂不可用') +
      (otherSym ? '（聪明钱共识只对当前币 ' + state.symbol + ' 有数据，' + sym + ' 标未知不串币；切到该币后可查）'
        : '；信号可信度 ' + (sc.cred == null ? '未知' : sc.cred) + '、风险 ' + (sc.risk == null ? '未知' : sc.risk)) +
      '。共识是统计合成，不保证方向正确。'; }
  if (/大额|资金|买入|卖出/.test(q)) {
    /* v3.62 大额成交只对当前币有数据，问其它币明说暂不可用，不冒充 */
    if (otherSym) return otherSym + ' 大额成交暂不可用：大额成交数据只对当前币 ' +
      state.symbol + ' 拉取，我不拿 ' + state.symbol + ' 的大额买卖冒充 ' + otherSym +
      '。切到 ' + otherSym + ' 后再问，或问「' + otherSym + ' 能不能做空」我按它自己的K线解读。';
    var big = state.trades.filter(function (x) { return x.usd >= settings.largeUsd; });
    var buy = big.filter(function (x) { return x.side === 'buy'; }).reduce(function (a, x) { return a + x.usd; }, 0);
    var sell = big.filter(function (x) { return x.side === 'sell'; }).reduce(function (a, x) { return a + x.usd; }, 0);
    return state.symbol + '（当前币大额成交）买入 ' + fmtUsd(buy) + '、卖出 ' + fmtUsd(sell) + '，' +
      (buy > sell * 1.3 ? '主动买入占优。' : sell > buy * 1.3 ? '主动卖出占优。' : '买卖接近平衡。'); }
  if (/风险|杠杆|仓位|爆仓/.test(q)) {
    if (otherSym) return explainSymbolChart(otherSym, q, askedPeriod);
    if (periodDiff) return explainSymbolChart(state.symbol, q, askedPeriod);
    return sym + ' 风险评分 ' + (sc.risk == null ? '未知（数据不足）' : sc.risk + '/100') +
      '，市场状态「' + regime.label + '」。' + regime.focus +
      '。具体敞口与强平距离见「💹交易」版块风险仪表盘。'; }
  return otherSym ? explainSymbolChart(otherSym, q, askedPeriod)
    : periodDiff ? explainSymbolChart(state.symbol, q, askedPeriod)
    : explainCurrentChart(q);
}
async function agentCommand(q) {
  /* v3.51 AI 调度指令 */
  if (/AI调度|ai调度|全面巡检|并行巡检|调度.*模型|管理.*(功能|链上雷达)|巡检.*功能/.test(q)) {
    var md=$('aiManagerDetails'); if(md) md.open=true; await aiManagerRun('你下令全面巡检', true); return true; }
  var modeM = q.match(/调度模式.*(观察|辅助|关闭|关)/);
  if (modeM) { settings.aiManagerMode = modeM[1] === '观察' ? 'observe' : modeM[1] === '辅助' ? 'assist' : 'off';
    persist(); var ms = $('aiManagerMode'); if (ms) ms.value = settings.aiManagerMode;
    renderAiManagerBoard(null, false);
    agentSay('已执行：AI调度模式改为「' + modeM[1] + '」。辅助模式只自动刷新/提醒，不自动真实下单。', 'amani', 'receipt'); return true; }
  /* 返回 true 表示已作为指令执行 */
  if (await otAgentCommand(q)) return true;
  var addrM = q.match(/0x[a-fA-F0-9]{40}/);
  if (/关注/.test(q) && addrM) {
    await safe(function () { return SM.watchAdd(addrM[0]); }); refreshWatchAddrs();
    agentSay('已执行：关注地址 ' + shortAddr(addrM[0]) + '，其异动会进入提醒中心。', 'amani', 'receipt'); return true; }
  var alertM = q.match(/([A-Za-z]{2,10})?\s*(?:涨到|跌到|到|突破|跌破|>=|<=)\s*([0-9]+(?:\.[0-9]+)?)\s*(?:提醒|通知|叫我)?/);
  if (/提醒/.test(q) && alertM && alertM[2]) {
    var sym = alertM[1] ? alertM[1].toUpperCase() : state.symbol;
    var price = Number(alertM[2]);
    if (sym !== state.symbol) await selectSymbol(sym);
    addPriceAlert(price);
    if (copyMod() && copyMod().alerts && copyMod().alerts.add)
      await safe(function () { return copyMod().alerts.add({ symbol: sym, price: price }); });
    agentSay('已执行：' + sym + ' 价格提醒设为 ' + fmtPrice(price) + '，触发时推送到提醒中心。', 'amani', 'receipt'); return true; }
  var perM = q.match(/(1|3|5|15|30)\s*分钟|(1|4)\s*小时|日线|切换到?\s*(1m|3m|5m|15m|30m|1h|4h|1d)/i);
  var isQuestion = /能不能|怎么样|为什么|为啥|分析|解读|趋势|做多|做空|机会|风险|\?|？/.test(q);
  if (!isQuestion && /切换|换到|调到/.test(q) && /周期|K线|分钟|小时|日线/.test(q) && perM) {
    var p = perM[3] ? perM[3].toLowerCase() : perM[1] ? perM[1] + 'm' : perM[2] ? perM[2] + 'h' : '1d';
    setPeriod(p); agentSay('已执行：K线周期切换为 ' + p + '。', 'amani', 'receipt'); return true; }
  var symM = q.match(/(?:切换到?|打开)\s*([A-Za-z]{2,10})/);
  if (symM && !isQuestion && !/简报|信号|异常|复盘/.test(q)) {
    var s2 = symM[1].toUpperCase();
    if (state.watchlist.indexOf(s2) < 0) { state.watchlist.push(s2); persist(); }
    await selectSymbol(s2); if (isMobile()) setMobileTab('chart');
    agentSay('已执行：切换到 ' + s2 + '（已加入自选）。现价 ' + fmtPrice(state.tickers[s2] && state.tickers[s2].price) + '。', 'amani', 'receipt'); return true; }
  var cmdSyms = agentExplicitSymbols(q);
  var cmdSym = cmdSyms.length ? cmdSyms[0] : null;
  var cmdOther = cmdSym && cmdSym !== state.symbol ? cmdSym : null;
  var cmdPeriod = agentParsePeriod(q);
  var cmdNote = agentMultiNote(cmdSyms);
  /* v3.62 简报/信号/解读问其它币或问句周期不同时，不拿当前币当前周期冒充 */
  if (/解读当前|当前K线|当前k线|这个币/.test(q) && !cmdOther) {
    agentSay(cmdNote + (cmdPeriod && cmdPeriod !== state.period
      ? await explainSymbolChart(state.symbol, q, cmdPeriod)
      : explainCurrentChart(q)), 'amani'); return true; }
  if (/简报|盘面/.test(q)) {
    agentSay(cmdNote + (cmdOther ? await explainSymbolChart(cmdOther, q, cmdPeriod)
      : cmdPeriod && cmdPeriod !== state.period
        ? await explainSymbolChart(state.symbol, q, cmdPeriod)
        : explainCurrentChart(q)), 'amani'); return true; }
  if (/解释.*信号|信号.*解释/.test(q)) {
    if (cmdOther) { agentSay(cmdNote + cmdOther + ' 信号解释暂不可用：信号因子只对当前币 ' +
      state.symbol + ' 计算，我不拿 ' + state.symbol + ' 的因子冒充 ' + cmdOther +
      '。切到 ' + cmdOther + ' 后再问，或问「' + cmdOther + ' 能不能做空」我按它自己的K线解读。',
      'amani'); return true; }
    if (cmdPeriod && cmdPeriod !== state.period) {
      agentSay(cmdNote + await explainSymbolChart(state.symbol, q, cmdPeriod), 'amani');
      return true; }
    var f = signalFactors(), sc = signalScores();
    agentSay(cmdNote + '信号解释（' + state.symbol + '）：可信度 ' + sc.cred + '、风险 ' + sc.risk + '。\n' +
      f.map(function (x) { return '· ' + x.name + ' ' + (x.value == null ? '暂不可用' : (x.value > 0 ? '+' : '') + x.value) + '（' + x.note + '）'; }).join('\n') +
      '\n因子为规则/统计合成，正值偏多、负值偏空，不保证命中。', 'amani'); return true; }
  if (/复盘/.test(q)) { setBottomTab('review'); await renderReview();
    agentSay('已打开「🎯今日决策」版块复盘：' + $('bp-review').textContent.replace(/\s+/g, ' ').slice(0, 220), 'amani', 'receipt'); return true; }
  if (/全停|停止跟单/.test(q)) { await killAll();
    agentSay('已执行：一键全停，模拟、自动跟单与下单工具均已停止。', 'amani', 'receipt'); return true; }
  return false;
}
async function agentHandle(q) {
  q = q.trim(); if (!q) return;
  agentSay(q, 'me');
  showAnswerPending(q);
  try {
  var done = await agentCommand(q);
  if (!done) { var ans = await agentAnswer(q);
    if (!ans || !String(ans).trim()) ans = explainCurrentChart(q); /* v3.62 空答兜底,不许无声 */
    agentSay(ans, 'amani');
    agentHistory.push({ role: 'user', content: q }, { role: 'assistant', content: String(ans).slice(0, 1200) });
  if (agentHistory.length > 40) agentHistory = agentHistory.slice(-40); /* v3.32 长运行封顶 */
    if (agentHistory.length > 12) agentHistory = agentHistory.slice(-12); }
  } catch (e) {
    agentSay('这次回答失败：' + (e && e.message ? e.message : '未知错误') +
      '。请再发一次；若反复失败，点「生成Bug总结」反馈。', 'amani');
  }
}
/* 主动推送：重要异动去重分级 -> 智能体面板 + 提醒中心 */
function proactivePush() {
  detectAnomalies().filter(function (a) { return a.level >= 2; }).forEach(function (a) {
    var key = a.symbol + '|' + a.text.replace(/[0-9.]+%?/g, '#'); /* v3.32 去重键不含实时数字，防每分钟刷屏 */
    if (agentSeenAnomalies[key]) return;
    agentSeenAnomalies[key] = Date.now();
    agentSay('[' + (a.level >= 3 ? '紧急' : '重要') + '异动] ' + a.text + '。一句话：先看共识与大额流向是否同向，再决定是否调整仓位。', 'amani', 'push');
    pushAlert(a.text, a.symbol);
    aiManagerRun('重要异动：' + a.text, true);
  });
  var cutoff = Date.now() - 30 * 60 * 1000;
  Object.keys(agentSeenAnomalies).forEach(function (k) { if (agentSeenAnomalies[k] < cutoff) delete agentSeenAnomalies[k]; });
}
/* 保持常亮 WakeLock（容错） */
var wakeLock = null;
async function applyWakeLock(on) {
  settings.wake = !!on; persist();
  var t1 = $('wakeToggle'), t2 = $('setWake');
  if (t1) t1.checked = !!on; if (t2) t2.checked = !!on;
  try {
    if (on && navigator.wakeLock) { wakeLock = await navigator.wakeLock.request('screen');
      toast('已开启保持常亮，常驻分析持续运行'); }
    else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
    else if (on) toast('当前浏览器不支持 WakeLock，保持前台打开即可常驻分析');
  } catch (e) { if (on) toast('保持常亮开启失败（浏览器限制），保持前台打开即可'); }
}
document.addEventListener('visibilitychange', function () {
  if (document.visibilityState === 'visible' && settings.wake) applyWakeLock(true);
});

/* ── 数据刷新 ── */
function renderConnPill() {
  var pill = $('connPill'); if (!pill) return;
  var st = API.status();
  var ws = null, lat = state.latencyMs;
  if (st && typeof st === 'object') {
    ws = pick(st, ['state', 'status', 'connection', 'wsState']);
    var l = num(pick(st, ['latencyMs', 'latency', 'rttMs', 'pingMs']));
    if (l != null) lat = Math.round(l);
  }
  var label = ws ? String(ws) : (state.connected ? '已连接' : '重连中');
  var wsDown = /closed|error|offline|disconnected|connecting|reconnect/i.test(label);
  if (/open|connected|online|live/i.test(label) && !wsDown) label = 'WS 已连接';
  else if (state.connected && wsDown) label = 'REST 已连接 · WS重连中'; /* v3.62 REST通就不许误报整体重连 */
  else if (/connecting|reconnect/i.test(label)) label = '连接中';
  else if (/degraded/i.test(label)) label = state.connected ? '实时推送降级·行情正常' : '数据降级·自动重试';
  else if (wsDown) label = '重连中';
  /* v3.62 延迟封顶显示；降级/重连时胶囊第二段显示下次重试倒计时，不显示巨大数字 */
  if (lat != null && (!isFinite(lat) || lat < 0 || lat > 10000)) lat = null;
  var retryMs = st && st.nextRetryInMs != null ? Math.max(0, st.nextRetryInMs) : null;
  $('wsState').textContent = label;
  $('wsLatency').textContent = (/降级|重连|连接中/.test(label) && retryMs != null)
    ? '约' + Math.max(1, Math.ceil(retryMs / 1000)) + '秒后重试'
    : (lat == null ? '-- ms' : lat + ' ms');
  $('wsDot').classList.toggle('bad', !state.connected);
  pill.classList.toggle('bad', !state.connected);
  pill.classList.toggle('warn', state.connected &&
    ((lat != null && lat > 800) || /WS重连/.test(label)));
  pill.title = label + (st && st.note ? ' · ' + st.note : '') + (lat == null ? '' : ' · 延迟 ' + lat + 'ms') + (retryMs != null && /降级|重连/.test(label) ? ' · 约' + Math.max(1, Math.ceil(retryMs/1000)) + '秒后自动重试，成功后计数清零' : '');
  var sb = $('sbLatency'); if (sb) sb.textContent = lat == null ? '--' : lat + ' ms';
}
function setConn(ok, source) {
  state.connected = ok; renderConnPill();
  $('liveDot').classList.toggle('bad', !ok);
  $('sbDot').classList.toggle('bad', !ok);
  $('sbConn').textContent = ok ? '已连接' : '数据暂不可用，重试中';
  if (source) { $('dataSource').textContent = '数据源：' + source; $('sbSource').textContent = '数据源 ' + source; }
  var now = timeStr(Date.now());
  $('updatedAt').textContent = now; $('sbUpdated').textContent = now;
  $('agentUpdated').textContent = now;
}
async function refreshTickers() {
  var t0 = performance.now();
  var raw = await safe(function () { return API.getTickers(); }, null);
  var _dt = Math.round(performance.now() - t0);
  if ((_dt >= 3 && _dt <= 10000) || state.latencyMs == null) state.latencyMs = Math.min(10000, Math.max(1, _dt)); /* v3.62 封顶 */
  renderConnPill();
  var list = normTickers(raw);
  if (!list.length) { setConn(false); renderTape(); renderSymbolList(); return; }
  list.forEach(function (t) { state.prevPrices[t.symbol] = state.tickers[t.symbol] && state.tickers[t.symbol].price;
    state.tickers[t.symbol] = t; });
  state.tickerList = list; state.tickersAt = Date.now(); if(state.view==='home') renderHome();
  var src = raw && pick(raw, ['source', 'provider']);
  setConn(true, src || (window.DataAPI ? '公开行情接口' : '公开接口'));
  if (raw && raw.poolSources) {
    var down = raw.poolSources.filter(function (x) { return !x.ok; }).map(function (x) { return x.name; });
    $('dataSource').textContent = (raw.staleMinutes ? '缓存行情 · 数据已过期 ' + raw.staleMinutes + ' 分钟 · ' : '') + '已接入 ' + list.length + ' 个交易对（HL+Binance+OKX+Bybit 聚合）' +
      (down.length ? ' · 不可用：' + down.join('/') : '');
    state.poolSources = raw.poolSources; renderExchangeChips(raw.poolSources);
    $('dataSource').title = raw.poolSources.map(function (x) {
      return x.name + ' ' + x.count + (x.ok ? '' : '（不可用）'); }).join(' · '); }
  renderTape(); renderSymbolList(); renderHeader(); checkPriceAlerts(); fillSubSelects(); autoSimTick(); signalAlertTick(); try { v329Tick(); } catch (e) {} try { proTick(); } catch (e) {}
  liveSignalTick((state.tickers[state.symbol] || {}).price);
  otPushPrices();
  if (state.bottomTab === 'order') otRefreshDynamic();
}
async function refreshDeriv() {
  var sym = state.symbol;
  var d = await safe(function () { return API.getDerivatives(sym); }, null);
  if (sym !== state.symbol) return; /* 旧币晚回不覆盖新币 */
  if (d && typeof d === 'object') d._symbol = sym;
  state.deriv = d;
  renderHeader(); renderInst(); renderInterpret();
}
async function refreshBookTrades() {
  var sym = state.symbol;
  var book = await safe(function () { return API.getOrderBook(sym); }, null);
  if (sym !== state.symbol) return;
  state.book = normBook(book); renderBook();
  var trades = await safe(function () { return API.getLargeTrades(sym, 0); }, null);
  if (sym !== state.symbol) return;
  var arr = Array.isArray(trades) ? trades : (trades && pick(trades, ['trades', 'data', 'list'])) || [];
  state.trades = arr.map(normTrade).filter(Boolean)
    .sort(function (a, b) { return (b.time || 0) - (a.time || 0); });
  renderTapeTrades(); renderInst();
}
async function refreshConsensus() {
  var sym = state.symbol;
  var raw = await safe(function () { return SM.consensus(sym); }, null);
  if (sym !== state.symbol) return; /* 旧币共识不覆盖/不污染新币缓存 */
  var c = normConsensus(raw);
  if (c) {
    c.symbol = sym;
    c.stale = !!(raw && raw.stale); c.updatedAt = (raw && raw.updatedAt) || Date.now();
    state.consensus = c; state.smartError = c.stale ? '聪明钱接口限流，显示缓存数据' : '';
    var cache = load('chainradar.consensusCache.v1', {}); cache[sym] = c;
    save('chainradar.consensusCache.v1', cache);
  } else {
    var cached = load('chainradar.consensusCache.v1', {})[sym];
    if (cached && cached.symbol && cached.symbol !== sym) cached = null;
    if (cached) { cached.stale = true; state.consensus = cached; }
    state.smartError = '聪明钱接口限流/失败' + (cached ? '，显示上次成功数据' : '，稍后自动重试');
  }
  renderConsensus(); recordConsensusSnapshot();
  if (state.view === 'smart') { renderGate312 && renderGate312.reset(); renderSmart2(); }
}
async function refreshFng() {
  var raw = await safe(function () { return API.getFearGreed(); }, null);
  if (raw != null) {
    var v = typeof raw === 'number' ? raw : num(pick(raw, ['value', 'index', 'score']));
    var label = typeof raw === 'object' ? pick(raw, ['label', 'classification', 'text']) : null;
    if (v != null) { state.fng = { value: Math.round(v), label: label ||
      (v <= 25 ? '恐惧' : v <= 45 ? '偏恐惧' : v <= 55 ? '中性' : v <= 75 ? '偏贪婪' : '贪婪') };
      $('fngVal').textContent = state.fng.value; $('fngLabel').textContent = state.fng.label; }
  }
}
async function refreshSmart() {
  var raw = await safe(function () { return SM.leaderboard(); }, null);
  var arr = Array.isArray(raw) ? raw : (raw && pick(raw, ['leaders', 'data', 'list', 'rows'])) || [];
  var rows = arr.map(normLeader).filter(Boolean);
  if (rows.length) {
    state.leaders = rows; state.leadersAt = (raw && raw.updatedAt) || Date.now();
    state.smartError = (raw && raw.stale) ? '排行榜接口限流，显示缓存数据' : state.smartError;
    save('chainradar.leadersCache.v1', rows.slice(0, 200));
    save('chainradar.leadersAt.v1', state.leadersAt);
  } else if (!state.leaders.length) {
    state.smartError = '聪明钱排行榜接口限流/失败，稍后自动重试';
  } else {
    state.smartError = '排行榜刷新失败，显示上次成功数据';
  }
  renderLeaders(); renderGate312 && renderGate312.reset(); renderSmart2(); refreshSmartActivity();
  var alerts = await safe(function () { return SM.checkAlerts(); }, null);
  var list = Array.isArray(alerts) ? alerts : (alerts && pick(alerts, ['alerts', 'data'])) || [];
  list.forEach(function (a) { var text = typeof a === 'string' ? a : pick(a, ['text', 'message', 'title', 'textZh']);
    if (text) pushAlert(String(text), pick(a, ['symbol', 'coin']) || state.symbol); });
  feedCopySignals(list.filter(function (a) { return a && typeof a === 'object'; })); /* 关注地址异动喂跟单引擎 */
}
async function refreshAll() {
  await refreshTickers();
  await Promise.all([loadChart(0), refreshDeriv(), refreshBookTrades(), refreshConsensus(), refreshFng()]);
  buildNews(); renderBrief(); renderAnomalies(); proactivePush();
}

/* ── 安卓原生后台常驻（ChainRadarNative 桥，容错） ── */
function nativeBridge() { return window.ChainRadarNative || null; }
function syncNativeConfig() {
  var b = nativeBridge(); if (!b || !b.syncMonitorConfig) return;
  try { b.syncMonitorConfig(JSON.stringify({
    enabled: !!settings.nativeMonitor, symbols: state.watchlist, currentSymbol: state.symbol,
    watchAddresses: watchAddrs, priceAlerts: state.priceAlerts,
    largeUsdThreshold: settings.largeUsd, intervalSec: settings.agentIntervalSec || 30
  })); } catch (e) {}
}
function applyNativeMonitor(on, silent) {
  settings.nativeMonitor = !!on; persist();
  var box = $('setNativeMonitor'); if (box) box.checked = !!on;
  var b = nativeBridge();
  if (!b) { if (!silent) toast('后台常驻分析仅安卓版可用，PC 版保持页面打开即可'); return; }
  try {
    syncNativeConfig();
    if (on && b.startMonitor) b.startMonitor();
    if (!on && b.stopMonitor) b.stopMonitor();
    if (!silent) toast(on ? '后台常驻分析已开启（注意耗电与电池优化设置）' : '后台常驻分析已关闭');
  } catch (e) { if (!silent) toast('后台服务调用失败，请检查安卓权限'); }
}
function initNativeMonitorUI() {
  var b = nativeBridge(), box = $('setNativeMonitor'), note = $('nativeMonitorNote');
  if (!box) return;
  box.checked = !!settings.nativeMonitor;
  if (!b) { box.disabled = true;
    if (note) note.textContent = '仅安卓版可用：安卓端开启后切到后台仍持续轮询并推送异动（会增加耗电，需关闭电池优化）。PC 版保持页面打开即可常驻分析。'; }
  box.onchange = function (e) { applyNativeMonitor(e.target.checked); };
  if (b && settings.nativeMonitor) applyNativeMonitor(true, true);
}

/* ═══ v3 界面：主题 / 密度 / 拖拽布局 / 面板折叠 ═══ */
function applyTheme() {
  document.documentElement.dataset.theme = settings.theme || 'dark';
  document.documentElement.dataset.density = settings.density || 'compact';
  var b = $('btnTheme');
  if (b) b.innerHTML = '<svg class="ic"><use href="#' + (settings.theme === 'light' ? 'i-moon' : 'i-sun') + '"/></svg>';
  $$('#themeSeg button').forEach(function (x) { x.classList.toggle('on', x.dataset.theme === settings.theme); });
  $$('#densitySeg button').forEach(function (x) { x.classList.toggle('on', x.dataset.density === settings.density); });
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', settings.theme === 'light' ? '#eef1f6' : '#0b0e13');
}
function setTheme(t) { settings.theme = t; persist(); applyTheme(); applyChart(0); drawDepth(); }
function applyLayoutVars() {
  var r = document.documentElement.style;
  r.setProperty('--left-w', state.leftW + 'px');
  r.setProperty('--right-w', state.rightW + 'px');
  r.setProperty('--bottom-h', state.bottomH + 'px');
}
function applyChartHeight() {
  var wrap = $('chartWrap'), center = $('centerPanel');
  if (!wrap) return;
  var pct = Math.max(40, Math.min(100, state.chartHeightPct || 100));
  if (isMobile()) { wrap.style.flex = 'none'; wrap.style.height = (pct * 0.50).toFixed(1) + 'dvh'; }
  else if (pct >= 100) { wrap.style.flex = '1'; wrap.style.height = ''; }
  else { wrap.style.flex = 'none'; wrap.style.height = pct + '%'; }
  if (center) center.classList.toggle('chart-tall', pct >= 92 && isMobile());
  var range = $('chartHeightRange'); if (range) range.value = String(pct);
}
function resizeCharts() { for (var i = 0; i < state.layout; i++) { var inst = state.charts[i];
  if (inst) try { if (inst.resize) inst.resize(); } catch (e) {} } drawDepth(); paintSymbolWindow(); }
function bindSplitter(id, axis, get, set, min, max, dflt) {
  var el = $(id); if (!el) return;
  el.addEventListener('pointerdown', function (e) {
    e.preventDefault(); el.classList.add('dragging');
    var start = axis === 'x' ? e.clientX : e.clientY, base = get();
    function move(ev) {
      var d = (axis === 'x' ? ev.clientX : ev.clientY) - start;
      set(Math.max(min, Math.min(max, base + d))); applyLayoutVars(); }
    function up() { el.classList.remove('dragging');
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up); persist(); resizeCharts(); }
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  });
  el.addEventListener('dblclick', function () { set(dflt); applyLayoutVars(); persist(); resizeCharts(); });
}
function initLayoutUI() {
  applyLayoutVars();
  bindSplitter('splitLeft', 'x', function () { return state.leftW; },
    function (v) { state.leftW = Math.round(v); }, 180, 420, 252);
  /* 右栏：向左拖变宽 */
  var sr = $('splitRight');
  if (sr) { sr.addEventListener('pointerdown', function (e) {
      e.preventDefault(); sr.classList.add('dragging');
      var start = e.clientX, base = state.rightW;
      function move(ev) { state.rightW = Math.max(260, Math.min(520, base - (ev.clientX - start))); applyLayoutVars(); }
      function up() { sr.classList.remove('dragging');
        document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up);
        persist(); resizeCharts(); }
      document.addEventListener('pointermove', move); document.addEventListener('pointerup', up); });
    sr.addEventListener('dblclick', function () { state.rightW = 336; applyLayoutVars(); persist(); resizeCharts(); }); }
  var sb = $('splitBottom');
  if (sb) { sb.addEventListener('pointerdown', function (e) {
      e.preventDefault(); sb.classList.add('dragging');
      var start = e.clientY, base = state.bottomH;
      function move(ev) { state.bottomH = Math.max(120, Math.min(window.innerHeight * 0.7, base - (ev.clientY - start))); applyLayoutVars(); }
      function up() { sb.classList.remove('dragging');
        document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up);
        persist(); resizeCharts(); }
      document.addEventListener('pointermove', move); document.addEventListener('pointerup', up); });
    sb.addEventListener('dblclick', function () { state.bottomH = 238; applyLayoutVars(); persist(); resizeCharts(); }); }
  /* 右栏各区折叠 */
  $$('#rightPanel .r-sec').forEach(function (sec) {
    var head = sec.querySelector('.r-head'); if (!head || head.querySelector('.sec-toggle')) return;
    var key = (sec.className.match(/([a-z]+-sec)/) || [])[1] || sec.className;
    var btn = document.createElement('button');
    btn.className = 'sec-toggle'; btn.title = '收起/展开此区'; btn.setAttribute('aria-label', '收起或展开');
    btn.innerHTML = '<svg class="ic"><use href="#i-chev"/></svg>';
    if (state.collapsedSecs[key]) sec.classList.add('collapsed');
    btn.onclick = function () { sec.classList.toggle('collapsed');
      state.collapsedSecs[key] = sec.classList.contains('collapsed'); persist(); resizeCharts(); };
    head.appendChild(btn);
  });
  var bc = $('briefCard');
  if (bc && state.briefCollapsed) bc.classList.add('collapsed');
}
/* ── 设置 ── */
function openSettings() {
  $('setRefresh').value = settings.refreshSec;
  $('setLarge').value = settings.largeUsd;
  $('setWake').checked = !!settings.wake;
  $('setAgentInterval').value = settings.agentIntervalSec || 30;
  applyColors();
  $('drawerMask').hidden = false; $('settingsDrawer').classList.add('open');
}


function renderExchangeChips(sources) {
  var box = $('exChips'); if (!box) return;
  var names = ['全部', 'Hyperliquid', 'Binance', 'OKX', 'Bybit'];
  var counts = {};
  (sources || []).forEach(function (x) {
    var key = x.name.replace(/合约|现货/g, '');
    /* v3.62 同交易所合约+现货双源取大不相加,防chips计数翻倍误导 */
    counts[key] = Math.max(counts[key] || 0, x.count || 0);
    if (!x.ok) counts[key + '_down'] = 1;
  });
  var selEx = (state.comboFilter && state.comboFilter.exchanges) || [];
  box.innerHTML = names.map(function (n) {
    var c = n === '全部' ? state.tickerList.length : counts[n];
    var label = n + (c != null ? ' ' + c : '') + (counts[n + '_down'] && !c ? ' 不可用' : '');
    var on = n === '全部' ? !selEx.length : selEx.indexOf(n) >= 0;
    return '<button class="ex-chip' + (on ? ' on' : '') +
      '" data-ex="' + n + '" title="可多选组合筛选">' + label + '</button>';
  }).join('');
  $$('#exChips [data-ex]').forEach(function (b) { b.onclick = function () {
    state.comboFilter = window.CRAnalysis.normalizeComboFilter(state.comboFilter);
    if (b.dataset.ex === '全部') state.comboFilter.exchanges = [];
    else {
      var i = state.comboFilter.exchanges.indexOf(b.dataset.ex);
      if (i >= 0) state.comboFilter.exchanges.splice(i, 1);
      else state.comboFilter.exchanges.push(b.dataset.ex);
    }
    state.exchangeFilter = state.comboFilter.exchanges[0] || '全部';
    state.leftSeg = 'all';
    $$('#leftSeg button').forEach(function (x) { x.classList.toggle('on', x.dataset.seg === 'all'); });
    persist();
    renderExchangeChips(state.poolSources); renderSymbolList(); }; });
}
/* AI 多空详情：中性不展开长篇 */
function openAiDetail(sym) {
  var t = state.tickers[sym] || { symbol: sym };
  var ai = window.CRAnalysis.scoreDirection(t);
  var m = $('aiDetailModal');
  if (!m) {
    m = document.createElement('div'); m.id = 'aiDetailModal';
    m.innerHTML = '<div class="ai-sheet" role="dialog" aria-label="AI 多空解释">' +
      '<div class="drawer-head"><h2 id="aiDetailTitle"></h2>' +
      '<button class="icon-btn" id="btnAiDetailClose" aria-label="关闭"><svg class="ic"><use href="#i-x"/></svg></button></div>' +
      '<div class="ai-detail-body" id="aiDetailBody"></div></div>';
    document.body.appendChild(m);
    onEl('btnAiDetailClose', function () { m.classList.remove('open'); });
    /* v3.8 事件委托：详情内容拼接 innerHTML 会重建按钮，委托绑定不丢失 */
    m.addEventListener('click', function (e) {
      if (e.target === m) { m.classList.remove('open'); return; }
      var go = e.target.closest && e.target.closest('#aiDetailGo');
      if (go) { var sym = go.dataset.sym || state.symbol;
        m.classList.remove('open');
        if (isMobile()) setMobileTab('chart'); else setView('terminal');
        if (sym !== state.symbol) selectSymbol(sym); else applyChart(0);
        toast('已切到 ' + sym + ' K线'); }
    });
  }
  $('aiDetailTitle').textContent = sym + ' · 影子对照 ' +
    (ai.strength != null ? ai.direction + ' ' + ai.strength : ai.direction) + '（旧追涨评分，不决定下单）';
  var html;
  if (ai.direction === '中性' || ai.direction === '数据不足') {
    html = '<p class="muted">' + esc(ai.direction === '中性'
      ? '当前信号中性，不展开详细分析。等涨跌与量能明确后再看，或点「隐藏中性」只看多空明确的币。'
      : ai.note) + '</p>';
  } else {
    html = '<p class="ai-why">为什么偏' + (ai.direction === '做多' ? '多' : '空') +
      '：影子方向分 ' + ai.score + '（-100 空 ~ +100 多，旧24h追涨评分只作对照，不决定下单；正式方向看猎杀区综合强度与今日决策，冲突时弃权），强度 ' + ai.strength + '/100。</p>' +
      '<div class="ai-factors">' + ai.factors.map(function (f) {
        return '<div class="ai-factor"><span>' + esc(f.label) + '</span><b class="num">' + esc(f.value) +
          '</b><span class="num ' + (f.contribution >= 0 ? 'up' : 'down') + '">' +
          (f.contribution >= 0 ? '+' : '') + f.contribution + ' 分</span>' +
          '<small>' + esc(f.basis) + '</small></div>'; }).join('') + '</div>' +
      '<p><b>关键价位：</b>' + (t.high != null && t.low != null
        ? '24h 高 ' + fmtPrice(t.high) + ' · 低 ' + fmtPrice(t.low) + ' · 现价 ' + fmtPrice(t.price)
        : '现价 ' + fmtPrice(t.price) + '（该源无 24h 高低价）') + '</p>' +
      '<p><b>风险与失效：</b>' + esc(ai.invalidation) + '</p>' +
      '<p class="muted small">' + esc(t.source || '行情接口') + ' · ' + timeStr(Date.now()) + '</p>';
  }
  html += '<div class="btn-row"><button class="btn sm" id="aiDetailGo" data-sym="' + esc(sym) + '">查看 ' + esc(sym) + ' K线</button></div>';
  $('aiDetailBody').innerHTML = html;
  m.classList.add('open');
}

/* 数据源健康面板 + 一键自动修复 */
function openSourceHealth() {
  var m = $('srcHealthModal');
  if (!m) {
    m = document.createElement('div'); m.id = 'srcHealthModal';
    m.innerHTML = '<div class="ai-sheet" role="dialog" aria-label="数据源健康">' +
      '<div class="drawer-head"><h2>数据源健康 · 自动修复</h2>' +
      '<button class="icon-btn" id="btnSrcClose" aria-label="关闭"><svg class="ic"><use href="#i-x"/></svg></button></div>' +
      '<div class="ai-detail-body" id="srcHealthBody"></div></div>';
    document.body.appendChild(m);
    onEl('btnSrcClose', function () { m.classList.remove('open'); });
    m.addEventListener('click', function (e) { if (e.target === m) m.classList.remove('open'); });
  }
  var h = window.DataAPI && DataAPI.getSourceHealth ? DataAPI.getSourceHealth() : { sources: [], repairLog: [] };
  var names = { hyperliquid: 'Hyperliquid', binance: 'Binance', okx: 'OKX', bybit: 'Bybit' };
  $('srcHealthBody').innerHTML =
    '<p class="muted small">每个交易所配多个备用端点，主端点失效自动切换；单源全挂用其他交易所补位。' +
    '无法保证任何网址永久不失效（交易所关停/改接口/地区限制非 App 能控制），自愈是单点失效自动绕过。</p>' +
    h.sources.map(function (x) {
      var circ = x.circuit || {};
      var circTxt = circ.open
        ? ' · 熔断降级中，约 ' + Math.max(1, Math.round((circ.retryInMs || 0) / 60000)) +
          ' 分钟后自动探针恢复，期间其他交易所补位'
        : (circ.state === 'half-open' ? ' · 探针恢复检测中' : '');
      return '<div class="ai-factor"><span><b>' + esc(names[x.key] || x.key) + '</b> · ' + esc(x.status) +
        (x.healthScore != null ? ' · 健康分 ' + x.healthScore : '') +
        '</span><span class="num">' + (x.latencyMs != null ? x.latencyMs + 'ms' : '--') + '</span>' +
        '<small>当前端点 ' + esc(String(x.activeEndpoint || '').replace('https://', '')) +
        '（共 ' + x.endpointCount + ' 个备用）· 成功 ' + x.okCount + ' / 失败 ' + x.failCount +
        circTxt +
        (x.lastError ? ' · 最近错误：' + esc(x.lastError.slice(0, 60)) : '') + '</small></div>';
    }).join('') +
    '<h3 style="margin:14px 0 6px">最近修复动作</h3>' +
    (h.repairLog.length ? h.repairLog.slice(0, 10).map(function (r) {
      return '<p class="muted small">' + timeStr(r.at) + ' · ' + esc(r.msg) + '</p>'; }).join('')
      : '<p class="muted small">暂无修复动作，数据源正常。</p>') +
    '<div class="btn-row"><button class="btn sm" id="btnAutoRepair">一键自动修复（全源检测切换）</button></div>';
  if ($('btnAutoRepair')) $('btnAutoRepair').onclick = function () {
    if (window.DataAPI && DataAPI.resetPoolCaches) DataAPI.resetPoolCaches();
    toast('正在全源检测并自动切换…');
    refreshTickers().then(function () { openSourceHealth(); toast('自动修复完成'); });
  };
  m.classList.add('open');
}

/* ── v3.5 Amani 浮标：可拖拽/吸附/记忆/长按收起隐藏 ── */
var FAB_KEY = 'chainradar.fab.v1';
function fabState() { try { return JSON.parse(localStorage.getItem(FAB_KEY) || '{}'); } catch (e) { return {}; } }
function fabSave(st) { try { localStorage.setItem(FAB_KEY, JSON.stringify(st)); } catch (e) {} }
function fabBottomInset() { return window.innerWidth <= 768 ? 66 : 10; }
function applyFab(st, snap) {
  var fab = $('agentFab'); if (!fab) return;
  fab.classList.toggle('fab-mini', st.mode === 'mini');
  fab.style.display = st.mode === 'hide' ? 'none' : '';
  if (st.mode === 'hide') return;
  var r = fab.getBoundingClientRect(), w = r.width || 96, h = r.height || 44;
  var x = st.x, y = st.y;
  if (x == null || y == null) { /* 默认：右下但避开底部导航与K线关键区（导航上方） */
    x = window.innerWidth - w - 12; y = window.innerHeight - h - fabBottomInset() - 84; }
  var c = snap && window.CRAnalysis
    ? CRAnalysis.snapFabEdge(x, y, w, h, window.innerWidth, window.innerHeight, fabBottomInset())
    : (window.CRAnalysis ? CRAnalysis.clampFabPos(x, y, w, h, window.innerWidth, window.innerHeight, fabBottomInset())
      : { x: x, y: y });
  fab.style.left = c.x + 'px'; fab.style.top = c.y + 'px';
  fab.style.right = 'auto'; fab.style.bottom = 'auto';
  st.x = c.x; st.y = c.y;
}
function setFabMode(mode) {
  var st = fabState(); st.mode = mode; fabSave(st); applyFab(st, true);
  $$('#fabSeg button').forEach(function (b) { b.classList.toggle('on', b.dataset.fab === mode); });
  if (mode === 'hide') toast('Amani 浮标已隐藏，设置里可恢复显示');
  if (mode === 'mini') toast('Amani 浮标已收起成小圆点，点它打开，长按恢复');
}
function initAgentFab() {
  var fab = $('agentFab'); if (!fab || fab._dragInit) return; fab._dragInit = true;
  var st = fabState();
  requestAnimationFrame(function () { applyFab(st, false); });
  $$('#fabSeg button').forEach(function (b) {
    b.classList.toggle('on', b.dataset.fab === (st.mode || 'show'));
    b.onclick = function () { setFabMode(b.dataset.fab); };
  });
  var rb = $('btnFabReset');
  if (rb) rb.onclick = function () { var s2 = fabState(); delete s2.x; delete s2.y; s2.mode = 'show'; fabSave(s2); applyFab(s2, false); toast('浮标已恢复默认位置'); };
  var drag = null, longTimer = null, longFired = false;
  fab.addEventListener('pointerdown', function (e) {
    var r = fab.getBoundingClientRect();
    drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top, moved: false };
    longFired = false;
    try { fab.setPointerCapture(e.pointerId); } catch (err) {}
    longTimer = setTimeout(function () {
      if (drag && !drag.moved) { longFired = true;
        setFabMode(fabState().mode === 'mini' ? 'show' : 'mini'); }
    }, 550);
  });
  fab.addEventListener('pointermove', function (e) {
    if (!drag || e.pointerId !== drag.id) return;
    var dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
    if (Math.abs(dx) + Math.abs(dy) > 8) { drag.moved = true; clearTimeout(longTimer); fab.classList.add('fab-dragging'); }
    if (drag.moved) { var s2 = fabState(); s2.x = drag.ox + dx; s2.y = drag.oy + dy; applyFab(s2, false); }
  });
  function endDrag(e) {
    if (!drag || e.pointerId !== drag.id) return;
    clearTimeout(longTimer); fab.classList.remove('fab-dragging');
    var wasMoved = drag.moved; drag = null;
    if (wasMoved) { var s2 = fabState(); var r = fab.getBoundingClientRect();
      s2.x = r.left; s2.y = r.top; applyFab(s2, true); fabSave(s2); return; }
    if (!longFired) openAgent();
  }
  fab.addEventListener('pointerup', endDrag);
  fab.addEventListener('pointercancel', function (e) { clearTimeout(longTimer); drag = null; fab.classList.remove('fab-dragging'); });
  fab.addEventListener('click', function (e) { e.preventDefault(); });
  window.addEventListener('resize', function () { var s2 = fabState(); applyFab(s2, false); fabSave(s2); });
  window.addEventListener('orientationchange', function () {
    setTimeout(function () { var s2 = fabState(); applyFab(s2, false); fabSave(s2); }, 250); });
}

function bindEvents() {
  $$('#viewTabs button').forEach(function (b) { b.onclick = function () { setView(b.dataset.view); }; });
  $$('#mobileNav button').forEach(function (b) { b.onclick = function () { setMobileTab(b.dataset.mtab); }; });
  $$('#leftSeg button').forEach(function (b) { b.onclick = function () {
    state.leftSeg = b.dataset.seg; persist();
    $$('#leftSeg button').forEach(function (x) { x.classList.toggle('on', x === b); }); renderSymbolList(); }; });
  bindImeSafe($('leftSearch'), {
    onInput: function (value) { renderSymbolList();
      clearTimeout(searchTimer);
      if (!value.trim()) { searchSeq++; if ($('leftDrop')) $('leftDrop').hidden = true; return; }
      searchTimer = setTimeout(function () { doSearch(value, $('leftDrop')); }, 80); },
    onKeydown: function (e) {
      if (e.key === 'Enter' && e.target.value.trim()) addAndSelect(e.target.value.trim());
      if (e.key === 'Escape') { e.target.value = ''; renderSymbolList(); } } });
  onEl('btnAddSymbol', function () { var gs = $('globalSearch');
    gs.focus(); gs.scrollIntoView({ block: 'nearest' });
    toast('在顶部搜索框输币名（如 ETH），点结果即加入自选并打开K线'); });
  bindImeSafe($('globalSearch'), {
    onInput: function (value) {
      clearTimeout(searchTimer);
      if (!value.trim()) { searchSeq++; $('searchDrop').hidden = true; return; }
      searchTimer = setTimeout(function () { doSearch(value); }, 80); },
    onKeydown: function (e) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        var items = $$('#searchDrop [data-add]'); if (!items.length) return;
        e.preventDefault();
        var cur = items.findIndex(function (x) { return x.classList.contains('sel'); });
        cur = e.key === 'ArrowDown' ? (cur + 1) % items.length
          : (cur - 1 + items.length) % items.length;
        items.forEach(function (x, i) { x.classList.toggle('sel', i === cur); });
        items[cur].scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter' && e.target.value.trim()) {
        var sel = document.querySelector('#searchDrop .search-item.sel');
        addAndSelect(sel ? sel.dataset.add : e.target.value.trim());
      } else if (e.key === 'Escape') $('searchDrop').hidden = true; } });
  document.addEventListener('click', function (e) {
    if (!e.target.closest('.top-search')) $('searchDrop').hidden = true; });
  onEl('btnStarCur', function () { toggleWatch(state.symbol); });
  onEl('btnRefresh', function () { refreshAll(); toast('已刷新'); });
  $('dataSource').style.cursor = 'pointer';
  onEl('dataSource', openSourceHealth);
  onEl('btnHealth', function () { openAnalysis('bug'); });
  if (window.CRAnalysis) window.CRAnalysis.store.onChange(renderHealth);
  onEl('btnAlertsTop', function () { gotoView('news', 'alerts'); });
  onEl('tradeBackChart', function () { gotoView('terminal'); });
  onEl('koptBackChart', function () { gotoView('terminal'); });
  onEl('btnSettings', openSettings);
  onEl('btnSettingsClose', closeDrawers);
  onEl('btnDrawerClose', closeDrawers);
  onEl('drawerMask', function () { closeDrawers(); });
  if ($('btnDrawerWatch')) $('btnDrawerWatch').onclick = async function () {
    if (!state.drawerAddr) return;
    if (isWatched(state.drawerAddr)) await safe(function () { return SM.watchRemove(state.drawerAddr); });
    else await safe(function () { return SM.watchAdd(state.drawerAddr); });
    await refreshWatchAddrs();
    $('btnDrawerWatch').textContent = isWatched(state.drawerAddr) ? '已关注' : '关注'; };
  onEl('btnKillTop', killAll); onEl('btnKillBottom', killAll);
  onEl('btnHotkeys', function () { $('helpMask').hidden = false; });
  onEl('btnHelpClose', closeDrawers);
  $('helpMask').addEventListener('click', function (e) { if (e.target === $('helpMask')) closeDrawers(); });
  /* 周期 / 指标 / 画线 / 标记 / 布局 */
  $('periodTabs').innerHTML = PERIODS.map(function (p) {
    return '<button data-period="' + p + '"' + (p === state.period ? ' class="on"' : '') + '>' + p + '</button>'; }).join('');
  $$('#periodTabs button').forEach(function (b) { b.onclick = function () { setPeriod(b.dataset.period); }; });
  $$('#indicatorToggles button').forEach(function (b) {
    b.classList.toggle('on', state.indicators.indexOf(b.dataset.ind) >= 0);
    b.onclick = function () { var i = state.indicators.indexOf(b.dataset.ind);
      if (i >= 0) state.indicators.splice(i, 1); else state.indicators.push(b.dataset.ind);
      b.classList.toggle('on'); persist(); applyChart(0); }; });
  $$('#drawTools button').forEach(function (b) { b.onclick = function () {
    $$('#drawTools button').forEach(function (x) { x.classList.toggle('on', x === b); });
    var inst = ensureChart(0);
    try { if (inst.setDrawingTool) inst.setDrawingTool(b.dataset.tool); } catch (e) {}
    if (b.dataset.tool === 'clear') toast('画线已清除'); }; });
  $('markerFilter').value = state.markerFilter;
  $('markerFilter').onchange = function (e) { state.markerFilter = e.target.value; persist(); applyChart(0); };
  $('markerLimit').value = String(state.markerLimit);
  $('markerLimit').onchange = function (e) { state.markerLimit = Number(e.target.value); persist(); loadChart(0); };
  $('layoutSel').onchange = function (e) { setLayout(Number(e.target.value)); };
  onEl('btnPresetSame', presetSameCoin);
  onEl('btnAddChart', openAddPicker);
  $$('[data-addchart]').forEach(function (b) { b.onclick = function (e) {
    e.stopPropagation(); openAddPicker(); }; });
  $$('[data-delcell]').forEach(function (b) { b.onclick = function (e) {
    e.stopPropagation(); deleteChartCell(Number(b.dataset.delcell)); }; });
  onEl('btnClearMulti', function () { clearMultiCharts(); });
  onEl('pickerClose', function () { $('addChartPicker').hidden = true; });
  var _ps = $('pickerSearch'); if (_ps) _ps.oninput = function () { renderPicker(_ps.value); }; onEl('btnPresetMain', presetMainCoins);
  onEl('btnBackMulti', function () { unexpandCell(); });
  $$('[data-expand]').forEach(function (b) { b.onclick = function (e) {
    e.stopPropagation(); expandCell(Number(b.dataset.expand)); }; });
  for (var _ci = 0; _ci < 6; _ci++) (function (i) {
    var cell = $('chartCell' + (i + 1)); if (!cell) return;
    cell.addEventListener('click', function (e) {
      if (/INPUT|SELECT|BUTTON/.test(e.target.tagName)) return;
      if (state.activeChart !== i) activateCell(i); });
    cell.addEventListener('dblclick', function (e) {
      if (/INPUT|SELECT|BUTTON/.test(e.target.tagName)) return;
      var wrap = $('chartWrap');
      if (wrap && wrap.classList.contains('zoom')) unexpandCell();
      else if (state.layout > 1) expandCell(i); });
  })(_ci);
  [['dualSymbol', 0], ['sym3', 1], ['sym4', 2], ['sym5', 3], ['sym6', 4]].forEach(function (pair) {
    var _el = $(pair[0]); if (!_el) return;
    _el.onchange = function (e) { var v = String(e.target.value || '').trim().toUpperCase();
      if (!v) return; state.subSymbols[pair[1]] = v; e.target.value = v; persist();
      state.chartData[pair[1] + 1] = {}; loadChart(pair[1] + 1); updateCellTags(); }; });
  [['dualPeriod', 0], ['per3', 1], ['per4', 2], ['per5', 3], ['per6', 4]].forEach(function (pair) {
    $(pair[0]).onchange = function (e) { state.subPeriods[pair[1]] = e.target.value; persist();
      loadChart(pair[1] + 1); }; });
  /* 右侧 */
  $$('#bookSeg button').forEach(function (b) { b.onclick = function () {
    state.bookSeg = b.dataset.bseg;
    $$('#bookSeg button').forEach(function (x) { x.classList.toggle('on', x === b); }); renderBook(); }; });
  $('bookPrec').onchange = function (e) { state.bookPrec = Number(e.target.value); renderBook(); };
  $('largeThreshold').value = String(settings.largeUsd);
  $('largeThreshold').onchange = function (e) { settings.largeUsd = Number(e.target.value);
    persist(); renderTapeTrades(); buildNews(); renderBrief(); };
  /* 聪明钱 */
  $$('#tierSeg button').forEach(function (b) { b.onclick = function () {
    state.tier = b.dataset.tier;
    $$('#tierSeg button').forEach(function (x) { x.classList.toggle('on', x === b); }); renderLeaders(); }; });
  $('hideMM').onchange = function (e) { state.hideMM = e.target.checked; renderLeaders(); };
  $$('#leaderTable th.sortable').forEach(function (th) { th.onclick = function () {
    if (state.sortKey === th.dataset.sort) state.sortDir *= -1;
    else { state.sortKey = th.dataset.sort; state.sortDir = -1; } renderLeaders(); }; });
  if ($('btnAddrSearch')) $('btnAddrSearch').onclick = function () { var v = $('addrInput').value.trim();
    if (/^0x[a-fA-F0-9]{40}$/.test(v)) { toast('正在打开地址画像 ' + shortAddr(v) + '…'); openProfile(v); }
    else toast('地址格式不对：需要 0x 开头共42位，检查有没有少复制'); };
  bindImeSafe($('addrInput'), { onKeydown: function (e) {
    if (e.key === 'Enter') $('btnAddrSearch').click(); } });
  onEl('btnBacktest', function () { setBottomTab('review'); renderReview(); });
  onEl('btnNewsRefresh', async function () {
    toast('正在刷新快讯…');
    var before = state.tickersAt || 0;
    await safe(function () { return refreshTickers(); }, null);
    buildNews();
    toast(state.tickersAt > before ? '快讯已刷新（行情已更新）'
      : '行情接口暂未返回新数据，快讯按现有数据重排，未冒充刷新成功'); });
  /* v3.62 底部14页签已退役，setBottomTab 兼容映射到新版块 */
  /* 简报自然语言查询 -> 同步到智能体 */
  bindImeSafe($('nlInput'));
  $('nlForm').addEventListener('submit', function (e) { e.preventDefault();
    if (imeComposing($('nlInput'))) return;
    var q = $('nlInput').value.trim(); if (!q) return; $('nlInput').value = '';
    answerNL(q); agentSay(q, 'me'); agentAnswer(q).then(function (a) { agentSay(a, 'amani'); }); });
  /* Amani 智能体 */
  onEl('btnAgent', openAgent);
  initAgentFab();
  onEl('btnAgentClose', function () { if (isMobile()) setMobileTab('chart'); else setView('terminal'); });
  bindImeSafe($('agentInput'));
  $('agentForm').addEventListener('submit', function (e) { e.preventDefault();
    if (imeComposing($('agentInput'))) return;
    var q = $('agentInput').value; $('agentInput').value = ''; agentHandle(q); });
  $$('#agentQuick button').forEach(function (b) { b.onclick = function () { agentHandle(b.dataset.cmd); }; });
  $$('.agent-config input, .agent-config select').forEach(function (el) {
    el.addEventListener('focus', function () {
      setTimeout(function () { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); }, 320); }); });
  $('agentInterval').value = String(settings.agentIntervalSec || 30);
  $('agentInterval').onchange = function (e) { settings.agentIntervalSec = Number(e.target.value);
    persist(); startAgentLoop(); toast('常驻分析间隔 ' + e.target.value + ' 秒'); };
  $('wakeToggle').checked = !!settings.wake;
  $('wakeToggle').onchange = function (e) { applyWakeLock(e.target.checked); };
  var amt=$('autoModelToggle'); if(amt){ amt.checked=settings.autoModelExplain!==false; amt.onchange=function(e){ settings.autoModelExplain=!!e.target.checked; persist(); setAutoModelState(e.target.checked?'模型待命':'自动解释已关'); if(e.target.checked) autoModelExplain('刚开启自动解释',true); }; }
  var aimMode = $('aiManagerMode');
  if (aimMode) { aimMode.value = settings.aiManagerMode || 'assist';
    aimMode.onchange = function (e) { settings.aiManagerMode = e.target.value; persist();
      renderAiManagerBoard(null, false); toast('AI调度模式：' + e.target.options[e.target.selectedIndex].text);
      if (settings.aiManagerMode !== 'off') aiManagerRun('刚切换调度模式', true); }; }
  onEl('btnAiManagerRun', function () { var md=$('aiManagerDetails'); if(md) md.open=true; aiManagerRun('手动立即巡检', true); });
  onEl('btnLatestAnswer', function () { var b=$('aiAnswerBoard'); if(b) b.scrollIntoView({block:'start',behavior:'smooth'}); flashLatestAnswer(); });
  renderAiManagerBoard(null, false);
  /* v3.2 外部 AI：服务商预置 + 获取模型列表；密钥保存后不回显明文 */
  var providers = window.CRAnalysis.AI_PROVIDERS;
  $('aiProvider').innerHTML = providers.map(function (x) {
    return '<option value="' + x.id + '">' + esc(x.name) + '</option>'; }).join('');
  var cfg = aiConfig();
  if (cfg) {
    $('aiUrl').value = cfg.url || ''; $('aiModel').value = cfg.model || '';
    $('aiKey').value = ''; $('aiKey').placeholder = cfg.key ? '已保存（不回显，留空不改）' : '只保存在本机';
    var matched = cfg.provider ? window.CRAnalysis.aiProviderById(cfg.provider)
      : window.CRAnalysis.aiProviderByUrl(cfg.url);
    $('aiProvider').value = matched ? matched.id : 'custom';
  } else $('aiProvider').value = 'deepseek';
  function aiMsg(t) { if ($('aiCfgMsg')) $('aiCfgMsg').textContent = t; }
  $('aiProvider').onchange = function () {
    var prov = window.CRAnalysis.aiProviderById($('aiProvider').value);
    if (prov && prov.id !== 'custom') {
      $('aiUrl').value = prov.url; $('aiModel').value = prov.model;
      aiMsg(prov.name + '：地址与默认模型已自动填好（' + prov.note + '），填密钥后可点「获取模型列表」选模型。');
    } else aiMsg('自定义：手动填 OpenAI 兼容地址、模型名和密钥。');
    $('aiModelList').hidden = true;
  };
  if (!cfg) $('aiProvider').onchange();
  if ($('btnAiModels')) $('btnAiModels').onclick = async function () {
    var key = $('aiKey').value.trim() || (aiConfig() && aiConfig().key) || '';
    aiMsg('正在获取模型列表…');
    var r = await window.CRAnalysis.fetchModelList({ url: $('aiUrl').value.trim(), key: key });
    if (!r.ok) { aiMsg(r.error); toast(r.error); return; }
    var sel = $('aiModelList');
    sel.innerHTML = r.models.map(function (m) { return '<option>' + esc(m) + '</option>'; }).join('');
    sel.hidden = false;
    if (r.models.indexOf($('aiModel').value.trim()) >= 0) sel.value = $('aiModel').value.trim();
    else { sel.selectedIndex = 0; $('aiModel').value = r.models[0]; }
    aiMsg('已获取 ' + r.models.length + ' 个模型，点下拉直接选，选好点「保存到本机」。');
  };
  $('aiModelList').onchange = function () { $('aiModel').value = $('aiModelList').value; };
  if ($('btnAiSave')) $('btnAiSave').onclick = function () {
    var old = aiConfig() || {};
    var key = $('aiKey').value.trim() || old.key || '';
    save('chainradar.aiConfig.v2', { provider: $('aiProvider').value,
      url: $('aiUrl').value.trim(), model: $('aiModel').value.trim(), key: key });
    resetExtAiBreaker(); /* v3.63 改配置清熔断封禁，下次调用重新试 */
    $('aiKey').value = '';
    $('aiKey').placeholder = key ? '已保存（不回显，留空不改）' : '只保存在本机';
    $('agentMode').textContent = agentModeText();
    aiMsg('已保存到本机，密钥不回显明文。');
    toast($('aiUrl').value.trim() ? '已保存，切换为外部模型模式（只存本机）' : '已保存，使用内置规则智能引擎'); };
  if ($('btnAiClear')) $('btnAiClear').onclick = function () {
    try { localStorage.removeItem('chainradar.aiConfig.v2'); } catch (e) {}
    resetExtAiBreaker();
    $('aiUrl').value = ''; $('aiModel').value = ''; $('aiKey').value = '';
    $('aiKey').placeholder = '只保存在本机，保存后不回显明文';
    $('aiModelList').hidden = true; $('aiProvider').value = 'deepseek'; $('aiProvider').onchange();
    $('agentMode').textContent = agentModeText(); toast('外部 AI 配置已清除，回到内置规则智能引擎'); };
  /* 设置 */
  $$('#colorSeg button').forEach(function (b) { b.onclick = function () {
    settings.cnColors = b.dataset.colors === 'cn'; persist(); applyColors(); applyChart(0); }; });
  $('setRefresh').onchange = function (e) { settings.refreshSec = Math.max(3, Number(e.target.value) || 8);
    persist(); startLoops(); };
  $('setLarge').onchange = function (e) { settings.largeUsd = Math.max(0, Number(e.target.value) || 0);
    persist(); $('largeThreshold').value = String(settings.largeUsd); renderTapeTrades(); };
  $('setWake').onchange = function (e) { applyWakeLock(e.target.checked); };
  $('setAgentInterval').onchange = function (e) {
    settings.agentIntervalSec = Math.max(10, Number(e.target.value) || 30);
    persist(); $('agentInterval').value = String(settings.agentIntervalSec); startAgentLoop(); };
  onEl('btnAddAlert', function () { addPriceAlert($('alertPrice').value); $('alertPrice').value = ''; });
  /* v3: 主题/密度/布局/简报折叠/全屏/排序 */
  if ($('btnTheme')) $('btnTheme').onclick = function () { setTheme(settings.theme === 'light' ? 'dark' : 'light');
    toast(settings.theme === 'light' ? '已切换浅色主题' : '已切换深色主题'); };
  $$('#themeSeg button').forEach(function (b) { b.onclick = function () { setTheme(b.dataset.theme); }; });
  $$('#densitySeg button').forEach(function (b) { b.onclick = function () {
    settings.density = b.dataset.density; persist(); applyTheme(); renderSymbolList(); }; });
  if ($('btnLayoutReset')) $('btnLayoutReset').onclick = function () {
    state.leftW = 252; state.rightW = 336; state.bottomH = 238; state.collapsedSecs = {};
    $$('#rightPanel .r-sec').forEach(function (x) { x.classList.remove('collapsed'); });
    applyLayoutVars(); persist(); resizeCharts(); toast('布局已恢复默认'); };
  if ($('btnBriefCollapse')) $('btnBriefCollapse').onclick = function () {
    var c = $('briefCard').classList.toggle('collapsed');
    state.briefCollapsed = c; persist(); requestAnimationFrame(resizeCharts); };
  if ($('btnChartFull')) $('btnChartFull').onclick = async function () {
    var w = $('chartWrap');
    try {
      if (document.fullscreenElement) { await document.exitFullscreen();
        if (screen.orientation && screen.orientation.unlock) screen.orientation.unlock(); }
      else if (w.requestFullscreen) { await w.requestFullscreen();
        if (isMobile() && screen.orientation && screen.orientation.lock)
          await screen.orientation.lock('landscape').catch(function () {}); }
      else toast('当前环境不支持全屏，用 K线高度滑杆调大');
    } catch (e) { toast('全屏失败，用 K线高度滑杆或拖拽把手调大'); }
    setTimeout(resizeCharts, 350); };
  onEl('btnKlineOpt', openKlineOpt);
  bindMonitorCoinBtn(); renderCoinMonitor();
  if ($('chkAiSignals')) { $('chkAiSignals').checked = !!state.aiSignals;
    $('chkAiSignals').onchange = function (e) { state.aiSignals = e.target.checked; persist();
      applyChart(0); toast(state.aiSignals ? 'AI 买卖提示已显示（点标记看解释）' : 'AI 买卖提示已隐藏'); }; }
  if ($('chkSmartOpenAlert')) { $('chkSmartOpenAlert').checked = !!settings.smartOpenAlert.enabled;
    $('chkSmartOpenAlert').onchange = function (e) { settings.smartOpenAlert.enabled = e.target.checked;
      persist(); toast(e.target.checked ? '聪明钱新开多/开空提醒已开启（横幅/声音/震动在K线优化里关）'
        : '聪明钱新开仓提醒已关闭，图上标注不受影响'); }; }
  if ($('chkSmartLayer')) { $('chkSmartLayer').checked = proCfg.smartLayer !== false;
    $('chkSmartLayer').onchange = function (e) { proCfg.smartLayer = e.target.checked; proSave();
      applyChart(0); toast(proCfg.smartLayer ? '聪明钱标记层已显示（点标记看地址金额）' : '聪明钱标记层已隐藏'); }; }
  if ($('chartHeightRange')) $('chartHeightRange').oninput = function (e) {
    state.chartHeightPct = Number(e.target.value); persist(); applyChartHeight(); resizeCharts(); };
  var dragH = $('chartDragHandle');
  if (dragH) {
    dragH.addEventListener('pointerdown', function (e) {
      e.preventDefault(); dragH.classList.add('dragging');
      var startY = e.clientY, base = state.chartHeightPct;
      var centerH = $('centerPanel').clientHeight || window.innerHeight;
      function move(ev) {
        state.chartHeightPct = Math.max(40, Math.min(100, base + (ev.clientY - startY) / centerH * 100));
        applyChartHeight(); resizeCharts();
      }
      function up() { dragH.classList.remove('dragging'); persist();
        document.removeEventListener('pointermove', move);
        document.removeEventListener('pointerup', up); }
      document.addEventListener('pointermove', move);
      document.addEventListener('pointerup', up);
    });
    dragH.addEventListener('dblclick', function () {
      state.chartHeightPct = 100; persist(); applyChartHeight(); resizeCharts(); });
  }
  applyChartHeight();
  if ($('btnHideNeutral')) { $('btnHideNeutral').classList.toggle('on', !!state.hideNeutral);
    if ($('btnHideNeutral')) $('btnHideNeutral').onclick = function () { state.hideNeutral = !state.hideNeutral; persist();
      $('btnHideNeutral').classList.toggle('on', !!state.hideNeutral); renderSymbolList(); }; }
  $('leftSort').value = state.leftSort;
  $('leftSort').onchange = function (e) { state.leftSort = e.target.value; persist();
    $('symbolList').scrollTop = 0; renderSymbolList(); };
  /* 快捷键 */
  document.addEventListener('keydown', function (e) {
    if (e.isComposing || e.keyCode === 229) return;
    var tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      if (e.key === 'Escape') e.target.blur(); return; }
    if (otHandleKey(e)) return;
    var k = e.key.toLowerCase();
    if (k === 'escape') { closeHelp(); closeDrawers(); }
    else if (k === '/') { e.preventDefault(); $('globalSearch').focus(); }
    else if (k === '?') $('helpMask').hidden = false;
    else if (k === 'j' || k === 'k') {
      var list = state.watchlist.length ? state.watchlist : [state.symbol];
      var i = list.indexOf(state.symbol);
      selectSymbol(list[(i + (k === 'j' ? 1 : -1) + list.length) % list.length]); }
    else if (/^[1-8]$/.test(k)) setPeriod(PERIODS[Number(k) - 1]);
    else if (k === 'g') setLayout(state.layout === 1 ? 2 : state.layout === 2 ? 4 : state.layout === 4 ? 6 : 1);
    else if (k === 's') setView('smart');
    else if (k === 't') setView('terminal');
    else if (k === 'a') openAgent();
    else if (k === 'd') setTheme(settings.theme === 'light' ? 'dark' : 'light');
    else if (k === 'b') setView('home'); /* v3.62 底部面板退役,B键回首页 */
    else if (k === '[' || k === ']') { state.rightW = Math.max(260, Math.min(520, state.rightW + (k === ']' ? 24 : -24)));
      applyLayoutVars(); persist(); resizeCharts(); }
    else if ({ v: 'cursor', l: 'trendline', h: 'hline', r: 'rect', f: 'fib' }[k]) {
      var tool = { v: 'cursor', l: 'trendline', h: 'hline', r: 'rect', f: 'fib' }[k];
      $$('#drawTools button').forEach(function (x) { x.classList.toggle('on', x.dataset.tool === tool); });
      var inst = ensureChart(0);
      try { if (inst.setDrawingTool) inst.setDrawingTool(tool); } catch (e2) {} }
  });
  window.addEventListener('resize', function () { resizeCharts(); });
}

/* ── 常驻轮询（随时分析） ── */
var loops = [], agentLoop = null;
function startLoops() {
  loops.forEach(clearInterval); loops = [];
  var sec = Math.max(20, settings.refreshSec || 20) * 1000; /* v3.8 再降频防限流 */
  loops.push(setInterval(function () { if (!document.hidden) refreshTickers(); }, sec));
  loops.push(setInterval(function () { if (!document.hidden) {
    loadChart(0); refreshDeriv(); refreshBookTrades(); } }, Math.max(45000, sec * 2)));
  loops.push(setInterval(function () { if (!document.hidden) {
    refreshConsensus(); refreshFng(); } }, 120000));
  loops.push(setInterval(function () { if (!document.hidden) refreshSmart(); }, 240000));
  loops.push(setInterval(function () { if (!document.hidden) {
    liveCandleBoundaryCheck(); liveSignalTick(null); } }, 5000));
  /* v3.21 止损检查加密：每2秒用已有行情查止损/止盈（不发网络请求防限流） */
  loops.push(setInterval(function () { if (!document.hidden) autoSimStopCheck(); }, 2000));
  loops.push(setInterval(function () { if (!document.hidden) { try { launchTick(); } catch (e) {} try { wickTick(); } catch (e) {} try { extremeTick(); } catch (e) {} } }, 60000));
  if (!startLoops._bound) { startLoops._bound = true; /* v3.32 防重复绑定叠加 */
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) { autoSimStopCheck(); refreshTickers(); } });
    window.addEventListener('online', function () { autoSimStopCheck(); });
  }
}
function startAgentLoop() {
  if (agentLoop) clearInterval(agentLoop);
  var sec = Math.max(15, settings.agentIntervalSec || 30) * 1000; /* v3.51 随时自动模型解释 */
  agentLoop = setInterval(async function () {
    if (document.hidden && !settings.wake) return;
    /* v3.8 共识/行情由主轮询负责，智能体不再重复请求 */
    buildNews(); renderBrief(); renderAnomalies(); proactivePush(); aiManagerRun('定时巡检');
    $('agentUpdated').textContent = timeStr(Date.now());
  }, sec);
}

/* ── 安卓通知 deep link：切币 / 开地址画像 ── */
function handleDeeplink(detail) {
  try {
    var d = detail || null;
    if (!d) {
      var q = new URLSearchParams(location.search);
      if (q.get('symbol') || q.get('address')) d = { symbol: q.get('symbol'), address: q.get('address') };
    }
    if (!d) {
      var raw = localStorage.getItem('chainradar.deeplink');
      if (raw) { d = JSON.parse(raw); localStorage.removeItem('chainradar.deeplink'); }
    }
    if (!d) return;
    if (d.symbol) addAlertToMultiChart({ symbol: String(d.symbol).toUpperCase() });
    if (d.address) openProfile(d.address);
  } catch (e) { /* deep link 容错 */ }
}


/* ═══ v2.1 帮助系统：HELP 字典 + ? 按钮 + 功能百科/新手引导 ═══
   每条五段：是什么 / 怎么用 / 参数什么意思 / 适合什么场景 / 风险是什么。
   通俗举例，不承诺收益。? 按钮统一 data-help="key" 委托绑定。 */
var HELP = {
  listing: { title: '抢新开盘', cat: '下单工具', what: '盯着交易所新上线的永续合约币种，新币一出现就提醒你，甚至按你预设的金额自动开仓。新币刚上线时波动通常很大，抢的是「第一时间进场」。',
    how: '先选好金额、杠杆、方向，打开「监控开关」；只想收到提醒就别开「自动触发」，收到新币事件后点「一键抢单」手动下。想全自动再打开自动触发。',
    params: '金额=每单保证金（美元）；杠杆=放大倍数，10 倍意味着价格反向走约 10% 就可能爆仓；限价保护=只在这个价格以内才买（0=不限）；最大偏离%=现价比参考价高出超过这个比例就放弃，防止追在尖顶；滑点上限=实际成交价比下单时价格差太多就放弃。',
    scene: '适合想第一时间参与新币行情、且能盯盘处理仓位的人。举例：新币 XYZ 上线，你预设 50 美元、5 倍做多，系统发现后自动开仓，你随后手动决定止盈止损。',
    risk: '新币流动性差、价差大、可能上线即暴跌或被操纵；自动触发可能在你没看清时就开仓。先用模拟模式跑几次，金额从小开始。' },
  trend: { title: '趋势线下单', cat: '下单工具', what: '把你在 K 线上画的趋势线/水平线变成自动触发单：价格碰到线、或突破线时，自动按预设方向开仓。相当于「画一条线，到了就动手」。',
    how: '先在 K 线工具栏选趋势线或水平线工具，在图上画好；回下单工具点「用当前币种最新画线创建触发单」。也可以手动填两个点的价格创建。之后在列表里可启停/删除。',
    params: '触发方式：触线=价格碰到线就开（适合回踩支撑买入）；上破=价格涨穿线才开（适合突破追多）；下破=跌穿才开（适合破位做空或止损式反手）。止损%/止盈%=开仓后价格反向/顺向走多少自动平仓，0=不设。',
    scene: '举例：BTC 在 90000 有条上升趋势线支撑，你画好线、选触线做多，价格回踩到线附近自动开多，不用一直盯盘。',
    risk: '画线是主观判断，线画错就会在错误位置开仓；假突破很常见。务必设止损，模拟先行。' },
  quick: { title: '三键下单', cat: '下单工具', what: '三个大按钮（开多/开空/一键全平）加键盘快捷键（默认 Q/W/E，仅在下单工具页签生效、打字时不触发），一按就按预设金额和杠杆下单，省掉填单时间。',
    how: '先选金额档位和杠杆，点大按钮或按快捷键。开了「防误触二次确认」时，第一次点击只是预备（按钮变黄框），3 秒内再点一次才真正执行。快捷键可在输入框里改，输入框聚焦打字时不会触发。',
    params: '金额档位=每单保证金，可自己改四个档位数字；杠杆越高爆仓距离越近；防误触建议一直开着，尤其真实模式。',
    scene: '适合行情快速变化、需要立刻进出的人。举例：看到大额买入异动，按 Q 按预设 100 美元开多。',
    risk: '手快也意味着错快：方向按反、金额档位没切对都可能瞬间开错仓。真实模式前先模拟练熟，防误触别关。' },
  split: { title: '智能拆单', cat: '下单工具', what: '把一笔大单拆成多笔小单、间隔一段时间分批下，减少一次性下单对价格的冲击，也避免把成本压在一个价位。',
    how: '填总额、份数、间隔秒，选策略和方向，点开始。下方有进度条和每笔明细，可暂停/继续/取消。',
    params: '等额=每笔一样大；随机=每笔金额和间隔随机，不容易被看出规律；TWAP=在总时间内均匀分批，追求平均价；冰山=先下小部分、成交后再补下一部分，像冰山只露一角。价格偏离保护=价格离开始时偏离超过设定%就停下剩余批次。',
    scene: '举例：想买 5000 美元某币，一次下可能把价格推高；拆成 10 笔、每 30 秒一笔，成本更平滑。',
    risk: '拆单期间行情可能反转，后面的批次会买在更差的位置；偏离保护要设。取消只停未执行的批次，已成交的不会自动平掉。' },
  'order-mode': { title: '模拟 / 真实模式', cat: '下单工具', what: '模拟模式用假钱记账，流程和真实一样但不下真单；真实模式会用你的 API 向交易所下真单，盈亏都是真的。',
    how: '默认模拟。切真实需要勾选风险确认并输入确认词（不在界面显示，见使用说明）。真实下单尚未实盘验证，请先模拟、再测试网，最后小额真实。',
    params: '模式切换影响全部四个下单功能和本引擎持仓。切回模拟不会自动平掉真实仓位，请先在持仓列表确认。',
    scene: '新手和新策略先模拟；验证稳定后再考虑真实。',
    risk: '真实模式下误触、参数填错、接口异常都可能造成真实亏损；API 只开交易权限、关闭提币权限。' },
  whale: { title: '巨鲸标记', cat: '看盘', what: 'K 线上的小三角是巨鲸/聪明钱的开仓和平仓点位：开仓实心、平仓空心。v3.32 起开多/开空还带文字标签（时间+方向+金额+地址，自动避让不遮挡，窄屏只标金额最大的几笔），点标签或三角看完整详情；当前币出现新开多/开空会横幅+声音+震动提醒（工具栏「开仓提醒」或K线优化里可关，去重不重报）。',
    how: '在图表工具栏选筛选：全部/只开仓/只大额/只关注/关闭，并可设显示上限。点标记可看详情。',
    params: '上限=最多画多少个标记，太多会糊成一片；只大额=只看大金额动作；只关注=只看你关注过的地址。',
    scene: '举例：价格回调时下方一串买入开仓标记，说明大钱在低位接货；高位一串平仓标记则要小心。',
    risk: '标记是历史动作，不代表他们现在还持有；大户也会止损。别只看标记下单。' },
  consensus: { title: '聪明钱共识', cat: '看盘', what: '统计一批盈利较好的地址（聪明钱）当前多空仓位，合成 -100 到 +100 的共识分：正数偏多、负数偏空，接近 0 是分歧。',
    how: '看分数和多空占比条即可；聪明钱视图里还能看巨鲸与聪明钱方向是否背离。',
    params: '共识分强度：绝对值 15 以内算中性，40 以上方向较一致。多头% = 这些地址里做多的比例。',
    scene: '举例：共识 +55 且价格在回调，说明聪明钱偏多，可等企稳再考虑；共识 -60 时逆势做多要格外小心。',
    risk: '共识是滞后统计，高度一致时反而容易反转（该买的都买完了）。不是买卖信号保证。' },
  signal: { title: '信号可信度与风险 / AI 解读', cat: '看盘', what: '把共识、大额资金流、资金费率、情绪等因子合成「信号可信度」和「当前风险」两个分数，并用一句话中文解释当前盘面。',
    how: '打开币种就自动生成；智能简报里有因子拆解，可在提问框用中文追问。',
    params: '可信度高=多个因子同向；风险高=波动大、费率高或情绪极端，此时应减小仓位和杠杆。因子正值偏多、负值偏空。',
    scene: '举例：可信度 72、风险 38，方向偏多，可小仓位顺势；风险 80 时哪怕方向对也先观望。',
    risk: '规则/统计合成，不是预测，更不保证命中；数据缺失时分数权重会自动下调。' },
  brief: { title: '智能简报', cat: '看盘', what: '打开页面先看的一段中文汇总：市场状态（趋势/震荡/高波动/极端情绪）、信号方向、关键因子和观察重点。',
    how: '切换币种自动刷新；下方输入框可直接用中文提问，如「BTC 现在聪明钱偏多还是偏空？」。',
    params: '市场状态决定打法：趋势顺势、震荡高抛低吸、高波动减小仓位、极端情绪防反转。',
    scene: '每天开盘先扫简报，再决定要不要细看 K 线和共识。',
    risk: '简报是数据汇总不是投资建议；极端行情下结论变化很快。' },
  orderbook: { title: '盘口深度 / 大单墙', cat: '看盘', what: '盘口是当前挂着的买单和卖单列表；大单墙是其中金额最大的挂单，可能形成支撑或压力。',
    how: '右侧切换「盘口深度/大单墙」；精度合并可把相近价位合并看大结构。',
    params: '累计=从现价往外累计的挂单量；价差=最优买卖价之差，价差大说明流动性差。买墙在下方、卖墙在上方。',
    scene: '举例：下方 2% 处有大买墙，价格跌到那里可能有人接；上方大卖墙则可能压制上涨。',
    risk: '挂单可以随时撤掉，大单墙可能是诱饵；撤单即失效，别把墙当保险。' },
  cvd: { title: '机构指标 / CVD', cat: '看盘', what: '一组专业指标：资金费率、基差、持仓量 OI、多空比、主动买卖 CVD 和清算热力。CVD 是主动买入减主动卖出的累计值，看资金是真金白银在买还是在卖。',
    how: '右侧「机构指标」直接看数值和红绿条；CVD 为正且上升=主动买入占优。',
    params: '基差=永续价与现货价之差；OI 上升=新仓进场，下降=平仓离场；清算热力=现价上下容易连环爆仓的价位区。',
    scene: '举例：价格横盘但 CVD 一直升，说明有人悄悄吃货；价格涨但 CVD 跌，可能是拉高出货。',
    risk: '单指标都会骗人，要和共识、价格一起看；接口没返回时显示暂不可用，不会编造。' },
  funding: { title: '资金费率', cat: '看盘', what: '永续合约多空之间定期互付的费用：费率为正，多头付钱给空头；为负则空头付给多头。用来让合约价贴近现货价。',
    how: '顶部和币种头都能看到当前费率；持仓过夜前先看一眼，费率太高持有成本很贵。',
    params: '界面统一显示 8h 费率与年化费率；HL 中性基准年化约 +11%（8h 约 +0.01%），年化 >+55% 多头拥挤、<-22% 空头拥挤。',
    scene: '举例：费率年化 80% 还追多，等于每天先亏一笔费用，价格不涨就亏。',
    risk: '费率会快速变化；高杠杆加高费率双重消耗保证金。' },
  flow: { title: '资金流预警 / 异常检测', cat: '看盘', what: '自动盯大额成交、涨跌异动、费率异常、共识极端和情绪极端，按一般/重要/紧急分级推送到异常流、提醒中心和 Amani。',
    how: '右侧异常列表点任意一条跳到对应币种；重要以上会进提醒中心。',
    params: '大额门槛可在实时成交处调整；门槛越低提醒越多也越吵。',
    scene: '举例：某币突然出现超大额买入并触发紧急预警，先去看共识是否同向再决定。',
    risk: '异动不等于方向：大额买入也可能是对冲或平空。预警只是叫你来看，不是叫你下单。' },
  liquidation: { title: '清算风险', cat: '风控', what: '合约仓位亏损到保证金不够时会被交易所强制平仓（爆仓/清算）。杠杆越高，价格只需反向走越小幅度就会爆仓。',
    how: '下单前先算：10 倍杠杆大约反向 10% 爆仓，20 倍约 5%（还要扣费用和维持保证金，实际更近）。风险仪表盘会显示最近强平距离。',
    params: '强平距离%=现价离爆仓价还有多远；小于 10% 就很危险。清算热力显示扎堆爆仓的价位，价格靠近时容易连环清算加速。',
    scene: '举例：100 美元 20 倍做多 BTC，跌 5% 左右 100 美元就没了；同样金额 3 倍能扛约 33% 的回撤。',
    risk: '爆仓是本金归零且不可逆。永远先定止损和仓位，再谈方向；别用借来的钱开合约。' },
  leaderboard: { title: '聪明钱排行榜', cat: '聪明钱', what: '按盈利、收益率、胜率等给链上地址排名，并分层：巨鲸（规模大）、聪明钱（胜率/盈利好）、高频、疑似做市。',
    how: '点表头排序；点地址看画像；点关注后其异动会推送。可过滤疑似做市（交易极多但收益平平，多半是做市商，跟它没意义）。',
    params: 'PnL=累计盈利；胜率=盈利单占比；账户规模=当前权益。交易数极多要警惕刷量/做市。',
    scene: '挑胜率和盈利都稳、交易数适中的地址关注，观察它开仓方向。',
    risk: '历史盈利不代表未来，排行榜有幸存者偏差；跟单前先看回撤。' },
  profile: { title: '地址画像', cat: '聪明钱', what: '任意 0x 地址的档案：账户规模、累计盈亏、胜率、当前持仓和最近交易。',
    how: '在聪明钱页粘贴地址查询，或点排行榜任意地址打开抽屉；可一键关注。',
    params: '看持仓集中度：全仓押一个币的地址风险极高；最近交易看它是在加仓还是撤退。',
    scene: '举例：某地址刚大额开多 ETH 且历史胜率高，可作为看多参考之一。',
    risk: '单个地址可能是对冲的一条腿，方向未必代表真实观点。' },
  paper: { title: '模拟跟单', cat: '跟单', what: '按聪明钱信号记模拟单、跟踪假钱盈亏，不下真单、不碰私钥。先验证信号靠不靠谱，再考虑真钱。',
    how: '「👥跟单中心」版块点开始模拟；持仓和权益在持仓/模拟页查看；跑一段时间看复盘命中率。',
    params: '模拟权益和累计盈亏是假钱记账；样本太少时结论不可靠，至少跑几天、几十单再判断。',
    scene: '新手先模拟两周，确认自己看得懂信号、扛得住回撤，再谈下一步。',
    risk: '模拟没有真实滑点和情绪压力，实盘结果通常更差；模拟赚钱不等于实盘赚钱。' },
  auto: { title: '自动跟单', cat: '跟单', what: '按聪明钱信号自动开平仓的机器人，可选模拟/测试网/真实模式，带单笔上限、杠杆上限、持仓数、单日亏损熔断等风控。',
    how: '先在模拟模式跑通，再测试网，最后才考虑真实；开启前勾选风险确认。任何时候可一键全停。',
    params: '单笔最大金额=每单上限；最多同时持仓=分散上限；单日亏损熔断=当天亏到这个数自动停；止损%=单仓自动止损；信号门槛=只跟大额信号；胜率门槛=只跟胜率够高的地址。',
    scene: '适合没时间盯盘、但已用模拟验证过参数的人。',
    risk: '自动跟单可能快速亏损，不保证盈利；真实模式前务必模拟+测试网。API 只开交易、关提币。' },
  riskdash: { title: '风险仪表盘', cat: '风控', what: '一眼看清总敞口、有效杠杆、最近强平距离、单日盈亏与熔断状态、持仓分散度。',
    how: '「💹交易」版块风险仪表盘查看；强平距离变红或熔断触发时先减仓/全停，别加仓摊平。',
    params: '总敞口=所有仓位名义价值之和；有效杠杆=敞口÷权益，超过 3 倍就偏激进；熔断线=单日亏损上限。',
    scene: '举例：敞口是权益 5 倍、强平距离只剩 8%，应立即降杠杆或平一部分。',
    risk: '仪表盘是事后统计，极端行情跳空时来不及反应；风控要在开仓前定好。' },
  kill: { title: '一键全停', cat: '风控', what: '紧急按钮：同时停止模拟跟单、自动跟单和下单工具的监控/拆单/触发等运行中任务。',
    how: '顶部、「👥跟单中心」和「💹交易」版块都有；行情不对或参数填错时直接点。',
    params: '全停停的是「自动动作」，已有持仓不会被自动平掉——平仓请用持仓列表的一键全平或三键全平。',
    scene: '举例：发现自动跟单参数填错在乱开单，先全停，再逐个处理持仓。',
    risk: '全停后别忘了检查还有没有真实持仓裸奔，及时设止损或手动平仓。' },
  agent: { title: 'Amani 智能体', cat: '智能', what: '内置中文助手：基于实时行情、共识和大额成交回答问题，也能执行指令（切币、设提醒、关注地址、开多/开空/全平、打开拆单等），重要异动会主动推送。',
    how: '点顶部 Amani 或右下角按钮打开；直接打字提问或下指令；也可配置外部 AI 接口（密钥只存本机）。',
    params: '常驻分析间隔=多久自动扫一遍异动；保持常亮=屏幕不熄持续分析（耗电）。未配置外部接口时用内置规则引擎，不冒充云端大模型。',
    scene: '举例：问「聪明钱现在偏多还是偏空」，或下指令「BTC 涨到 120000 提醒我」。',
    risk: '回答是规则/统计合成，非投资建议；下单类指令会走三键的防误触确认，执行前看清回执。' },
  'price-alert': { title: '价格提醒', cat: '智能', what: '给当前币种设目标价，涨破或跌破时推送到提醒中心并弹提示，不用一直盯盘。',
    how: '设置抽屉或提醒中心填目标价添加；也可对 Amani 说「ETH 跌到 3000 提醒我」。触发后自动移除。',
    params: '高于现价=涨破提醒，低于现价=跌破提醒；可同时设多个币种多个价位。',
    scene: '举例：在支撑位下方设跌破提醒，破位第一时间知道，及时止损或观望。',
    risk: '提醒依赖页面/后台运行，关掉应用可能延迟；提醒不等于自动下单。' },
  drawings: { title: '画线工具', cat: '看盘', what: '在 K 线上画趋势线、水平线、矩形和斐波那契回撤，标出支撑压力和关键价位，按币种保存在本机。',
    how: '图表工具栏选工具后在图上点击放置；趋势线点两个点，水平线点一下；选中后 Delete 删除，垃圾桶清空。画好的趋势线/水平线可直接转成趋势线下单。',
    params: '斐波那契按两点之间比例画 0.382/0.5/0.618 等回撤位，常被当作回调支撑参考。',
    scene: '举例：连接两个低点画上升趋势线，价格回踩线附近就是观察买点。',
    risk: '画线主观，不同人画法不同；线位只是参考，不是保证反弹的位置。' },
  news: { title: '资金快讯', cat: '看盘', what: '由大额成交、共识转向、涨跌异动和情绪极端实时生成的中文快讯流，点任意一条跳到对应币种 K 线。',
    how: '点「🔔消息」版块的快讯子页签；利多/利空/提示用颜色区分。',
    params: '快讯基于公开数据规则生成；大额门槛可在实时成交处调整，影响快讯密度。',
    scene: '没时间盯盘时扫一遍快讯，知道刚才市场发生了什么大事。',
    risk: '快讯是事后播报，看到时价格往往已动；别追着快讯下单。' },
  trades: { title: '实时成交', cat: '看盘', what: '当前币种的逐笔成交带：时间、方向、价格、金额；大额成交会高亮。',
    how: '右侧底部滚动查看；调整大额门槛过滤小单，只看大钱动作。',
    params: '买=主动买入（吃卖单），卖=主动卖出（砸买单）；金额越大影响越大。',
    scene: '举例：连续多笔大额主动买入且价格上移，说明买盘强势。',
    risk: '单笔大额可能是对倒或对冲；要看连续性和价格是否跟随。' }
};
var HELP_CATS = ['新手必读', '看盘', '聪明钱', '下单工具', '跟单', '智能', '风控', '图表', '交易'];
if (window.CRV312 && CRV312.HELP_ENTRIES) {
  Object.keys(CRV312.HELP_ENTRIES).forEach(function (k) { HELP[k] = CRV312.HELP_ENTRIES[k]; });
}
HELP.latency = { title: '连接与延迟指示', cat: '看盘', what: '顶栏的圆点和毫秒数表示数据连接状态与延迟：数据模块提供 WebSocket 时显示 WS 状态与往返延迟；没有 WS 时显示最近一次行情接口的往返耗时。', how: '绿色=已连接，红色=断开重连中，延迟变黄（超过约 800ms）说明网络或接口变慢，此时看到的价格可能滞后，下单前先刷新确认。', params: '毫秒数越小越实时；状态栏底部也同步显示延迟与时钟。', scene: '举例：延迟突然从 200ms 涨到 2000ms，先别抢单，等恢复或刷新。', risk: '延迟只是参考，交易所撮合与公开接口本身还有延迟，不能当作下单成交保证。' };
HELP.layout = { title: '面板布局与主题', cat: '新手必读', what: '左侧自选栏、右侧栏的边缘都可以拖拽调整大小；右栏每个区和智能简报都能折叠；主题可切深色/浅色，密度可切紧凑/舒适。', how: '拖动面板之间的分隔线调整，双击分隔线恢复该面板默认大小；设置里有「恢复默认布局」。快捷键 D 切主题、[ ] 调右栏宽。', params: '布局自动保存在本机浏览器，刷新后恢复；换设备需重新调整。', scene: '举例：看四图时把左右栏收窄，K 线面积最大。', risk: '无资金风险；面板太窄时数字可能截断，拖宽即可。' };
HELP['signal-score'] = { title: '信号方向分仪表', cat: '智能', what: '币种头右侧的 -100 到 +100 信号方向分（与共识分、信号可信度是三套不同的分），把聪明钱共识、大额资金流、价格动量、资金费率、恐贪情绪按权重合成一个方向分。', how: '指针越靠右越偏多、越靠左越偏空；配合智能简报的因子拆解一起看，不要只看总分。', params: '+25 以上偏多、-25 以下偏空，中间为中性/弱信号；因子数据缺失时权重自动下调。', scene: '举例：信号方向分 +60 但风险分也高，说明方向一致但拥挤，仓位要小。', risk: '规则/统计合成，不预测涨跌、不保证命中，非投资建议。' };

HELP['ai-providers'] = { title: '外部 AI 服务商与模型列表', cat: '智能', what: '预置 DeepSeek、OpenAI、通义千问、Kimi、智谱、硅基流动等常用 OpenAI 兼容服务商，选了自动填 API 地址和默认模型名；填密钥后点「获取模型列表」直接下拉选模型。', how: '打开 Amani 智能体 → 外部 AI 接口配置 → 选服务商 → 填密钥 → 获取模型列表 → 选模型 → 保存到本机。', params: '密钥只存本机、保存后不回显明文，留空保存不改旧密钥；服务不支持列表时手动填模型名。', scene: '举例：选 DeepSeek 自动填 api.deepseek.com 和 deepseek-chat，填密钥获取列表选模型即可。', risk: '密钥不要发给任何人；外部 AI 按服务商计费，提问内容会发往你填的地址。' };
HELP['kline-opt'] = { title: 'K线优化版块 · 时机标注与提醒', cat: '图表', what: '独立版块集中管理K线周期、指标组合预设、图表高度、标注密度与提醒阈值；K线上在强度突破阈值的那根K线标注做多/做空时机（箭头+强度+时间），点开看触发条件、观察价位区、失效价位与历史走势回看；信号触发时横幅/声音/震动/系统通知提醒。', how: '点K线工具栏「K线优化」或顶部版块入口进入；监控提醒默认全行情扫描所有币种异动/信号，可选自选监控或单币监控（K线图点「监控此币」添加、列表可增删切换），另设强度阈值与冷却时间，点提醒直达该币K线。', params: '标注阈值越高信号越少越强；密度稀疏不糊图；冷却防重复提醒。设置自动保存。', scene: '举例：BTC 强度突破75时收到做多提醒，点开直接看标注点与失效价。', risk: '标注与提醒仅供参考、不承诺收益，默认模拟；提醒依赖App运行/后台保活。' };
HELP['chart-height'] = { title: 'K线高度调节与 AI 买卖提示', cat: '图表', what: 'K线高度可拖拽把手/滑杆调节、全屏横屏；K线上叠加 AI 买入·做多/卖出·做空强度标记，点标记看依据与失效条件，中性不标。', how: '拖 K线下方把手或工具栏滑杆调高，双击把手恢复最大；「AI买卖提示」开关控制标记显示；全屏按钮安卓自动横屏。', params: '高度与开关自动保存；标记按滚动动量+量能计算，与行情多空同口径。', scene: '举例：手机上把 K线拉满屏看标记，点「做多 78」看为什么。', risk: 'AI 提示仅供参考、不承诺收益，默认模拟。' };
HELP['exchange-connect'] = { title: '交易所自动连接', cat: '交易', what: '保存并解锁交易所 API 后自动连接、只读同步余额/持仓/挂单，断线自动重连；未配置时在自动跟单页一键引导填写。', how: '「👥跟单中心」版块顶部连接卡填交易所、Key、Secret、加密口令，保存并自动连接；重启后输一次口令解锁。', params: '密钥口令加密只存本机、不上传不回显；不要开启提现权限，Hyperliquid 只填 API wallet 私钥。', scene: '举例：解锁后自动显示余额持仓，下单前预检会先查连接与余额。', risk: '自动连接不等于自动下单；真实下单默认关闭需手动二次确认，未实盘验证，先模拟再测试网。' };
HELP['auto-sim'] = { title: '自动模拟下单与胜率反馈', cat: '交易', what: '按 AI 多空强度自动模拟开平仓，记录每笔盈亏与胜率、分组统计和资金曲线，可一键反馈给 Amani 优化参数。', how: '「👥跟单中心」版块顶部设阈值/金额/杠杆/止损止盈后开启；信号消失、反向或触发止损止盈自动模拟平仓；点「一键反馈给 Amani」分享日志胜率。', params: '纯模拟绝不连真实资金，默认关，与真实下单开关完全隔离；止损/止盈为保证金口径（价格变动%×杠杆），与自动跟单止损的价格口径不同；强度阈值 50~99、最多持仓 1~20，超限钳制并提示。', scene: '举例：阈值 70 跑几天，把胜率反馈发给 Amani 调阈值出下一版。', risk: '打开软件自动执行（手动关过才停）。v3.27 保护：做空阈值+6（有效82）/确认240秒、同币每日1次、拉黑/连亏暂停已退役（v3.32，不靠躲避美化胜率）、强度分层仓位（<80半仓/80-84七成半/85+全仓）、流动性/振幅/费率拥挤过滤、浮盈5%保本止损、信号转弱早退、止损每2秒检查按止损价封顶结算（模拟口径）。亏损全计入不美化，自动模拟不等于真实收益，过去胜率不保证未来。' };
HELP['order-errors'] = { title: '下单报错与预检', cat: '交易', what: '下单前预检连接、精度、最小金额、余额与风控上限，提前拦住；交易所报错翻译成中文人话+解决办法，原始错误码保留。', how: '报错时按提示改金额/杠杆/权限；原始错误可复制进 Bug 总结一键分享排查。', params: 'Binance 自动校时、识别双向持仓；Hyperliquid 按数量精度取整并设杠杆。', scene: '举例：金额太小会直接提示最少多少，不等交易所拒单。', risk: '真实下单未实盘验证，默认模拟，先测试网逐单核对。' };
HELP['bug-summary'] = { title: 'AI 自动分析 · Bug 总结', cat: '智能', what: '自动收集 JS 异常、未处理 Promise、接口失败/超时、连接断开重连、渲染卡顿和你手动标记的问题，去重计数、按严重/重要/一般分级、按模块归类，本地规则引擎生成一句话结论、可能原因、建议修复顺序和临时绕过办法。顶栏健康指示（正常/有警告/有严重错误）点开直达这里。', how: '「🤖AI分析」版块 → Bug 总结查看；点「一键分享给 Amani」选 Muse/微信发出去，Amani 收到后优化下一版本。复制/导出文件是备用。App 不能在后台直接联系 Amani 或自动打包，需要你点一次发送。', params: '日志只存本机、去重后最多 200 类；导出前自动脱敏，不含 API 密钥、私钥、账号和完整地址。未配置外部 AI 时本地分析不联网；已配置时可主动点润色，只发脱敏总结。', scene: '举例：行情一直不刷新，先看健康状态和问题清单，临时绕过办法能帮你恢复；再一键分享给 Amani 下一版修掉。', risk: '本地规则总结是归类和经验判断，不保证定位到唯一根因；清空日志后历史问题不再保留，导出后再清。' };
HELP['crypto-optimize'] = { title: 'AI 自动分析 · 加密货币优化总结', cat: '智能', what: '基于 App 内真实数据自动总结：市场状态、信号因子、聪明钱共识/分歧、资金流、清算分布、异常异动、强弱币种排行和模拟盘胜率/盈亏/回撤，并给出参数优化建议（提醒阈值、模拟单笔金额、止损、杠杆、过滤门槛）及依据。数据不足会明确说缺什么，不编造。', how: '「🤖AI分析」版块 → 优化总结，打开自动生成、可手动重新生成；点「一键分享给 Amani」发出去优化下一版，复制/导出备用。参数建议点「应用」并确认后，只改模拟盘或提醒阈值，真实交易参数绝不自动改。', params: '强弱排行口径是 24h 涨跌+成交额；模拟样本太少时建议会偏保守。改完参数先观察新样本，不要一次全改。', scene: '举例：模拟胜率低、回撤大，总结会建议提高胜率/金额门槛、收紧止损并说明依据，你确认后应用到模拟盘继续验证。', risk: '仅供分析参考，不承诺收益；模拟表现不等于实盘。默认模拟，不要靠交易还债，真实下单未实盘验证、先测试网。' };
var HELP_STEPS = [
  '<b>看行情</b>：左侧选币种，先读智能简报和一句话解读，知道市场状态和方向。',
  '<b>看聪明钱</b>：看共识分偏多还是偏空，再瞄一眼巨鲸标记和大额成交是否同向。',
  '<b>模拟跟单</b>：在「👥跟单中心」开模拟跟单或在「💹交易」下单工具用模拟模式练手，先不碰真钱。',
  '<b>设提醒</b>：给关键价位设价格提醒，重要异动会自动进提醒中心。',
  '<b>守风控</b>：定好单笔金额、杠杆和止损，看风险仪表盘；不对劲就一键全停。'
];
function helpBtn(key) { return '<button class="help-q" data-help="' + key + '" title="详细解释" aria-label="详细解释">?</button>'; }
function helpDetailHTML(h) {
  return '<h4>这是什么</h4><p>' + esc(h.what) + '</p><h4>怎么用</h4><p>' + esc(h.how) + '</p>' +
    '<h4>参数什么意思</h4><p>' + esc(h.params) + '</p><h4>适合什么场景</h4><p>' + esc(h.scene) + '</p>' +
    '<h4>风险是什么</h4><p class="risk-tx">' + esc(h.risk) + '</p>';
}
function renderHelpList(filter, openKey) {
  var q = String(filter || '').trim();
  var html = '<div class="help-steps"><h3>新手快速上手（5 步）</h3><ol>' +
    HELP_STEPS.map(function (s) { return '<li>' + s + '</li>'; }).join('') + '</ol></div>';
  var any = false;
  HELP_CATS.forEach(function (cat) {
    var keys = Object.keys(HELP).filter(function (k) {
      var h = HELP[k];
      if (cat === '新手必读') { if (['brief', 'consensus', 'paper', 'price-alert', 'riskdash'].indexOf(k) < 0) return false; }
      else if (h.cat !== cat) return false;
      if (!q) return true;
      return (h.title + h.what + h.how + h.params + h.scene).toLowerCase().indexOf(q.toLowerCase()) >= 0;
    });
    if (!keys.length) return;
    any = true;
    html += '<div class="help-cat">' + cat + '</div>' + keys.map(function (k) {
      return '<div class="help-item' + (k === openKey ? ' open' : '') + '" data-help-item="' + k + '">' +
        '<button data-help-toggle="' + k + '">' + esc(HELP[k].title) + '<span class="chev2">›</span></button>' +
        '<div class="help-detail">' + helpDetailHTML(HELP[k]) + '</div></div>';
    }).join('');
  });
  if (!any) html += '<div class="help-none">没有匹配「' + esc(q) + '」的功能，换个关键词试试，如：杠杆、共识、拆单、提醒。</div>';
  $('helpBody').innerHTML = html;
  $$('#helpBody [data-help-toggle]').forEach(function (b) { b.onclick = function () {
    b.parentNode.classList.toggle('open'); }; });
  if (openKey) { var el = document.querySelector('[data-help-item="' + openKey + '"]');
    if (el) setTimeout(function () { el.scrollIntoView({ block: 'start' }); }, 60); }
}
function openHelp(key) {
  var m = $('helpModal');
  if (!m) {
    m = document.createElement('div'); m.id = 'helpModal';
    m.innerHTML = '<div class="help-sheet" role="dialog" aria-label="功能百科">' +
      '<div class="drawer-head"><h2>功能百科 · 新手引导</h2>' +
      '<button class="icon-btn" id="btnHelpModalClose" aria-label="关闭"><svg class="ic"><use href="#i-x"/></svg></button></div>' +
      '<div class="help-search"><input id="helpSearch" type="search" enterkeyhint="search" autocorrect="off" placeholder="搜索功能或关键词，如：拆单 / 杠杆 / 共识 / 爆仓" autocomplete="off"></div>' +
      '<div class="help-body" id="helpBody"></div></div>';
    document.body.appendChild(m);
    onEl('btnHelpModalClose', closeHelp);
    m.addEventListener('click', function (e) { if (e.target === m) closeHelp(); });
    bindImeSafe($('helpSearch'), { onInput: function (v) { renderHelpList(v, null); } });
  }
  m.classList.add('open');
  var s = $('helpSearch'); if (s) s.value = '';
  renderHelpList('', key || null);
}
function closeHelp() { var m = $('helpModal'); if (m) m.classList.remove('open'); }
function injectHelpButtons() {
  var map = [
    ['.consensus-sec .r-head h2', 'consensus'], ['.inst-sec .r-head h2', 'cvd'],
    ['.anomaly-sec .r-head h2', 'flow'], ['.tape-sec .r-head h2', 'trades'],
    ['#briefCard h2', 'brief'], ['#smartView .view-title', 'leaderboard'],
    ['#newsView .view-title', 'news'], ['#profileDrawer .drawer-head h2', 'profile'],
    ['#agentDrawer .drawer-head h2', 'agent']
  ];
  map.forEach(function (pair) {
    var el = document.querySelector(pair[0]);
    if (el && !el.querySelector('[data-help]')) el.insertAdjacentHTML('beforeend', helpBtn(pair[1]));
  });
  var book = document.querySelector('.book-sec .r-head');
  if (book && !book.querySelector('[data-help]')) book.insertAdjacentHTML('beforeend', helpBtn('orderbook'));
  var sig = document.querySelector('.interpret .score-cards');
  if (sig && !document.querySelector('.interpret [data-help]')) sig.insertAdjacentHTML('afterend', helpBtn('signal'));
  var draw = $('drawTools');
  if (draw && !draw.parentNode.querySelector('[data-help="drawings"]'))
    draw.insertAdjacentHTML('afterend', helpBtn('drawings'));
  var marker = document.querySelector('label.bar-label');
  if (marker && !marker.querySelector('[data-help]')) marker.insertAdjacentHTML('beforeend', helpBtn('whale'));
  var fund = $('topFunding');
  if (fund && fund.parentNode && !fund.parentNode.querySelector('[data-help]'))
    fund.parentNode.insertAdjacentHTML('beforeend', helpBtn('funding'));
  var alertRow = $('alertPrice');
  if (alertRow) { var row = alertRow.closest('.set-row');
    if (row && !row.querySelector('[data-help]')) row.querySelector('span').insertAdjacentHTML('beforeend', helpBtn('price-alert')); }
}
function helpInit() {
  document.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('[data-help]') : null;
    if (b) { e.preventDefault(); e.stopPropagation(); openHelp(b.dataset.help); }
  });
  var top = $('btnHelpTop'); if (top) top.onclick = function () { openHelp(null); };
  injectHelpButtons();
}

/* ═══ v2.1 下单工具 UI（引擎 window.OrderTools，契约见任务；加载失败降级不崩） ═══
   枚举约定（UI 发出）：side='long'|'short'；quick action='long'|'short'|'closeAll'；
   trend type='trend'|'hline'，trigger='touch'|'break_up'|'break_down'；
   mode 按引擎初始值推断配对（paper<->live，sim/simulation/demo<->real）。 */
var otUI = load('chainradar.orderui.v21', {});
var otCfg = {
  nl: Object.assign({ marginUsd: 50, leverage: 3, side: 'long', limitPrice: 0, maxDeviationPct: 20, maxSlippagePct: 3 }, otUI.nl || {}),
  trend: Object.assign({ side: 'long', marginUsd: 50, leverage: 3, trigger: 'touch', stopLossPct: 5, takeProfitPct: 10, p1Price: '', p2Price: '', gapHours: 4, manualType: 'trend' }, otUI.trend || {}),
  quick: Object.assign({ amounts: [10, 50, 100], selected: 50, leverage: 3, confirm: true, keys: { long: 'q', short: 'w', closeAll: 'e' } }, otUI.quick || {}),
  split: Object.assign({ side: 'long', totalUsd: 500, parts: 10, intervalSec: 30, strategy: 'equal', leverage: 3, maxDeviationPct: 5 }, otUI.split || {})
};
if (!otCfg.quick.keys) otCfg.quick.keys = { long: 'q', short: 'w', closeAll: 'e' };
var otBuilt = false, otPoll = null, otArmed = null, otArmTimer = null, otModePair = null, otLastEventAt = 0;
function otSave() { save('chainradar.orderui.v21', otCfg); }
function otEngine() { return window.OrderTools || null; }
function otState() { var e = otEngine(); if (!e || !e.getState) return null;
  try { return e.getState() || {}; } catch (err) { return null; } }
function otIsReal(mode) { return /real|live/i.test(String(mode || '')); }
function otModeNames() {
  if (otModePair) return otModePair;
  var st = otState(), m = String((st && st.mode) || '');
  if (/paper/i.test(m)) otModePair = { sim: 'paper', real: 'live' };
  else if (/sim|demo/i.test(m)) otModePair = { sim: m, real: 'real' };
  else if (/real/i.test(m)) otModePair = { sim: 'sim', real: m };
  else if (/live/i.test(m)) otModePair = { sim: 'paper', real: m };
  else otModePair = { sim: 'sim', real: 'real' };
  return otModePair;
}
function otPriceOf(sym) { var t = state.tickers[String(sym || state.symbol).toUpperCase()];
  return t && t.price != null ? t.price : null; }
function otResultMsg(r, fallback) {
  if (r == null) return fallback;
  if (typeof r === 'string') return r;
  var m = pick(r, ['message', 'msg', 'text', 'error', 'reason']);
  if (m) return String(m);
  if (r.ok === false || r.success === false) return '引擎拒绝执行（无具体原因）';
  return fallback;
}
function otFailed(r) { return r && typeof r === 'object' && (r.ok === false || r.success === false || r.error); }
async function otCall(label, fn) {
  var e = otEngine();
  if (!e) { toast('下单引擎未加载（ordertools.js 缺失或加载失败），功能暂不可用'); return null; }
  try { var r = await fn(e); return r === undefined ? { ok: true } : r; }
  catch (err) { toast(label + '失败：' + (err && err.message ? err.message : err)); return null; }
}
function otEvent(ev, data) {
  var type = typeof ev === 'string' ? ev : String(pick(ev, ['type', 'kind']) || '');
  var d = (data && typeof data === 'object') ? data : (ev && typeof ev === 'object' ? ev : {});
  var text = String(pick(d, ['text', 'message', 'msg', 'reason']) || '');
  var sym = String(pick(d, ['coin', 'symbol']) || (d.position && d.position.coin) || state.symbol).toUpperCase();
  if (!text) {
    var CN = { 'order-open': '已开仓', 'order-close': '已平仓', 'order-reject': '下单被拒绝',
      'new-listing-detected': '发现新币', 'new-listing-trigger': '抢新触发', 'new-listing-reject': '抢新被拒绝',
      'trend-trigger': '趋势线触发', 'mode-change': '模式已切换', 'kill-all': '已一键全停',
      'split-done': '拆单完成', 'split-leg': '拆单成交一笔' };
    text = (CN[type] || type || '下单工具事件') + (sym ? ' ' + sym : '');
  }
  var important = /reject|trigger|detected|order-open|order-close|kill|halt|liquidat|mode-change|split-done/i.test(type);
  if (important) toast('[下单工具] ' + text);
  if (/reject|trigger|detected|kill|halt|liquidat/i.test(type)) pushAlert('[下单工具] ' + text, sym);
  otRefreshDynamic();
}
function otInit() {
  var e = otEngine();
  if (!e) return;
  try {
    if (e.init) e.init({
      getPrice: function (sym) { return otPriceOf(sym); },
      getSymbol: function () { return state.symbol; },
      onEvent: otEvent,
      toast: toast
    });
  } catch (err) { /* 引擎初始化失败不拖垮终端 */ }
  /* UI 配置为准并推给引擎（防误触默认开，不被引擎默认值覆盖）；
     仅当本地从未保存过抢新参数时，才用引擎已有抢新配置回填。 */
  try {
    if (!otUI.nl) {
      var st = otState() || {};
      var nlCfg = (st.newListing && st.newListing.config) || null;
      if (nlCfg) { Object.assign(otCfg.nl, nlCfg);
        if (otCfg.nl.limitPrice == null) otCfg.nl.limitPrice = 0; }
    }
  } catch (err) {}
  otPushQuickConfig(); otPushNlConfig(false);
}
function otPushPrices() {
  var prices = currentPriceMap();
  copyPushPrices(prices); /* 同步喂 CopyTrade.updatePrices（1 秒节流合并，止损/熔断监控） */
  var e = otEngine(); if (!e || !e.updatePrices) return;
  try { e.updatePrices(prices); } catch (err) {}
}
function otKill() {
  var e = otEngine(); if (!e || !e.killAll) return;
  try { var r = e.killAll(); if (r && r.catch) r.catch(function () {}); } catch (err) {}
  otRefreshDynamic();
}
function otPushQuickConfig() {
  var e = otEngine(); if (!e || !e.quick || !e.quick.configure) return;
  try { e.quick.configure({ amounts: otCfg.quick.amounts.slice(), amount: otCfg.quick.selected,
    selectedAmount: otCfg.quick.selected, leverage: otCfg.quick.leverage,
    confirm: otCfg.quick.confirm, keys: Object.assign({}, otCfg.quick.keys) }); } catch (err) {}
}
function otPushNlConfig(withSwitches) {
  var e = otEngine(); if (!e || !e.newListing || !e.newListing.configure) return;
  var cfg = Object.assign({}, otCfg.nl);
  if (withSwitches && $('otNlMonitor')) {
    cfg.enabled = $('otNlMonitor').checked;
    cfg.autoTrigger = $('otNlAuto').checked;
  }
  try { e.newListing.configure(cfg); } catch (err) {}
}
function otSideSelect(id, val) {
  return '<select id="' + id + '"><option value="long"' + (val === 'long' ? ' selected' : '') + '>做多</option>' +
    '<option value="short"' + (val === 'short' ? ' selected' : '') + '>做空</option></select>';
}
function otField(label, inner, wide) {
  return '<div' + (wide ? ' class="wide"' : '') + '><label>' + label + '</label>' + inner + '</div>';
}
function otNumInput(id, val, step) {
  return '<input id="' + id + '" type="number" step="' + (step || 'any') + '" value="' + (val == null ? '' : val) + '">';
}
var OT_STRAT_NOTE = {
  equal: '等额：每笔金额相同，最简单，适合匀速建仓。',
  random: '随机：每笔金额与间隔随机，不容易被看出下单规律。',
  twap: 'TWAP：总时间内均匀分批，追求接近时间加权平均价。',
  iceberg: '冰山：先下小部分，成交后再补下一部分，只露一角、隐藏总意图。'
};
function otRender() {
  var el = $('bp-order'); if (!el) return;
  if (otBuilt) { otRefreshDynamic(); return; }
  otBuilt = true;
  var nl = otCfg.nl, tr = otCfg.trend, qk = otCfg.quick, sp = otCfg.split;
  el.innerHTML = '<div class="ot-wrap">' +
  (!otEngine() ? '<div class="ot-down"><b>下单引擎未加载。</b>js/ordertools.js 缺失或加载失败，下方为功能预览，按钮会提示不可用；引擎就绪后刷新页面即可。行情、画线等其他功能不受影响。</div>' : '') +
  /* ── 顶部：模式 / 持仓 / 日志 ── */
  '<div class="ot-top">' +
    '<div class="ot-card"><h3>交易模式' + helpBtn('order-mode') + '<span class="tag" id="otModeTag">模拟</span></h3>' +
      '<p class="ot-sub">默认模拟（假钱记账）。真实下单<b>未实盘验证</b>，请先模拟、再测试网、最后小额真实。当前币种 <b class="num" id="otCurSym">' + esc(state.symbol) + '</b> 现价 <b class="num" id="otCurPrice">--</b></p>' +
      '<div class="ot-mode"><button id="otModeSim">模拟模式</button><button id="otModeReal">真实模式</button></div>' +
      '<div class="ot-realbox" id="otRealBox" hidden>' +
        '<label class="check-line" style="margin:0"><input type="checkbox" id="otRealAck"><span>我已理解：真实模式会下真单、可能快速亏损、盈亏自担；API 只开交易权限、关闭提币权限。</span></label>' +
        '<input type="text" id="otRealText" placeholder="输入确认词（不在界面显示，见使用说明）" autocomplete="off">' +
        '<div class="ot-row"><button class="btn danger sm" id="otRealGo">确认切换到真实模式</button>' +
        '<button class="btn ghost sm" id="otRealCancel">取消</button></div></div></div>' +
    '<div class="ot-card"><h3>下单工具持仓<span class="tag" id="otPosCnt">0</span></h3>' +
      '<div class="ot-list" id="otPositions" style="margin-top:0"></div>' +
      '<div class="ot-row"><button class="btn danger sm" id="otCloseAll">一键全平（本引擎）</button>' +
      '<button class="btn ghost sm" id="otRefreshBtn">刷新状态</button></div></div>' +
    '<div class="ot-card"><h3>执行日志<span class="tag">尾部</span></h3>' +
      '<div class="ot-logs" id="otLogs">暂无日志</div>' +
      '<div class="ot-row"><button class="btn ghost sm" id="otExportJson">导出 JSON</button>' +
      '<button class="btn ghost sm" id="otExportCsv">导出 CSV</button></div></div>' +
  '</div>' +
  /* ── 四宫格 ── */
  '<div class="ot-grid">' +
  /* 抢新开盘 */
  '<div class="ot-card"><h3><svg class="ic"><use href="#i-bolt"/></svg>抢新开盘' + helpBtn('listing') + '<span class="tag" id="otNlTag">监控关</span></h3>' +
    '<p class="ot-sub">监控新上线永续币种，第一时间提醒或按预设自动开仓。新币波动大，先模拟。</p>' +
    '<div class="ot-row" style="margin:0 0 10px"><label class="ot-switch"><input type="checkbox" id="otNlMonitor">监控开关</label>' +
    '<label class="ot-switch"><input type="checkbox" id="otNlAuto">自动触发</label>' +
    '<button class="btn sm" id="otNlCheck">立即检查</button></div>' +
    '<div class="ot-kv">' +
      otField('金额（保证金 USD）', otNumInput('otNlMargin', nl.marginUsd)) +
      otField('杠杆（倍）', otNumInput('otNlLev', nl.leverage, '1')) +
      otField('方向', otSideSelect('otNlSide', nl.side)) +
      otField('限价保护（0=不限）', otNumInput('otNlLimit', nl.limitPrice)) +
      otField('最大偏离 %', otNumInput('otNlDev', nl.maxDeviationPct)) +
      otField('滑点上限 %', otNumInput('otNlSlip', nl.maxSlippagePct)) +
    '</div>' +
    '<div class="ot-stat" id="otNlStat"><span>基线币数 <b>--</b></span><span>上次检查 <b>--</b></span><span>数据源 <b>--</b></span></div>' +
    '<div class="ot-list" id="otNlEvents"></div>' +
    '<div class="ot-row"><input id="otNlCoin" type="text" placeholder="手动输入币种抢单，如 XYZ" style="flex:1;min-width:140px;text-transform:uppercase" autocomplete="off">' +
    '<button class="btn sm" id="otNlManual">一键抢单</button></div></div>' +
  /* 趋势线下单 */
  '<div class="ot-card"><h3><svg class="ic"><use href="#i-line"/></svg>趋势线下单' + helpBtn('trend') + '<span class="tag" id="otTrendTag">0 条</span></h3>' +
    '<p class="ot-sub">先在 K 线用画线工具画趋势线/水平线，再点下方按钮把<b>当前币种最新一条画线</b>变成触发单；也可手动填两点价格。</p>' +
    '<div class="ot-kv">' +
      otField('方向', otSideSelect('otTrSide', tr.side)) +
      otField('触发方式', '<select id="otTrTrigger">' +
        '<option value="touch"' + (tr.trigger === 'touch' ? ' selected' : '') + '>触线（碰到线就开）</option>' +
        '<option value="break_up"' + (tr.trigger === 'break_up' ? ' selected' : '') + '>上破（涨穿线才开）</option>' +
        '<option value="break_down"' + (tr.trigger === 'break_down' ? ' selected' : '') + '>下破（跌穿线才开）</option></select>') +
      otField('金额（保证金 USD）', otNumInput('otTrMargin', tr.marginUsd)) +
      otField('杠杆（倍）', otNumInput('otTrLev', tr.leverage, '1')) +
      otField('止损 %（0=不设）', otNumInput('otTrSl', tr.stopLossPct)) +
      otField('止盈 %（0=不设）', otNumInput('otTrTp', tr.takeProfitPct)) +
      otField('手动点1价格', otNumInput('otTrP1', tr.p1Price)) +
      otField('手动点2价格', otNumInput('otTrP2', tr.p2Price)) +
      otField('两点间隔（小时）', otNumInput('otTrGap', tr.gapHours)) +
      otField('手动类型', '<select id="otTrType"><option value="trend"' + (tr.manualType === 'trend' ? ' selected' : '') + '>趋势线</option>' +
        '<option value="hline"' + (tr.manualType === 'hline' ? ' selected' : '') + '>水平线</option></select>') +
    '</div>' +
    '<div class="ot-row"><button class="btn sm" id="otTrFromDraw">用当前币种最新画线创建触发单</button>' +
    '<button class="btn ghost sm" id="otTrManual">按手动两点创建</button></div>' +
    '<div class="ot-list" id="otTrendList"></div>' +
    '<div class="ot-list" id="otTrendHistory" style="max-height:130px"></div></div>' +
  /* 三键下单 */
  '<div class="ot-card"><h3><svg class="ic"><use href="#i-bolt"/></svg>三键下单' + helpBtn('quick') + '<span class="tag" id="otQuickTag">防误触开</span></h3>' +
    '<p class="ot-sub">当前币种 <b class="num ot-sym">' + esc(state.symbol) + '</b>，一按即按选定金额/杠杆下单。快捷键仅在本下单页签生效（打字时、其他页签不触发，防误触）。</p>' +
    '<label style="color:var(--muted);font-size:12px">金额档位（保证金 USD，点选）</label>' +
    '<div class="ot-amounts" id="otAmounts" style="margin:6px 0 9px"></div>' +
    '<div class="ot-kv">' +
      otField('编辑档位（逗号分隔）', '<input id="otAmountsEdit" type="text" value="' + esc(qk.amounts.join(',')) + '" autocomplete="off">', true) +
      otField('杠杆（倍）', otNumInput('otQkLev', qk.leverage, '1')) +
      '<div><label>防误触</label><label class="ot-switch"><input type="checkbox" id="otQkConfirm"' + (qk.confirm ? ' checked' : '') + '>二次确认</label></div>' +
    '</div>' +
    '<div class="ot-big3">' +
      '<button class="ot-big long" id="otBtnLong">开多<small id="otKeyLongHint">快捷键 Q</small></button>' +
      '<button class="ot-big short" id="otBtnShort">开空<small id="otKeyShortHint">快捷键 W</small></button>' +
      '<button class="ot-big close" id="otBtnClose">一键全平<small id="otKeyCloseHint">快捷键 E</small></button>' +
    '</div>' +
    '<div class="ot-keys">' +
      '<div><label>开多键</label><input id="otKeyLong" maxlength="1" value="' + esc(qk.keys.long) + '" autocomplete="off"></div>' +
      '<div><label>开空键</label><input id="otKeyShort" maxlength="1" value="' + esc(qk.keys.short) + '" autocomplete="off"></div>' +
      '<div><label>全平键</label><input id="otKeyClose" maxlength="1" value="' + esc(qk.keys.closeAll) + '" autocomplete="off"></div>' +
    '</div></div>' +
  /* 智能拆单 */
  '<div class="ot-card"><h3><svg class="ic"><use href="#i-split"/></svg>智能拆单' + helpBtn('split') + '<span class="tag" id="otSplitTag">未运行</span></h3>' +
    '<p class="ot-sub">当前币种 <b class="num ot-sym">' + esc(state.symbol) + '</b>，大单拆小单分批下，平滑成本、减少冲击。</p>' +
    '<div class="ot-kv">' +
      otField('总额（保证金 USD）', otNumInput('otSpTotal', sp.totalUsd)) +
      otField('份数', otNumInput('otSpParts', sp.parts, '1')) +
      otField('间隔（秒）', otNumInput('otSpInterval', sp.intervalSec, '1')) +
      otField('策略', '<select id="otSpStrategy">' +
        [['equal', '等额'], ['random', '随机'], ['twap', 'TWAP'], ['iceberg', '冰山']].map(function (o) {
          return '<option value="' + o[0] + '"' + (sp.strategy === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>') +
      otField('方向', otSideSelect('otSpSide', sp.side)) +
      otField('杠杆（倍）', otNumInput('otSpLev', sp.leverage, '1')) +
      otField('价格偏离保护 %', otNumInput('otSpDev', sp.maxDeviationPct)) +
    '</div>' +
    '<div class="ot-strat-note" id="otSpNote">' + esc(OT_STRAT_NOTE[sp.strategy] || '') + '</div>' +
    '<div class="ot-row"><button class="btn sm" id="otSpStart">开始拆单</button></div>' +
    '<div id="otSplitJobs"></div></div>' +
  '</div></div>';
  otBind();
  otRenderAmounts();
  otRefreshDynamic();
}

function otArr(v) { return Array.isArray(v) ? v : []; }
function otSideCN(s) { return /short|sell|空/i.test(String(s || '')) ? '做空' : '做多'; }
function otSideCls(s) { return /short|sell|空/i.test(String(s || '')) ? 'down' : 'up'; }
function otRefreshDynamic() {
  if (!otBuilt) return;
  var st = otState() || {};
  var real = otIsReal(st.mode) || st.realArmed === true;
  var tag = $('otModeTag');
  if (tag) { tag.textContent = !otEngine() ? '引擎未加载' : real ? '真实模式' : '模拟模式';
    tag.className = 'tag ' + (real ? 'danger' : 'on'); }
  if ($('otModeSim')) $('otModeSim').className = real ? '' : 'on-sim';
  if ($('otModeReal')) $('otModeReal').className = real ? 'on-real' : '';
  if ($('otCurSym')) $('otCurSym').textContent = state.symbol;
  if ($('otCurPrice')) $('otCurPrice').textContent = fmtPrice(otPriceOf());
  $$('#bp-order .ot-sym').forEach(function (e) { e.textContent = state.symbol; });
  /* 持仓 */
  var pos = otArr(st.positions);
  if ($('otPosCnt')) $('otPosCnt').textContent = pos.length + ' 个';
  if ($('otPositions')) $('otPositions').innerHTML = pos.length ? pos.map(function (p) {
    var sym = String(pick(p, ['coin', 'symbol']) || '--').toUpperCase();
    var pnl = num(pick(p, ['unrealizedPnl', 'uPnl', 'pnl', 'profit']));
    var lev = num(pick(p, ['leverage', 'lev']));
    return '<div class="ot-item"><b>' + esc(sym) + '</b><span class="' + otSideCls(p.side) + '">' + otSideCN(p.side) + '</span>' +
      '<span class="num">' + fmtUsd(num(pick(p, ['marginUsd', 'notional', 'sizeUsd', 'amountUsd', 'value']))) + (lev ? ' · ' + lev + 'x' : '') + '</span>' +
      '<span class="num muted">开 ' + fmtPrice(num(pick(p, ['entryPrice', 'entry', 'openPrice', 'price']))) + '</span>' +
      '<span class="num ' + cls(pnl) + '">' + fmtUsd(pnl) + '</span>' +
      '<button class="mini-btn" data-ot-close="' + esc(pick(p, ['id', 'positionId']) == null ? '' : pick(p, ['id', 'positionId'])) +
      '" style="margin-left:auto">平仓</button></div>';
  }).join('') : '<div class="ot-empty">暂无持仓（' + (real ? '真实' : '模拟') + '模式）</div>';
  $$('#otPositions [data-ot-close]').forEach(function (b) { b.onclick = async function () {
    if (!window.confirm('确认平仓该持仓？平仓后按现价结算（真实模式请到交易所核对）。')) return;
    var r = await otCall('平仓', function (e) { return e.closePosition(b.dataset.otClose, { confirm: true, confirmed: true }); });
    if (r && (r.needConfirm || r.needsConfirmation)) {
      if (!window.confirm('引擎要求再次确认平仓？')) return;
      r = await otCall('平仓', function (e) { return e.closePosition(b.dataset.otClose, { confirm: true, confirmed: true }); });
    }
    if (r) toast(otResultMsg(r, '已提交平仓')); otRefreshDynamic(); }; });
  /* 日志尾部 */
  var logs = otArr(st.logs);
  var e = otEngine();
  if (!logs.length && e && e.getLogs) { try { logs = otArr(e.getLogs(30)); } catch (err) {} }
  if ($('otLogs')) $('otLogs').innerHTML = logs.length ? logs.slice(0, 30).map(function (l) {
    var o = typeof l === 'string' ? { text: l } : l;
    var t = num(pick(o, ['time', 'timestamp', 't', 'ts']));
    return '<div><span class="lt">' + (t ? timeStr(t < 1e12 ? t * 1000 : t) : '--:--:--') + '</span> ' +
      esc(pick(o, ['text', 'message', 'msg']) || JSON.stringify(o)) + '</div>';
  }).join('') : '暂无日志';
  /* 抢新状态与事件 */
  var nl = st.newListing || {};
  var nlCfg = nl.config || {};
  var monitoring = !!(nl.monitoring || nl.running || nlCfg.enabled);
  if ($('otNlTag')) { $('otNlTag').textContent = monitoring ? '监控中' : '监控关';
    $('otNlTag').className = 'tag ' + (monitoring ? 'on' : 'off'); }
  if ($('otNlMonitor') && document.activeElement !== $('otNlMonitor')) $('otNlMonitor').checked = monitoring;
  if ($('otNlAuto') && document.activeElement !== $('otNlAuto'))
    $('otNlAuto').checked = !!(nl.autoTrigger || nlCfg.autoTrigger);
  var baseline = pick(nl, ['baselineCount', 'knownCount', 'coinCount', 'universeSize']);
  if (baseline == null && Array.isArray(nl.known)) baseline = nl.known.length;
  var lastCheck = num(pick(nl, ['lastCheckAt', 'lastCheckedAt', 'lastCheck', 'checkedAt']));
  var source = pick(nl, ['source', 'dataSource', 'provider']) ||
    (nl.baselineBySource ? 'Hyperliquid + Binance' : null);
  if ($('otNlStat')) $('otNlStat').innerHTML =
    '<span>基线币数 <b>' + (baseline == null ? '--' : baseline) + '</b></span>' +
    '<span>上次检查 <b>' + (lastCheck ? timeStr(lastCheck < 1e12 ? lastCheck * 1000 : lastCheck) : '--') + '</b></span>' +
    '<span>数据源 <b>' + esc(source || '--') + '</b></span>';
  var events = otArr(pick(nl, ['events', 'newCoins', 'detected', 'listings', 'found']));
  if ($('otNlEvents')) $('otNlEvents').innerHTML = events.length ? events.slice(0, 20).map(function (ev) {
    var coin = String(pick(ev, ['coin', 'symbol', 'name']) || ev).toUpperCase();
    var price = num(pick(ev, ['price', 'markPx', 'midPx']));
    var t = num(pick(ev, ['time', 'timestamp', 'detectedAt']));
    return '<div class="ot-item"><b>' + esc(coin) + '</b><span class="tag on">新币</span>' +
      '<span class="num">' + fmtPrice(price) + '</span>' +
      (t ? '<span class="muted num">' + dateTimeStr(t < 1e12 ? t * 1000 : t) + '</span>' : '') +
      '<button class="mini-btn" data-ot-grab="' + esc(coin) + '" data-ot-grab-price="' + (price == null ? '' : price) +
      '" style="margin-left:auto">一键抢单</button></div>';
  }).join('') : '<div class="ot-empty">暂无新币事件，开启监控后新上线币种会出现在这里</div>';
  $$('#otNlEvents [data-ot-grab]').forEach(function (b) { b.onclick = function () {
    otGrab(b.dataset.otGrab, num(b.dataset.otGrabPrice)); }; });
  /* 趋势触发单 */
  var orders = otArr(st.trendOrders);
  if (!orders.length && e && e.trend && e.trend.list) { try { orders = otArr(e.trend.list()); } catch (err) {} }
  if ($('otTrendTag')) $('otTrendTag').textContent = orders.length + ' 条';
  if ($('otTrendList')) $('otTrendList').innerHTML = orders.length ? orders.map(function (o) {
    var coin = String(pick(o, ['coin', 'symbol']) || '--').toUpperCase();
    var line = num(pick(o, ['linePrice', 'triggerPrice', 'currentLinePrice']));
    if (line == null && o.p1 && o.p2 && o.p2.t !== o.p1.t) {
      var slope = (o.p2.price - o.p1.price) / (o.p2.t - o.p1.t);
      line = o.p1.price + slope * (Date.now() - o.p1.t);
    } else if (line == null && o.p1) line = num(o.p1.price);
    var enabled = o.enabled !== false && !/disabled|off|paused/i.test(String(o.status || ''));
    var trigCN = { touch: '触线', break_up: '上破', break_down: '下破' }[o.trigger] || o.trigger || '';
    return '<div class="ot-item"><b>' + esc(coin) + '</b><span class="' + otSideCls(o.side) + '">' + otSideCN(o.side) + '</span>' +
      '<span class="muted">' + esc(o.type === 'hline' ? '水平线' : '趋势线') + ' · ' + esc(trigCN) + '</span>' +
      '<span class="num">线价 ' + fmtPrice(line) + '</span>' +
      '<span class="tag ' + (enabled ? 'on' : 'off') + '">' + esc({ active: '等待触发', triggered: '已触发', 'trigger-failed': '触发失败待重试', disabled: '已停用' }[o.status] || o.status || (enabled ? '等待触发' : '已停用')) + '</span>' +
      '<span style="margin-left:auto;display:flex;gap:6px">' +
      '<button class="mini-btn" data-ot-tr-toggle="' + esc(o.id == null ? '' : o.id) + '" data-on="' + (enabled ? '0' : '1') + '">' + (enabled ? '停用' : '启用') + '</button>' +
      '<button class="mini-btn" data-ot-tr-del="' + esc(o.id == null ? '' : o.id) + '">删除</button></span></div>';
  }).join('') : '<div class="ot-empty">暂无触发单：画线后点上方按钮创建</div>';
  $$('#otTrendList [data-ot-tr-toggle]').forEach(function (b) { b.onclick = async function () {
    await otCall('启停触发单', function (eng) { return eng.trend.setEnabled(b.dataset.otTrToggle, b.dataset.on === '1'); });
    otRefreshDynamic(); }; });
  $$('#otTrendList [data-ot-tr-del]').forEach(function (b) { b.onclick = async function () {
    await otCall('删除触发单', function (eng) { return eng.trend.remove(b.dataset.otTrDel); });
    toast('触发单已删除'); otRefreshDynamic(); }; });
  var hist = [];
  orders.forEach(function (o) { otArr(o.triggers).forEach(function (t) {
    hist.push({ time: t.t, text: o.coin + ' ' + otSideCN(o.side) + ' 线价 ' + fmtPrice(t.linePrice) + ' 现价 ' + fmtPrice(t.price) }); }); });
  if (!hist.length) hist = otArr(st.history).filter(function (h) {
    return /trend|触发/i.test(String(pick(h, ['type', 'source', 'kind']) || '') + String(pick(h, ['text', 'message']) || '')); });
  if ($('otTrendHistory')) $('otTrendHistory').innerHTML = hist.length ?
    '<div class="muted small">触发记录</div>' + hist.slice(0, 10).map(function (h) {
      var t = num(pick(h, ['time', 'timestamp', 't']));
      return '<div class="ot-item"><span class="muted num">' + (t ? dateTimeStr(t < 1e12 ? t * 1000 : t) : '') + '</span><span>' +
        esc(pick(h, ['text', 'message']) || ((pick(h, ['coin', 'symbol']) || '') + ' ' + otSideCN(h.side) + ' @ ' + fmtPrice(num(pick(h, ['price', 'entryPrice']))))) + '</span></div>';
    }).join('') : '';
  /* 拆单任务 */
  var jobs = otArr(st.splitJobs);
  if (!jobs.length && e && e.split && e.split.list) { try { jobs = otArr(e.split.list()); } catch (err) {} }
  var runningJobs = jobs.filter(function (j) { return /run|active|执行/i.test(String(j.status || '')); }).length;
  if ($('otSplitTag')) { $('otSplitTag').textContent = runningJobs ? runningJobs + ' 个运行中' : '未运行';
    $('otSplitTag').className = 'tag ' + (runningJobs ? 'on' : 'off'); }
  if ($('otSplitJobs')) $('otSplitJobs').innerHTML = jobs.length ? jobs.slice(0, 6).map(function (j) {
    var parts = num(pick(j, ['parts', 'totalParts', 'count'])) || 0;
    var done = j.progress ? num(j.progress.done) : num(pick(j, ['doneParts', 'completedParts', 'done', 'filledParts', 'executed']));
    if (j.progress && j.progress.total) parts = j.progress.total;
    var legs = otArr(pick(j, ['legs', 'fills', 'children', 'orders', 'slices']));
    if (done == null && legs.length) done = legs.filter(function (l) {
      return /done|fill|success|成交/i.test(String(pick(l, ['status', 'state']) || '')); }).length;
    if (done == null) done = 0;
    var pct = parts ? Math.min(100, done / parts * 100) : 0;
    var status = String(j.status || '');
    var isRunning = /run|active/i.test(status), isPaused = /paus/i.test(status);
    return '<div class="ot-item" style="display:block"><div style="display:flex;gap:9px;align-items:center;flex-wrap:wrap">' +
      '<b>' + esc(String(pick(j, ['coin', 'symbol']) || '--').toUpperCase()) + '</b>' +
      '<span class="' + otSideCls(j.side) + '">' + otSideCN(j.side) + '</span>' +
      '<span class="num">' + fmtUsd(num(pick(j, ['totalUsd', 'total', 'amountUsd']))) + ' · ' + done + '/' + parts + ' 笔</span>' +
      '<span class="tag ' + (isRunning ? 'on' : 'off') + '">' + esc({ running: '运行中', paused: '已暂停', done: '已完成', cancelled: '已取消', failed: '失败' }[status] || status || '未知状态') + '</span>' +
      '<span style="margin-left:auto;display:flex;gap:6px">' +
      (isRunning ? '<button class="mini-btn" data-ot-sp-pause="' + esc(j.id == null ? '' : j.id) + '">暂停</button>' : '') +
      (isPaused ? '<button class="mini-btn" data-ot-sp-resume="' + esc(j.id == null ? '' : j.id) + '">继续</button>' : '') +
      (isRunning || isPaused ? '<button class="mini-btn" data-ot-sp-cancel="' + esc(j.id == null ? '' : j.id) + '">取消</button>' : '') +
      '</span></div><div class="ot-progress"><i style="width:' + pct + '%"></i></div>' +
      (legs.length ? '<div class="muted small num">' + legs.map(function (l, i) {
        return '第' + (i + 1) + '笔 ' + fmtUsd(num(pick(l, ['usd', 'amountUsd', 'marginUsd', 'amount']))) +
          (num(pick(l, ['price', 'entryPrice'])) != null ? ' @ ' + fmtPrice(num(pick(l, ['price', 'entryPrice']))) : '') +
          ' ' + esc({ pending: '待执行', done: '已成交', failed: '失败', skipped: '已跳过', cancelled: '已取消' }[pick(l, ['status', 'state'])] || pick(l, ['status', 'state']) || ''); }).join('；') + '</div>' : '') +
      '</div>';
  }).join('') : '<div class="ot-empty" style="margin-top:10px">暂无拆单任务</div>';
  [['data-ot-sp-pause', 'pause', '已暂停拆单'], ['data-ot-sp-resume', 'resume', '拆单已继续'], ['data-ot-sp-cancel', 'cancel', '拆单已取消']]
    .forEach(function (cfg) {
      $$('#otSplitJobs [' + cfg[0] + ']').forEach(function (b) { b.onclick = async function () {
        var r = await otCall('拆单操作', function (eng) { return eng.split[cfg[1]](b.getAttribute(cfg[0])); });
        if (r) toast(otResultMsg(r, cfg[2])); otRefreshDynamic(); }; });
    });
  if ($('otQuickTag')) $('otQuickTag').textContent = otCfg.quick.confirm ? '防误触开' : '防误触关';
}
function otRenderAmounts() {
  var box = $('otAmounts'); if (!box) return;
  box.innerHTML = otCfg.quick.amounts.map(function (a) {
    return '<button data-ot-amount="' + a + '" class="' + (a === otCfg.quick.selected ? 'on' : '') + '">$' + a + '</button>';
  }).join('');
  $$('#otAmounts [data-ot-amount]').forEach(function (b) { b.onclick = function () {
    otCfg.quick.selected = Number(b.dataset.otAmount); otSave(); otPushQuickConfig(); otRenderAmounts();
    toast('三键金额档位 $' + otCfg.quick.selected); }; });
}
async function otGrab(coin, price) {
  coin = String(coin || '').trim().toUpperCase();
  if (!coin) { toast('请输入要抢的币种'); return; }
  otReadNl(); otPushNlConfig(true);
  var r = await otCall('抢单', function (e) { return e.newListing.triggerNow(coin, price == null ? otPriceOf(coin) : price); });
  if (r) toast(otResultMsg(r, '已提交抢单 ' + coin));
  otRefreshDynamic();
}
function otReadNl() {
  if (!$('otNlMargin')) return;
  otCfg.nl = { marginUsd: num($('otNlMargin').value) || 0, leverage: num($('otNlLev').value) || 1,
    side: $('otNlSide').value, limitPrice: num($('otNlLimit').value) || 0,
    maxDeviationPct: num($('otNlDev').value) || 0, maxSlippagePct: num($('otNlSlip').value) || 0 };
  otSave();
}
function otReadTrend() {
  otCfg.trend = { side: $('otTrSide').value, trigger: $('otTrTrigger').value,
    marginUsd: num($('otTrMargin').value) || 0, leverage: num($('otTrLev').value) || 1,
    stopLossPct: num($('otTrSl').value) || 0, takeProfitPct: num($('otTrTp').value) || 0,
    p1Price: $('otTrP1').value, p2Price: $('otTrP2').value,
    gapHours: num($('otTrGap').value) || 4, manualType: $('otTrType').value };
  otSave(); return otCfg.trend;
}
async function otTrendAdd(type, p1, p2) {
  var c = otReadTrend();
  if (!(c.marginUsd > 0)) { toast('请填有效的触发单金额'); return; }
  var r = await otCall('创建触发单', function (e) { return e.trend.add({
    coin: state.symbol, type: type, p1: p1, p2: p2, side: c.side, marginUsd: c.marginUsd,
    leverage: c.leverage, trigger: c.trigger, stopLossPct: c.stopLossPct,
    takeProfitPct: c.takeProfitPct, repeat: false }); });
  if (r) toast(otResultMsg(r, '触发单已创建：' + state.symbol + ' ' + otSideCN(c.side)));
  otRefreshDynamic();
}
function otTrendFromDrawing() {
  var arr = load('chainradar.drawings.v2.' + state.symbol, []);
  var usable = otArr(arr).filter(function (d) {
    return d && (d.type === 'trend' || d.type === 'hline') && Array.isArray(d.points) && d.points.length >= 1; });
  if (!usable.length) { toast(state.symbol + ' 还没有趋势线/水平线：先在 K 线画线工具里画一条'); return; }
  var d = usable[usable.length - 1];
  var p1 = { t: Number(d.points[0].time), price: Number(d.points[0].price) };
  var p2 = d.points[1] ? { t: Number(d.points[1].time), price: Number(d.points[1].price) }
    : { t: Date.now(), price: p1.price };
  otTrendAdd(d.type, p1, p2);
}
function otDisarm() {
  otArmed = null; clearTimeout(otArmTimer);
  $$('#bp-order .ot-big').forEach(function (b) { b.classList.remove('armed'); });
}
async function otQuickPress(action) {
  var label = { long: '开多', short: '开空', closeAll: '一键全平' }[action] || action;
  if (!otEngine()) { toast('下单引擎未加载（ordertools.js 缺失或加载失败），功能暂不可用'); return false; }
  if (otCfg.quick.confirm && otArmed !== action) {
    otDisarm(); otArmed = action;
    var btn = { long: $('otBtnLong'), short: $('otBtnShort'), closeAll: $('otBtnClose') }[action];
    if (btn) btn.classList.add('armed');
    toast('防误触：3 秒内再按一次确认「' + label + ' ' + state.symbol +
      (action === 'closeAll' ? '' : ' $' + otCfg.quick.selected + ' · ' + otCfg.quick.leverage + 'x') + '」');
    otArmTimer = setTimeout(otDisarm, 3000);
    return false;
  }
  otDisarm();
  otPushQuickConfig();
  var r = await otCall(label, function (e) {
    return e.quick.press(action, { coin: state.symbol, price: otPriceOf(), confirmed: true }); });
  if (r) toast(otResultMsg(r, label + '已执行：' + state.symbol +
    (action === 'closeAll' ? '' : ' $' + otCfg.quick.selected + ' · ' + otCfg.quick.leverage + 'x')));
  otRefreshDynamic();
  return !!r && !otFailed(r);
}
var OT_RESERVED_KEYS = 'jkgsta vlhrf/?12345678'.replace(/ /g, '');
function otHandleKey(e) {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return false;
  if (e.isComposing || e.keyCode === 229) return false; /* 输入法组字不触发 */
  var ae = document.activeElement;
  var tag = ae && (ae.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || (ae && ae.isContentEditable)) return false;
  /* 防误触：三键快捷键仅在「下单工具」页签生效，非下单页按 Q/W/E 不下单、不跳页 */
  if (state.bottomTab !== 'order' || state.bottomCollapsed) return false;
  if (isMobile() && document.body.dataset.mtab !== 'order') return false;
  var k = String(e.key || '').toLowerCase();
  if (k.length !== 1) return false;
  var keys = otCfg.quick.keys;
  var action = k === keys.long ? 'long' : k === keys.short ? 'short' : k === keys.closeAll ? 'closeAll' : null;
  if (!action) return false;
  e.preventDefault();
  otQuickPress(action);
  return true;
}
async function otExport(fmt) {
  var e = otEngine();
  if (!e) { toast('下单引擎未加载，无法导出'); return; }
  var out = null;
  try { out = e.exportLogs ? await e.exportLogs(fmt) : null; } catch (err) { out = null; }
  var content = null, filename = 'chainradar-order-logs.' + fmt;
  if (typeof out === 'string') content = out;
  else if (out && typeof out === 'object') {
    content = pick(out, ['content', 'data', 'text', 'csv', 'json']);
    if (content && typeof content !== 'string') content = JSON.stringify(content, null, 2);
    filename = pick(out, ['filename', 'name']) || filename;
  }
  if (content == null) {
    var logs = [];
    try { logs = otArr(e.getLogs ? e.getLogs(1000) : (otState() || {}).logs); } catch (err) {}
    if (!logs.length) { toast('暂无日志可导出'); return; }
    if (fmt === 'csv') {
      content = 'time,level,text\n' + logs.map(function (l) {
        var o = typeof l === 'string' ? { text: l } : l;
        return [pick(o, ['time', 'timestamp']) || '', pick(o, ['level', 'type']) || '',
          '"' + String(pick(o, ['text', 'message', 'msg']) || '').replace(/"/g, '""') + '"'].join(',');
      }).join('\n');
    } else content = JSON.stringify(logs, null, 2);
  }
  var blob = new Blob([content], { type: fmt === 'csv' ? 'text/csv' : 'application/json' });
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  toast('日志已导出（' + fmt.toUpperCase() + '）');
}
function otOpenPanel() {
  if (isMobile()) setMobileTab('order');
  setBottomTab('order');
}
async function otAgentCommand(q) {
  if (/下单工具|抢新|趋势线下单|三键|拆单/.test(q)) {
    otOpenPanel();
    agentSay('已打开「💹交易」版块下单工具：抢新开盘 / 趋势线下单 / 三键下单 / 智能拆单四张卡都在那里，默认模拟模式。', 'amani', 'receipt');
    return true;
  }
  var m = q.match(/开多|做多|开空|做空|全平/);
  /* 咨询词排除表：出现任一词只分析不下单（返回 false 走 agentAnswer），
     即使句中带「开多/做多」等字样也不执行。明确下单须用祈使句且不带咨询词。 */
  var CONSULT_WORDS = /分析|看看|看一下|机会|为什么|怎么看|如何看|偏多|偏空|聪明钱|共识|是否|该不该|能不能|可不可以|要不要|值不值得|适合|建议|观点|判断|预测|走势|行情|风险|会不会|是不是|什么意思|解释|复盘|胜率|概率|吗|呢|？|\?/;
  if (m && !CONSULT_WORDS.test(q)) {
    var action = /全平/.test(m[0]) ? 'closeAll' : /空/.test(m[0]) ? 'short' : 'long';
    otOpenPanel();
    var done = await otQuickPress(action);
    agentSay(done ? '已执行三键「' + m[0] + '」：' + state.symbol + '（' +
        (otIsReal((otState() || {}).mode) ? '真实' : '模拟') + '模式），回执见提示与下单工具日志。'
      : '已打开下单工具并预备「' + m[0] + '」：防误触确认开启时，请在 3 秒内再点一次对应大按钮确认执行。', 'amani', 'receipt');
    return true;
  }
  return false;
}
function otBind() {
  if ($('otModeSim')) $('otModeSim').onclick = async function () {
    $('otRealBox').hidden = true;
    var r = await otCall('切换模拟模式', function (e) {
      return e.setMode(otModeNames().sim, { confirmed: true, confirmText: '' }); });
    if (r) toast(otResultMsg(r, '已切换到模拟模式'));
    otRefreshDynamic();
  };
  if ($('otModeReal')) $('otModeReal').onclick = function () {
    if (otIsReal((otState() || {}).mode)) { toast('已在真实模式'); return; }
    $('otRealBox').hidden = false; $('otRealText').focus();
  };
  onEl('otRealCancel', function () { $('otRealBox').hidden = true; });
  if ($('otRealGo')) $('otRealGo').onclick = async function () {
    if (!$('otRealAck').checked) { toast('请先勾选风险确认'); return; }
    if ($('otRealText').value.trim() !== '我确认风险') { toast('确认词不正确：请按使用说明准确输入（不在界面显示）'); return; }
    var r = await otCall('切换真实模式', function (e) {
      return e.setMode(otModeNames().real, { confirmed: true, confirmText: '我确认风险' }); });
    if (r && !otFailed(r)) {
      $('otRealBox').hidden = true;
      toast(otResultMsg(r, '已切换到真实模式：下单将是真单，请小额谨慎'));
      pushAlert('[下单工具] 已切换到真实模式（未实盘验证，先小额）');
    } else if (r) toast(otResultMsg(r, '切换真实模式被引擎拒绝'));
    otRefreshDynamic();
  };
  if ($('otCloseAll')) $('otCloseAll').onclick = async function () {
    if (!window.confirm('确认一键全平本引擎全部持仓？（真实模式请到交易所核对）')) return;
    var r = await otCall('一键全平', function (e) { return e.closeAll({ confirm: true, confirmed: true }); });
    if (r && (r.needConfirm || r.needsConfirmation)) {
      if (!window.confirm('引擎要求再次确认一键全平？')) return;
      r = await otCall('一键全平', function (e) { return e.closeAll({ confirm: true, confirmed: true }); });
    }
    if (r) toast(otResultMsg(r, '已提交一键全平（本引擎持仓）'));
    otRefreshDynamic();
  };
  onEl('otRefreshBtn', function () { otRefreshDynamic(); toast('下单工具状态已刷新'); });
  onEl('otExportJson', function () { otExport('json'); });
  onEl('otExportCsv', function () { otExport('csv'); });
  /* 抢新 */
  ['otNlMargin', 'otNlLev', 'otNlSide', 'otNlLimit', 'otNlDev', 'otNlSlip'].forEach(function (id) {
    $(id).addEventListener('change', function () { otReadNl(); otPushNlConfig(true); }); });
  $('otNlMonitor').onchange = async function (e) {
    otReadNl(); otPushNlConfig(true);
    var on = e.target.checked;
    var r = await otCall(on ? '开启新币监控' : '关闭新币监控', function (eng) {
      return on ? eng.newListing.startMonitor() : eng.newListing.stopMonitor(); });
    if (r) toast(otResultMsg(r, on ? '新币监控已开启' : '新币监控已关闭'));
    otRefreshDynamic();
  };
  $('otNlAuto').onchange = function (e) {
    otReadNl(); otPushNlConfig(true);
    toast(e.target.checked ? '自动触发已开启：发现新币将按预设自动开仓' : '自动触发已关闭：只提醒、手动抢单');
    otRefreshDynamic();
  };
  if ($('otNlCheck')) $('otNlCheck').onclick = async function () {
    otReadNl(); otPushNlConfig(true);
    var r = await otCall('立即检查新币', function (e) { return e.newListing.checkNow(); });
    if (r) toast(otResultMsg(r, '新币检查完成'));
    otRefreshDynamic();
  };
  onEl('otNlManual', function () { otGrab($('otNlCoin').value, null); });
  /* 趋势线 */
  onEl('otTrFromDraw', otTrendFromDrawing);
  if ($('otTrManual')) $('otTrManual').onclick = function () {
    var c = otReadTrend();
    var p1p = num(c.p1Price), p2p = num(c.p2Price);
    if (!(p1p > 0) || (c.manualType === 'trend' && !(p2p > 0))) { toast('请填手动两点价格（水平线只需点1）'); return; }
    var now = Date.now();
    otTrendAdd(c.manualType,
      { t: now - c.gapHours * 3600e3, price: p1p },
      { t: now, price: c.manualType === 'hline' ? p1p : p2p });
  };
  ['otTrSide', 'otTrTrigger', 'otTrMargin', 'otTrLev', 'otTrSl', 'otTrTp', 'otTrP1', 'otTrP2', 'otTrGap', 'otTrType']
    .forEach(function (id) { $(id).addEventListener('change', otReadTrend); });
  /* 三键 */
  onEl('otBtnLong', function () { otQuickPress('long'); });
  onEl('otBtnShort', function () { otQuickPress('short'); });
  onEl('otBtnClose', function () { otQuickPress('closeAll'); });
  $('otAmountsEdit').addEventListener('change', function (e) {
    var vals = e.target.value.split(/[,，\s]+/).map(Number).filter(function (v) { return v > 0; });
    if (!vals.length) { toast('档位格式不对，示例：10,50,100,500'); e.target.value = otCfg.quick.amounts.join(','); return; }
    otCfg.quick.amounts = vals;
    if (vals.indexOf(otCfg.quick.selected) < 0) otCfg.quick.selected = vals[0];
    otSave(); otPushQuickConfig(); otRenderAmounts(); toast('金额档位已更新');
  });
  $('otQkLev').addEventListener('change', function (e) {
    otCfg.quick.leverage = num(e.target.value) || 1; otSave(); otPushQuickConfig(); });
  $('otQkConfirm').onchange = function (e) {
    otCfg.quick.confirm = e.target.checked; otSave(); otPushQuickConfig(); otDisarm(); otRefreshDynamic();
    toast(e.target.checked ? '防误触二次确认已开启' : '防误触已关闭：一按即下单，请谨慎');
  };
  [['otKeyLong', 'long', 'otKeyLongHint', '开多'], ['otKeyShort', 'short', 'otKeyShortHint', '开空'],
   ['otKeyClose', 'closeAll', 'otKeyCloseHint', '一键全平']].forEach(function (cfg) {
    $(cfg[0]).addEventListener('change', function (e) {
      var k = e.target.value.trim().toLowerCase().slice(-1);
      var others = Object.keys(otCfg.quick.keys).filter(function (x) { return x !== cfg[1]; })
        .map(function (x) { return otCfg.quick.keys[x]; });
      if (!k || !/[a-z0-9]/.test(k) || OT_RESERVED_KEYS.indexOf(k) >= 0 || others.indexOf(k) >= 0) {
        toast('该键不可用（与系统快捷键或三键冲突），已恢复 ' + otCfg.quick.keys[cfg[1]].toUpperCase());
        e.target.value = otCfg.quick.keys[cfg[1]]; return;
      }
      otCfg.quick.keys[cfg[1]] = k; e.target.value = k;
      $(cfg[2]).textContent = '快捷键 ' + k.toUpperCase();
      otSave(); otPushQuickConfig(); toast(cfg[3] + '快捷键已改为 ' + k.toUpperCase());
    });
  });
  /* 拆单 */
  $('otSpStrategy').onchange = function (e) {
    $('otSpNote').textContent = OT_STRAT_NOTE[e.target.value] || ''; otReadSplit(); };
  ['otSpTotal', 'otSpParts', 'otSpInterval', 'otSpSide', 'otSpLev', 'otSpDev'].forEach(function (id) {
    $(id).addEventListener('change', otReadSplit); });
  if ($('otSpStart')) $('otSpStart').onclick = async function () {
    var c = otReadSplit();
    if (!(c.totalUsd > 0) || !(c.parts >= 1)) { toast('请填有效的拆单总额和份数'); return; }
    var r = await otCall('开始拆单', function (e) { return e.split.start({
      coin: state.symbol, side: c.side, totalUsd: c.totalUsd, parts: c.parts,
      intervalSec: c.intervalSec, strategy: c.strategy, leverage: c.leverage,
      maxDeviationPct: c.maxDeviationPct, refPrice: otPriceOf() }); });
    if (r) toast(otResultMsg(r, '拆单已开始：' + state.symbol + ' ' + fmtUsd(c.totalUsd) + ' / ' + c.parts + ' 笔'));
    otRefreshDynamic();
  };
}
function otReadSplit() {
  if (!$('otSpTotal')) return otCfg.split;
  otCfg.split = { totalUsd: num($('otSpTotal').value) || 0,
    parts: Math.max(1, Math.round(num($('otSpParts').value) || 1)),
    intervalSec: num($('otSpInterval').value) || 0, strategy: $('otSpStrategy').value,
    side: $('otSpSide').value, leverage: num($('otSpLev').value) || 1,
    maxDeviationPct: num($('otSpDev').value) || 0 };
  otSave(); return otCfg.split;
}
function otSetPolling(on) {
  if (otPoll) { clearInterval(otPoll); otPoll = null; }
  if (on) otPoll = setInterval(function () { if (!document.hidden) otRefreshDynamic(); }, 4000);
}


/* ═══ v3.8 专业页：AiCoin 聪明钱 + TradingView 图表/警报/回测（原创）═══ */
var proCfg = load('chainradar.pro.v38', {});
proCfg.smartLayer = proCfg.smartLayer !== false;
proCfg.indParams = Object.assign({ maFast: 7, maSlow: 25, rsi: 14, atr: 14 }, proCfg.indParams || {});
proCfg.alertCfg = proCfg.alertCfg || null;
proCfg.tvRules = Array.isArray(proCfg.tvRules) ? proCfg.tvRules : [];
proCfg.proHistory = Array.isArray(proCfg.proHistory) ? proCfg.proHistory : [];
var proBacktest = null, proAddrCard = null;
var proSmartEngine = null, proWatchMonitor = null, proTvEngine = null;
function proSave() { save('chainradar.pro.v38', proCfg); }
function proEngines() {
  if (!proSmartEngine && window.SmartPro) proSmartEngine = SmartPro.createAlertEngine(proCfg.alertCfg || {});
  if (!proWatchMonitor && window.SmartPro) proWatchMonitor = SmartPro.createWatchMonitor({ minUsd: 50000 });
  if (!proTvEngine && window.TVPro) { proTvEngine = TVPro.createAlertEngine({ cooldownMs: 60000 });
    proCfg.tvRules.forEach(function (r) { try { proTvEngine.addRule(r); } catch (e) {} }); }
}
function proFundInput() {
  var t = state.tickers[state.symbol] || {}, c = state.consensus || {}, d = state.deriv || {};
  var bigBuy = 0, bigSell = 0;
  state.trades.forEach(function (x) { if (x.side === 'buy') bigBuy += x.usd || 0; else bigSell += x.usd || 0; });
  var liq = pick(d, ['liquidationHeatmap', 'liqHeatmap', 'liquidations']);
  /* v3.62 补传统一口径费率，SmartPro.interpretFunds 才能计费率因子 */
  var fi = fundingInfo(d, t);
  return { symbol: state.symbol, coin: state.symbol, time: Date.now(), price: t.price,
    change24hPct: t.change, volume24hUsd: t.volume,
    funding: fi ? fi.hourly : null,
    fundingPct8h: fi ? fi.pct8h : null,
    fundingAnnualizedPct: fi ? fi.annualPct : null,
    consensus: { consensusScore: c.score, holders: c.holders || c.sample, longCount: c.longCount,
      shortCount: c.shortCount, longUsdPct: c.longPct },
    fundFlow: { netUsd: bigBuy - bigSell, buySellRatio: bigSell ? bigBuy / bigSell : null },
    actions: state.markers || [],
    liquidation: Array.isArray(liq) ? { buckets: liq } : liq };
}
function proNotify(title, body) {
  pushAlert('[专业预警] ' + title + '：' + body, state.symbol);
  proCfg.proHistory.unshift({ time: Date.now(), title: title, body: body });
  proCfg.proHistory = proCfg.proHistory.slice(0, 100); proSave();
  showSignalAlert({ symbol: state.symbol, direction: '做多', strength: '', basis: title + ' ' + body, time: Date.now() });
  if (state.bottomTab === 'pro') renderPro();
}
function proTick() {
  proEngines();
  var input = proFundInput();
  if (proSmartEngine) {
    try { proSmartEngine.evaluate(input).alerts.slice(0, 2).forEach(function (a) {
      proNotify(a.levelZh || '聪明钱预警', a.textZh || ''); }); } catch (e) {}
  }
  if (proWatchMonitor && watchAddrs.length) {
    try { proWatchMonitor.ingest(state.markers || [], watchAddrs).alerts.slice(0, 2)
      .forEach(function (a) { proNotify('关注地址动作', a.textZh || ''); }); } catch (e) {}
  }
  if (proTvEngine && state.candles.length) {
    try {
      var drawings = [];
      try { drawings = state.charts[0] && state.charts[0].getDrawings ? state.charts[0].getDrawings() : []; } catch (e) {}
      proTvEngine.evaluate({ symbol: state.symbol, candles: state.candles, drawings: drawings,
        price: (state.tickers[state.symbol] || {}).price, time: Date.now() })
        .slice(0, 2).forEach(function (a) { proNotify('图表警报', a.message || a.ruleName || '条件触发'); });
    } catch (e) {}
  }
}
function renderPro() {
  var el = $('bp-pro'); if (!el) return;
  proEngines();
  var t = state.tickers[state.symbol] || {};
  var interp = window.SmartPro ? SmartPro.interpretFunds(proFundInput()) : null;
  var acfg = proSmartEngine ? proSmartEngine.getConfig() : {};
  var drawings = [];
  try { drawings = state.charts[0] && state.charts[0].getDrawings ? state.charts[0].getDrawings() : []; } catch (e) {}
  var bt = proBacktest;
  el.innerHTML = '<div class="pro-grid">' +
    '<div class="pane-card"><h3>AI 资金解读 · ' + esc(state.symbol) + ' <span class="ver-badge">v3.63</span></h3>' +
      (interp ? '<p class="pro-line"><b>' + esc(interp.conclusion) + '</b></p>' +
        interp.evidence.map(function (x) { return '<p class="pro-ev">· ' + esc(x.text) + '</p>'; }).join('') +
        (interp.risks || []).map(function (x) { return '<p class="pro-ev">⚠ ' + esc(x) + '</p>'; }).join('')
        : '<p class="pro-ev">资金解读模块加载中</p>') +
      '<div class="pro-form"><button class="btn sm" id="proRefreshFund">刷新解读</button>' +
      '<label class="bar-label"><input type="checkbox" id="proSmartLayer"' + (proCfg.smartLayer ? ' checked' : '') + '> 聪明钱标记层</label>' +
      '<label class="bar-label"><input type="checkbox" id="proAiLayer"' + (state.aiSignals ? ' checked' : '') + '> AI标注层</label></div></div>' +
    '<div class="pane-card"><h3>地址持仓卡片 / 画像</h3>' +
      '<div class="pro-form"><input id="proAddr" placeholder="粘贴 0x 地址" style="flex:1;max-width:none">' +
      '<button class="btn sm" id="proAddrGo">查画像</button></div>' +
      '<div id="proAddrOut">' + (proAddrCard ? proAddrCard : '<p class="pro-ev">输入地址看持仓、盈亏历史、胜率、回撤与风险；也可去聪明钱榜点地址。关注地址有动作会自动提醒。</p>') + '</div></div>' +
    '<div class="pane-card"><h3>聪明钱 / 资金流 / 清算预警</h3>' +
      '<div class="pro-form"><label>信号阈值 <input id="proThSignal" type="number" value="' + ((acfg.smartSignal || {}).threshold || 60) + '"></label>' +
      '<label>资金流阈值$ <input id="proThFlow" type="number" value="' + ((acfg.fundFlow || {}).thresholdUsd || 1000000) + '"></label>' +
      '<button class="btn sm" id="proSaveTh">保存阈值</button><button class="btn ghost sm" id="proTestAlert">测试提醒</button></div>' +
      '<div class="pro-hist">' + (proCfg.proHistory.length ? proCfg.proHistory.slice(0, 12).map(function (h) {
        return '<div class="alert-item"><span>' + esc(h.title) + '：' + esc(h.body) + '</span><span class="muted small">' + timeStr(h.time) + '</span></div>';
      }).join('') : '<p class="pro-ev">暂无预警历史，触发后横幅+声音+震动+系统通知。</p>') + '</div></div>' +
    '<div class="pane-card"><h3>图表警报（组合条件）</h3>' +
      '<div class="pro-form"><select id="proRuleType"><option value="price_cross">价格穿越</option>' +
      '<option value="rsi_overbought">RSI 超买</option><option value="rsi_oversold">RSI 超卖</option>' +
      '<option value="ma_cross">均线穿越</option>' +
      '<option value="drawing_cross">画线触发</option></select>' +
      '<input id="proRulePrice" type="number" step="any" placeholder="价格（穿越用）">' +
      '<select id="proRuleLogic"><option value="AND">AND 且</option><option value="OR">OR 或</option></select>' +
      '<button class="btn sm" id="proAddRule">添加警报</button></div>' +
      '<div class="pro-hist">' + (proCfg.tvRules.length ? proCfg.tvRules.map(function (r, i) {
        return '<div class="alert-item"><span>' + esc(r.name || r.id || ('警报' + (i + 1))) + '</span>' +
          '<button class="mini-btn" data-pro-del-rule="' + i + '" style="margin-left:auto">删除</button></div>';
      }).join('') : '<p class="pro-ev">暂无图表警报。现价 ' + fmtPrice(t.price) + '，可设价格穿越/指标/画线触发。</p>') + '</div></div>' +
    '<div class="pane-card"><h3>指标参数 / 画线 / 多图</h3>' +
      '<div class="pro-form"><label>MA快 <input id="proMaFast" type="number" value="' + proCfg.indParams.maFast + '"></label>' +
      '<label>MA慢 <input id="proMaSlow" type="number" value="' + proCfg.indParams.maSlow + '"></label>' +
      '<label>RSI <input id="proRsiP" type="number" value="' + proCfg.indParams.rsi + '"></label>' +
      '<button class="btn sm" id="proSaveInd">保存参数</button></div>' +
      '<p class="pro-ev">指标开关在 K线工具栏：MA/EMA/BOLL/VOL/RSI/VWAP/ATR/CVD（MACD/KDJ已删，重复换皮）。画线：趋势线/水平线/射线/矩形，按币保存。</p>' +
      '<div class="pro-hist">' + (drawings.length ? drawings.map(function (d) {
        return '<div class="alert-item"><span>' + esc(d.type) + ' · ' + d.points.map(function (p) { return fmtPrice(p.price); }).join(' → ') + '</span></div>';
      }).join('') : '<p class="pro-ev">当前币暂无画线，去 K线工具栏选画线工具在图上点两下。</p>') + '</div>' +
      '<div class="pro-form"><button class="btn ghost sm" data-pro-layout="1">单图</button>' +
      '<button class="btn ghost sm" data-pro-layout="2">双图/双周期</button>' +
      '<button class="btn ghost sm" data-pro-layout="4">四图</button>' +
      '<button class="btn ghost sm" id="proClearDraw">清除画线</button></div></div>' +
    '<div class="pane-card"><h3>策略回测（轻量 · 仅模拟参考）</h3>' +
      '<div class="pro-form"><select id="proBtStrategy"><option value="ma_cross">均线交叉</option>' +
      '<option value="rsi_reversal">RSI 反转</option><option value="macd">MACD</option></select>' +
      '<button class="btn sm" id="proRunBt">回测当前 ' + esc(state.symbol) + ' ' + esc(state.period) + '</button></div>' +
      (bt ? '<div class="pro-stat"><span>交易数 / 胜率</span><b class="num">' + bt.tradeCount + ' / ' + bt.winRatePct.toFixed(1) + '%</b></div>' +
        '<div class="pro-stat"><span>总收益</span><b class="num ' + cls(bt.totalReturnPct) + '">' + bt.totalReturnPct.toFixed(2) + '%</b></div>' +
        '<div class="pro-stat"><span>最大回撤</span><b class="num">' + bt.maxDrawdownPct.toFixed(2) + '%</b></div>' +
        '<p class="pro-ev">' + esc(bt.disclaimer || '仅模拟参考，不承诺收益') + '</p>'
        : '<p class="pro-ev">用当前币历史 K 线回测，含手续费滑点。历史不代表未来，不承诺收益。</p>') + '</div>' +
    '</div>';
  onEl('proRefreshFund', function () { renderPro(); toast('资金解读已刷新'); });
  onEl('proSmartLayer', function () { proCfg.smartLayer = $('proSmartLayer').checked; proSave();
    var c = $('chkSmartLayer'); if (c) c.checked = proCfg.smartLayer; applyChart(0); });
  onEl('proAiLayer', function () { state.aiSignals = $('proAiLayer').checked; persist();
    var c = $('chkAiSignals'); if (c) c.checked = state.aiSignals; applyChart(0); });
  onEl('proAddrGo', async function () {
    var addr = ($('proAddr').value || '').trim();
    if (!addr) { toast('先粘贴地址'); return; }
    $('proAddrOut').innerHTML = skeleton(4);
    var raw = await safe(function () { return SM.profile(addr); }, null);
    var p = raw ? (pick(raw, ['data', 'profile']) || raw) : {};
    var card = window.SmartPro ? SmartPro.buildAddressCard({
      address: addr, accountValue: num(pick(p, ['accountValue', 'equity', 'balance'])) ||
        (p.marginSummary ? num(p.marginSummary.accountValue) : null),
      positions: pick(p, ['positions', 'assetPositions', 'openPositions']) || [],
      fills: pick(p, ['history', 'trades', 'recentTrades', 'fills']) || [] }) : null;
    proAddrCard = card ? '<p class="pro-line"><b>' + esc(card.summaryZh || '') + '</b></p>' +
      '<div class="pro-stat"><span>总盈亏</span><b class="num">' + fmtUsd(card.pnl.totalUsd) + '</b></div>' +
      '<div class="pro-stat"><span>胜率</span><b class="num">' + (card.performance.winRate == null ? '--' : (card.performance.winRate * 100).toFixed(1) + '%') + '</b></div>' +
      '<div class="pro-stat"><span>最大回撤</span><b class="num">' + (card.drawdown ? fmtUsd(card.drawdown.usd) : '--') + '</b></div>' +
      '<div class="pro-stat"><span>净敞口</span><b class="num">' + esc(card.exposure.netDirectionZh) + ' ' + fmtUsd(Math.abs(card.exposure.netUsd || 0)) + '</b></div>' +
      '<div class="pro-form"><button class="btn sm" id="proWatchAddr">关注此地址</button>' +
      '<button class="btn ghost sm" id="proOpenProfile">打开完整画像</button></div>'
      : '<p class="pro-ev">画像数据暂不可用，稍后重试。</p>';
    renderPro();
    onEl('proWatchAddr', async function () { await safe(function () { return SM.watchAdd(addr); });
      refreshWatchAddrs(); toast('已关注，动作会提醒'); });
    onEl('proOpenProfile', function () { openProfile(addr); });
  });
  onEl('proSaveTh', function () {
    proCfg.alertCfg = { smartSignal: { threshold: num($('proThSignal').value) || 60 },
      fundFlow: { thresholdUsd: num($('proThFlow').value) || 1000000 } };
    proSave(); if (proSmartEngine) proSmartEngine.setConfig(proCfg.alertCfg);
    toast('预警阈值已保存'); });
  onEl('proTestAlert', function () { proNotify('测试提醒', state.symbol + ' 预警通道正常'); });
  onEl('proAddRule', function () {
    var type = $('proRuleType').value, price = num($('proRulePrice').value);
    var cond = { type: type };
    if (type === 'price_cross') { if (price == null) { toast('填穿越价格'); return; } cond.price = price; }
    if (type === 'macd_cross') cond.direction = 'golden';
    if (type === 'ma_cross') { cond.fastPeriod = proCfg.indParams.maFast; cond.slowPeriod = proCfg.indParams.maSlow; }
    var rule = { id: 'r' + Date.now(), name: state.symbol + ' ' + $('proRuleType').selectedOptions[0].textContent +
      (price != null && type === 'price_cross' ? ' ' + price : ''),
      symbol: state.symbol, logic: $('proRuleLogic').value, conditions: [cond], enabled: true };
    proCfg.tvRules.push(rule); proSave();
    if (proTvEngine) { try { proTvEngine.addRule(rule); } catch (e) {} }
    toast('警报已添加'); renderPro(); });
  $$('#bp-pro [data-pro-del-rule]').forEach(function (b) { b.onclick = function () {
    var r = proCfg.tvRules.splice(Number(b.dataset.proDelRule), 1)[0]; proSave();
    if (proTvEngine && r) { try { proTvEngine.removeRule(r.id); } catch (e) {} }
    renderPro(); }; });
  onEl('proSaveInd', function () {
    proCfg.indParams = { maFast: Math.max(2, num($('proMaFast').value) || 7),
      maSlow: Math.max(3, num($('proMaSlow').value) || 25), rsi: Math.max(2, num($('proRsiP').value) || 14), atr: 14 };
    proSave(); toast('指标参数已保存（警报/回测按新参数）'); });
  $$('#bp-pro [data-pro-layout]').forEach(function (b) { b.onclick = function () {
    setLayout(Number(b.dataset.proLayout)); toast('已切' + b.textContent); }; });
  onEl('proClearDraw', function () {
    try { if (state.charts[0] && state.charts[0].clearDrawings) state.charts[0].clearDrawings(); } catch (e) {}
    toast('画线已清除'); renderPro(); });
  onEl('proRunBt', function () {
    if (!window.TVPro || !state.candles.length) { toast('K线数据还没好，稍后再回测'); return; }
    try { proBacktest = TVPro.backtest(state.candles, $('proBtStrategy').value,
      { feeRate: 0.0005, slippageRate: 0.0002 }); } catch (e) { toast('回测失败：' + e.message); return; }
    renderPro(); toast('回测完成（仅模拟参考）'); });
}

/* ── 初始化 ── */

/* ═══ v3.14 收费级能力层接线：信号可信度/成绩单 · AI参谋 · 聪明钱2.0 · 风险雷达
 *     新手引导 · 更新日志 · 意见反馈 · 性能计量 ═══ */
var perfMeter = window.CRV312 ? CRV312.createPerfMeter(function () { return performance.now(); }) : null;
var renderGate312 = window.CRV312 ? CRV312.createRenderGate(300) : null;
var v312Cache = { periods: {}, periodsAt: 0, periodsSym: '', liq: null, liqAt: 0, liqSym: '',
  btKey: '', bt: null, comboSel: load('chainradar.comboSel.v312', []), comboResult: null };
function gradeBadge(g) {
  return '<span class="grade-badge g-' + esc(String(g || 'D').toLowerCase()) + '">' + esc(g || 'D') + '</span>';
}
function currentSignalBacktest() {
  if (!window.CRV312 || !state.candles.length) return null;
  var last = state.candles[state.candles.length - 1];
  var key = state.symbol + '|' + state.period + '|' + state.candles.length + '|' + (last && last.time);
  if (v312Cache.btKey === key && v312Cache.bt) return v312Cache.bt;
  var markers = [];
  try { markers = window.CRAnalysis.chartSignalMarkers(state.candles, { max: 80, spacing: 5 }) || []; } catch (e) {}
  var bt = CRV312.signalBacktest(state.candles, markers, { horizon: 12 });
  bt.symbol = state.symbol; bt.period = state.period;
  v312Cache.btKey = key; v312Cache.bt = bt;
  return bt;
}
function currentConfidence(direction, strength) {
  if (!window.CRV312) return null;
  var bt = currentSignalBacktest();
  var sub = bt;
  if (bt && direction) {
    var rows = bt.trades.filter(function (t) { return t.direction === direction; });
    sub = CRV312.summarizeTrades(rows);
  }
  return CRV312.confidenceGrade({ strength: strength, direction: direction, backtest: sub,
    consensusScore: state.consensus && state.consensus.score, riskScore: signalScores().risk });
}
function backtestSummaryHTML(bt) {
  if (!bt) return '<p class="muted small">K线数据不足，历史验证暂不可用（需先加载K线）。</p>';
  if (!bt.samples) return '<p class="muted small">当前币种/周期同类信号样本 0 次（未走完持有期的 ' +
    (bt.pending || 0) + ' 次不计入），暂无胜率可报——不编造。</p>';
  return '<div class="ana-stats num">' +
    '<span>样本 <b>' + bt.samples + '</b> 次</span>' +
    '<span>胜率 <b>' + bt.winRate + '%</b></span>' +
    '<span>盈 <b class="up">' + bt.wins + '</b> / 亏 <b class="down">' + bt.losses + '</b></span>' +
    '<span>盈亏比 <b>' + (bt.payoffRatio == null ? '--' : bt.payoffRatio) + '</b></span>' +
    '<span>单笔期望 <b class="' + cls(bt.expectancyPct) + '">' + fmtPct(bt.expectancyPct) + '</b></span>' +
    '<span>累计 <b class="' + cls(bt.totalPct) + '">' + fmtPct(bt.totalPct) + '</b></span>' +
    '<span>最大回撤 <b class="down">' + bt.maxDrawdownPct + '%</b></span>' +
    '<span>最差单笔 <b class="down">' + fmtPct(bt.worstPct) + '</b></span>' +
    '<span>触失效价 <b>' + bt.invalidExits + '</b> 次</span></div>' +
    '<p class="muted small">做多 ' + bt.byDirection.long.samples + ' 次胜率 ' +
    (bt.byDirection.long.winRate == null ? '--' : bt.byDirection.long.winRate + '%') +
    ' · 做空 ' + bt.byDirection.short.samples + ' 次胜率 ' +
    (bt.byDirection.short.winRate == null ? '--' : bt.byDirection.short.winRate + '%') +
    ' · 强信号(≥75) ' + bt.byStrength.strong.samples + ' 次胜率 ' +
    (bt.byStrength.strong.winRate == null ? '--' : bt.byStrength.strong.winRate + '%') + '</p>';
}
function scorecardHTML() {
  var bt = currentSignalBacktest();
  var rows = bt && bt.trades.length ? bt.trades.slice(-12).reverse().map(function (t) {
    return '<div class="alert-item num"><span class="' + (t.direction === '做多' ? 'up' : 'down') + '">' +
      esc(t.direction) + ' ' + (t.strength == null ? '' : Math.round(t.strength)) + '</span>' +
      '<span class="muted">' + (t.time ? dateTimeStr(t.time) : '--') + '</span>' +
      '<span class="muted">入 ' + fmtPrice(t.entry) + ' → 出 ' + fmtPrice(t.exit) + '（' + esc(t.reason) + '）</span>' +
      '<b class="' + cls(t.pnlPct) + '" style="margin-left:auto">' + fmtPct(t.pnlPct) + '</b></div>';
  }).join('') : '<p class="muted small">暂无已完成的历史信号样本。</p>';
  return '<div class="pane-card"><h3>信号成绩单 · ' + esc(state.symbol) + ' ' + esc(state.period) +
    ' <span class="ver-badge">v3.63</span>' + helpBtn('scorecard') + '</h3>' +
    backtestSummaryHTML(bt) + rows +
    '<p class="muted small" style="margin-top:8px">' + esc(bt ? bt.note : '') +
    ' 亏损如实展示，不藏单。</p></div>';
}
async function fetchAdvisorPeriods() {
  var now = Date.now();
  if (v312Cache.periodsSym === state.symbol && now - v312Cache.periodsAt < 60000 &&
      Object.keys(v312Cache.periods).length) return v312Cache.periods;
  var periods = {};
  var want = ['15m', '1h', '4h', '1d'];
  await Promise.all(want.map(async function (p) {
    if (p === state.period && state.candles.length) { periods[p] = state.candles; return; }
    var raw = await safe(function () { return API.getKlines(state.symbol, p, 160); }, null);
    var cs = normCandles(raw);
    if (cs && cs.length) periods[p] = cs;
  }));
  if (!periods[state.period] && state.candles.length) periods[state.period] = state.candles;
  v312Cache.periods = periods; v312Cache.periodsAt = now; v312Cache.periodsSym = state.symbol;
  return periods;
}
async function fetchLiqHeat() {
  var now = Date.now();
  if (v312Cache.liqSym === state.symbol && now - v312Cache.liqAt < 180000) return v312Cache.liq;
  var liq = null;
  if (window.SmartMoney && SmartMoney.getLiquidationHeatmap) {
    liq = await safe(function () { return SmartMoney.getLiquidationHeatmap(state.symbol, { sample: 50 }); }, null);
  }
  v312Cache.liq = liq; v312Cache.liqAt = now; v312Cache.liqSym = state.symbol;
  return liq;
}
function largeTradeNet() {
  var net = 0, any = false;
  state.trades.forEach(function (x) {
    if (x.usd >= settings.largeUsd) { any = true; net += x.side === 'buy' ? x.usd : -x.usd; }
  });
  return any ? net : null;
}
async function renderAdvisor() {
  var el = $('bp-advisor'); if (!el) return;
  if (!window.CRV312) { el.innerHTML = naBox('AI参谋模块'); return; }
  if (!el.innerHTML) el.innerHTML = skeleton(6);
  var sym = state.symbol;
  var periods = await fetchAdvisorPeriods();
  var liq = await fetchLiqHeat();
  if (sym !== state.symbol) return; /* 切币后旧结果不覆盖 */
  var t = state.tickers[sym] || {};
  var fi = fundingInfo(state.deriv || {}, t);
  var bt = currentSignalBacktest();
  var pos = [];
  try { pos = positionsOf(copyState()).map(function (p) {
    return { symbol: String(pick(p, ['symbol', 'coin']) || '').toUpperCase(),
      unrealizedPnl: num(pick(p, ['unrealizedPnl', 'uPnl', 'pnl', 'profit'])) }; }); } catch (e) {}
  var liqIn = null;
  if (liq && !liq.error && liq.buckets && liq.buckets.length) {
    liqIn = { nearestLongDistPct: liq.nearestLongLiq ? liq.nearestLongLiq.distancePct : null,
      nearestShortDistPct: liq.nearestShortLiq ? liq.nearestShortLiq.distancePct : null };
  }
  var adv = CRV312.advisor({ symbol: sym, price: t.price, periods: periods,
    consensusScore: state.consensus && state.consensus.score,
    consensusLongPct: state.consensus && state.consensus.longPct,
    fundingAnnualPct: fi && fi.annualPct, liquidation: liqIn,
    oiChangePct: num(pick(state.deriv || {}, ['oiChangePct', 'openInterestChangePct'])),
    positions: pos, backtest: bt, riskScore: signalScores().risk });
  var vol = CRV312.volatilityStats(periods['1h'] || state.candles);
  var radar = CRV312.riskRadar({ fundingAnnualPct: fi && fi.annualPct, volatility: vol,
    liqBuckets: liq && liq.buckets, price: t.price,
    oiChangePct: num(pick(state.deriv || {}, ['oiChangePct', 'openInterestChangePct'])),
    transfer: { available: false }, largeTradeNetUsd: largeTradeNet(),
    change24hPct: t.change });
  var conf = adv.confidence;
  var t0 = performance.now();
  el.innerHTML =
    '<div class="pane-grid adv-grid">' +
    '<div class="pane-card adv-main"><h3>AI 参谋 · ' + esc(sym) + ' <span class="ver-badge">v3.63</span>' +
    helpBtn('advisor') + '<span class="tag ' + (adv.composite > 10 ? 'on' : adv.composite < -10 ? 'off' : '') + '">' +
    esc(adv.stance) + (adv.composite == null ? '' : ' ' + (adv.composite > 0 ? '+' : '') + adv.composite) + '</span>' +
    '<button class="btn ghost sm" id="btnAdvRefresh" style="margin-left:auto">刷新参谋</button></h3>' +
    '<p class="ana-conclusion">' + esc(adv.plain || '') + '<br>' + esc(adv.conclusion) + '</p>' +
    '<div class="adv-conf">' + gradeBadge(conf.grade) + '<b>置信度 ' + esc(conf.label) + ' · ' + conf.score + ' 分</b>' +
    '<span class="muted small">' + esc(conf.reasons.join('；')) + '</span></div>' +
    '<div class="adv-evidence">' + adv.evidence.map(function (e) {
      return '<div class="alert-item"><span class="tag">' + esc(e.name) + '</span><span>' + esc(e.text) + '</span></div>';
    }).join('') + (adv.missing.length
      ? '<p class="muted small">数据不足（未编造）：缺 ' + esc(adv.missing.join('、')) + '</p>' : '') + '</div>' +
    '<div class="adv-scenarios">' +
    '<div class="adv-scen up-box"><b>突破剧本</b><p>' + esc(adv.scenarios.breakout.text) + '</p></div>' +
    '<div class="adv-scen down-box"><b>跌破剧本</b><p>' + esc(adv.scenarios.breakdown.text) + '</p></div></div>' +
    '<p class="ana-line"><b>' + esc(adv.simPosition.text) + '</b>' +
    (adv.simPosition.notes.length ? '（' + esc(adv.simPosition.notes.join('；')) + '）' : '') +
    '<br><span class="muted small">失效条件：' + esc(adv.invalidation) + '。' + esc(adv.note) + '</span></p>' +
    '<div class="btn-row"><button class="btn sm" id="btnAdvAsk">问 Amani 深挖</button>' +
    '<button class="btn ghost sm" id="btnAdvScore">看信号成绩单</button>' +
    '<button class="btn ghost sm" id="btnAdvPaper">去模拟跟单</button></div></div>' +
    '<div class="pane-card"><h3>风险雷达 · ' + esc(sym) + helpBtn('risk-radar') +
    '<span class="tag ' + (radar.level === 3 ? 'risk-hi' : radar.level === 2 ? 'risk-mid' : 'on') + '">' +
    esc(radar.levelLabel) + (radar.score == null ? '' : ' · ' + radar.score) + '</span></h3>' +
    (radar.items.length ? radar.items.map(function (it) {
      return '<div class="alert-item risk-item l' + it.level + '"><span class="anomaly-lvl l' + it.level + '">' +
        ['一般', '需警惕', '高风险'][it.level - 1] + '</span><span><b>' + esc(it.name) + '</b> ' +
        esc(it.value) + '<br><span class="muted small">' + esc(it.text) + '</span></span></div>';
    }).join('') : '<p class="muted small">风险数据暂不可用，稍后自动重试。</p>') +
    (radar.degraded.length ? '<p class="muted small" style="margin-top:8px">降级说明：' +
      esc(radar.degraded.join('；')) + '</p>' : '') +
    '<p class="muted small">' + esc(radar.note) + '</p></div>' +
    scorecardHTML() +
    '</div>';
  if (perfMeter) perfMeter.record('advisor', performance.now() - t0);
  onEl('btnAdvRefresh', function () {
    v312Cache.periodsAt = 0; v312Cache.liqAt = 0; v312Cache.btKey = '';
    el.innerHTML = skeleton(6); renderAdvisor(); toast('参谋重新计算中…');
  });
  onEl('btnAdvAsk', function () { openAgent(); });
  onEl('btnAdvPaper', function () { setBottomTab('paper'); });
  onEl('btnAdvScore', function () {
    var cards = el.querySelectorAll('.pane-card');
    if (cards.length > 2) cards[2].scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}
function openAdvisor() {
  if (isMobile()) setMobileTab('order');
  setBottomTab('advisor');
}
/* 聪明钱 2.0：分级榜 + 组合回测 + 共识时间线 + 异动分级 */
function recordConsensusSnapshot() {
  if (!state.consensus || state.consensus.score == null) return;
  var all = load('chainradar.consHistory.v312', {});
  var list = all[state.symbol] || [];
  var now = Date.now();
  var last = list[list.length - 1];
  if (last && now - last.time < 5 * 60e3 && Math.abs(last.score - state.consensus.score) < 3) return;
  list.push({ time: now, score: Math.round(state.consensus.score),
    longPct: state.consensus.longPct == null ? null : Math.round(state.consensus.longPct) });
  all[state.symbol] = list.slice(-200);
  save('chainradar.consHistory.v312', all);
}
function renderSmart2() {
  var el = $('smart2'); if (!el || !window.CRV312) return;
  if (renderGate312 && !renderGate312.should('smart2')) return;
  var graded = state.leaders.slice(0, 60).map(function (l) {
    return { leader: l, g: CRV312.gradeAddress(l) };
  }).sort(function (a, b) { return b.g.score - a.g.score; }).slice(0, 12);
  var sel = v312Cache.comboSel || [];
  var hist = load('chainradar.consHistory.v312', {})[state.symbol] || [];
  var tl = CRV312.consensusTimeline(hist);
  var combo = v312Cache.comboResult;
  el.innerHTML =
    '<div class="pane-card smart2-card"><h3>聪明钱 2.0 · 地址分级 / 组合回测 / 共识时间线 ' +
    '<span class="ver-badge">v3.63</span>' + helpBtn('smart2') +
    '<span class="muted small">勾选地址做组合跟单模拟回测（等权、扣费滑）</span></h3>' +
    (graded.length ? '<div class="smart2-grades">' + graded.map(function (x) {
      var a = x.leader.address, checked = sel.indexOf(a) >= 0;
      return '<label class="grade-row"><input type="checkbox" data-combo-addr="' + esc(a) + '"' +
        (checked ? ' checked' : '') + '>' + gradeBadge(x.g.grade) +
        '<span class="num">' + esc(shortAddr(a)) + '</span>' +
        '<span class="muted small">' + esc(x.g.tags.join(' · ') || x.g.followAdvice) + '</span>' +
        '<span class="muted small grade-reason">' + esc(x.g.reasons.slice(0, 2).join('；')) + '</span>' +
        '<b class="num" style="margin-left:auto">' + x.g.score + '</b></label>';
    }).join('') + '</div>'
      : '<p class="muted small">排行榜数据加载中/接口限流，分级暂不可用，稍后自动重试（不空白、不编造）。</p>') +
    '<div class="btn-row" style="margin-top:10px">' +
    '<button class="btn sm" id="btnComboRun">组合跟单模拟回测（已选 ' + sel.length + ' 个）</button>' +
    '<button class="btn ghost sm" id="btnComboTop">一键选 S/A 级</button>' +
    '<button class="btn ghost sm" id="btnComboClear">清空选择</button></div>' +
    '<div id="comboResult">' + (combo
      ? '<div class="ana-stats num" style="margin-top:10px">' +
        '<span>组合地址 <b>' + combo.addresses + '</b></span>' +
        '<span>已配对样本 <b>' + combo.samples + '</b> 笔</span>' +
        '<span>胜率 <b>' + (combo.winRate == null ? '--' : combo.winRate + '%') + '</b></span>' +
        '<span>盈 <b class="up">' + combo.wins + '</b> / 亏 <b class="down">' + combo.losses + '</b></span>' +
        '<span>模拟盈亏 <b class="' + cls(combo.totalPnlUsd) + '">' + fmtUsd(combo.totalPnlUsd) + '</b></span>' +
        '<span>最大回撤 <b class="down">' + combo.maxDrawdownPct + '%</b></span>' +
        '<span>未平仓 <b>' + combo.pending + '</b> 笔（不计胜率）</span></div>' +
        (combo.perAddress.length ? '<p class="muted small">' + combo.perAddress.slice(0, 6).map(function (p) {
          return esc(shortAddr(p.address)) + ' ' + p.samples + '笔 ' + fmtUsd(p.pnlUsd);
        }).join(' · ') + '</p>' : '') +
        '<p class="muted small">' + esc(combo.note) + '</p>'
      : '<p class="muted small" style="margin-top:8px">回测用当前币种聪明钱开平标记配对；样本不足会如实显示 0，不编造收益。</p>') +
    '</div>' +
    '<h3 style="margin-top:14px">共识变化时间线 · ' + esc(state.symbol) +
    '<span class="muted small">快照 ' + tl.samples + ' 个 · 翻转 ' + tl.flips + ' 次' +
    (tl.velocityPerHour == null ? '' : ' · 变化速度 ' + tl.velocityPerHour + '/小时') + '</span></h3>' +
    (tl.points.length ? '<div class="cons-timeline">' + tl.points.slice().reverse().slice(0, 10).map(function (p) {
      return '<div class="alert-item num"><span class="muted">' + dateTimeStr(p.time) + '</span>' +
        '<span class="' + cls(p.score) + '">' + esc(p.text) + '</span>' +
        (p.flip ? '<span class="tag risk-mid">翻转</span>' : '') + '</div>';
    }).join('') + '</div>'
      : '<p class="muted small">' + esc(tl.note || '暂无共识快照。') + '</p>') +
    '<p class="muted small" style="margin-top:8px">异动分级：一般（仅列表）/ 重要（提醒中心+角标）/ ' +
    '紧急（横幅+声音/震动+系统通知），按金额倍数、共识翻转、关注地址与价格异动综合判定。</p></div>';
  $$('#smart2 [data-combo-addr]').forEach(function (cb) {
    cb.onchange = function () {
      var a = cb.dataset.comboAddr;
      var list = (v312Cache.comboSel || []).slice();
      if (cb.checked && list.indexOf(a) < 0) list.push(a);
      if (!cb.checked) list = list.filter(function (x) { return x !== a; });
      v312Cache.comboSel = list; save('chainradar.comboSel.v312', list);
      renderGate312 && renderGate312.reset(); renderSmart2();
    };
  });
  onEl('btnComboTop', function () {
    v312Cache.comboSel = graded.filter(function (x) { return x.g.grade === 'S' || x.g.grade === 'A'; })
      .map(function (x) { return x.leader.address; });
    save('chainradar.comboSel.v312', v312Cache.comboSel);
    renderGate312 && renderGate312.reset(); renderSmart2();
    toast('已选 S/A 级地址 ' + v312Cache.comboSel.length + ' 个');
  });
  onEl('btnComboClear', function () {
    v312Cache.comboSel = []; v312Cache.comboResult = null;
    save('chainradar.comboSel.v312', []);
    renderGate312 && renderGate312.reset(); renderSmart2();
  });
  onEl('btnComboRun', function () {
    var list = v312Cache.comboSel || [];
    if (!list.length) { toast('先勾选至少一个地址，或点「一键选 S/A 级」'); return; }
    var paired = CRV312.pairOpenClose(state.markers || []);
    v312Cache.comboResult = CRV312.comboBacktest(list, paired.events, { marginUsd: 100, leverage: 3 });
    v312Cache.comboResult.pending += paired.openCount;
    renderGate312 && renderGate312.reset(); renderSmart2();
    toast('组合回测完成：样本 ' + v312Cache.comboResult.samples + ' 笔');
  });
}
/* 新手引导（非阻塞底部卡片，不遮 K 线） */
function showOnboarding(force) {
  if (!window.CRV312) return;
  if (!force && load('chainradar.onboard.v312', null)) return;
  var old = $('onboardCard'); if (old) old.remove();
  var step = 0;
  var card = document.createElement('div');
  card.id = 'onboardCard'; card.className = 'onboard-card';
  card.setAttribute('role', 'dialog'); card.setAttribute('aria-label', '新手引导');
  document.body.appendChild(card);
  function paint() {
    var s = CRV312.ONBOARD_STEPS[step];
    card.innerHTML = '<div class="onboard-head"><b>新手引导 <span class="ver-badge">v3.63</span></b>' +
      '<span class="muted small">' + (step + 1) + ' / ' + CRV312.ONBOARD_STEPS.length + '</span>' +
      '<button class="icon-btn sm" id="onboardSkip" aria-label="跳过引导">✕</button></div>' +
      '<h3>' + esc(s.title) + '</h3><p>' + esc(s.text) + '</p>' +
      '<div class="btn-row"><button class="btn ghost sm" id="onboardPrev"' + (step === 0 ? ' disabled' : '') + '>上一步</button>' +
      '<button class="btn sm" id="onboardNext">' + (step === CRV312.ONBOARD_STEPS.length - 1 ? '开始使用' : '下一步') + '</button>' +
      '<button class="btn ghost sm" id="onboardHelp">功能百科</button></div>';
    onEl('onboardSkip', done);
    onEl('onboardPrev', function () { if (step > 0) { step--; paint(); } });
    onEl('onboardNext', function () {
      if (step >= CRV312.ONBOARD_STEPS.length - 1) done(); else { step++; paint(); }
    });
    onEl('onboardHelp', function () { done(); openHelp(null); });
  }
  function done() { save('chainradar.onboard.v312', { doneAt: Date.now() }); card.remove(); }
  paint();
}
/* 更新日志 / 意见反馈弹窗 */
function openSheetModal(id, title, bodyHTML) {
  var m = $(id);
  if (!m) {
    m = document.createElement('div'); m.id = id;
    m.innerHTML = '<div class="ai-sheet" role="dialog" aria-label="' + esc(title) + '">' +
      '<div class="drawer-head"><h2>' + esc(title) + ' <span class="ver-badge">v3.63</span></h2>' +
      '<button class="icon-btn" data-close-sheet aria-label="关闭"><svg class="ic"><use href="#i-x"/></svg></button></div>' +
      '<div class="ai-detail-body" data-sheet-body></div></div>';
    document.body.appendChild(m);
    m.addEventListener('click', function (e) { if (e.target === m) m.classList.remove('open'); });
    m.querySelector('[data-close-sheet]').onclick = function () { m.classList.remove('open'); };
  }
  m.querySelector('[data-sheet-body]').innerHTML = bodyHTML;
  m.classList.add('open');
  return m;
}
function openChangelog() {
  if (!window.CRV312) return;
  openSheetModal('changelogModal', '更新日志', CRV312.CHANGELOG.map(function (c) {
    return '<div class="pane-card" style="margin-bottom:10px"><h3>v' + esc(c.version) +
      ' <span class="muted small">' + esc(c.date) + '</span></h3><ul class="changelog-list">' +
      c.items.map(function (i) { return '<li>' + esc(i) + '</li>'; }).join('') + '</ul></div>';
  }).join(''));
}
function openFeedback() {
  var m = openSheetModal('feedbackModal', '意见反馈',
    '<p class="muted small">写清币种、页面和期望，Amani 下一版按反馈优化。不要写密钥/密码；内容只存本机，分享前自动脱敏。</p>' +
    '<div class="kv" style="margin:10px 0"><span>分类</span><select id="fbCategory">' +
    '<option>功能建议</option><option>界面不好用</option><option>数据不准</option><option>Bug</option><option>其他</option></select>' +
    '<span>币种/页面</span><input id="fbContext" type="text" placeholder="如 BTC 参谋页" autocomplete="off"></div>' +
    '<textarea id="fbText" rows="5" placeholder="具体说说哪里不好、希望怎么改…" ' +
    'style="width:100%;background:var(--panel2);color:var(--text);border:1px solid var(--border);border-radius:10px;padding:10px"></textarea>' +
    '<div class="btn-row" style="margin-top:10px"><button class="btn sm" id="fbShare">一键分享给 Amani</button>' +
    '<button class="btn ghost sm" id="fbCopy">复制</button>' +
    '<button class="btn ghost sm" id="fbExport">导出文件</button></div>' +
    '<p class="muted small" id="fbMsg"></p>');
  function fbText() {
    var fb = { category: $('fbCategory').value, context: $('fbContext').value.trim(),
      text: $('fbText').value.trim() };
    if (!fb.text) { $('fbMsg').textContent = '先写点内容再发送。'; return null; }
    var list = load('chainradar.feedback.v312', []);
    list.unshift(Object.assign({ at: Date.now() }, fb));
    save('chainradar.feedback.v312', list.slice(0, 50));
    return CRV312.feedbackMarkdown(fb, { time: dateTimeStr(Date.now()) });
  }
  onEl('fbShare', function () { var t = fbText(); if (t) shareToAmani('链上雷达意见反馈（请优化下一版）', t); });
  onEl('fbCopy', function () { var t = fbText(); if (t) copyText(t, '反馈已复制，发给 Amani 即可'); });
  onEl('fbExport', function () { var t = fbText(); if (t) downloadText('链上雷达-意见反馈-v3.62.md', t); });
  return m;
}
function perfSummaryText() {
  if (!perfMeter) return '性能计量不可用';
  var s = perfMeter.summary();
  var parts = ['首屏 ' + (s.firstPaintMs == null ? '--' : Math.round(s.firstPaintMs) + 'ms'),
    '长任务 ' + s.longTasks + ' 次'];
  Object.keys(s.renders).forEach(function (k) {
    parts.push(k + ' p95 ' + s.renders[k].p95Ms + 'ms×' + s.renders[k].count);
  });
  return parts.join(' · ');
}


/* ── v3.14 试用 + 打赏解锁（逻辑不变）（公开版）/ 个人版永久解锁 ──
   edition.js 构建开关：personal 无拦截；public 试用 3 天，
   打赏 ≥1 USDT（Tron TRC20）链上校验后本机解锁。
   打赏自愿支持开发、非投资、不承诺收益；不锁导出/Bug 反馈。 */
var TIP_QR_DATA = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAMYAAADGAQAAAACh4MLwAAABqUlEQVR4nO2YQYreMAyFP8WGWTrQA+Qozg16pKE3c47yH6AgL39QeF040zK0Q6GLxovRIsTR5vEkvWfFxJ/jXD5IwGcGkAMkSQ5FySsANe7HtkCVBEcGusVPnFNgw2ynv55biyJKo1v+zwj+lglqhtP22xB8mDleHnv0PfltCH6LDAgynJsjcrRcRJ8B2wKHmUFNjz33nb6fZrbOgC1TBNCv87n59XI/NuQVSFIUSYqi63g/tgWgtOcKHLaSuwHR9wlqitSCmtTg8oXklTIDb8hJanICRk2jtJjCs5DaoEu6nvIa8/DmSA1qUKECyWfgbRmDkKkBQHKCem5tjlnQW5spSVGapDn6baHvmSNzZHjanh6v53q8+By+AE9DENmSfzXqy/c1vvg0vlCBAIqG3GkKX0Beo7SAKG20HEXTaEgdEjfc4ZrWSXgb4SRp6Ju8zoFtoZuZ5aJzvT7l0Xv3Yxs1HatfHZWVM4u+jT3rcgSSH7bWXGbwhV+7zLl9y323TXLoM9zf3mWiNMBWYgre3vpNklf55fjT6BtAGroxrnOz6Jt9/uP6p8wPJYQkbxA8T9AAAAAASUVORK5CYII=';
function edition() { return window.CR_EDITION === 'personal' ? 'personal' : 'public'; }
function tipState() {
  var st = load('chainradar.tip.v1', {});
  if (!st.firstSeenAt) { st.firstSeenAt = Date.now(); save('chainradar.tip.v1', st); }
  return st;
}
function tipStatus() {
  if (edition() === 'personal') return { phase: 'personal', daysLeft: 0 };
  var st = tipState();
  return window.CRAnalysis.trialStatus(Date.now(), st.firstSeenAt, st.unlockedAt);
}
function tipLocked() { return tipStatus().phase === 'expired'; }
function renderTrialBar() {
  var bar = $('trialBar'); if (!bar) return;
  var s = tipStatus();
  if (s.phase === 'trial') {
    bar.textContent = '试用期还剩 ' + s.daysLeft + ' 天 · 打赏 1U以上金额随意（至少1U）可永久解锁（点此查看）';
    bar.classList.add('show');
  } else if (s.phase === 'expired') {
    bar.textContent = '试用已结束 · 打赏 1U以上金额随意（至少1U）解锁正常使用（点此查看，导出与 Bug 反馈不受限）';
    bar.classList.add('show');
  } else bar.classList.remove('show');
  bar.onclick = function () { openTipModal(); };
}
function openTipModal() {
  var m = $('tipModal');
  if (!m) {
    m = document.createElement('div'); m.id = 'tipModal';
    m.innerHTML = '<div class="ai-sheet" role="dialog" aria-label="打赏解锁">' +
      '<div class="drawer-head"><h2>打赏支持 · 解锁</h2>' +
      '<button class="icon-btn" id="btnTipClose" aria-label="关闭"><svg class="ic"><use href="#i-x"/></svg></button></div>' +
      '<div class="ai-detail-body" id="tipBody"></div></div>';
    document.body.appendChild(m);
    onEl('btnTipClose', function () { if (!tipLocked()) m.classList.remove('open');
      else toast('试用已结束，打赏解锁后可正常使用；导出与 Bug 反馈不受限'); });
    m.addEventListener('click', function (e) { if (e.target === m && !tipLocked()) m.classList.remove('open'); });
  }
  var s = tipStatus(), A = window.CRAnalysis;
  var head = s.phase === 'personal'
    ? '<p>个人版永久解锁，无打赏限制。打赏入口保留，自愿支持开发。</p>'
    : s.phase === 'unlocked' ? '<p>已解锁，感谢支持！</p>'
    : s.phase === 'trial' ? '<p>试用期还剩 <b>' + s.daysLeft + ' 天</b>。打赏 <b>1U以上金额随意（至少1U）</b> 可永久解锁本机正常使用。</p>'
    : '<p>试用已结束。打赏 <b>1U以上金额随意（至少1U）</b> 解锁本机正常使用；数据导出与 Bug 反馈不受限。</p>';
  $('tipBody').innerHTML = head +
    '<div class="tip-benefits"><div><b>解锁后可用</b><span>AI参谋 · 信号成绩单 · 聪明钱2.0 · 风险雷达 · 全部行情/跟单/下单工具</span></div>' +
    '<div><b>三步完成</b><span>1 选 Tron(TRC20) 网络转 1U以上金额随意（至少1U） → 2 回来点「已打赏，校验解锁」→ 3 链上确认后本机永久解锁</span></div>' +
    '<div><b>说明</b><span>打赏自愿支持开发，非投资、不承诺收益；导出与 Bug 反馈永不受限；换设备需重新校验</span></div></div>' +
    '<p class="muted small">网络：Tron (TRC20) · 币种：USDT。请务必选 TRC20 网络，错链资产无法找回。' +
    '打赏是自愿支持开发，不是投资，不承诺任何收益；解锁为本机标记，换设备需重新校验。</p>' +
    '<img class="tip-qr" alt="USDT TRC20 打赏二维码" src="' + TIP_QR_DATA + '">' +
    '<div class="tip-addr num">' + esc(A.TIP_ADDRESS) + '</div>' +
    '<div class="btn-row" style="justify-content:center;margin-top:10px">' +
    '<button class="btn sm" id="btnTipCopy">复制地址</button>' +
    '<button class="btn sm" id="btnTipCheck">已打赏，校验解锁</button>' +
    '<button class="btn ghost sm" id="btnTipBug">Bug 反馈</button></div>' +
    '<div class="btn-row" style="justify-content:center;margin-top:8px">' +
    '<input id="tipPassword" type="password" placeholder="解锁密码（测试用）" autocomplete="off" ' +
    'style="background:var(--panel2);color:var(--text);border:1px solid var(--border);border-radius:8px;padding:7px 9px">' +
    '<button class="btn ghost sm" id="btnTipPassword">密码解锁</button></div>' +
    '<p class="muted small" id="tipMsg"></p>';
  onEl('btnTipCopy', function () {
    var done = function () { toast('打赏地址已复制'); };
    if (navigator.clipboard && navigator.clipboard.writeText)
      navigator.clipboard.writeText(A.TIP_ADDRESS).then(done, function () { toast(A.TIP_ADDRESS); });
    else toast(A.TIP_ADDRESS);
  });
  onEl('btnTipBug', function () { m.classList.remove('open'); openAnalysis('bug'); });
  onEl('btnTipCheck', function () { checkTipUnlock(); });
  onEl('btnTipPassword', function () { checkTipPassword(); });
  m.classList.add('open');
}
function checkTipUnlock() {
  var msg = $('tipMsg'), A = window.CRAnalysis, st = tipState();
  if (msg) msg.textContent = '正在查 Tron 链上入账…';
  var since = (st.firstSeenAt || Date.now()) - 3600000;
  var url = 'https://api.trongrid.io/v1/accounts/' + A.TIP_ADDRESS +
    '/transactions/trc20?limit=50&contract_address=' + A.TIP_USDT_CONTRACT +
    '&min_timestamp=' + since;
  fetch(url).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(function (json) {
      var res = A.parseTronUsdtIncoming(json, A.TIP_ADDRESS, since);
      if (res.enough) {
        st.unlockedAt = Date.now(); st.unlockedTx = res.txs.length ? res.txs[0].txid : null;
        save('chainradar.tip.v1', st);
        renderTrialBar();
        if (msg) msg.textContent = '校验通过：已入账 ' + res.totalUsdt.toFixed(2) + ' USDT，本机已解锁，感谢支持！';
        toast('已解锁，感谢支持');
        setTimeout(function () { var m = $('tipModal'); if (m) m.classList.remove('open'); }, 1200);
      } else if (msg) {
        msg.textContent = '暂未查到 1U以上入账（至少1U）（查到 ' + res.totalUsdt.toFixed(2) +
          ' USDT）。链上确认可能需要几分钟，打赏后稍等再点校验；确认网络选的是 Tron (TRC20)。';
      }
    }).catch(function (e) {
      if (msg) msg.textContent = '校验请求失败（' + ((e && e.message) || e) +
        '），网络恢复后可重试；已打赏不会丢失，稍后点「已打赏，校验解锁」即可。';
    });
}
function checkTipPassword() {
  var input = $('tipPassword'), msg = $('tipMsg');
  var pw = input ? input.value.trim() : '';
  if (!pw) { if (msg) msg.textContent = '请输入解锁密码。'; return; }
  var done = function (hex) {
    if (hex === window.CRAnalysis.TIP_PASSWORD_SHA256) {
      var st = tipState(); st.unlockedAt = Date.now(); st.unlockedBy = 'password';
      save('chainradar.tip.v1', st); renderTrialBar();
      if (msg) msg.textContent = '密码正确，本机已永久解锁。';
      toast('已解锁');
      setTimeout(function () { var m = $('tipModal'); if (m) m.classList.remove('open'); }, 900);
    } else if (msg) msg.textContent = '密码不正确。';
  };
  if (window.crypto && crypto.subtle && crypto.subtle.digest) {
    crypto.subtle.digest('SHA-256', new TextEncoder().encode(pw)).then(function (buf) {
      done(Array.prototype.map.call(new Uint8Array(buf), function (b) {
        return ('0' + b.toString(16)).slice(-2); }).join(''));
    }).catch(function () { if (msg) msg.textContent = '校验失败，请重试。'; });
  } else if (msg) msg.textContent = '当前环境不支持密码校验，请用打赏校验。';
}
function tipGuard(tab) {
  if (!tipLocked()) return true;
  if (tab === 'analysis' || tab === 'mine') return true; // 导出/Bug 反馈不锁
  openTipModal();
  return false;
}
function initTip() {
  renderTrialBar();
  if (tipLocked()) setTimeout(openTipModal, 800);
}
/* v3.14 组合筛选控件绑定：条件保存到本地，下次打开还在 */
/* v3.51 一键清除全部行情筛选：组合条件+隐藏中性+搜索词，防筛选后0个找不到原因 */
window.clearSymbolFilters = function () {
  state.comboFilter = {}; state.exchangeFilter = '全部'; state.hideNeutral = false;
  if ($('leftSearch')) $('leftSearch').value = '';
  persist(); initComboFilter(); renderExchangeChips(state.poolSources); renderSymbolList();
  toast('已清除全部筛选，显示全部币种');
};
function initComboFilter() {
  var f = window.CRAnalysis.normalizeComboFilter(state.comboFilter);
  state.comboFilter = f;
  var set = function (id, v) { var el = $(id); if (el) el.value = v; };
  set('cfDir', f.dir); set('cfStrength', String(f.minStrength));
  set('cfVolume', String(f.minVolumeUsd));
  set('cfChgMin', f.changeMin == null ? '' : f.changeMin);
  set('cfChgMax', f.changeMax == null ? '' : f.changeMax);
  if ($('cfWatch')) $('cfWatch').checked = !!f.watchOnly;
  var apply = function () {
    state.comboFilter = window.CRAnalysis.normalizeComboFilter({
      dir: $('cfDir') ? $('cfDir').value : 'all',
      minStrength: $('cfStrength') ? Number($('cfStrength').value) : 0,
      minVolumeUsd: $('cfVolume') ? Number($('cfVolume').value) : 0,
      changeMin: $('cfChgMin') && $('cfChgMin').value !== '' ? Number($('cfChgMin').value) : null,
      changeMax: $('cfChgMax') && $('cfChgMax').value !== '' ? Number($('cfChgMax').value) : null,
      exchanges: (state.comboFilter && state.comboFilter.exchanges) || [],
      watchOnly: !!($('cfWatch') && $('cfWatch').checked)
    });
    persist(); renderSymbolList();
  };
  ['cfDir', 'cfStrength', 'cfVolume', 'cfWatch'].forEach(function (id) {
    if ($(id)) $(id).onchange = apply;
  });
  ['cfChgMin', 'cfChgMax'].forEach(function (id) {
    if ($(id)) { $(id).onchange = apply; $(id).oninput = apply; }
  });
  onEl('cfClear', function () { window.clearSymbolFilters(); });
}


/* ── v3.51 软件内自动更新 ──
   启动后自动查 GitHub 最新正式版（Releases），有新版顶部横幅一键下载
   对应平台安装包（安卓 .apk / Windows .exe）；Release 暂无时退到
   CHANGELOG 版本检测，提示并打开下载页。安卓/Windows 都需用户点一下
   安装确认（系统不允许静默覆盖），其余全自动：检查、比对、选包、下载。
   稍后=本次关横幅下次再提醒；跳过此版=不再提醒这一版。 */
var APP_VERSION = '3.63';
var UPDATE_REPO = 'jjjj2023/chain-radar';
function cmpVersion(a, b) {
  var pa = String(a || '').replace(/^v/i, '').split('.').map(function (x) { return parseInt(x, 10) || 0; });
  var pb = String(b || '').replace(/^v/i, '').split('.').map(function (x) { return parseInt(x, 10) || 0; });
  for (var i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
  }
  return 0;
}
function updatePlatform() {
  if (window.ChainRadarDesktop) return 'windows';
  if (window.ChainRadarNative || /Android/i.test(navigator.userAgent || '')) return 'android';
  return /Windows/i.test(navigator.userAgent || '') ? 'windows' : 'android';
}
function fetchJsonTimeout(url, ms) {
  return new Promise(function (resolve, reject) {
    var done = false;
    var t = setTimeout(function () { if (!done) { done = true; reject(new Error('timeout')); } }, ms || 10000);
    fetch(url, { headers: { 'Accept': 'application/vnd.github+json' } })
      .then(function (r) { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
      .then(function (j) { if (!done) { done = true; clearTimeout(t); resolve(j); } })
      .catch(function (e) { if (!done) { done = true; clearTimeout(t); reject(e); } });
  });
}
function showUpdateBar(info) {
  ensureSideStack();
  var bar = $('updateBar'); if (!bar) return;
  var plat = updatePlatform();
  var dlLabel = info.downloadUrl
    ? ('立即下载' + (plat === 'windows' ? '电脑版' : 'App版') + ' v' + info.version)
    : '去下载页';
  bar.innerHTML = '<b>发现新版本 v' + esc(info.version) + '</b>' +
    '<span>当前 v' + APP_VERSION + '，点下载后覆盖安装即可，模型和设置不丢。</span>' +
    (info.notes ? '<span class="ub-notes">' + esc(info.notes) + '</span>' : '') +
    '<button class="btn sm" id="ubDownload">' + dlLabel + '</button>' +
    '<button class="btn ghost sm" id="ubLater">稍后</button>' +
    '<button class="btn ghost sm" id="ubSkip">跳过此版</button>';
  bar.hidden = false;
  onEl('ubDownload', function () {
    window.open(info.downloadUrl || ('https://github.com/' + UPDATE_REPO + '/releases'), '_blank');
    toast('已开始下载新版，下载完点开覆盖安装即可');
  });
  onEl('ubLater', function () { bar.hidden = true; });
  onEl('ubSkip', function () {
    try { localStorage.setItem('chainradar.update.skip', info.version); } catch (e) {}
    bar.hidden = true; toast('已跳过 v' + info.version + '，再有更新版还会提醒');
  });
}
async function checkForUpdate(manual) {
  var last = 0, skip = '';
  try { last = Number(localStorage.getItem('chainradar.update.lastCheck') || 0);
    skip = localStorage.getItem('chainradar.update.skip') || ''; } catch (e) {}
  if (!manual && Date.now() - last < 6 * 3600 * 1000) return;
  try { localStorage.setItem('chainradar.update.lastCheck', String(Date.now())); } catch (e) {}
  if (manual) toast('正在检查更新…');
  var info = null;
  try {
    var rel = await fetchJsonTimeout('https://api.github.com/repos/' + UPDATE_REPO + '/releases/latest', 10000);
    var ver = String(rel.tag_name || '').replace(/^v/i, '');
    if (ver) {
      var plat = updatePlatform(), ext = plat === 'windows' ? '.exe' : '.apk';
      var asset = (rel.assets || []).filter(function (a) {
        return String(a.name || '').toLowerCase().slice(-ext.length) === ext; })[0];
      info = { version: ver, downloadUrl: asset ? asset.browser_download_url : null,
        notes: String(rel.name || '').slice(0, 80) };
    }
  } catch (e) { /* 无 Release/网络失败：退到 CHANGELOG 版本检测 */ }
  if (!info) {
    try {
      var r = await fetch('https://raw.githubusercontent.com/' + UPDATE_REPO + '/main/CHANGELOG.md');
      if (r.ok) {
        var m = (await r.text()).match(/v(\d+\.\d+(?:\.\d+)?)/);
        if (m) info = { version: m[1], downloadUrl: null, notes: '新版安装包在下载页' };
      }
    } catch (e2) {}
  }
  if (!info) { if (manual) toast('检查更新失败：网络不通，稍后再试'); return; }
  if (cmpVersion(info.version, APP_VERSION) > 0) {
    if (!manual && skip === info.version) return;
    showUpdateBar(info);
  } else if (manual) toast('已是最新版 v' + APP_VERSION);
}
window.checkForUpdate = checkForUpdate; window.showUpdateBar = showUpdateBar; window.cmpVersion = cmpVersion;
function initAutoUpdate() {
  setTimeout(function () { checkForUpdate(false); }, 8000);
  setInterval(function () { checkForUpdate(false); }, 6 * 3600 * 1000);
}

function init() {
  try { bindHuntBoard(); } catch (e) {}
  try { launchInit(); } catch (e) {} try { wickInit(); } catch (e) {} try { extremeInit(); } catch (e) {}
  window.__crBooted = true; var _br = document.getElementById('crBootRetry'); if (_br) _br.remove();
  if (window.CRFeedback) CRFeedback.installCrashPrompt(showCrashFeedback);
  applyColors(); applyTheme(); initLayoutUI(); bindEvents(); initComboFilter(); initTip(); initAutoUpdate(); autoStartAutoSim();
  setInterval(function () { var c = $('sbClock'); if (c) c.textContent = timeStr(Date.now()); }, 1000);
  /* 实时流订阅（新数据模块提供时启用，缺失走轮询） */
  API.subscribe(function (msg) {
    try { var sym = String(pick(msg || {}, ['symbol', 'coin']) || '').toUpperCase();
      var px = num(pick(msg || {}, ['price', 'last', 'px', 'close']));
      if (sym && px != null && state.tickers[sym]) {
        state.prevPrices[sym] = state.tickers[sym].price;
        state.tickers[sym].price = px;
        if (sym === state.symbol) { renderHeader();
          var lc = state.candles[state.candles.length - 1];
          if (lc) { lc.close = px; if (px > lc.high) lc.high = px; if (px < lc.low) lc.low = px; }
          liveSignalTick(px); }
        paintSymbolWindow();
        var one = {}; one[sym] = px; copyPushPrices(one); /* WS tick 喂跟单引擎，1 秒节流 */
        checkPriceAlerts(); }
      renderConnPill(); } catch (e) {}
  });
  $$('#leftSeg button').forEach(function (b) { b.classList.toggle('on', b.dataset.seg === state.leftSeg); });
  $('symbolList').innerHTML = skeleton(8);
  $('consensusBox').innerHTML = skeleton(3);
  $('orderBook').innerHTML = skeleton(8);
  $('tradeTape').innerHTML = skeleton(8);
  $('leaderBody').innerHTML = '<tr><td colspan="8">' + skeleton(6) + '</td></tr>';
  $('anomalyList').innerHTML = skeleton(3);
  if ($('bp-flow')) $('bp-flow').innerHTML = skeleton(5);
  fillSubSelects(); setLayout(state.layout);
  setView('home');
  if (isMobile()) setMobileTab('home');
  bindSubtabs(); bindGotoButtons(document); otSetPolling(false);
  helpInit(); otInit();
  if (perfMeter) requestAnimationFrame(function () { perfMeter.markFirstPaint(); });
  try {
    if (window.PerformanceObserver) new PerformanceObserver(function (list) {
      list.getEntries().forEach(function (e) { if (perfMeter) perfMeter.record('longtask', e.duration); });
    }).observe({ entryTypes: ['longtask'] });
  } catch (e) {}
  setTimeout(function () { showOnboarding(false); }, 1200);
  var cm0 = copyMod();
  if (cm0 && cm0.connection) cm0.connection.connect();
  renderAlertBadges(); renderHealth(); refreshCopyUI(); renderAlertsPane();
  initNativeMonitorUI();
  if (settings.wake) applyWakeLock(true);
  window.addEventListener('chainradar:deeplink', function (e) { handleDeeplink(e && e.detail); });
  /* v3.21 启动先进界面：重数据/全行情扫描延后到首屏绘制后后台加载，
     请求各自带超时，慢网只显示骨架/缓存，不阻塞进入软件。 */
  setTimeout(function () {
    try { refreshAll().then(function () { refreshSmart(); refreshWatchAddrs(); handleDeeplink(); })
      .catch(function () { netToast(); }); } catch (e) {}
    try { startLoops(); startAgentLoop(); } catch (e) {}
  }, 60);
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
})();
