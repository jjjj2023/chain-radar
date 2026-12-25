/*
 * 链上雷达 v3.9 —— 聪明钱价值层 (js/smartvalue.js，原创实现)
 * 纯逻辑、零依赖、无 DOM、无网络；浏览器挂 window.SmartValue，Node 可 require 单测。
 *
 * 价值口径（结论先行 + 可行动信号 + 胜率证明 + 资金流 + 异动）：
 * - buildActivity：一句话结论（净方向 + 共识最强币 + 最大单笔，带金额/人数）、
 *   近24h 按 coin+direction 聚合的共识信号（评分/等级/均价/现价偏离/理由）、
 *   1h/4h/24h 净流入排行、逐币统计。
 * - gradeAddress：30天盈亏/ROI/胜率（样本<20 打折）/账户规模综合评级 S-D。
 * - detectAnomalies：大单新出现、共识翻转、强信号新出现；同 key 冷却防刷屏，
 *   cooldownState 传入传出、纯函数不改入参。
 * - conclusionForCoin：单币聪明钱结论 + 证据。
 *
 * 方向流口径与 smart.js 一致：只有 open_long/open_short 计方向流；
 * close_long/close_short 单独统计 closeUsd；flip_to_long/flip_to_short 不计方向流。
 * 总额/coinStats/biggest 按全部有效输入动作统计；signals 只聚合近24h开仓；
 * flows 按 1h/4h/24h 窗口统计。缺失数据不编造：未知字段为 null，结论明说数据不足。
 * 所有结论为规则/统计模型，界面应明示原理；非投资建议，不承诺收益。
 */
