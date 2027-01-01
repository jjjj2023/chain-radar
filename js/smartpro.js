/*
 * 链上雷达 v3.8 —— 聪明钱进阶逻辑层 (js/smartpro.js，原创实现)
 * 纯逻辑、无 DOM、无网络、无依赖；浏览器挂 window.SmartPro，Node 可 require 单测。
 *
 * 与现有模块的数据衔接（只读兼容，不改 smart.js / analysis.js）：
 * - 成交/标记：{time,coin,side:'buy'|'sell',px|price,sz|size,usd|sizeUsd,
 *   dir:'Open Long'|'Close Long'|'Open Short'|'Close Short'|'Long > Short'|'Short > Long',
 *   kind:'open_long'|...,dirZh,actionZh,closedPnl,address,label}
 * - 持仓：{coin,side:'long'|'short',size,entryPx,markPx,positionValue,
 *   unrealizedPnl,leverage,liquidationPx,liquidationDistancePct,marginUsed}
 * - 共识：{symbol,holders,longCount,shortCount,flatCount,longUsd,shortUsd,
 *   consensusScore,divergenceIndex,longUsdPct,concentrationTop3Pct,lowSample}
 * - 资金流：{netUsd,buyUsd,sellUsd,buySellRatio,windowNet:{'1h','6h','24h'}}
 * - 清算：{buckets:[{distancePct,priceApprox,longLiqUsd,shortLiqUsd,totalUsd,count}],
 *   maxCluster,nearestLongLiq,nearestShortLiq,withinPct}
 *
 * 方向流口径与 smart.js 一致：只有开多/开空计入合约方向流，平仓是离场、
 * 反手单独统计；现货买入/卖出单独计 spot 流，不与合约方向流混算。
 * 所有结论为规则/统计模型，界面应明示原理；非投资建议，不承诺收益。
 */
