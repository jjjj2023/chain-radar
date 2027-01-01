/* 链上雷达 v3.32 —— 山寨只做空 · 80 分证据门槛 · 多币并行模拟（纯函数核心）
 * 硬规则：
 *  - 只做空山寨，排除 BTC/ETH/SOL 及稳定币/包装币；不做多、不含主流。
 *  - 80 分是证据门槛，不是 80% 胜率保证。>=80 且无否决才报告/提醒/模拟开仓；
 *    <80 只记影子不报。成绩单报样本/胜率/平均盈亏/扣成本期望/PF/回撤。
 *  - 禁止拉黑/连亏暂停美化胜率：本模块没有黑名单与连亏暂停逻辑，
 *    熔断只按组合亏损触发且如实计入成绩。默认模拟，真实默认关，
 *    本模块没有任何真实下单函数。
 *  - 数据陈旧/冲突/极端拥挤/低流动性/强趋势逼空 -> 默认弃权并写明原因。
 * 信号组合：现货-永续 CVD 背离（归一化 Delta + z-score）、OI×价格×资金费
 * 拥挤度、爆仓瀑布/衰竭、跨所资金费/基差、盘口失衡/价差过滤。
 * Node 可 require 做单测，无 DOM 时不报错。本文件不发网络请求（取数在 app.js）。
 */