(function (global) {
'use strict';

var VERSION = '3.10';
var HOUR = 3600 * 1000;
var DAY = 24 * HOUR;
var FUTURE_TOLERANCE_MS = 5 * 60 * 1000; /* 时钟偏差容忍：略超 now 的动作仍算当前窗 */
var DEFAULT_BIG_USD = 500000;
var DEFAULT_COOLDOWN_MS = 30 * 60 * 1000;

/* ---------------- 基础工具 ---------------- */
function num(v) {
  if (v === null || v === undefined || v === '') return null;
  var n = Number(v);
  return isFinite(n) ? n : null;
}
function num0(v) { var n = num(v); return n === null ? 0 : n; }
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function arr(v) { return Array.isArray(v) ? v : []; }
function log10(x) { return Math.log(x) / Math.LN10; }
function round2(v) { return v === null ? null : Math.round(v * 100) / 100; }

function fmtUsd(v) {
  var n = num(v);
  if (n === null) return '--';
  var sign = n < 0 ? '-' : '', a = Math.abs(n);
  function tz(x, d) { return x.toFixed(d).replace(/\.?0+$/, ''); }
  if (a >= 1e8) return sign + '$' + tz(a / 1e8, 2) + '亿';
  if (a >= 1e4) return sign + '$' + tz(a / 1e4, 1) + '万';
  if (a >= 1000) return sign + '$' + String(Math.round(a)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  if (a >= 1) return sign + '$' + tz(a, 2);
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
  if (n === null || n <= 0) return '--';
  var a = Math.abs(n);
  if (a >= 1000) return '$' + String(Math.round(a)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  if (a >= 1) return '$' + n.toFixed(2).replace(/\.?0+$/, '');
  return '$' + n.toPrecision(3);
}
function fmtPct(v, signed) {
  var n = num(v);
  if (n === null) return '--';
  return (signed && n > 0 ? '+' : '') + n.toFixed(1) + '%';
}
function shortAddress(a) {
  if (!a) return '';
  var s = String(a);
  return s.length < 12 ? s : s.slice(0, 6) + '…' + s.slice(-4);
}
function normCoin(c) {
  if (c === null || c === undefined) return null;
  var s = String(c).trim().toUpperCase();
  if (!s) return null;
  s = s.replace(/[-_/](USDT|USDC|USD|PERP)$/, '');
  return s || null;
}
function normAddress(a) {
  if (a === null || a === undefined) return null;
  var s = String(a).trim();
  return s || null;
}
function normTime(v, now) {
  var n = num(v);
  if (n === null || n <= 0) return null;
  /* 秒级时间戳兼容：now 为毫秒量级而 time 为秒量级时换算 */
  if (now > 1e11 && n > 1e8 && n < 1e11) n = n * 1000;
  return n;
}
function normNow(v) {
  if (v instanceof Date) return v.getTime();
  var n = num(v);
  if (n !== null && n > 0) return n < 1e11 && n > 1e8 ? n * 1000 : n;
  if (typeof v === 'string') {
    var t = Date.parse(v);
    if (isFinite(t)) return t;
  }
  return Date.now();
}

/* ---------------- 动作归一化 ---------------- */
var KIND_ZH = {
  open_long: '开多', open_short: '开空',
  close_long: '平多', close_short: '平空',
  flip_to_long: '空转多', flip_to_short: '多转空'
};
var KIND_ALIAS = {
  'Open Long': 'open_long', 'Open Short': 'open_short',
  'Close Long': 'close_long', 'Close Short': 'close_short',
  'Long > Short': 'flip_to_short', 'Short > Long': 'flip_to_long',
  '开多': 'open_long', '开空': 'open_short',
  '平多': 'close_long', '平空': 'close_short',
  '空转多': 'flip_to_long', '多转空': 'flip_to_short'
};
function kindOf(a) {
  if (a.kind && KIND_ZH[a.kind]) return a.kind;
  if (a.kind && KIND_ALIAS[a.kind]) return KIND_ALIAS[a.kind];
  if (a.dir && KIND_ALIAS[a.dir]) return KIND_ALIAS[a.dir];
  if (a.dirZh && KIND_ALIAS[a.dirZh]) return KIND_ALIAS[a.dirZh];
  return null;
}
function isOpen(kind) { return kind === 'open_long' || kind === 'open_short'; }
function isClose(kind) { return kind === 'close_long' || kind === 'close_short'; }
function isFlip(kind) { return kind === 'flip_to_long' || kind === 'flip_to_short'; }

/* 有效动作：有币种、已知 kind、usd>0。time/price/address 可缺（为 null，不编造）。 */
function normalizeActions(actions, now) {
  var out = [];
  arr(actions).forEach(function (a) {
    if (!isObj(a)) return;
    var coin = normCoin(a.coin !== undefined ? a.coin : a.symbol);
    var kind = kindOf(a);
    var usd = num(a.usd !== undefined && a.usd !== null ? a.usd : a.sizeUsd);
    if (!coin || !kind || usd === null || usd === 0) return;
    var price = num(a.price !== undefined && a.price !== null ? a.price : a.px);
    out.push({
      raw: a,
      coin: coin,
      kind: kind,
      usd: Math.abs(usd),
      price: price !== null && price > 0 ? price : null,
      address: normAddress(a.address),
      time: normTime(a.time !== undefined && a.time !== null ? a.time : a.t, now)
    });
  });
  return out;
}
function leaderPnlMap(leaders) {
  var map = Object.create(null), count = 0;
  arr(leaders).forEach(function (l) {
    if (!isObj(l)) return;
    var addr = normAddress(l.address);
    if (!addr) return;
    var key = addr.toLowerCase();
    if (map[key] === undefined) { map[key] = num(l.pnlMonth); count++; }
  });
  return { map: map, count: count };
}
function priceMap(prices) {
  var map = Object.create(null);
  if (isObj(prices)) {
    Object.keys(prices).forEach(function (k) {
      var coin = normCoin(k), p = num(prices[k]);
      if (coin && p !== null && p > 0) map[coin] = p;
    });
  }
  return map;
}
function uniquePeople(list) {
  var seen = Object.create(null), n = 0;
  list.forEach(function (a) {
    if (!a.address) return;
    var k = a.address.toLowerCase();
    if (!seen[k]) { seen[k] = true; n++; }
  });
  return n;
}
function stanceOf(openLongUsd, openShortUsd) {
  var gross = openLongUsd + openShortUsd;
  if (gross <= 0) return '数据不足';
  if (Math.abs(openLongUsd - openShortUsd) / gross <= 0.2) return '分歧';
  return openLongUsd > openShortUsd ? '净开多' : '净开空';
}

/* ---------------- 信号评分 ----------------
 * 满分100 = 人数35 + 金额35(log) + 新鲜度15 + 地址质量15，再扣偏离惩罚。
 * 人数：35*people/(people+2)，1人11.7、3人21、5人25、8人28。
 * 金额：35*clamp((log10(usd)-3)/3.5)，$1千0、$1万10、$10万20、$100万30、$316万35。
 * 新鲜度：15*exp(-距最近动作小时/10)，刚发生15、4h约10、12h约4.5、24h约1.4。
 * 质量：15 * 参与地址中 leaders 近30天盈利(pnlMonth>0)占比（分母为全部参与人数，
 *       未上榜/未知不算盈利）；未提供 leaders 时按中性 7.5 并在理由注明未知。
 * 偏离惩罚：现价顺信号方向偏离均价 >8%（追高/追空）扣 12 起、最高30；
 *       逆方向偏离 >8%（信号已明显逆行）扣 6 起、最高15。
 * 单人信号封顶69（未形成共识不给“强”）；无人（地址缺失）封顶44。
 */
function scoreSignal(g, now, leadersInfo, price) {
  var people = g.people;
  var peopleScore = 35 * people / (people + 2);
  var usdScore = 35 * clamp((log10(Math.max(g.usd, 1)) - 3) / 3.5, 0, 1);
  var ageHours = g.lastTime === null ? 24 : Math.max(0, (now - g.lastTime) / HOUR);
  var freshScore = 15 * Math.exp(-ageHours / 10);

  var qualityScore, qualityNote;
  if (!leadersInfo.count) {
    qualityScore = 7.5;
    qualityNote = '地址质量未知（未提供盈利榜单）';
  } else {
    var positive = 0;
    g.addresses.forEach(function (addr) {
      var pnl = leadersInfo.map[addr.toLowerCase()];
      if (pnl !== undefined && pnl !== null && pnl > 0) positive++;
    });
    g.positivePeople = positive;
    qualityScore = people > 0 ? 15 * positive / people : 0;
    qualityNote = '其中' + positive + '/' + people + '人近30天盈利';
  }

  var deviationPct = (price !== null && g.avgEntry !== null)
    ? (price - g.avgEntry) / g.avgEntry * 100 : null;
  var chase = deviationPct === null ? null
    : (g.direction === 'long' ? deviationPct : -deviationPct);
  var penalty = 0, deviationNote;
  if (deviationPct === null) {
    deviationNote = g.avgEntry === null ? '均价未知，现价偏离无法计算'
      : '现价未知，偏离无法计算';
  } else if (chase > 8) {
    penalty = Math.min(30, 12 + (chase - 8) * 1.2);
    deviationNote = '现价较均价' + fmtPct(deviationPct, true) + '，已明显偏离，' +
      (g.direction === 'long' ? '追高风险' : '追空风险');
  } else if (chase < -8) {
    penalty = Math.min(15, 6 + (-chase - 8) * 0.6);
    deviationNote = '现价较均价' + fmtPct(deviationPct, true) + '，已逆信号方向明显偏离，信号可能失效';
  } else {
    deviationNote = '现价较均价' + fmtPct(deviationPct, true);
  }

  var raw = peopleScore + usdScore + freshScore + qualityScore - penalty;
  var cap = people <= 0 ? 44 : (people === 1 ? 69 : 100);
  var score = Math.round(clamp(Math.min(raw, cap), 0, 100));
  return {
    score: score,
    level: score >= 70 ? '强' : (score >= 45 ? '中' : '弱'),
    deviationPct: deviationPct === null ? null : round2(deviationPct),
    qualityNote: qualityNote,
    deviationNote: deviationNote,
    capped: raw > cap
  };
}

function buildSignals(acts, now, leadersInfo, prices) {
  var cutoff = now - DAY;
  var groups = Object.create(null), order = [];
  acts.forEach(function (a) {
    if (!isOpen(a.kind)) return;
    if (a.time === null || a.time < cutoff || a.time > now + FUTURE_TOLERANCE_MS) return;
    var direction = a.kind === 'open_long' ? 'long' : 'short';
    var key = a.coin + ':' + direction;
    var g = groups[key];
    if (!g) {
      g = groups[key] = {
        coin: a.coin, direction: direction, usd: 0, acts: [],
        addrUsd: Object.create(null), addrName: Object.create(null),
        weightedPrice: 0, pricedUsd: 0, firstTime: null, lastTime: null
      };
      order.push(g);
    }
    g.usd += a.usd;
    g.acts.push(a);
    if (a.address) {
      var k = a.address.toLowerCase();
      g.addrUsd[k] = (g.addrUsd[k] || 0) + a.usd;
      if (!g.addrName[k]) g.addrName[k] = a.address;
    }
    if (a.price !== null) { g.weightedPrice += a.price * a.usd; g.pricedUsd += a.usd; }
    if (g.firstTime === null || a.time < g.firstTime) g.firstTime = a.time;
    if (g.lastTime === null || a.time > g.lastTime) g.lastTime = a.time;
  });

  var signals = order.map(function (g) {
    var addrKeys = Object.keys(g.addrUsd).sort(function (x, y) {
      return g.addrUsd[y] - g.addrUsd[x];
    });
    g.addresses = addrKeys.map(function (k) { return g.addrName[k]; });
    g.people = g.addresses.length;
    g.avgEntry = g.pricedUsd > 0 ? g.weightedPrice / g.pricedUsd : null;
    var price = prices[g.coin] !== undefined ? prices[g.coin] : null;
    var scored = scoreSignal(g, now, leadersInfo, price);
    var dirWord = g.direction === 'long' ? '开多' : '开空';
    var reason = g.people + '人近24h共' + dirWord + ' ' + fmtUsd(g.usd) +
      '，均价 ' + fmtPrice(g.avgEntry) + '，' + scored.deviationNote +
      '；' + scored.qualityNote +
      (g.people === 1 ? '；仅1人，尚未形成共识' : '') +
      (g.people === 0 ? '；参与地址缺失，人数未知' : '') + '。';
    var sortedActs = g.acts.slice().sort(function (x, y) { return y.time - x.time; });
    return {
      id: g.coin + ':' + g.direction,
      coin: g.coin,
      direction: g.direction,
      level: scored.level,
      score: scored.score,
      people: g.people,
      usd: g.usd,
      avgEntry: g.avgEntry === null ? null : round2(g.avgEntry),
      price: price,
      deviationPct: scored.deviationPct,
      firstTime: g.firstTime,
      lastTime: g.lastTime,
      addresses: g.addresses,
      reason: reason,
      actions: sortedActs.map(function (a) { return a.raw; })
    };
  });
  signals.sort(function (x, y) {
    return y.score - x.score || y.usd - x.usd || y.people - x.people ||
      (x.coin < y.coin ? -1 : x.coin > y.coin ? 1 : 0);
  });
  return signals.slice(0, 12);
}

function buildFlows(acts, now) {
  var windows = [['1h', HOUR], ['4h', 4 * HOUR], ['24h', DAY]];
  var flows = {};
  windows.forEach(function (w) {
    var cutoff = now - w[1];
    var byCoin = Object.create(null);
    acts.forEach(function (a) {
      if (!isOpen(a.kind)) return;
      if (a.time === null || a.time < cutoff || a.time > now + FUTURE_TOLERANCE_MS) return;
      var f = byCoin[a.coin];
      if (!f) {
        f = byCoin[a.coin] = {
          coin: a.coin, netUsd: 0, openLongUsd: 0, openShortUsd: 0,
          addrSeen: Object.create(null), people: 0
        };
      }
      if (a.kind === 'open_long') { f.openLongUsd += a.usd; f.netUsd += a.usd; }
      else { f.openShortUsd += a.usd; f.netUsd -= a.usd; }
      if (a.address) {
        var k = a.address.toLowerCase();
        if (!f.addrSeen[k]) { f.addrSeen[k] = true; f.people++; }
      }
    });
    flows[w[0]] = Object.keys(byCoin).map(function (coin) {
      var f = byCoin[coin];
      return {
        coin: f.coin, netUsd: f.netUsd,
        openLongUsd: f.openLongUsd, openShortUsd: f.openShortUsd,
        people: f.people
      };
    }).sort(function (x, y) {
      return Math.abs(y.netUsd) - Math.abs(x.netUsd) ||
        (y.openLongUsd + y.openShortUsd) - (x.openLongUsd + x.openShortUsd) ||
        (x.coin < y.coin ? -1 : x.coin > y.coin ? 1 : 0);
    }).slice(0, 10);
  });
  return flows;
}

/* ---------------- 1. buildActivity ---------------- */
function buildActivity(input) {
  input = isObj(input) ? input : {};
  var now = normNow(input.now);
  var acts = normalizeActions(input.actions, now);
  var leadersInfo = leaderPnlMap(input.leaders);
  var prices = priceMap(input.prices);

  var openLongUsd = 0, openShortUsd = 0, closeUsd = 0, flipUsd = 0;
  var coinStats = {}, internal = Object.create(null);
  var biggestAct = null;
  var directionalActs = [];

  acts.forEach(function (a) {
    if (a.kind === 'open_long') { openLongUsd += a.usd; directionalActs.push(a); }
    else if (a.kind === 'open_short') { openShortUsd += a.usd; directionalActs.push(a); }
    else if (isClose(a.kind)) closeUsd += a.usd;
    else if (isFlip(a.kind)) flipUsd += a.usd;

    var st = coinStats[a.coin];
    if (!st) {
      st = coinStats[a.coin] = {
        coin: a.coin, netUsd: 0, openLongUsd: 0, openShortUsd: 0, closeUsd: 0,
        peopleLong: 0, peopleShort: 0, biggestUsd: 0, lastTime: null
      };
      internal[a.coin] = { longSeen: Object.create(null), shortSeen: Object.create(null) };
    }
    if (a.kind === 'open_long') { st.openLongUsd += a.usd; st.netUsd += a.usd; }
    else if (a.kind === 'open_short') { st.openShortUsd += a.usd; st.netUsd -= a.usd; }
    else if (isClose(a.kind)) st.closeUsd += a.usd;
    if (a.address && isOpen(a.kind)) {
      var seen = a.kind === 'open_long' ? internal[a.coin].longSeen : internal[a.coin].shortSeen;
      var k = a.address.toLowerCase();
      if (!seen[k]) {
        seen[k] = true;
        if (a.kind === 'open_long') st.peopleLong++; else st.peopleShort++;
      }
    }
    if (a.usd > st.biggestUsd) st.biggestUsd = a.usd;
    if (a.time !== null && (st.lastTime === null || a.time > st.lastTime)) st.lastTime = a.time;

    if (!biggestAct || a.usd > biggestAct.usd ||
        (a.usd === biggestAct.usd && (a.time || 0) > (biggestAct.time || 0))) {
      biggestAct = a;
    }
  });

  var netUsd = openLongUsd - openShortUsd;
  var stance = stanceOf(openLongUsd, openShortUsd);
  var signals = buildSignals(acts, now, leadersInfo, prices);
  var flows = buildFlows(acts, now);

  /* topCoin = 共识最强币：近24h信号分最高者；无信号时按 |净方向流| 最大者。 */
  var topCoin = null;
  if (signals.length) {
    topCoin = signals[0].coin;
  } else {
    var bestAbs = 0;
    Object.keys(coinStats).forEach(function (coin) {
      var st = coinStats[coin];
      if (Math.abs(st.netUsd) > bestAbs) { bestAbs = Math.abs(st.netUsd); topCoin = coin; }
    });
  }

  var biggest = biggestAct ? {
    coin: biggestAct.coin,
    kind: biggestAct.kind,
    dirZh: KIND_ZH[biggestAct.kind],
    usd: biggestAct.usd,
    price: biggestAct.price,
    address: biggestAct.address,
    time: biggestAct.time
  } : null;

  /* 样本覆盖（v3.10）：入参 sampleInfo（smart.js getSmartActivity 的分层样本
   * 说明）透传为 sample.coverage；activeAddresses 缺失时按近24h动作实算，
   * 不编造 requested/poolSize/strictCount（未知为 null）。 */
  var activeAddresses = uniquePeople(acts.filter(function (a) {
    return a.time !== null && a.time >= now - DAY &&
      a.time <= now + FUTURE_TOLERANCE_MS;
  }));
  var coverage = {
    requested: null, poolSize: null, strictCount: null,
    activeAddresses: activeAddresses, tier: null, tierCounts: null, tierNote: null
  };
  if (isObj(input.sampleInfo)) {
    Object.keys(input.sampleInfo).forEach(function (k) {
      coverage[k] = input.sampleInfo[k];
    });
    ['requested', 'poolSize', 'strictCount', 'activeAddresses'].forEach(function (k) {
      var n = num(coverage[k]);
      coverage[k] = n === null ? null : Math.max(0, Math.floor(n));
    });
    if (coverage.activeAddresses === null) coverage.activeAddresses = activeAddresses;
    if (typeof coverage.tierNote !== 'string' || !coverage.tierNote) {
      coverage.tierNote = null;
    }
    if (isObj(coverage.tierCounts)) {
      var tc = {};
      Object.keys(coverage.tierCounts).forEach(function (k) { tc[k] = coverage.tierCounts[k]; });
      coverage.tierCounts = tc;
    }
  }
  var sample = {
    addresses: uniquePeople(acts), actions: acts.length,
    activeAddresses: coverage.activeAddresses, coverage: coverage
  };
  var directionalPeople = uniquePeople(directionalActs);

  var conclusion;
  if (stance === '数据不足') {
    if (!acts.length) {
      conclusion = '聪明钱数据不足：暂无有效动作样本，无法判断净方向。';
    } else {
      conclusion = '聪明钱方向数据不足：暂无开多/开空动作，无法判断净方向' +
        '（样本' + sample.addresses + '人、' + sample.actions + '笔' +
        (closeUsd > 0 ? '，平仓 ' + fmtUsd(closeUsd) : '') +
        (flipUsd > 0 ? '，反手 ' + fmtUsd(flipUsd) : '') +
        '，平仓/反手不计方向流）。';
    }
  } else {
    var participants = directionalPeople > 0
      ? directionalPeople + '人参与'
      : directionalActs.length + '笔开仓（人数未知）';
    var head;
    if (stance === '分歧') {
      head = '聪明钱分歧：开多 ' + fmtUsd(openLongUsd) + ' vs 开空 ' +
        fmtUsd(openShortUsd) + '，净额 ' + fmtSignedUsd(netUsd) + '（' + participants + '）';
    } else {
      head = '聪明钱' + stance + ' ' + fmtUsd(Math.abs(netUsd)) +
        '（开多 ' + fmtUsd(openLongUsd) + '、开空 ' + fmtUsd(openShortUsd) +
        '，' + participants + '）';
    }
    var consensus;
    if (signals.length) {
      var s0 = signals[0];
      consensus = '共识最强 ' + s0.coin + ' ' + (s0.direction === 'long' ? '做多' : '做空') +
        '：' + s0.people + '人共' + (s0.direction === 'long' ? '开多' : '开空') + ' ' +
        fmtUsd(s0.usd) + '（' + s0.level + '信号' + s0.score + '分）';
    } else if (topCoin && coinStats[topCoin]) {
      var tst = coinStats[topCoin];
      consensus = '共识最强 ' + topCoin + ' 净' + (tst.netUsd >= 0 ? '开多' : '开空') + ' ' +
        fmtUsd(Math.abs(tst.netUsd)) + '（多' + tst.peopleLong + '人/空' + tst.peopleShort + '人）';
    }
    var biggestText = biggest
      ? '最大单笔 ' + biggest.coin + ' ' + biggest.dirZh + ' ' + fmtUsd(biggest.usd) +
        (biggest.price !== null ? ' @ ' + fmtPrice(biggest.price) : '')
      : null;
    var parts = [head];
    if (consensus) parts.push(consensus);
    if (biggestText) parts.push(biggestText);
    if (closeUsd > 0) parts.push('另有平仓 ' + fmtUsd(closeUsd) + '（不计方向流）');
    conclusion = parts.join('；') + '。';
  }

  /* 活跃样本偏小如实打折：近24h有动作地址 <5 个，或地址池≥20 且活跃占比
   * <20%。无动作/动作全无时间戳且未提供 sampleInfo 时不臆测活跃数。 */
  var hasTimedActs = acts.some(function (a) { return a.time !== null; });
  var activeN = coverage.activeAddresses;
  var smallSample = acts.length > 0 && activeN !== null &&
    (hasTimedActs || isObj(input.sampleInfo)) &&
    (activeN < 5 ||
      (coverage.poolSize !== null && coverage.poolSize >= 20 &&
        activeN < coverage.poolSize * 0.2));
  if (smallSample) {
    conclusion += '近24h仅' + activeN + '个地址有动作，样本偏小结论打折。';
  }

  return {
    version: VERSION,
    generatedAt: now,
    conclusion: conclusion,
    stance: stance,
    netUsd: netUsd,
    openLongUsd: openLongUsd,
    openShortUsd: openShortUsd,
    closeUsd: closeUsd,
    topCoin: topCoin,
    biggest: biggest,
    signals: signals,
    flows: flows,
    coinStats: coinStats,
    sample: sample,
    sampleInfo: coverage
  };
}

/* ---------------- 2. gradeAddress ----------------
 * 满分100 = 30天盈亏30 + ROI25 + 胜率25 + 账户规模20。
 * 盈亏：15±15*log 刻度（$1万约±5.2、$10万约±10、$100万±15）。
 * ROI：12.5+12.5*tanh(ROI%/40)（+25%约18.3、+50%约22、-50%约3）。
 * 胜率：35%→0、50%→9.4、60%→15.6、75%+→25；样本<20 向中性收缩打折，
 *       样本缺失按 0.7 系数打折，均在 reasons 注明。
 * 账户：log 刻度 $1千0、$1万5、$10万10、$100万15、$1000万20。
 * 缺失项按该项中性分计并注明；数据覆盖不足时封顶（覆盖<50% 最高39/D，
 * <75% 最高69/B，不全最高84/A，无 S），避免凭单项拿高评级。
 * 等级：S>=85、A>=70、B>=55、C>=40、D<40。
 */
function gradeAddress(leader) {
  leader = isObj(leader) ? leader : {};
  var pnlMonth = num(leader.pnlMonth !== undefined && leader.pnlMonth !== null
    ? leader.pnlMonth : (leader.monthPnl !== undefined ? leader.monthPnl : leader.pnl30d));
  var roiMonth = num(leader.roiMonth !== undefined && leader.roiMonth !== null
    ? leader.roiMonth : leader.monthRoi);
  var accountValue = num(leader.accountValue !== undefined && leader.accountValue !== null
    ? leader.accountValue : leader.equity);
  var winRaw = num(leader.winRate);
  var winRatePct = null;
  if (winRaw !== null && winRaw >= 0) {
    if (winRaw <= 1) winRatePct = winRaw * 100;
    else if (winRaw <= 100) winRatePct = winRaw;
  }
  var sampleRaw = num(leader.sample !== undefined && leader.sample !== null
    ? leader.sample : (leader.closedTrades !== undefined ? leader.closedTrades : leader.trades));
  var sample = sampleRaw === null ? null : Math.max(0, Math.floor(sampleRaw));
  var roiMonthPct = roiMonth === null ? null : roiMonth * 100;

  var reasons = [], availableWeight = 0;

  var pnlScore;
  if (pnlMonth === null) {
    pnlScore = 15;
    reasons.push('缺30天盈亏数据，该项按中性计');
  } else {
    availableWeight += 30;
    var t = clamp(log10(1 + Math.abs(pnlMonth) / 1000) / 3, 0, 1);
    pnlScore = 15 + (pnlMonth >= 0 ? 15 * t : -15 * t);
    reasons.push(pnlMonth >= 0
      ? '30天盈利 ' + fmtUsd(pnlMonth)
      : '30天亏损 ' + fmtUsd(Math.abs(pnlMonth)));
  }

  var roiScore;
  if (roiMonthPct === null) {
    roiScore = 12.5;
    reasons.push('缺30天ROI数据，该项按中性计');
  } else {
    availableWeight += 25;
    roiScore = 12.5 + 12.5 * Math.tanh(roiMonthPct / 40);
    reasons.push('30天ROI ' + fmtPct(roiMonthPct, true));
  }

  var winScore;
  if (winRatePct === null) {
    winScore = 12.5;
    reasons.push('缺胜率数据，该项按中性计');
  } else {
    availableWeight += 25;
    var rawWin = clamp((winRatePct - 35) / 40, 0, 1) * 25;
    if (sample === null) {
      winScore = 12.5 + (rawWin - 12.5) * 0.7;
      reasons.push('胜率' + fmtPct(winRatePct) + '，但样本数未知，已打折');
    } else if (sample < 20) {
      var factor = sample === 0 ? 0 : 0.4 + 0.6 * sample / 20;
      winScore = 12.5 + (rawWin - 12.5) * factor;
      reasons.push('胜率' + fmtPct(winRatePct) + '，但样本仅' + sample + '（<20），已打折');
    } else {
      winScore = rawWin;
      reasons.push('胜率' + fmtPct(winRatePct) + '（样本' + sample + '）');
    }
  }

  var accountScore;
  if (accountValue === null || accountValue <= 0) {
    accountScore = 10;
    reasons.push('缺账户规模数据，该项按中性计');
  } else {
    availableWeight += 20;
    accountScore = 20 * clamp((log10(accountValue) - 3) / 4, 0, 1);
    reasons.push('账户规模 ' + fmtUsd(accountValue));
  }

  var score = pnlScore + roiScore + winScore + accountScore;
  var coverage = availableWeight / 100;
  var cap = coverage < 0.5 ? 39 : (coverage < 0.75 ? 69 : (coverage < 1 ? 84 : 100));
  if (score > cap) {
    score = cap;
    reasons.push('数据不全（覆盖' + Math.round(coverage * 100) + '%），评级已封顶');
  }
  score = Math.round(clamp(score, 0, 100));
  var grade = score >= 85 ? 'S' : score >= 70 ? 'A' : score >= 55 ? 'B'
    : score >= 40 ? 'C' : 'D';

  return {
    score: score,
    grade: grade,
    reasons: reasons,
    pnlMonth: pnlMonth,
    roiMonthPct: round2(roiMonthPct),
    winRatePct: round2(winRatePct),
    sample: sample
  };
}

/* ---------------- 3. detectAnomalies ----------------
 * 规则：最大单笔 >= bigUsd 且新出现；共识翻转（topCoin 方向变化或
 * stance 净开多<->净开空，两者同时发生合并为一条）；强信号新出现
 * （含由中/弱升级为强）。prev 为空时只建基线不报警。
 * 冷却：同 key 在 cooldownMs（默认30分钟，opts 可调）内只报一次；
 * 被冷却抑制的不刷新时间戳。state 传入传出、不改入参；
 * 入参可为 {lastAlertAt:{key:ts}} 或裸 {key:ts}，出参统一前者。
 */
function topDirection(activity) {
  if (!isObj(activity) || !activity.topCoin) return null;
  var coin = normCoin(activity.topCoin);
  var sigs = arr(activity.signals);
  for (var i = 0; i < sigs.length; i++) {
    if (sigs[i] && normCoin(sigs[i].coin) === coin &&
        (sigs[i].direction === 'long' || sigs[i].direction === 'short')) {
      return sigs[i].direction;
    }
  }
  var st = isObj(activity.coinStats) ? activity.coinStats[coin] : null;
  if (st && num(st.netUsd)) return st.netUsd > 0 ? 'long' : 'short';
  return null;
}
function biggestKey(b) {
  if (!isObj(b)) return null;
  return [normCoin(b.coin) || '', b.kind || '', normAddress(b.address) || '',
    b.time === null || b.time === undefined ? ('usd:' + num0(b.usd)) : b.time].join('|');
}
function readCooldownState(state) {
  var map = {};
  if (isObj(state)) {
    var src = isObj(state.lastAlertAt) ? state.lastAlertAt : state;
    Object.keys(src).forEach(function (k) {
      var v = num(src[k]);
      if (v !== null) map[k] = v;
    });
  }
  return map;
}
function detectAnomalies(prevActivity, currActivity, opts) {
  opts = isObj(opts) ? opts : {};
  var bigUsd = num(opts.bigUsd);
  if (bigUsd === null || bigUsd <= 0) bigUsd = DEFAULT_BIG_USD;
  var cooldownMs = num(opts.cooldownMs);
  if (cooldownMs === null || cooldownMs < 0) cooldownMs = DEFAULT_COOLDOWN_MS;
  var now = opts.now !== undefined && opts.now !== null
    ? normNow(opts.now)
    : (isObj(currActivity) && num(currActivity.generatedAt) !== null
        ? num(currActivity.generatedAt) : Date.now());

  var lastAlertAt = readCooldownState(opts.cooldownState);
  /* 清理过期记录，防 state 无限增长 */
  var keepMs = Math.max(DAY, cooldownMs);
  Object.keys(lastAlertAt).forEach(function (k) {
    if (now - lastAlertAt[k] > keepMs) delete lastAlertAt[k];
  });

  var alerts = [];
  function emit(key, title, text, coin, level) {
    var last = lastAlertAt[key];
    if (last !== undefined && now - last < cooldownMs) return;
    lastAlertAt[key] = now;
    alerts.push({ key: key, title: title, text: text, coin: coin, level: level });
  }

  if (isObj(prevActivity) && isObj(currActivity)) {
    /* 共识翻转 */
    var prevDir = topDirection(prevActivity), currDir = topDirection(currActivity);
    var dirFlip = prevDir && currDir && prevDir !== currDir;
    var stanceFlip = (prevActivity.stance === '净开多' && currActivity.stance === '净开空') ||
      (prevActivity.stance === '净开空' && currActivity.stance === '净开多');
    if (dirFlip || stanceFlip) {
      var dirWord = function (d) { return d === 'long' ? '做多' : '做空'; };
      var flipTexts = [];
      if (dirFlip) {
        flipTexts.push(normCoin(prevActivity.topCoin) === normCoin(currActivity.topCoin)
          ? currActivity.topCoin + ' 共识由' + dirWord(prevDir) + '翻为' + dirWord(currDir)
          : '共识最强币由 ' + prevActivity.topCoin + ' ' + dirWord(prevDir) +
            ' 变为 ' + currActivity.topCoin + ' ' + dirWord(currDir));
      }
      if (stanceFlip) {
        flipTexts.push('聪明钱整体由' + prevActivity.stance + '翻为' + currActivity.stance +
          '（净额 ' + fmtSignedUsd(currActivity.netUsd) + '）');
      }
      emit('flip:' + (currDir || currActivity.stance),
        '聪明钱共识翻转',
        flipTexts.join('；') + '。',
        currActivity.topCoin || null,
        dirFlip && stanceFlip ? '紧急' : '重要');
    }

    /* 最大单笔大单新出现 */
    var b = currActivity.biggest;
    /* 新出现：身份变化，或同一笔金额修订后跨过 bigUsd 门槛 */
    if (isObj(b) && num0(b.usd) >= bigUsd &&
        (biggestKey(b) !== biggestKey(prevActivity.biggest) ||
         num0(isObj(prevActivity.biggest) ? prevActivity.biggest.usd : 0) < bigUsd)) {
      emit('big:' + biggestKey(b),
        '巨鲸大单：' + b.coin + ' ' + (b.dirZh || KIND_ZH[b.kind] || '成交') + ' ' + fmtUsd(b.usd),
        (b.address ? shortAddress(b.address) + ' ' : '') + b.coin + ' ' +
          (b.dirZh || KIND_ZH[b.kind] || '成交') + ' ' + fmtUsd(b.usd) +
          (num(b.price) !== null ? ' @ ' + fmtPrice(b.price) : '') +
          '，为当前样本最大单笔。',
        b.coin || null,
        num0(b.usd) >= bigUsd * 4 ? '紧急' : '重要');
    }

    /* 强信号新出现 */
    var prevStrong = Object.create(null);
    arr(prevActivity.signals).forEach(function (s) {
      if (s && s.level === '强' && s.id) prevStrong[s.id] = true;
    });
    arr(currActivity.signals).forEach(function (s) {
      if (!s || s.level !== '强' || !s.id || prevStrong[s.id]) return;
      emit('strong:' + s.id,
        '强共识信号：' + s.coin + ' ' + (s.direction === 'long' ? '做多' : '做空') +
          '（' + s.score + '分）',
        s.reason || (s.people + '人共' + (s.direction === 'long' ? '开多' : '开空') +
          ' ' + fmtUsd(s.usd) + '。'),
        s.coin || null,
        num0(s.score) >= 90 ? '紧急' : '重要');
    });
  }

  alerts.sort(function (x, y) {
    return (x.level === '紧急' ? 0 : 1) - (y.level === '紧急' ? 0 : 1);
  });
  return { alerts: alerts, state: { lastAlertAt: lastAlertAt } };
}

/* ---------------- 4. conclusionForCoin ---------------- */
function relativeTimeText(time, now) {
  if (time === null || now === null) return null;
  var diff = now - time;
  if (diff < 0) return '刚刚';
  var mins = Math.floor(diff / 60000);
  if (mins < 1) return '刚刚';
  if (mins < 60) return mins + '分钟前';
  var hours = Math.floor(mins / 60);
  if (hours < 24) return hours + '小时前';
  return Math.floor(hours / 24) + '天前';
}
function conclusionForCoin(activity, coinInput) {
  var coin = normCoin(coinInput);
  if (!coin) return '币种未指定，无法判断聪明钱方向。';
  var st = isObj(activity) && isObj(activity.coinStats) ? activity.coinStats[coin] : null;
  var sig = null;
  if (isObj(activity)) {
    arr(activity.signals).forEach(function (s) {
      if (s && normCoin(s.coin) === coin && (!sig || num0(s.score) > num0(sig.score))) sig = s;
    });
  }
  if (!st && !sig) {
    return coin + ' 聪明钱数据不足：暂无该币开仓/平仓样本，无法判断方向。';
  }

  var parts = [];
  if (st) {
    var gross = num0(st.openLongUsd) + num0(st.openShortUsd);
    if (gross <= 0) {
      parts.push(coin + ' 聪明钱暂无方向开仓' +
        (num0(st.closeUsd) > 0
          ? '（平仓 ' + fmtUsd(st.closeUsd) + '，不计方向流）' : '') +
        '，无法判断方向');
    } else if (Math.abs(num0(st.netUsd)) / gross <= 0.2) {
      parts.push(coin + ' 聪明钱分歧：开多 ' + fmtUsd(st.openLongUsd) + '（' +
        num0(st.peopleLong) + '人） vs 开空 ' + fmtUsd(st.openShortUsd) + '（' +
        num0(st.peopleShort) + '人），净额 ' + fmtSignedUsd(st.netUsd));
    } else {
      parts.push(coin + ' 聪明钱净' + (st.netUsd > 0 ? '开多' : '开空') + ' ' +
        fmtUsd(Math.abs(st.netUsd)) + '（开多 ' + fmtUsd(st.openLongUsd) + '、' +
        num0(st.peopleLong) + '人；开空 ' + fmtUsd(st.openShortUsd) + '、' +
        num0(st.peopleShort) + '人）');
    }
    if (gross > 0 && num0(st.closeUsd) > 0) {
      parts.push('另有平仓 ' + fmtUsd(st.closeUsd) + '（不计方向流）');
    }
    if (num0(st.biggestUsd) > 0) parts.push('最大单笔 ' + fmtUsd(st.biggestUsd));
    var rel = relativeTimeText(num(st.lastTime),
      isObj(activity) ? num(activity.generatedAt) : null);
    if (rel) parts.push('最近动作' + rel);
  }
  if (sig) {
    var sigText = '近24h最强信号' + (sig.direction === 'long' ? '做多' : '做空') +
      '（' + sig.level + '，' + sig.score + '分）：' + (sig.reason || '');
    if (st && num0(st.netUsd) !== 0 &&
        ((st.netUsd > 0 && sig.direction === 'short') ||
         (st.netUsd < 0 && sig.direction === 'long'))) {
      sigText += '该信号方向与样本净流不一致，需谨慎';
    }
    parts.push(sigText.replace(/。$/, ''));
  }
  return parts.join('；') + '。';
}

/* ---------------- 导出 ---------------- */
var api = {
  version: VERSION,
  buildActivity: buildActivity,
  gradeAddress: gradeAddress,
  detectAnomalies: detectAnomalies,
  conclusionForCoin: conclusionForCoin,
  fmtUsd: fmtUsd,
  fmtSignedUsd: fmtSignedUsd
};
global.SmartValue = api;
if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