(function (global) {
'use strict';

var VERSION = '3.63';
var DISCLAIMER = '规则/统计模型基于公开数据计算，仅供参考，非投资建议，不保证预测准确。';
var FUNDING_BASELINE_ANNUAL_PCT = 11; /* 与 smart.js/analysis.js 统一：年化约 11% 为中性中心 */

/* ---------------- 基础工具 ---------------- */
function num(v) {
  if (v === null || v === undefined || v === '') return null;
  var n = Number(v);
  return isFinite(n) ? n : null;
}
function num0(v) { var n = num(v); return n === null ? 0 : n; }
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function clampInt(v, dflt, lo, hi) {
  var n = Math.floor(Number(v));
  if (!isFinite(n)) n = dflt;
  return clamp(n, lo, hi);
}
function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function arr(v) { return Array.isArray(v) ? v : []; }
function pick(obj, keys) {
  if (!isObj(obj)) return null;
  for (var i = 0; i < keys.length; i++) {
    var v = obj[keys[i]];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return null;
}
function shortAddress(a) {
  if (!a) return '';
  var s = String(a);
  return s.length < 12 ? s : s.slice(0, 6) + '…' + s.slice(-4);
}
function normAddress(a) {
  if (!a) return null;
  var s = String(a).trim().toLowerCase();
  return s || null;
}
function fmtUsd(v) {
  var n = num(v);
  if (n === null) return '--';
  var sign = n < 0 ? '-' : '', a = Math.abs(n);
  function tz(x, d) { return x.toFixed(d).replace(/\.?0+$/, ''); }
  if (a >= 1e8) return sign + '$' + tz(a / 1e8, 2) + '亿';
  if (a >= 1e4) return sign + '$' + tz(a / 1e4, 1) + '万';
  if (a >= 1) return sign + '$' + a.toFixed(2);
  if (a === 0) return '$0';
  return sign + '$' + a.toPrecision(2);
}
function fmtSignedUsd(v) {
  var n = num(v);
  if (n === null) return '--';
  return (n > 0 ? '+' : '') + fmtUsd(n);
}
function fmtPrice(v) {
  var n = num(v);
  if (n === null) return '--';
  var a = Math.abs(n);
  if (a >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (a >= 1) return n.toFixed(2).replace(/\.?0+$/, '');
  return n.toPrecision(4);
}
function fmtPct(v, d) {
  var n = num(v);
  if (n === null) return '--';
  return (n > 0 ? '+' : '') + n.toFixed(d == null ? 1 : d) + '%';
}
function fmtTime(t) {
  var n = num(t);
  if (n === null) return '--';
  var d = new Date(n);
  if (isNaN(d.getTime())) return '--';
  function p(x) { return (x < 10 ? '0' : '') + x; }
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
    p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}
/* 秒级时间戳自动转毫秒（<1e11 视为秒）；毫秒原样 */
function normTime(v) {
  var n = num(v);
  if (n === null || n <= 0) return null;
  return n < 1e11 ? Math.round(n * 1000) : Math.round(n);
}
function hashId(str) {
  var h = 5381;
  for (var i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
  return h.toString(36);
}
function median(list) {
  if (!list.length) return null;
  var s = list.slice().sort(function (a, b) { return a - b; });
  var m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/* =====================================================================
 * 1) 聪明钱标记层：地址动作 -> K 线标记
 * 分层 layer：open(开仓) / close(平仓离场) / flip(反手) / spot(现货买卖) / trade(未知成交)
 * 颜色语义 colorRole：long 绿 / short 红 / exit_long 橙(平多卖出) /
 *   exit_short 蓝(平空买入) / buy 绿 / sell 红 / flip 紫 / neutral 灰。
 *   平仓不用多空色，避免把「离场」误读成「新方向」。
 * ===================================================================== */
var ACTION_DEFS = {
  open_long:    { kind: 'open_long',    actionZh: '开多', layer: 'open',  sentiment: 1,    colorRole: 'long',       color: '#16c784', shape: 'triangle_up',   position: 'below', directional: 1 },
  open_short:   { kind: 'open_short',   actionZh: '开空', layer: 'open',  sentiment: -1,   colorRole: 'short',      color: '#ea3943', shape: 'triangle_down', position: 'above', directional: -1 },
  close_long:   { kind: 'close_long',   actionZh: '平多', layer: 'close', sentiment: -0.5, colorRole: 'exit_long',  color: '#f59e0b', shape: 'circle',        position: 'above', directional: 0 },
  close_short:  { kind: 'close_short',  actionZh: '平空', layer: 'close', sentiment: 0.5,  colorRole: 'exit_short', color: '#38bdf8', shape: 'circle',        position: 'below', directional: 0 },
  flip_to_long: { kind: 'flip_to_long', actionZh: '空转多', layer: 'flip', sentiment: 1,   colorRole: 'flip',       color: '#a78bfa', shape: 'diamond',       position: 'below', directional: 0 },
  flip_to_short:{ kind: 'flip_to_short',actionZh: '多转空', layer: 'flip', sentiment: -1,  colorRole: 'flip',       color: '#a78bfa', shape: 'diamond',       position: 'above', directional: 0 },
  buy:          { kind: 'buy',          actionZh: '买入', layer: 'spot',  sentiment: 1,    colorRole: 'buy',        color: '#16c784', shape: 'diamond',       position: 'below', directional: 0, spot: 1 },
  sell:         { kind: 'sell',         actionZh: '卖出', layer: 'spot',  sentiment: -1,   colorRole: 'sell',       color: '#ea3943', shape: 'diamond',       position: 'above', directional: 0, spot: -1 },
  trade:        { kind: 'trade',        actionZh: '成交', layer: 'trade', sentiment: 0,    colorRole: 'neutral',    color: '#9ca3af', shape: 'circle',        position: 'below', directional: 0 }
};
var KIND_ALIASES = {
  'open_long': 'open_long', 'openlong': 'open_long', 'open long': 'open_long', '开多': 'open_long', '做多': 'open_long', 'long_open': 'open_long',
  'open_short': 'open_short', 'openshort': 'open_short', 'open short': 'open_short', '开空': 'open_short', '做空': 'open_short', 'short_open': 'open_short',
  'close_long': 'close_long', 'closelong': 'close_long', 'close long': 'close_long', '平多': 'close_long', 'long_close': 'close_long',
  'close_short': 'close_short', 'closeshort': 'close_short', 'close short': 'close_short', '平空': 'close_short', 'short_close': 'close_short',
  'flip_to_long': 'flip_to_long', 'short > long': 'flip_to_long', '空转多': 'flip_to_long', '反手做多': 'flip_to_long',
  'flip_to_short': 'flip_to_short', 'long > short': 'flip_to_short', '多转空': 'flip_to_short', '反手做空': 'flip_to_short',
  'buy': 'buy', 'b': 'buy', '买入': 'buy', '买': 'buy',
  'sell': 'sell', 's': 'sell', '卖出': 'sell', '卖': 'sell'
};
function resolveKind(raw) {
  if (!isObj(raw)) return 'trade';
  var candidates = [raw.kind, raw.dir, raw.action, raw.actionZh, raw.dirZh, raw.type];
  for (var i = 0; i < candidates.length; i++) {
    var c = candidates[i];
    if (c === null || c === undefined || c === '') continue;
    var key = String(c).trim().toLowerCase().replace(/-/g, '_');
    if (KIND_ALIASES[key]) return KIND_ALIASES[key];
    if (KIND_ALIASES[String(c).trim()]) return KIND_ALIASES[String(c).trim()];
    /* 中文复合动作：加仓/减仓/开仓/平仓/反手需结合方向字段再判，见下方 */
    var zh = String(c);
    if (zh.indexOf('空转多') >= 0) return 'flip_to_long';
    if (zh.indexOf('多转空') >= 0) return 'flip_to_short';
    if (zh.indexOf('开多') >= 0) return 'open_long';
    if (zh.indexOf('开空') >= 0) return 'open_short';
    if (zh.indexOf('平多') >= 0) return 'close_long';
    if (zh.indexOf('平空') >= 0) return 'close_short';
  }
  /* 只有 side 时按现货买卖处理；side+dir 已在上面命中 */
  var side = String(raw.side || '').toLowerCase();
  if (side === 'buy' || side === 'b') return 'buy';
  if (side === 'sell' || side === 's') return 'sell';
  return 'trade';
}

/**
 * normalizeAction(raw) -> 统一动作对象或 null（无时间且无金额的坏行返回 null）
 * 兼容 smart.js 成交/巨鲸标记/异动事件，以及 {action:'开多',amountUsd,...} 的简写。
 */
function normalizeAction(raw) {
  if (!isObj(raw)) return null;
  var kind = resolveKind(raw);
  var def = ACTION_DEFS[kind];
  var price = num(pick(raw, ['price', 'px', 'entryPx', 'markPx']));
  var size = num(pick(raw, ['size', 'sz', 'qty', 'amount']));
  var usd = num(pick(raw, ['sizeUsd', 'usd', 'amountUsd', 'notional', 'valueUsd', 'value']));
  if (usd === null && price !== null && size !== null) usd = Math.abs(price * size);
  var time = normTime(pick(raw, ['time', 't', 'timestamp', 'ts', 'createdAt']));
  if (time === null && (usd === null || usd === 0)) return null;
  var address = normAddress(pick(raw, ['address', 'addr', 'wallet', 'user']));
  var coin = pick(raw, ['coin', 'symbol', 'asset']);
  coin = coin ? String(coin).trim().toUpperCase().replace(/[-/_].*$/, '').replace(/(USDT|USDC|PERP)$/, '') : '';
  var watched = !!(raw.watched || raw.isWatched || raw.sourceType === 'watch');
  var idSeed = [address || '', coin, kind, time || 0,
    raw.tid != null ? raw.tid : (raw.hash || ''), usd == null ? '' : Math.round(usd)].join('|');
  return {
    id: raw.id != null && raw.tid == null && !raw.hash ? String(raw.id) : 'act_' + hashId(idSeed),
    time: time, coin: coin, symbol: coin,
    kind: kind, actionZh: def.actionZh, layer: def.layer,
    sentiment: def.sentiment, colorRole: def.colorRole, color: def.color,
    shape: def.shape, position: def.position,
    side: kind === 'buy' || kind === 'open_long' || kind === 'close_short' || kind === 'flip_to_long' ? 'buy'
      : kind === 'trade' ? (raw.side || null) : 'sell',
    price: price, size: size === null ? null : Math.abs(size),
    sizeUsd: usd === null ? 0 : Math.abs(usd),
    signedDirectionalUsd: def.directional * (usd === null ? 0 : Math.abs(usd)),
    signedSpotUsd: (def.spot || 0) * (usd === null ? 0 : Math.abs(usd)),
    address: address, addressShort: shortAddress(address),
    label: raw.label || raw.name || raw.note || '',
    tierZh: raw.tierZh || null,
    watched: watched,
    closedPnl: num(pick(raw, ['closedPnl', 'realizedPnl'])),
    leverage: num(raw.leverage),
    hash: raw.hash || null, tid: raw.tid != null ? raw.tid : null,
    raw: raw
  };
}

function sizeTierOf(usd, tiers) {
  var t = 1;
  for (var i = 0; i < tiers.length; i++) if (usd >= tiers[i]) t = i + 2;
  return t; /* 1..tiers.length+1 */
}

/**
 * buildMarkers(actions, opts?) -> {markers, stats, dropped, note}
 * opts:{
 *   coin, minUsd=0, maxMarkers=500, layers:[], kinds:[], onlyWatched=false,
 *   watchedAddresses:[],            // 命中者标 watched 并可配合 onlyWatched
 *   candleMs, aggregateWindowMs,    // >0 时同币同类动作在窗口内聚合（默认取 candleMs）
 *   aggregateMode:'kind'|'layer'|'none'='kind',
 *   priceTolerancePct,              // 聚合时价格偏离超过此 % 不合并
 *   avoidWindowMs,                  // 避让窗口，默认取聚合窗口；窗口内同侧标记分 lane 错开
 *   maxLanes=4, laneOffsetPx=14,    // lane 0..maxLanes-1，offsetY = lane*laneOffsetPx（above 为负）
 *   maxLabelsPerWindow=3,           // 避让窗口内每侧最多显示的文字标签数（按金额优先）
 *   sizeTiers:[1e4,1e5,1e6]
 * }
 * marker:{id,time,price(金额加权),coin,kind,actionZh,layer,sentiment,colorRole,color,
 *   shape,position,lane,offsetY,zIndex,sizeTier,radius,label,labelVisible,
 *   sizeUsd,count,addressCount,addresses,watched,closedPnl,detail,items}
 * 超过 maxMarkers 时保留金额最大者（stats 仍按过滤后全样本算），最终按时间升序。
 */
function buildMarkers(actions, opts) {
  opts = opts || {};
  var minUsd = Math.max(0, num0(opts.minUsd));
  var maxMarkers = clampInt(opts.maxMarkers, 500, 1, 10000);
  var aggWindow = num(opts.aggregateWindowMs) !== null ? Math.max(0, num(opts.aggregateWindowMs))
    : Math.max(0, num0(opts.candleMs));
  var aggMode = ['kind', 'layer', 'none'].indexOf(opts.aggregateMode) >= 0 ? opts.aggregateMode : 'kind';
  if (aggWindow === 0) aggMode = 'none';
  var avoidWindow = num(opts.avoidWindowMs) !== null ? Math.max(0, num(opts.avoidWindowMs)) : aggWindow;
  var maxLanes = clampInt(opts.maxLanes, 4, 1, 12);
  var laneOffsetPx = Math.max(0, num(opts.laneOffsetPx) !== null ? num(opts.laneOffsetPx) : 14);
  var maxLabels = clampInt(opts.maxLabelsPerWindow, 3, 0, 100);
  var tiers = arr(opts.sizeTiers).map(num).filter(function (x) { return x !== null && x > 0; })
    .sort(function (a, b) { return a - b; });
  if (!tiers.length) tiers = [1e4, 1e5, 1e6];
  var priceTol = num(opts.priceTolerancePct);
  var coinFilter = opts.coin ? String(opts.coin).toUpperCase() : null;
  var layerSet = arr(opts.layers).length ? arr(opts.layers) : null;
  var kindSet = arr(opts.kinds).length ? arr(opts.kinds) : null;
  var watchedSet = {};
  arr(opts.watchedAddresses).forEach(function (a) { var n = normAddress(a); if (n) watchedSet[n] = true; });

  var dropped = { invalid: 0, belowMinUsd: 0, filtered: 0 };
  var acts = [];
  arr(actions).forEach(function (raw) {
    var a = normalizeAction(raw);
    if (!a || a.time === null) { dropped.invalid++; return; }
    if (a.address && watchedSet[a.address]) a.watched = true;
    if (coinFilter && a.coin && a.coin !== coinFilter) { dropped.filtered++; return; }
    if (layerSet && layerSet.indexOf(a.layer) < 0) { dropped.filtered++; return; }
    if (kindSet && kindSet.indexOf(a.kind) < 0) { dropped.filtered++; return; }
    if (opts.onlyWatched && !a.watched) { dropped.filtered++; return; }
    if (a.sizeUsd < minUsd) { dropped.belowMinUsd++; return; }
    acts.push(a);
  });
  acts.sort(function (x, y) { return x.time - y.time; });

  /* 全样本统计（截断/聚合前）：方向流只计开多/开空，现货流单独计 */
  var stats = {
    actionCount: acts.length, totalUsd: 0,
    openLongUsd: 0, openShortUsd: 0, closeLongUsd: 0, closeShortUsd: 0,
    flipUsd: 0, buyUsd: 0, sellUsd: 0,
    directionalNetUsd: 0, spotNetUsd: 0,
    byKind: {}, byLayer: {}, addressCount: 0, watchedCount: 0
  };
  var addrSeen = {};
  acts.forEach(function (a) {
    stats.totalUsd += a.sizeUsd;
    stats.byKind[a.kind] = (stats.byKind[a.kind] || 0) + 1;
    stats.byLayer[a.layer] = (stats.byLayer[a.layer] || 0) + 1;
    if (a.address && !addrSeen[a.address]) { addrSeen[a.address] = true; stats.addressCount++; }
    if (a.watched) stats.watchedCount++;
    if (a.kind === 'open_long') stats.openLongUsd += a.sizeUsd;
    else if (a.kind === 'open_short') stats.openShortUsd += a.sizeUsd;
    else if (a.kind === 'close_long') stats.closeLongUsd += a.sizeUsd;
    else if (a.kind === 'close_short') stats.closeShortUsd += a.sizeUsd;
    else if (a.layer === 'flip') stats.flipUsd += a.sizeUsd;
    else if (a.kind === 'buy') stats.buyUsd += a.sizeUsd;
    else if (a.kind === 'sell') stats.sellUsd += a.sizeUsd;
  });
  stats.directionalNetUsd = stats.openLongUsd - stats.openShortUsd;
  stats.spotNetUsd = stats.buyUsd - stats.sellUsd;

  /* 聚合：同币 + 同 kind（或同 layer+同 sentiment 符号）+ 窗口内链式合并 */
  var groups = [];
  acts.forEach(function (a) {
    var g = null;
    if (aggMode !== 'none') {
      for (var i = groups.length - 1; i >= 0; i--) {
        var cand = groups[i];
        if (a.time - cand.lastTime > aggWindow) break;
        var sameClass = aggMode === 'kind' ? cand.kind === a.kind
          : cand.layer === a.layer && Math.sign(cand.sentiment) === Math.sign(a.sentiment);
        if (!sameClass || cand.coin !== a.coin) continue;
        if (priceTol !== null && cand.price !== null && a.price !== null && cand.price > 0 &&
            Math.abs(a.price - cand.price) / cand.price * 100 > priceTol) continue;
        g = cand; break;
      }
    }
    if (!g) {
      g = {
        coin: a.coin, kind: a.kind, actionZh: a.actionZh, layer: a.layer,
        sentiment: a.sentiment, colorRole: a.colorRole, color: a.color,
        shape: a.shape, position: a.position,
        time: a.time, lastTime: a.time, price: a.price,
        sizeUsd: 0, count: 0, items: [], watched: false,
        closedPnl: 0, hasClosedPnl: false, _pxWeight: 0, _pxSum: 0
      };
      groups.push(g);
    }
    g.items.push(a);
    g.count++;
    g.sizeUsd += a.sizeUsd;
    g.lastTime = Math.max(g.lastTime, a.time);
    if (a.watched) g.watched = true;
    if (a.closedPnl !== null) { g.closedPnl += a.closedPnl; g.hasClosedPnl = true; }
    if (a.price !== null && a.sizeUsd > 0) { g._pxSum += a.price * a.sizeUsd; g._pxWeight += a.sizeUsd; }
    else if (a.price !== null && g.price === null) g.price = a.price;
  });

  var markers = groups.map(function (g) {
    var price = g._pxWeight > 0 ? g._pxSum / g._pxWeight : g.price;
    var addrs = {}, addrList = [];
    g.items.forEach(function (it) {
      if (it.address && !addrs[it.address]) { addrs[it.address] = true; addrList.push(it.address); }
    });
    var tier = sizeTierOf(g.sizeUsd, tiers);
    var m = {
      id: 'mk_' + hashId(g.coin + '|' + g.kind + '|' + g.time + '|' + g.count + '|' + Math.round(g.sizeUsd)),
      time: g.time, lastTime: g.lastTime, price: price, coin: g.coin, symbol: g.coin,
      kind: g.kind, actionZh: g.actionZh, layer: g.layer, sentiment: g.sentiment,
      colorRole: g.colorRole, color: g.color, shape: g.shape, position: g.position,
      lane: 0, offsetY: 0, zIndex: tier * 10 + (g.watched ? 5 : 0),
      sizeTier: tier, radius: 4 + tier * 1.5,
      sizeUsd: g.sizeUsd, count: g.count,
      addresses: addrList, addressCount: addrList.length,
      watched: g.watched,
      closedPnl: g.hasClosedPnl ? g.closedPnl : null,
      labelVisible: true,
      items: g.items
    };
    m.label = (g.count > 1 ? g.count + '笔' : '') + g.actionZh + ' ' + fmtUsd(g.sizeUsd);
    m.detail = markerDetail(m);
    return m;
  });

  /* 超限保留金额最大者（关注地址优先同额），stats 不受截断影响 */
  var truncated = 0;
  if (markers.length > maxMarkers) {
    truncated = markers.length - maxMarkers;
    markers = markers.slice().sort(function (x, y) {
      return (y.watched - x.watched) || (y.sizeUsd - x.sizeUsd);
    }).slice(0, maxMarkers);
  }
  markers.sort(function (x, y) { return x.time - y.time || y.sizeUsd - x.sizeUsd; });

  /* 避让：避让窗口内同侧（above/below）标记按金额优先占 lane，其余依次错开；
     标签只给窗口内每侧金额最大的 maxLabels 个，避免文字糊成一团。 */
  if (avoidWindow > 0 && markers.length > 1) {
    var clusters = [], cur = [markers[0]];
    for (var i = 1; i < markers.length; i++) {
      if (markers[i].time - cur[cur.length - 1].time <= avoidWindow) cur.push(markers[i]);
      else { clusters.push(cur); cur = [markers[i]]; }
    }
    clusters.push(cur);
    clusters.forEach(function (cluster) {
      ['below', 'above'].forEach(function (pos) {
        var side = cluster.filter(function (m) { return m.position === pos; })
          .sort(function (x, y) { return y.sizeUsd - x.sizeUsd; });
        side.forEach(function (m, idx) {
          m.lane = Math.min(idx, maxLanes - 1);
          m.offsetY = (pos === 'above' ? -1 : 1) * m.lane * laneOffsetPx;
          m.labelVisible = idx < maxLabels;
          if (idx >= maxLanes) m.crowded = true;
        });
      });
    });
  }

  return {
    markers: markers, stats: stats, dropped: dropped, truncated: truncated,
    aggregateWindowMs: aggWindow, avoidWindowMs: avoidWindow,
    note: '方向净流仅计开多-开空，平仓/反手不计；现货净流为买入-卖出。' +
      (truncated ? '标记超限已保留金额最大的 ' + maxMarkers + ' 个（统计按全样本）。' : '')
  };
}

/**
 * markerDetail(marker) -> 点选详情：{title, summary, rows:[{label,value}], byAddress:[...]}
 * rows 为可直接渲染的键值行；byAddress 按地址汇总金额/笔数/已实现盈亏。
 */
function markerDetail(marker) {
  if (!isObj(marker)) return { title: '标记详情', summary: '无数据', rows: [], byAddress: [] };
  var items = arr(marker.items);
  var byAddr = {};
  items.forEach(function (it) {
    var key = it.address || '(未知地址)';
    var b = byAddr[key] || (byAddr[key] = {
      address: it.address, addressShort: it.addressShort || shortAddress(it.address),
      label: it.label || '', count: 0, sizeUsd: 0, closedPnl: 0, hasClosedPnl: false, watched: false
    });
    b.count++; b.sizeUsd += it.sizeUsd;
    if (it.closedPnl !== null && it.closedPnl !== undefined) { b.closedPnl += it.closedPnl; b.hasClosedPnl = true; }
    if (it.watched) b.watched = true;
    if (!b.label && it.label) b.label = it.label;
  });
  var byAddress = Object.keys(byAddr).map(function (k) { return byAddr[k]; })
    .sort(function (x, y) { return y.sizeUsd - x.sizeUsd; });
  var title = (marker.coin ? marker.coin + ' ' : '') + marker.actionZh +
    (marker.count > 1 ? '（' + marker.count + '笔聚合）' : '');
  var summary = title + ' ' + fmtUsd(marker.sizeUsd) +
    (marker.price !== null && marker.price !== undefined ? ' @ $' + fmtPrice(marker.price) : '') +
    '，' + (marker.addressCount || byAddress.length) + ' 个地址，' + fmtTime(marker.time);
  var rows = [
    { label: '动作', value: marker.actionZh + '（' + marker.layer + '层）' },
    { label: '金额', value: fmtUsd(marker.sizeUsd) },
    { label: '价格', value: marker.price != null ? '$' + fmtPrice(marker.price) + (marker.count > 1 ? '（金额加权）' : '') : '--' },
    { label: '时间', value: fmtTime(marker.time) + (marker.lastTime && marker.lastTime !== marker.time ? ' ~ ' + fmtTime(marker.lastTime) : '') },
    { label: '地址数', value: String(marker.addressCount || byAddress.length) },
    { label: '笔数', value: String(marker.count || items.length || 1) }
  ];
  if (marker.closedPnl !== null && marker.closedPnl !== undefined) {
    rows.push({ label: '已实现盈亏', value: fmtSignedUsd(marker.closedPnl) });
  }
  if (marker.watched) rows.push({ label: '关注', value: '含关注地址' });
  return { title: title, summary: summary, rows: rows, byAddress: byAddress };
}

/* =====================================================================
 * 2) 地址持仓卡片与画像
 * 输入兼容 getAddressProfile 返回或其子集：{address,label,accountValue,
 * positions,fills|history|trades,pnlCurve,accountValueCurve,leaderboard,tier}
 * ===================================================================== */
function curvePoints(curve) {
  return arr(curve).map(function (p) {
    if (Array.isArray(p)) return { time: normTime(p[0]), value: num(p[1]) };
    if (isObj(p)) return { time: normTime(pick(p, ['time', 't', 'timestamp'])), value: num(pick(p, ['value', 'v', 'pnl', 'accountValue'])) };
    return { time: null, value: null };
  }).filter(function (p) { return p.value !== null; })
    .sort(function (a, b) { return (a.time || 0) - (b.time || 0); });
}
/* 最大回撤：峰值到谷值的最大跌幅；pct 仅在峰值为正时给出（相对峰值） */
function maxDrawdownOf(points, basis) {
  if (!points.length) return null;
  var peak = points[0].value, peakTime = points[0].time;
  var best = { usd: 0, pct: peak > 0 ? 0 : null, peakValue: peak, troughValue: peak, peakTime: peakTime, troughTime: peakTime, basis: basis };
  points.forEach(function (p) {
    if (p.value > peak) { peak = p.value; peakTime = p.time; }
    var dd = peak - p.value;
    if (dd > best.usd) {
      best = {
        usd: dd, pct: peak > 0 ? dd / peak * 100 : null,
        peakValue: peak, troughValue: p.value, peakTime: peakTime, troughTime: p.time, basis: basis
      };
    }
  });
  return best;
}
function closedPnlOf(fill) {
  var v = num(pick(fill, ['closedPnl', 'realizedPnl']));
  if (v !== null) return v;
  var kind = resolveKind(fill);
  if (kind === 'close_long' || kind === 'close_short' || kind === 'flip_to_long' || kind === 'flip_to_short') {
    return num(fill.pnl);
  }
  return null;
}

/**
 * buildAddressCard(input) -> 地址卡片/画像（纯计算，缺失字段为 null 不编造）
 * {address,addressShort,label,accountValue,
 *  pnl:{realizedUsd,unrealizedUsd,totalUsd,feesUsd,totalAfterFeesUsd},
 *  performance:{closedTrades,wins,losses,winRate,avgWinUsd,avgLossUsd,profitFactor,
 *    expectancyUsd,bestTradeUsd,worstTradeUsd,currentStreak,maxWinStreak,maxLossStreak,lowSample},
 *  drawdown:{usd,pct,peakValue,troughValue,peakTime,troughTime,basis}|null,
 *  exposure:{longUsd,shortUsd,grossUsd,netUsd,netDirectionZh,positionCount,
 *    concentrationTop1Pct,weightedLeverage,maxLeverage,nearestLiquidationDistancePct,
 *    grossToAccountRatio,positions:[精简持仓行]},
 *  preference:{topCoins:[{coin,volumeUsd,count,sharePct,realizedPnlUsd}],
 *    preferredCoin,longOpenUsd,shortOpenUsd,longSharePct,biasZh,tradesPerDay,medianTradeUsd},
 *  risk:{score(0-100),level:'low'|'medium'|'high'|'extreme',levelZh,reasons:[{factor,points,text}]},
 *  styleTags:[{tag,basis}], summaryZh, sampleNote, updatedAt, disclaimer}
 */
function buildAddressCard(input) {
  input = isObj(input) ? input : {};
  var address = normAddress(pick(input, ['address', 'addr', 'wallet']));
  var accountValue = num(input.accountValue);
  if (accountValue === null && isObj(input.leaderboard)) accountValue = num(input.leaderboard.accountValue);
  var positions = arr(input.positions).filter(isObj);
  var rawFills = arr(input.fills).length ? arr(input.fills)
    : arr(input.history).length ? arr(input.history) : arr(input.trades);
  var fills = rawFills.filter(isObj).map(function (f) {
    var a = normalizeAction(f);
    return { raw: f, action: a, time: a ? a.time : normTime(f.time), closedPnl: closedPnlOf(f) };
  }).sort(function (x, y) { return (x.time || 0) - (y.time || 0); });

  /* --- 盈亏与胜率 --- */
  var realized = 0, hasRealized = false, fees = 0, hasFees = false;
  var closed = [], wins = 0, losses = 0, winSum = 0, lossSum = 0;
  var best = null, worst = null;
  fills.forEach(function (f) {
    var fee = num(pick(f.raw, ['fee', 'fees']));
    if (fee !== null) { fees += Math.abs(fee); hasFees = true; }
    if (f.closedPnl === null || f.closedPnl === 0) return;
    hasRealized = true;
    realized += f.closedPnl;
    closed.push(f.closedPnl);
    if (f.closedPnl > 0) { wins++; winSum += f.closedPnl; }
    else { losses++; lossSum += f.closedPnl; }
    if (best === null || f.closedPnl > best) best = f.closedPnl;
    if (worst === null || f.closedPnl < worst) worst = f.closedPnl;
  });
  var closedTrades = closed.length;
  var winRate = closedTrades ? wins / closedTrades : null;
  /* 连胜/连亏（按平仓时间顺序） */
  var curStreak = 0, maxWinStreak = 0, maxLossStreak = 0, run = 0;
  closed.forEach(function (p) {
    if (p > 0) run = run > 0 ? run + 1 : 1; else run = run < 0 ? run - 1 : -1;
    if (run > maxWinStreak) maxWinStreak = run;
    if (-run > maxLossStreak) maxLossStreak = -run;
  });
  curStreak = run;

  /* --- 持仓敞口 --- */
  var longUsd = 0, shortUsd = 0, unrealized = 0, hasUnrealized = false;
  var levWeight = 0, levSum = 0, maxLev = null, nearestLiqDist = null;
  var posRows = positions.map(function (p) {
    var signed = num(pick(p, ['signedSize', 'szi']));
    var side = p.side === 'long' || p.side === 'short' ? p.side
      : signed !== null ? (signed >= 0 ? 'long' : 'short') : null;
    var value = num(pick(p, ['positionValue', 'value', 'notional', 'sizeUsd', 'usd']));
    if (value === null) {
      var sz = num(pick(p, ['size', 'sz'])), px = num(pick(p, ['markPx', 'price', 'entryPx']));
      if (sz !== null && px !== null) value = Math.abs(sz * px);
    }
    value = value === null ? 0 : Math.abs(value);
    var upnl = num(pick(p, ['unrealizedPnl', 'upnl']));
    if (upnl !== null) { unrealized += upnl; hasUnrealized = true; }
    if (side === 'long') longUsd += value; else if (side === 'short') shortUsd += value;
    var lev = num(p.leverage);
    if (lev !== null) {
      maxLev = maxLev === null ? lev : Math.max(maxLev, lev);
      if (value > 0) { levSum += lev * value; levWeight += value; }
    }
    var liqDist = num(p.liquidationDistancePct);
    if (liqDist === null) {
      var liqPx = num(p.liquidationPx), markPx = num(pick(p, ['markPx', 'price']));
      if (liqPx !== null && markPx) liqDist = Math.abs(markPx - liqPx) / markPx * 100;
    }
    if (liqDist !== null) nearestLiqDist = nearestLiqDist === null ? liqDist : Math.min(nearestLiqDist, liqDist);
    return {
      coin: p.coin || p.symbol || '', side: side, sideZh: side === 'long' ? '多' : side === 'short' ? '空' : '--',
      size: num(pick(p, ['size', 'sz'])), entryPx: num(p.entryPx),
      markPx: num(pick(p, ['markPx', 'price'])), positionValue: value,
      unrealizedPnl: upnl, leverage: lev, liquidationPx: num(p.liquidationPx),
      liquidationDistancePct: liqDist, marginUsed: num(p.marginUsed)
    };
  }).filter(function (p) { return p.coin || p.positionValue > 0; })
    .sort(function (a, b) { return b.positionValue - a.positionValue; });
  var gross = longUsd + shortUsd;
  var weightedLev = levWeight > 0 ? levSum / levWeight : null;
  var concentration = gross > 0 && posRows.length ? posRows[0].positionValue / gross * 100 : null;

  /* --- 最大回撤：优先账户净值曲线，其次盈亏曲线，最后累计已实现 --- */
  var drawdown = null;
  var avCurve = curvePoints(input.accountValueCurve);
  var pnlCurve = curvePoints(input.pnlCurve);
  if (avCurve.length >= 2) drawdown = maxDrawdownOf(avCurve, '账户净值曲线');
  else if (pnlCurve.length >= 2) drawdown = maxDrawdownOf(pnlCurve, '累计盈亏曲线');
  else if (closed.length >= 2) {
    var cum = 0, pts = closed.map(function (p, i) { cum += p; return { time: fills.filter(function (f) { return f.closedPnl; })[i].time, value: cum }; });
    drawdown = maxDrawdownOf([{ time: pts[0].time, value: 0 }].concat(pts), '累计已实现盈亏（成交样本）');
  }

  /* --- 偏好：币种 / 方向 / 频率 --- */
  var coinMap = {}, totalVol = 0, longOpenUsd = 0, shortOpenUsd = 0;
  var tradeUsds = [];
  fills.forEach(function (f) {
    if (!f.action) return;
    var a = f.action;
    if (a.sizeUsd > 0) tradeUsds.push(a.sizeUsd);
    totalVol += a.sizeUsd;
    if (a.kind === 'open_long' || a.kind === 'buy') longOpenUsd += a.sizeUsd;
    if (a.kind === 'open_short' || a.kind === 'sell') shortOpenUsd += a.sizeUsd;
    if (!a.coin) return;
    var c = coinMap[a.coin] || (coinMap[a.coin] = { coin: a.coin, volumeUsd: 0, count: 0, realizedPnlUsd: 0 });
    c.volumeUsd += a.sizeUsd; c.count++;
    if (f.closedPnl) c.realizedPnlUsd += f.closedPnl;
  });
  var topCoins = Object.keys(coinMap).map(function (k) { return coinMap[k]; })
    .sort(function (a, b) { return b.volumeUsd - a.volumeUsd; }).slice(0, 5);
  topCoins.forEach(function (c) { c.sharePct = totalVol > 0 ? c.volumeUsd / totalVol * 100 : null; });
  var dirTotal = longOpenUsd + shortOpenUsd;
  var longSharePct = dirTotal > 0 ? longOpenUsd / dirTotal * 100 : null;
  var biasZh = longSharePct === null ? '方向样本不足'
    : longSharePct >= 65 ? '偏多' : longSharePct <= 35 ? '偏空' : '多空均衡';
  var times = fills.map(function (f) { return f.time; }).filter(function (t) { return t !== null; });
  var tradesPerDay = null;
  if (times.length >= 2) {
    var spanDays = Math.max((Math.max.apply(null, times) - Math.min.apply(null, times)) / 86400e3, 1 / 24);
    tradesPerDay = fills.length / spanDays;
  }

  /* --- 风险评分：逐项计分并给出依据，缺失项不计分也不假装安全 --- */
  var reasons = [], score = 0;
  function addRisk(factor, points, text) {
    if (points <= 0) return;
    score += points;
    reasons.push({ factor: factor, points: Math.round(points), text: text });
  }
  if (weightedLev !== null) {
    if (weightedLev >= 20) addRisk('leverage', 30, '持仓加权杠杆 ' + weightedLev.toFixed(1) + 'x，强平距离被大幅压缩');
    else if (weightedLev >= 10) addRisk('leverage', 20, '持仓加权杠杆 ' + weightedLev.toFixed(1) + 'x 偏高');
    else if (weightedLev >= 5) addRisk('leverage', 10, '持仓加权杠杆 ' + weightedLev.toFixed(1) + 'x');
  }
  if (nearestLiqDist !== null) {
    if (nearestLiqDist < 5) addRisk('liquidation', 30, '最近强平距离仅 ' + nearestLiqDist.toFixed(1) + '%');
    else if (nearestLiqDist < 10) addRisk('liquidation', 18, '最近强平距离 ' + nearestLiqDist.toFixed(1) + '%');
    else if (nearestLiqDist < 20) addRisk('liquidation', 8, '最近强平距离 ' + nearestLiqDist.toFixed(1) + '%');
  }
  if (concentration !== null && posRows.length > 1) {
    if (concentration >= 80) addRisk('concentration', 15, '单币占持仓 ' + concentration.toFixed(0) + '%，高度集中');
    else if (concentration >= 60) addRisk('concentration', 8, '单币占持仓 ' + concentration.toFixed(0) + '%');
  }
  var grossRatio = accountValue && accountValue > 0 ? gross / accountValue : null;
  if (grossRatio !== null) {
    if (grossRatio >= 5) addRisk('exposure', 20, '总持仓 ' + fmtUsd(gross) + ' 为账户净值 ' + grossRatio.toFixed(1) + ' 倍');
    else if (grossRatio >= 3) addRisk('exposure', 12, '总持仓为账户净值 ' + grossRatio.toFixed(1) + ' 倍');
    else if (grossRatio >= 1.5) addRisk('exposure', 5, '总持仓为账户净值 ' + grossRatio.toFixed(1) + ' 倍');
  }
  if (drawdown && drawdown.pct !== null) {
    if (drawdown.pct >= 50) addRisk('drawdown', 20, '历史最大回撤 ' + drawdown.pct.toFixed(1) + '%（' + fmtUsd(drawdown.usd) + '）');
    else if (drawdown.pct >= 30) addRisk('drawdown', 12, '历史最大回撤 ' + drawdown.pct.toFixed(1) + '%');
    else if (drawdown.pct >= 15) addRisk('drawdown', 6, '历史最大回撤 ' + drawdown.pct.toFixed(1) + '%');
  }
  if (maxLossStreak >= 8) addRisk('streak', 10, '曾连亏 ' + maxLossStreak + ' 笔');
  else if (maxLossStreak >= 5) addRisk('streak', 5, '曾连亏 ' + maxLossStreak + ' 笔');
  if (closedTrades >= 20 && winRate !== null && winRate < 0.4) {
    addRisk('winRate', 8, '胜率 ' + (winRate * 100).toFixed(0) + '%（' + closedTrades + ' 笔平仓）偏低');
  }
  score = clamp(Math.round(score), 0, 100);
  var riskLevel = score >= 70 ? 'extreme' : score >= 45 ? 'high' : score >= 20 ? 'medium' : 'low';
  var riskLevelZh = { low: '低', medium: '中', high: '高', extreme: '极高' }[riskLevel];
  if (!reasons.length) {
    reasons.push({ factor: 'none', points: 0, text: posRows.length || closedTrades
      ? '未触发杠杆/强平/集中度/回撤等风险项' : '无持仓与成交样本，风险无法评估（不代表低风险）' });
  }

  /* --- 风格标签（每条带依据数字） --- */
  var styleTags = [];
  if (tradesPerDay !== null && tradesPerDay >= 50) styleTags.push({ tag: '高频', basis: '约 ' + Math.round(tradesPerDay) + ' 笔/天' });
  else if (tradesPerDay !== null && tradesPerDay <= 2 && fills.length >= 10) styleTags.push({ tag: '低频波段', basis: '约 ' + tradesPerDay.toFixed(1) + ' 笔/天' });
  if (topCoins.length && topCoins[0].sharePct !== null && topCoins[0].sharePct >= 60) {
    styleTags.push({ tag: '单币专注', basis: topCoins[0].coin + ' 占成交额 ' + topCoins[0].sharePct.toFixed(0) + '%' });
  }
  if (biasZh === '偏多' || biasZh === '偏空') styleTags.push({ tag: biasZh, basis: '开仓金额多头占 ' + longSharePct.toFixed(0) + '%' });
  if (weightedLev !== null && weightedLev >= 10) styleTags.push({ tag: '高杠杆', basis: '加权杠杆 ' + weightedLev.toFixed(1) + 'x' });
  var profitFactor = lossSum < 0 ? winSum / Math.abs(lossSum) : (winSum > 0 ? Infinity : null);
  if (closedTrades >= 20 && profitFactor !== null && profitFactor >= 1.5) {
    styleTags.push({ tag: '盈亏比佳', basis: '盈利因子 ' + (profitFactor === Infinity ? '∞（样本内无亏损平仓）' : profitFactor.toFixed(2)) });
  }
  if (gross === 0 && posRows.length === 0) styleTags.push({ tag: '当前空仓', basis: '无持仓' });

  var totalPnl = (hasRealized ? realized : 0) + (hasUnrealized ? unrealized : 0);
  var hasAnyPnl = hasRealized || hasUnrealized;
  var summaryZh = (input.label ? input.label + '（' + shortAddress(address) + '）' : shortAddress(address) || '该地址') +
    '：总盈亏 ' + (hasAnyPnl ? fmtSignedUsd(totalPnl) : '暂无样本') +
    (winRate !== null ? '，胜率 ' + (winRate * 100).toFixed(0) + '%（' + closedTrades + ' 笔平仓' + (closedTrades < 20 ? '，低样本' : '') + '）' : '') +
    (drawdown ? '，最大回撤 ' + fmtUsd(drawdown.usd) + (drawdown.pct !== null ? '（' + drawdown.pct.toFixed(1) + '%）' : '') : '') +
    '，' + biasZh + (topCoins.length ? '，最常交易 ' + topCoins[0].coin : '') +
    '，风险' + riskLevelZh + '（' + score + '/100）';

  return {
    address: address, addressShort: shortAddress(address),
    label: input.label || (isObj(input.leaderboard) ? input.leaderboard.displayName || '' : ''),
    accountValue: accountValue,
    pnl: {
      realizedUsd: hasRealized ? realized : null,
      unrealizedUsd: hasUnrealized ? unrealized : (posRows.length ? 0 : null),
      totalUsd: hasAnyPnl ? totalPnl : null,
      feesUsd: hasFees ? fees : null,
      totalAfterFeesUsd: hasAnyPnl && hasFees ? totalPnl - fees : null
    },
    performance: {
      closedTrades: closedTrades, wins: wins, losses: losses, winRate: winRate,
      avgWinUsd: wins ? winSum / wins : null,
      avgLossUsd: losses ? lossSum / losses : null,
      profitFactor: profitFactor === Infinity ? null : profitFactor,
      profitFactorNote: profitFactor === Infinity ? '样本内无亏损平仓，盈利因子无穷大' : null,
      expectancyUsd: closedTrades ? realized / closedTrades : null,
      bestTradeUsd: best, worstTradeUsd: worst,
      currentStreak: curStreak, maxWinStreak: maxWinStreak, maxLossStreak: maxLossStreak,
      lowSample: closedTrades > 0 && closedTrades < 20
    },
    drawdown: drawdown,
    exposure: {
      longUsd: longUsd, shortUsd: shortUsd, grossUsd: gross, netUsd: longUsd - shortUsd,
      netDirectionZh: gross === 0 ? '空仓' : Math.abs(longUsd - shortUsd) / gross < 0.1 ? '多空接近平衡'
        : longUsd > shortUsd ? '净多' : '净空',
      positionCount: posRows.length, concentrationTop1Pct: concentration,
      weightedLeverage: weightedLev, maxLeverage: maxLev,
      nearestLiquidationDistancePct: nearestLiqDist,
      grossToAccountRatio: grossRatio, positions: posRows
    },
    preference: {
      topCoins: topCoins,
      preferredCoin: topCoins.length ? topCoins[0].coin : null,
      longOpenUsd: longOpenUsd, shortOpenUsd: shortOpenUsd,
      longSharePct: longSharePct, biasZh: biasZh,
      tradesPerDay: tradesPerDay, medianTradeUsd: median(tradeUsds),
      fillCount: fills.length
    },
    risk: { score: score, level: riskLevel, levelZh: riskLevelZh, reasons: reasons },
    styleTags: styleTags,
    summaryZh: summaryZh,
    sampleNote: '基于传入的 ' + fills.length + ' 笔成交与 ' + posRows.length + ' 个持仓计算；' +
      (closedTrades < 20 ? '已平仓样本 <20 笔，胜率仅供参考。' : '已平仓样本 ' + closedTrades + ' 笔。'),
    updatedAt: Date.now(), disclaimer: DISCLAIMER
  };
}

/* =====================================================================
 * 3) 地址关注提醒判定
 * watchlist: [{address,label,minUsd?,coins?,kinds?,enabled?}] 或地址字符串数组
 * ===================================================================== */
function normalizeWatchlist(watchlist) {
  var map = {};
  arr(watchlist).forEach(function (e) {
    if (typeof e === 'string') e = { address: e };
    if (!isObj(e)) return;
    var addr = normAddress(pick(e, ['address', 'addr', 'wallet']));
    if (!addr) return;
    map[addr] = {
      address: addr, label: e.label || e.note || '',
      minUsd: num(e.minUsd), highUsd: num(e.highUsd),
      coins: arr(e.coins).map(function (c) { return String(c).toUpperCase(); }),
      kinds: arr(e.kinds), enabled: e.enabled !== false
    };
  });
  return map;
}

/**
 * evaluateWatchAlerts(actions, watchlist, opts?) -> {alerts, recorded, ignored, nextState}
 * opts:{minUsd=10000, highUsd=100000, sinceMs, seenIds:[], lastSeenByAddress:{},
 *       maxPerAddress=50, now}
 * 判定顺序：非关注/停用 -> 已见过(seenIds 或 time<=lastSeen) -> 币种/动作过滤 ->
 * 金额阈值（单地址 minUsd 优先于全局）达标进 alerts，未达标进 recorded（只记录不打扰）。
 * nextState 可直接持久化后下次传入，实现增量判定不重复提醒。
 */
function evaluateWatchAlerts(actions, watchlist, opts) {
  opts = opts || {};
  var globalMin = num(opts.minUsd) !== null ? Math.max(0, num(opts.minUsd)) : 10000;
  var globalHigh = num(opts.highUsd) !== null ? Math.max(globalMin, num(opts.highUsd)) : 100000;
  var sinceMs = normTime(opts.sinceMs);
  var maxPer = clampInt(opts.maxPerAddress, 50, 1, 500);
  var watchMap = normalizeWatchlist(watchlist);
  var seen = {};
  arr(opts.seenIds).forEach(function (id) { seen[String(id)] = true; });
  var lastSeen = {};
  if (isObj(opts.lastSeenByAddress)) {
    Object.keys(opts.lastSeenByAddress).forEach(function (k) {
      var v = normTime(opts.lastSeenByAddress[k]);
      if (v !== null) lastSeen[normAddress(k)] = v;
    });
  }
  var alerts = [], recorded = [];
  var ignored = { notWatched: 0, disabled: 0, duplicate: 0, stale: 0, filtered: 0, invalid: 0, overCap: 0 };
  var perAddrCount = {};
  var nextSeenIds = arr(opts.seenIds).map(String);
  var nextLastSeen = {};
  Object.keys(lastSeen).forEach(function (k) { nextLastSeen[k] = lastSeen[k]; });

  var acts = arr(actions).map(normalizeAction).filter(function (a) {
    if (!a || a.time === null) { ignored.invalid++; return false; }
    return true;
  }).sort(function (x, y) { return x.time - y.time; });

  acts.forEach(function (a) {
    var w = a.address ? watchMap[a.address] : null;
    if (!w) { ignored.notWatched++; return; }
    if (!w.enabled) { ignored.disabled++; return; }
    if (seen[a.id]) { ignored.duplicate++; return; }
    if (sinceMs !== null && a.time <= sinceMs) { ignored.stale++; return; }
    if (lastSeen[a.address] !== undefined && a.time <= lastSeen[a.address]) { ignored.stale++; return; }
    /* 通过新旧判定即记入已见，避免过滤掉的动作下轮重复判定 */
    seen[a.id] = true;
    nextSeenIds.push(a.id);
    if (nextLastSeen[a.address] === undefined || a.time > nextLastSeen[a.address]) {
      nextLastSeen[a.address] = a.time;
    }
    if (w.coins.length && w.coins.indexOf(a.coin) < 0) { ignored.filtered++; return; }
    if (w.kinds.length && w.kinds.indexOf(a.kind) < 0) { ignored.filtered++; return; }
    var minUsd = w.minUsd !== null ? Math.max(0, w.minUsd) : globalMin;
    var highUsd = w.highUsd !== null ? Math.max(minUsd, w.highUsd) : globalHigh;
    var who = w.label ? w.label + '（' + a.addressShort + '）' : a.addressShort;
    var base = {
      id: 'watch_' + a.id, actionId: a.id, address: a.address, label: w.label,
      time: a.time, coin: a.coin, kind: a.kind, actionZh: a.actionZh, layer: a.layer,
      sizeUsd: a.sizeUsd, price: a.price, closedPnl: a.closedPnl,
      thresholdUsd: minUsd
    };
    if (a.sizeUsd >= minUsd) {
      perAddrCount[a.address] = (perAddrCount[a.address] || 0) + 1;
      if (perAddrCount[a.address] > maxPer) { ignored.overCap++; return; }
      base.level = a.sizeUsd >= highUsd ? 'high' : 'normal';
      base.textZh = '关注地址 ' + who + ' ' + a.actionZh + ' ' + (a.coin || '') + ' ' +
        fmtUsd(a.sizeUsd) + (a.price !== null ? ' @ $' + fmtPrice(a.price) : '') +
        (a.closedPnl ? '，已实现 ' + fmtSignedUsd(a.closedPnl) : '');
      base.reason = '金额 ' + fmtUsd(a.sizeUsd) + ' ≥ 阈值 ' + fmtUsd(minUsd);
      alerts.push(base);
    } else {
      base.level = 'recorded';
      base.textZh = '关注地址 ' + who + ' ' + a.actionZh + ' ' + (a.coin || '') + ' ' +
        fmtUsd(a.sizeUsd) + '（低于阈值 ' + fmtUsd(minUsd) + '，仅记录）';
      base.reason = '金额 ' + fmtUsd(a.sizeUsd) + ' < 阈值 ' + fmtUsd(minUsd);
      recorded.push(base);
    }
  });

  /* seenIds 防无限增长：只保留最近 2000 个 */
  if (nextSeenIds.length > 2000) nextSeenIds = nextSeenIds.slice(-2000);
  return {
    alerts: alerts, recorded: recorded, ignored: ignored,
    nextState: { seenIds: nextSeenIds, lastSeenByAddress: nextLastSeen },
    evaluatedAt: num(opts.now) !== null ? num(opts.now) : Date.now()
  };
}

/**
 * createWatchMonitor(opts?) 有状态包装：首批数据默认只播种不报警（避免把历史
 * 成交当新异动刷屏），之后增量判定。opts 同 evaluateWatchAlerts，
 * 另 seedFirstBatch=true。方法：ingest(actions,watchlist,ingestOpts?)、
 * snapshot()/restore(state)（持久化）、reset()。
 */
function createWatchMonitor(opts) {
  opts = opts || {};
  var state = { seenIds: arr(opts.seenIds).map(String), lastSeenByAddress: isObj(opts.lastSeenByAddress) ? opts.lastSeenByAddress : {} };
  var seeded = state.seenIds.length > 0 || Object.keys(state.lastSeenByAddress).length > 0;
  return {
    ingest: function (actions, watchlist, ingestOpts) {
      ingestOpts = ingestOpts || {};
      var merged = {};
      Object.keys(opts).forEach(function (k) { merged[k] = opts[k]; });
      Object.keys(ingestOpts).forEach(function (k) { merged[k] = ingestOpts[k]; });
      merged.seenIds = state.seenIds;
      merged.lastSeenByAddress = state.lastSeenByAddress;
      var result = evaluateWatchAlerts(actions, watchlist, merged);
      state = result.nextState;
      if (!seeded && opts.seedFirstBatch !== false && !ingestOpts.forceAlert) {
        seeded = true;
        result.seeded = true;
        result.suppressedAlerts = result.alerts;
        result.alerts = [];
        result.note = '首批数据已播种为已见，不报警；后续新动作才提醒';
      } else {
        seeded = true;
        result.seeded = false;
      }
      return result;
    },
    snapshot: function () {
      return { seenIds: state.seenIds.slice(), lastSeenByAddress: JSON.parse(JSON.stringify(state.lastSeenByAddress)) };
    },
    restore: function (snap) {
      if (isObj(snap)) {
        state = {
          seenIds: arr(snap.seenIds).map(String),
          lastSeenByAddress: isObj(snap.lastSeenByAddress) ? snap.lastSeenByAddress : {}
        };
        seeded = true;
      }
    },
    reset: function () { state = { seenIds: [], lastSeenByAddress: {} }; seeded = false; }
  };
}

/* =====================================================================
 * 4) 预警引擎：聪明钱信号 / 资金流 / 清算风险 / 大额动作 / 共识翻转
 * 阈值可调、去重冷却（同规则+币种+方向在冷却内不重复，级别升级可突破）、
 * 提醒历史有上限。纯逻辑，时间由 snapshot.time/now 注入便于单测。
 * ===================================================================== */
function defaultAlertConfig() {
  return {
    cooldownMs: 15 * 60e3,
    historyLimit: 200,
    smartSignal: { enabled: true, threshold: 60, criticalThreshold: 85, cooldownMs: null },
    consensusFlip: { enabled: true, minMagnitude: 25, cooldownMs: null },
    fundFlow: { enabled: true, thresholdUsd: 1000000, criticalUsd: 5000000, window: '1h', cooldownMs: null },
    liquidation: { enabled: true, distancePct: 3, criticalDistancePct: 1.5, minClusterUsd: 500000, cooldownMs: null },
    largeAction: { enabled: true, thresholdUsd: 1000000, criticalUsd: 5000000, cooldownMs: null }
  };
}
function mergeRule(base, patch, numericKeys) {
  var out = {};
  Object.keys(base).forEach(function (k) { out[k] = base[k]; });
  if (isObj(patch)) {
    if (patch.enabled !== undefined) out.enabled = !!patch.enabled;
    numericKeys.forEach(function (k) {
      if (patch[k] !== undefined) {
        var v = num(patch[k]);
        if (v !== null && v >= 0) out[k] = v;
      }
    });
    if (patch.cooldownMs !== undefined) {
      out.cooldownMs = patch.cooldownMs === null ? null
        : (num(patch.cooldownMs) !== null ? Math.max(0, num(patch.cooldownMs)) : out.cooldownMs);
    }
    if (patch.window !== undefined && ['1h', '6h', '24h'].indexOf(patch.window) >= 0) out.window = patch.window;
  }
  return out;
}
/** normalizeAlertConfig(partial?) -> 合法化后的完整配置（非法值回退默认） */
function normalizeAlertConfig(partial) {
  var d = defaultAlertConfig();
  partial = isObj(partial) ? partial : {};
  var cfg = {
    cooldownMs: num(partial.cooldownMs) !== null ? Math.max(0, num(partial.cooldownMs)) : d.cooldownMs,
    historyLimit: clampInt(partial.historyLimit, d.historyLimit, 10, 5000),
    smartSignal: mergeRule(d.smartSignal, partial.smartSignal, ['threshold', 'criticalThreshold']),
    consensusFlip: mergeRule(d.consensusFlip, partial.consensusFlip, ['minMagnitude']),
    fundFlow: mergeRule(d.fundFlow, partial.fundFlow, ['thresholdUsd', 'criticalUsd']),
    liquidation: mergeRule(d.liquidation, partial.liquidation, ['distancePct', 'criticalDistancePct', 'minClusterUsd']),
    largeAction: mergeRule(d.largeAction, partial.largeAction, ['thresholdUsd', 'criticalUsd'])
  };
  cfg.smartSignal.threshold = clamp(cfg.smartSignal.threshold, 1, 100);
  cfg.smartSignal.criticalThreshold = clamp(Math.max(cfg.smartSignal.criticalThreshold, cfg.smartSignal.threshold), 1, 100);
  cfg.consensusFlip.minMagnitude = clamp(cfg.consensusFlip.minMagnitude, 1, 100);
  cfg.fundFlow.criticalUsd = Math.max(cfg.fundFlow.criticalUsd, cfg.fundFlow.thresholdUsd);
  cfg.largeAction.criticalUsd = Math.max(cfg.largeAction.criticalUsd, cfg.largeAction.thresholdUsd);
  cfg.liquidation.criticalDistancePct = Math.min(cfg.liquidation.criticalDistancePct, cfg.liquidation.distancePct);
  return cfg;
}

var LEVEL_RANK = { info: 1, warning: 2, critical: 3 };
var LEVEL_ZH = { info: '提示', warning: '预警', critical: '严重预警' };

/* 从快照里提取各规则所需字段，兼容多种命名 */
function snapshotFields(snap) {
  snap = isObj(snap) ? snap : {};
  var coin = pick(snap, ['coin', 'symbol', 'asset']);
  coin = coin ? String(coin).toUpperCase() : '';
  var cons = isObj(snap.consensus) ? snap.consensus : {};
  var consensusScore = num(pick(snap, ['consensusScore'])) !== null ? num(snap.consensusScore)
    : num(pick(cons, ['consensusScore', 'score']));
  var signal = isObj(snap.signal) ? snap.signal : {};
  var signalScore = num(pick(snap, ['signalScore'])) !== null ? num(snap.signalScore) : num(signal.score);
  var flow = isObj(snap.fundFlow) ? snap.fundFlow
    : isObj(snap.fundFlowSummary) ? snap.fundFlowSummary
    : isObj(snap.fundFlow) ? snap.fundFlow : {};
  if (isObj(flow.summary)) flow = flow.summary;
  var liq = isObj(snap.liquidation) ? snap.liquidation
    : isObj(snap.liquidationHeatmap) ? snap.liquidationHeatmap : {};
  var price = num(pick(snap, ['price', 'markPx', 'lastPrice']));
  if (price === null) price = num(liq.markPx);
  return {
    coin: coin, consensus: cons, consensusScore: consensusScore,
    signalScore: signalScore, flow: flow, liquidation: liq, price: price,
    actions: arr(snap.actions).length ? arr(snap.actions) : arr(snap.markers),
    time: normTime(pick(snap, ['time', 'now', 'timestamp'])) || Date.now()
  };
}
function flowNetUsd(flow, windowKey) {
  if (!isObj(flow)) return null;
  if (isObj(flow.windowNet) && num(flow.windowNet[windowKey]) !== null) return num(flow.windowNet[windowKey]);
  return num(pick(flow, ['netUsd', 'net', 'netInflowUsd']));
}
/* 找离现价最近且金额达标的清算聚集区（桶优先，其次最近多/空强平） */
function nearestLiquidationCluster(liq, price, minClusterUsd) {
  var candidates = [];
  arr(liq.buckets).forEach(function (b) {
    if (!isObj(b)) return;
    var dist = num(b.distancePct);
    var total = num(pick(b, ['totalUsd', 'usd', 'value']));
    if (dist === null || total === null || total < minClusterUsd) return;
    candidates.push({
      distancePct: dist, totalUsd: total,
      longLiqUsd: num0(b.longLiqUsd), shortLiqUsd: num0(b.shortLiqUsd),
      priceApprox: num(b.priceApprox) !== null ? num(b.priceApprox)
        : (price ? price * (1 + dist / 100) : null),
      count: num(b.count)
    });
  });
  if (!candidates.length && isObj(liq.maxCluster)) {
    var mc = liq.maxCluster;
    if (num(mc.distancePct) !== null && num0(mc.totalUsd) >= minClusterUsd) {
      candidates.push({
        distancePct: num(mc.distancePct), totalUsd: num0(mc.totalUsd),
        longLiqUsd: num0(mc.longLiqUsd), shortLiqUsd: num0(mc.shortLiqUsd),
        priceApprox: num(mc.priceApprox), count: num(mc.count)
      });
    }
  }
  [['nearestLongLiq', 'long'], ['nearestShortLiq', 'short']].forEach(function (pair) {
    var n = liq[pair[0]];
    if (!isObj(n) || num(n.distancePct) === null) return;
    var value = num0(pick(n, ['positionValue', 'totalUsd', 'usd']));
    if (value < minClusterUsd) return;
    var c = {
      distancePct: num(n.distancePct), totalUsd: value,
      longLiqUsd: pair[1] === 'long' ? value : 0,
      shortLiqUsd: pair[1] === 'short' ? value : 0,
      priceApprox: num(n.price), count: 1
    };
    candidates.push(c);
  });
  if (!candidates.length) return null;
  candidates.sort(function (a, b) { return Math.abs(a.distancePct) - Math.abs(b.distancePct); });
  return candidates[0];
}

/**
 * createAlertEngine(config?) -> {evaluate(snapshot), getConfig, setConfig,
 *   history(limit?), clearHistory, resetCooldowns}
 * snapshot:{coin|symbol,time,consensus,consensusScore,signalScore,
 *   fundFlow:{netUsd,windowNet},price, liquidation:{buckets,maxCluster,...},
 *   actions|markers:[...]}
 * evaluate -> {alerts:[新触发], suppressed:[{rule,coin,reason,nextAllowedAt}],
 *   evaluatedAt, config}
 * alert:{id,rule,coin,level,levelZh,direction,title,textZh,evidence,time,dedupKey}
 */
function createAlertEngine(config) {
  var cfg = normalizeAlertConfig(config);
  var history = [];
  var lastFired = {}; /* dedupKey -> {time, level} */
  var prevConsensus = {}; /* coin -> score */

  function cooldownFor(ruleCfg) {
    return ruleCfg.cooldownMs !== null && ruleCfg.cooldownMs !== undefined ? ruleCfg.cooldownMs : cfg.cooldownMs;
  }
  function tryFire(alert, ruleCfg, out) {
    var key = alert.dedupKey;
    var cd = cooldownFor(ruleCfg);
    var last = lastFired[key];
    if (last && cd > 0 && alert.time - last.time < cd && alert.time >= last.time) {
      /* 级别升级可突破冷却（如 warning -> critical），同级/降级抑制 */
      if (LEVEL_RANK[alert.level] <= LEVEL_RANK[last.level]) {
        out.suppressed.push({
          rule: alert.rule, coin: alert.coin, dedupKey: key,
          reason: '冷却中（上次 ' + LEVEL_ZH[last.level] + '，' + Math.round(cd / 1000) + ' 秒内不重复）',
          nextAllowedAt: last.time + cd
        });
        return;
      }
      alert.escalated = true;
    }
    lastFired[key] = { time: alert.time, level: alert.level };
    history.push(alert);
    if (history.length > cfg.historyLimit) history = history.slice(-cfg.historyLimit);
    out.alerts.push(alert);
  }
  function makeAlert(rule, f, direction, level, title, textZh, evidence) {
    return {
      id: 'alert_' + hashId(rule + '|' + f.coin + '|' + direction + '|' + f.time + '|' + title),
      rule: rule, coin: f.coin, symbol: f.coin, direction: direction,
      level: level, levelZh: LEVEL_ZH[level],
      title: title, textZh: textZh, evidence: evidence || {},
      time: f.time, dedupKey: rule + ':' + f.coin + ':' + direction
    };
  }

  function evaluate(snapshot) {
    var f = snapshotFields(snapshot);
    var out = { alerts: [], suppressed: [], evaluatedAt: f.time };
    var coinZh = f.coin || '该币';

    /* 规则 1：聪明钱信号预警（共识分优先，无共识时用信号分） */
    var score = f.consensusScore !== null ? f.consensusScore : f.signalScore;
    var scoreSource = f.consensusScore !== null ? '聪明钱共识' : '信号评分';
    if (cfg.smartSignal.enabled && score !== null && Math.abs(score) >= cfg.smartSignal.threshold) {
      var dir1 = score > 0 ? 'long' : 'short';
      var level1 = Math.abs(score) >= cfg.smartSignal.criticalThreshold ? 'critical' : 'warning';
      var holders = num(f.consensus.holders);
      var longUsdPct = num(f.consensus.longUsdPct);
      tryFire(makeAlert('smart_signal', f, dir1, level1,
        coinZh + ' 聪明钱' + (dir1 === 'long' ? '偏多' : '偏空') + '信号',
        coinZh + ' ' + scoreSource + ' ' + (score > 0 ? '+' : '') + Math.round(score) +
          '（阈值 ±' + cfg.smartSignal.threshold + '）' +
          (holders !== null ? '，样本 ' + holders + ' 个持仓地址' : '') +
          (longUsdPct !== null ? '，多头金额占 ' + longUsdPct.toFixed(0) + '%' : '') +
          (f.consensus.lowSample ? '；样本偏少，方向待确认' : ''),
        { score: score, source: scoreSource, threshold: cfg.smartSignal.threshold, holders: holders, longUsdPct: longUsdPct }),
        cfg.smartSignal, out);
    }

    /* 规则 2：共识翻转（上一快照与本次符号相反且双边幅度达标） */
    if (cfg.consensusFlip.enabled && f.consensusScore !== null && f.coin) {
      var prev = prevConsensus[f.coin];
      var mag = cfg.consensusFlip.minMagnitude;
      if (prev !== undefined && Math.abs(prev) >= mag && Math.abs(f.consensusScore) >= mag &&
          Math.sign(prev) !== Math.sign(f.consensusScore)) {
        var dir2 = f.consensusScore > 0 ? 'long' : 'short';
        tryFire(makeAlert('consensus_flip', f, dir2, 'warning',
          coinZh + ' 聪明钱共识翻转' + (dir2 === 'long' ? '偏多' : '偏空'),
          coinZh + ' 共识分由 ' + (prev > 0 ? '+' : '') + Math.round(prev) + ' 翻转为 ' +
            (f.consensusScore > 0 ? '+' : '') + Math.round(f.consensusScore),
          { prevScore: prev, score: f.consensusScore, minMagnitude: mag }),
          cfg.consensusFlip, out);
      }
      prevConsensus[f.coin] = f.consensusScore;
    }

    /* 规则 3：币种资金流预警（净流入/净流出达阈值） */
    if (cfg.fundFlow.enabled) {
      var net = flowNetUsd(f.flow, cfg.fundFlow.window);
      if (net !== null && Math.abs(net) >= cfg.fundFlow.thresholdUsd) {
        var dir3 = net > 0 ? 'inflow' : 'outflow';
        var level3 = Math.abs(net) >= cfg.fundFlow.criticalUsd ? 'critical' : 'warning';
        tryFire(makeAlert('fund_flow', f, dir3, level3,
          coinZh + ' 资金净' + (dir3 === 'inflow' ? '流入' : '流出') + ' ' + fmtUsd(Math.abs(net)),
          coinZh + ' 近' + cfg.fundFlow.window + '净' + (dir3 === 'inflow' ? '流入' : '流出') + ' ' +
            fmtUsd(Math.abs(net)) + '（阈值 ' + fmtUsd(cfg.fundFlow.thresholdUsd) + '）' +
            (num(f.flow.buySellRatio) !== null ? '，买卖比 ' + num(f.flow.buySellRatio).toFixed(2) : ''),
          { netUsd: net, window: cfg.fundFlow.window, thresholdUsd: cfg.fundFlow.thresholdUsd, buySellRatio: num(f.flow.buySellRatio) }),
          cfg.fundFlow, out);
      }
    }

    /* 规则 4：清算风险（价格接近清算密集区） */
    if (cfg.liquidation.enabled) {
      var cluster = nearestLiquidationCluster(f.liquidation, f.price, cfg.liquidation.minClusterUsd);
      if (cluster && Math.abs(cluster.distancePct) <= cfg.liquidation.distancePct) {
        var below = cluster.distancePct < 0;
        var dir4 = below ? 'long_liq_below' : 'short_liq_above';
        var level4 = Math.abs(cluster.distancePct) <= cfg.liquidation.criticalDistancePct ? 'critical' : 'warning';
        tryFire(makeAlert('liquidation_risk', f, dir4, level4,
          coinZh + ' 接近' + (below ? '多头' : '空头') + '清算密集区',
          coinZh + ' 现价距' + (below ? '下方多头' : '上方空头') + '清算聚集区仅 ' +
            Math.abs(cluster.distancePct).toFixed(2) + '%' +
            (cluster.priceApprox ? '（约 $' + fmtPrice(cluster.priceApprox) + '）' : '') +
            '，聚集金额 ' + fmtUsd(cluster.totalUsd) +
            (below ? '；跌入该区可能触发连环强平加速下行' : '；涨入该区可能触发空头回补加速上行'),
          { distancePct: cluster.distancePct, clusterUsd: cluster.totalUsd, priceApprox: cluster.priceApprox, price: f.price }),
          cfg.liquidation, out);
      }
    }

    /* 规则 5：大额聪明钱动作（单笔达阈值；同地址同动作冷却去重） */
    if (cfg.largeAction.enabled && f.actions.length) {
      var acts = f.actions.map(normalizeAction).filter(function (a) {
        return a && a.sizeUsd >= cfg.largeAction.thresholdUsd && (!f.coin || !a.coin || a.coin === f.coin);
      }).sort(function (x, y) { return y.sizeUsd - x.sizeUsd; });
      acts.forEach(function (a) {
        var level5 = a.sizeUsd >= cfg.largeAction.criticalUsd ? 'critical' : 'warning';
        var alert = makeAlert('large_action', f, a.kind, level5,
          coinZh + ' 大额' + a.actionZh + ' ' + fmtUsd(a.sizeUsd),
          '聪明钱地址 ' + (a.label ? a.label + '（' + a.addressShort + '）' : a.addressShort || '未知') +
            ' ' + a.actionZh + ' ' + (a.coin || coinZh) + ' ' + fmtUsd(a.sizeUsd) +
            (a.price !== null ? ' @ $' + fmtPrice(a.price) : '') +
            '（阈值 ' + fmtUsd(cfg.largeAction.thresholdUsd) + '）',
          { address: a.address, kind: a.kind, sizeUsd: a.sizeUsd, price: a.price, actionTime: a.time });
        alert.dedupKey = 'large_action:' + (a.coin || f.coin) + ':' + (a.address || '') + ':' + a.kind;
        tryFire(alert, cfg.largeAction, out);
      });
    }

    out.config = JSON.parse(JSON.stringify(cfg));
    return out;
  }

  return {
    evaluate: evaluate,
    getConfig: function () { return JSON.parse(JSON.stringify(cfg)); },
    setConfig: function (partial) {
      /* 在当前配置上合并局部修改，再整体合法化 */
      var merged = JSON.parse(JSON.stringify(cfg));
      if (isObj(partial)) {
        Object.keys(partial).forEach(function (k) {
          if (isObj(partial[k]) && isObj(merged[k])) {
            Object.keys(partial[k]).forEach(function (kk) { merged[k][kk] = partial[k][kk]; });
          } else merged[k] = partial[k];
        });
      }
      cfg = normalizeAlertConfig(merged);
      if (history.length > cfg.historyLimit) history = history.slice(-cfg.historyLimit);
      return JSON.parse(JSON.stringify(cfg));
    },
    history: function (limit) {
      var list = history.slice().reverse(); /* 最新在前 */
      return limit ? list.slice(0, clampInt(limit, 50, 1, 5000)) : list;
    },
    clearHistory: function () { history = []; },
    resetCooldowns: function () { lastFired = {}; prevConsensus = {}; }
  };
}

/* =====================================================================
 * 5) AI 资金解读（规则模型）：当前币资金面 -> 一句话结论 + 证据数组
 * 输入:{symbol|coin,price,change24hPct,volume24hUsd,consensus,fundFlow,
 *   actions|markers,fundingAnnualizedPct|fundingPct8h|funding,
 *   openInterestChangePct,longShortRatio,liquidation}
 * 输出:{symbol,conclusion,stance,score(-100~100),confidence(0-100),
 *   evidence:[{key,label,text,direction,contribution}],risks:[],missing:[],note}
 * 每条证据带具体数字；数据缺失明确列出，不编造、不堆套话。
 * ===================================================================== */
function fundingAnnualOf(input) {
  if (num(input.fundingAnnualizedPct) !== null) return num(input.fundingAnnualizedPct);
  if (num(input.fundingPct8h) !== null) return num(input.fundingPct8h) * 3 * 365;
  if (num(input.funding) !== null) return num(input.funding) * 24 * 365 * 100; /* 每小时小数费率 */
  return null;
}
function interpretFunds(input) {
  input = isObj(input) ? input : {};
  var coin = pick(input, ['coin', 'symbol', 'asset']);
  coin = coin ? String(coin).toUpperCase() : '该币';
  var cons = isObj(input.consensus) ? input.consensus : {};
  var consensusScore = num(pick(input, ['consensusScore'])) !== null ? num(input.consensusScore)
    : num(pick(cons, ['consensusScore', 'score']));
  var flow = isObj(input.fundFlow) ? (isObj(input.fundFlow.summary) ? input.fundFlow.summary : input.fundFlow) : {};
  var flowNet = flowNetUsd(flow, '1h');
  var flowWindow = isObj(flow.windowNet) && num(flow.windowNet['1h']) !== null ? '近1h' : '统计窗口';
  var actions = arr(input.actions).length ? arr(input.actions) : arr(input.markers);
  var price = num(pick(input, ['price', 'markPx', 'lastPrice']));
  var change24h = num(pick(input, ['change24hPct', 'change', 'changePct']));
  var volume24h = num(pick(input, ['volume24hUsd', 'volume24h', 'volume']));

  var evidence = [], risks = [], missing = [];
  var score = 0, availableWeight = 0;
  var TOTAL_WEIGHT = 35 + 25 + 15 + 10 + 10 + 5; /* 共识/资金流/动作/费率/OI+多空比/清算 */
  function addEvidence(key, label, text, contribution, weight) {
    contribution = Math.round(contribution * 10) / 10;
    score += contribution;
    availableWeight += weight;
    evidence.push({
      key: key, label: label, text: text,
      direction: contribution > 1 ? '偏多' : contribution < -1 ? '偏空' : '中性',
      contribution: contribution
    });
    return contribution;
  }

  /* 共识（权重 35，低样本减半） */
  var consContrib = null;
  if (consensusScore !== null) {
    var factor = cons.lowSample ? 0.5 : 1;
    var holders = num(cons.holders), longUsdPct = num(cons.longUsdPct);
    consContrib = addEvidence('consensus', '聪明钱共识',
      '共识分 ' + (consensusScore > 0 ? '+' : '') + Math.round(consensusScore) +
      (holders !== null ? '（' + holders + ' 个持仓地址' +
        (num(cons.longCount) !== null && num(cons.shortCount) !== null
          ? '，多 ' + cons.longCount + ' / 空 ' + cons.shortCount : '') + '）' : '') +
      (longUsdPct !== null ? '，多头金额占 ' + longUsdPct.toFixed(0) + '%' : '') +
      (cons.lowSample ? '，样本偏少已降权' : ''),
      clamp(consensusScore, -100, 100) / 100 * 35 * factor, 35 * factor);
    if (num(cons.divergenceIndex) !== null && num(cons.divergenceIndex) >= 60) {
      risks.push('聪明钱内部分歧指数 ' + Math.round(num(cons.divergenceIndex)) + '/100，人数与金额方向不一致');
    }
    if (num(cons.concentrationTop3Pct) !== null && num(cons.concentrationTop3Pct) >= 80 && holders !== null && holders >= 5) {
      risks.push('前3地址占持仓金额 ' + num(cons.concentrationTop3Pct).toFixed(0) + '%，共识被少数大户主导');
    }
  } else missing.push('聪明钱共识');

  /* 资金流（权重 25，tanh 饱和；有 24h 成交额时以其 2% 为饱和尺度） */
  var flowContrib = null;
  if (flowNet !== null) {
    var scale = volume24h && volume24h > 0 ? Math.max(volume24h * 0.02, 100000) : 2000000;
    flowContrib = addEvidence('fund_flow', '资金流',
      flowWindow + (flowNet >= 0 ? '净流入 ' : '净流出 ') + fmtUsd(Math.abs(flowNet)) +
      (num(flow.buySellRatio) !== null ? '，买卖比 ' + num(flow.buySellRatio).toFixed(2) : '') +
      (volume24h ? '（约为24h成交额的 ' + (Math.abs(flowNet) / volume24h * 100).toFixed(2) + '%）' : ''),
      Math.tanh(flowNet / scale) * 25, 25);
  } else missing.push('资金流净流入');

  /* 聪明钱动作方向流（权重 15；无资金流时升至 25 补位） */
  if (actions.length) {
    var built = buildMarkers(actions, { coin: coin === '该币' ? undefined : coin, maxMarkers: 10000 });
    var st = built.stats;
    var dirNet = st.directionalNetUsd + st.spotNetUsd;
    var dirTotal = st.openLongUsd + st.openShortUsd + st.buyUsd + st.sellUsd;
    if (dirTotal > 0) {
      var w = flowNet === null ? 25 : 15;
      addEvidence('smart_actions', '聪明钱动作',
        st.actionCount + ' 笔动作中开多 ' + fmtUsd(st.openLongUsd) + '、开空 ' + fmtUsd(st.openShortUsd) +
        (st.buyUsd || st.sellUsd ? '、现货买 ' + fmtUsd(st.buyUsd) + ' / 卖 ' + fmtUsd(st.sellUsd) : '') +
        '，方向净额 ' + fmtSignedUsd(dirNet),
        clamp(dirNet / dirTotal, -1, 1) * w, w);
    } else missing.push('聪明钱开仓方向流（样本内只有平仓/反手）');
  } else missing.push('聪明钱近期动作');

  /* 资金费率（权重 10，反向拥挤；扣 11% 年化基准） */
  var fundAnnual = fundingAnnualOf(input);
  if (fundAnnual !== null) {
    var dev = fundAnnual - FUNDING_BASELINE_ANNUAL_PCT;
    addEvidence('funding', '资金费率',
      '年化约 ' + fundAnnual.toFixed(1) + '%（基准约 ' + FUNDING_BASELINE_ANNUAL_PCT + '%，偏离 ' +
      fmtPct(dev, 1).replace('%', ' 个百分点') + '）' +
      (dev > 50 ? '，多头拥挤、持仓成本高' : dev < -50 ? '，空头拥挤、防轧空' : '，在基准附近'),
      -Math.tanh(dev / 60) * 10, 10);
    if (dev > 50) risks.push('资金费率年化 ' + fundAnnual.toFixed(0) + '%，多头付费沉重，追多性价比低');
    if (dev < -50) risks.push('资金费率年化 ' + fundAnnual.toFixed(0) + '%，空头过度拥挤，轧空风险高');
  } else missing.push('资金费率');

  /* 持仓量变化 × 价格方向 + 多空比（合计权重 10） */
  var oiChange = num(pick(input, ['openInterestChangePct', 'oiChangePct']));
  var lsRatio = num(pick(input, ['longShortRatio', 'longShortAccountRatio']));
  if (oiChange !== null && change24h !== null) {
    var oiContrib = Math.sign(change24h) * clamp(Math.abs(oiChange), 0, 10) *
      (Math.sign(oiChange) === Math.sign(change24h) ? 0.6 : -0.3);
    addEvidence('open_interest', '持仓量',
      '持仓量变化 ' + fmtPct(oiChange) + '，24h 价格 ' + fmtPct(change24h) +
      (Math.sign(oiChange) === Math.sign(change24h) && oiChange !== 0
        ? '，增仓与价格同向，趋势有新资金确认' : '，增减仓与价格背离，趋势确认不足'),
      oiContrib, 6);
  } else if (oiChange !== null) {
    missing.push('24h涨跌（无法判断持仓量方向含义）');
  }
  if (lsRatio !== null && lsRatio > 0) {
    addEvidence('long_short_ratio', '多空比',
      '多空比 ' + lsRatio.toFixed(2) + (lsRatio >= 1.5 ? '，多头账户明显占优' : lsRatio <= 0.67 ? '，空头账户明显占优' : '，多空接近均衡'),
      clamp((lsRatio - 1) / (lsRatio + 1), -1, 1) * 8, 4);
    if (lsRatio >= 2) risks.push('多空比 ' + lsRatio.toFixed(2) + '，散户多头过度集中');
    if (lsRatio <= 0.5) risks.push('多空比 ' + lsRatio.toFixed(2) + '，散户空头过度集中');
  }
  if (oiChange === null && lsRatio === null) missing.push('持仓量/多空比');

  /* 清算聚集（权重 5：下方多头聚集=下行加速风险，上方空头聚集=轧空燃料） */
  var liq = isObj(input.liquidation) ? input.liquidation : {};
  var cluster = nearestLiquidationCluster(liq, price, 0);
  if (cluster && Math.abs(cluster.distancePct) <= 10) {
    var below = cluster.distancePct < 0;
    var proximity = 1 - Math.abs(cluster.distancePct) / 10;
    addEvidence('liquidation', '清算聚集',
      (below ? '下方' : '上方') + Math.abs(cluster.distancePct).toFixed(2) + '% 处有' +
      (below ? '多头' : '空头') + '清算聚集 ' + fmtUsd(cluster.totalUsd) +
      (cluster.priceApprox ? '（约 $' + fmtPrice(cluster.priceApprox) + '）' : ''),
      (below ? -1 : 1) * proximity * 5, 5);
    if (Math.abs(cluster.distancePct) <= 3) {
      risks.push('价格距' + (below ? '多头' : '空头') + '清算密集区仅 ' +
        Math.abs(cluster.distancePct).toFixed(2) + '%，触及可能加速' + (below ? '下行' : '上行'));
    }
  }

  score = clamp(Math.round(score), -100, 100);
  /* 冲突判定：共识与资金流两个大权重项强反向 */
  var conflict = consContrib !== null && flowContrib !== null &&
    Math.abs(consContrib) >= 12 && Math.abs(flowContrib) >= 12 &&
    Math.sign(consContrib) !== Math.sign(flowContrib);
  var stance;
  if (!evidence.length) stance = '数据不足';
  else if (conflict && Math.abs(score) < 35) stance = '分歧';
  else if (score >= 18) stance = '偏多';
  else if (score <= -18) stance = '偏空';
  else stance = '中性';

  var coverage = clamp(availableWeight / TOTAL_WEIGHT, 0, 1);
  var agreement = evidence.length
    ? Math.abs(evidence.reduce(function (s, e) { return s + e.contribution; }, 0)) /
      Math.max(1, evidence.reduce(function (s, e) { return s + Math.abs(e.contribution); }, 0))
    : 0;
  var confidence = evidence.length ? Math.round(clamp(coverage * 70 + agreement * 30, 5, 95)) : 0;

  /* 一句话结论：立场+评分+最强的两条证据+首要风险，具体数字、少套话 */
  var conclusion;
  if (!evidence.length) {
    conclusion = coin + ' 资金面数据不足（缺' + missing.join('、') + '），暂不判断方向。';
  } else {
    var sortedEv = evidence.slice().sort(function (a, b) { return Math.abs(b.contribution) - Math.abs(a.contribution); });
    var head = coin + ' 资金面' + stance + '（评分 ' + (score > 0 ? '+' : '') + score +
      '，置信度 ' + confidence + '）';
    var body = sortedEv.slice(0, 2).map(function (e) { return e.text; }).join('；');
    conclusion = head + '：' + body +
      (conflict ? '；共识与资金流方向冲突，方向未确认' : '') +
      (risks.length ? '；注意' + risks[0] : '') + '。';
  }

  return {
    symbol: coin, coin: coin, conclusion: conclusion, stance: stance,
    score: score, confidence: confidence,
    evidence: evidence, risks: risks, missing: missing, conflict: conflict,
    coverage: Math.round(coverage * 100) / 100,
    generatedAt: Date.now(),
    note: '规则模型按共识35/资金流25/动作15/费率10/持仓与多空比10/清算5 加权，缺失项不计分；' + DISCLAIMER
  };
}

/* ---------------- 阶段1 聪明钱池报表视图 ----------------
 * 分级/扩池机制在 data-truth.js（S/A/B/C、目标300+、活跃过滤）；
 * 本层只做报表呈现：有效数/7天活跃/共识触发/覆盖率/数据年龄。
 * 无报表数据时标未知，不编造地址与盈亏。 */
function dataTruthRef() {
  if (global.CRDataTruth) return global.CRDataTruth;
  if (typeof require === 'function') {
    try { return require('./data-truth.js'); } catch (e) { return null; }
  }
  return null;
}
function escHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function buildPoolReportView(report) {
  if (!report || report.error || num(report.effective) === null) {
    var msg = (report && report.message) || '池报表数据未就绪';
    return { unknown: true, headline: '聪明钱池：未知（' + msg + '）',
      lines: ['无真实排行榜源时不编造种子地址盈亏，稍后自动重试'],
      html: '<div class="pool-report"><b>聪明钱池：未知</b>' +
        '<p class="muted small">' + escHtml(msg) +
        '。无真实源时不编造地址与盈亏。</p></div>' };
  }
  var DT = dataTruthRef();
  var triggers = Array.isArray(report.triggers) ? report.triggers : [];
  var trigText = triggers.length
    ? triggers.slice(0, 5).map(function (t) {
        return t.coin + (t.side === 'long' ? '多' : '空') + ' ' + t.holders +
          '户/' + fmtUsd(t.notionalUsd);
      }).join('；')
    : '暂无（同币同向≥5户才触发）';
  var badge = DT && report.meta ? DT.badgeHTML({
    source: report.source, updatedAt: report.updatedAt,
    ttlMs: 30 * 60000, coveragePct: report.poolCoveragePct }) : '';
  var lines = [
    '有效地址 ' + report.effective + ' 个（目标 ' + report.target +
      '，覆盖 ' + Math.round(num0(report.poolCoveragePct) * 100) + '%' +
      (report.shortfall ? '，差 ' + report.shortfall + ' 个如实标' : '，已达标') + '）',
    '分级 S/A/B/C = ' + report.grades.S + '/' + report.grades.A + '/' +
      report.grades.B + '/' + report.grades.C + '（C级观察不计有效）',
    '7天活跃 ' + report.active7d + ' 个（周成交量代理或成交记录，明示口径）',
    '共识触发 ' + triggers.length + ' 个：' + trigText
  ];
  if (report.scan) lines.push('真实(HL)扫描：样本 ' + report.scan.scannedAddresses +
    ' 地址，覆盖 ' + report.scan.coveredCoins + ' 个币' +
    (report.scan.stale ? '（缓存已过期，刷新中）' : '') +
    '；覆盖只HL一所样本');
  var html = '<div class="pool-report"><div class="pool-report-head">' +
    '<b>🧠 聪明钱池报表</b>' + badge + '</div>' +
    lines.map(function (l) {
      return '<p class="muted small">' + escHtml(l) + '</p>';
    }).join('') + '</div>';
  return { unknown: false, headline: report.headline || lines[0],
    lines: lines, html: html, triggerCount: triggers.length };
}

/* ---------------- 导出 ---------------- */
var api = {
  version: VERSION,
  ACTION_DEFS: ACTION_DEFS,
  FUNDING_BASELINE_ANNUAL_PCT: FUNDING_BASELINE_ANNUAL_PCT,
  /* 1 标记层 */
  normalizeAction: normalizeAction,
  buildMarkers: buildMarkers,
  markerDetail: markerDetail,
  /* 2 地址卡片/画像 */
  buildAddressCard: buildAddressCard,
  maxDrawdownOf: maxDrawdownOf,
  /* 3 关注提醒 */
  evaluateWatchAlerts: evaluateWatchAlerts,
  createWatchMonitor: createWatchMonitor,
  /* 4 预警引擎 */
  defaultAlertConfig: defaultAlertConfig,
  normalizeAlertConfig: normalizeAlertConfig,
  createAlertEngine: createAlertEngine,
  /* 5 资金解读 */
  interpretFunds: interpretFunds,
  /* 6 阶段1 池报表 */
  buildPoolReportView: buildPoolReportView,
  gradePool: function (rows, opts) {
    var DT = dataTruthRef();
    return DT ? DT.gradePool(rows, opts) : null;
  },
  consensusTriggers: function (events, opts) {
    var DT = dataTruthRef();
    return DT ? DT.consensusTriggers(events, opts) : [];
  },
  /* 工具 */
  fmtUsd: fmtUsd, fmtSignedUsd: fmtSignedUsd, fmtPrice: fmtPrice,
  shortAddress: shortAddress, DISCLAIMER: DISCLAIMER
};
global.SmartPro = api;
if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
