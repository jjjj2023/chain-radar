/* 链上雷达 ChainRadar v3 · 交易 / 跟单 / 风控模块（纯 vanilla，无 CDN）
 * v3 新增：模拟盘完整引擎（账户/保证金/限价·止损挂单/强平模拟/部分平仓/资金费模拟/历史/资金曲线）、
 * 跟单仓位比例可配置、手动真实下单 manualOrder（Binance 合约含测试网+精度过滤；
 * Hyperliquid API wallet EIP-712 L1 签名纯 JS 实现：keccak256+secp256k1+msgpack），均未实盘验证。
 *
 * 接口：window.CopyTrade = {
 *   getState(), paper:{start(config),stop(),getDashboard()},
 *   auto:{configure(cfg),start(opts),stop(),killAll(opts)},
 *   getLogs(), exportLogs(), onSignal(signal),
 *   alerts:{add,remove,list,clear,check}, credentials:{save,unlock,clear,status},
 *   updatePrices(prices), on(event,fn), riskCheck(signal)
 * }
 * signal: {address, coin, side:'long'|'short'|'buy'|'sell', kind, sizeUsd, price, time,
 *          winRate?, leverage?, reason?}（兼容 v1 的 symbol/dir/usd/px 字段）
 *
 * 安全底线（不变）：
 *  - 自动跟单默认关闭、默认模拟（sim）；真实模式必须经二次确认状态机
 *    （UI 负责让用户输入确认词，本模块校验 confirmed + confirmText）；
 *  - API 密钥 AES-GCM 加密、只存本机 localStorage、口令不落盘、绝不上传；
 *    务必在交易所关闭提币权限、只开合约交易权限、绑定 IP 白名单；
 *  - Binance / Hyperliquid 真实下单代码（含测试网）均未实盘验证，界面必须明示；
 *    Hyperliquid 只填 API wallet（agent）私钥，绝不填主钱包私钥（API wallet 不能提币）；
 *  - 一键全停 killAll 最高优先级：停自动+模拟进单、平模拟仓、真实仓标记需手动平；
 *  - 每单下单前风控校验，超限拒绝并记日志；日志完整可导出（CSV/JSON）。
 *  - 模拟跟单地址不限、单数不限；价格/信号提醒不限。
 */
(function (global) {
'use strict';

  /* v3.51 日志保留档位上限：无限制=Infinity，大容量=×4，自动清理=原上限 */
  function logCap(base) {
    try {
      var G = global.CRStorageGuard;
      if (G && typeof localStorage !== 'undefined') return G.capFor(base, G.getMode(localStorage));
    } catch (e) {}
    return base;
  }
/* ================= 基础：存储（浏览器 localStorage / Node 内存兜底） ================= */
var LS = 'chainradar.copytrade.v2', LOGK = 'chainradar.copytrade.log.v2',
    CREDK = 'chainradar.copytrade.cred.v2', ALERTK = 'chainradar.copytrade.alerts.v2';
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
function now() { return Date.now(); }
function uid(p) { return p + now().toString(36) + Math.random().toString(36).slice(2, 8); }
function num(v, d) { if (v == null || v === '') return d; var n = Number(v); return isFinite(n) ? n : d; }
function clone(o) { return JSON.parse(JSON.stringify(o)); }
function today() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); } /* v3.32 本地日期，北京时间午夜换日 */
function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

/* ================= 事件 ================= */
var listeners = {};
function on(ev, fn) {
  (listeners[ev] = listeners[ev] || []).push(fn);
  return function () { listeners[ev] = (listeners[ev] || []).filter(function (f) { return f !== fn; }); };
}
function emit(ev, data) {
  (listeners[ev] || []).slice().forEach(function (f) { try { f(data); } catch (e) {} });
  (listeners['*'] || []).slice().forEach(function (f) { try { f(ev, data); } catch (e) {} });
}

/* ================= 默认配置（风控默认值保守，用户可调） ================= */
var CONFIRM_TEXT = '我确认风险';
/* v3.6 交易安全限额（setConfig/configure 钳制口径，app 标注以此为准）：
 * 杠杆 ≤20x；单笔保证金 ≤$100000；止损 ≤50%（价格变动%，非保证金%）；
 * 止盈 ≤500%（价格%）；最多持仓 ≤50；单日熔断 ≤$100000；
 * 信号时效 5 分钟；去重窗口默认 60 秒；止损后同币信号冷却 15 分钟；
 * 模拟滑点默认 5bps（0.05%）入场/出场各扣一次；资金费假设 0.01%/8h 按持有时长折算。 */
var LIMITS = {
  maxLeverage: 20, maxOrderUsd: 100000, maxStopLossPct: 50, maxTakeProfitPct: 500,
  maxPositions: 50, maxDailyLossLimit: 100000, maxInitialBalance: 10000000,
  signalMaxAgeMs: 300000, dedupWindowMs: 60000, stopCooldownMs: 900000,
  slippageBps: 5, maxSlippageBps: 100, fundingRate8h: 0.0001, fundingIntervalMs: 28800000
};
var STOP_LOSS_BASIS = 'price-pct'; // 止损口径：价格变动 %（不是保证金亏损 %）
/* 引擎模式只有 sim/real。paper/demo->sim，live->real；
 * testnet 不是引擎模式：映射为 real + testnet 标志（下单仍走真实代码路径+测试网端点，
 * 仍需二次确认与解锁密钥，绝不当模拟放行）。未知值返回 ok:false，调用方不得静默切换。 */
function normalizeMode(input) {
  var raw = String(input == null ? '' : input).trim().toLowerCase();
  if (['sim', 'paper', 'demo', 'mock', 'simulation'].indexOf(raw) >= 0)
    return { ok: true, input: raw, mode: 'sim', testnet: false };
  if (['real', 'live', 'mainnet'].indexOf(raw) >= 0)
    return { ok: true, input: raw, mode: 'real', testnet: false };
  if (raw === 'testnet')
    return { ok: true, input: raw, mode: 'real', testnet: true,
      note: 'testnet 不是引擎模式，已映射为 real+testnet 标志，仍需二次确认' };
  return { ok: false, input: raw, mode: null, testnet: false,
    reason: '未知模式「' + raw + '」：引擎模式只有 sim/real（paper->sim，live->real，testnet->real+testnet标志）' };
}
var DEFAULT_RISK = {
  maxOrderUsd: 100,      // 单笔保证金上限 USD
  maxLeverage: 3,        // 杠杆上限（钳制 ≤20）
  maxPositions: 3,       // 最多同时持仓（自动+手动真实+在途占位合并计数）
  maxExposureUsd: 0,     // 总敞口上限 USD（名义价值）；0=派生上限 maxOrderUsd×maxPositions×maxLeverage
  dailyLossLimit: 50,    // 单日熔断 USD（已实现含手动平仓+浮动亏损达到即全停）
  stopLossPct: 5,        // 止损 %（价格变动幅度 price-pct，非保证金%，0=关闭，不建议）
  takeProfitPct: 0,      // 止盈 %（价格变动幅度，0=关闭）
  minSignalUsd: 50000,   // 信号金额门槛 USD
  minWinRate: 50         // 跟单地址胜率门槛 %（信号带 winRate 时才校验）
};
var DEFAULT_PAPER = {
  initialBalance: 10000, orderUsd: 100, sizing: 'fixed', // fixed | proportional
  sizeRatio: 0.01, maxOrderUsd: 1000, leverage: 1, maxLeverage: 1, // leverage/maxLeverage=信号杠杆封顶
  stopLossPct: 5, takeProfitPct: 10, feeRate: 0.0005, // v3.14 模拟止盈10%价格（旧0=不止盈，盈利单回吐）
  dailyLossLimit: 500, // 模拟单日熔断 USD（默认 $500；显式设 0 才关闭）
  slippageBps: LIMITS.slippageBps, fundingRate8h: LIMITS.fundingRate8h,
  stopCooldownMs: LIMITS.stopCooldownMs, stopLossBasis: STOP_LOSS_BASIS,
  filters: { minSizeUsd: 50000, minWinRate: 55, whitelist: [], blacklist: [], coins: [], sides: [] }, // v3.14 模拟过滤收紧（旧0/0噪音单全进，胜率6.5%）
  maintenanceMarginRate: 0.005 // 强平模拟维持保证金率
};
var DEFAULT_COPY = {
  sizing: 'proportional', // proportional=按信号金额×copyRatio | fixed=固定保证金
  copyRatio: 0.01,        // 仓位比例跟随：跟单保证金 = 信号金额 × copyRatio（再受单笔上限封顶）
  fixedMarginUsd: 50, minMarginUsd: 10,
  followClose: true,      // 跟随平仓信号
  followLeverage: true,   // 跟随信号杠杆（仍受杠杆上限封顶）；false 用 leverage 字段
  leverage: 1,
  dedupWindowMs: LIMITS.dedupWindowMs, // 默认 60s：同信号幂等键/同地址同币同向不重复开仓；显式 0 关闭去重
  stopCooldownMs: LIMITS.stopCooldownMs, // 止损/强平后同币信号冷却 15 分钟，防同 tick 重开
  coins: [], sides: []    // 信号过滤：币种/方向白名单（空=不限）
};

function freshState() {
  return {
    version: 3,
    paper: {
      running: false, config: clone(DEFAULT_PAPER), cash: DEFAULT_PAPER.initialBalance,
      realizedPnl: 0, positions: [], orders: [], history: [], equityCurve: [],
      daily: { date: today(), pnl: 0 }, startedAt: null,
      cooldowns: {}, lastFundingAt: null, dailyLossHalted: false
    },
    auto: {
      enabled: false, mode: 'sim', testnet: false, state: 'off', // off|sim-running|real-pending-confirm|real-running|halted|killed
      halted: false, haltReason: '', risk: clone(DEFAULT_RISK),
      whitelist: [], blacklist: [], positions: [], history: [],
      copy: clone(DEFAULT_COPY), cooldowns: {},
      daily: { date: today(), pnl: 0 }, startedAt: null // daily.pnl 含手动真实平仓盈亏（熔断合并统计）
    },
    manual: { positions: [], history: [] }, // 手动真实单记录（与自动跟单分账）
    lastPrices: {} // coin -> {price, t}
  };
}
var S = freshState();
(function restore() {
  var saved = load(LS, null);
  if (saved && (saved.version === 2 || saved.version === 3)) {
    S = Object.assign(freshState(), saved); S.version = 3;
    S.paper = Object.assign(freshState().paper, saved.paper || {});
    S.auto = Object.assign(freshState().auto, saved.auto || {});
    S.manual = Object.assign({ positions: [], history: [] }, saved.manual || {});
    if (!Array.isArray(S.paper.orders)) S.paper.orders = [];
    S.paper.config = Object.assign(clone(DEFAULT_PAPER), S.paper.config || {});
    S.paper.config.filters = Object.assign(clone(DEFAULT_PAPER.filters), (S.paper.config || {}).filters || {});
    S.auto.risk = Object.assign(clone(DEFAULT_RISK), S.auto.risk || {});
    S.auto.copy = Object.assign(clone(DEFAULT_COPY), S.auto.copy || {});
    /* v3.14 迁移：模拟过滤旧默认0/0、止盈0 升为收紧默认（仅当仍为旧默认时） */
    if (!S.paper.config.filters.minSizeUsd) S.paper.config.filters.minSizeUsd = 50000;
    if (!S.paper.config.filters.minWinRate) S.paper.config.filters.minWinRate = 55;
    if (!S.paper.config.takeProfitPct) S.paper.config.takeProfitPct = 10;
    /* v3.6 安全迁移：旧存档 dedupWindowMs=0（旧默认）升为 60s；新字段补默认 */
    if (!S.auto.copy.dedupWindowMs) S.auto.copy.dedupWindowMs = LIMITS.dedupWindowMs;
    if (S.auto.copy.stopCooldownMs == null) S.auto.copy.stopCooldownMs = LIMITS.stopCooldownMs;
    if (!S.paper.cooldowns) S.paper.cooldowns = {};
    if (!S.auto.cooldowns) S.auto.cooldowns = {};
    /* 安全：刷新页面后真实跟单不自动恢复运行，必须重新确认；模拟保持原状态 */
    if (S.auto.mode === 'real' && S.auto.enabled) {
      S.auto.enabled = false; S.auto.state = 'off';
    }
  } else {
    /* v1 迁移：只带风控参数与白名单，不带持仓（避免状态语义混淆） */
    var v1 = load('chainradar.autocopy.v1', null);
    if (v1) {
      if (v1.risk) S.auto.risk = Object.assign(clone(DEFAULT_RISK), v1.risk);
      if (Array.isArray(v1.whitelist)) S.auto.whitelist = v1.whitelist;
    }
  }
})();
var unlockedCred = null; // {exchange, apiKey, apiSecret, testnet} 仅内存，刷新即失效
/* v3.6 并发安全（仅内存）：在途占位先计入持仓数/敞口再下单、失败释放；
 * 信号幂等键在途+去重窗口内重复调用只开一单。刷新后占位自然消失（无在途单）。 */
var pendingReservations = []; // {id, book:'auto'|'manual', coin, marginUsd, notionalUsd, t, key}
var inFlightSignals = {};     // idempotencyKey -> Promise
var seenSignals = {};         // idempotencyKey -> {t, result}
var inFlightManual = {};      // manual idempotencyKey -> Promise
var realCloseInFlight = {};   // positionId -> true（真实平仓防重复发送）
function reserveSlot(book, coin, marginUsd, leverage, key) {
  var r = { id: uid('rsv_'), book: book, coin: coin, marginUsd: marginUsd,
    notionalUsd: marginUsd * leverage, t: now(), key: key || null };
  pendingReservations.push(r);
  return r;
}
function releaseSlot(r) {
  if (!r) return;
  pendingReservations = pendingReservations.filter(function (x) { return x.id !== r.id; });
}
function reservedCount(book) {
  return pendingReservations.filter(function (x) { return !book || x.book === book; }).length;
}
function reservedExposure() {
  return pendingReservations.reduce(function (a, x) { return a + x.notionalUsd; }, 0);
}
function manualUnrealized() {
  return S.manual.positions.reduce(function (a, p) { return a + unrealized(p, markOf(p.coin) || p.entry); }, 0);
}
function exposureCapUsd() {
  var r = S.auto.risk;
  return r.maxExposureUsd > 0 ? r.maxExposureUsd
    : r.maxOrderUsd * r.maxPositions * r.maxLeverage; // 派生上限
}
function realExposureUsd() { // 自动真实+手动真实+在途占位名义价值
  var sum = reservedExposure();
  S.auto.positions.forEach(function (p) { if (p.mode === 'real') sum += p.marginUsd * p.leverage; });
  S.manual.positions.forEach(function (p) { sum += p.marginUsd * p.leverage; });
  return sum;
}
function pruneSeenSignals(windowMs) {
  var cutoff = now() - Math.max(windowMs || LIMITS.dedupWindowMs, LIMITS.dedupWindowMs);
  Object.keys(seenSignals).forEach(function (k) { if (seenSignals[k].t < cutoff) delete seenSignals[k]; });
}

function persist() {
  /* localStorage 配额保护：历史/曲线/日志设高上限（模拟单本身不限量进单） */
  if (S.paper.history.length > logCap(800)) S.paper.history = S.paper.history.slice(-logCap(800)); /* v3.51 日志轮转上限 */
  if (S.paper.equityCurve.length > logCap(500)) S.paper.equityCurve = S.paper.equityCurve.slice(-logCap(500));
  if (S.auto.history.length > logCap(800)) S.auto.history = S.auto.history.slice(-logCap(800));
  if (S.manual && S.manual.history.length > logCap(800)) S.manual.history = S.manual.history.slice(-logCap(800));
  save(LS, S);
}