(function (root) {
  'use strict';
  var VERSION = '3.63';
  var REPORT_THRESHOLD = 80;
  var EXCLUDED = {
    BTC: 1, ETH: 1, SOL: 1,
    USDT: 1, USDC: 1, DAI: 1, TUSD: 1, FDUSD: 1, USDD: 1, USDE: 1, PYUSD: 1,
    BUSD: 1, GUSD: 1, FRAX: 1, LUSD: 1, USD1: 1, USDG: 1, RLUSD: 1, EURC: 1,
    WBTC: 1, WETH: 1, WSOL: 1, STETH: 1, WSTETH: 1, CBETH: 1, RETH: 1,
    BETH: 1, WBETH: 1, EZETH: 1, WEETH: 1, JITOSOL: 1, MSOL: 1, BNSOL: 1,
    XAUT: 1, PAXG: 1, KBTC: 1
  };
  /* 真千倍币名单（与 data.js MEME_1000 一致）：只有这些才剥 K/1000 前缀，
     KAVA/KMNO 等正常 K 开头币绝不误剥（v3.32 修 v3.32 回归）。 */
  var MEME_1000 = { PEPE: 1, SHIB: 1, BONK: 1, FLOKI: 1, LUNC: 1, XEC: 1, SATS: 1, RATS: 1 };
  var HORIZONS = [
    { key: '1h', label: '1小时', ms: 3600e3 },
    { key: '4h', label: '4小时', ms: 4 * 3600e3 },
    { key: '24h', label: '24小时', ms: 24 * 3600e3 }
  ];

  function num(x) {
    if (x === null || x === undefined || x === '' || typeof x === 'boolean') return null;
    var n = Number(x); return isFinite(n) ? n : null;
  }
  function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)); }
  function baseSymbol(s) {
    var raw = String(s || '').toUpperCase().trim();
    if (EXCLUDED[raw]) return raw; /* USDT 本身不能被后缀剥成空 */
    var b = raw.replace(/[-_/]?(USDT|USDC|USD|PERP|SWAP)$/i, '');
    var m1000 = b.match(/^1000([A-Z]+)$/);
    if (m1000 && MEME_1000[m1000[1]]) b = m1000[1];
    else if (b[0] === 'K' && MEME_1000[b.slice(1)]) b = b.slice(1);
    return b || raw;
  }
  function isExcluded(s) { return !!EXCLUDED[baseSymbol(s)]; }
  function isAltShortable(s) { var b = baseSymbol(s); return !!b && !EXCLUDED[b]; }

  /* ── 基础统计 ── */
  function normalizedDelta(buyUsd, sellUsd) {
    var b = num(buyUsd), s = num(sellUsd);
    if (b == null || s == null || b + s <= 0) return null;
    return (b - s) / (b + s); /* -1..1 */
  }
  function mean(a) { return a.length ? a.reduce(function (x, y) { return x + y; }, 0) / a.length : null; }
  function stdev(a) {
    if (a.length < 2) return null;
    var m = mean(a);
    return Math.sqrt(a.reduce(function (x, y) { return x + (y - m) * (y - m); }, 0) / (a.length - 1));
  }
  function zScore(value, history) {
    var v = num(value), h = (history || []).map(num).filter(function (x) { return x != null; });
    if (v == null || h.length < 5) return null;
    var sd = stdev(h);
    if (!sd) return 0;
    return (v - mean(h)) / sd;
  }
  /* Binance K线数组或对象 -> 每根归一化 Delta 序列（takerBuyQuoteVolume/quoteVolume） */
  function deltaSeriesFromKlines(rows) {
    var out = [];
    (rows || []).forEach(function (k) {
      var buy, total, close, open, high, time;
      if (Array.isArray(k)) {
        time = num(k[0]); open = num(k[1]); high = num(k[2]); close = num(k[4]);
        total = num(k[7]); buy = num(k[10]);
      } else if (k) {
        time = num(k.time != null ? k.time : k.t); open = num(k.open != null ? k.open : k.o);
        high = num(k.high != null ? k.high : k.h); close = num(k.close != null ? k.close : k.c);
        total = num(k.quoteVolume != null ? k.quoteVolume : k.volumeUsd);
        buy = num(k.takerBuyQuoteVolume != null ? k.takerBuyQuoteVolume : k.takerBuyUsd);
      }
      if (buy == null || total == null || total <= 0) return;
      out.push({ time: time, open: open, high: high, close: close,
        buyUsd: buy, sellUsd: total - buy, totalUsd: total,
        deltaNorm: normalizedDelta(buy, total - buy) });
    });
    return out;
  }
  /* 逐笔成交（side buy/sell 为主动方向）-> 归一化 Delta */
  function deltaFromTrades(rows) {
    var buy = 0, sell = 0, n = 0;
    (rows || []).forEach(function (t) {
      var usd = num(t && (t.usd != null ? t.usd : t.sizeUsd));
      if (usd == null && t) {
        var px = num(t.price != null ? t.price : t.px), sz = num(t.sz != null ? t.sz : t.qty);
        if (px != null && sz != null) usd = px * sz;
      }
      if (usd == null) return;
      var side = String((t && t.side) || '').toLowerCase();
      if (side === 'buy' || side === 'b') { buy += usd; n++; }
      else if (side === 'sell' || side === 's' || side === 'a') { sell += usd; n++; }
    });
    if (!n || buy + sell <= 0) return null;
    return { buyUsd: buy, sellUsd: sell, totalUsd: buy + sell, trades: n,
      deltaNorm: normalizedDelta(buy, sell) };
  }
  /* 近 windowBars 根 vs 此前历史：当前归一化 Delta、z-score、价格变化 */
  function windowDelta(series, windowBars) {
    var s = series || [], w = windowBars || 12;
    if (s.length < w + 5) return null;
    var recent = s.slice(-w), hist = s.slice(0, -w);
    var buy = 0, sell = 0;
    recent.forEach(function (b) { buy += b.buyUsd || 0; sell += b.sellUsd || 0; });
    var cur = normalizedDelta(buy, sell);
    var histNorm = hist.map(function (b) { return b.deltaNorm; });
    var first = recent[0], last = recent[recent.length - 1];
    var priorHigh = null;
    hist.slice(-48).forEach(function (b) {
      if (b.high != null && (priorHigh == null || b.high > priorHigh)) priorHigh = b.high;
    });
    return {
      deltaNorm: cur, z: zScore(cur, histNorm),
      buyUsd: buy, sellUsd: sell, totalUsd: buy + sell,
      changePct: first.open && last.close ? (last.close - first.open) / first.open * 100 : null,
      lastClose: last.close, priorHigh: priorHigh,
      breakout: priorHigh != null && last.close != null ? last.close > priorHigh * 1.002 : null
    };
  }
  /* 盘口：失衡（>0 买盘厚）与价差 bps */
  function bookStats(bids, asks) {
    function sideUsd(arr) {
      var sum = 0, best = null;
      (arr || []).forEach(function (l) {
        var px = Array.isArray(l) ? num(l[0]) : num(l && (l.price != null ? l.price : l.px));
        var qty = Array.isArray(l) ? num(l[1]) : num(l && (l.qty != null ? l.qty : l.sz));
        if (px == null || qty == null) return;
        sum += px * qty;
        if (best == null) best = px;
      });
      return { usd: sum, best: best };
    }
    var b = sideUsd(bids), a = sideUsd(asks);
    if (!b.best || !a.best || b.usd + a.usd <= 0) return null;
    var mid = (b.best + a.best) / 2;
    return { bidUsd: b.usd, askUsd: a.usd,
      imbalance: (b.usd - a.usd) / (b.usd + a.usd),
      spreadBps: mid > 0 ? (a.best - b.best) / mid * 10000 : null, mid: mid };
  }
  /* 爆仓衰竭：多头爆仓瀑布后衰减（近30m 明显小于此前30m 且总量够大）-> 0..1。
     无爆仓数据返回 null（未知，不编造）。rows: {time, side:'long'|'short', sizeUsd} */
  function liquidationExhaustion(rows, now, minUsd) {
    if (!rows || !rows.length) return null;
    now = num(now) || Date.now();
    var recent = 0, prior = 0, seen = 0;
    rows.forEach(function (r) {
      var t = num(r && r.time), usd = num(r && (r.sizeUsd != null ? r.sizeUsd : r.usd));
      if (t == null || usd == null || String(r.side).toLowerCase() !== 'long') return;
      if (t < 1e12) t *= 1000;
      seen++;
      if (now - t <= 30 * 60e3) recent += usd;
      else if (now - t <= 60 * 60e3) prior += usd;
    });
    if (!seen) return null;
    var total = recent + prior, floor = num(minUsd) || 200000;
    if (total < floor || prior <= 0) return { score: 0, recentUsd: recent, priorUsd: prior };
    var fade = clamp(1 - recent / prior, 0, 1);
    var size = clamp(total / (floor * 5), 0, 1);
    return { score: fade * (0.4 + 0.6 * size), recentUsd: recent, priorUsd: prior };
  }

  /* ── 证据评分（满分 100）──
   * input 字段（缺失=null，该项 0 分并降低覆盖率）：
   * symbol, price, change1hPct, change4hPct, change24hPct,
   * spotDeltaNorm, perpDeltaNorm, spotDeltaZ, perpDeltaZ, spotFollowRatio(0..1),
   * breakout(bool), oiChange1hPct, oiChange4hPct, oiUsd, volume24hUsd,
   * fundingPct8h, fundingSpreadPct8h(跨所最大差), basisPct(永续-现货溢价%),
   * liqExhaustion(0..1), bookImbalance(-1..1), spreadBps,
   * dataAgeMs, sourceConflict(bool), source
   */
  function scoreShort(input) {
    input = input || {};
    var sym = baseSymbol(input.symbol);
    var vetoes = [], reasons = [], missing = [];
    var comp = {};
    function add(key, label, max, pts, why, knownFrac) {
      /* knownFrac：该项子输入齐全程度 0..1，覆盖率按比例计，
         不再因只有资金费/价差一项就把整项算满覆盖（v3.32）。 */
      var frac = pts == null ? 0 : (knownFrac == null ? 1 : clamp(knownFrac, 0, 1));
      comp[key] = { label: label, max: max, points: pts == null ? 0 : Math.round(pts * 10) / 10,
        known: pts != null, knownFrac: frac, why: why || '' };
      if (pts == null) missing.push(label);
      else if (pts >= max * 0.5 && why) reasons.push(why);
    }
    if (!sym) vetoes.push('币种未知');
    else if (EXCLUDED[sym]) vetoes.push(sym + ' 是主流/稳定/包装币，本版只做空山寨，已排除');

    /* 1) 现货-永续 CVD 背离 25：永续主动买远强于现货 = 杠杆推涨现货不跟 */
    var sd = num(input.spotDeltaNorm), pd = num(input.perpDeltaNorm);
    var sz = num(input.spotDeltaZ), pz = num(input.perpDeltaZ);
    if (sd == null || pd == null) add('cvd', '现货-永续CVD背离', 25, null, '');
    else {
      var gap = pd - sd; /* >0 永续更买 */
      var gapPts = clamp(gap / 0.5, 0, 1) * 15;
      var zGap = (pz != null && sz != null) ? pz - sz : null;
      var zPts = zGap == null ? clamp(gap / 0.5, 0, 1) * 5 : clamp(zGap / 3, 0, 1) * 10;
      add('cvd', '现货-永续CVD背离', 25, gapPts + zPts,
        '永续主动买强于现货（归一化Delta 永续' + pd.toFixed(2) + ' vs 现货' + sd.toFixed(2) +
        (zGap != null ? '，z差' + zGap.toFixed(1) : '') + '），杠杆推涨现货不跟',
        zGap == null ? 0.75 : 1);
    }
    /* 2) OI×价格×资金费拥挤 25 */
    var oi1 = num(input.oiChange1hPct), oi4 = num(input.oiChange4hPct);
    var fund = num(input.fundingPct8h), ch1 = num(input.change1hPct), ch4 = num(input.change4hPct);
    if (oi1 == null && oi4 == null && fund == null) add('crowding', 'OI×价格×资金费拥挤', 25, null, '');
    else {
      var oiChg = oi1 != null ? oi1 : (oi4 != null ? oi4 / 2 : null);
      var oiPts = oiChg == null ? 0 : clamp(oiChg / 15, 0, 1) * 12;
      var fundPts = fund == null ? 0 : clamp((fund - 0.01) / 0.09, 0, 1) * 8;
      var pxPts = (ch4 != null && oiChg != null && ch4 > 0 && oiChg > 0)
        ? clamp(Math.min(ch4 / 15, oiChg / 15), 0, 1) * 5 : 0;
      add('crowding', 'OI×价格×资金费拥挤', 25, oiPts + fundPts + pxPts,
        'OI' + (oiChg == null ? '未知' : (oiChg >= 0 ? '+' : '') + oiChg.toFixed(1) + '%') +
        '、资金费' + (fund == null ? '未知' : fund.toFixed(4) + '%/8h') + '，多头拥挤',
        (oiChg != null ? 0.6 : 0) + (fund != null ? 0.4 : 0));
    }
    /* 3) 爆仓衰竭 15 */
    var liq = num(input.liqExhaustion);
    if (liq == null) add('liquidation', '爆仓瀑布/衰竭', 15, null, '');
    else add('liquidation', '爆仓瀑布/衰竭', 15, clamp(liq, 0, 1) * 15,
      '多头爆仓瀑布后衰竭（衰竭度' + clamp(liq, 0, 1).toFixed(2) + '）');
    /* 4) 跨所资金费/基差 15 */
    var fspread = num(input.fundingSpreadPct8h), basis = num(input.basisPct);
    if (fspread == null && basis == null) add('cross', '跨所资金费/基差', 15, null, '');
    else {
      var fsPts = fspread == null ? 0 : clamp(fspread / 0.08, 0, 1) * 8;
      var bsPts = basis == null ? 0 : clamp(basis / 0.4, 0, 1) * 7;
      add('cross', '跨所资金费/基差', 15, fsPts + bsPts,
        '跨所费率差' + (fspread == null ? '未知' : fspread.toFixed(4) + '%') +
        '、永续溢价' + (basis == null ? '未知' : basis.toFixed(2) + '%'),
        (fspread != null ? 0.5 : 0) + (basis != null ? 0.5 : 0));
    }
    /* 5) 盘口失衡/价差 10：卖盘厚加分，价差宽过滤（否决见下） */
    var imb = num(input.bookImbalance), spread = num(input.spreadBps);
    if (imb == null && spread == null) add('book', '盘口失衡/价差', 10, null, '');
    else {
      var imbPts = imb == null ? 0 : clamp(-imb / 0.4, 0, 1) * 6;
      var spPts = spread == null ? 0 : (spread <= 5 ? 4 : spread <= 10 ? 3 : spread <= 20 ? 1.5 : 0);
      add('book', '盘口失衡/价差', 10, imbPts + spPts,
        '盘口失衡' + (imb == null ? '未知' : imb.toFixed(2)) +
        '（负=卖盘厚）、价差' + (spread == null ? '未知' : spread.toFixed(1) + 'bps'),
        (imb != null ? 0.6 : 0) + (spread != null ? 0.4 : 0));
    }
    /* 6) 涨幅透支 + 现货不跟 10 */
    var follow = num(input.spotFollowRatio);
    if (ch4 == null && ch1 == null && follow == null) add('extension', '涨幅透支/现货不跟', 10, null, '');
    else {
      var ext = Math.max(ch4 == null ? 0 : ch4, (ch1 == null ? 0 : ch1) * 2);
      var extPts = clamp(ext / 25, 0, 1) * 6;
      var folPts = follow == null ? 0 : clamp((0.7 - follow) / 0.7, 0, 1) * 4;
      add('extension', '涨幅透支/现货不跟', 10, extPts + folPts,
        '涨幅透支（4h ' + (ch4 == null ? '未知' : ch4.toFixed(1) + '%') + '）、现货跟随度' +
        (follow == null ? '未知' : follow.toFixed(2)),
        ((ch4 != null || ch1 != null) ? 0.6 : 0) + (follow != null ? 0.4 : 0));
    }

    /* 否决 / 弃权 */
    var age = num(input.dataAgeMs);
    if (age != null && age > 120000) vetoes.push('数据陈旧（' + Math.round(age / 1000) + '秒未更新），弃权');
    if (input.sourceConflict) vetoes.push('多源数据冲突，弃权');
    var vol = num(input.volume24hUsd), oiUsd = num(input.oiUsd);
    if (vol != null && vol < 1000000) vetoes.push('流动性低（24h量<$100万），弃权');
    if (oiUsd != null && oiUsd < 500000) vetoes.push('OI太小（<$50万），弃权');
    if (spread != null && spread > 25) vetoes.push('盘口价差过宽（' + spread.toFixed(1) + 'bps），弃权');
    if (fund != null && fund >= 0.30) vetoes.push('资金费极端拥挤（' + fund.toFixed(3) + '%/8h），逼空风险高，弃权');
    if (oi1 != null && oi1 >= 40) vetoes.push('OI 1h冲高' + oi1.toFixed(0) + '%极端拥挤，弃权');
    if (input.breakout && follow != null && follow >= 0.6 && (fund == null || fund < 0.03)) {
      vetoes.push('强趋势逼空风险：价格突破+现货跟随+费率不拥挤，弃权');
    }
    if (ch1 != null && ch1 <= -10) vetoes.push('1h已跌' + Math.abs(ch1).toFixed(1) + '%，追空位置差，弃权');
    if (num(input.price) == null || num(input.price) <= 0) vetoes.push('无有效价格，弃权');

    var totalMax = 100, knownMax = 0, score = 0;
    Object.keys(comp).forEach(function (k) {
      score += comp[k].points;
      knownMax += comp[k].max * (comp[k].knownFrac == null ? (comp[k].known ? 1 : 0) : comp[k].knownFrac);
    });
    score = Math.round(score * 10) / 10;
    var coverage = knownMax / totalMax;
    var coreKnown = comp.cvd.known && (oi1 != null || oi4 != null); /* 只有资金费不算OI核心证据 */
    if (!coreKnown) vetoes.push('核心证据缺失（CVD背离/OI拥挤至少一项无数据），只记影子');
    if (coverage < 0.75) vetoes.push('证据覆盖率' + Math.round(coverage * 100) + '%<75%，只记影子');
    var reportable = score >= REPORT_THRESHOLD && vetoes.length === 0;
    return {
      version: VERSION, symbol: sym, direction: 'short', directionZh: '做空',
      price: num(input.price), score: score, threshold: REPORT_THRESHOLD,
      reportable: reportable, shadow: !reportable,
      components: comp, reasons: reasons, vetoes: vetoes, missing: missing,
      coverage: Math.round(coverage * 100) / 100,
      fundingPct8h: fund, source: input.source || '',
      note: '80分是证据门槛，不是80%胜率保证；成绩以模拟样本扣成本期望为准。'
    };
  }

  /* 候选池：自选山寨优先 + 异动 topN（排除主流/稳定/包装），手机限流聚合 */
  function selectCandidates(rows, watchlist, topN) {
    var limit = topN || 12;
    var watch = {};
    (watchlist || []).forEach(function (s) { watch[baseSymbol(s)] = 1; });
    var seen = {}, pool = [];
    (rows || []).forEach(function (r) {
      var sym = baseSymbol(r && r.symbol);
      if (!sym || EXCLUDED[sym] || seen[sym]) return;
      var price = num(r.price);
      if (price == null || price <= 0) return;
      seen[sym] = 1;
      var chg = num(r.change24hPct != null ? r.change24hPct : r.change);
      var vol = num(r.volume24hUsd != null ? r.volume24hUsd : r.volume);
      var fund = num(r.fundingPct8h);
      var anomaly = Math.abs(chg || 0) * 2 + Math.log10(Math.max(vol || 1, 1)) +
        Math.abs(fund || 0) * 100 + (watch[sym] ? 1000 : 0);
      pool.push({ symbol: sym, price: price, change24hPct: chg, volume24hUsd: vol,
        fundingPct8h: fund, oiUsd: num(r.oiUsd != null ? r.oiUsd : r.openInterestUsd),
        watched: !!watch[sym], anomaly: anomaly, source: r.source || '' });
    });
    pool.sort(function (a, b) { return b.anomaly - a.anomaly; });
    return pool.slice(0, limit);
  }
  /* 1 字母模糊搜索（子序列匹配） */
  function fuzzySearch(symbols, query) {
    var q = String(query || '').trim().toUpperCase();
    if (!q) return (symbols || []).slice();
    return (symbols || []).filter(function (s) {
      var t = String(s).toUpperCase(), i = 0;
      for (var j = 0; j < t.length && i < q.length; j++) if (t[j] === q[i]) i++;
      return i === q.length;
    }).sort(function (a, b) {
      var ai = String(a).toUpperCase().indexOf(q), bi = String(b).toUpperCase().indexOf(q);
      if (ai < 0) ai = 99; if (bi < 0) bi = 99;
      return ai - bi || String(a).length - String(b).length;
    });
  }

  /* ── 哈希链账本（优先复用 decision-core，缺失时自带 FNV 链兜底） ── */
  function ledgerCore() {
    if (root && root.CRDecisionCore) return root.CRDecisionCore;
    if (typeof require === 'function') { try { return require('./decision-core.js'); } catch (e) {} }
    return null;
  }
  function fnv(str) {
    var h1 = 0x811c9dc5, h2 = 0x01000193;
    for (var i = 0; i < str.length; i++) {
      h1 = Math.imul(h1 ^ str.charCodeAt(i), 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ (str.charCodeAt(i) + i), 0x85ebca6b) >>> 0;
    }
    return ('0000000' + h1.toString(16)).slice(-8) + ('0000000' + h2.toString(16)).slice(-8);
  }
  function createFallbackLedger(existing) {
    var store = Array.isArray(existing) ? existing.slice() : [];
    function hashOf(e) {
      return fnv(JSON.stringify([e.seq, e.type, e.at, e.payload, e.prev]));
    }
    return {
      append: function (type, payload, at) {
        var prev = store.length ? store[store.length - 1].hash : 'GENESIS';
        var e = { seq: store.length + 1, type: type, at: at || Date.now(),
          payload: JSON.parse(JSON.stringify(payload || {})), prev: prev };
        e.hash = hashOf(e); store.push(e); return e;
      },
      entries: function () { return store.slice(); },
      head: function () { return store.length ? store[store.length - 1].hash : 'GENESIS'; },
      verify: function () {
        var prev = 'GENESIS';
        for (var i = 0; i < store.length; i++) {
          if (store[i].prev !== prev || store[i].hash !== hashOf(store[i])) {
            return { ok: false, at: store[i].seq };
          }
          prev = store[i].hash;
        }
        return { ok: true, count: store.length, head: prev };
      },
      toJSON: function () { return JSON.stringify(store); }
    };
  }
  function makeLedger(existingJson) {
    var dc = ledgerCore();
    if (dc) {
      try { return existingJson ? dc.ledgerFromJSON(existingJson) : dc.createLedger(); }
      catch (e) { /* 校验失败不覆盖：抛给调用方明示 */ throw e; }
    }
    return createFallbackLedger(existingJson ? JSON.parse(existingJson) : null);
  }

  /* ── 多币并行模拟 ──
   * 默认模拟开、真实关（无真实下单路径）。>=80 才排队开仓，入场用下一根
   * 1m 开盘（调用方传入 nextOpen）或 60s VWAP（无量时 TWAP 并标注），
   * 扣手续费+滑点+资金费。仓位上限/单币风险/组合熔断/一键全停齐全。
   * 无拉黑、无连亏暂停；同币 4h 内不重复记录同一信号（去重，非拉黑）。 */
  var DEFAULT_CFG = {
    enabled: true, realEnabled: false,
    equityUsd: 1000, maxPositions: 5, marginPerCoinUsd: 50, leverage: 2,
    stopPct: 3, takeProfitPct: 6, maxHoldMs: 24 * 3600e3,
    feePct: 0.05, slippagePct: 0.05,
    dailyLossLimitUsd: 50, maxDrawdownPct: 10, dedupeMs: 4 * 3600e3
  };
  function createMultiSim(cfg, saved) {
    cfg = Object.assign({}, DEFAULT_CFG, cfg || {});
    cfg.realEnabled = false; /* 硬规则：真实默认关且本模块不开真实单 */
    var ledger = makeLedger(saved && saved.ledgerJson);
    var positions = (saved && saved.positions) || {};   /* sym -> pos */
    var pending = (saved && saved.pending) || {};       /* sym -> pending entry */
    var closed = (saved && saved.closed) || [];
    var signals = (saved && saved.signals) || [];       /* 已记录信号（含影子） */
    var equityCurve = (saved && saved.equityCurve) || [{ at: Date.now(), equity: cfg.equityUsd }];
    var halted = !!(saved && saved.halted);
    var haltReason = (saved && saved.haltReason) || '';
    var samples = {}; /* sym -> [{at, price, vol}] 60s VWAP 用，1s 聚合 */
    var lastPrices = {};

    function realizedPnl() {
      return closed.reduce(function (s, t) { return s + (num(t.pnlUsd) || 0); }, 0);
    }
    function unrealizedPnl() {
      var s = 0;
      Object.keys(positions).forEach(function (sym) {
        var p = positions[sym], px = lastPrices[sym];
        if (px == null) return;
        s += (p.entryPrice - px) / p.entryPrice * p.notionalUsd;
      });
      return s;
    }
    function equity() { return cfg.equityUsd + realizedPnl() + unrealizedPnl(); }
    function peakEquity() {
      return equityCurve.reduce(function (m, e) { return Math.max(m, e.equity); }, cfg.equityUsd);
    }
    function pushEquity(at) {
      equityCurve.push({ at: at || Date.now(), equity: Math.round(equity() * 100) / 100 });
      if (equityCurve.length > 2000) equityCurve = equityCurve.slice(-2000);
    }
    function dayPnl(now) {
      var d = new Date(now); d.setHours(0, 0, 0, 0);
      var start = d.getTime();
      return closed.filter(function (t) { return t.closedAt >= start; })
        .reduce(function (s, t) { return s + (num(t.pnlUsd) || 0); }, 0) + unrealizedPnl();
    }
    function checkBreaker(now) {
      if (halted) return haltReason;
      var dd = peakEquity() > 0 ? (peakEquity() - equity()) / peakEquity() * 100 : 0;
      if (dayPnl(now) <= -cfg.dailyLossLimitUsd) {
        halted = true; haltReason = '组合熔断：当日模拟亏损达 $' + cfg.dailyLossLimitUsd + '，停止新开仓（已平仓全计入成绩）';
      } else if (dd >= cfg.maxDrawdownPct) {
        halted = true; haltReason = '组合熔断：模拟回撤达 ' + dd.toFixed(1) + '%，停止新开仓（已平仓全计入成绩）';
      }
      if (halted) ledger.append('BREAKER', { reason: haltReason, equity: equity() }, now);
      return halted ? haltReason : '';
    }
    /* 记录一轮扫描结果：>=80 报告并排队模拟；<80 只记影子不报。
       返回 {reported:[], shadow:[], queued:[], skipped:[]} */
    function ingest(results, now) {
      now = num(now) || Date.now();
      var out = { reported: [], shadow: [], queued: [], skipped: [] };
      checkBreaker(now);
      (results || []).forEach(function (r) {
        if (!r || !r.symbol) return;
        /* v3.32 去重修复：影子记录不得吞掉随后真达标的信号——
           旧版首轮扫描把候选全记影子后，4h 内即使冲到 80 分也被
           当重复跳过，永远报不出来。现：影子只挡影子、报告只挡
           报告；影子后达标照常报告/排队模拟。 */
        var dupAny = signals.some(function (s) {
          return s.symbol === r.symbol && now - s.at < cfg.dedupeMs;
        });
        var dupReported = signals.some(function (s) {
          return s.symbol === r.symbol && s.reportable && now - s.at < cfg.dedupeMs;
        });
        if (r.reportable ? dupReported : dupAny) {
          out.skipped.push({ symbol: r.symbol, reason: '4h内已记录（去重，非拉黑）' }); return;
        }
        var rec = { symbol: r.symbol, at: now, score: r.score, price: r.price,
          reportable: !!r.reportable, reasons: r.reasons || [], vetoes: r.vetoes || [],
          fundingPct8h: r.fundingPct8h, verdicts: {} };
        signals.push(rec);
        ledger.append(r.reportable ? 'SIGNAL80' : 'SHADOW', {
          symbol: r.symbol, score: r.score, price: r.price, direction: 'short',
          reasons: rec.reasons, vetoes: rec.vetoes, coverage: r.coverage,
          note: '80分是证据门槛，不是80%胜率保证'
        }, now);
        if (!r.reportable) { out.shadow.push(rec); return; }
        out.reported.push(rec);
        if (!cfg.enabled) { out.skipped.push({ symbol: r.symbol, reason: '模拟未开启' }); return; }
        if (halted) { out.skipped.push({ symbol: r.symbol, reason: haltReason }); return; }
        if (positions[r.symbol] || pending[r.symbol]) {
          out.skipped.push({ symbol: r.symbol, reason: '已有模拟仓/待入场' }); return;
        }
        if (Object.keys(positions).length + Object.keys(pending).length >= cfg.maxPositions) {
          out.skipped.push({ symbol: r.symbol, reason: '并行仓位已达上限' + cfg.maxPositions }); return;
        }
        pending[r.symbol] = { symbol: r.symbol, queuedAt: now, signalPrice: r.price,
          score: r.score, fundingPct8h: r.fundingPct8h };
        ledger.append('PENDING_ENTRY', pending[r.symbol], now);
        out.queued.push(pending[r.symbol]);
      });
      if (signals.length > 1000) signals = signals.slice(-1000);
      return out;
    }
    function recordSample(sym, price, vol, now) {
      var arr = samples[sym] || (samples[sym] = []);
      var last = arr[arr.length - 1];
      if (last && now - last.at < 1000) { /* 1s 聚合，手机限流 */
        last.price = price; last.vol = (last.vol || 0) + (num(vol) || 0); return;
      }
      arr.push({ at: now, price: price, vol: num(vol) || 0 });
      while (arr.length && now - arr[0].at > 120000) arr.shift();
    }
    function vwap60(sym, now) {
      var arr = (samples[sym] || []).filter(function (s) { return now - s.at <= 60000; });
      if (!arr.length) return null;
      var volSum = arr.reduce(function (s, x) { return s + (x.vol || 0); }, 0);
      if (volSum > 0) {
        return { price: arr.reduce(function (s, x) { return s + x.price * x.vol; }, 0) / volSum,
          kind: '60s VWAP' };
      }
      return { price: arr.reduce(function (s, x) { return s + x.price; }, 0) / arr.length,
        kind: '60s TWAP（无量数据）' };
    }
    function fillPending(sym, fillPrice, kind, now) {
      var p = pending[sym]; if (!p) return null;
      delete pending[sym];
      var entry = fillPrice * (1 - cfg.slippagePct / 100); /* 做空滑点不利 */
      var notional = cfg.marginPerCoinUsd * cfg.leverage;
      var pos = { symbol: sym, direction: 'short', score: p.score,
        signalAt: p.queuedAt, signalPrice: p.signalPrice,
        entryAt: now, entryPrice: entry, entryKind: kind,
        marginUsd: cfg.marginPerCoinUsd, leverage: cfg.leverage, notionalUsd: notional,
        stopPrice: entry * (1 + cfg.stopPct / 100),
        takeProfitPrice: entry * (1 - cfg.takeProfitPct / 100),
        entryFeeUsd: notional * cfg.feePct / 100,
        fundingPct8h: p.fundingPct8h };
      positions[sym] = pos;
      ledger.append('SIM_OPEN', pos, now);
      return pos;
    }
    function closePosition(sym, price, reason, now) {
      var p = positions[sym]; if (!p || price == null) return null;
      delete positions[sym];
      var exit = price * (1 + cfg.slippagePct / 100); /* 平空买回滑点不利 */
      var gross = (p.entryPrice - exit) / p.entryPrice * p.notionalUsd;
      var exitFee = p.notionalUsd * cfg.feePct / 100;
      var hours = Math.max(0, (now - p.entryAt) / 3600e3);
      var fundingPnl = p.fundingPct8h == null ? 0
        : p.notionalUsd * (p.fundingPct8h / 100) * (hours / 8); /* 做空收正费率 */
      var pnl = gross - p.entryFeeUsd - exitFee + fundingPnl;
      var trade = Object.assign({}, p, { exitAt: now, closedAt: now, exitPrice: exit,
        exitReason: reason, grossPnlUsd: Math.round(gross * 100) / 100,
        feesUsd: Math.round((p.entryFeeUsd + exitFee) * 100) / 100,
        fundingPnlUsd: Math.round(fundingPnl * 100) / 100,
        pnlUsd: Math.round(pnl * 100) / 100,
        pnlPct: Math.round(pnl / p.marginUsd * 10000) / 100 });
      closed.push(trade);
      ledger.append('SIM_CLOSE', trade, now);
      pushEquity(now);
      checkBreaker(now);
      return trade;
    }
    /* 价格推进：填待入场（下一根1m开盘优先，否则60s VWAP）、止损/止盈/超时、判定 */
    function onPrice(sym, price, now, opts) {
      sym = baseSymbol(sym); price = num(price); now = num(now) || Date.now(); opts = opts || {};
      if (!sym || price == null || price <= 0) return [];
      lastPrices[sym] = price;
      recordSample(sym, price, opts.vol, now);
      var events = [];
      var pend = pending[sym];
      if (pend) {
        if (opts.nextOpen != null && num(opts.nextOpen) > 0 && now > pend.queuedAt) {
          events.push({ type: 'open', pos: fillPending(sym, num(opts.nextOpen), '下一根1m开盘', now) });
        } else if (now - pend.queuedAt >= 60000) {
          var v = vwap60(sym, now);
          events.push({ type: 'open', pos: fillPending(sym, v ? v.price : price,
            v ? v.kind : '60s后现价', now) });
        }
      }
      var pos = positions[sym];
      if (pos) {
        if (price >= pos.stopPrice) events.push({ type: 'close', trade: closePosition(sym, price, '止损', now) });
        else if (price <= pos.takeProfitPrice) events.push({ type: 'close', trade: closePosition(sym, price, '止盈', now) });
        else if (now - pos.entryAt >= cfg.maxHoldMs) events.push({ type: 'close', trade: closePosition(sym, price, '持有24h到期', now) });
      }
      return events;
    }
    function onPrices(priceMap, now) {
      var events = [];
      Object.keys(priceMap || {}).forEach(function (sym) {
        events = events.concat(onPrice(sym, priceMap[sym], now));
      });
      checkVerdicts(priceMap, now);
      return events;
    }
    /* 价格表键归一化：行情表里是 KPEPE、信号里是 PEPE，不归一化判定永远等不到价（v3.32） */
    function normPriceMap(priceMap) {
      if (!priceMap) return null;
      var out = {};
      Object.keys(priceMap).forEach(function (k) { out[baseSymbol(k)] = priceMap[k]; });
      return out;
    }
    /* 1h/4h/24h 判定：到期用当时价判定方向对错，追加账本防马后炮 */
    function checkVerdicts(priceMap, now) {
      priceMap = normPriceMap(priceMap);
      now = num(now) || Date.now();
      var added = [];
      signals.forEach(function (s) {
        HORIZONS.forEach(function (hz) {
          if (s.verdicts[hz.key] || now < s.at + hz.ms) return;
          var px = priceMap ? num(priceMap[s.symbol]) : num(lastPrices[s.symbol]);
          if (px == null || !s.price) return;
          var dirPct = (s.price - px) / s.price * 100; /* 做空 */
          s.verdicts[hz.key] = { at: now, price: px,
            dirPct: Math.round(dirPct * 10000) / 10000,
            verdict: dirPct > 0 ? '对' : dirPct < 0 ? '错' : '平' };
          added.push(ledger.append('VERDICT', { symbol: s.symbol, horizon: hz.key,
            signalAt: s.at, score: s.score, reportable: s.reportable,
            entryPrice: s.price, verdictPrice: px,
            dirPct: s.verdicts[hz.key].dirPct, verdict: s.verdicts[hz.key].verdict }, now));
        });
      });
      return added;
    }
    function stopAll(priceMap, now) {
      priceMap = normPriceMap(priceMap);
      now = num(now) || Date.now();
      var closedNow = [];
      Object.keys(positions).forEach(function (sym) {
        var px = priceMap ? num(priceMap[sym]) : num(lastPrices[sym]);
        if (px != null) closedNow.push(closePosition(sym, px, '一键全停', now));
      });
      pending = {};
      halted = true; haltReason = '一键全停（手动）';
      ledger.append('STOP_ALL', { closed: closedNow.length }, now);
      pushEquity(now);
      return closedNow;
    }
    function resume(now) {
      halted = false; haltReason = '';
      ledger.append('RESUME', {}, num(now) || Date.now());
    }
    /* 成绩单：已平仓全计入（含止损/熔断/一键全停），不美化 */
    function scorecard() {
      var n = closed.length;
      var wins = closed.filter(function (t) { return t.pnlUsd > 0; }).length;
      var grossWin = closed.filter(function (t) { return t.pnlUsd > 0; })
        .reduce(function (s, t) { return s + t.pnlUsd; }, 0);
      var grossLoss = Math.abs(closed.filter(function (t) { return t.pnlUsd < 0; })
        .reduce(function (s, t) { return s + t.pnlUsd; }, 0));
      var total = realizedPnl();
      var peak = cfg.equityUsd, maxDd = 0, run = cfg.equityUsd;
      closed.slice().sort(function (a, b) { return a.closedAt - b.closedAt; }).forEach(function (t) {
        run += t.pnlUsd; peak = Math.max(peak, run);
        if (peak > 0) maxDd = Math.max(maxDd, (peak - run) / peak * 100);
      });
      var verdictAgg = {};
      HORIZONS.forEach(function (hz) {
        var list = signals.filter(function (s) { return s.reportable && s.verdicts[hz.key]; });
        var ok = list.filter(function (s) { return s.verdicts[hz.key].verdict === '对'; }).length;
        verdictAgg[hz.key] = { total: list.length, correct: ok,
          winRate: list.length ? Math.round(ok / list.length * 1000) / 10 : null };
      });
      return {
        sampleSize: n, wins: wins, losses: n - wins,
        winRate: n ? Math.round(wins / n * 1000) / 10 : null,
        avgPnlUsd: n ? Math.round(total / n * 100) / 100 : null,
        expectancyUsd: n ? Math.round(total / n * 100) / 100 : null, /* 扣成本期望/笔 */
        totalPnlUsd: Math.round(total * 100) / 100,
        profitFactor: grossLoss > 0 ? Math.round(grossWin / grossLoss * 100) / 100
          : (grossWin > 0 ? Infinity : null),
        maxDrawdownPct: Math.round(maxDd * 100) / 100,
        equityUsd: Math.round(equity() * 100) / 100,
        openPositions: Object.keys(positions).length,
        pendingEntries: Object.keys(pending).length,
        reportedSignals: signals.filter(function (s) { return s.reportable; }).length,
        shadowSignals: signals.filter(function (s) { return !s.reportable; }).length,
        verdicts: verdictAgg, halted: halted, haltReason: haltReason,
        note: '80分是证据门槛，不是80%胜率保证；样本不足时胜率/期望无统计意义。'
      };
    }
    function exportText() {
      var sc = scorecard();
      var lines = ['# 山寨做空80分模拟成绩单 v' + VERSION,
        '账本头哈希：' + ledger.head() + '（只追加哈希链，防马后炮）',
        '样本 ' + sc.sampleSize + ' 笔 · 胜率 ' + (sc.winRate == null ? '样本不足' : sc.winRate + '%') +
        ' · 平均盈亏/扣成本期望 ' + (sc.expectancyUsd == null ? '样本不足' : '$' + sc.expectancyUsd + '/笔') +
        ' · PF ' + (sc.profitFactor == null ? '样本不足' : sc.profitFactor === Infinity ? '∞（暂无亏损样本）' : sc.profitFactor) +
        ' · 最大回撤 ' + sc.maxDrawdownPct + '% · 总盈亏 $' + sc.totalPnlUsd,
        '报告信号 ' + sc.reportedSignals + ' · 影子信号 ' + sc.shadowSignals +
        '（<80只记影子不报）· 持仓 ' + sc.openPositions, '',
        '口径：只做空山寨（排除BTC/ETH/SOL/稳定/包装币）；80分是证据门槛不是80%胜率保证；' +
        '入场下一根1m开盘或60s VWAP，扣手续费/滑点/资金费；无拉黑、无连亏暂停，已平仓全计入。', ''];
      closed.forEach(function (t) {
        lines.push(t.symbol + ' 做空 ' + t.score + '分 入$' + t.entryPrice + ' 出$' +
          t.exitPrice + ' ' + t.exitReason + ' 净盈亏$' + t.pnlUsd + '（费$' + t.feesUsd +
          '，资金费$' + t.fundingPnlUsd + '）');
      });
      return lines.join('\n');
    }
    return {
      config: function () { return Object.assign({}, cfg); },
      setEnabled: function (on) { cfg.enabled = !!on; },
      ingest: ingest, onPrice: onPrice, onPrices: onPrices,
      checkVerdicts: checkVerdicts, stopAll: stopAll, resume: resume,
      scorecard: scorecard, exportText: exportText,
      positions: function () { return Object.keys(positions).map(function (k) { return positions[k]; }); },
      pending: function () { return Object.keys(pending).map(function (k) { return pending[k]; }); },
      closed: function () { return closed.slice(); },
      signals: function () { return signals.slice(); },
      ledgerEntries: function () { return ledger.entries(); },
      ledgerHead: function () { return ledger.head(); },
      verifyLedger: function () { return ledger.verify(); },
      isHalted: function () { return halted; },
      serialize: function () {
        /* v3.53 账本轮转上限：超1500条检查点轮转留最近1000条（保哈希链），
         * 与今日决策账本同口径，防 ledgerJson 无限膨胀撑爆存储。 */
        try { if (ledger.length && ledger.length() > 1500 && ledger.rotate) ledger.rotate(1000); } catch (e) {}
        return { ledgerJson: ledger.toJSON(), positions: positions, pending: pending,
          closed: closed, signals: signals, equityCurve: equityCurve,
          halted: halted, haltReason: haltReason };
      }
    };
  }

  var api = {
    VERSION: VERSION, REPORT_THRESHOLD: REPORT_THRESHOLD, EXCLUDED: EXCLUDED,
    MEME_1000: MEME_1000,
    /* 千倍币价格倍率：kPEPE/1000PEPE 报价是现货 PEPE 的 1000 倍，算基差/冲突须先除倍率 */
    priceScale: function (s) { return MEME_1000[baseSymbol(s)] ? 1000 : 1; },
    HORIZONS: HORIZONS, DEFAULT_CFG: DEFAULT_CFG,
    baseSymbol: baseSymbol, isExcluded: isExcluded, isAltShortable: isAltShortable,
    normalizedDelta: normalizedDelta, zScore: zScore,
    deltaSeriesFromKlines: deltaSeriesFromKlines, deltaFromTrades: deltaFromTrades,
    windowDelta: windowDelta, bookStats: bookStats,
    liquidationExhaustion: liquidationExhaustion,
    scoreShort: scoreShort, selectCandidates: selectCandidates,
    fuzzySearch: fuzzySearch, createMultiSim: createMultiSim
  };
  if (root) root.CRV329 = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
