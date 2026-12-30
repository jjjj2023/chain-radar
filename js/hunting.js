/* v3.51 猎杀区（流动性猎杀/清算估算）纯函数模块。
   方法借鉴公开做法（热力带/杠杆分桶/流动性池/刺穿收回确认），不抄付费软件界面与数据。
   口径：摆动高低+等高低+前段高低+整数关口+OI推测开仓价×杠杆档(10/25/50/100x)清算分桶；
   无真实仓位源时全部为估算相对强度，不冒充真实爆仓金额。HL公开仓位传入时优先并标来源。 */
(function (g) {
  'use strict';
  function num(v) { var n = Number(v); return isFinite(n) ? n : null; }
  function atr(cs, n) {
    n = n || 14; if (!cs || cs.length < 3) return null;
    var s = 0, c = 0;
    for (var i = Math.max(1, cs.length - n); i < cs.length; i++) {
      var tr = Math.max(cs[i].high - cs[i].low,
        Math.abs(cs[i].high - cs[i - 1].close), Math.abs(cs[i].low - cs[i - 1].close));
      s += tr; c++;
    }
    return c ? s / c : null;
  }
  function swings(cs) {
    var hi = [], lo = [], w = 3;
    for (var i = w; i < cs.length - w; i++) {
      var isH = true, isL = true;
      for (var j = i - w; j <= i + w; j++) {
        if (j === i) continue;
        if (cs[j].high >= cs[i].high) isH = false;
        if (cs[j].low <= cs[i].low) isL = false;
      }
      if (isH) hi.push({ price: cs[i].high, i: i });
      if (isL) lo.push({ price: cs[i].low, i: i });
    }
    return { hi: hi, lo: lo };
  }
  function roundLevels(price) {
    var mag = Math.pow(10, Math.floor(Math.log10(price)));
    var out = [];
    [mag / 2, mag, mag * 2].forEach(function (step) {
      if (step <= 0) return;
      var base = Math.floor(price / step) * step;
      for (var k = -2; k <= 3; k++) if (base + k * step > 0) out.push(base + k * step);
    });
    return out;
  }
  /* OI/成交推测开仓价×杠杆档清算分桶：相对强度(0-1)，非真实金额 */
  function liqBuckets(cs, price) {
    var tiers = [10, 25, 50, 100], weights = [0.4, 0.3, 0.2, 0.1];
    var recent = cs.slice(-120), maxV = 0;
    recent.forEach(function (c) { maxV = Math.max(maxV, num(c.volume) || 0); });
    var buckets = [];
    recent.forEach(function (c) {
      var w = maxV ? 0.2 + 0.8 * ((num(c.volume) || 0) / maxV) : 0.5;
      tiers.forEach(function (lev, ti) {
        var d = 0.92 / lev; /* 维持保证金粗估 */
        buckets.push({ price: c.close * (1 + d), side: 'short', w: w * weights[ti] });
        buckets.push({ price: c.close * (1 - d), side: 'long', w: w * weights[ti] });
      });
    });
    return buckets;
  }
  function clusterScore(levels, center, tol) {
    var s = 0, labels = [];
    levels.forEach(function (l) {
      if (Math.abs(l.price - center) <= tol) { s += l.w; if (l.label && labels.indexOf(l.label) < 0) labels.push(l.label); }
    });
    return { score: s, labels: labels };
  }
  function buildZone(cs, price, a, side, levels) {
    /* side 'upper'=上方空头猎杀(空单清算/止损在上方), 'lower'=下方多头猎杀 */
    var tol = Math.max(price * 0.004, a * 0.35);
    var cand = levels.filter(function (l) {
      var d = (l.price - price) / price;
      return side === 'upper' ? (d > 0.0005 && d < 0.09) : (d < -0.0005 && d > -0.09);
    });
    if (!cand.length) return null;
    var best = null;
    cand.forEach(function (l) {
      var cs2 = clusterScore(cand, l.price, tol);
      var dist = Math.abs(l.price - price) / price;
      var rank = cs2.score / (0.004 + dist); /* 强度×近距离 */
      if (!best || rank > best.rank) best = { center: l.price, score: cs2.score, labels: cs2.labels, rank: rank };
    });
    var half = Math.max(price * 0.0025, a * 0.3);
    var lo = best.center - half, hi = best.center + half;
    var edge = side === 'upper' ? lo : hi;
    var distPct = Math.abs(edge - price) / price * 100;
    var strength = Math.max(5, Math.min(100, Math.round(best.score * 6)));
    /* 扫过/确认：近30根刺穿带子后收盘收回=猎杀确认；收盘站稳带外=真突破不标猎杀 */
    var swept = false, confirm = null, broke = false;
    var recent = cs.slice(-30);
    for (var i = 0; i < recent.length; i++) {
      var c = recent[i];
      if (side === 'upper' && c.high >= lo) {
        swept = true;
        if (c.close < lo) confirm = '猎杀空';
        else if (c.close > hi) { broke = true; confirm = null; }
      }
      if (side === 'lower' && c.low <= hi) {
        swept = true;
        if (c.close > hi) confirm = '猎杀多';
        else if (c.close < lo) { broke = true; confirm = null; }
      }
    }
    if (broke) confirm = null;
    var tooClose = distPct < 1 || (a && Math.abs(edge - price) < a);
    return { side: side, lo: lo, hi: hi, center: best.center, distPct: distPct,
      strength: strength, labels: best.labels.slice(0, 3), swept: swept, broke: broke,
      confirm: confirm, tooClose: tooClose,
      name: side === 'upper' ? '空头猎杀区' : '多头猎杀区' };
  }
  function compute(cs, opts) {
    opts = opts || {};
    cs = (cs || []).filter(function (c) { return c && num(c.close) > 0 && num(c.high) > 0 && num(c.low) > 0; });
    if (cs.length < 30) return null;
    var price = num(opts.price) || cs[cs.length - 1].close;
    var a = atr(cs) || price * 0.01;
    var sw = swings(cs.slice(0, -1).slice(-160)); /* 末根不建位，防刺穿根把带子推走 */
    var levels = [];
    sw.hi.forEach(function (s) { levels.push({ price: s.price, w: 1.2, label: '摆动高点' }); });
    sw.lo.forEach(function (s) { levels.push({ price: s.price, w: 1.2, label: '摆动低点' }); });
    /* 等高/等低流动性池 */
    [['hi', '等高流动性池'], ['lo', '等低流动性池']].forEach(function (pair) {
      var arr = sw[pair[0]];
      for (var i = 0; i < arr.length; i++) for (var j = i + 1; j < arr.length; j++)
        if (Math.abs(arr[i].price - arr[j].price) / price < 0.0015)
          levels.push({ price: (arr[i].price + arr[j].price) / 2, w: 2.2, label: pair[1] });
    });
    var prev = cs.slice(0, -1).slice(-96, -24);
    if (prev.length > 10) {
      levels.push({ price: Math.max.apply(null, prev.map(function (c) { return c.high; })), w: 1.6, label: '前段高点' });
      levels.push({ price: Math.min.apply(null, prev.map(function (c) { return c.low; })), w: 1.6, label: '前段低点' });
    }
    roundLevels(price).forEach(function (p) { levels.push({ price: p, w: 0.9, label: '整数关口' }); });
    var source = '估算（摆动位+杠杆分桶）';
    if (Array.isArray(opts.hlPositions) && opts.hlPositions.length) {
      opts.hlPositions.forEach(function (p) {
        var lp = num(p.liquidationPx || p.liqPrice || p.price);
        if (lp > 0) levels.push({ price: lp, w: 3, label: 'HL真实仓位清算价' });
      });
      source = 'HL公开仓位清算价优先+估算补充';
    } else {
      liqBuckets(cs, price).forEach(function (b) {
        levels.push({ price: b.price, w: b.w * 0.55, label: '杠杆清算估算' });
      });
    }
    /* 费率拥挤加权：费率极正=多头拥挤，下方多头猎杀更危险，反之亦然 */
    var funding = num(opts.funding);
    var upper = buildZone(cs, price, a, 'upper', levels);
    var lower = buildZone(cs, price, a, 'lower', levels);
    if (funding != null && Math.abs(funding) > 0.0005) {
      if (funding > 0 && lower) { lower.strength = Math.min(100, lower.strength + 15); lower.labels.push('费率多头拥挤'); }
      if (funding < 0 && upper) { upper.strength = Math.min(100, upper.strength + 15); upper.labels.push('费率空头拥挤'); }
    }
    var nearest = null;
    [upper, lower].forEach(function (z) { if (z && (!nearest || z.distPct < nearest.distPct)) nearest = z; });
    var risk = nearest ? Math.round(Math.min(100,
      nearest.strength * 0.6 + Math.max(0, 40 - nearest.distPct * 8))) : 0;
    var tooClose = !!(nearest && nearest.tooClose && !nearest.broke);
    return { price: price, atr: a, atrPct: a / price * 100, upper: upper, lower: lower,
      nearest: nearest, risk: risk, tooClose: tooClose, source: source,
      crowd: funding == null ? '未知' : funding > 0.0005 ? '多头拥挤' : funding < -0.0005 ? '空头拥挤' : '中性',
      waitText: tooClose ? '猎杀区太近·风险高：等扫完收盘收回（猎杀确认）或收盘站稳带外（真突破）再动手，别在带子边追单'
        : '猎杀区距离尚可，仍防插针扫损',
      rankScore: nearest ? nearest.strength / (0.3 + nearest.distPct) : 0 };
  }
  function rankRows(rows, mode) {
    var arr = (rows || []).slice();
    if (mode === 'dist') arr.sort(function (x, y) { return (x.nearest ? x.nearest.distPct : 99) - (y.nearest ? y.nearest.distPct : 99); });
    else if (mode === 'risk') arr.sort(function (x, y) { return y.risk - x.risk; });
    else arr.sort(function (x, y) { return y.rankScore - x.rankScore; }); /* 强度×距离 */
    return arr;
  }

  /* v3.51 AI综合强度：猎杀区+费率拥挤+插针+趋势/聪明钱/OI证据合成，
     证据分0-100不是胜率；冲突降分并写清冲突点；三态 做多/做空/弃权 */
  function wickInfo(cs, z) {
    var best = null, recent = cs.slice(-12);
    recent.forEach(function (c) {
      var range = c.high - c.low; if (range <= 0) return;
      var upWick = (c.high - Math.max(c.open, c.close)) / range;
      var dnWick = (Math.min(c.open, c.close) - c.low) / range;
      if (z.upper && c.high >= z.upper.lo && c.close < z.upper.lo && upWick > 0.35)
        if (!best || upWick > best.ratio) best = { kind: '上插针猎杀空', ratio: upWick, vol: num(c.volume) || 0 };
      if (z.lower && c.low <= z.lower.hi && c.close > z.lower.hi && dnWick > 0.35)
        if (!best || dnWick > best.ratio) best = { kind: '下插针猎杀多', ratio: dnWick, vol: num(c.volume) || 0 };
    });
    return best;
  }
  function composite(cs, opts) {
    opts = opts || {};
    var z = opts.hunt || compute(cs, opts);
    if (!z) return null;
    var funding = num(opts.funding);
    var trend = num(opts.trendScore); /* -100空..+100多，原有证据 */
    var smart = num(opts.smartScore);
    var oi = num(opts.oiChangePct);
    var wick = wickInfo(cs || [], z);
    var longPts = 0, shortPts = 0, parts = [], conflicts = [];
    function add(name, dir, pts, note) {
      if (dir === 'long') longPts += pts; else if (dir === 'short') shortPts += pts;
      parts.push({ name: name, dir: dir, pts: Math.round(pts), note: note });
    }
    /* 猎杀区位置：已扫收回=反向确认强分；太近未扫=风险扣分 */
    if (z.upper && z.upper.confirm === '猎杀空') add('猎杀区', 'short', 26, '上方空头猎杀区已扫收回');
    else if (z.lower && z.lower.confirm === '猎杀多') add('猎杀区', 'long', 26, '下方多头猎杀区已扫收回');
    else if (z.nearest) add('猎杀区', z.nearest.side === 'upper' ? 'short' : 'long',
      Math.max(0, 14 - z.nearest.distPct * 3),
      '最近' + z.nearest.name + ' ' + z.nearest.distPct.toFixed(2) + '% 强度' + z.nearest.strength + '（未确认）');
    /* 费率拥挤：极正多头拥挤利空，极负空头拥挤利多 */
    if (funding != null && Math.abs(funding) > 0.0003)
      add('资金费率', funding > 0 ? 'short' : 'long',
        Math.min(20, Math.abs(funding) * 20000),
        '费率' + (funding * 100).toFixed(3) + '%/8h ' + z.crowd);
    else parts.push({ name: '资金费率', dir: 'flat', pts: 0, note: '费率不极端' });
    /* 插针 */
    if (wick) add('插针', /猎杀空/.test(wick.kind) ? 'short' : 'long',
      8 + wick.ratio * 16, wick.kind + ' 影线占比' + Math.round(wick.ratio * 100) + '%');
    else parts.push({ name: '插针', dir: 'flat', pts: 0, note: '近12根无猎杀插针（站稳算突破不算猎杀）' });
    /* 原有证据 */
    if (trend != null) add('趋势证据', trend >= 0 ? 'long' : 'short', Math.min(24, Math.abs(trend) * 0.24), '趋势分' + Math.round(trend));
    if (smart != null) add('聪明钱', smart >= 0 ? 'long' : 'short', Math.min(14, Math.abs(smart) * 0.14), '聪明钱分' + Math.round(smart));
    /* v3.53 OI 方向依赖趋势：trendScore 缺失时不给方向分（旧版 null>=0 恒真
     * 误给做多）；OI 大跌是 flat 中性项，展示分 0，不带 +5 误导。 */
    if (oi != null && Math.abs(oi) > 3) {
      if (oi > 0 && trend != null) add('OI变化', trend >= 0 ? 'long' : 'short',
        Math.min(8, Math.abs(oi) * 0.5), 'OI ' + oi.toFixed(1) + '%');
      else if (oi > 0) parts.push({ name: 'OI变化', dir: 'flat', pts: 0,
        note: 'OI ' + oi.toFixed(1) + '%（趋势分缺失，不判方向）' });
      else parts.push({ name: 'OI变化', dir: 'flat', pts: 0,
        note: 'OI ' + oi.toFixed(1) + '%（大跌去杠杆，中性不给方向分）' });
    }
    var dir = longPts === shortPts ? '弃权' : longPts > shortPts ? '做多' : '做空';
    var win = Math.max(longPts, shortPts), lose = Math.min(longPts, shortPts);
    var score = Math.round(Math.max(0, Math.min(100, 30 + win - lose * 0.8)));
    /* 冲突降分 */
    if (trend != null && ((trend > 25 && dir === '做空') || (trend < -25 && dir === '做多'))) {
      score -= 12; conflicts.push('趋势与综合方向冲突'); }
    if (z.tooClose && !z.nearest.confirm) {
      score -= 15; conflicts.push('猎杀区太近（' + z.nearest.distPct.toFixed(2) + '%）未扫完'); }
    if (lose > win * 0.6 && win > 0) { score -= 8; conflicts.push('多空证据接近，分歧大'); }
    score = Math.max(0, Math.min(100, score));
    if (score < 55) dir = '弃权';
    var zone = dir === '做空' ? z.upper : dir === '做多' ? z.lower : z.nearest;
    return { score: score, dir: dir, parts: parts, conflicts: conflicts,
      longPts: Math.round(longPts), shortPts: Math.round(shortPts), wick: wick,
      huntDistPct: z.nearest ? z.nearest.distPct : null, tooClose: z.tooClose,
      trigger: dir === '弃权' ? '等猎杀区扫完收盘收回、或费率/插针与趋势同向再评估'
        : dir === '做空' ? '上方猎杀区扫完跌回/收盘跌破触发位再做空' : '下方猎杀区扫完收回/收盘站上触发位再做多',
      invalidation: zone ? (dir === '做空' ? zone.hi : zone.lo) : null,
      note: '综合强度是证据分（0-100），不是胜率保证' };
  }

  var api = { compute: compute, composite: composite, wickInfo: wickInfo, rankRows: rankRows, atr: atr, _liqBuckets: liqBuckets };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  g.CRHunting = api;
})(typeof window !== 'undefined' ? window : globalThis);
