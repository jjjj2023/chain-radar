/* 链上雷达 v3.49 —— 本地存储守卫：日志/缓存轮转 + 写满自愈
 * 根源（2026-12-29 Chen 反馈「日志储存满」）：多类日志/缓存上限过大或无上限，
 * 叠加超过 localStorage 配额（约5MB）：K线缓存40键×500根、行情缓存1200行、
 * 跟单/下单历史各10000/5000条、Bug日志200组+归档200组、共识缓存按币无限累积、
 * 标注/决策账本只追加无轮转。写满后各模块 catch 吞掉，表现为设置存不上/日志报错。
 * 本模块最先加载：①启动瘦身把旧日志/缓存截到新上限（重要数据不动）；
 * ②拦截 localStorage.setItem，写满时按顺序清最旧缓存/日志后重试，绝不弹窗刷屏；
 * ③提供占用统计与一键清理给「我的」页。Node 可 require 做单测。
 */
(function (global) {
  'use strict';
  var VERSION = '3.49';

  /* 永不自动清理：设置/自选/多图布局/密钥配置/解锁/关注/提醒配置/画线/模型状态 */
  var PROTECTED = [
    'chainradar.ui.v2', 'chainradar.watchlist.v2', 'chainradar.watchlist.v1',
    'chainradar.aiConfig.v2', 'chainradar.aiConfig.v1', 'chainradar.tip.v1',
    'chainradar.copytrade.cred.v2', 'chainradar.copyTrader.v1',
    'chainradar.watchAddr.v2', 'chainradar.priceAlerts.v2',
    'chainradar.models.v332', 'cr332Models', 'chainradar.comboSel.v312',
    'chainradar.onboard.v312', 'chainradar.fab.v1', 'chainradar.orderui.v21',
    'chainradar.acMode.v1', 'chainradar.autoSim.manualOff',
    'cr314-workspace', 'cr314-density', 'cr314-vibrate',
    'chainradar.update.skip', 'chainradar.update.lastCheck', 'chainradar.deeplink'
  ];
  function isProtected(key) {
    if (PROTECTED.indexOf(key) >= 0) return true;
    if (/^chainradar\.drawings\.v2\./.test(key)) return true;
    if (/^cr314-vibrate-/.test(key)) return true;
    return false;
  }
  /* 账本类：只做检查点轮转（保哈希链），配额清理时最后才动且不整删 */
  var LEDGER_KEYS = ['chainradar.smartAnnotLog.v328', 'chainradar.decision.ledger.v1'];
  function isLedger(key) { return LEDGER_KEYS.indexOf(key) >= 0; }

  /* 分类：label 给界面看；order 越小越先清（缓存→日志→混合历史） */
  function classify(key) {
    if (isProtected(key)) return { cat: 'protected', label: '设置与自选（不清理）', order: 99 };
    if (/^chainradar\.klineCache\./.test(key)) return { cat: 'cache', label: 'K线缓存', order: 1 };
    if (key === 'chainradar.tickerCache.v1') return { cat: 'cache', label: '行情缓存', order: 1 };
    if (/consensusCache|consHistory|smartActivityCache|leadersCache|leadersAt|okxTraders|oiHistory|leaderboardPool|smartAnomaly|proactiveSeen|watchSeen|copyFed|smartOpenSeen|alert-stats/.test(key))
      return { cat: 'cache', label: '聪明钱/行情缓存', order: 2 };
    if (/\.corrupt-backup$/.test(key)) return { cat: 'cache', label: '损坏备份', order: 2 };
    if (key === 'chainradar.bugs.v1' || key === 'chainradar.bugs.v1.archive' || key === 'chainradar.bugs.v1.version')
      return { cat: 'log', label: 'Bug日志', order: 3 };
    if (/copytrade\.log|order-logs|copytrade-log|signalHistory|signalAlert|feedback/.test(key))
      return { cat: 'log', label: '跟单/信号日志', order: 3 };
    if (isLedger(key)) return { cat: 'ledger', label: '标注/决策账本', order: 6 };
    if (/copytrade\.v2|ordertools\.v2|autosim\.v1|v329\.sim|v329\.results|pro\.v38|copytrade\.signals|copytrade\.alerts|alerts\.v2/.test(key))
      return { cat: 'history', label: '模拟/跟单历史', order: 4 };
    return { cat: 'other', label: '其他', order: 5 };
  }

  function bytesOf(key, val) { return (String(key).length + String(val == null ? '' : val).length) * 2; }
  function fmtBytes(n) {
    if (n >= 1048576) return (n / 1048576).toFixed(2) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
    return n + ' B';
  }
  function parse(v, d) { try { var x = JSON.parse(v); return x == null ? d : x; } catch (e) { return d; } }
  function tail(arr, n) { return Array.isArray(arr) && arr.length > n ? arr.slice(arr.length - n) : arr; }
  /* 字节上限：数组从最旧开始丢，直到 JSON 长度达标（至少留 keepMin 条） */
  function capArrayBytes(arr, maxChars, keepMin) {
    if (!Array.isArray(arr)) return arr;
    var out = arr;
    while (out.length > (keepMin || 10) && JSON.stringify(out).length > maxChars)
      out = out.slice(Math.max(1, Math.floor(out.length / 4)));
    return out;
  }
  function capObjectSymbols(obj, maxSymbols, perSymbol) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
    var keys = Object.keys(obj);
    keys.forEach(function (k) { if (perSymbol && Array.isArray(obj[k])) obj[k] = tail(obj[k], perSymbol); });
    if (keys.length <= maxSymbols) return obj;
    keys.sort(function (a, b) {
      var ta = (obj[a] && (obj[a].updatedAt || obj[a].at)) || 0;
      var tb = (obj[b] && (obj[b].updatedAt || obj[b].at)) || 0;
      return tb - ta;
    });
    var out = {};
    keys.slice(0, maxSymbols).forEach(function (k) { out[k] = obj[k]; });
    return out;
  }

  /* 单键瘦身：返回新字符串或 null（无需改）。条数+字节双上限，只留最近。 */
  function slimValue(key, raw) {
    if (raw == null) return null;
    var v;
    if (/^chainradar\.klineCache\.v1\./.test(key)) {
      v = parse(raw, null); if (!v || !Array.isArray(v.rows)) return null;
      v.rows = tail(v.rows, 200);
      return JSON.stringify(v);
    }
    switch (key) {
      case 'chainradar.tickerCache.v1':
        v = parse(raw, null); if (!v || !Array.isArray(v.rows)) return null;
        v.rows = tail(v.rows, 400); return JSON.stringify(v);
      case 'chainradar.consensusCache.v1':
        return JSON.stringify(capObjectSymbols(parse(raw, {}), 20, 0));
      case 'chainradar.consHistory.v312':
        return JSON.stringify(capObjectSymbols(parse(raw, {}), 20, 60));
      case 'chainradar.oiHistory.v2':
        return JSON.stringify(capObjectSymbols(parse(raw, {}), 30, 300));
      case 'chainradar.smartActivityCache.v318':
        v = parse(raw, null); if (!v || typeof v !== 'object') return null;
        if (Array.isArray(v.actions)) v.actions = tail(v.actions, 200);
        if (Array.isArray(v.leaders)) v.leaders = tail(v.leaders, 50);
        return JSON.stringify(v);
      case 'chainradar.leadersCache.v1':
        return JSON.stringify(capArrayBytes(tail(parse(raw, []), 100), 120000, 20));
      case 'chainradar.bugs.v1': case 'chainradar.bugs.v1.archive': {
        var groups = parse(raw, []); if (!Array.isArray(groups)) return null;
        groups = groups.slice(0, key.indexOf('archive') >= 0 ? 40 : 120);
        groups.forEach(function (g) {
          if (g && typeof g.stack === 'string') g.stack = g.stack.slice(0, 600);
          if (g && typeof g.message === 'string') g.message = g.message.slice(0, 300);
        });
        return JSON.stringify(capArrayBytes(groups, 150000, 20));
      }
      case 'chainradar.copytrade.log.v2':
        return JSON.stringify(capArrayBytes(tail(parse(raw, []), 300), 100000, 30));
      case 'chainradar.signalHistory.v2':
        return JSON.stringify(capArrayBytes(tail(parse(raw, []), 300), 100000, 30));
      case 'chainradar.alerts.v2':
        return JSON.stringify(tail(parse(raw, []), 100));
      case 'chainradar.copytrade.v2': {
        v = parse(raw, null); if (!v || typeof v !== 'object') return null;
        ['paper', 'auto', 'manual'].forEach(function (b) {
          if (v[b]) {
            if (Array.isArray(v[b].history)) v[b].history = tail(v[b].history, 800);
            if (Array.isArray(v[b].equityCurve)) v[b].equityCurve = tail(v[b].equityCurve, 500);
          }
        });
        return JSON.stringify(v);
      }
      case 'chainradar.ordertools.v2': {
        v = parse(raw, null); if (!v || typeof v !== 'object') return null;
        if (Array.isArray(v.logs)) v.logs = tail(v.logs, 300);
        if (Array.isArray(v.history)) v.history = tail(v.history, 800);
        if (Array.isArray(v.equityCurve)) v.equityCurve = tail(v.equityCurve, 500);
        if (v.newListing && Array.isArray(v.newListing.events)) v.newListing.events = tail(v.newListing.events, 100);
        return JSON.stringify(v);
      }
      case 'chainradar.autosim.v1': {
        v = parse(raw, null); if (!v || typeof v !== 'object') return null;
        if (Array.isArray(v.trades)) v.trades = tail(v.trades, 800);
        if (Array.isArray(v.curve)) v.curve = tail(v.curve, 300);
        if (Array.isArray(v.shadowLog)) v.shadowLog = tail(v.shadowLog, 100);
        return JSON.stringify(v);
      }
      case 'chainradar.v329.sim': {
        v = parse(raw, null); if (!v || typeof v !== 'object') return null;
        if (Array.isArray(v.signals)) v.signals = tail(v.signals, 300);
        if (Array.isArray(v.equityCurve)) v.equityCurve = tail(v.equityCurve, 500);
        if (Array.isArray(v.trades)) v.trades = tail(v.trades, 500);
        return JSON.stringify(v);
      }
      case 'chainradar.pro.v38':
        v = parse(raw, null); if (!v || typeof v !== 'object') return null;
        if (Array.isArray(v.proHistory)) v.proHistory = tail(v.proHistory, 50);
        return JSON.stringify(v);
      default:
        if (/^chainradar-(order-logs|copytrade-log)\./.test(key))
          return JSON.stringify(capArrayBytes(tail(parse(raw, []), 300), 100000, 30));
        return null;
    }
  }

  function allKeys(storage) {
    var keys = [];
    try {
      if (typeof storage.length === 'number' && typeof storage.key === 'function') {
        for (var i = 0; i < storage.length; i++) { var k = storage.key(i); if (k) keys.push(k); }
      } else if (storage._map) keys = Object.keys(storage._map);
    } catch (e) {}
    return keys;
  }
  function rawGet(storage, k) { try { return storage.getItem(k); } catch (e) { return null; } }
  function rawSet(storage, k, v) { storage.setItem(k, v); }
  function rawRemove(storage, k) { try { storage.removeItem(k); } catch (e) {} }

  function usage(storage) {
    var byLabel = {}, total = 0, items = [];
    allKeys(storage).forEach(function (k) {
      var v = rawGet(storage, k); if (v == null) return;
      var b = bytesOf(k, v), c = classify(k);
      total += b;
      byLabel[c.label] = (byLabel[c.label] || 0) + b;
      items.push({ key: k, bytes: b, cat: c.cat, label: c.label, order: c.order });
    });
    items.sort(function (a, b) { return b.bytes - a.bytes; });
    var groups = Object.keys(byLabel).map(function (label) {
      return { label: label, bytes: byLabel[label] };
    }).sort(function (a, b) { return b.bytes - a.bytes; });
    return { total: total, groups: groups, items: items };
  }

  /* 启动瘦身：K线缓存键只留最近12个，其余按 slimValue 截断。返回释放字节。 */
  function slim(storage) {
    var freed = 0;
    try {
      var idx = parse(rawGet(storage, 'chainradar.klineCache.idx'), []);
      if (Array.isArray(idx) && idx.length > 12) {
        var drop = idx.slice(0, idx.length - 12);
        drop.forEach(function (k) {
          var full = 'chainradar.klineCache.v1.' + k, v = rawGet(storage, full);
          if (v != null) { freed += bytesOf(full, v); rawRemove(storage, full); }
        });
        try { rawSet(storage, 'chainradar.klineCache.idx', JSON.stringify(idx.slice(-12))); } catch (e) {}
      }
    } catch (e) {}
    allKeys(storage).forEach(function (k) {
      if (isProtected(k) || isLedger(k)) return;
      var raw = rawGet(storage, k); if (raw == null || raw.length < 20000) return;
      var next = null;
      try { next = slimValue(k, raw); } catch (e) {}
      if (next != null && next.length < raw.length) {
        try { rawSet(storage, k, next); freed += (raw.length - next.length) * 2; } catch (e) {}
      }
    });
    return freed;
  }

  /* 配额清理：按 order 从小到大，先删缓存、再截日志/历史；protected 与账本不动。
   * targetBytes>0 时清够为止；=0 表示一键清理（缓存全删+日志截到最近少量）。 */
  function cleanup(storage, targetBytes, opts) {
    opts = opts || {};
    if (api._busy) return 0; api._busy = true;
    try { return cleanupInner(storage, targetBytes, opts); } finally { api._busy = false; }
  }
  function cleanupInner(storage, targetBytes, opts) {
    var freed = 0;
    var items = usage(storage).items.filter(function (it) {
      return it.cat !== 'protected' && it.cat !== 'ledger';
    }).sort(function (a, b) { return a.order - b.order || b.bytes - a.bytes; });
    for (var i = 0; i < items.length; i++) {
      if (targetBytes > 0 && freed >= targetBytes) break;
      var it = items[i], raw = rawGet(storage, it.key);
      if (raw == null) continue;
      if (it.cat === 'cache' || (opts.aggressive && it.cat === 'log')) {
        freed += bytesOf(it.key, raw); rawRemove(storage, it.key);
        if (it.key.indexOf('chainradar.klineCache.v1.') === 0) {
          var idx = parse(rawGet(storage, 'chainradar.klineCache.idx'), []);
          if (Array.isArray(idx)) {
            var name = it.key.slice('chainradar.klineCache.v1.'.length);
            try { rawSet(storage, 'chainradar.klineCache.idx',
              JSON.stringify(idx.filter(function (x) { return x !== name; }))); } catch (e) {}
          }
        }
      } else {
        var next = null;
        try { next = slimValue(it.key, raw); } catch (e) {}
        if (next == null && raw.length > 60000) {
          /* 未知大键：是数组就留最近1/4，是对象就放弃（不误删重要数据） */
          var v = parse(raw, null);
          if (Array.isArray(v)) next = JSON.stringify(capArrayBytes(v, 60000, 10));
        }
        if (next != null && next.length < raw.length) {
          try { rawSet(storage, it.key, next); freed += (raw.length - next.length) * 2; }
          catch (e) { freed += bytesOf(it.key, raw); rawRemove(storage, it.key); }
        }
      }
    }
    return freed;
  }

  function isQuotaError(e) {
    return !!e && (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
      e.code === 22 || e.code === 1014 || /quota/i.test(String(e.message || '')));
  }

  /* 安全写入：写满→清理最旧缓存/日志→重试；仍失败且是日志/缓存键则吞掉不崩，
   * 重要键再激进清理一次重试，最后仍失败返回 false（调用方已有 catch，不弹窗）。 */
  function safeSet(storage, key, value, rawSetter) {
    var set = rawSetter || function (k, v) { storage.setItem(k, v); };
    try { set(key, value); return true; } catch (e) {
      if (!isQuotaError(e)) throw e;
    }
    cleanup(storage, Math.max(262144, String(value).length * 2), {});
    try { set(key, value); return true; } catch (e2) { if (!isQuotaError(e2)) throw e2; }
    cleanup(storage, 0, { aggressive: true });
    try { set(key, value); return true; } catch (e3) {
      if (!isQuotaError(e3)) throw e3;
      var c = classify(key);
      if (c.cat === 'cache' || c.cat === 'log') return false; /* 日志写不进就丢这条，不卡死 */
      return false;
    }
  }

  var api = {
    VERSION: VERSION, classify: classify, isProtected: isProtected, isLedger: isLedger,
    bytesOf: bytesOf, fmtBytes: fmtBytes, slimValue: slimValue,
    usage: usage, slim: slim, cleanup: cleanup, safeSet: safeSet, isQuotaError: isQuotaError,
    lastSlimFreed: 0
  };

  if (typeof module === 'object' && module.exports) { module.exports = api; return; }
  global.CRStorageGuard = api;

  /* 浏览器/Electron/WebView：启动瘦身 + 拦截 setItem 写满自愈 */
  try {
    var ls = global.localStorage;
    if (ls) {
      api.lastSlimFreed = slim(ls);
      var proto = Object.getPrototypeOf(ls);
      var origSet = proto && proto.setItem;
      if (origSet && !proto.__crGuarded) {
        proto.__crGuarded = true;
        proto.setItem = function (k, v) {
          var self = this;
          if (api._busy) { origSet.call(self, String(k), String(v)); return; }
          return safeSet(ls, String(k), String(v), function (kk, vv) { origSet.call(self, kk, vv); });
        };
      }
    }
  } catch (e) {}
})(typeof window !== 'undefined' ? window : this);