/* ================= 日志 ================= */
function getLogs(limit, type) {
  var logs = load(LOGK, []);
  /* 日志时间字段统一：每条同时带 t 与 time（同值，ms），旧日志读出时补齐 */
  logs.forEach(function (l) { if (l.time == null) l.time = l.t; if (l.t == null) l.t = l.time; });
  if (type) logs = logs.filter(function (l) { return l.type === type; });
  return limit ? logs.slice(0, limit) : logs;
}
function log(type, msg, extra) {
  var logs = load(LOGK, []);
  var ts = now();
  var entry = { t: ts, time: ts, type: type, msg: msg, extra: extra || null };
  logs.unshift(entry);
  save(LOGK, logs.slice(0, logCap(300)));
  emit('log', entry);
  renderLog();
  return entry;
}
function exportLogs(format, opts) {
  format = (format || 'csv').toLowerCase();
  var logs = getLogs().slice().reverse(); // 时间正序导出
  var content, mime, ext;
  if (format === 'json') {
    content = JSON.stringify(logs, null, 2); mime = 'application/json'; ext = 'json';
  } else {
    content = '\ufeff时间,类型,内容,详情\n' + logs.map(function (l) {
      return new Date(l.t).toISOString() + ',' + l.type + ',"' +
        String(l.msg).replace(/"/g, '""') + '","' +
        (l.extra ? JSON.stringify(l.extra).replace(/"/g, '""') : '') + '"';
    }).join('\n');
    mime = 'text/csv'; ext = 'csv';
  }
  if ((!opts || opts.download !== false) && typeof document !== 'undefined' &&
      typeof Blob !== 'undefined' && typeof URL !== 'undefined' && URL.createObjectURL) {
    try {
      var a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([content], { type: mime }));
      a.download = 'chainradar-copytrade-log.' + ext;
      document.body.appendChild(a); a.click(); a.remove();
    } catch (e) {}
  }
  return content;
}

/* ================= 信号归一化 ================= */
function normalizeSignal(sig) {
  sig = sig || {};
  var sideRaw = String(sig.side || sig.dir || sig.direction || '').toLowerCase();
  var side = null;
  if (['long', 'buy', '做多', '多', 'b'].indexOf(sideRaw) >= 0) side = 'long';
  else if (['short', 'sell', '做空', '空', 's'].indexOf(sideRaw) >= 0) side = 'short';
  var winRate = sig.winRate == null ? null : num(sig.winRate, null);
  if (winRate != null && winRate <= 1) winRate = winRate * 100; // 0~1 -> %
  /* 时间戳：time/timestamp/ts 显式给出才做时效校验（秒级自动转 ms）；
   * 无时间戳兼容旧调用：按到达时刻处理并标 timeAssumed，不因缺时间戳拒绝。 */
  var rawTime = sig.time != null ? sig.time : (sig.timestamp != null ? sig.timestamp : sig.ts);
  var hasTime = rawTime != null && isFinite(Number(rawTime)) && Number(rawTime) > 0;
  var timeMs = hasTime ? Number(rawTime) : now();
  if (hasTime && timeMs < 1e12) timeMs = timeMs * 1000; // 秒 -> ms
  var out = {
    address: String(sig.address || '').toLowerCase(),
    coin: String(sig.coin || sig.symbol || '').toUpperCase().replace(/USDT$/, ''),
    side: side,
    kind: String(sig.kind || 'open').toLowerCase(), // open|close|add|reduce|...
    sizeUsd: num(sig.sizeUsd != null ? sig.sizeUsd : sig.usd, 0),
    price: num(sig.price != null ? sig.price : sig.px, 0),
    time: timeMs, hasTime: hasTime, timeAssumed: !hasTime,
    winRate: winRate,
    leverage: sig.leverage == null ? null : num(sig.leverage, null),
    reason: sig.reason || '',
    idempotencyKey: sig.idempotencyKey || sig.signalId || sig.clientOrderId || sig.id || null
  };
  if (!out.idempotencyKey) {
    /* 无显式键：由信号内容派生（带时间戳含时间；无时间戳同内容在去重窗口内视为同一信号） */
    out.idempotencyKey = ['sig', out.address, out.coin, out.side, out.kind,
      out.sizeUsd, out.price, out.leverage, out.winRate, hasTime ? timeMs : ''].join('|');
  } else out.idempotencyKey = String(out.idempotencyKey);
  return out;
}
function isCloseKind(s) { return /close|reduce|exit|平/.test(s.kind); }

/* ================= 通用持仓数学 ================= */
function dirSign(side) { return side === 'long' ? 1 : -1; }
function unrealized(p, mark) {
  if (!mark || !p.entry) return 0;
  return dirSign(p.side) * (mark - p.entry) / p.entry * p.marginUsd * p.leverage;
}
function stopPriceOf(side, entry, pct) {
  if (!pct) return null;
  return side === 'long' ? entry * (1 - pct / 100) : entry * (1 + pct / 100);
}
function takePriceOf(side, entry, pct) {
  if (!pct) return null;
  return side === 'long' ? entry * (1 + pct / 100) : entry * (1 - pct / 100);
}
function markOf(coin) { var m = S.lastPrices[coin]; return m ? m.price : null; }
function rollDay(bucket) {
  if (bucket.daily.date !== today()) {
    bucket.daily = { date: today(), pnl: 0 };
    /* v3.32 单日熔断次日自动解除；一键全停(killed)不解除 */
    if (bucket.dailyLossHalted) bucket.dailyLossHalted = false;
    if (bucket === S.auto && S.auto.halted && /单日|熔断/.test(S.auto.haltReason || '') &&
        S.auto.state !== 'killed') { S.auto.halted = false; S.auto.haltReason = ''; S.auto.state = 'off'; }
  }
}
function presentPosition(p) {
  var mark = markOf(p.coin) || p.entry;
  var up = unrealized(p, mark);
  var liq = liqPriceOf(p, num(S.paper.config.maintenanceMarginRate, 0.005));
  return Object.assign({}, p, {
    qty: p.entry > 0 ? p.marginUsd * p.leverage / p.entry : 0,
    notionalUsd: p.marginUsd * p.leverage,
    markPrice: mark, unrealizedPnl: up,
    unrealizedPct: p.marginUsd ? up / p.marginUsd * 100 : 0,
    liquidationPrice: isFinite(liq) ? liq : null,
    liquidationDistancePct: isFinite(liq) && mark > 0 ? Math.abs(mark - liq) / mark * 100 : null,
    marginRatioPct: p.marginUsd * p.leverage > 0
      ? (p.marginUsd + up) / (p.marginUsd * p.leverage) * 100 : 0,
    stopLossBasis: STOP_LOSS_BASIS, // 止损为价格变动 %，供 app 标注
    stopDistancePct: p.stopPrice != null && mark > 0 ? Math.abs(mark - p.stopPrice) / mark * 100 : null,
    hlStopLoss: p.hlStopLoss || null, // 'local-only'=HL 无交易所止损、仅本地监控触发平仓
    stopLossMode: p.stopLossMode || (p.stopPrice != null ? 'local-only' : 'none')
  });
}
function isLiquidated(p, mark) {
  var liq = liqPriceOf(p, num(S.paper.config.maintenanceMarginRate, 0.005));
  if (!isFinite(liq) || !(mark > 0)) return false;
  return p.side === 'long' ? mark <= liq : mark >= liq;
}

/* ================= 模拟跟单 Paper ================= */
/* 模拟 setConfig 钳制：杠杆≤20x、单笔/上限≤$100000、止损≤50%（价格%）、止盈≤500%、
 * 初始资金≤$10000000、滑点≤100bps、资金费率 8h 假设钳制 ±1%。 */
function clamp(v, lo, hi, d) { var n = num(v, d); return Math.min(hi, Math.max(lo, n)); }
function sanitizePaperConfig(cfg) {
  cfg = Object.assign({}, S.paper.config, cfg || {});
  cfg.initialBalance = clamp(cfg.initialBalance, 100, LIMITS.maxInitialBalance, DEFAULT_PAPER.initialBalance);
  cfg.orderUsd = clamp(cfg.orderUsd, 1, LIMITS.maxOrderUsd, DEFAULT_PAPER.orderUsd);
  cfg.maxOrderUsd = clamp(cfg.maxOrderUsd, 1, LIMITS.maxOrderUsd, DEFAULT_PAPER.maxOrderUsd);
  cfg.sizeRatio = clamp(cfg.sizeRatio, 0, 1, DEFAULT_PAPER.sizeRatio);
  cfg.leverage = clamp(cfg.leverage, 1, LIMITS.maxLeverage, 1);
  cfg.maxLeverage = clamp(cfg.maxLeverage != null ? cfg.maxLeverage : cfg.leverage, 1, LIMITS.maxLeverage, cfg.leverage);
  cfg.stopLossPct = clamp(cfg.stopLossPct, 0, LIMITS.maxStopLossPct, DEFAULT_PAPER.stopLossPct);
  cfg.takeProfitPct = clamp(cfg.takeProfitPct, 0, LIMITS.maxTakeProfitPct, 0);
  cfg.feeRate = clamp(cfg.feeRate, 0, 0.01, DEFAULT_PAPER.feeRate);
  cfg.dailyLossLimit = clamp(cfg.dailyLossLimit, 0, LIMITS.maxDailyLossLimit, DEFAULT_PAPER.dailyLossLimit);
  cfg.slippageBps = clamp(cfg.slippageBps, 0, LIMITS.maxSlippageBps, LIMITS.slippageBps);
  cfg.fundingRate8h = clamp(cfg.fundingRate8h, -0.01, 0.01, LIMITS.fundingRate8h);
  cfg.stopCooldownMs = clamp(cfg.stopCooldownMs, 0, 86400000, LIMITS.stopCooldownMs);
  cfg.maintenanceMarginRate = clamp(cfg.maintenanceMarginRate, 0, 0.1, 0.005);
  cfg.stopLossBasis = STOP_LOSS_BASIS;
  cfg.sizing = cfg.sizing === 'proportional' ? 'proportional' : 'fixed';
  return cfg;
}
function slipEntry(side, price, bps) { // 入场不利滑点：多买贵、空卖便宜
  var f = (bps || 0) / 10000;
  return side === 'long' ? price * (1 + f) : price * (1 - f);
}
function slipExit(side, price, bps) { // 出场不利滑点：多卖便宜、空买贵
  var f = (bps || 0) / 10000;
  return side === 'long' ? price * (1 - f) : price * (1 + f);
}
function fundingEstimate(pos, rate8h) { // 资金费估算：正费率多头付、空头收，按持有时长/8h 折算
  var holdMs = Math.max(0, now() - (pos.openTime || now()));
  return dirSign(pos.side) * pos.marginUsd * pos.leverage * (rate8h || 0) * holdMs / LIMITS.fundingIntervalMs;
}
function cooldownUntil(book, coin) {
  var cd = book === 'paper' ? S.paper.cooldowns : S.auto.cooldowns;
  return (cd && cd[coin]) || 0;
}
function setStopCooldown(book, coin, ms) {
  if (!(ms > 0)) return;
  var cd = book === 'paper' ? S.paper.cooldowns : S.auto.cooldowns;
  if (!cd) { cd = {}; if (book === 'paper') S.paper.cooldowns = cd; else S.auto.cooldowns = cd; }
  cd[coin] = now() + ms;
}
function paperReserved() {
  return (S.paper.orders || []).reduce(function (a, o) {
    return a + (o.status === 'pending' ? o.marginUsd + (o.reservedFee || 0) : 0);
  }, 0);
}
function paperEquity() {
  var locked = 0, up = 0;
  S.paper.positions.forEach(function (p) { locked += p.marginUsd; up += unrealized(p, markOf(p.coin) || p.entry); });
  var reserved = paperReserved();
  return { cash: S.paper.cash, lockedMargin: locked, reservedMargin: reserved,
    unrealizedPnl: up, equity: S.paper.cash + locked + reserved + up };
}
function sampleCurve() {
  var e = paperEquity();
  var pt = { t: now(), equity: e.equity, cash: e.cash, pnl: e.equity - S.paper.config.initialBalance };
  var c = S.paper.equityCurve;
  if (c.length && c[c.length - 1].t === pt.t) c[c.length - 1] = pt; else c.push(pt);
  return pt;
}
function paperFilterCheck(s) {
  var f = S.paper.config.filters, reasons = [];
  if (f.whitelist.length && f.whitelist.indexOf(s.address) < 0) reasons.push('地址不在模拟白名单');
  if (f.blacklist.indexOf(s.address) >= 0) reasons.push('地址在模拟黑名单');
  if (f.coins.length && f.coins.indexOf(s.coin) < 0) reasons.push('币种 ' + s.coin + ' 不在模拟过滤名单');
  if (f.sides.length && f.sides.indexOf(s.side) < 0) reasons.push('方向 ' + s.side + ' 被模拟过滤');
  if (s.sizeUsd < num(f.minSizeUsd, 0)) reasons.push('信号金额 $' + Math.round(s.sizeUsd) + ' 低于模拟门槛 $' + f.minSizeUsd);
  if (s.winRate != null && s.winRate < num(f.minWinRate, 0)) reasons.push('地址胜率 ' + s.winRate.toFixed(1) + '% 低于模拟门槛 ' + f.minWinRate + '%');
  return reasons;
}
/* 开模拟仓核心：信号跟单与手动模拟单共用。prepaid=true 表示挂单时已预留保证金+手续费 */
function openPaperPosition(o) {
  var cfg = S.paper.config;
  var margin = o.marginUsd, lev = o.leverage, entry = o.entry;
  var fee = margin * lev * num(cfg.feeRate, 0);
  if (!o.prepaid) {
    if (margin + fee > S.paper.cash) {
      log('paper-reject', '模拟拒绝开仓 ' + o.coin + '：可用余额不足（需 $' + (margin + fee).toFixed(2) + '，可用 $' + S.paper.cash.toFixed(2) + '）', o);
      return { ok: false, reason: '模拟可用余额不足：需 $' + (margin + fee).toFixed(2) + '，可用 $' + S.paper.cash.toFixed(2) + '，减小金额或先平仓释放保证金。' };
    }
    S.paper.cash -= (margin + fee);
  }
  var pos = {
    id: uid('paper_'), book: 'paper', mode: 'paper', address: o.address || '', coin: o.coin, side: o.side,
    entry: entry, entryPrice: entry, marginUsd: margin, leverage: lev, notionalUsd: margin * lev,
    qty: entry > 0 ? margin * lev / entry : 0,
    stopPrice: o.stopPrice != null ? o.stopPrice : stopPriceOf(o.side, entry, o.stopLossPct != null ? o.stopLossPct : cfg.stopLossPct),
    takePrice: o.takePrice != null ? o.takePrice : takePriceOf(o.side, entry, o.takeProfitPct != null ? o.takeProfitPct : cfg.takeProfitPct),
    openFee: fee, openTime: o.openTime || now(), signalSizeUsd: o.signalSizeUsd || 0,
    reason: o.reason || '', source: o.source || 'signal', clientOrderId: o.clientOrderId || null,
    slippageBps: o.slippageBps || 0, rawEntryPrice: o.rawEntryPrice != null ? o.rawEntryPrice : entry,
    stopLossBasis: STOP_LOSS_BASIS, stopLossMode: 'local-only',
    liquidationPrice: null
  };
  pos.liquidationPrice = liqPriceOf(pos, num(cfg.maintenanceMarginRate, 0.005));
  if (!isFinite(pos.liquidationPrice)) pos.liquidationPrice = null;
  S.paper.positions.push(pos);
  sampleCurve(); persist();
  log('paper-open', '模拟开仓 ' + (o.side === 'long' ? '做多' : '做空') + ' ' + o.coin +
    ' 保证金 $' + margin.toFixed(2) + ' ' + lev + 'x @ ' + entry +
    (pos.stopPrice ? ' 止损 ' + Number(pos.stopPrice).toFixed(4) : '') +
    (pos.takePrice ? ' 止盈 ' + Number(pos.takePrice).toFixed(4) : '') +
    (pos.liquidationPrice ? ' 强平价≈' + Number(pos.liquidationPrice).toFixed(4) : ''), pos);
  emit('paper-open', presentPosition(pos));
  return { ok: true, position: presentPosition(pos) };
}
function paperOpen(s) {
  var cfg = S.paper.config;
  /* 单日熔断（已实现+浮动）与止损冷却：信号进单前拦截，防熔断后/同 tick 重开 */
  rollDay(S.paper);
  if (cfg.dailyLossLimit > 0 && S.paper.daily.pnl + paperEquity().unrealizedPnl <= -cfg.dailyLossLimit) {
    S.paper.dailyLossHalted = true;
    return { ok: false, reason: '模拟单日亏损已达熔断线 $' + cfg.dailyLossLimit + '，停止模拟进单', dailyLossHalted: true };
  }
  var cdUntil = cooldownUntil('paper', s.coin);
  if (cdUntil > now())
    return { ok: false, reason: s.coin + ' 止损冷却中（剩余 ' + Math.ceil((cdUntil - now()) / 1000) + ' 秒），暂不重开', cooldownUntil: cdUntil };
  var margin = cfg.sizing === 'proportional'
    ? Math.min(num(cfg.maxOrderUsd, 1000), Math.max(1, s.sizeUsd * num(cfg.sizeRatio, 0.01)))
    : Math.min(num(cfg.maxOrderUsd, 1000), num(cfg.orderUsd, 100));
  /* 模拟跟单杠杆受用户配置封顶：min(信号杠杆, 配置上限, 20x)，绝不跟随信号到 125x */
  var levCap = Math.min(num(cfg.maxLeverage, cfg.leverage) || 1, LIMITS.maxLeverage);
  var lev = Math.max(1, Math.min(num(s.leverage, cfg.leverage) || 1, levCap));
  var entry = slipEntry(s.side, s.price, cfg.slippageBps); // 固定滑点扣减（默认 5bps）
  return openPaperPosition({ coin: s.coin, side: s.side, entry: entry, rawEntryPrice: s.price,
    slippageBps: cfg.slippageBps, marginUsd: margin,
    leverage: lev, address: s.address, signalSizeUsd: s.sizeUsd, reason: s.reason,
    openTime: now(), source: 'signal' });
}
/* 平仓（支持部分平仓 fraction 0~1；强平/跳空亏损封顶为保证金，现金不为负）。
 * 信号跟单仓（source=signal）出场扣固定滑点并按 0.01%/8h 假设估算资金费；
 * 手动模拟单按用户指定价成交，不扣滑点/估算资金费（口径在记录字段明示）。 */
function paperClose(pos, exitPrice, why, fraction) {
  var cfg = S.paper.config;
  var f = fraction == null ? 1 : Math.min(1, Math.max(0.0001, num(fraction, 1)));
  var marginPart = pos.marginUsd * f;
  var rawExitPrice = exitPrice;
  var isSignal = pos.source === 'signal';
  if (isSignal) exitPrice = slipExit(pos.side, exitPrice, cfg.slippageBps);
  var gross = unrealized(pos, exitPrice) * f;
  var openFeePart = (pos.openFee || 0) * f;
  var closeFee = marginPart * pos.leverage * num(cfg.feeRate, 0);
  var funding = isSignal ? fundingEstimate(pos, cfg.fundingRate8h) * f : 0;
  /* 亏损封顶保证金：回款至少覆盖开仓费部分，使 pnl >= -marginPart（保险口径） */
  var credit = Math.max(openFeePart, marginPart + gross - closeFee - funding);
  var pnl = credit - marginPart - openFeePart;
  var liquidated = /强平/.test(why || '');
  if (liquidated || why === '止损') setStopCooldown('paper', pos.coin, cfg.stopCooldownMs);
  S.paper.cash += credit;
  S.paper.realizedPnl += pnl;
  rollDay(S.paper); S.paper.daily.pnl += pnl;
  if (f >= 1) {
    S.paper.positions = S.paper.positions.filter(function (x) { return x.id !== pos.id; });
  } else {
    pos.marginUsd -= marginPart; pos.openFee -= openFeePart;
    pos.notionalUsd = pos.marginUsd * pos.leverage;
    pos.qty = pos.entry > 0 ? pos.notionalUsd / pos.entry : 0;
  }
  var rec = Object.assign({}, pos, {
    marginUsd: marginPart, exitPrice: exitPrice, rawExitPrice: rawExitPrice,
    slippageBps: isSignal ? cfg.slippageBps : 0, fundingEstimate: funding,
    fundingRate8h: isSignal ? cfg.fundingRate8h : null, stopLossBasis: STOP_LOSS_BASIS,
    closeTime: now(), closeReason: why,
    grossPnl: gross, openFee: openFeePart, closeFee: closeFee, pnl: pnl,
    pnlPct: marginPart ? pnl / marginPart * 100 : 0, win: pnl > 0,
    partial: f < 1, fraction: f, liquidated: liquidated,
    insuranceShortfall: liquidated ? Math.max(0, -(marginPart + gross - closeFee)) : 0
  });
  S.paper.history.push(rec);
  sampleCurve(); persist();
  log(liquidated ? 'paper-liquidation' : 'paper-close',
    (liquidated ? '⚠ 模拟强平' : '模拟平仓') + '（' + why + (f < 1 ? '，部分 ' + Math.round(f * 100) + '%' : '') +
    '）' + pos.coin + ' @ ' + exitPrice + ' 盈亏 $' + pnl.toFixed(2), rec);
  emit('paper-close', rec);
  if (liquidated) emit('paper-liquidation', rec);
  return rec;
}
/* ---- 模拟挂单：limit 限价 / stop 触发市价；挂单预留保证金+手续费，撤单退回 ---- */
function paperPlaceOrder(order) {
  order = order || {};
  var coin = String(order.coin || order.symbol || '').toUpperCase().replace(/USDT$/, '');
  var sideRaw = String(order.side || '').toLowerCase();
  var side = ['long','buy','做多','多'].indexOf(sideRaw) >= 0 ? 'long'
    : ['short','sell','做空','空'].indexOf(sideRaw) >= 0 ? 'short' : null;
  var type = ['market','limit','stop'].indexOf(order.type) >= 0 ? order.type : 'market';
  var lev = Math.max(1, Math.min(num(order.leverage, S.paper.config.leverage) || 1, LIMITS.maxLeverage));
  var limitPrice = num(order.limitPrice != null ? order.limitPrice : (type === 'limit' ? order.price : null), null);
  var triggerPrice = num(order.triggerPrice != null ? order.triggerPrice : (type === 'stop' ? order.price : null), null);
  var mark = num(order.markPrice, null) || markOf(coin);
  var refPrice = type === 'limit' ? limitPrice : type === 'stop' ? triggerPrice : (num(order.price, null) || mark);
  var margin = num(order.marginUsd, null);
  if (margin == null && order.notionalUsd != null) margin = num(order.notionalUsd, 0) / lev;
  if (margin == null && order.qty != null && refPrice > 0) margin = num(order.qty, 0) * refPrice / lev;
  if (margin == null) margin = num(S.paper.config.orderUsd, 100);
  if (!coin || !side) return { ok: false, reason: '模拟单信息不全：' + (!coin ? '没选币种；' : '') + (!side ? '没选方向（做多/做空）。' : '') };
  if (!(margin > 0)) return { ok: false, reason: '保证金 marginUsd 须大于 0' };
  if (type === 'limit' && !(limitPrice > 0)) return { ok: false, reason: '限价单需 limitPrice > 0' };
  if (type === 'stop' && !(triggerPrice > 0)) return { ok: false, reason: '止损触发单需 triggerPrice > 0' };
  var common = { coin: coin, side: side, marginUsd: margin, leverage: lev,
    stopLossPct: order.stopLossPct == null ? null : clamp(order.stopLossPct, 0, LIMITS.maxStopLossPct, 0),
    takeProfitPct: order.takeProfitPct == null ? null : clamp(order.takeProfitPct, 0, LIMITS.maxTakeProfitPct, 0),
    stopPrice: order.stopPrice != null ? num(order.stopPrice, null) : null,
    takePrice: order.takePrice != null ? num(order.takePrice, null) : null,
    address: order.address || '', reason: order.reason || '', source: order.source || 'manual-sim',
    clientOrderId: order.clientOrderId || null };
  /* reduceOnly 市价：平反向仓（按保证金部分平） */
  if (order.reduceOnly && type === 'market') {
    var px = num(order.price, null) || mark;
    if (!(px > 0)) return { ok: false, reason: '暂无现价，无法市价平仓' };
    var target = S.paper.positions.filter(function (x) { return x.coin === coin && x.side !== side; })[0];
    if (!target) return { ok: false, reason: '无可平的反向模拟持仓' };
    var frac = Math.min(1, margin / target.marginUsd);
    return { ok: true, record: paperClose(target, px, 'reduceOnly 平仓', frac) };
  }
  if (type === 'market') {
    var entry = num(order.price, null) || mark;
    if (!(entry > 0)) return { ok: false, reason: '暂无现价（price/lastPrices 均为空），无法市价开仓' };
    return openPaperPosition(Object.assign({ entry: entry }, common));
  }
  /* 限价单若已可成交（有现价且穿越限价）立即按限价成交（保守口径） */
  if (type === 'limit' && mark > 0 &&
      ((side === 'long' && mark <= limitPrice) || (side === 'short' && mark >= limitPrice)) &&
      !order.reduceOnly) {
    return openPaperPosition(Object.assign({ entry: limitPrice }, common));
  }
  var fee = margin * lev * num(S.paper.config.feeRate, 0);
  if (!order.reduceOnly && margin + fee > S.paper.cash)
    return { ok: false, reason: '模拟可用余额不足（挂单需预留 $' + (margin + fee).toFixed(2) + '，可用 $' + S.paper.cash.toFixed(2) + '）' };
  if (!order.reduceOnly) S.paper.cash -= (margin + fee);
  var od = Object.assign({}, common, {
    id: uid('pord_'), type: type, status: 'pending', limitPrice: limitPrice,
    triggerPrice: triggerPrice, reduceOnly: !!order.reduceOnly,
    reservedFee: order.reduceOnly ? 0 : fee, createdAt: now(),
    expiresAt: order.expiresAt ? num(order.expiresAt, null) : null
  });
  S.paper.orders.push(od);
  sampleCurve(); persist();
  log('paper-order', '模拟挂单 ' + type + ' ' + (side === 'long' ? '做多' : '做空') + ' ' + coin +
    ' 保证金 $' + margin.toFixed(2) + ' ' + lev + 'x @ ' + (limitPrice || triggerPrice) +
    (od.reduceOnly ? '（reduceOnly）' : '（已预留保证金）'), od);
  emit('paper-order', clone(od));
  return { ok: true, pending: true, order: clone(od) };
}
function paperCancelOrder(id, why) {
  var od = (S.paper.orders || []).filter(function (x) { return x.id === id; })[0];
  if (!od || od.status !== 'pending') return { ok: false, reason: '挂单不存在或已结束' };
  od.status = 'cancelled'; od.cancelledAt = now();
  if (!od.reduceOnly) S.paper.cash += od.marginUsd + (od.reservedFee || 0);
  sampleCurve(); persist();
  log('paper-order-cancel', '模拟撤单 ' + od.coin + ' ' + od.type + '（' + (why || '手动撤单') + '，保证金已退回）', od);
  emit('paper-order-cancel', clone(od));
  return { ok: true, order: clone(od) };
}
/* 价格到达时撮合挂单，返回成交事件数组 */
function matchPaperOrders(norm) {
  var events = [];
  (S.paper.orders || []).slice().forEach(function (od) {
    if (od.status !== 'pending') return;
    if (od.expiresAt && now() > od.expiresAt) {
      paperCancelOrder(od.id, '挂单过期');
      events.push({ book: 'paper-order', why: '过期撤单', order: clone(od) });
      return;
    }
    var mark = norm[od.coin]; if (mark == null) return;
    var hit = false, fillPrice = mark;
    if (od.type === 'limit') {
      hit = od.side === 'long' ? mark <= od.limitPrice : mark >= od.limitPrice;
      fillPrice = od.limitPrice; // 保守：按限价成交
    } else if (od.type === 'stop') {
      hit = od.side === 'long' ? mark >= od.triggerPrice : mark <= od.triggerPrice;
      fillPrice = mark; // 触发后市价，含跳空
    }
    if (!hit) return;
    od.status = 'filled'; od.filledAt = now(); od.fillPrice = fillPrice;
    if (od.reduceOnly) {
      var target = S.paper.positions.filter(function (x) { return x.coin === od.coin && x.side !== od.side; })[0];
      if (target) {
        var rec = paperClose(target, fillPrice, 'reduceOnly 挂单成交', Math.min(1, od.marginUsd / target.marginUsd));
        events.push({ book: 'paper-order', why: 'reduceOnly 成交', order: clone(od), record: rec });
      } else events.push({ book: 'paper-order', why: 'reduceOnly 无反向仓作废', order: clone(od) });
    } else {
      var r = openPaperPosition({ coin: od.coin, side: od.side, entry: fillPrice,
        marginUsd: od.marginUsd, leverage: od.leverage, stopLossPct: od.stopLossPct,
        takeProfitPct: od.takeProfitPct, stopPrice: od.stopPrice, takePrice: od.takePrice,
        address: od.address, reason: od.reason, source: od.source, prepaid: true,
        clientOrderId: od.clientOrderId });
      od.positionId = r.position ? r.position.id : null;
      events.push({ book: 'paper-order', why: od.type === 'limit' ? '限价成交' : '触发成交',
        order: clone(od), position: r.position || null });
    }
    persist();
  });
  return events;
}

var paper = {
  start: function (config) {
    config = config || {};
    var prevInit = S.paper.config.initialBalance;
    S.paper.config = sanitizePaperConfig(config); // setConfig 钳制：杠杆≤20/金额≤$10万/止损≤50%价格
    S.paper.config.filters = Object.assign({}, DEFAULT_PAPER.filters, S.paper.config.filters || {}, config.filters || {});
    ['whitelist', 'blacklist'].forEach(function (k) {
      S.paper.config.filters[k] = (S.paper.config.filters[k] || []).map(function (x) { return String(x).toLowerCase(); });
    });
    S.paper.config.filters.coins = (S.paper.config.filters.coins || []).map(function (x) { return String(x).toUpperCase(); });
    /* 全新账户（无持仓无历史）且改了初始资金时重置现金 */
    if (!S.paper.positions.length && !S.paper.history.length &&
        config.initialBalance != null && S.paper.config.initialBalance !== prevInit) {
      S.paper.cash = S.paper.config.initialBalance;
      S.paper.realizedPnl = 0; S.paper.equityCurve = [];
    }
    if (!S.paper.equityCurve.length) sampleCurve();
    if (!S.paper.lastFundingAt) S.paper.lastFundingAt = now();
    S.paper.running = true; S.paper.startedAt = now();
    persist();
    log('paper-start', '模拟跟单已开启（地址不限、单数不限；过滤：金额≥$' +
      S.paper.config.filters.minSizeUsd + '，胜率≥' + S.paper.config.filters.minWinRate + '%）', S.paper.config);
    return { ok: true, dashboard: paper.getDashboard() };
  },
  stop: function () {
    S.paper.running = false; persist();
    log('paper-stop', '模拟跟单已停止进单（已有模拟持仓保留，可手动平或等止损/止盈）');
    return { ok: true };
  },
  configure: function (config) { // 运行中调过滤/仓位参数，不重置账户（钳制见 sanitizePaperConfig）
    var wasRunning = S.paper.running;
    var r = paper.start(config || {});
    S.paper.running = wasRunning; persist();
    return Object.assign({}, r, { config: clone(S.paper.config) });
  },
  setConfig: function (config) { return paper.configure(config); },
  placeOrder: paperPlaceOrder,
  manualOrder: paperPlaceOrder,
  cancelOrder: paperCancelOrder,
  listOrders: function (status) {
    return clone((S.paper.orders || []).filter(function (o) { return !status || o.status === status; }));
  },
  /* 追加/减少保证金（逐仓模拟）：delta>0 从现金划入，<0 退回（不超保证金 90%） */
  adjustMargin: function (id, delta) {
    var pos = S.paper.positions.filter(function (p) { return p.id === id; })[0];
    if (!pos) return { ok: false, reason: '模拟持仓不存在' };
    delta = num(delta, 0);
    if (delta > 0 && delta > S.paper.cash) return { ok: false, reason: '可用余额不足' };
    if (delta < 0 && -delta > pos.marginUsd * 0.9) return { ok: false, reason: '最多减少保证金的 90%' };
    S.paper.cash -= delta; pos.marginUsd += delta;
    pos.notionalUsd = pos.marginUsd * pos.leverage;
    pos.liquidationPrice = liqPriceOf(pos, num(S.paper.config.maintenanceMarginRate, 0.005));
    sampleCurve(); persist();
    log('paper-margin', '模拟保证金调整 ' + pos.coin + ' ' + (delta >= 0 ? '+' : '') + delta.toFixed(2) +
      '，现保证金 $' + pos.marginUsd.toFixed(2));
    return { ok: true, position: presentPosition(pos) };
  },
  /* 资金费模拟：rates={BTC:0.0001} 正费率多头付空头，按名义价值扣/入现金 */
  applyFunding: function (rates) {
    var total = 0, details = [];
    S.paper.positions.forEach(function (pos) {
      var rate = num((rates || {})[pos.coin], null);
      if (rate == null) return;
      var pay = dirSign(pos.side) * pos.marginUsd * pos.leverage * rate;
      S.paper.cash -= pay; total += pay;
      details.push({ positionId: pos.id, coin: pos.coin, rate: rate, payment: pay });
    });
    S.paper.lastFundingAt = now();
    if (details.length) {
      sampleCurve(); persist();
      log('paper-funding', '模拟资金费结算 ' + details.length + ' 笔，净支付 $' + total.toFixed(4), details);
    }
    return { ok: true, totalPayment: total, details: details, cash: S.paper.cash };
  },
  closePosition: function (id, price, opts) {
    var pos = S.paper.positions.filter(function (p) { return p.id === id; })[0];
    if (!pos) return { ok: false, reason: '模拟持仓不存在' };
    opts = opts || {};
    var fraction = opts.fraction != null ? opts.fraction
      : (opts.marginUsd != null ? num(opts.marginUsd, 0) / pos.marginUsd : 1);
    return { ok: true, record: paperClose(pos, num(price, markOf(pos.coin) || pos.entry), '手动平仓', fraction) };
  },
  closeAll: function () {
    var recs = S.paper.positions.slice().map(function (p) {
      return paperClose(p, markOf(p.coin) || p.entry, '全部平仓');
    });
    return { ok: true, closed: recs.length, records: recs };
  },
  reset: function (initialBalance) {
    var cfg = sanitizePaperConfig(initialBalance != null ? { initialBalance: initialBalance } : {});
    S.paper = { running: false, config: cfg, cash: cfg.initialBalance, realizedPnl: 0,
      positions: [], orders: [], history: [], equityCurve: [], daily: { date: today(), pnl: 0 },
      startedAt: null, cooldowns: {}, lastFundingAt: now(), dailyLossHalted: false };
    sampleCurve(); persist();
    log('paper-reset', '模拟账户已重置，初始资金 $' + cfg.initialBalance);
    return { ok: true, dashboard: paper.getDashboard() };
  },
  getDashboard: function () {
    var e = paperEquity(), h = S.paper.history;
    var wins = h.filter(function (x) { return x.pnl > 0; });
    var losses = h.filter(function (x) { return x.pnl <= 0; });
    var grossWin = wins.reduce(function (a, x) { return a + x.pnl; }, 0);
    var grossLoss = Math.abs(losses.reduce(function (a, x) { return a + x.pnl; }, 0));
    var peak = -Infinity, maxDD = 0;
    S.paper.equityCurve.forEach(function (pt) {
      if (pt.equity > peak) peak = pt.equity;
      if (peak > 0) maxDD = Math.max(maxDD, (peak - pt.equity) / peak * 100);
    });
    var byCoin = {}, byAddress = {};
    h.forEach(function (x) {
      byCoin[x.coin] = (byCoin[x.coin] || 0) + x.pnl;
      if (x.address) byAddress[x.address] = (byAddress[x.address] || 0) + x.pnl;
    });
    return {
      running: S.paper.running, config: clone(S.paper.config),
      initialBalance: S.paper.config.initialBalance,
      cash: e.cash, availableBalance: e.cash, lockedMargin: e.lockedMargin,
      reservedMargin: e.reservedMargin, equity: e.equity,
      realizedPnl: S.paper.realizedPnl, unrealizedPnl: e.unrealizedPnl,
      totalPnl: e.equity - S.paper.config.initialBalance,
      returnPct: S.paper.config.initialBalance ? (e.equity - S.paper.config.initialBalance) / S.paper.config.initialBalance * 100 : 0,
      dailyPnl: S.paper.daily.pnl,
      dailyLossLimit: S.paper.config.dailyLossLimit, dailyLossHalted: !!S.paper.dailyLossHalted,
      stopLossBasis: STOP_LOSS_BASIS, slippageBps: S.paper.config.slippageBps,
      fundingRate8h: S.paper.config.fundingRate8h, cooldowns: clone(S.paper.cooldowns || {}),
      totalTrades: h.length, wins: wins.length, losses: losses.length,
      winRate: h.length ? wins.length / h.length * 100 : 0,
      avgWin: wins.length ? grossWin / wins.length : 0,
      avgLoss: losses.length ? -grossLoss / losses.length : 0,
      profitFactor: grossLoss > 0 ? grossWin / grossLoss : (grossWin > 0 ? Infinity : 0),
      bestTrade: h.length ? Math.max.apply(null, h.map(function (x) { return x.pnl; })) : 0,
      worstTrade: h.length ? Math.min.apply(null, h.map(function (x) { return x.pnl; })) : 0,
      maxDrawdownPct: maxDD,
      openCount: S.paper.positions.length,
      positions: S.paper.positions.map(presentPosition),
      pendingOrders: clone((S.paper.orders || []).filter(function (o) { return o.status === 'pending'; })),
      orders: clone(S.paper.orders || []),
      history: clone(h.slice().reverse()),
      equityCurve: clone(S.paper.equityCurve),
      pnlByCoin: byCoin, pnlByAddress: byAddress,
      disclaimer: '模拟盘：信号仓入场/出场扣固定滑点 ' + S.paper.config.slippageBps +
        'bps、资金费按 ' + (S.paper.config.fundingRate8h * 100) + '%/8h 假设估算，止损为价格变动%（非保证金%）；' +
        '强平为简化估算且亏损封顶保证金，不代表真实成交，不承诺收益。'
    };
  },
  getAccount: function () { return paper.getDashboard(); },
  getHistory: function (limit) {
    var h = S.paper.history.slice().reverse();
    return clone(limit ? h.slice(0, limit) : h);
  },
  exportHistory: function (format) {
    var h = S.paper.history;
    if (String(format || 'csv').toLowerCase() === 'json') return JSON.stringify(h, null, 2);
    return '\ufeff平仓时间,币种,方向,开仓价,平仓价,保证金,杠杆,盈亏,原因\n' + h.map(function (x) {
      return [new Date(x.closeTime).toISOString(), x.coin, x.side, x.entry, x.exitPrice,
        x.marginUsd, x.leverage, x.pnl, '"' + String(x.closeReason || '').replace(/"/g, '""') + '"'].join(',');
    }).join('\n');
  }
};

/* ================= 自动跟单 Auto + 风控 ================= */
function sanitizeRisk(r) {
  r = Object.assign({}, S.auto.risk, r || {});
  return {
    maxOrderUsd: clamp(r.maxOrderUsd, 1, LIMITS.maxOrderUsd, DEFAULT_RISK.maxOrderUsd),
    maxLeverage: clamp(r.maxLeverage, 1, LIMITS.maxLeverage, DEFAULT_RISK.maxLeverage),
    maxPositions: Math.floor(clamp(r.maxPositions, 1, LIMITS.maxPositions, DEFAULT_RISK.maxPositions)),
    maxExposureUsd: clamp(r.maxExposureUsd, 0, LIMITS.maxOrderUsd * LIMITS.maxPositions, 0),
    dailyLossLimit: clamp(r.dailyLossLimit, 0, LIMITS.maxDailyLossLimit, DEFAULT_RISK.dailyLossLimit),
    stopLossPct: clamp(r.stopLossPct, 0, LIMITS.maxStopLossPct, DEFAULT_RISK.stopLossPct), // 价格%
    takeProfitPct: clamp(r.takeProfitPct, 0, LIMITS.maxTakeProfitPct, 0),
    minSignalUsd: Math.max(0, num(r.minSignalUsd, DEFAULT_RISK.minSignalUsd)),
    minWinRate: Math.min(100, Math.max(0, num(r.minWinRate, DEFAULT_RISK.minWinRate))),
    stopLossBasis: STOP_LOSS_BASIS
  };
}
function autoOpenCount() { // 持仓数口径：自动仓 + 在途占位；真实模式再加手动真实仓
  var n = S.auto.positions.length + reservedCount('auto');
  if (S.auto.mode === 'real') n += S.manual.positions.length + reservedCount('manual');
  return n;
}
function autoUnrealized() {
  return S.auto.positions.reduce(function (a, p) { return a + unrealized(p, markOf(p.coin) || p.entry); }, 0);
}
function riskCheck(rawSignal, opts) {
  opts = opts || {};
  var s = rawSignal && rawSignal.idempotencyKey && rawSignal.coin !== undefined && rawSignal.kind
    ? rawSignal : normalizeSignal(rawSignal);
  var r = S.auto.risk, reasons = [];
  rollDay(S.auto);
  if (!S.auto.enabled) reasons.push('自动跟单未开启');
  if (S.auto.halted) reasons.push('已熔断/一键全停（' + (S.auto.haltReason || 'halted') + '），拒绝下单');
  if (!s.coin || !s.side || !(s.price > 0)) reasons.push('信号不完整（缺 coin/side/price）');
  /* 信号时效：带时间戳且过期 >5 分钟（或超前 >5 分钟）拒绝开仓；平仓信号不拦（减仓优先）；
   * 无时间戳兼容旧调用，按到达时刻处理（timeAssumed=true）不拒绝。 */
  if (!isCloseKind(s) && s.hasTime && Math.abs(now() - s.time) > LIMITS.signalMaxAgeMs)
    reasons.push('信号已过期（时间戳距今 ' + Math.round(Math.abs(now() - s.time) / 1000) + ' 秒，超过 5 分钟时效），拒绝跟单');
  if (S.auto.whitelist.length && S.auto.whitelist.indexOf(s.address) < 0) reasons.push('地址不在跟单白名单');
  if (S.auto.blacklist.indexOf(s.address) >= 0) reasons.push('地址在跟单黑名单');
  if (s.sizeUsd < r.minSignalUsd) reasons.push('信号金额 $' + Math.round(s.sizeUsd) + ' 低于门槛 $' + r.minSignalUsd);
  if (s.winRate != null && s.winRate < r.minWinRate) reasons.push('地址胜率 ' + s.winRate.toFixed(1) + '% 低于门槛 ' + r.minWinRate + '%');
  if (!isCloseKind(s) && autoOpenCount() >= r.maxPositions) reasons.push('已达最多同时持仓数 ' + r.maxPositions + '（含在途占位/手动真实仓）');
  if (r.dailyLossLimit > 0 && S.auto.daily.pnl + autoUnrealized() + manualUnrealized() <= -r.dailyLossLimit)
    reasons.push('已达单日最大亏损熔断 $' + r.dailyLossLimit);
  if (s.leverage != null && s.leverage > r.maxLeverage) reasons.push('信号杠杆 ' + s.leverage + 'x 超过上限 ' + r.maxLeverage + 'x');
  var cp = S.auto.copy || DEFAULT_COPY;
  if (!isCloseKind(s) && cp.coins && cp.coins.length && cp.coins.indexOf(s.coin) < 0)
    reasons.push('币种 ' + s.coin + ' 不在跟单币种名单');
  if (!isCloseKind(s) && cp.sides && cp.sides.length && cp.sides.indexOf(s.side) < 0)
    reasons.push('方向 ' + s.side + ' 被跟单过滤');
  if (!isCloseKind(s) && cp.dedupWindowMs > 0 && S.auto.positions.some(function (x) {
        return x.coin === s.coin && x.side === s.side && x.address === s.address &&
               now() - x.openTime < cp.dedupWindowMs;
      })) reasons.push('去重窗口内已有同地址同币同向持仓');
  /* 幂等：同信号已处理/在途（onSignal 内部调用传 fromOnSignal 跳过自身） */
  if (!isCloseKind(s) && !opts.fromOnSignal && cp.dedupWindowMs > 0 &&
      (inFlightSignals[s.idempotencyKey] ||
       (seenSignals[s.idempotencyKey] && now() - seenSignals[s.idempotencyKey].t < cp.dedupWindowMs)))
    reasons.push('重复信号（幂等键已处理/在途），不重复开仓');
  /* 止损冷却：同币止损/强平后 15 分钟内信号不重开 */
  if (!isCloseKind(s) && cooldownUntil('auto', s.coin) > now())
    reasons.push(s.coin + ' 止损冷却中（剩余 ' + Math.ceil((cooldownUntil('auto', s.coin) - now()) / 1000) + ' 秒），暂不重开');
  /* 总敞口：真实模式按真实敞口+本单估算；模拟按自动模拟敞口+本单估算 */
  if (!isCloseKind(s) && s.coin && s.side && s.price > 0) {
    var estLev = Math.max(1, Math.min(cp.followLeverage ? (num(s.leverage, 1) || 1) : (num(cp.leverage, 1) || 1), r.maxLeverage));
    var estNotional = copyMarginFor(s) * estLev;
    var curExposure = S.auto.mode === 'real' ? realExposureUsd()
      : S.auto.positions.reduce(function (a, p) { return a + p.marginUsd * p.leverage; }, 0) + reservedExposure();
    if (curExposure + estNotional > exposureCapUsd())
      reasons.push('总敞口将超上限 $' + Math.round(exposureCapUsd()) + '（当前 $' + Math.round(curExposure) + ' + 本单 $' + Math.round(estNotional) + '）');
  }
  return { ok: reasons.length === 0, reasons: reasons, signal: s,
    exposureCapUsd: exposureCapUsd(), openCount: autoOpenCount() };
}
function autoCloseSim(pos, exitPrice, why) {
  var rawExitPrice = exitPrice;
  exitPrice = slipExit(pos.side, exitPrice, LIMITS.slippageBps); // 出场固定滑点 5bps
  var funding = fundingEstimate(pos, LIMITS.fundingRate8h); // 资金费估算 0.01%/8h 折算
  var pnl = Math.max(unrealized(pos, exitPrice) - funding, -pos.marginUsd); // 强平/跳空亏损封顶保证金
  var liquidated = /强平/.test(why || '');
  if (liquidated || why === '止损')
    setStopCooldown('auto', pos.coin, num((S.auto.copy || {}).stopCooldownMs, LIMITS.stopCooldownMs));
  rollDay(S.auto); S.auto.daily.pnl += pnl;
  S.auto.positions = S.auto.positions.filter(function (p) { return p.id !== pos.id; });
  var rec = Object.assign({}, pos, { exitPrice: exitPrice, rawExitPrice: rawExitPrice,
    slippageBps: LIMITS.slippageBps, fundingEstimate: funding, fundingRate8h: LIMITS.fundingRate8h,
    stopLossBasis: STOP_LOSS_BASIS,
    closeTime: now(), closeReason: why, pnl: pnl, win: pnl > 0, liquidated: liquidated });
  S.auto.history.push(rec); persist();
  log(liquidated ? 'auto-liquidation' : 'auto-close',
    '自动跟单（模拟）' + (liquidated ? '⚠ 强平' : '平仓') + '（' + why + '）' + pos.coin + ' @ ' + exitPrice + ' 盈亏 $' + pnl.toFixed(2), rec);
  emit('auto-close', rec);
  checkBreaker();
  return rec;
}
function checkBreaker() {
  var r = S.auto.risk;
  if (S.auto.halted || !(r.dailyLossLimit > 0)) return false;
  rollDay(S.auto);
  if (S.auto.daily.pnl + autoUnrealized() + manualUnrealized() <= -r.dailyLossLimit) {
    S.auto.halted = true; S.auto.enabled = false; S.auto.state = 'halted';
    S.auto.haltReason = '单日亏损达熔断线 $' + r.dailyLossLimit;
    log('halt', '⛔ 单日亏损达熔断线 $' + r.dailyLossLimit + '（今日 $' + S.auto.daily.pnl.toFixed(2) + '），自动全停');
    /* 熔断时平掉模拟仓锁定亏损；真实仓不自动平（未实盘验证），强提醒手动核对 */
    S.auto.positions.filter(function (p) { return p.mode === 'sim'; }).slice()
      .forEach(function (p) { autoCloseSim(p, markOf(p.coin) || p.entry, '单日熔断'); });
    S.auto.positions.filter(function (p) { return p.mode === 'real'; })
      .forEach(function (p) { log('warn', '⚠ 熔断：真实持仓 ' + p.coin + ' 请立即到交易所手动平仓核对', p); });
    persist(); emit('halt', { reason: S.auto.haltReason }); renderPanel();
    return true;
  }
  return false;
}
function copyMarginFor(s) {
  var r = S.auto.risk, cp = S.auto.copy || DEFAULT_COPY;
  var raw = cp.sizing === 'fixed' ? num(cp.fixedMarginUsd, 50)
    : s.sizeUsd * num(cp.copyRatio, 0.01);
  return Math.min(r.maxOrderUsd, Math.max(num(cp.minMarginUsd, 0), raw));
}
async function autoOpen(s) {
  var r = S.auto.risk, cp = S.auto.copy || DEFAULT_COPY;
  var margin = copyMarginFor(s);
  var lev = Math.max(1, Math.min(cp.followLeverage ? (num(s.leverage, 1) || 1) : (num(cp.leverage, 1) || 1),
    r.maxLeverage, LIMITS.maxLeverage));
  /* 原子占位：同步复查持仓数/敞口并占位，再进入任何 await，防并发突破上限；失败释放 */
  if (autoOpenCount() >= r.maxPositions)
    return { ok: false, reason: '已达最多同时持仓数 ' + r.maxPositions + '（含在途占位）' };
  var curExp = S.auto.mode === 'real' ? realExposureUsd()
    : S.auto.positions.reduce(function (a, p) { return a + p.marginUsd * p.leverage; }, 0) + reservedExposure();
  if (curExp + margin * lev > exposureCapUsd())
    return { ok: false, reason: '总敞口将超上限 $' + Math.round(exposureCapUsd()) };
  var slot = reserveSlot('auto', s.coin, margin, lev, s.idempotencyKey);
  try {
    var isSim = S.auto.mode === 'sim';
    var entry = isSim ? slipEntry(s.side, s.price, LIMITS.slippageBps) : s.price;
    var base = {
      id: uid('auto_'), book: 'auto', address: s.address, coin: s.coin, side: s.side,
      entry: entry, rawEntryPrice: s.price, marginUsd: margin, leverage: lev, notionalUsd: margin * lev,
      stopPrice: stopPriceOf(s.side, entry, r.stopLossPct),
      takePrice: takePriceOf(s.side, entry, r.takeProfitPct),
      stopLossPct: r.stopLossPct, takeProfitPct: r.takeProfitPct, stopLossBasis: STOP_LOSS_BASIS,
      slippageBps: isSim ? LIMITS.slippageBps : 0,
      openTime: now(), signalTime: s.time || now(), signalSizeUsd: s.sizeUsd, reason: s.reason,
      copySizing: cp.sizing, copyRatio: cp.sizing === 'fixed' ? null : cp.copyRatio,
      idempotencyKey: s.idempotencyKey,
      qty: entry > 0 ? margin * lev / entry : 0
    };
    if (isSim) {
      var pos = Object.assign({ mode: 'sim', stopLossMode: 'local-only', hlStopLoss: null }, base);
      S.auto.positions.push(pos); releaseSlot(slot); slot = null; persist(); renderPanel();
      log('auto-open', '自动跟单（模拟）开仓 ' + (s.side === 'long' ? '做多' : '做空') + ' ' + s.coin +
        ' $' + margin.toFixed(2) + ' ' + lev + 'x @ ' + entry.toFixed(4) + '（含 ' + LIMITS.slippageBps + 'bps 滑点）' +
        (pos.stopPrice ? ' 止损 ' + pos.stopPrice.toFixed(4) + '（价格' + r.stopLossPct + '%）' : ''), pos);
      emit('auto-open', pos);
      return { ok: true, position: presentPosition(pos) };
    }
    /* 真实模式：止损/止盈价必须传给下单层。Binance 下 STOP_MARKET/TAKE_PROFIT_MARKET 保护单；
     * Hyperliquid 无交易所触发单实现 -> hlStopLoss:'local-only'，靠 updatePrices 本地监控真实平仓。 */
    if (!unlockedCred) {
      log('reject', '真实跟单未解锁 API 密钥，拒绝下单 ' + s.coin, s);
      return { ok: false, reason: '未解锁 API 密钥' };
    }
    var res = await placeRealOrder(s, margin, lev, false, {
      stopLossPrice: base.stopPrice, takeProfitPrice: base.takePrice });
    var prot = protectionStatus(res, unlockedCred.exchange, base.stopPrice, base.takePrice);
    var rpos = Object.assign({ mode: 'real', exchange: unlockedCred.exchange,
      testnet: !!unlockedCred.testnet, exchangeOrder: res,
      stopLossMode: prot.stopLossMode, hlStopLoss: prot.hlStopLoss,
      stopLossNote: prot.note }, base);
    S.auto.positions.push(rpos); releaseSlot(slot); slot = null; persist(); renderPanel();
    log('real-open', '⚠ 真实下单请求已发送 ' + (s.side === 'long' ? '做多' : '做空') + ' ' + s.coin +
      ' $' + margin.toFixed(2) + '（未实盘验证，请立即到交易所核对成交；' + prot.note + '）', rpos);
    if (prot.stopLossMode === 'exchange-failed')
      log('error', '⚠ ' + s.coin + ' 交易所保护单发送失败，仅本地监控止损，请立即到交易所手动设止损', rpos);
    emit('auto-open', rpos);
    return { ok: true, position: presentPosition(rpos), unverified: true,
      stopLossMode: prot.stopLossMode, hlStopLoss: prot.hlStopLoss, stopLossNote: prot.note };
  } catch (e) {
    log('error', '真实下单失败 ' + s.coin + '：' + (e.message || e), s);
    return { ok: false, reason: String(e.message || e), implemented: e.implemented !== false };
  } finally { releaseSlot(slot); }
}
/* 保护单状态判定：exchange=已下交易所保护单；local-only=无交易所止损靠本地监控；
 * exchange-failed=保护单发送失败（本地监控兜底+告警）；none=未设止损/止盈 */
function protectionStatus(res, exchange, stopPrice, takePrice) {
  if (!(stopPrice > 0) && !(takePrice > 0))
    return { stopLossMode: 'none', hlStopLoss: null, note: '未设置止损/止盈' };
  if (exchange === 'hyperliquid')
    return { stopLossMode: 'local-only', hlStopLoss: 'local-only',
      note: 'HL 无交易所止损、仅本地监控（updatePrices 触发真实平仓，App 关闭/断网时不触发）' };
  var prot = res && res.protectOrders;
  if (Array.isArray(prot) && prot.length && prot.some(function (x) { return x && x.error; }))
    return { stopLossMode: 'exchange-failed', hlStopLoss: null,
      note: '交易所保护单部分发送失败，仅本地监控兜底，请手动核对止损' };
  if (Array.isArray(prot) && prot.length)
    return { stopLossMode: 'exchange', hlStopLoss: null, note: '已发送交易所止损/止盈保护单，请核对' };
  return { stopLossMode: 'local-only', hlStopLoss: null, note: '未确认交易所保护单，仅本地监控止损' };
}

var auto = {
  /* 保存风控/参数。模式处理（绝不静默停机）：
   * - cfg.mode 经 normalizeMode 映射（paper->sim/live->real/testnet->real+testnet标志）；
   * - 运行中（enabled）且请求模式与当前不同：忽略模式字段、其余参数照常保存，
   *   返回 modeIgnored:true + warning，运行状态不变（尤其真实跟单不会被保存风控停掉）；
   * - 未运行时才允许切换模式（切到 real 仍须 start 二次确认，不会直达运行）；
   * - 未知模式：返回 ok:false 明确错误，参数不保存、状态不变。
   * opts.saveRiskOnly=true 时完全忽略 mode（saveRisk 入口）。 */
  configure: function (cfg, opts) {
    cfg = cfg || {}; opts = opts || {};
    var modeIgnored = false, modeWarning = null, requestedMode = null;
    if (cfg.mode != null && !opts.saveRiskOnly) {
      var nm = normalizeMode(cfg.mode);
      if (!nm.ok) return { ok: false, reason: nm.reason, mode: S.auto.mode, state: getState().auto };
      requestedMode = nm.mode;
      if (nm.mode !== S.auto.mode && S.auto.enabled) {
        modeIgnored = true;
        modeWarning = '自动跟单运行中（' + S.auto.mode + '），已忽略模式切换请求（' + cfg.mode +
          '），风控参数已保存、运行未中断；如需切换请先手动停止';
        log('warn', '⚠ ' + modeWarning);
      } else if (nm.mode !== S.auto.mode) {
        S.auto.mode = nm.mode;
        S.auto.testnet = !!nm.testnet;
        if (S.auto.state !== 'halted' && S.auto.state !== 'killed') S.auto.state = 'off';
      } else if (nm.input === 'testnet') {
        S.auto.testnet = true; // 已是 real 时补 testnet 标志，不停机
      }
    }
    if (cfg.risk) S.auto.risk = sanitizeRisk(cfg.risk);
    /* 也接受扁平风控字段 */
    var flat = {};
    Object.keys(DEFAULT_RISK).forEach(function (k) { if (cfg[k] != null) flat[k] = cfg[k]; });
    if (Object.keys(flat).length) S.auto.risk = sanitizeRisk(flat);
    var copyPatch = Object.assign({}, cfg.copy || {});
    ['sizing','copyRatio','fixedMarginUsd','minMarginUsd','followClose','followLeverage','leverage','dedupWindowMs','stopCooldownMs','coins','sides']
      .forEach(function (k) { if (cfg[k] != null) copyPatch[k] = cfg[k]; });
    if (Object.keys(copyPatch).length) {
      S.auto.copy = Object.assign(clone(DEFAULT_COPY), S.auto.copy || {}, copyPatch);
      S.auto.copy.sizing = S.auto.copy.sizing === 'fixed' ? 'fixed' : 'proportional';
      S.auto.copy.copyRatio = clamp(S.auto.copy.copyRatio, 0, 1, 0.01);
      S.auto.copy.fixedMarginUsd = clamp(S.auto.copy.fixedMarginUsd, 1, LIMITS.maxOrderUsd, 50);
      S.auto.copy.minMarginUsd = clamp(S.auto.copy.minMarginUsd, 0, LIMITS.maxOrderUsd, 10);
      S.auto.copy.leverage = clamp(S.auto.copy.leverage, 1, LIMITS.maxLeverage, 1);
      S.auto.copy.dedupWindowMs = clamp(S.auto.copy.dedupWindowMs, 0, 3600000, LIMITS.dedupWindowMs);
      S.auto.copy.stopCooldownMs = clamp(S.auto.copy.stopCooldownMs, 0, 86400000, LIMITS.stopCooldownMs);
      S.auto.copy.coins = (S.auto.copy.coins || []).map(function (x) { return String(x).toUpperCase().replace(/USDT$/, ''); });
      S.auto.copy.sides = (S.auto.copy.sides || []).map(function (x) { return String(x).toLowerCase(); });
    }
    if (cfg.whitelist) S.auto.whitelist = cfg.whitelist.map(function (x) { return String(x).toLowerCase(); });
    if (cfg.blacklist) S.auto.blacklist = cfg.blacklist.map(function (x) { return String(x).toLowerCase(); });
    persist(); renderPanel();
    log('auto-configure', '自动跟单参数已更新（模式 ' + S.auto.mode + (S.auto.testnet ? '+testnet' : '') + '，仓位 ' +
      (S.auto.copy.sizing === 'fixed' ? '固定 $' + S.auto.copy.fixedMarginUsd : '比例 ' + (S.auto.copy.copyRatio * 100) + '%') +
      '，单笔上限 $' + S.auto.risk.maxOrderUsd +
      '，杠杆≤' + S.auto.risk.maxLeverage + 'x，持仓≤' + S.auto.risk.maxPositions +
      '，单日熔断 $' + S.auto.risk.dailyLossLimit + '，止损 ' + S.auto.risk.stopLossPct + '%价格）', S.auto.risk);
    return { ok: true, state: getState().auto, mode: S.auto.mode, testnet: !!S.auto.testnet,
      requestedMode: requestedMode, modeIgnored: modeIgnored, warning: modeWarning };
  },
  saveRisk: function (cfg) { return auto.configure(cfg || {}, { saveRiskOnly: true }); },
  setConfig: function (cfg) { return auto.configure(cfg || {}, { saveRiskOnly: true }); },
  /* 状态机：sim 直接启动；real 需 {confirmed:true, confirmText:'我确认风险'} 且已解锁密钥。
     未确认时进入 real-pending-confirm 并返回确认要求（UI 负责采集确认词）。 */
  start: function (opts) {
    opts = opts || {};
    /* 已运行：重复 start 不停机、不重置；请求模式不同明确报错并保持当前运行 */
    if (S.auto.enabled) {
      if (opts.mode != null) {
        var nm0 = normalizeMode(opts.mode);
        if (!nm0.ok) return { ok: false, reason: nm0.reason, mode: S.auto.mode, state: S.auto.state };
        if (nm0.mode !== S.auto.mode)
          return { ok: false, modeMismatch: true, mode: S.auto.mode, requestedMode: nm0.mode,
            state: S.auto.state, reason: '自动跟单已在 ' + S.auto.mode + ' 模式运行，未切换、未停止；如需切换请先手动停止' };
      }
      if (opts.risk || opts.whitelist) auto.configure(opts, { saveRiskOnly: true });
      return { ok: true, alreadyRunning: true, mode: S.auto.mode, state: S.auto.state };
    }
    if (opts.mode || opts.risk || opts.whitelist) {
      var cfgRes = auto.configure(opts);
      if (!cfgRes.ok) return cfgRes;
    }
    if (S.auto.mode === 'real') {
      var warnings = [
        '真实跟单会用真钱下单，可能快速亏损，甚至亏光保证金',
        'Binance / Hyperliquid 真实下单代码均未实盘验证；Hyperliquid 只用 API wallet 私钥，绝不填主钱包私钥',
        '请确认 API 密钥已关闭提币权限、只开合约交易、已绑 IP 白名单',
        '建议先用测试网（testnet）完整跑通，再考虑小额真实'
      ];
      if (opts.confirmed !== true || opts.confirmText !== CONFIRM_TEXT) {
        S.auto.state = 'real-pending-confirm'; S.auto.enabled = false; persist(); renderPanel();
        log('warn', '真实跟单待二次确认（需输入确认词），尚未开启');
        return { ok: false, needsConfirmation: true, needConfirm: true, warnings: warnings, state: S.auto.state };
      }
      if (!unlockedCred) {
        S.auto.state = 'real-pending-confirm'; persist();
        return { ok: false, needsCredential: true, reason: '请先保存并解锁 API 密钥', warnings: warnings, state: S.auto.state };
      }
      S.auto.enabled = true; S.auto.halted = false; S.auto.haltReason = '';
      S.auto.state = 'real-running'; S.auto.startedAt = now(); persist(); renderPanel();
      log('enable', '⚠ 真实自动跟单已开启（' + unlockedCred.exchange + (unlockedCred.testnet ? ' 测试网' : ' 真实账户') + '，未实盘验证）');
      emit('auto-start', { mode: 'real' });
      return { ok: true, state: S.auto.state, warnings: warnings, unverified: true };
    }
    S.auto.enabled = true; S.auto.halted = false; S.auto.haltReason = '';
    S.auto.state = 'sim-running'; S.auto.startedAt = now(); persist(); renderPanel();
    log('enable', '自动跟单已开启（模拟模式，不动真钱）');
    emit('auto-start', { mode: 'sim' });
    return { ok: true, state: S.auto.state };
  },
  stop: function () {
    S.auto.enabled = false;
    if (S.auto.state !== 'halted' && S.auto.state !== 'killed') S.auto.state = 'off';
    persist(); renderPanel();
    log('disable', '自动跟单已关闭（已有持仓保留，止损/熔断监控继续）');
    emit('auto-stop', {});
    return { ok: true, state: S.auto.state };
  },
  /* 一键全停：最高优先级。停自动+（默认）模拟进单，平模拟仓；
     真实仓不自动平（未实盘验证），逐笔强提醒手动平。opts.includePaper=false 可只停自动。 */
  killAll: function (opts) {
    opts = opts || {};
    var includePaper = opts.includePaper !== false;
    S.auto.enabled = false; S.auto.halted = true; S.auto.state = 'killed';
    S.auto.haltReason = '一键全停';
    var simClosed = 0, realOpen = [];
    S.auto.positions.slice().forEach(function (p) {
      if (p.mode === 'sim') { autoCloseSim(p, markOf(p.coin) || p.entry, '一键全停'); simClosed++; }
      else { realOpen.push(p); log('warn', '⛔ 一键全停：真实持仓 ' + p.coin + ' ' + p.side + ' 请立即到交易所手动平仓核对（自动平仓未实盘验证）', p); }
    });
    var paperClosed = 0, paperOrdersCancelled = 0;
    if (includePaper) {
      S.paper.running = false;
      (S.paper.orders || []).filter(function (o) { return o.status === 'pending'; }).slice()
        .forEach(function (o) { if (paperCancelOrder(o.id, '一键全停').ok) paperOrdersCancelled++; });
      paperClosed = paper.closeAll().closed;
    }
    /* autoCloseSim 内的熔断检查可能改状态，恢复 killed */
    S.auto.enabled = false; S.auto.halted = true; S.auto.state = 'killed'; S.auto.haltReason = '一键全停';
    persist(); renderPanel();
    log('halt', '⛔ 一键全停完成：自动模拟平仓 ' + simClosed + ' 笔，模拟跟单平仓 ' + paperClosed +
      ' 笔，撤销模拟挂单 ' + paperOrdersCancelled + ' 笔，真实持仓待手动平 ' + realOpen.length + ' 笔');
    emit('kill', { simClosed: simClosed, paperClosed: paperClosed, paperOrdersCancelled: paperOrdersCancelled, realOpen: realOpen });
    return { ok: true, state: 'killed', simClosed: simClosed, paperClosed: paperClosed,
      paperOrdersCancelled: paperOrdersCancelled,
      realPositionsNeedManualClose: realOpen.map(presentPosition) };
  },
  closePosition: function (id, price, opts) {
    if (price && typeof price === 'object') { opts = price; price = opts.price; }
    opts = opts || {};
    var pos = S.auto.positions.filter(function (p) { return p.id === id; })[0];
    if (!pos) return { ok: false, reason: '自动跟单持仓不存在' };
    if (pos.mode === 'real') {
      if (opts.confirmed !== true && opts.confirm !== true)
        return { ok: false, needConfirm: true, needsConfirmation: true,
          reason: '真实持仓平仓需确认（传 {confirmed:true} 后尝试真实平仓，未实盘验证，请到交易所核对）',
          position: presentPosition(pos) };
      return closeRealPosition(pos, 'auto', '手动平仓', num(price, markOf(pos.coin) || pos.entry));
    }
    return { ok: true, record: autoCloseSim(pos, num(price, markOf(pos.coin) || pos.entry), '手动平仓') };
  }
};

/* ================= 密钥：AES-GCM 加密只存本机 ================= */
function b64(buf) { var u = new Uint8Array(buf), s = ''; for (var i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); return btoa(s); }
function unb64(s) { var bin = atob(s), u = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }
function subtle() {
  var c = (typeof crypto !== 'undefined' && crypto.subtle) ? crypto :
    (typeof global !== 'undefined' && global.crypto && global.crypto.subtle ? global.crypto : null);
  if (!c) throw new Error('当前环境不支持 WebCrypto 加密存储（需 HTTPS 或 localhost）');
  return c;
}
async function deriveKey(pass, salt) {
  var c = subtle();
  var km = await c.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
  return c.subtle.deriveKey({ name: 'PBKDF2', salt: salt, iterations: 120000, hash: 'SHA-256' },
    km, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
var credentials = {
  save: async function (cred, pass) {
    if (!pass || String(pass).length < 6) throw new Error('加密口令至少 6 位');
    if (!cred || !cred.apiSecret) throw new Error('API Secret / API wallet 私钥不能为空');
    var exchange = cred.exchange || 'binance';
    if (exchange === 'hyperliquid') {
      if (!/^(0x)?[0-9a-fA-F]{64}$/.test(String(cred.apiSecret).trim()))
        throw new Error('Hyperliquid 需填 API wallet（agent）私钥（64 位十六进制）；绝不填主钱包私钥');
    } else if (!cred.apiKey) throw new Error('API Key / Secret 不能为空');
    var c = subtle();
    var salt = c.getRandomValues(new Uint8Array(16)), iv = c.getRandomValues(new Uint8Array(12));
    var key = await deriveKey(pass, salt);
    var clean = { exchange: exchange, apiKey: String(cred.apiKey || '').trim(),
      apiSecret: String(cred.apiSecret).trim(), testnet: !!cred.testnet,
      vaultAddress: cred.vaultAddress ? String(cred.vaultAddress).trim() : null };
    var ct = await c.subtle.encrypt({ name: 'AES-GCM', iv: iv }, key, new TextEncoder().encode(JSON.stringify(clean)));
    /* 只存密文+交易所元信息；密钥绝不上传、绝不明文落盘 */
    save(CREDK, { salt: b64(salt), iv: b64(iv), ct: b64(ct), exchange: clean.exchange, testnet: clean.testnet, savedAt: now() });
    unlockedCred = clean;
    connection.connect();
    log('cred', 'API 密钥已 AES-GCM 加密保存在本机（' + clean.exchange + (clean.testnet ? ' 测试网' : '') +
      '）。' + (clean.exchange === 'hyperliquid'
        ? '请确认填的是 API wallet 私钥而非主钱包私钥（API wallet 不能提币）'
        : '请确认已关闭提币权限、只开合约交易、绑定 IP 白名单'));
    return { ok: true, status: credentials.status() };
  },
  unlock: async function (pass) {
    var saved = load(CREDK, null);
    if (!saved) throw new Error('本机没有保存的密钥');
    var c = subtle();
    var key = await deriveKey(pass, unb64(saved.salt));
    var pt = await c.subtle.decrypt({ name: 'AES-GCM', iv: unb64(saved.iv) }, key, unb64(saved.ct));
    unlockedCred = JSON.parse(new TextDecoder().decode(pt));
    connection.connect();
    log('cred', 'API 密钥已解锁（仅本次打开期间驻留内存，刷新即失效）');
    return { ok: true, status: credentials.status() };
  },
  lock: function () { unlockedCred = null; connection.disconnect(); log('cred', 'API 密钥已锁定（内存清除）'); return { ok: true }; },
  clear: function () {
    storage.remove(CREDK); unlockedCred = null; connection.disconnect();
    log('cred', '已删除本机保存的 API 密钥');
    return { ok: true };
  },
  status: function () {
    var saved = load(CREDK, null);
    return {
      saved: !!saved, unlocked: !!unlockedCred,
      exchange: saved ? saved.exchange : null, testnet: saved ? !!saved.testnet : null,
      savedAt: saved ? saved.savedAt : null,
      warning: '密钥只存本机加密文件、绝不上传；Binance 请关闭提币权限、只开合约交易、绑定 IP 白名单；Hyperliquid 只填 API wallet 私钥，绝不填主钱包私钥'
    };
  }
};


/* ================= v3.2 交易所自动连接（只读同步；不等于自动下单） =================
 * 保存/解锁密钥后自动检测连接并同步余额/持仓/挂单，断线自动重连。
 * 密钥口令加密存本机：重启后需输一次口令解锁才能连接（不能明文存密钥换自动）。
 * 真实下单仍默认关闭、需手动开启二次确认，与自动连接完全隔离。 */
var connState = { status: 'unconfigured', exchange: null, testnet: null, balance: null,
  positions: [], openOrders: [], lastSyncAt: null, error: null, retry: 0 };
var connTimer = null, connWanted = false;
function connSnapshot() { return clone(connState); }
function setConn(patch) { Object.assign(connState, patch); emit('connection', connSnapshot()); }
async function syncAccount() {
  var c = unlockedCred;
  if (!c) throw new Error('未解锁密钥');
  if (c.exchange === 'binance') {
    var acct = await binanceSigned('/fapi/v2/account', {}, 'GET');
    var pos = await binanceSigned('/fapi/v2/positionRisk', {}, 'GET');
    var orders = await binanceSigned('/fapi/v1/openOrders', {}, 'GET');
    return { balance: num(acct.totalWalletBalance, null),
      available: num(acct.availableBalance, null),
      positions: (Array.isArray(pos) ? pos : []).filter(function (x) { return Math.abs(num(x.positionAmt, 0)) > 0; })
        .map(function (x) { return { symbol: x.symbol, side: num(x.positionAmt, 0) > 0 ? '做多' : '做空',
          qty: Math.abs(num(x.positionAmt, 0)), entry: num(x.entryPrice, null),
          pnl: num(x.unRealizedProfit, null), leverage: num(x.leverage, null) }; }),
      openOrders: (Array.isArray(orders) ? orders : []).map(function (o) {
        return { symbol: o.symbol, side: o.side, type: o.type, price: num(o.price, null), qty: num(o.origQty, null) }; }) };
  }
  if (c.exchange === 'hyperliquid') {
    if (!c.apiKey) throw new Error('Hyperliquid 同步需填主账户地址（API Key 栏），只填 API wallet 私钥无法查余额持仓');
    var f = fetchFnSafe(); if (!f) throw new Error('当前环境无 fetch');
    var base = c.testnet ? 'https://api.hyperliquid-testnet.xyz/info' : 'https://api.hyperliquid.xyz/info';
    async function info(body) { var r = await f(base, { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error('Hyperliquid 返回 ' + r.status); return r.json(); }
    var state = await info({ type: 'clearinghouseState', user: c.apiKey });
    var oo = await info({ type: 'openOrders', user: c.apiKey });
    return { balance: state.marginSummary ? num(state.marginSummary.accountValue, null) : null,
      available: num(state.withdrawable, null),
      positions: (state.assetPositions || []).map(function (x) { var q = x.position || {};
        return { symbol: q.coin, side: num(q.szi, 0) > 0 ? '做多' : '做空', qty: Math.abs(num(q.szi, 0)),
          entry: num(q.entryPx, null), pnl: num(q.unrealizedPnl, null),
          leverage: q.leverage ? q.leverage.value : null }; }),
      openOrders: (Array.isArray(oo) ? oo : []).map(function (o) {
        return { symbol: o.coin, side: o.side, type: o.orderType || '限价', price: num(o.limitPx, null), qty: num(o.sz, null) }; }) };
  }
  throw new Error('不支持的交易所：' + c.exchange);
}
var connection = {
  status: function () {
    var cred = credentials.status();
    if (!cred.saved) return Object.assign(connSnapshot(), { status: 'unconfigured',
      hint: '未配置交易所 API，点「配置交易所」填写（不要开启提现权限）' });
    if (!cred.unlocked) return Object.assign(connSnapshot(), { status: 'locked',
      exchange: cred.exchange, testnet: cred.testnet,
      hint: '已保存加密密钥，输一次口令解锁后自动连接同步' });
    return connSnapshot();
  },
  connect: async function () {
    connWanted = true;
    var cred = credentials.status();
    if (!cred.saved) { setConn({ status: 'unconfigured', error: null }); return connSnapshot(); }
    if (!unlockedCred) { setConn({ status: 'locked', exchange: cred.exchange, testnet: cred.testnet }); return connSnapshot(); }
    setConn({ status: 'connecting', exchange: unlockedCred.exchange, testnet: !!unlockedCred.testnet, error: null });
    try {
      var synced = await syncAccount();
      connState.retry = 0;
      setConn({ status: 'connected', balance: synced.balance, available: synced.available,
        positions: synced.positions, openOrders: synced.openOrders, lastSyncAt: now(), error: null });
      log('conn', '交易所已自动连接并只读同步（' + unlockedCred.exchange +
        (unlockedCred.testnet ? ' 测试网' : '') + '）：余额 ' +
        (synced.balance == null ? '--' : '$' + synced.balance.toFixed(2)) +
        '，持仓 ' + synced.positions.length + '，挂单 ' + synced.openOrders.length +
        '。自动连接不等于自动下单，真实下单仍默认关闭。');
    } catch (e) {
      var tr = translateOrderError(e);
      setConn({ status: 'error', error: tr.human + ' ' + tr.fix });
      log('error', '交易所自动连接失败：' + tr.human + ' ' + tr.fix + '（原始：' + tr.raw + '）');
      connection._scheduleRetry();
    }
    return connSnapshot();
  },
  _scheduleRetry: function () {
    if (!connWanted || !unlockedCred || connTimer) return;
    connState.retry = Math.min(6, (connState.retry || 0) + 1);
    var delay = Math.min(60000, 5000 * Math.pow(2, connState.retry - 1));
    connTimer = setTimeout(function () { connTimer = null;
      if (connWanted && unlockedCred) connection.connect(); }, delay);
    if (connTimer && connTimer.unref) connTimer.unref();
  },
  disconnect: function () {
    connWanted = false;
    if (connTimer) { clearTimeout(connTimer); connTimer = null; }
    setConn({ status: credentials.status().saved ? 'locked' : 'unconfigured',
      balance: null, positions: [], openOrders: [], error: null });
    return connSnapshot();
  },
  sync: function () { return connection.connect(); }
};

/* ================= v3.2 下单报错翻译 + 预检 ================= */
function translateOrderError(err) {
  var raw = String((err && err.message) || err || '未知错误');
  var code = err && err.code != null ? err.code : null;
  if (code == null) { var m = raw.match(/"code"\s*:\s*(-?\d+)|code[=:\s]+(-?\d+)/i);
    if (m) code = Number(m[1] || m[2]); }
  var table = {
    '-1021': ['手机/电脑时间与交易所差太多', '已自动校时重试；还不行就把设备时间设为自动同步。'],
    '-1022': ['签名不对', '多半是 Secret 填错或复制时多了空格，重新复制保存密钥。'],
    '-2014': ['API Key 格式不对', '重新复制完整的 API Key，不要带空格。'],
    '-2015': ['API 权限或 IP 白名单不对', '到交易所检查：开启合约交易权限、关闭提现、IP 白名单加上当前网络 IP。'],
    '-2019': ['保证金不足', '减小单笔金额/杠杆，或先充值到合约账户。'],
    '-2021': ['触发价会立即成交，交易所拒绝', '把止损/触发价改到现价另一侧再下。'],
    '-2022': ['只减仓单被拒（当前没有可减的仓位）', '先确认有反向持仓，或关掉只减仓。'],
    '-2027': ['超过该币最大持仓上限', '减小金额或先平一部分仓。'],
    '-4005': ['数量精度不对', '已按交易所步长自动取整；还报错就减小/增大金额换个数量。'],
    '-4013': ['价格低于该币最小价格', '提高限价或改市价单。'],
    '-4014': ['价格精度不对', '已按最小价位自动取整；还报错就改市价单。'],
    '-4061': ['账户是双向持仓模式，订单缺持仓方向', '已自动识别双向模式补方向；还报错去交易所改单向持仓。'],
    '-4118': ['只减仓参数与持仓模式冲突', '双向模式下已自动去掉只减仓参数重试。'],
    '-4164': ['金额太小，低于最小下单额', '加大单笔金额（保证金×杠杆）到最小名义价值以上。'],
    '-4046': ['保证金模式无需修改', '不用处理，可继续下单。'],
    '-4047': ['有挂单/持仓时不能改保证金模式', '先撤挂单或平仓，再改全仓/逐仓。'],
    '-4028': ['杠杆超出该币上限', '降低杠杆再下。'],
    '-1003': ['请求太频繁被限流', '等一分钟再试，不要连点。'],
    '-1121': ['交易所没有这个交易对', '换主流币种，或确认该币在该交易所已上线合约。']
  };
  if (code != null && table[String(code)])
    return { code: code, human: table[String(code)][0] + '（错误码 ' + code + '）', fix: table[String(code)][1], raw: raw };
  if (/451|restricted location|地区|not available in your/i.test(raw))
    return { code: code, human: '当前地区被交易所限制', fix: '换 Hyperliquid 通道或测试网；不要用违规方式绕地区限制。', raw: raw };
  if (/insufficient|margin.*not enough|余额|保证金不足/i.test(raw))
    return { code: code, human: '余额/保证金不足', fix: '减小单笔金额/杠杆，或充值到合约账户。', raw: raw };
  if (/minimum.*(notional|order)|min.*\$ ?10|低于最小/i.test(raw))
    return { code: code, human: '金额太小，低于最小下单额', fix: '加大单笔金额（保证金×杠杆）。', raw: raw };
  if (/agent|not authorized|unauthorized|invalid signature|签名/i.test(raw))
    return { code: code, human: 'API 钱包未授权或签名不对', fix: 'Hyperliquid 先在官网批准 API wallet；Binance 检查 Key/Secret 与 IP 白名单。绝不填主钱包私钥。', raw: raw };
  if (/fetch|network|timeout|超时|ECONN|Failed/i.test(raw))
    return { code: code, human: '网络连不上交易所', fix: '检查网络后重试；连接状态里可点重新连接。', raw: raw };
  if (/无此|no such|invalid symbol/i.test(raw))
    return { code: code, human: '该交易所没有这个币的合约', fix: '换币种或换交易所通道。', raw: raw };
  return { code: code, human: raw, fix: '把原始错误复制进 Bug 总结一键分享给 Amani 排查。', raw: raw };
}
async function precheckOrder(order) {
  order = order || {};
  var problems = [];
  var coin = String(order.coin || order.symbol || '').toUpperCase().replace(/USDT$/, '');
  var margin = num(order.marginUsd != null ? order.marginUsd : order.amountUsd, 0);
  var lev = Math.max(1, num(order.leverage, 1));
  var price = num(order.price, null) || markOf(coin);
  if (!coin) problems.push('没选币种，先选币再下单。');
  if (!order.side) problems.push('没选方向（做多/做空）。');
  if (!(margin > 0)) problems.push('单笔金额要大于 0。');
  if (!(price > 0)) problems.push('暂无现价，等行情刷新后再下单。');
  var r = S.auto.risk;
  if (margin > r.maxOrderUsd) problems.push('单笔保证金 $' + margin + ' 超过风控上限 $' + r.maxOrderUsd + '，减小金额或先调风控。');
  if (lev > r.maxLeverage) problems.push('杠杆 ' + lev + 'x 超过风控上限 ' + r.maxLeverage + 'x，降低杠杆。');
  if (S.auto.halted) problems.push('已熔断/一键全停，先解除熔断再下单。');
  if (order.real) {
    if (!unlockedCred) problems.push('交易所还没连接：先保存并解锁 API 密钥（不要开启提现权限），自动连接成功后再下单。');
    else {
      if (connState.status !== 'connected') problems.push('交易所连接状态是「' + connState.status + '」，等自动连接成功或点重新连接后再下单。');
      if (connState.available != null && margin > connState.available)
        problems.push('可用余额 $' + connState.available.toFixed(2) + ' 小于单笔保证金 $' + margin + '，减小金额或充值。');
      if (unlockedCred.exchange === 'hyperliquid' && margin * lev < 10)
        problems.push('Hyperliquid 最小下单额 $10，当前名义价值 $' + (margin * lev).toFixed(2) + ' 太小，加大金额或杠杆。');
      if (unlockedCred.exchange === 'binance' && coin && price > 0) {
        try { var flt = await binanceFilters(coin + 'USDT');
          var qty = margin * lev / price;
          if (flt.stepSize) qty = floorToStep(qty, flt.stepSize);
          if (flt.minQty && qty < flt.minQty)
            problems.push('数量太小：按精度取整后 ' + qty + '，最少 ' + flt.minQty + '，加大金额。');
          if (flt.minNotional && qty * price < flt.minNotional)
            problems.push('金额太小：名义价值 $' + (qty * price).toFixed(2) + '，最少 $' + flt.minNotional + '，加大金额或杠杆。');
        } catch (e) { problems.push('拉不到 ' + coin + ' 的精度规则（' + translateOrderError(e).human + '），稍后重试。'); }
      }
    }
  }
  return { ok: !problems.length, problems: problems };
}

/* ================= 真实下单：Binance 合约 + Hyperliquid（均含测试网，未实盘验证） =================
 * ⚠ 两条真实路径都未实盘验证：默认关闭、二次确认、逐单到交易所核对。
 * Binance：HMAC-SHA256 签名，数量/价格按 exchangeInfo 的 stepSize/tickSize 向下取整。
 * Hyperliquid：API wallet（agent）私钥做 EIP-712 L1 签名（纯 JS keccak256+secp256k1+msgpack，
 *   无第三方库）；市价单以 IOC 限价+滑点保护实现。API wallet 不能提币；
 *   绝不填主钱包私钥。apiKey 填主账户地址（仅记录/核对），apiSecret 填 agent 私钥。 */
var fetchOverride = null;
function fetchFnSafe() {
  if (fetchOverride) return fetchOverride;
  return typeof fetch !== 'undefined' ? fetch : null;
}
async function hmacHex(secret, msg) {
  var c = subtle();
  var key = await c.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  var sig = await c.subtle.sign('HMAC', key, new TextEncoder().encode(msg));
  return Array.from(new Uint8Array(sig)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
}
var binanceTimeOffset = 0, binanceTimeSyncedAt = 0;
async function binanceSyncTime(testnet) {
  var f = fetchFnSafe(); if (!f) return;
  var base = testnet ? 'https://testnet.binancefuture.com' : 'https://fapi.binance.com';
  var t0 = now();
  var resp = await f(base + '/fapi/v1/time');
  var data = await resp.json().catch(function () { return {}; });
  if (data.serverTime) { binanceTimeOffset = data.serverTime - (t0 + now()) / 2; binanceTimeSyncedAt = now(); }
}
async function binanceSigned(path, paramsObj, method, retried) {
  var c = unlockedCred;
  var f = fetchFnSafe();
  if (!f) throw new Error('当前环境无 fetch，无法发送真实订单');
  if (!binanceTimeSyncedAt || now() - binanceTimeSyncedAt > 3600000) {
    try { await binanceSyncTime(!!c.testnet); } catch (e) {}
  }
  var base = c.testnet ? 'https://testnet.binancefuture.com' : 'https://fapi.binance.com';
  var qs = Object.keys(paramsObj).map(function (k) {
    return encodeURIComponent(k) + '=' + encodeURIComponent(paramsObj[k]);
  }).join('&') + (Object.keys(paramsObj).length ? '&' : '') +
    'recvWindow=10000&timestamp=' + Math.round(now() + binanceTimeOffset);
  var signature = await hmacHex(c.apiSecret, qs);
  var resp = await f(base + path + '?' + qs + '&signature=' + signature, {
    method: method || 'POST', headers: { 'X-MBX-APIKEY': c.apiKey }
  });
  var data = await resp.json().catch(function () { return {}; });
  if (!resp.ok) {
    if (data.code === -1021 && !retried) { /* 时间偏差：自动校时重试一次 */
      try { await binanceSyncTime(!!c.testnet); } catch (e) {}
      log('warn', 'Binance 时间偏差过大，已自动校时（偏差 ' + Math.round(binanceTimeOffset) + 'ms）重试');
      return binanceSigned(path, paramsObj, method, true);
    }
    var err = new Error('Binance 返回 ' + resp.status + '：' + (data.msg || JSON.stringify(data).slice(0, 200)));
    err.code = data.code; err.raw = JSON.stringify(data).slice(0, 300);
    throw err;
  }
  return data;
}
var binanceFilterCache = {};
async function binanceFilters(symbol) {
  var c = unlockedCred, key = (c.testnet ? 'testnet:' : 'main:') + symbol;
  if (binanceFilterCache[key]) return binanceFilterCache[key];
  var f = fetchFnSafe();
  var base = c.testnet ? 'https://testnet.binancefuture.com' : 'https://fapi.binance.com';
  var resp = await f(base + '/fapi/v1/exchangeInfo?symbol=' + symbol);
  var data = await resp.json();
  var sym = (data.symbols || [])[0];
  if (!sym) throw new Error('Binance 无此合约：' + symbol);
  var out = { stepSize: null, tickSize: null, minQty: null, minNotional: null };
  (sym.filters || []).forEach(function (flt) {
    if (flt.filterType === 'LOT_SIZE') { out.stepSize = num(flt.stepSize, null); out.minQty = num(flt.minQty, null); }
    if (flt.filterType === 'PRICE_FILTER') out.tickSize = num(flt.tickSize, null);
    if (flt.filterType === 'MIN_NOTIONAL') out.minNotional = num(flt.notional, null);
  });
  binanceFilterCache[key] = out;
  return out;
}
function floorToStep(v, step) {
  if (!(step > 0)) return v;
  var decimals = Math.max(0, Math.ceil(-Math.log10(step)));
  return Number((Math.floor(v / step + 1e-9) * step).toFixed(decimals));
}
function fmtQty(qty, step) {
  if (step > 0) {
    var d = Math.max(0, Math.ceil(-Math.log10(step)));
    return qty.toFixed(d);
  }
  return qty >= 100 ? qty.toFixed(1) : qty >= 1 ? qty.toFixed(3) : qty >= 0.01 ? qty.toFixed(4) : qty.toFixed(6);
}

/* ---------- Hyperliquid 纯 JS 加密原语（keccak256 / secp256k1 / msgpack） ---------- */
function bytesToHex(b) { return Array.from(b).map(function (x) { return x.toString(16).padStart(2, '0'); }).join(''); }
function hexToBytes(h) {
  h = String(h).replace(/^0x/i, '');
  if (h.length % 2) h = '0' + h;
  var out = new Uint8Array(h.length / 2);
  for (var i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
  return out;
}
function utf8Bytes(str) { return new TextEncoder().encode(str); }
function concatBytes(parts) {
  var len = parts.reduce(function (a, x) { return a + x.length; }, 0), out = new Uint8Array(len), o = 0;
  parts.forEach(function (x) { out.set(x, o); o += x.length; });
  return out;
}
var KECCAK_RC = ['0000000000000001','0000000000008082','800000000000808a','8000000080008000',
  '000000000000808b','0000000080000001','8000000080008081','8000000000008009','000000000000008a',
  '0000000000000088','0000000080008009','000000008000000a','000000008000808b','800000000000008b',
  '8000000000008089','8000000000008003','8000000000008002','8000000000000080','000000000000800a',
  '800000008000000a','8000000080008081','8000000000008080','0000000080000001','8000000080008008']
  .map(function (h) { return BigInt('0x' + h); });
var KECCAK_ROT = [0,1,62,28,27, 36,44,6,55,20, 3,10,43,25,39, 41,45,15,21,8, 18,2,61,56,14];
var KECCAK_PI = [0,10,20,5,15, 16,1,11,21,6, 7,17,2,12,22, 23,8,18,3,13, 14,24,9,19,4];
var MASK64 = (1n << 64n) - 1n;
function rotl64(x, n) { n = BigInt(n); return n === 0n ? x : (((x << n) | (x >> (64n - n))) & MASK64); }
function keccakF1600(st) {
  for (var round = 0; round < 24; round++) {
    var c = [], d = [], i, x, y;
    for (x = 0; x < 5; x++) c[x] = st[x] ^ st[x + 5] ^ st[x + 10] ^ st[x + 15] ^ st[x + 20];
    for (x = 0; x < 5; x++) d[x] = c[(x + 4) % 5] ^ rotl64(c[(x + 1) % 5], 1);
    for (i = 0; i < 25; i++) st[i] ^= d[i % 5];
    var b = new Array(25);
    for (i = 0; i < 25; i++) b[KECCAK_PI[i]] = rotl64(st[i], KECCAK_ROT[i]);
    for (y = 0; y < 5; y++) for (x = 0; x < 5; x++)
      st[x + 5 * y] = b[x + 5 * y] ^ ((~b[((x + 1) % 5) + 5 * y] & MASK64) & b[((x + 2) % 5) + 5 * y]);
    st[0] ^= KECCAK_RC[round];
  }
}
function keccak256(data) {
  var rate = 136, st = new Array(25).fill(0n);
  var padded = Array.from(data);
  padded.push(0x01); // Keccak 填充（非 SHA3 的 0x06）
  while (padded.length % rate !== rate - 1) padded.push(0);
  padded.push(0x80);
  for (var off = 0; off < padded.length; off += rate) {
    for (var i = 0; i < rate; i++) {
      st[Math.floor(i / 8)] ^= BigInt(padded[off + i]) << BigInt((i % 8) * 8);
    }
    keccakF1600(st);
  }
  var out = new Uint8Array(32);
  for (var j = 0; j < 32; j++) out[j] = Number((st[Math.floor(j / 8)] >> BigInt((j % 8) * 8)) & 0xffn);
  return out;
}
var SECP = {
  p: BigInt('0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2f'),
  n: BigInt('0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141'),
  gx: BigInt('0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'),
  gy: BigInt('0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8')
};
function modPow(base, exp, mod) {
  var r = 1n; base %= mod;
  while (exp > 0n) { if (exp & 1n) r = r * base % mod; base = base * base % mod; exp >>= 1n; }
  return r;
}
function modInv(a, mod) { return modPow(((a % mod) + mod) % mod, mod - 2n, mod); }
function pointAdd(P, Q) {
  if (!P) return Q; if (!Q) return P;
  var p = SECP.p, lam;
  if (P.x === Q.x) {
    if ((P.y + Q.y) % p === 0n) return null;
    lam = 3n * P.x * P.x % p * modInv(2n * P.y, p) % p;
  } else lam = (Q.y - P.y) * modInv(Q.x - P.x, p) % p;
  lam = ((lam % p) + p) % p;
  var x = ((lam * lam - P.x - Q.x) % p + p) % p;
  var y = ((lam * (P.x - x) - P.y) % p + p) % p;
  return { x: x, y: y };
}
function pointMul(k, P) {
  var r = null, add = P || { x: SECP.gx, y: SECP.gy };
  k = ((k % SECP.n) + SECP.n) % SECP.n;
  while (k > 0n) { if (k & 1n) r = pointAdd(r, add); add = pointAdd(add, add); k >>= 1n; }
  return r;
}
function bigIntTo32(v) { return hexToBytes(v.toString(16).padStart(64, '0')); }
function addressFromPoint(P) {
  var hash = keccak256(concatBytes([bigIntTo32(P.x), bigIntTo32(P.y)]));
  return '0x' + bytesToHex(hash.slice(12));
}
function hlAddressFromPrivateKey(privHex) {
  var d = BigInt('0x' + String(privHex).replace(/^0x/i, ''));
  if (d <= 0n || d >= SECP.n) throw new Error('无效的 API wallet 私钥');
  return addressFromPoint(pointMul(d));
}
function randomScalar() {
  var buf = new Uint8Array(32);
  var c = typeof crypto !== 'undefined' ? crypto : (global.crypto || null);
  if (c && c.getRandomValues) c.getRandomValues(buf);
  else for (var i = 0; i < 32; i++) buf[i] = Math.floor(Math.random() * 256);
  var k = BigInt('0x' + bytesToHex(buf)) % (SECP.n - 1n) + 1n;
  return k;
}
function signDigest(privHex, digest) {
  var d = BigInt('0x' + String(privHex).replace(/^0x/i, ''));
  if (d <= 0n || d >= SECP.n) throw new Error('无效的 API wallet 私钥');
  var z = BigInt('0x' + bytesToHex(digest));
  for (;;) {
    var k = randomScalar(), R = pointMul(k);
    var r = R.x % SECP.n;
    if (r === 0n) continue;
    var s = modInv(k, SECP.n) * ((z + r * d) % SECP.n) % SECP.n;
    if (s === 0n) continue;
    var recid = Number(R.y & 1n) | (R.x >= SECP.n ? 2 : 0);
    if (s > SECP.n / 2n) { s = SECP.n - s; recid ^= 1; } // low-s
    return { r: '0x' + r.toString(16).padStart(64, '0'),
             s: '0x' + s.toString(16).padStart(64, '0'), v: 27 + recid };
  }
}
function recoverAddress(digest, sig) {
  var r = BigInt(sig.r), s = BigInt(sig.s), recid = sig.v - 27;
  var x = r + BigInt(recid >> 1) * SECP.n;
  if (x >= SECP.p) throw new Error('签名 r 超出范围');
  var alpha = (modPow(x, 3n, SECP.p) + 7n) % SECP.p;
  var beta = modPow(alpha, (SECP.p + 1n) / 4n, SECP.p);
  var y = (Number(beta & 1n) === (recid & 1)) ? beta : SECP.p - beta;
  var z = BigInt('0x' + bytesToHex(digest));
  var rInv = modInv(r, SECP.n);
  var Q = pointAdd(pointMul(s * rInv % SECP.n, { x: x, y: y }),
                   pointMul(((SECP.n - z % SECP.n) * rInv) % SECP.n));
  return addressFromPoint(Q);
}
function msgpackEncode(v) {
  var out = [];
  (function enc(x) {
    if (x === null || x === undefined) { out.push(0xc0); return; }
    if (x === false) { out.push(0xc2); return; }
    if (x === true) { out.push(0xc3); return; }
    if (typeof x === 'number') {
      if (Number.isInteger(x)) {
        if (x >= 0 && x < 128) out.push(x);
        else if (x < 0 && x >= -32) out.push(0x100 + x);
        else if (x >= 0 && x <= 0xff) out.push(0xcc, x);
        else if (x >= 0 && x <= 0xffff) out.push(0xcd, x >> 8, x & 0xff);
        else if (x >= 0 && x <= 0xffffffff) { out.push(0xce); [24,16,8,0].forEach(function (sh) { out.push((x >>> sh) & 0xff); }); }
        else { // uint64
          out.push(0xcf);
          var bx = BigInt(x);
          for (var i = 7; i >= 0; i--) out.push(Number((bx >> BigInt(i * 8)) & 0xffn));
        }
        return;
      }
      out.push(0xcb);
      var dv = new DataView(new ArrayBuffer(8)); dv.setFloat64(0, x);
      for (var j = 0; j < 8; j++) out.push(dv.getUint8(j));
      return;
    }
    if (typeof x === 'string') {
      var bytes = utf8Bytes(x);
      if (bytes.length < 32) out.push(0xa0 | bytes.length);
      else if (bytes.length <= 0xff) out.push(0xd9, bytes.length);
      else out.push(0xda, bytes.length >> 8, bytes.length & 0xff);
      bytes.forEach(function (bb) { out.push(bb); });
      return;
    }
    if (Array.isArray(x)) {
      if (x.length < 16) out.push(0x90 | x.length);
      else out.push(0xdc, x.length >> 8, x.length & 0xff);
      x.forEach(enc); return;
    }
    var keys = Object.keys(x); // 保持插入顺序（HL 签名对字段顺序敏感）
    if (keys.length < 16) out.push(0x80 | keys.length);
    else out.push(0xde, keys.length >> 8, keys.length & 0xff);
    keys.forEach(function (k) { enc(k); enc(x[k]); });
  })(v);
  return new Uint8Array(out);
}
function uint64BE(v) {
  var out = new Uint8Array(8), bx = BigInt(v);
  for (var i = 7; i >= 0; i--) { out[i] = Number(bx & 0xffn); bx >>= 8n; }
  return out;
}
function hlActionHash(action, vaultAddress, nonce, expiresAfter) {
  var parts = [msgpackEncode(action), uint64BE(nonce)];
  if (vaultAddress) parts.push(new Uint8Array([1]), hexToBytes(vaultAddress));
  else parts.push(new Uint8Array([0]));
  if (expiresAfter != null) parts.push(new Uint8Array([0]), uint64BE(expiresAfter));
  return keccak256(concatBytes(parts));
}
function hlL1Digest(action, vaultAddress, nonce, isMainnet, expiresAfter) {
  var connectionId = hlActionHash(action, vaultAddress, nonce, expiresAfter);
  var domainType = keccak256(utf8Bytes('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)'));
  var domainSep = keccak256(concatBytes([domainType, keccak256(utf8Bytes('Exchange')),
    keccak256(utf8Bytes('1')), bigIntTo32(1337n), new Uint8Array(32)]));
  var agentType = keccak256(utf8Bytes('Agent(string source,bytes32 connectionId)'));
  var structHash = keccak256(concatBytes([agentType,
    keccak256(utf8Bytes(isMainnet ? 'a' : 'b')), connectionId]));
  return keccak256(concatBytes([new Uint8Array([0x19, 0x01]), domainSep, structHash]));
}
/* 签 L1 action，返回可直接 POST /exchange 的 payload（不发送） */
function hlSignL1Action(opts) {
  opts = opts || {};
  var nonce = opts.nonce != null ? opts.nonce : now();
  var digest = hlL1Digest(opts.action, opts.vaultAddress || null, nonce,
    opts.isMainnet !== false, opts.expiresAfter != null ? opts.expiresAfter : null);
  var payload = { action: opts.action, nonce: nonce,
    signature: signDigest(opts.privateKey, digest) };
  if (opts.vaultAddress) payload.vaultAddress = opts.vaultAddress;
  if (opts.expiresAfter != null) payload.expiresAfter = opts.expiresAfter;
  return payload;
}
function hlFloatToWire(x) {
  var s = Number(x).toFixed(8);
  if (s.indexOf('.') >= 0) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s === '-0' ? '0' : s;
}
function hlPriceToWire(x) { return hlFloatToWire(Number(Number(x).toPrecision(5))); } // HL 价格 5 位有效数字
function hlBuildOrderAction(o) {
  /* 字段顺序 a,b,p,s,r,t 与官方 SDK 一致 */
  return { type: 'order', orders: [{
    a: o.asset, b: !!o.isBuy, p: hlPriceToWire(o.price), s: hlFloatToWire(o.size),
    r: !!o.reduceOnly, t: { limit: { tif: o.tif || 'Ioc' } }
  }], grouping: 'na' };
}
var hlMetaCache = {};
async function hlAssetIndex(coin, testnet) {
  var key = testnet ? 'testnet' : 'main';
  if (!hlMetaCache[key]) {
    var f = fetchFnSafe();
    if (!f) throw new Error('当前环境无 fetch，无法查询 Hyperliquid meta');
    var resp = await f(testnet ? 'https://api.hyperliquid-testnet.xyz/info' : 'https://api.hyperliquid.xyz/info',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'meta' }) });
    var data = await resp.json();
    hlMetaCache[key] = data.universe || [];
  }
  for (var i = 0; i < hlMetaCache[key].length; i++)
    if (String(hlMetaCache[key][i].name).toUpperCase() === coin)
      return { index: i, szDecimals: num(hlMetaCache[key][i].szDecimals, 4),
        maxLeverage: num(hlMetaCache[key][i].maxLeverage, null) };
  throw new Error('Hyperliquid 无此永续合约：' + coin);
}
async function hlPlaceOrder(s, marginUsd, lev, reduceOnly, opts) {
  opts = opts || {};
  var c = unlockedCred;
  var meta = await hlAssetIndex(s.coin, !!c.testnet);
  var asset = meta.index;
  if (meta.maxLeverage && lev > meta.maxLeverage)
    throw new Error('杠杆 ' + lev + 'x 超过 ' + s.coin + ' 上限 ' + meta.maxLeverage + 'x，降低杠杆再下');
  if (marginUsd * lev < 10)
    throw new Error('金额太小：Hyperliquid 最小下单额 $10，当前 $' + (marginUsd * lev).toFixed(2) + '，加大金额或杠杆');
  var isBuy = reduceOnly ? s.side !== 'long' : s.side === 'long';
  var slip = num(opts.slippagePct, 5) / 100;
  var limitPrice = opts.limitPrice > 0 ? opts.limitPrice
    : s.price * (isBuy ? 1 + slip : 1 - slip); // 市价≈IOC+滑点保护
  var size = Math.floor(marginUsd * lev / s.price * Math.pow(10, meta.szDecimals)) / Math.pow(10, meta.szDecimals);
  if (!(size > 0)) throw new Error('数量太小：按 ' + s.coin + ' 数量精度（' + meta.szDecimals + ' 位小数）取整后为 0，加大金额');
  if (!reduceOnly) { /* 先设杠杆（逐仓），失败只告警 */
    try {
      var levAction = { type: 'updateLeverage', asset: asset, isCross: false, leverage: Math.round(lev) };
      var levPayload = hlSignL1Action({ action: levAction, privateKey: c.apiSecret,
        isMainnet: !c.testnet, vaultAddress: c.vaultAddress || null });
      var lf = fetchFnSafe();
      await lf(c.testnet ? 'https://api.hyperliquid-testnet.xyz/exchange' : 'https://api.hyperliquid.xyz/exchange',
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(levPayload) });
    } catch (e) { log('warn', 'Hyperliquid 设置杠杆失败（继续下单，请核对）：' + translateOrderError(e).human); }
  }
  var action = hlBuildOrderAction({ asset: asset, isBuy: isBuy, price: limitPrice,
    size: size, reduceOnly: !!reduceOnly, tif: opts.limitPrice > 0 ? 'Gtc' : 'Ioc' });
  var payload = hlSignL1Action({ action: action, privateKey: c.apiSecret,
    isMainnet: !c.testnet, vaultAddress: c.vaultAddress || null });
  var f = fetchFnSafe();
  var resp = await f(c.testnet ? 'https://api.hyperliquid-testnet.xyz/exchange' : 'https://api.hyperliquid.xyz/exchange',
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  var data = await resp.json().catch(function () { return {}; });
  if (!resp.ok || data.status === 'err')
    throw new Error('Hyperliquid 返回 ' + resp.status + '：' + JSON.stringify(data).slice(0, 200));
  var statuses = data.response && data.response.data && data.response.data.statuses;
  if (statuses && statuses[0] && statuses[0].error)
    throw new Error('Hyperliquid 拒单：' + statuses[0].error);
  return data;
}
var hyperliquid = {
  implemented: true, verified: false,
  signL1Action: hlSignL1Action, buildOrderAction: hlBuildOrderAction,
  addressFromPrivateKey: hlAddressFromPrivateKey,
  _keccak256Hex: function (data) { return bytesToHex(keccak256(typeof data === 'string' ? utf8Bytes(data) : data)); },
  _msgpackHex: function (v) { return bytesToHex(msgpackEncode(v)); },
  _l1DigestHex: function (action, vault, nonce, isMainnet) {
    return bytesToHex(hlL1Digest(action, vault, nonce, isMainnet, null));
  },
  _recoverAddress: function (digestHex, sig) { return recoverAddress(hexToBytes(digestHex), sig); },
  note: 'API wallet EIP-712 L1 签名已实现（纯 JS），未实盘验证；先测试网、逐单核对。绝不填主钱包私钥。'
};

/* ⚠ 未实盘验证：真实使用前务必先在测试网完整验证，并到交易所核对每一单。 */
async function placeRealOrder(s, marginUsd, lev, reduceOnly, opts) {
  opts = opts || {};
  var c = unlockedCred;
  if (!c) throw new Error('未解锁 API 密钥');
  if (c.exchange === 'hyperliquid') {
    var hlRes = await hlPlaceOrder(s, marginUsd, lev, reduceOnly, opts);
    /* HL 未实现交易所触发止损单：明确标注 local-only，靠 updatePrices 本地监控真实平仓，
     * app 必须显示「HL 无交易所止损、仅本地监控」。绝不假装已下保护单。 */
    if (!reduceOnly && (opts.stopLossPrice > 0 || opts.takeProfitPrice > 0))
      return { order: hlRes, protectOrders: [], hlStopLoss: 'local-only', stopLossMode: 'local-only',
        stopLossNote: 'HL 无交易所止损、仅本地监控（updatePrices 触发真实平仓，App 关闭/断网时不触发）' };
    return hlRes;
  }
  if (c.exchange !== 'binance') throw new Error('不支持的交易所：' + c.exchange);
  var symbol = s.coin + 'USDT';
  try { await binanceSigned('/fapi/v1/leverage', { symbol: symbol, leverage: lev }); }
  catch (e) { log('warn', '设置杠杆失败（继续下单，请核对）：' + e.message); }
  var filters = null;
  try { filters = await binanceFilters(symbol); }
  catch (e) { log('warn', '拉取 Binance 精度过滤失败，用启发式精度（请核对）：' + e.message); }
  var qty = marginUsd * lev / s.price;
  if (filters && filters.stepSize) qty = floorToStep(qty, filters.stepSize);
  if (filters && filters.minQty && qty < filters.minQty)
    throw new Error('数量 ' + qty + ' 低于最小下单量 ' + filters.minQty);
  if (filters && filters.minNotional && qty * s.price < filters.minNotional)
    throw new Error('名义价值 $' + (qty * s.price).toFixed(2) + ' 低于最小名义价值 $' + filters.minNotional);
  var openSide = s.side === 'long' ? 'BUY' : 'SELL';
  var hedge = false;
  try { var dual = await binanceSigned('/fapi/v1/positionSide/dual', {}, 'GET');
    hedge = !!(dual && dual.dualSidePosition); } catch (e) {}
  var params = {
    symbol: symbol, side: reduceOnly ? (openSide === 'BUY' ? 'SELL' : 'BUY') : openSide,
    quantity: fmtQty(qty, filters && filters.stepSize),
    newClientOrderId: uid('cr_').slice(0, 32)
  };
  if (hedge) params.positionSide = s.side === 'long' ? 'LONG' : 'SHORT';
  if (opts.limitPrice > 0) {
    var lp = filters && filters.tickSize ? floorToStep(opts.limitPrice, filters.tickSize) : opts.limitPrice;
    params.type = 'LIMIT'; params.price = String(lp); params.timeInForce = 'GTC';
  } else params.type = 'MARKET';
  if (reduceOnly && !hedge) params.reduceOnly = 'true';
  var result = await binanceSigned('/fapi/v1/order', params);
  /* 止损/止盈保护单（reduceOnly 触发市价；失败只告警，务必手动核对） */
  var protect = [];
  if (!reduceOnly && (opts.stopLossPrice > 0 || opts.takeProfitPrice > 0)) {
    var closeSide = openSide === 'BUY' ? 'SELL' : 'BUY';
    var jobs = [];
    if (opts.stopLossPrice > 0) jobs.push({ type: 'STOP_MARKET', stopPrice: opts.stopLossPrice });
    if (opts.takeProfitPrice > 0) jobs.push({ type: 'TAKE_PROFIT_MARKET', stopPrice: opts.takeProfitPrice });
    for (var i = 0; i < jobs.length; i++) {
      try {
        var sp = filters && filters.tickSize ? floorToStep(jobs[i].stopPrice, filters.tickSize) : jobs[i].stopPrice;
        var pp = { symbol: symbol, side: closeSide, type: jobs[i].type, stopPrice: String(sp),
          workingType: 'MARK_PRICE', newClientOrderId: uid('cr_').slice(0, 32) };
        if (hedge) { pp.positionSide = s.side === 'long' ? 'LONG' : 'SHORT';
          pp.quantity = fmtQty(qty, filters && filters.stepSize); }
        else pp.closePosition = 'true';
        protect.push(await binanceSigned('/fapi/v1/order', pp));
      } catch (e) {
        log('warn', '⚠ ' + jobs[i].type + ' 保护单发送失败，请立即到交易所手动设置止损/止盈：' + e.message);
        protect.push({ error: e.message });
      }
    }
  }
  return protect.length ? { order: result, protectOrders: protect } : result;
}

/* 手动真实下单（供 OrderTools real 模式复用）：二次确认或真实跟单运行中 + 已解锁密钥，
 * 受风控上限（单笔/杠杆/持仓数含在途占位/总敞口/熔断含手动/halted）约束；未实盘验证。
 * 幂等：显式 idempotencyKey/clientOrderId 在去重窗口内重复调用只开一单；
 * 无显式键时相同订单在途期间重复调用返回同一在途结果，不重复发送。 */
function manualOrder(order) {
  order = order || {};
  var explicitKey = order.idempotencyKey || order.clientOrderId || order.id || null;
  var key = explicitKey ? 'manual:' + explicitKey
    : ['manual-inflight', order.coin || order.symbol, order.side,
       order.marginUsd != null ? order.marginUsd : order.amountUsd, order.leverage,
       order.price, !!order.reduceOnly].join('|');
  if (inFlightManual[key])
    return inFlightManual[key].then(function (r) { return Object.assign({}, r, { duplicate: true, inFlight: true }); });
  if (explicitKey && seenSignals[key] && now() - seenSignals[key].t < LIMITS.dedupWindowMs)
    return Promise.resolve(Object.assign({}, seenSignals[key].result, { duplicate: true }));
  var p = manualOrderInner(order, explicitKey);
  inFlightManual[key] = p;
  return p.then(function (r) {
    delete inFlightManual[key];
    if (explicitKey && r && r.ok) seenSignals[key] = { t: now(), result: r };
    return r;
  }, function (e) { delete inFlightManual[key]; throw e; });
}
async function manualOrderInner(order, explicitKey) {
  var s = normalizeSignal({ coin: order.coin || order.symbol, side: order.side,
    sizeUsd: order.marginUsd, price: order.price, leverage: order.leverage });
  var margin = num(order.marginUsd != null ? order.marginUsd : order.amountUsd, 0);
  var lev = Math.max(1, num(order.leverage, 1));
  var confirmed = (order.confirmed === true && order.confirmText === CONFIRM_TEXT) ||
    (S.auto.mode === 'real' && S.auto.enabled);
  if (!confirmed) {
    return { ok: false, unverified: true, needsConfirmation: true, needConfirm: true,
      reason: '真实下单需二次确认（输入确认词）；真实下单未实盘验证，可能快速亏损' };
  }
  if (!unlockedCred) return { ok: false, unverified: true, needsCredential: true,
    reason: '请先在自动跟单中保存并解锁 API 密钥（关闭提币权限；Hyperliquid 只填 API wallet 私钥）' };
  if (!s.coin || !s.side || !(s.price > 0) || !(margin > 0))
    return { ok: false, unverified: true, reason: '下单信息不全：' +
      (!s.coin ? '没选币种；' : '') + (!s.side ? '没选方向；' : '') +
      (!(s.price > 0) ? '暂无现价，等行情刷新；' : '') + (!(margin > 0) ? '单笔金额要大于 0。' : '') };
  var r = S.auto.risk;
  rollDay(S.auto);
  if (!order.reduceOnly) {
    if (S.auto.halted) return { ok: false, unverified: true, halted: true, reason: '已熔断/一键全停，拒绝真实下单' };
    if (margin > r.maxOrderUsd) return { ok: false, unverified: true,
      reason: '单笔保证金 $' + margin + ' 超过风控上限 $' + r.maxOrderUsd + '（请先在风控中调整）' };
    if (lev > r.maxLeverage) return { ok: false, unverified: true,
      reason: '杠杆 ' + lev + 'x 超过风控上限 ' + r.maxLeverage + 'x' };
    var realCount = S.manual.positions.length + reservedCount('manual') +
      S.auto.positions.filter(function (p) { return p.mode === 'real'; }).length + reservedCount('auto');
    if (realCount >= r.maxPositions) return { ok: false, unverified: true,
      reason: '已达最多同时持仓数 ' + r.maxPositions + '（手动+自动真实+在途占位），拒绝真实下单' };
    if (realExposureUsd() + margin * lev > exposureCapUsd()) return { ok: false, unverified: true,
      reason: '总敞口将超上限 $' + Math.round(exposureCapUsd()) + '（当前真实敞口 $' +
        Math.round(realExposureUsd()) + '），拒绝真实下单' };
    if (r.dailyLossLimit > 0 && S.auto.daily.pnl + autoUnrealized() + manualUnrealized() <= -r.dailyLossLimit)
      return { ok: false, unverified: true, reason: '已达单日熔断，拒绝真实下单' };
  }
  /* 原子占位后再预检/下单，失败释放 */
  var slot = order.reduceOnly ? null : reserveSlot('manual', s.coin, margin, lev, explicitKey);
  try {
    var pre = await precheckOrder({ coin: s.coin, side: s.side, price: s.price,
      marginUsd: margin, leverage: lev, real: true });
    if (!pre.ok && connState.status !== 'connected' && unlockedCred) {
      await connection.connect();
      pre = await precheckOrder({ coin: s.coin, side: s.side, price: s.price,
        marginUsd: margin, leverage: lev, real: true });
    }
    if (!pre.ok) return { ok: false, unverified: true, precheck: true,
      reason: '下单前预检未通过：' + pre.problems.join(' ') };
    var slPct = order.stopLossPct != null ? clamp(order.stopLossPct, 0, LIMITS.maxStopLossPct, 0) : r.stopLossPct;
    var tpPct = order.takeProfitPct != null ? clamp(order.takeProfitPct, 0, LIMITS.maxTakeProfitPct, 0) : r.takeProfitPct;
    var slPrice = order.stopLossPrice != null ? num(order.stopLossPrice, null)
      : stopPriceOf(s.side, s.price, slPct);
    var tpPrice = order.takeProfitPrice != null ? num(order.takeProfitPrice, null)
      : takePriceOf(s.side, s.price, tpPct);
    var res = await placeRealOrder(s, margin, lev, !!order.reduceOnly, {
      limitPrice: num(order.limitPrice, null), slippagePct: order.slippagePct,
      stopLossPrice: slPrice, takeProfitPrice: tpPrice
    });
    var prot = protectionStatus(res, unlockedCred.exchange, slPrice, tpPrice);
    var pos = { id: uid('manual_'), book: 'manual', mode: 'real', coin: s.coin, side: s.side,
      entry: s.price, marginUsd: margin, leverage: lev, notionalUsd: margin * lev,
      qty: margin * lev / s.price, stopPrice: slPrice, takePrice: tpPrice,
      stopLossPct: slPct, takeProfitPct: tpPct, stopLossBasis: STOP_LOSS_BASIS,
      stopLossMode: prot.stopLossMode, hlStopLoss: prot.hlStopLoss, stopLossNote: prot.note,
      idempotencyKey: explicitKey || null,
      openTime: now(), exchange: unlockedCred.exchange, testnet: !!unlockedCred.testnet,
      source: order.source || 'manual', exchangeOrder: res };
    if (!order.reduceOnly) S.manual.positions.push(pos);
    releaseSlot(slot); slot = null;
    persist();
    log('real-open', '⚠ 手动真实下单请求已发送 ' + (s.side === 'long' ? '做多' : '做空') + ' ' + s.coin +
      ' $' + margin.toFixed(2) + ' ' + lev + 'x（' + unlockedCred.exchange +
      (unlockedCred.testnet ? ' 测试网' : '') + '，未实盘验证，请立即到交易所核对成交与止损；' + prot.note + '）', pos);
    if (prot.stopLossMode === 'exchange-failed')
      log('error', '⚠ ' + s.coin + ' 交易所保护单发送失败，仅本地监控止损，请立即到交易所手动设止损', pos);
    emit('manual-open', pos);
    return { ok: true, unverified: true, position: presentPosition(pos), exchangeOrder: res,
      stopLossMode: prot.stopLossMode, hlStopLoss: prot.hlStopLoss, stopLossNote: prot.note };
  } catch (e) {
    var tr = translateOrderError(e);
    log('error', '手动真实下单失败 ' + s.coin + '：' + tr.human + ' ' + tr.fix + '（原始：' + tr.raw + '）', order);
    return { ok: false, unverified: true, reason: tr.human + ' ' + tr.fix,
      code: tr.code, rawError: tr.raw, implemented: e.implemented !== false };
  } finally { releaseSlot(slot); }
}
/* 真实平仓尝试（止损触发/跟随平仓/手动确认共用）：发送 reduceOnly 真实单，
 * 成功移入历史并把估算盈亏计入单日熔断（daily.pnl 含手动）；失败保留持仓并告警。
 * 盈亏为本地估算（按触发价，封顶保证金），真实盈亏以交易所为准。 */
async function closeRealPosition(pos, book, why, exitPrice) {
  if (realCloseInFlight[pos.id])
    return { ok: false, inFlight: true, reason: pos.coin + ' 真实平仓已在途，不重复发送' };
  exitPrice = num(exitPrice, null) || markOf(pos.coin) || pos.entry;
  pos.lastCloseAttemptAt = now();
  if (!unlockedCred) {
    pos.closeError = '未解锁 API 密钥，无法发送真实平仓';
    log('error', '⚠ 真实持仓 ' + pos.coin + ' 触发' + why + '但未解锁密钥，无法自动平仓，请立即到交易所手动平仓！', pos);
    emit('real-close-failed', { position: presentPosition(pos), why: why, reason: pos.closeError });
    persist();
    return { ok: false, unverified: true, reason: pos.closeError, position: presentPosition(pos) };
  }
  realCloseInFlight[pos.id] = true;
  try {
    var s = { coin: pos.coin, side: pos.side, price: exitPrice };
    var res = await placeRealOrder(s, pos.marginUsd, pos.leverage, true, {});
    var pnlEst = Math.max(unrealized(pos, exitPrice), -pos.marginUsd);
    if (book === 'manual') {
      S.manual.positions = S.manual.positions.filter(function (p) { return p.id !== pos.id; });
    } else {
      S.auto.positions = S.auto.positions.filter(function (p) { return p.id !== pos.id; });
    }
    if (why === '止损' || /强平/.test(why || ''))
      setStopCooldown('auto', pos.coin, num((S.auto.copy || {}).stopCooldownMs, LIMITS.stopCooldownMs));
    rollDay(S.auto); S.auto.daily.pnl += pnlEst; // 熔断统计包含手动/自动真实平仓
    var rec = Object.assign({}, pos, { exitPrice: exitPrice, closeTime: now(),
      closeReason: why, pnl: pnlEst, pnlEstimated: true, win: pnlEst > 0, exchangeOrder: res });
    if (book === 'manual') S.manual.history.push(rec); else S.auto.history.push(rec);
    persist();
    log('real-close', '⚠ 真实平仓请求已发送（' + why + '）' + pos.coin + ' @ ' + exitPrice +
      ' 估算盈亏 $' + pnlEst.toFixed(2) + '（未实盘验证，请到交易所核对是否已平）', rec);
    emit('real-close', rec);
    checkBreaker();
    return { ok: true, unverified: true, record: rec, pnl: pnlEst };
  } catch (e) {
    var tr = translateOrderError(e);
    pos.closeError = tr.human + ' ' + tr.fix;
    persist();
    log('error', '⚠ 真实平仓失败（' + why + '）' + pos.coin + '：' + pos.closeError +
      '（原始：' + tr.raw + '）请立即到交易所手动平仓核对！', pos);
    emit('real-close-failed', { position: presentPosition(pos), why: why, reason: pos.closeError });
    return { ok: false, unverified: true, reason: pos.closeError, code: tr.code,
      rawError: tr.raw, position: presentPosition(pos) };
  } finally { delete realCloseInFlight[pos.id]; }
}
/* 手动真实平仓：必须确认。无确认返回 {ok:false, needConfirm:true} 不发送；
 * halted/熔断时还须明确 force:true（+confirmed）才发送，避免误触；平仓盈亏入 daily.pnl。 */
async function manualClose(id, price, opts) {
  if (price && typeof price === 'object') { opts = price; price = opts.price; }
  opts = opts || {};
  var pos = S.manual.positions.filter(function (p) { return p.id === id; })[0];
  if (!pos) return { ok: false, reason: '手动真实持仓记录不存在' };
  if (opts.confirmed !== true && opts.confirm !== true)
    return { ok: false, needConfirm: true, needsConfirmation: true, unverified: true,
      reason: '手动真实平仓需确认（传 {confirmed:true}）', position: presentPosition(pos) };
  if (S.auto.halted && opts.force !== true)
    return { ok: false, halted: true, needForce: true, unverified: true,
      reason: '已熔断/一键全停：确认平仓还须明确 force:true（{confirmed:true, force:true}）',
      position: presentPosition(pos) };
  return closeRealPosition(pos, 'manual', '手动真实平仓',
    num(price, null) || markOf(pos.coin) || pos.entry);
}

/* ================= 提醒 Alerts（不限量，localStorage 持久化） =================
   type: price_above | price_below | signal
   price 类: {coin, price}；signal 类: {address?, coin?, minSizeUsd?, side?} */
function loadAlerts() { return load(ALERTK, []); }
function saveAlerts(a) { save(ALERTK, a); }
var alerts = {
  add: function (a) {
    a = a || {};
    var item = {
      id: uid('alert_'), type: a.type || 'price_above',
      coin: a.coin ? String(a.coin).toUpperCase() : '',
      price: a.price == null ? null : num(a.price, null),
      address: a.address ? String(a.address).toLowerCase() : '',
      side: a.side || '', minSizeUsd: num(a.minSizeUsd, 0),
      note: a.note || '', repeat: !!a.repeat, enabled: a.enabled !== false,
      createdAt: now(), triggeredAt: null, triggerCount: 0, lastTrigger: null
    };
    var all = loadAlerts(); all.push(item); saveAlerts(all);
    log('alert-add', '已添加提醒：' + describeAlert(item), item);
    return item;
  },
  remove: function (id) {
    var all = loadAlerts().filter(function (x) { return x.id !== id; });
    saveAlerts(all); return { ok: true, remaining: all.length };
  },
  update: function (id, patch) {
    var all = loadAlerts(), found = null;
    all.forEach(function (x) { if (x.id === id) { Object.assign(x, patch || {}); found = x; } });
    saveAlerts(all); return found;
  },
  list: function () { return loadAlerts(); },
  clear: function () { saveAlerts([]); return { ok: true }; },
  /* prices: {BTC:65000} 或 {BTC:{price}}；signal 可选。返回本次触发的提醒数组 */
  check: function (prices, signal) {
    var norm = normalizePrices(prices), triggered = [];
    var all = loadAlerts();
    all.forEach(function (a) {
      if (!a.enabled) return;
      if (!a.repeat && a.triggeredAt) return;
      var hit = null;
      if ((a.type === 'price_above' || a.type === 'price_below') && a.coin && a.price != null) {
        var p = norm[a.coin];
        if (p != null && ((a.type === 'price_above' && p >= a.price) || (a.type === 'price_below' && p <= a.price)))
          hit = { coin: a.coin, price: p };
      } else if (a.type === 'signal' && signal) {
        var s = normalizeSignal(signal);
        if ((!a.address || a.address === s.address) && (!a.coin || a.coin === s.coin) &&
            (!a.side || a.side === s.side) && s.sizeUsd >= a.minSizeUsd)
          hit = { signal: s };
      }
      if (hit) {
        a.triggeredAt = now(); a.triggerCount++; a.lastTrigger = hit;
        triggered.push(Object.assign({}, a));
        log('alert', '🔔 提醒触发：' + describeAlert(a) + (hit.price ? '（现价 ' + hit.price + '）' : ''), hit);
        emit('alert', a);
      }
    });
    if (triggered.length) saveAlerts(all);
    return triggered;
  }
};
function describeAlert(a) {
  if (a.type === 'price_above') return a.coin + ' 价格 ≥ ' + a.price;
  if (a.type === 'price_below') return a.coin + ' 价格 ≤ ' + a.price;
  return '信号提醒' + (a.address ? ' 地址 ' + a.address.slice(0, 10) + '…' : '') +
    (a.coin ? ' ' + a.coin : '') + (a.minSizeUsd ? ' ≥$' + a.minSizeUsd : '');
}

/* ================= 价格更新：止损/止盈/熔断/提醒/曲线 ================= */
function normalizePrices(prices) {
  var out = {};
  if (!prices) return out;
  if (Array.isArray(prices)) {
    prices.forEach(function (x) {
      var coin = String(x.coin || x.symbol || '').toUpperCase().replace(/USDT$/, '');
      var p = num(x.price != null ? x.price : x.px, null);
      if (coin && p > 0) out[coin] = p;
    });
  } else {
    Object.keys(prices).forEach(function (k) {
      var v = prices[k];
      var p = num(typeof v === 'object' && v !== null ? (v.price != null ? v.price : v.px) : v, null);
      if (p > 0) out[String(k).toUpperCase().replace(/USDT$/, '')] = p;
    });
  }
  return out;
}
function hitStopTake(p, mark) {
  /* 1e-9 相对容差，避免止盈价浮点误差（如 110.00000000000001）导致到价不触发 */
  if (p.stopPrice != null && ((p.side === 'long' && mark <= p.stopPrice * (1 + 1e-9)) ||
      (p.side === 'short' && mark >= p.stopPrice * (1 - 1e-9)))) return '止损';
  if (p.takePrice != null && ((p.side === 'long' && mark >= p.takePrice * (1 - 1e-9)) ||
      (p.side === 'short' && mark <= p.takePrice * (1 + 1e-9)))) return '止盈';
  return null;
}
function updatePrices(prices) {
  var norm = normalizePrices(prices);
  Object.keys(norm).forEach(function (coin) { S.lastPrices[coin] = { price: norm[coin], t: now() }; });
  var events = [];
  /* 模拟挂单撮合（限价/触发） */
  matchPaperOrders(norm).forEach(function (e) { events.push(e); });
  /* 模拟仓强平/止损/止盈（停进单后仍监控；跳空越过强平价按强平处理） */
  S.paper.positions.slice().forEach(function (p) {
    var mark = norm[p.coin]; if (mark == null) return;
    if (isLiquidated(p, mark)) {
      var liq = liqPriceOf(p, num(S.paper.config.maintenanceMarginRate, 0.005));
      events.push({ book: 'paper', why: '强平模拟', record: paperClose(p, liq, '强平模拟') });
      return;
    }
    var why = hitStopTake(p, mark);
    if (why) events.push({ book: 'paper', why: why, record: paperClose(p, mark, why) });
  });
  /* 模拟资金费周期结算：每 8h 按配置费率假设真正调用 applyFunding（非死代码） */
  if (S.paper.positions.length && S.paper.lastFundingAt &&
      now() - S.paper.lastFundingAt >= LIMITS.fundingIntervalMs) {
    var rates = {};
    S.paper.positions.forEach(function (p) { rates[p.coin] = S.paper.config.fundingRate8h; });
    var fundRes = paper.applyFunding(rates);
    events.push({ book: 'paper-funding', why: '资金费结算', record: fundRes });
  }
  /* 模拟单日熔断（默认 $500，显式 0 关闭）：达线停止进单并标记 */
  var pLimit = num(S.paper.config.dailyLossLimit, 0);
  if (pLimit > 0) {
    rollDay(S.paper);
    if (S.paper.daily.pnl + paperEquity().unrealizedPnl <= -pLimit) {
      if (S.paper.running || !S.paper.dailyLossHalted)
        log('halt', '⛔ 模拟跟单单日亏损达 $' + pLimit + '，停止模拟进单');
      S.paper.running = false; S.paper.dailyLossHalted = true;
      emit('halt', { book: 'paper' });
    }
  }
  /* 自动仓止损/止盈：模拟直接平；真实仓触发必须尝试真实平仓（不能只告警）。
   * HL local-only 止损靠此处本地监控；失败保留持仓、30 秒节流重试并告警。 */
  function attemptRealClose(p, book, why, mark) {
    if (realCloseInFlight[p.id]) {
      events.push({ book: book + '-real', why: why, closeAttempt: true, inFlight: true, positionId: p.id, coin: p.coin });
      return;
    }
    if (p.lastCloseAttemptAt && now() - p.lastCloseAttemptAt < 30000) {
      events.push({ book: book + '-real', why: why, closeAttempt: false, throttled: true,
        positionId: p.id, coin: p.coin, closeError: p.closeError || null });
      return;
    }
    log('warn', '⚠ 真实持仓 ' + p.coin + ' 已触发' + why + '线（现价 ' + mark + '），正在尝试真实平仓（未实盘验证，请到交易所核对）', p);
    var attempt = closeRealPosition(p, book, why, mark);
    events.push({ book: book + '-real', why: why, closeAttempt: true, pending: true,
      positionId: p.id, coin: p.coin, promise: attempt });
  }
  S.auto.positions.slice().forEach(function (p) {
    var mark = norm[p.coin]; if (mark == null) return;
    var liqHit = isLiquidated(p, mark);
    var why = liqHit ? (p.mode === 'sim' ? '强平模拟' : '强平线') : hitStopTake(p, mark);
    if (!why) return;
    if (p.mode === 'sim') {
      var exit = liqHit ? liqPriceOf(p, num(S.paper.config.maintenanceMarginRate, 0.005)) : mark;
      events.push({ book: 'auto', why: why, record: autoCloseSim(p, exit, why) });
    } else attemptRealClose(p, 'auto', why, mark);
  });
  /* 手动真实仓同样本地监控止损/止盈（HL local-only 靠此处触发） */
  S.manual.positions.slice().forEach(function (p) {
    var mark = norm[p.coin]; if (mark == null) return;
    var why = isLiquidated(p, mark) ? '强平线' : hitStopTake(p, mark);
    if (why) attemptRealClose(p, 'manual', why, mark);
  });
  checkBreaker();
  if (S.paper.positions.length || S.paper.equityCurve.length) sampleCurve();
  var triggered = alerts.check(norm);
  persist(); renderPanel();
  return { ok: true, events: events, alertsTriggered: triggered };
}

/* ================= 信号入口 ================= */
/* 幂等包装：开仓信号同幂等键在途或去重窗口（默认 60s）内重复调用只开一单，
 * 返回首单结果并标 duplicate:true。平仓信号不去重（减仓优先，可重复尝试）。 */
function onSignal(rawSignal) {
  var probe = normalizeSignal(rawSignal || {});
  var windowMs = num((S.auto.copy || {}).dedupWindowMs, LIMITS.dedupWindowMs);
  var hasExplicit = !!(rawSignal && (rawSignal.idempotencyKey || rawSignal.signalId ||
    rawSignal.clientOrderId || rawSignal.id));
  if (isCloseKind(probe) || (!hasExplicit && !(windowMs > 0)))
    return onSignalInner(rawSignal);
  var key = probe.idempotencyKey;
  pruneSeenSignals(windowMs);
  if (inFlightSignals[key])
    return inFlightSignals[key].then(function (r) {
      return Object.assign({}, r, { duplicate: true, inFlight: true });
    });
  var effWindow = windowMs > 0 ? windowMs : LIMITS.dedupWindowMs;
  if (seenSignals[key] && now() - seenSignals[key].t < effWindow) {
    log('reject', '重复信号已忽略（幂等键去重窗口内）' + probe.coin, probe);
    return Promise.resolve(Object.assign({}, seenSignals[key].result, { duplicate: true }));
  }
  var p = onSignalInner(rawSignal);
  inFlightSignals[key] = p;
  return p.then(function (r) {
    delete inFlightSignals[key];
    seenSignals[key] = { t: now(), result: r };
    return r;
  }, function (e) { delete inFlightSignals[key]; throw e; });
}
async function onSignalInner(rawSignal) {
  var s = normalizeSignal(rawSignal);
  if (s.coin && s.price > 0) S.lastPrices[s.coin] = { price: s.price, t: now() };
  emit('signal', s);
  recordSignal(s); // 供回测复盘（本机保存，上限 5000 条）
  alerts.check(null, s);
  var result = { ok: false, signal: s, paper: null, auto: null };

  if (!s.coin || !s.side || !(s.price > 0)) {
    result.reason = '信号不完整（需 coin/side/price）';
    log('reject', '信号不完整，已忽略', rawSignal);
    return result;
  }

  /* 平仓信号：平掉同地址+同币种的模拟/自动仓；真实仓尝试真实平仓并记录结果 */
  if (isCloseKind(s)) {
    var closedPaper = 0, closedAuto = 0, realCloseResults = [];
    S.paper.positions.slice().forEach(function (p) {
      if (p.coin === s.coin && (!s.address || p.address === s.address)) { paperClose(p, s.price, '跟随平仓信号'); closedPaper++; }
    });
    if ((S.auto.copy || DEFAULT_COPY).followClose === false) {
      log('auto-close-skip', '收到平仓信号但 followClose=false，自动跟单仓不跟随平仓 ' + s.coin, s);
    } else {
      var targets = S.auto.positions.slice().filter(function (p) {
        return p.coin === s.coin && (!s.address || p.address === s.address);
      });
      for (var ti = 0; ti < targets.length; ti++) {
        var tp = targets[ti];
        if (tp.mode === 'sim') { autoCloseSim(tp, s.price, '跟随平仓信号'); closedAuto++; }
        else {
          var rc = await closeRealPosition(tp, 'auto', '跟随平仓信号', s.price);
          realCloseResults.push(rc);
          if (rc.ok) closedAuto++;
        }
      }
    }
    result.ok = closedPaper + closedAuto > 0;
    result.paper = { ok: closedPaper > 0, closed: closedPaper };
    result.auto = { ok: closedAuto > 0, closed: closedAuto, realCloseResults: realCloseResults };
    persist(); renderPanel();
    return result;
  }

  /* 过期开仓信号（带时间戳 >5 分钟）模拟与自动都不跟；无时间戳按到达时刻兼容处理 */
  if (s.hasTime && Math.abs(now() - s.time) > LIMITS.signalMaxAgeMs) {
    var staleReason = '信号已过期（超过 5 分钟时效），拒绝跟单';
    log('reject', staleReason + ' ' + s.coin, s);
    result.paper = { ok: false, reason: staleReason };
    result.auto = { ok: false, reason: staleReason, reasons: [staleReason] };
    result.reason = staleReason;
    return result;
  }

  /* 模拟跟单 */
  if (S.paper.running) {
    var reasons = paperFilterCheck(s);
    if (reasons.length) {
      log('paper-reject', '模拟过滤拒绝 ' + s.coin + '：' + reasons.join('；'), s);
      result.paper = { ok: false, reasons: reasons };
    } else {
      result.paper = paperOpen(s);
    }
  } else {
    result.paper = { ok: false, reason: '模拟跟单未开启' };
  }

  /* 自动跟单（每单风控校验，超限拒绝记日志） */
  var check = riskCheck(s, { fromOnSignal: true });
  if (!check.ok) {
    /* 未开启时不刷拒绝日志，避免信号流淹没日志；开启后所有拒绝都记 */
    if (S.auto.enabled || S.auto.halted) log('reject', '自动跟单拒绝 ' + s.coin + '：' + check.reasons.join('；'), s);
    result.auto = { ok: false, reasons: check.reasons, reason: check.reasons[0] };
  } else {
    result.auto = await autoOpen(s);
  }

  result.ok = !!((result.paper && result.paper.ok) || (result.auto && result.auto.ok));
  if (!result.ok) result.reason = (result.auto && result.auto.reason) || (result.paper && result.paper.reason) || '未开仓';
  persist(); renderPanel();
  return result;
}

/* ================= 风险仪表盘（机构级口径，均为估算并标注） =================
   总敞口 = Σ 保证金×杠杆（名义价值）；有效杠杆 = 总敞口 / 权益基数；
   强平价为简化估算：多 entry×(1-1/lev+mmr)，空 entry×(1+1/lev-mmr)，mmr 默认 0.5%，
   不含资金费/手续费/逐仓全仓差异，真实强平以交易所为准。 */
var SIGK = 'chainradar.copytrade.signals.v2';
function recordSignal(s) {
  var all = load(SIGK, []);
  all.push(s);
  save(SIGK, all.slice(-500));
}
function getSignalHistory(limit) {
  var all = load(SIGK, []);
  return limit ? all.slice(-limit) : all;
}
function liqPriceOf(p, mmr) {
  mmr = mmr == null ? 0.005 : mmr;
  if (!(p.entry > 0) || !(p.leverage >= 1)) return Infinity;
  /* 逐仓简化：多 entry×(1-1/lev+mmr)，空 entry×(1+1/lev-mmr)；1x 多仓强平价≈entry×mmr */
  var liq = p.side === 'long'
    ? p.entry * (1 - 1 / p.leverage + mmr)
    : p.entry * (1 + 1 / p.leverage - mmr);
  return liq > 0 ? liq : 0;
}
function bookRisk(positions, equityBase, mmr, book) {
  var gross = 0, net = 0, longN = 0, shortN = 0, margin = 0, up = 0, riskAtStop = 0;
  var byCoin = {}, nearest = null;
  positions.forEach(function (p) {
    var mark = markOf(p.coin) || p.entry;
    var notional = p.marginUsd * p.leverage;
    gross += notional; margin += p.marginUsd;
    net += dirSign(p.side) * notional;
    if (p.side === 'long') longN += notional; else shortN += notional;
    up += unrealized(p, mark);
    byCoin[p.coin] = (byCoin[p.coin] || 0) + notional;
    if (p.stopPrice != null) riskAtStop += Math.abs(unrealized(p, p.stopPrice));
    var liq = liqPriceOf(p, mmr);
    var distPct = isFinite(liq) && mark > 0 ? Math.abs(mark - liq) / mark * 100 : Infinity;
    if (!nearest || distPct < nearest.distancePct) {
      nearest = { book: book, positionId: p.id, coin: p.coin, side: p.side, mode: p.mode,
        entry: p.entry, markPrice: mark, leverage: p.leverage,
        liquidationPrice: isFinite(liq) ? liq : null,
        distancePct: isFinite(distPct) ? distPct : null };
    }
  });
  var topCoin = null, topVal = 0;
  Object.keys(byCoin).forEach(function (c) { if (byCoin[c] > topVal) { topVal = byCoin[c]; topCoin = c; } });
  return {
    book: book, openCount: positions.length,
    grossExposureUsd: gross, netExposureUsd: net,
    longExposureUsd: longN, shortExposureUsd: shortN,
    marginUsedUsd: margin, unrealizedPnl: up,
    equityBaseUsd: equityBase,
    effectiveLeverage: equityBase > 0 ? gross / equityBase : 0,
    exposureByCoin: byCoin,
    concentration: { topCoin: topCoin, topCoinPct: gross > 0 ? topVal / gross * 100 : 0 },
    riskAtStopUsd: riskAtStop, // 全部打到止损价时的估算亏损（不含滑点/手续费）
    nearestLiquidation: nearest
  };
}
function riskDashboard(opts) {
  opts = opts || {};
  var mmr = num(opts.maintenanceMarginRate, 0.005);
  rollDay(S.paper); rollDay(S.auto);
  var pe = paperEquity();
  var autoMargin = S.auto.positions.reduce(function (a, p) { return a + p.marginUsd; }, 0);
  var paperR = bookRisk(S.paper.positions, pe.equity, mmr, 'paper');
  var autoR = bookRisk(S.auto.positions, autoMargin, mmr, 'auto');
  var allPos = S.paper.positions.concat(S.auto.positions);
  var combined = bookRisk(allPos, pe.equity + autoMargin, mmr, 'combined');
  var nearest = null;
  [paperR.nearestLiquidation, autoR.nearestLiquidation].forEach(function (n) {
    if (n && n.distancePct != null && (!nearest || n.distancePct < nearest.distancePct)) nearest = n;
  });
  var limit = S.auto.risk.dailyLossLimit;
  var autoDailyEff = S.auto.daily.pnl + autoR.unrealizedPnl; // 已实现+浮动
  var breaker = {
    limitUsd: limit, enabled: limit > 0,
    dailyPnlUsd: S.auto.daily.pnl, unrealizedPnlUsd: autoR.unrealizedPnl,
    effectiveDailyPnlUsd: autoDailyEff,
    remainingUsd: limit > 0 ? Math.max(0, limit + autoDailyEff) : Infinity,
    usedPct: limit > 0 ? Math.min(100, Math.max(0, -autoDailyEff / limit * 100)) : 0,
    halted: S.auto.halted, state: S.auto.state, haltReason: S.auto.haltReason
  };
  var warnings = [];
  if (combined.effectiveLeverage > 3) warnings.push('有效杠杆 ' + combined.effectiveLeverage.toFixed(2) + 'x 偏高');
  if (nearest && nearest.distancePct < 10) warnings.push(nearest.coin + ' 距估算强平价仅 ' + nearest.distancePct.toFixed(2) + '%');
  if (combined.concentration.topCoinPct > 60 && combined.openCount > 1)
    warnings.push('敞口集中：' + combined.concentration.topCoin + ' 占 ' + combined.concentration.topCoinPct.toFixed(0) + '%');
  if (breaker.enabled && breaker.usedPct >= 70 && !breaker.halted)
    warnings.push('单日熔断额度已用 ' + breaker.usedPct.toFixed(0) + '%，剩 $' + breaker.remainingUsd.toFixed(2));
  if (S.auto.mode === 'real' && S.auto.enabled) warnings.push('真实跟单运行中（未实盘验证），请盯盘并核对交易所持仓');
  return {
    t: now(),
    totalExposureUsd: combined.grossExposureUsd,
    netExposureUsd: combined.netExposureUsd,
    longExposureUsd: combined.longExposureUsd,
    shortExposureUsd: combined.shortExposureUsd,
    marginUsedUsd: combined.marginUsedUsd,
    effectiveLeverage: combined.effectiveLeverage,
    equityBaseUsd: combined.equityBaseUsd,
    nearestLiquidation: nearest,
    daily: {
      paperPnlUsd: S.paper.daily.pnl, autoPnlUsd: S.auto.daily.pnl,
      combinedRealizedPnlUsd: S.paper.daily.pnl + S.auto.daily.pnl,
      unrealizedPnlUsd: combined.unrealizedPnl,
      breaker: breaker
    },
    paper: paperR, auto: autoR, combined: combined,
    warnings: warnings,
    disclaimer: '敞口/有效杠杆/强平距离为简化估算（维持保证金率 ' + (mmr * 100) +
      '%，不含资金费、手续费、滑点），真实风险以交易所账户为准；模拟数据不代表真实成交。'
  };
}

/* ================= 信号回测复盘（纯模拟，不动真实/模拟账户状态） =================
   backtest.run(signals, priceSeries?, config?)
   - signals: 历史信号数组；每条可带 exitPrice，或靠 priceSeries 找未来价。
   - priceSeries: {BTC:[{t,price},...]} 或 [{coin,t,price},...]；
     config.holdMs 指定持有时长（默认取路径最后一个点 / exitPrice）。
   - 路径中先触止损/止盈即平（同点双触保守按止损），无未来价的信号计入 skipped。
   - 不传 signals 时用本机记录的信号历史（仍需 priceSeries 才能评估）。 */
function backtestRun(signals, priceSeries, config) {
  if (signals && !Array.isArray(signals)) { config = priceSeries; priceSeries = signals; signals = null; }
  if (priceSeries && !Array.isArray(priceSeries) &&
      !Object.keys(priceSeries).some(function (k) { return Array.isArray(priceSeries[k]); })) {
    config = priceSeries; priceSeries = null;
  }
  config = config || {};
  var cfg = {
    initialBalance: num(config.initialBalance, 10000),
    orderUsd: num(config.orderUsd, 100), leverage: Math.max(1, num(config.leverage, 1)),
    stopLossPct: num(config.stopLossPct, 5), takeProfitPct: num(config.takeProfitPct, 0),
    feeRate: num(config.feeRate, 0.0005), holdMs: num(config.holdMs, 0),
    filters: Object.assign({ minSizeUsd: 0, minWinRate: 0, whitelist: [], blacklist: [], coins: [], sides: [] }, config.filters || {})
  };
  cfg.filters.whitelist = cfg.filters.whitelist.map(function (x) { return String(x).toLowerCase(); });
  cfg.filters.blacklist = cfg.filters.blacklist.map(function (x) { return String(x).toLowerCase(); });
  cfg.filters.coins = cfg.filters.coins.map(function (x) { return String(x).toUpperCase(); });

  var series = {};
  if (Array.isArray(priceSeries)) {
    priceSeries.forEach(function (x) {
      var c = String(x.coin || x.symbol || '').toUpperCase().replace(/USDT$/, '');
      (series[c] = series[c] || []).push({ t: num(x.t != null ? x.t : x.time, 0), price: num(x.price != null ? x.price : x.px, 0) });
    });
  } else if (priceSeries) {
    Object.keys(priceSeries).forEach(function (k) {
      series[String(k).toUpperCase().replace(/USDT$/, '')] = (priceSeries[k] || []).map(function (x) {
        return typeof x === 'number' ? { t: 0, price: x }
          : { t: num(x.t != null ? x.t : x.time, 0), price: num(x.price != null ? x.price : x.px, 0) };
      });
    });
  }
  Object.keys(series).forEach(function (c) { series[c].sort(function (a, b) { return a.t - b.t; }); });

  var raw = signals || getSignalHistory();
  var trades = [], skipped = 0, filtered = 0;
  raw.forEach(function (rawSig) {
    var s = normalizeSignal(rawSig);
    if (!s.coin || !s.side || !(s.price > 0) || isCloseKind(s)) { skipped++; return; }
    var f = cfg.filters;
    if ((f.whitelist.length && f.whitelist.indexOf(s.address) < 0) ||
        f.blacklist.indexOf(s.address) >= 0 ||
        (f.coins.length && f.coins.indexOf(s.coin) < 0) ||
        (f.sides.length && f.sides.indexOf(s.side) < 0) ||
        s.sizeUsd < f.minSizeUsd ||
        (s.winRate != null && s.winRate < f.minWinRate)) { filtered++; return; }

    var lev = Math.max(1, Math.min(num(s.leverage, cfg.leverage) || cfg.leverage, 125));
    var stop = stopPriceOf(s.side, s.price, cfg.stopLossPct);
    var take = takePriceOf(s.side, s.price, cfg.takeProfitPct);
    var exit = null, exitTime = null, why = '持有到期';
    var path = (series[s.coin] || []).filter(function (pt) { return pt.price > 0 && pt.t >= s.time; });
    if (cfg.holdMs > 0) path = path.filter(function (pt) { return pt.t <= s.time + cfg.holdMs; });
    for (var i = 0; i < path.length; i++) {
      var probe = { side: s.side, stopPrice: stop, takePrice: take };
      var hit = hitStopTake(probe, path[i].price);
      if (hit) { exit = hit === '止损' ? stop : take; exitTime = path[i].t; why = hit; break; } // 按止损/止盈价成交（未计跳空滑点）
    }
    if (exit == null && path.length) {
      var last = path[path.length - 1];
      exit = last.price; exitTime = last.t;
    }
    if (exit == null && rawSig.exitPrice != null) {
      exit = num(rawSig.exitPrice, null); exitTime = num(rawSig.exitTime, s.time);
      if (stop != null && ((s.side === 'long' && exit <= stop) || (s.side === 'short' && exit >= stop))) { exit = stop; why = '止损'; }
      else if (take != null && ((s.side === 'long' && exit >= take) || (s.side === 'short' && exit <= take))) { exit = take; why = '止盈'; }
    }
    if (exit == null || !(exit > 0)) { skipped++; return; }

    var notional = cfg.orderUsd * lev;
    var gross = dirSign(s.side) * (exit - s.price) / s.price * notional;
    var fees = notional * cfg.feeRate * 2;
    var pnl = gross - fees;
    trades.push({ address: s.address, coin: s.coin, side: s.side, entry: s.price, exit: exit,
      entryTime: s.time, exitTime: exitTime || s.time, marginUsd: cfg.orderUsd, leverage: lev,
      pnl: pnl, pnlPct: pnl / cfg.orderUsd * 100, win: pnl > 0, closeReason: why, signalSizeUsd: s.sizeUsd });
  });

  trades.sort(function (a, b) { return a.exitTime - b.exitTime; });
  var equity = cfg.initialBalance, curve = [{ t: trades.length ? trades[0].entryTime : now(), equity: equity }];
  trades.forEach(function (tr) { equity += tr.pnl; curve.push({ t: tr.exitTime, equity: equity }); });
  var wins = trades.filter(function (x) { return x.pnl > 0; });
  var losses = trades.filter(function (x) { return x.pnl <= 0; });
  var grossWin = wins.reduce(function (a, x) { return a + x.pnl; }, 0);
  var grossLoss = Math.abs(losses.reduce(function (a, x) { return a + x.pnl; }, 0));
  var peak = -Infinity, maxDDPct = 0, maxDDUsd = 0;
  curve.forEach(function (pt) {
    if (pt.equity > peak) peak = pt.equity;
    maxDDUsd = Math.max(maxDDUsd, peak - pt.equity);
    if (peak > 0) maxDDPct = Math.max(maxDDPct, (peak - pt.equity) / peak * 100);
  });
  var byCoin = {}, byAddress = {};
  trades.forEach(function (x) {
    byCoin[x.coin] = (byCoin[x.coin] || 0) + x.pnl;
    if (x.address) byAddress[x.address] = (byAddress[x.address] || 0) + x.pnl;
  });
  var result = {
    config: cfg, totalSignals: raw.length, filtered: filtered, skipped: skipped,
    totalTrades: trades.length, wins: wins.length, losses: losses.length,
    winRate: trades.length ? wins.length / trades.length * 100 : 0,
    totalPnl: equity - cfg.initialBalance,
    returnPct: cfg.initialBalance ? (equity - cfg.initialBalance) / cfg.initialBalance * 100 : 0,
    finalEquity: equity,
    avgWin: wins.length ? grossWin / wins.length : 0,
    avgLoss: losses.length ? -grossLoss / losses.length : 0,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : (grossWin > 0 ? Infinity : 0),
    payoffRatio: (wins.length && losses.length && grossLoss > 0)
      ? (grossWin / wins.length) / (grossLoss / losses.length) : 0,
    expectancyPerTrade: trades.length ? (equity - cfg.initialBalance) / trades.length : 0,
    bestTrade: trades.length ? Math.max.apply(null, trades.map(function (x) { return x.pnl; })) : 0,
    worstTrade: trades.length ? Math.min.apply(null, trades.map(function (x) { return x.pnl; })) : 0,
    maxDrawdownPct: maxDDPct, maxDrawdownUsd: maxDDUsd,
    equityCurve: curve, trades: trades, pnlByCoin: byCoin, pnlByAddress: byAddress,
    disclaimer: '⚠ 模拟回测：基于历史信号与假设成交价/手续费，未计滑点、资金费与流动性冲击，' +
      '存在过拟合与幸存者偏差，模拟结果不代表未来收益，更不保证盈利。'
  };
  log('backtest', '信号回测复盘：' + result.totalTrades + ' 笔，胜率 ' + result.winRate.toFixed(1) +
    '%，盈亏 $' + result.totalPnl.toFixed(2) + '，最大回撤 ' + maxDDPct.toFixed(2) + '%（模拟，不代表未来）');
  return result;
}
var backtest = {
  run: backtestRun,
  getSignalHistory: getSignalHistory,
  clearSignalHistory: function () { save(SIGK, []); return { ok: true }; }
};
var risk = { getDashboard: riskDashboard };

/* ================= 状态 ================= */
function getState() {
  rollDay(S.paper); rollDay(S.auto);
  var autoMargin = S.auto.positions.reduce(function (a, p) { return a + p.marginUsd; }, 0);
  var autoExposure = S.auto.positions.reduce(function (a, p) { return a + p.marginUsd * p.leverage; }, 0);
  var autoUp = autoUnrealized(), manualUp = manualUnrealized();
  var pe = paperEquity();
  var breakerLimit = S.auto.risk.dailyLossLimit;
  var effDaily = S.auto.daily.pnl + autoUp + manualUp;
  var hlLocalOnly = S.auto.positions.concat(S.manual.positions)
    .filter(function (p) { return p.hlStopLoss === 'local-only'; }).length;
  /* 注意：getState 不含确认词（confirmText 已移除），app 不得从状态里读确认词自动填充 */
  return {
    version: 3,
    paper: {
      running: S.paper.running, config: clone(S.paper.config),
      openCount: S.paper.positions.length, dailyPnl: S.paper.daily.pnl,
      equity: pe.equity, cash: pe.cash, unrealizedPnl: pe.unrealizedPnl,
      dailyLossLimit: S.paper.config.dailyLossLimit, dailyLossHalted: !!S.paper.dailyLossHalted,
      stopLossBasis: STOP_LOSS_BASIS, cooldowns: clone(S.paper.cooldowns || {})
    },
    auto: {
      enabled: S.auto.enabled, running: S.auto.enabled, mode: S.auto.mode,
      testnet: !!S.auto.testnet, state: S.auto.state,
      halted: S.auto.halted, haltReason: S.auto.haltReason,
      breakerTripped: S.auto.halted, circuitBreaker: S.auto.halted,
      risk: clone(S.auto.risk), config: clone(S.auto.risk),
      copy: clone(S.auto.copy || DEFAULT_COPY),
      whitelist: S.auto.whitelist.slice(), blacklist: S.auto.blacklist.slice(),
      positions: S.auto.positions.map(presentPosition),
      openCount: S.auto.positions.length, positionCount: autoOpenCount(),
      pendingReservations: pendingReservations.length,
      historyCount: S.auto.history.length,
      dailyPnl: S.auto.daily.pnl, dailyPnlIncludesManual: true,
      unrealizedPnl: autoUp, manualUnrealizedPnl: manualUp,
      marginUsedUsd: autoMargin, grossExposureUsd: autoExposure,
      totalExposureUsd: S.auto.mode === 'real' ? realExposureUsd() : autoExposure + reservedExposure(),
      exposureCapUsd: exposureCapUsd(),
      equity: autoMargin + autoUp, equityUsd: autoMargin + autoUp,
      dailyLossLimit: breakerLimit,
      breaker: { limitUsd: breakerLimit, enabled: breakerLimit > 0, halted: S.auto.halted,
        dailyPnlUsd: S.auto.daily.pnl, unrealizedPnlUsd: autoUp + manualUp,
        effectiveDailyPnlUsd: effDaily,
        remainingUsd: breakerLimit > 0 ? Math.max(0, breakerLimit + effDaily) : null,
        usedPct: breakerLimit > 0 ? Math.min(100, Math.max(0, -effDaily / breakerLimit * 100)) : 0 },
      stopLossBasis: STOP_LOSS_BASIS,
      hlStopLoss: hlLocalOnly > 0 ? 'local-only' : null,
      hlLocalOnlyCount: hlLocalOnly,
      hlStopLossNote: hlLocalOnly > 0 ? 'HL 无交易所止损、仅本地监控' : null,
      cooldowns: clone(S.auto.cooldowns || {})
    },
    credentials: credentials.status(), connection: connection.status(),
    exchanges: {
      binance: { implemented: true, verified: false, testnetSupported: true,
        note: 'Binance 合约真实下单代码已保留（含测试网），未实盘验证；先测试网、再小额、逐单核对' },
      hyperliquid: { implemented: true, verified: false, testnetSupported: true,
        note: 'Hyperliquid API wallet EIP-712 L1 签名已实现（纯 JS），未实盘验证；只填 API wallet 私钥，绝不填主钱包私钥，先测试网逐单核对' }
    },
    manual: { positions: S.manual.positions.map(presentPosition),
      openCount: S.manual.positions.length, historyCount: S.manual.history.length,
      unrealizedPnl: manualUp,
      grossExposureUsd: S.manual.positions.reduce(function (a, p) { return a + p.marginUsd * p.leverage; }, 0) },
    alertsCount: loadAlerts().length,
    riskDashboard: riskDashboard(),
    lastPrices: clone(S.lastPrices)
  };
}
function resetAll() { // 测试/用户重置用：清状态与日志，不清密钥
  S = freshState(); binanceFilterCache = {}; hlMetaCache = {};
  pendingReservations = []; inFlightSignals = {}; seenSignals = {};
  inFlightManual = {}; realCloseInFlight = {};
  save(LOGK, []); saveAlerts([]); save(SIGK, []); persist();
  log('reset', '跟单模块状态已重置（密钥保留，如需删除请单独清除）');
  return { ok: true };
}

/* ================= 旧版 UI 兼容（v1 面板元素存在时才绑定） ================= */
var els = {};
function el(id) { return typeof document !== 'undefined' ? document.getElementById(id) : null; }
function renderLog() {
  if (!els.log) return;
  var logs = getLogs(30);
  els.log.innerHTML = logs.length ? logs.map(function (l) {
    return '<div class="alert-item"><span class="muted small">' +
      new Date(l.t).toLocaleString('zh-CN', { hour12: false }) + '</span> ' + esc(l.msg) + '</div>';
  }).join('') : '<div class="muted pad small">暂无跟单日志。</div>';
}
function renderPanel() {
  if (!els.status) return;
  var a = S.auto;
  els.status.innerHTML = '状态：<b>' + (a.enabled
    ? (a.mode === 'sim' ? '模拟跟单运行中' : '⚠ 真实跟单运行中（未实盘验证）')
    : (a.state === 'real-pending-confirm' ? '真实跟单待二次确认' : '已关闭')) + '</b>' +
    (a.halted ? ' · <span class="err">已熔断/全停</span>' : '') +
    ' · 持仓 ' + a.positions.length + '/' + a.risk.maxPositions +
    ' · 今日盈亏 $' + a.daily.pnl.toFixed(2) + ' / 熔断线 -$' + a.risk.dailyLossLimit +
    ' · 模拟跟单 ' + (S.paper.running ? '运行中（持仓 ' + S.paper.positions.length + '）' : '已关闭');
  if (els.positions) els.positions.innerHTML = a.positions.length ? a.positions.map(function (p) {
    return '<div class="alert-item">' + (p.mode === 'sim' ? '模拟' : '真实') +
      (p.side === 'long' ? '做多' : '做空') + ' ' + esc(p.coin) + ' $' + p.marginUsd.toFixed(0) +
      ' @ ' + p.entry + (p.stopPrice ? ' · 止损 ' + Number(p.stopPrice).toFixed(4) : '') + '</div>';
  }).join('') : '<div class="muted pad small">无自动跟单持仓。</div>';
  renderLog();
}
function init(opts) {
  opts = opts || {};
  if (opts.fetchFn) fetchOverride = opts.fetchFn;
  els = { status: el('acStatus'), log: el('acLog'), positions: el('acPositions') };
  if (!els.status) return; // 新 UI 直接调 CopyTrade API，无需 init
  var set = function (id, v) { var e = el(id); if (e) e.value = v; };
  set('acMaxOrder', S.auto.risk.maxOrderUsd); set('acMaxLev', S.auto.risk.maxLeverage);
  set('acMaxPos', S.auto.risk.maxPositions); set('acDailyLoss', S.auto.risk.dailyLossLimit);
  set('acStop', S.auto.risk.stopLossPct); set('acMinSignal', S.auto.risk.minSignalUsd);
  set('acMinWin', S.auto.risk.minWinRate); set('acWhitelist', S.auto.whitelist.join('\n'));
  set('acMode', S.auto.mode);
  function readForm() {
    var v = function (id, d) { var e = el(id); return e ? num(e.value, d) : d; };
    auto.configure({
      mode: el('acMode') ? el('acMode').value : 'sim',
      whitelist: el('acWhitelist') ? el('acWhitelist').value.split(/[\s,，]+/).filter(Boolean) : [],
      risk: {
        maxOrderUsd: v('acMaxOrder', 100), maxLeverage: v('acMaxLev', 3), maxPositions: v('acMaxPos', 3),
        dailyLossLimit: v('acDailyLoss', 50), stopLossPct: v('acStop', 5),
        minSignalUsd: v('acMinSignal', 50000), minWinRate: v('acMinWin', 50)
      }
    });
  }
  var bind = function (id, fn) { var e = el(id); if (e) e.onclick = fn; };
  bind('btnAcSaveRisk', function () { readForm(); renderPanel(); opts.toast && opts.toast('风控参数已保存'); });
  bind('btnAcEnable', function () {
    readForm();
    if (S.auto.mode === 'real') {
      if (el('acRiskAck') && !el('acRiskAck').checked) { opts.toast && opts.toast('真实跟单需先勾选风险确认'); return; }
      var word = typeof prompt !== 'undefined'
        ? prompt('真实跟单可能快速亏损且未实盘验证。输入「' + CONFIRM_TEXT + '」开启：') : '';
      var r = auto.start({ confirmed: word === CONFIRM_TEXT, confirmText: word });
      opts.toast && opts.toast(r.ok ? '⚠ 真实跟单已开启' : (r.reason || '已取消开启真实跟单'));
    } else {
      auto.start(); opts.toast && opts.toast('模拟跟单已开启');
    }
    renderPanel();
  });
  bind('btnAcDisable', function () { auto.stop(); renderPanel(); });
  bind('btnAcKill', function () {
    var r = auto.killAll();
    opts.toast && opts.toast('已一键全停（自动模拟平仓 ' + r.simClosed + '，模拟跟单平仓 ' + r.paperClosed + '）');
    renderPanel();
  });
  bind('btnAcExportLog', function () { exportLogs('csv'); });
  bind('btnAcSaveCred', async function () {
    try {
      await credentials.save({ exchange: el('acExchange').value, apiKey: el('acApiKey').value,
        apiSecret: el('acApiSecret').value, testnet: el('acTestnet').checked }, el('acPass').value);
      el('acApiKey').value = ''; el('acApiSecret').value = '';
      opts.toast && opts.toast('密钥已加密保存在本机（请确认已关闭提币权限）');
    } catch (e) { opts.toast && opts.toast('保存失败：' + e.message); }
    renderPanel();
  });
  bind('btnAcUnlock', async function () {
    try { await credentials.unlock(el('acPass').value); opts.toast && opts.toast('密钥已解锁'); }
    catch (e) { opts.toast && opts.toast('解锁失败：口令不对或无保存密钥'); }
  });
  bind('btnAcClearCred', function () { credentials.clear(); opts.toast && opts.toast('已删除本机密钥'); });
  renderPanel();
}

/* ================= 导出 ================= */
var CopyTrade = {
  getState: getState,
  paper: paper,
  sim: paper, // 模拟盘别名
  auto: auto,
  manualOrder: manualOrder,
  manual: { place: manualOrder, close: manualClose,
    list: function () { return S.manual.positions.map(presentPosition); },
    history: function () { return clone(S.manual.history); } },
  hyperliquid: hyperliquid,
  risk: risk,
  backtest: backtest,
  getSignalHistory: getSignalHistory,
  alerts: alerts,
  credentials: credentials,
  connection: connection,
  translateOrderError: translateOrderError,
  precheckOrder: precheckOrder,
  getLogs: getLogs,
  exportLogs: exportLogs,
  onSignal: onSignal,
  updatePrices: updatePrices,
  tickPrices: updatePrices, // v1 兼容名
  riskCheck: riskCheck,
  normalizeMode: normalizeMode,
  CONFIRM_TEXT: CONFIRM_TEXT, // 兼容旧调用；getState/待确认返回不含确认词
  LIMITS: clone(LIMITS),
  STOP_LOSS_BASIS: STOP_LOSS_BASIS,
  on: on,
  init: init,
  resetAll: resetAll,
  DEFAULT_RISK: clone(DEFAULT_RISK),
  DEFAULT_COPY: clone(DEFAULT_COPY),
  DEFAULT_PAPER: clone(DEFAULT_PAPER)
};
global.CopyTrade = CopyTrade;
/* v1 兼容：app.js 旧调用 processSignal({symbol,dir,usd,px}) / tickPrices / killSwitch */
global.CRAutoCopy = {
  init: init,
  processSignal: function (sig) { return onSignal(sig); },
  tickPrices: updatePrices,
  killSwitch: function () { var r = auto.killAll(); return r.simClosed + r.paperClosed; },
  getState: getState,
  exportLog: function () { return exportLogs('csv'); }
};
if (typeof module !== 'undefined' && module.exports) module.exports = CopyTrade;
})(typeof window !== 'undefined' ? window : globalThis);
