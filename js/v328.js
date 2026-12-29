/* 链上雷达 v3.28 —— 聪明钱开多/开空：图上标签文案 + 新开仓提醒去重（纯函数）
 * 数据源复用 smart.js getWhaleMarkers 的 markers（Hyperliquid 聪明钱地址池成交），
 * 本文件不发网络请求、不下单。Node 可 require 做单测，无 DOM 时不报错。
 * marker 字段：time/t, price, side(buy/sell), kind(open_long/open_short/close_*),
 *   dir('Open Long'…), dirZh(开多…), actionZh(开仓/加仓…), sizeUsd/usd, address, coin, sz */
(function (root) {
  'use strict';
  var VERSION = '3.28';
  var FRESH_MS = 30 * 60 * 1000; /* 新开仓提醒新鲜窗：超过不提醒（防历史回放刷屏） */

  function num(x) {
    if (x === null || x === undefined || x === '' || typeof x === 'boolean') return null;
    var n = Number(x); return isFinite(n) ? n : null;
  }
  function markerTime(m) {
    if (!m) return null;
    var t = num(m.time != null ? m.time : (m.t != null ? m.t : m.timestamp));
    if (t == null) return null;
    return t < 1e12 ? t * 1000 : t;
  }
  function markerUsd(m) {
    if (!m) return null;
    return num(m.sizeUsd != null ? m.sizeUsd : (m.usd != null ? m.usd : m.amountUsd));
  }
  /* 方向判定：只认开多/开空（含加仓、反手到新方向不算新开仓提醒）。
     kind 优先，dir/dirZh 兜底；平多/平空/减仓返回 null。 */
  function openDirection(m) {
    if (!m || m.kind === 'ai-signal') return null;
    var kind = String(m.kind || '').toLowerCase();
    if (kind === 'open_long') return '开多';
    if (kind === 'open_short') return '开空';
    if (/close|flip/.test(kind)) return null;
    var dir = String(m.dir || ''), dirZh = String(m.dirZh || '');
    if (/open\s*long/i.test(dir) || dirZh === '开多') return '开多';
    if (/open\s*short/i.test(dir) || dirZh === '开空') return '开空';
    if (kind === 'open') return m.side === 'sell' ? '开空' : '开多';
    return null;
  }
  function isOpenMarker(m) { return openDirection(m) !== null; }
  function shortAddr(a) {
    a = String(a || '');
    return a.length > 12 ? a.slice(0, 6) + '…' + a.slice(-4) : (a || '未知地址');
  }
  function fmtUsd(n) {
    n = num(n); if (n == null) return '金额未知';
    var a = Math.abs(n);
    if (a >= 1e9) return '$' + (a / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return '$' + (a / 1e6).toFixed(2) + 'M';
    if (a >= 1e3) return '$' + (a / 1e3).toFixed(1) + 'K';
    return '$' + a.toFixed(0);
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function hhmm(t) {
    var d = new Date(t); if (isNaN(d)) return '--:--';
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function fullTime(t) {
    var d = new Date(t); if (isNaN(d)) return '时间未知';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }
  /* K线图上标签：时间 + 方向 + 金额 + 地址（短）四要素齐全，一行读完。
     例：14:32 开多 $1.20M 0xab12…cd34 */
  function labelText(m) {
    var dir = openDirection(m);
    if (!dir) return '';
    return hhmm(markerTime(m)) + ' ' + dir + ' ' + fmtUsd(markerUsd(m)) + ' ' + shortAddr(m.address);
  }
  /* 去重键：同一笔成交跨轮询/重启只提醒一次。地址+币+方向+时间+金额取整。 */
  function markerKey(m) {
    var dir = openDirection(m);
    if (!dir) return null;
    return [String(m.address || '').toLowerCase(), String(m.coin || '').toUpperCase(),
      dir, markerTime(m), Math.round(markerUsd(m) || 0)].join('|');
  }
  /* 新开仓筛选（纯函数）：
     input markers, seenKeys(数组或对象), opts{now, freshMs, seeded}
     - seeded=false（该币首次拉取）：全部记入 seen、不提醒，避免历史开仓刷屏。
     - 之后：未见过 + 时间在新鲜窗内（且不超前 1 分钟）才算新开仓。
     返回 {fresh:[marker…按金额降序], seenKeys:[更新后全量], seeded:true} */
  function collectNewOpens(markers, seenKeys, opts) {
    opts = opts || {};
    var now = num(opts.now) || Date.now();
    var freshMs = num(opts.freshMs) || FRESH_MS;
    var seen = {};
    (Array.isArray(seenKeys) ? seenKeys : Object.keys(seenKeys || {}))
      .forEach(function (k) { if (k) seen[k] = 1; });
    var fresh = [];
    (Array.isArray(markers) ? markers : []).forEach(function (m) {
      var key = markerKey(m);
      if (!key || seen[key]) return;
      seen[key] = 1;
      if (!opts.seeded) return;
      var t = markerTime(m);
      if (t == null || now - t > freshMs || t - now > 60000) return;
      fresh.push(m);
    });
    fresh.sort(function (a, b) { return (markerUsd(b) || 0) - (markerUsd(a) || 0); });
    return { fresh: fresh, seenKeys: Object.keys(seen), seeded: true };
  }
  /* 点开详情行：时间/方向/金额/地址/价格/数量齐全，无数据标未知不编造 */
  function detailRows(m) {
    m = m || {};
    var dir = openDirection(m) || m.dirZh || '成交';
    var act = m.actionZh && m.actionZh !== dir ? '（' + m.actionZh + '）' : '';
    var price = num(m.price != null ? m.price : m.px);
    var sz = num(m.sz != null ? m.sz : m.qty);
    var rows = [
      { label: '方向', value: dir + act },
      { label: '时间', value: fullTime(markerTime(m)) },
      { label: '币种', value: String(m.coin || '未知') },
      { label: '金额', value: fmtUsd(markerUsd(m)) },
      { label: '成交价', value: price == null ? '未知' : '$' + price },
      { label: '数量', value: sz == null ? '未知' : String(sz) + ' ' + String(m.coin || '') },
      { label: '地址', value: String(m.address || '未知地址') }
    ];
    var pnl = num(m.closedPnl);
    if (pnl) rows.push({ label: '已实现盈亏', value: (pnl > 0 ? '+$' : '-$') + Math.abs(pnl).toFixed(2) });
    rows.push({ label: '来源', value: 'Hyperliquid 聪明钱地址池成交（公开数据）' });
    return rows;
  }
  function alertText(m) {
    var dir = openDirection(m) || '';
    return '聪明钱新' + dir + '：' + String(m.coin || '') + ' ' + fmtUsd(markerUsd(m)) +
      ' · ' + shortAddr(m.address) + ' · ' + hhmm(markerTime(m));
  }


  /* ── v3.28 标注日志：只追加哈希链，防马后炮 ──
     每笔聪明钱开多/开空标注首次见到时入账（方向/时间/金额/地址/成交价/
     记录时刻 recordedAt 一并哈希锁定，事后改任何字段校验必失败）。
     只记 lag<=10 分钟的实时标注，历史回填不入账、不进成绩。
     到期（标注后 1h/4h/24h）判定对错另追加 VERDICT 条目，成绩只算
     已判定条目、对错全计入不美化；未到期只显示进行中浮动方向。 */
  var HORIZONS = [
    { key: '1h', label: '1小时', ms: 3600e3 },
    { key: '4h', label: '4小时', ms: 4 * 3600e3 },
    { key: '24h', label: '24小时', ms: 24 * 3600e3 }
  ];
  var MAX_LOG_LAG_MS = 10 * 60 * 1000;
  function ledgerCore() {
    if (root && root.CRDecisionCore) return root.CRDecisionCore;
    if (typeof require === 'function') { try { return require('./decision-core.js'); } catch (e) {} }
    return null;
  }
  function annotationPayload(m, recordedAt) {
    var dir = openDirection(m), t = markerTime(m);
    if (!dir || t == null) return null;
    return {
      key: markerKey(m), coin: String(m.coin || '').toUpperCase(),
      direction: dir, actionZh: m.actionZh || '', markerTime: t,
      recordedAt: recordedAt, lagMs: recordedAt - t,
      price: num(m.price != null ? m.price : m.px),
      sizeUsd: markerUsd(m), address: String(m.address || ''),
      sz: num(m.sz != null ? m.sz : m.qty),
      source: 'Hyperliquid聪明钱成交(getWhaleMarkers)', version: VERSION
    };
  }
  /* log: {ledger} 由 createAnnotationLog 持有；entries 读自账本 */
  function createAnnotationLog(existingJson) {
    var dc = ledgerCore();
    if (!dc) return { ok: false, error: '决策核心未加载（decision-core.js），标注日志不可用' };
    var ledger;
    try {
      ledger = existingJson ? dc.ledgerFromJSON(existingJson) : dc.createLedger();
    } catch (e) {
      return { ok: false, error: '标注日志校验失败，已保留原数据未覆盖：' + (e && e.message || e) };
    }
    function entries() { return ledger.entries(); }
    function seenKeys() {
      var set = {};
      entries().forEach(function (e) {
        if (e.type === 'ANNOTATION' && e.payload && e.payload.key) set[e.payload.key] = 1;
      });
      return set;
    }
    return {
      ok: true, ledger: ledger, entries: entries,
      rotate: function (n) { return ledger.rotate ? ledger.rotate(n) : 0; },
      verify: function () { return ledger.verify(); },
      head: function () { return ledger.head(); },
      toJSON: function () { return ledger.toJSON(); },
      /* 入账一笔标注；重复/平仓/历史回填(lag>10m)/未来时间不入账并说明原因 */
      appendAnnotation: function (m, now) {
        now = num(now) || Date.now();
        var payload = annotationPayload(m, now);
        if (!payload) return { appended: false, reason: '非开多/开空标注' };
        if (payload.lagMs > MAX_LOG_LAG_MS) return { appended: false, reason: '历史标注不回填（防马后炮）' };
        if (payload.lagMs < -60000) return { appended: false, reason: '时间异常（未来）' };
        if (payload.price == null || payload.price <= 0) return { appended: false, reason: '无成交价无法判定对错' };
        if (seenKeys()[payload.key]) return { appended: false, reason: '已记录（去重）' };
        var entry = ledger.append('ANNOTATION', payload, now);
        return { appended: true, entry: entry };
      },
      /* 到期判定：priceAt(coin, targetMs)->price|null（K线收盘价，app 注入）。
         每笔每周期只判定一次并追加 VERDICT；无价则等下次，不编造。 */
      appendDueVerdicts: function (priceAt, now) {
        now = num(now) || Date.now();
        var done = {};
        entries().forEach(function (e) {
          if (e.type === 'VERDICT' && e.payload) done[e.payload.key + '|' + e.payload.horizon] = 1;
        });
        var added = [];
        entries().filter(function (e) { return e.type === 'ANNOTATION'; }).forEach(function (e) {
          var a = e.payload;
          HORIZONS.forEach(function (hz) {
            var target = a.markerTime + hz.ms;
            if (now < target || done[a.key + '|' + hz.key]) return;
            var px = priceAt ? num(priceAt(a.coin, target)) : null;
            if (px == null || px <= 0) return;
            var changePct = (px - a.price) / a.price * 100;
            var dirPct = a.direction === '开多' ? changePct : -changePct;
            var verdict = dirPct > 0 ? '对' : dirPct < 0 ? '错' : '平';
            added.push(ledger.append('VERDICT', {
              key: a.key, coin: a.coin, direction: a.direction, horizon: hz.key,
              markerTime: a.markerTime, targetTime: target, verdictAt: now,
              entryPrice: a.price, verdictPrice: px,
              changePct: Math.round(changePct * 10000) / 10000,
              dirPct: Math.round(dirPct * 10000) / 10000, verdict: verdict
            }, now));
          });
        });
        return added;
      }
    };
  }
  /* 进行中浮动：现价 vs 标注成交价的方向涨跌（未到期不进成绩） */
  function interim(a, currentPrice) {
    var px = num(currentPrice);
    if (!a || px == null || !a.price) return null;
    var changePct = (px - a.price) / a.price * 100;
    var dirPct = a.direction === '开多' ? changePct : -changePct;
    return { changePct: changePct, dirPct: dirPct,
      state: dirPct > 0 ? '暂时对' : dirPct < 0 ? '暂时错' : '持平' };
  }
  /* 成绩单：只算 VERDICT 条目，对/错/平全计入分母 */
  function scorecard(entries) {
    var verdicts = (entries || []).filter(function (e) { return e.type === 'VERDICT'; })
      .map(function (e) { return e.payload; });
    function agg(list) {
      var correct = list.filter(function (v) { return v.verdict === '对'; }).length;
      var wrong = list.filter(function (v) { return v.verdict === '错'; }).length;
      var flat = list.filter(function (v) { return v.verdict === '平'; }).length;
      var total = list.length;
      return { total: total, correct: correct, wrong: wrong, flat: flat,
        winRate: total ? correct / total * 100 : null,
        avgDirPct: total ? list.reduce(function (s, v) { return s + (num(v.dirPct) || 0); }, 0) / total : null };
    }
    var byHorizon = {};
    HORIZONS.forEach(function (hz) {
      byHorizon[hz.key] = agg(verdicts.filter(function (v) { return v.horizon === hz.key; }));
    });
    var annotations = (entries || []).filter(function (e) { return e.type === 'ANNOTATION'; }).length;
    return { annotations: annotations, verdicts: verdicts.length,
      overall: agg(verdicts), byHorizon: byHorizon,
      long: agg(verdicts.filter(function (v) { return v.direction === '开多'; })),
      short: agg(verdicts.filter(function (v) { return v.direction === '开空'; })) };
  }
  function logExportText(entries, head) {
    var sc = scorecard(entries);
    var lines = ['# 聪明钱多空标注日志 v' + VERSION + '（只追加哈希链，防马后炮）',
      '账本头哈希：' + (head || ''), '标注 ' + sc.annotations + ' 笔，已判定 ' + sc.verdicts +
      ' 次，对 ' + sc.overall.correct + ' / 错 ' + sc.overall.wrong + ' / 平 ' + sc.overall.flat +
      (sc.overall.winRate == null ? '（样本不足）' : '，对率 ' + sc.overall.winRate.toFixed(1) + '%'), ''];
    (entries || []).forEach(function (e) {
      var p = e.payload || {};
      if (e.type === 'ANNOTATION') lines.push('#' + e.seq + ' 标注 ' + fullTime(p.markerTime) +
        ' ' + p.coin + ' ' + p.direction + ' ' + fmtUsd(p.sizeUsd) + ' @ $' + p.price +
        ' ' + shortAddr(p.address) + '（记录于 ' + fullTime(p.recordedAt) + '，hash ' +
        String(e.hash).slice(0, 12) + '…）');
      else if (e.type === 'VERDICT') lines.push('#' + e.seq + ' 判定 ' + p.coin + ' ' + p.direction +
        ' ' + p.horizon + '后 ' + p.verdict + '（方向涨跌 ' +
        (p.dirPct >= 0 ? '+' : '') + p.dirPct + '%，判定价 $' + p.verdictPrice + '）');
    });
    lines.push('', '口径：只记首次见到时 lag<=10 分钟的实时标注，历史不回填；' +
      '判定价为到期时刻 K 线收盘价，方向对错非收益（未扣费滑点），对错全计入。');
    return lines.join('\n');
  }

  var api = {
    VERSION: VERSION, FRESH_MS: FRESH_MS,
    openDirection: openDirection, isOpenMarker: isOpenMarker,
    labelText: labelText, markerKey: markerKey, markerTime: markerTime,
    markerUsd: markerUsd, collectNewOpens: collectNewOpens,
    detailRows: detailRows, alertText: alertText,
    shortAddr: shortAddr, fmtUsd: fmtUsd, fullTime: fullTime,
    HORIZONS: HORIZONS, MAX_LOG_LAG_MS: MAX_LOG_LAG_MS,
    annotationPayload: annotationPayload, createAnnotationLog: createAnnotationLog,
    interim: interim, scorecard: scorecard, logExportText: logExportText
  };
  if (root) root.CRV328 = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
