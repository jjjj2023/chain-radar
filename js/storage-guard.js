/* 链上雷达 v3.53 —— 本地存储守卫：日志保留档位（默认无限制）+ 手动删除 + 配额安全阀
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
  var VERSION = '3.63';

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
    'chainradar.update.skip', 'chainradar.update.lastCheck', 'chainradar.deeplink',
    'chainradar.logRetention.v1', 'chainradar.signalAlert.v1', 'chainradar.launch.v1' /* v3.56 启动雷达提醒配置 */ /* v3.53 监控配置非日志，清空日志不删 */
  ];
  function isProtected(key) {
    if (PROTECTED.indexOf(key) >= 0) return true;
    if (/^chainradar\.drawings\.v2\./.test(key)) return true;
    if (/^cr314-vibrate-/.test(key)) return true;
    return false;
  }
  /* 账本类：只做检查点轮转（保哈希链），配额清理时最后才动且不整删 */
  var LEDGER_KEYS = ['chainradar.smartAnnotLog.v328', 'chainradar.decision.ledger.v1', 'chainradar.launchLedger.v1' /* v3.56 启动雷达账本 */];
  function isLedger(key) { return LEDGER_KEYS.indexOf(key) >= 0; }

  /* v3.51 日志保留档位：Chen 要求默认无限制、太多自己删。
   * unlimited=不主动截断日志/历史（仅缓存轮转）；large=上限放大约4倍；
   * auto=v3.50 自动清理口径。任何档位配额真写满时安全阀才降级（见 safeSet）。 */
  var RETENTION_KEY = 'chainradar.logRetention.v1';
  var MODES = {
    unlimited: { label: '无限制', factor: Infinity },
    large: { label: '大容量', factor: 4 },
    auto: { label: '自动清理', factor: 1 }
  };
  function getMode(storage) {
    try {
      var m = storage && storage.getItem ? storage.getItem(RETENTION_KEY) : null;
      if (m && MODES[m]) return m;
    } catch (e) {}
    return 'unlimited';
  }
  function setMode(storage, mode) {
    if (!MODES[mode]) mode = 'unlimited';
    try { storage.setItem(RETENTION_KEY, mode); } catch (e) {}
    return mode;
  }
  function capFor(base, mode) {
    var f = (MODES[mode] || MODES.unlimited).factor;
    return f === Infinity ? Infinity : Math.round(base * f);
  }

  /* 分类：label 给界面看；order 越小越先清（缓存→日志→混合历史） */
  function classify(key) {
    if (/\.__shard(?:\d+|g[0-9a-z]+_\d+)$/.test(key)) return { cat: 'log', label: '日志分片', order: 3 };
    if (isProtected(key)) return { cat: 'protected', label: '设置与自选（不清理）', order: 99 };
    if (/^chainradar\.klineCache\./.test(key)) return { cat: 'cache', label: 'K线缓存', order: 1 };
    if (key === 'chainradar.tickerCache.v1') return { cat: 'cache', label: '行情缓存', order: 1 };
    if (/consensusCache|consHistory|smartActivityCache|leadersCache|leadersAt|okxTraders|oiHistory|leaderboardPool|smartAnomaly|proactiveSeen|watchSeen|copyFed|smartOpenSeen|alert-stats/.test(key))
      return { cat: 'cache', label: '聪明钱/行情缓存', order: 2 };
    if (/\.corrupt-backup$/.test(key)) return { cat: 'cache', label: '损坏备份', order: 2 };
    if (key === 'chainradar.bugs.v1' || key === 'chainradar.bugs.v1.archive' || key === 'chainradar.bugs.v1.version')
      return { cat: 'log', label: 'Bug日志', order: 3 };
    if (/copytrade\.log|order-logs|copytrade-log|signalHistory|feedback|huntlog/.test(key))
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
  /* v3.53 新在前（unshift）数组留头部最新：copytrade.log/feedback/ordertools.logs 等 */
  function head(arr, n) { return Array.isArray(arr) && arr.length > n ? arr.slice(0, n) : arr; }
  /* 字节上限：从最旧开始丢，直到 JSON 长度达标（至少留 keepMin 条）；
   * headFirst=true 时数组新在前，最旧在尾部，从尾部丢、保留头部最新。 */
  function capArrayBytes(arr, maxChars, keepMin, headFirst) {
    if (!Array.isArray(arr)) return arr;
    var out = arr;
    while (out.length > (keepMin || 10) && JSON.stringify(out).length > maxChars) {
      var drop = Math.max(1, Math.floor(out.length / 4));
      out = headFirst ? out.slice(0, out.length - drop) : out.slice(drop);
    }
    return out;
  }
  /* v3.53 v329 账本轮转：借 decision-core 检查点轮转保哈希链；
   * 拿不到核心（启动早期）宁可不截，也不裸截断破坏验链。 */
  function rotateLedgerJson(json, keep) {
    try {
      var entries = JSON.parse(json);
      if (!Array.isArray(entries) || entries.length <= keep) return json;
      var dc = global.CRDecisionCore || null;
      if (!dc && typeof require === 'function') { try { dc = require('./decision-core.js'); } catch (e) {} }
      if (!dc || !dc.ledgerFromJSON) return json;
      var ledger = dc.ledgerFromJSON(json);
      if (!ledger.rotate) return json;
      ledger.rotate(keep);
      return ledger.toJSON();
    } catch (e) { return json; }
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
  function slimValue(key, raw, mode) {
    mode = mode || 'auto';
    /* 无限制档：日志/历史/账本不主动截断，只有缓存轮转（缓存不是日志） */
    if (mode === 'unlimited' && classify(key).cat !== 'cache') return null;
    var f = mode === 'large' ? 4 : 1; /* 大容量档上限×4 */
    if (raw == null) return null;
    var v;
    if (/^chainradar\.klineCache\.v1\./.test(key)) {
      v = parse(raw, null); if (!v || !Array.isArray(v.rows)) return null;
      v.rows = tail(v.rows, 200 * f);
      return JSON.stringify(v);
    }
    switch (key) {
      case 'chainradar.tickerCache.v1':
        v = parse(raw, null); if (!v || !Array.isArray(v.rows)) return null;
        v.rows = tail(v.rows, 400 * f); return JSON.stringify(v);
      case 'chainradar.consensusCache.v1':
        return JSON.stringify(capObjectSymbols(parse(raw, {}), 20 * f, 0));
      case 'chainradar.consHistory.v312':
        return JSON.stringify(capObjectSymbols(parse(raw, {}), 20 * f, 60 * f));
      case 'chainradar.oiHistory.v2':
        return JSON.stringify(capObjectSymbols(parse(raw, {}), 30 * f, 300 * f));
      case 'chainradar.smartActivityCache.v318':
        v = parse(raw, null); if (!v || typeof v !== 'object') return null;
        if (Array.isArray(v.actions)) v.actions = tail(v.actions, 200 * f);
        if (Array.isArray(v.leaders)) v.leaders = tail(v.leaders, 50 * f);
        return JSON.stringify(v);
      case 'chainradar.leadersCache.v1':
        return JSON.stringify(capArrayBytes(tail(parse(raw, []), 100 * f), 120000 * f, 20));
      case 'chainradar.bugs.v1': case 'chainradar.bugs.v1.archive': {
        var groups = parse(raw, []); if (!Array.isArray(groups)) return null;
        groups = groups.slice(0, key.indexOf('archive') >= 0 ? 40 * f : 120 * f);
        groups.forEach(function (g) {
          if (g && typeof g.stack === 'string') g.stack = g.stack.slice(0, 600);
          if (g && typeof g.message === 'string') g.message = g.message.slice(0, 300);
        });
        return JSON.stringify(capArrayBytes(groups, 150000 * f, 20, true)); /* Bug组新在前 */
      }
      case 'chainradar.copytrade.log.v2': /* unshift 新在前，留头部 */
        return JSON.stringify(capArrayBytes(head(parse(raw, []), 300 * f), 100000 * f, 30, true));
      case 'chainradar.feedback.v312': /* unshift 新在前，留头部 */
        return JSON.stringify(head(parse(raw, []), 50 * f));
      case 'chainradar.huntlog.v1': /* push 时间正序，留尾部最新 */
        return JSON.stringify(capArrayBytes(tail(parse(raw, []), 300 * f), 100000 * f, 30));
      case 'chainradar.signalHistory.v2':
        return JSON.stringify(capArrayBytes(tail(parse(raw, []), 300 * f), 100000 * f, 30));
      case 'chainradar.alerts.v2': /* unshift 新在前 */
        return JSON.stringify(head(parse(raw, []), 100 * f));
      case 'chainradar.copytrade.v2': {
        v = parse(raw, null); if (!v || typeof v !== 'object') return null;
        ['paper', 'auto', 'manual'].forEach(function (b) {
          if (v[b]) {
            if (Array.isArray(v[b].history)) v[b].history = tail(v[b].history, 800 * f);
            if (Array.isArray(v[b].equityCurve)) v[b].equityCurve = tail(v[b].equityCurve, 500 * f);
          }
        });
        return JSON.stringify(v);
      }
      case 'chainradar.ordertools.v2': {
        v = parse(raw, null); if (!v || typeof v !== 'object') return null;
        if (Array.isArray(v.logs)) v.logs = head(v.logs, 300 * f); /* ordertools.logs unshift 新在前 */
        if (Array.isArray(v.history)) v.history = tail(v.history, 800 * f);
        if (Array.isArray(v.equityCurve)) v.equityCurve = tail(v.equityCurve, 500 * f);
        if (v.newListing && Array.isArray(v.newListing.events)) v.newListing.events = head(v.newListing.events, 100 * f); /* unshift 新在前 */
        return JSON.stringify(v);
      }
      case 'chainradar.autosim.v1': {
        v = parse(raw, null); if (!v || typeof v !== 'object') return null;
        if (Array.isArray(v.trades)) v.trades = tail(v.trades, 800 * f);
        if (Array.isArray(v.curve)) v.curve = tail(v.curve, 300 * f);
        if (Array.isArray(v.shadowLog)) v.shadowLog = tail(v.shadowLog, 100 * f);
        return JSON.stringify(v);
      }
      case 'chainradar.v329.sim': {
        v = parse(raw, null); if (!v || typeof v !== 'object') return null;
        if (Array.isArray(v.signals)) v.signals = tail(v.signals, 300 * f);
        if (Array.isArray(v.equityCurve)) v.equityCurve = tail(v.equityCurve, 500 * f);
        /* v3.53 真实字段是 closed（push 时间正序），旧版截不存在的 trades 等于没截 */
        if (Array.isArray(v.closed)) v.closed = tail(v.closed, 500 * f);
        if (typeof v.ledgerJson === 'string') v.ledgerJson = rotateLedgerJson(v.ledgerJson, 1000 * f);
        return JSON.stringify(v);
      }
      case 'chainradar.pro.v38':
        v = parse(raw, null); if (!v || typeof v !== 'object') return null;
        if (Array.isArray(v.proHistory)) v.proHistory = head(v.proHistory, 50 * f); /* unshift 新在前 */
        return JSON.stringify(v);
      default:
        if (/^chainradar-(order-logs|copytrade-log)\./.test(key))
          return JSON.stringify(capArrayBytes(tail(parse(raw, []), 300 * f), 100000 * f, 30));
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
  /* 底层原始读写：浏览器拦截后走 orig，避免分片重组递归 */
  function rawGet(storage, k) {
    try { return api._origGet ? api._origGet.call(storage, k) : storage.getItem(k); }
    catch (e) { return null; }
  }
  function rawSet(storage, k, v) {
    if (api._origSet) api._origSet.call(storage, k, v); else storage.setItem(k, v);
  }
  function rawRemove(storage, k) {
    try { if (api._origRemove) api._origRemove.call(storage, k); else storage.removeItem(k); } catch (e) {}
  }

  /* v3.51 分片+索引：无限制档大日志值拆成 ≤200KB 分片，主键只存索引清单，
   * 读时透明重组（模块 JSON.parse 无感知）；压缩=紧凑 JSON（不去重删条目）。
   * 避免单个超大值写入/解析卡顿，也便于安全阀按片清理。 */
  var SHARD_CHARS = 200000, SHARD_MIN = 262144;
  function isManifest(v) {
    return typeof v === 'string' && v.length < 500 && v.indexOf('"__crShards"') >= 0;
  }
  function compactValue(value) {
    /* v3.53 只紧凑序列化，不再数组去重：无限制档不静默删条目
     * （相同内容条目可能是真实重复事件，删了就是丢日志）。 */
    try { return JSON.stringify(JSON.parse(value)); } catch (e) { return value; }
  }
  function shardKeysFromManifest(key, m) {
    var out = [];
    for (var i = 0; i < ((m && m.__crShards) || 0); i++)
      out.push(m.gen ? key + '.__shard' + m.gen + '_' + i : key + '.__shard' + i);
    return out;
  }
  function shardKeysOf(storage, key) {
    var raw = rawGet(storage, key);
    if (!isManifest(raw)) return [];
    try { return shardKeysFromManifest(key, JSON.parse(raw)); } catch (e) { return []; }
  }
  function readValue(storage, key) {
    var raw = rawGet(storage, key);
    if (!isManifest(raw)) return raw;
    try {
      var m = JSON.parse(raw);
      if (api._shardCache && api._shardCache.key === key && api._shardCache.at === m.at &&
          api._shardCache.len === m.len) return api._shardCache.value;
      var parts = [], skeys = shardKeysFromManifest(key, m);
      for (var i = 0; i < skeys.length; i++) {
        var part = rawGet(storage, skeys[i]);
        if (part == null) return null; /* 分片缺失：返回空让模块走默认，不白屏 */
        parts.push(part);
      }
      var value = parts.join('');
      api._shardCache = { key: key, at: m.at, len: m.len, value: value };
      return value;
    } catch (e) { return null; }
  }
  function removeShards(storage, key) {
    shardKeysOf(storage, key).forEach(function (k) { rawRemove(storage, k); });
    if (api._shardCache && api._shardCache.key === key) api._shardCache = null;
  }
  /* 写值：大日志分片写；写满抛 quota 给 safeSet 安全阀处理。返回是否分片。
   * v3.53 代次原子切换：新分片写到新代次键，全部写完才切清单指向新代次，
   * 成功前不删/不覆盖旧分片——中途失败旧清单仍指向旧分片，旧值完整可读；
   * 失败清分片缓存并尽力删掉本代次残片。缩小为普通值时先写主键成功再删旧分片，
   * 写失败旧分片值同样不丢。 */
  function writeValue(storage, key, value) {
    value = String(value);
    var cat = classify(key).cat;
    if (cat === 'log' && value.length > SHARD_MIN) {
      value = compactValue(value);
      var n = Math.ceil(value.length / SHARD_CHARS), i;
      var oldKeys = shardKeysOf(storage, key);
      var gen = 'g' + Date.now().toString(36) +
        Math.floor(Math.random() * 1e9).toString(36);
      var newKeys = [];
      try {
        for (i = 0; i < n; i++) {
          var sk = key + '.__shard' + gen + '_' + i;
          rawSet(storage, sk, value.slice(i * SHARD_CHARS, (i + 1) * SHARD_CHARS));
          newKeys.push(sk);
        }
        rawSet(storage, key, JSON.stringify(
          { __crShards: n, len: value.length, at: Date.now(), gen: gen }));
      } catch (e) {
        api._shardCache = null;
        newKeys.forEach(function (k) { rawRemove(storage, k); });
        throw e;
      }
      oldKeys.forEach(function (k) { if (newKeys.indexOf(k) < 0) rawRemove(storage, k); });
      api._shardCache = null;
      return true;
    }
    var oldShardKeys = shardKeysOf(storage, key);
    rawSet(storage, key, value); /* 先写成功，失败时旧分片清单原样保留 */
    oldShardKeys.forEach(function (k) { rawRemove(storage, k); });
    if (api._shardCache && api._shardCache.key === key) api._shardCache = null;
    return false;
  }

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
  function slim(storage, mode) {
    mode = mode || getMode(storage);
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
      if (isProtected(k) || isLedger(k) || /\.__shard(?:\d+|g[0-9a-z]+_\d+)$/.test(k)) return;
      /* v3.53 已分片日志主键只是短清单，按重组后全长判断，不再误跳过 */
      var full = readValue(storage, k);
      if (full == null || full.length < 20000) return;
      var next = null;
      try { next = slimValue(k, full, mode); } catch (e) {}
      if (next != null && next.length < full.length) {
        try { writeValue(storage, k, next); freed += (full.length - next.length) * 2; } catch (e) {}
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
      if (/\.__shard(?:\d+|g[0-9a-z]+_\d+)$/.test(it.key)) return false;
      if (opts.cacheOnly) return it.cat === 'cache';
      return it.cat !== 'protected' && it.cat !== 'ledger';
    }).sort(function (a, b) { return a.order - b.order || b.bytes - a.bytes; });
    for (var i = 0; i < items.length; i++) {
      if (targetBytes > 0 && freed >= targetBytes) break;
      var it = items[i], raw = rawGet(storage, it.key);
      if (raw == null) continue;
      if (it.cat === 'cache' || (opts.aggressive && it.cat === 'log')) {
        freed += bytesOf(it.key, raw);
        shardKeysOf(storage, it.key).forEach(function (sk) {
          freed += bytesOf(sk, rawGet(storage, sk) || ''); rawRemove(storage, sk);
        });
        rawRemove(storage, it.key);
        if (it.key.indexOf('chainradar.klineCache.v1.') === 0) {
          var idx = parse(rawGet(storage, 'chainradar.klineCache.idx'), []);
          if (Array.isArray(idx)) {
            var name = it.key.slice('chainradar.klineCache.v1.'.length);
            try { rawSet(storage, 'chainradar.klineCache.idx',
              JSON.stringify(idx.filter(function (x) { return x !== name; }))); } catch (e) {}
          }
        }
      } else {
        var full = readValue(storage, it.key) || raw, next = null;
        /* 安全阀：配额真满时按 auto 口径截最旧（无限制档也一样，防打不开） */
        try { next = slimValue(it.key, full, 'auto'); } catch (e) {}
        if (next == null && full.length > 60000) {
          var v = parse(full, null);
          if (Array.isArray(v)) next = JSON.stringify(capArrayBytes(v, 60000, 10,
            /bugs\.v1|copytrade\.log|feedback/.test(it.key))); /* 新在前留头部 */
        }
        if (next != null && next.length < full.length) {
          try { writeValue(storage, it.key, next); freed += (full.length - next.length) * 2; }
          catch (e) { freed += bytesOf(it.key, full); removeShards(storage, it.key); rawRemove(storage, it.key); }
        }
      }
    }
    return freed;
  }

  /* ── v3.51 手动删除日志：只动 log 类（含分片），保护设置/自选/账本/模拟持仓/成绩单 ── */
  function countEntries(key, raw) {
    var v = parse(raw, null);
    if (Array.isArray(v)) {
      if (/bugs\.v1/.test(key))
        return v.reduce(function (a, g) { return a + ((g && g.count) || 1); }, 0);
      return v.length;
    }
    if (v && typeof v === 'object') return Object.keys(v).length;
    return raw ? 1 : 0;
  }
  function logStats(storage) {
    var bytes = 0, count = 0, items = [];
    allKeys(storage).forEach(function (k) {
      if (/\.__shard(?:\d+|g[0-9a-z]+_\d+)$/.test(k)) { bytes += bytesOf(k, rawGet(storage, k) || ''); return; }
      if (classify(k).cat !== 'log') return;
      var raw = readValue(storage, k); if (raw == null) return;
      var b = bytesOf(k, rawGet(storage, k) || '');
      shardKeysOf(storage, k).forEach(function (sk) { b += bytesOf(sk, rawGet(storage, sk) || ''); });
      var c = countEntries(k, raw);
      bytes += b; count += c;
      items.push({ key: k, label: classify(k).label, bytes: b, count: c });
    });
    items.sort(function (a, b) { return b.bytes - a.bytes; });
    return { bytes: bytes, count: count, items: items };
  }
  /* 删旧日志：每类只留最近 keepRatio（默认20%）；Bug/跟单日志/反馈新在前留头部，其余留尾部 */
  function deleteOldLogs(storage, keepRatio) {
    keepRatio = keepRatio == null ? 0.2 : keepRatio;
    var before = logStats(storage), removed = 0;
    before.items.forEach(function (it) {
      var raw = readValue(storage, it.key); if (raw == null) return;
      var v = parse(raw, null); if (!Array.isArray(v) || v.length <= 1) return;
      var keep = Math.max(1, Math.ceil(v.length * keepRatio));
      var headFirst = /bugs\.v1|ordertools|copytrade\.log|feedback/.test(it.key); /* unshift 新在前留头部 */
      var next = headFirst ? v.slice(0, keep) : v.slice(v.length - keep);
      removed += v.length - next.length;
      try { writeValue(storage, it.key, JSON.stringify(next)); } catch (e) {}
    });
    var after = logStats(storage);
    return { freed: Math.max(0, before.bytes - after.bytes), removed: removed,
      before: before, after: after };
  }
  /* 清空日志：log 类整删（含分片与 Bug 归档），其余一律不动 */
  function clearLogs(storage) {
    var before = logStats(storage);
    before.items.forEach(function (it) {
      removeShards(storage, it.key); rawRemove(storage, it.key);
    });
    /* 孤儿分片一并清 */
    allKeys(storage).forEach(function (k) {
      if (/\.__shard(?:\d+|g[0-9a-z]+_\d+)$/.test(k)) rawRemove(storage, k);
    });
    var after = logStats(storage);
    return { freed: Math.max(0, before.bytes - after.bytes),
      removed: before.count, before: before, after: after };
  }

  function isQuotaError(e) {
    return !!e && (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
      e.code === 22 || e.code === 1014 || /quota/i.test(String(e.message || '')));
  }

  /* 安全写入：写满→清理最旧缓存/日志→重试；仍失败且是日志/缓存键则吞掉不崩，
   * 重要键再激进清理一次重试，最后仍失败返回 false（调用方已有 catch，不弹窗）。 */
  function noteDegrade(freed) {
    api.lastDegrade = { at: Date.now(), freed: freed,
      text: '本机存储已满，已自动清理最旧缓存/日志 ' + fmtBytes(freed) +
        ' 以保证软件能打开；设置、自选和账本未动。日志太多可在「我的/模型」手动删除。' };
    try { if (typeof global.onStorageDegrade === 'function') global.onStorageDegrade(api.lastDegrade); } catch (e) {}
  }
  function safeSet(storage, key, value, rawSetter) {
    var set = rawSetter || function (k, v) { writeValue(storage, k, v); };
    try { set(key, value); return true; } catch (e) {
      if (!isQuotaError(e)) throw e;
    }
    /* 安全阀：无限制档也只在配额真满时才降级清理，并中文提示 */
    var freed1 = cleanup(storage, Math.max(262144, String(value).length * 2), {});
    if (freed1 > 0) noteDegrade(freed1);
    try { set(key, value); return true; } catch (e2) { if (!isQuotaError(e2)) throw e2; }
    var freed2 = cleanup(storage, 0, { aggressive: true });
    if (freed2 > 0) noteDegrade(freed1 + freed2);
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
    getMode: getMode, setMode: setMode, capFor: capFor, MODES: MODES,
    logStats: logStats, deleteOldLogs: deleteOldLogs, clearLogs: clearLogs,
    readValue: readValue, writeValue: writeValue, compactValue: compactValue,
    capArrayBytes: capArrayBytes, head: head, tail: tail,
    lastSlimFreed: 0, lastDegrade: null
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
        api._origSet = origSet; api._origGet = proto.getItem; api._origRemove = proto.removeItem;
        /* v3.53 只拦截 localStorage 本身：sessionStorage 等其它 Storage
         * 走原始方法（旧版忽略 this 把 sessionStorage 也劫持到 localStorage，
         * 启动看门狗的防重载标记写错地方、自愈失效）。 */
        proto.setItem = function (k, v) {
          if (this !== ls) return origSet.call(this, String(k), String(v));
          if (api._busy) { origSet.call(this, String(k), String(v)); return; }
          return safeSet(ls, String(k), String(v));
        };
        proto.getItem = function (k) {
          if (this !== ls) return api._origGet.call(this, String(k));
          return readValue(ls, String(k));
        };
        proto.removeItem = function (k) {
          if (this !== ls) return api._origRemove.call(this, String(k));
          removeShards(ls, String(k));
          return api._origRemove.call(this, String(k));
        };
      }
    }
  } catch (e) {}
})(typeof window !== 'undefined' ? window : this);
