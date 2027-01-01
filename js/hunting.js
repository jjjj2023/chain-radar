/* v3.56 猎杀区（流动性猎杀/清算估算）纯函数模块。
   方法借鉴公开做法（热力带/杠杆分桶/流动性池/刺穿收回确认），不抄付费软件界面与数据。
   口径：摆动高低+等高低+前段高低+整数关口+OI推测开仓价×杠杆档(10/25/50/100x)清算分桶；
   无真实仓位源时全部为估算相对强度，不冒充真实爆仓金额。
   阶段1数据真实化：HL真实仓位清算价单独聚合成 real 带（标「真实(HL)」），
   不再混入估算带强度；估算带标「估算」。真实源失败/无仓位时降级估算并明示
   覆盖范围只 HL 一所样本。opts.hlReal=已聚合结果，opts.hlPositions=原始仓位，
   opts.hlRealError=真实源失败原因。 */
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
    return out.filter(function (v, i) { return out.indexOf(v) === i; });
  }
  /* OI/成交推测开仓价×杠杆档清算分桶：相对强度(0-1)，非真实金额。
     v3.56:按根数归一+时间衰减+量对数归一，横盘无信息不再堆出高强度，
     30根与120根样本跨币可比；量为0只给极小权重。 */
  function liqBuckets(cs, price, opts) { opts = opts || {};
    var tiers = [5, 10, 25, 50, 100], weights = [0.18, 0.3, 0.26, 0.17, 0.09]; /* v3.59 参考Coinglass/Hyblock分档,含5x低杠杆层 */
    var recent = cs.slice(-120);
    var vols = recent.map(function (c) { return num(c.volume) || 0; }).filter(function (v) { return v > 0; })
      .sort(function (x, y) { return x - y; });
    var medV = vols.length ? vols[Math.floor(vols.length / 2)] : 0;
    var norm = 60 / Math.max(30, recent.length); /* 样本量归一 */
    var buckets = [];
    recent.forEach(function (c, idx) {
      var age = recent.length - 1 - idx;
      var decay = Math.exp(-age / 60);
      var v = num(c.volume) || 0;
var vw = medV > 0 && v > 0 ? Math.min(1.6, 0.35 + 0.45 * Math.log10(1 + v / medV)) : 0.08;
      /* v3.59 ΔOI分配开仓(Coinglass核心):有OI序列时正ΔOI才算新开仓,量只作兜底;
         OI下降=平仓去杠杆,该根不堆新清算带(防幽灵流动性) */
      var oiW = null;
      if (Array.isArray(opts.oiSeries) && opts.oiSeries.length > 1 && c.time != null) {
        var best = null, bd = 1e18;
        opts.oiSeries.forEach(function (x, xi) { var d = Math.abs((x.time || 0) - c.time);
          if (d < bd) { bd = d; best = xi; } });
        if (best != null && best > 0 && bd <= 2 * 3600000) {
          var dOi = (num(opts.oiSeries[best].oiUsd) || num(opts.oiSeries[best].oiCoins) || 0) -
            (num(opts.oiSeries[best - 1].oiUsd) || num(opts.oiSeries[best - 1].oiCoins) || 0);
          var base = Math.abs(num(opts.oiSeries[best - 1].oiUsd) || num(opts.oiSeries[best - 1].oiCoins) || 0);
          oiW = dOi > 0 && base > 0 ? Math.min(2.2, 0.3 + (dOi / base) * 18) : 0.05;
        }
      }
      if (oiW != null) vw = vw * 0.35 + oiW;
      var w = vw * decay * norm;
      tiers.forEach(function (lev, ti) {
        var d = Math.max(0.002, 1 / lev - 0.005); /* v3.59 清算距离=1/杠杆-维持保证金0.5%(Coinglass公式),100x贴身0.5%非0.92% */
var up = c.close >= c.open; /* v3.59 涨+新开仓偏多头(清算在下方),跌偏空头,不再两侧等分 */
        buckets.push({ price: c.close * (1 + d), side: 'short', w: w * weights[ti] * (up ? 0.72 : 1.28) });
        buckets.push({ price: c.close * (1 - d), side: 'long', w: w * weights[ti] * (up ? 1.28 : 0.72) });
      });
    });
    return buckets;
  }
  function clusterScore(levels, center, tol) {
    /* v3.56 每类证据封顶：等高池/整数关口/分桶重复堆叠不再恒100 */
    var caps = { '等高流动性池': 3.4, '等低流动性池': 3.4, '整数关口': 0.9,
      '杠杆清算估算': 5.0, '摆动高点': 3.6, '摆动低点': 3.6,
      'HL真实仓位清算价': 6.0, '前段高点': 1.6, '前段低点': 1.6 };
    var byLabel = {}, labels = [];
    levels.forEach(function (l) {
      if (Math.abs(l.price - center) <= tol) {
        var k = l.label || '其它';
        byLabel[k] = (byLabel[k] || 0) + l.w;
        if (l.label && labels.indexOf(l.label) < 0) labels.push(l.label);
      }
    });
    var s = 0;
    Object.keys(byLabel).forEach(function (k) { s += Math.min(byLabel[k], caps[k] == null ? 3 : caps[k]); });
    return { score: s, labels: labels };
  }
  function buildZone(cs, price, a, side, levels, opts) {
    opts = opts || {};
    var tol = Math.min(price * 0.015, Math.max(price * 0.004, a * 0.35));
    /* v3.56 带宽封顶：ATR极大时带子不再宽到6%，距离报带边+中心两个数 */
    var half0 = Math.min(price * 0.012, Math.max(price * 0.0025, a * 0.3));
    var maxDist = Math.min(0.25, Math.max(0.09, (a / price) * 1.5));
    var cand = levels.filter(function (l) {
      var d = (l.price - price) / price;
      if (l.side && l.side !== side) return false;
      return side === 'upper' ? (l.price - half0 > price && d < maxDist)
        : (l.price + half0 < price && d > -maxDist);
    });
    if (!cand.length) return null;
    var best = null;
    cand.forEach(function (l) {
      var cs2 = clusterScore(cand, l.price, tol);
      var dist = Math.abs(l.price - price) / price;
      var rank = cs2.score / (0.02 + dist); /* v3.59 分母加大:旧0.004让贴身小位恒胜,带子总贴现价太近刷屏 */
      if (!best || rank > best.rank) best = { center: l.price, score: cs2.score, labels: cs2.labels, rank: rank };
    });
    var half = half0;
    var lo = best.center - half, hi = best.center + half;
    var edge = side === 'upper' ? lo : hi;
    var distPct = Math.abs(edge - price) / price * 100;
    var centerDistPct = Math.abs(best.center - price) / price * 100;
    var strength = Math.max(5, Math.min(100, Math.round(100 * (1 - Math.exp(-best.score / 9)))));
    /* v3.56 扫损确认：只认已收盘K线（excludeLast时末根为形成中，不确认，
       只标盘中刺穿）；刺穿须深入带内≥35%带宽，碰边不算；确认后收盘
       回到带内清除确认，收盘站稳带外=真突破。 */
    var swept = false, confirm = null, broke = false, confirmAge = null, pierceDepth = 0;
    var closed = opts.excludeLast ? cs.slice(0, -1) : cs;
    var recent = closed.slice(-6);
    var need = (hi - lo) * 0.35;
    for (var i = 0; i < recent.length; i++) {
      var c = recent[i], age = recent.length - 1 - i;
      if (side === 'upper') {
        if (c.high >= lo + need && c.close < lo) {
          swept = true; confirm = '猎杀空'; confirmAge = age; broke = false;
          pierceDepth = Math.min(1, (c.high - lo) / (hi - lo));
        } else if (c.close > hi) { broke = true; confirm = null; confirmAge = null; }
        else if (c.close >= lo && c.close <= hi) { confirm = null; confirmAge = null; }
        else if (c.high >= lo) swept = true;
      } else {
        if (c.low <= hi - need && c.close > hi) {
          swept = true; confirm = '猎杀多'; confirmAge = age; broke = false;
          pierceDepth = Math.min(1, (hi - c.low) / (hi - lo));
        } else if (c.close < lo) { broke = true; confirm = null; confirmAge = null; }
        else if (c.close >= lo && c.close <= hi) { confirm = null; confirmAge = null; }
        else if (c.low <= hi) swept = true;
      }
    }
    var forming = opts.excludeLast && cs.length ? cs[cs.length - 1] : null;
    var intradayPierce = !!(forming && !confirm &&
      (side === 'upper' ? forming.high >= lo + need : forming.low <= hi - need));
    if (price >= lo && price <= hi) { confirm = null; confirmAge = null; }
    var edgeAtr = a ? Math.abs(edge - price) / a : 9;
    /* v3.59 太近改双条件:旧 dist<0.6% 或 <0.5ATR,1h ATR常>1.2%几乎必触发刷屏 */
    var tooClose = distPct < 0.4 && edgeAtr < 0.45;
    var near = (distPct < 0.2 || edgeAtr < 0.25) ? '贴身' : tooClose ? '太近' : '正常';
    return { side: side, lo: lo, hi: hi, center: best.center, distPct: distPct,
      centerDistPct: centerDistPct, strength: strength, labels: best.labels.slice(0, 3),
      swept: swept, broke: broke, confirm: confirm, confirmAge: confirmAge,
      pierceDepth: pierceDepth, intradayPierce: intradayPierce, tooClose: tooClose, near: near,
      name: side === 'upper' ? '空头猎杀区' : '多头猎杀区' };
  }
  function compute(cs, opts) {
    opts = opts || {};
    cs = (cs || []).filter(function (c) { return c && num(c.close) > 0 && num(c.high) > 0 && num(c.low) > 0; });
    if (cs.length < 30) return null;
    var lastClose = cs[cs.length - 1].close;
    var price = num(opts.price);
    var priceStale = false;
    if (!(price > 0) || Math.abs(price - lastClose) / lastClose > 0.03) {
      priceStale = price > 0; price = lastClose; /* 价与K线脱节>3%改用收盘并标注 */
    }
    var a = atr(cs) || price * 0.01;
    var sw = swings(cs.slice(0, -1).slice(-160)); /* 末根不建位，防刺穿根把带子推走 */
    var levels = [];
    sw.hi.forEach(function (s) { levels.push({ price: s.price, w: 1.2, label: '摆动高点', side: 'upper' }); });
    sw.lo.forEach(function (s) { levels.push({ price: s.price, w: 1.2, label: '摆动低点', side: 'lower' }); });
    /* 等高/等低流动性池：按簇计数封顶，O(n^2)配对重复计权已修 */
    [['hi', '等高流动性池', 'upper'], ['lo', '等低流动性池', 'lower']].forEach(function (pair) {
      var arr = sw[pair[0]].slice().sort(function (x, y) { return x.price - y.price; });
      var used = {};
      arr.forEach(function (a0, i) {
        if (used[i]) return;
        var grp = [a0]; used[i] = 1;
        arr.forEach(function (b0, j) {
          if (!used[j] && Math.abs(b0.price - a0.price) / price < 0.0015) { grp.push(b0); used[j] = 1; }
        });
        if (grp.length >= 2) levels.push({
          price: grp.reduce(function (t, x) { return t + x.price; }, 0) / grp.length,
          w: 1.4 + Math.min(2.0, (grp.length - 1) * 0.9), label: pair[1], side: pair[2] });
      });
    });
    var prev = cs.slice(0, -1).slice(-96, -24);
    if (prev.length > 10) {
      levels.push({ price: Math.max.apply(null, prev.map(function (c) { return c.high; })), w: 1.6, label: '前段高点', side: 'upper' });
      levels.push({ price: Math.min.apply(null, prev.map(function (c) { return c.low; })), w: 1.6, label: '前段低点', side: 'lower' });
    }
    roundLevels(price).forEach(function (p) { levels.push({ price: p, w: 0.9, label: '整数关口' }); });
    var estimateSource = Array.isArray(opts.oiSeries) && opts.oiSeries.length > 1 ? '估算（ΔOI分配开仓+杠杆分桶+摆动位）' : '估算（摆动位+杠杆分桶，量兜底无ΔOI）';
    liqBuckets(opts.excludeLast ? cs.slice(0, -1) : cs, price, opts).forEach(function (b) {
      levels.push({ price: b.price, w: b.w * 0.55, label: '杠杆清算估算', side: b.side === 'short' ? 'upper' : 'lower' });
    });
    /* 真实(HL)带与估算带分开：真实仓位只进 real 聚合，不抬估算强度 */
    var real = null;
    if (opts.hlReal && typeof opts.hlReal === 'object') {
      real = opts.hlReal;
    } else if (Array.isArray(opts.hlPositions)) {
      var DT = g.CRDataTruth;
      if (!DT && typeof require === 'function') {
        try { DT = require('./data-truth.js'); } catch (e) { DT = null; }
      }
      if (DT) real = DT.aggregateRealLiquidation(opts.hlPositions, price, {
        coin: opts.symbol || opts.coin, sampledAddresses: opts.hlSampledAddresses,
        okAddresses: opts.hlOkAddresses, updatedAt: opts.hlUpdatedAt });
    }
    var source;
    if (real && real.available) {
      source = '真实(HL)清算带（' + real.usedPositions + '个样本仓位）+ ' +
        estimateSource + '猎杀带（分开标注）';
    } else if (real) {
      source = estimateSource + '猎杀带 · 真实(HL)未知：' +
        (real.reason || '样本无可用清算价') + '（覆盖只HL一所样本）';
    } else if (opts.hlRealError) {
      source = estimateSource + '猎杀带 · 真实(HL)拉取失败降级估算：' +
        opts.hlRealError + '（覆盖只HL一所样本）';
    } else {
      source = estimateSource + '猎杀带 · 真实(HL)未接通（覆盖只HL一所样本）';
    }
    /* 费率拥挤加权：费率极正=多头拥挤，下方多头猎杀更危险，反之亦然 */
    var funding = num(opts.funding);
    var upper = buildZone(cs, price, a, 'upper', levels, opts);
    var lower = buildZone(cs, price, a, 'lower', levels, opts);
    if (funding != null && funding >= 0.0005 && lower) { lower.strength = Math.min(100, lower.strength + 8); lower.labels.push('费率多头拥挤'); }
    if (funding != null && funding <= -0.0002 && upper) { upper.strength = Math.min(100, upper.strength + 8); upper.labels.push('费率空头拥挤'); }
    var nearest = null;
    [upper, lower].forEach(function (z) { if (z && (!nearest || z.distPct < nearest.distPct)) nearest = z; });
    function sideRisk(z) { return z ? Math.min(100, z.strength * 0.75 + Math.max(0, 25 - z.distPct * 5) * Math.min(1, z.strength / 60)) : 0; }
    var risk = Math.round(Math.max(sideRisk(upper), sideRisk(lower)));
    var tooClose = !!(nearest && nearest.tooClose && !nearest.broke && !nearest.confirm);
    function sideRank(z) {
      if (!z) return 0;
      var f = z.broke ? 0.4 : z.confirm ? 1.6 : z.swept ? 1.15 : 1;
      return z.strength * f / (0.8 + (z.centerDistPct == null ? z.distPct : z.centerDistPct));
    }
    if (upper) { upper.kind = 'estimate'; upper.label = '估算'; }
    if (lower) { lower.kind = 'estimate'; lower.label = '估算'; }
    return { price: price, priceStale: priceStale, atr: a, atrPct: a / price * 100, upper: upper, lower: lower,
      nearest: nearest, risk: risk, tooClose: tooClose, source: source,
      estimateSource: estimateSource, real: real,
      realLabel: real && real.available ? '真实(HL)' : '真实(HL)未知',
      crowd: funding == null ? '未知' : funding >= 0.0005 ? '多头拥挤' : funding <= -0.0002 ? '空头拥挤' : '中性',
      waitText: tooClose ? '猎杀区太近·风险高：等扫完收盘收回（猎杀确认）或收盘站稳带外（真突破）再动手，别在带子边追单'
        : '猎杀区距离尚可，仍防插针扫损',
      rankScore: Math.max(sideRank(upper), sideRank(lower)) };
  }
  function rankRows(rows, mode) {
    var arr = (rows || []).slice();
    function compScore(r) { return r && r.comp && r.comp.dir !== '弃权' ? r.comp.score : 0; }
    if (mode === 'dist') arr.sort(function (x, y) { return (x.nearest ? x.nearest.distPct : 99) - (y.nearest ? y.nearest.distPct : 99); });
    else if (mode === 'confirm') { arr = arr.filter(function (r) { return r.upper && r.upper.confirm || r.lower && r.lower.confirm; });
      arr.sort(function (x, y) { return (y.comp ? y.comp.score : 0) - (x.comp ? x.comp.score : 0); }); }
    else if (mode === 'risk') arr.sort(function (x, y) { return (y.risk || 0) - (x.risk || 0); });
    else arr.sort(function (x, y) {
      return (y.rankScore + compScore(y) * 0.15) - (x.rankScore + compScore(x) * 0.15);
    });
    return arr;
  }

  /* v3.51 AI综合强度：猎杀区+费率拥挤+插针+趋势/聪明钱/OI证据合成，
     证据分0-100不是胜率；冲突降分并写清冲突点；三态 做多/做空/弃权 */
  function wickInfo(cs, z, opts) {
    opts = opts || {};
    var closed = opts.excludeLast ? (cs || []).slice(0, -1) : (cs || []);
    var a = z && z.atr ? z.atr : atr(closed);
    var best = null, recent = closed.slice(-6); /* 与确认窗口对齐 */
    recent.forEach(function (c) {
      var range = c.high - c.low; if (!(range > 0)) return;
      if (a && range < a * 0.35) return; /* 微小影线不给分 */
      var upWick = (c.high - Math.max(c.open, c.close)) / range;
      var dnWick = (Math.min(c.open, c.close) - c.low) / range;
      if (z.upper && c.high >= z.upper.lo + (z.upper.hi - z.upper.lo) * 0.35 &&
          c.close < z.upper.lo && upWick > 0.35)
        if (!best || upWick > best.ratio) best = { kind: '上插针猎杀空', ratio: upWick, vol: num(c.volume) || 0, rangePct: range / c.close * 100 };
      if (z.lower && c.low <= z.lower.hi - (z.lower.hi - z.lower.lo) * 0.35 &&
          c.close > z.lower.hi && dnWick > 0.35)
        if (!best || dnWick > best.ratio) best = { kind: '下插针猎杀多', ratio: dnWick, vol: num(c.volume) || 0, rangePct: range / c.close * 100 };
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
    var wick = wickInfo(cs || [], z, opts);
    var longPts = 0, shortPts = 0, parts = [], conflicts = [];
    function add(name, dir, pts, note) {
      if (dir === 'long') longPts += pts; else if (dir === 'short') shortPts += pts;
      parts.push({ name: name, dir: dir, pts: Math.round(pts), note: note });
    }
    /* 猎杀区：只有近6根扫完收回才给方向分；未确认只是风险位置，
       旧版靠近上方区就给做空分、靠近下方区给做多分，方向恰好容易反。
       上下同时确认取最近一次，同龄冲突不给分。 */
    var upC = z.upper && z.upper.confirm === '猎杀空' ? z.upper : null;
    var dnC = z.lower && z.lower.confirm === '猎杀多' ? z.lower : null;
    var huntDir = null;
    if (upC && dnC) {
      var ua = upC.confirmAge == null ? 99 : upC.confirmAge, da = dnC.confirmAge == null ? 99 : dnC.confirmAge;
      if (ua < da) huntDir = 'short'; else if (da < ua) huntDir = 'long';
      else conflicts.push('上下猎杀区同时确认，方向冲突');
    } else if (upC) huntDir = 'short'; else if (dnC) huntDir = 'long';
    var huntZone = huntDir === 'short' ? upC : huntDir === 'long' ? dnC : null;
    if (huntDir) {
      var age0 = huntZone.confirmAge || 0;
      var huntPts = (12 + (huntZone.strength || 0) * 0.16) * (1 - age0 * 0.08);
      add('猎杀区', huntDir, huntPts,
        (huntDir === 'short' ? '上方空头猎杀区已扫收回' : '下方多头猎杀区已扫收回') +
        '（' + age0 + '根前，强度' + huntZone.strength + '，分随年龄衰减）');
    } else if (upC && dnC) parts.push({ name: '猎杀区', dir: 'flat', pts: 0,
      note: '上下猎杀区同龄同时确认，方向冲突不给分' });
    else if (z.nearest) parts.push({ name: '猎杀区', dir: 'flat', pts: 0,
      note: '最近' + z.nearest.name + ' 带边' + z.nearest.distPct.toFixed(2) + '%/中心' +
        (z.nearest.centerDistPct == null ? z.nearest.distPct : z.nearest.centerDistPct).toFixed(2) +
        '% 强度' + z.nearest.strength + '（未确认，只作风险位置不判方向）' });
    else parts.push({ name: '猎杀区', dir: 'flat', pts: 0, note: '无明显猎杀区' });
    /* 费率与全站口径一致：中性约+0.01%/8h，多头拥挤>+0.05%，空头拥挤<-0.02% */
    if (funding != null && funding >= 0.0005)
      add('资金费率', 'short', Math.min(20, 4 + (funding - 0.0005) * 14000),
        '费率' + (funding * 100).toFixed(3) + '%/8h 多头拥挤');
    else if (funding != null && funding <= -0.0002)
      add('资金费率', 'long', Math.min(20, 4 + (-0.0002 - funding) * 14000),
        '费率' + (funding * 100).toFixed(3) + '%/8h 空头拥挤');
    else parts.push({ name: '资金费率', dir: 'flat', pts: 0,
      note: funding == null ? '费率未知，不给分' : '费率' + (funding * 100).toFixed(3) + '%/8h 未到拥挤阈值' });
    /* 插针与猎杀确认常是同一根K线：同向只给增量分，防重复计分 */
    if (wick && upC && dnC && !huntDir) {
      parts.push({ name: '插针', dir: 'flat', pts: 0, note: '上下同时确认冲突，插针不单边给分' });
    } else if (wick) {
      var wickDir = /猎杀空/.test(wick.kind) ? 'short' : 'long';
      var wickPts = 8 + wick.ratio * 16;
      if (huntDir === wickDir) wickPts = Math.min(6, wickPts * 0.3);
      add('插针', wickDir, wickPts, wick.kind + ' 影线占比' + Math.round(wick.ratio * 100) + '%' +
        (huntDir === wickDir ? '（与猎杀确认同源，只计增量）' : ''));
    } else parts.push({ name: '插针', dir: 'flat', pts: 0, note: '近6根已收盘无猎杀插针（站稳算突破不算猎杀）' });
    /* 原有证据：0分是中性不是做多；缺失明示未知 */
    if (trend != null && trend !== 0) add('趋势证据', trend > 0 ? 'long' : 'short', Math.min(24, Math.abs(trend) * 0.24), '趋势分' + Math.round(trend));
    else parts.push({ name: '趋势证据', dir: 'flat', pts: 0, note: trend == null ? '趋势分未知，不给分' : '趋势分0，中性' });
    if (smart != null && smart !== 0) add('聪明钱', smart > 0 ? 'long' : 'short', Math.min(14, Math.abs(smart) * 0.14), '聪明钱分' + Math.round(smart));
    else parts.push({ name: '聪明钱', dir: 'flat', pts: 0, note: smart == null ? '聪明钱分未知，未接线不给分' : '聪明钱分0，中性' });
    /* v3.53 OI 方向依赖趋势：trendScore 缺失时不给方向分（旧版 null>=0 恒真
     * 误给做多）；OI 大跌是 flat 中性项，展示分 0，不带 +5 误导。 */
    if (oi != null && Math.abs(oi) > 3) {
      if (oi > 0 && trend != null) add('OI变化', trend >= 0 ? 'long' : 'short',
        Math.min(8, Math.abs(oi) * 0.5), 'OI ' + oi.toFixed(1) + '%');
      else if (oi > 0) parts.push({ name: 'OI变化', dir: 'flat', pts: 0,
        note: 'OI ' + oi.toFixed(1) + '%（趋势分缺失，不判方向）' });
      else parts.push({ name: 'OI变化', dir: 'flat', pts: 0,
        note: 'OI ' + oi.toFixed(1) + '%（大跌去杠杆，中性不给方向分）' });
    } else parts.push({ name: 'OI变化', dir: 'flat', pts: 0,
      note: oi == null ? 'OI变化未知，未接线不给分' : 'OI变化不明显' });
    var dir = longPts === shortPts ? '弃权' : longPts > shortPts ? '做多' : '做空';
    var win = Math.max(longPts, shortPts), lose = Math.min(longPts, shortPts);
    var score = Math.round(Math.max(0, Math.min(100, 30 + win - lose * 0.8)));
    if (trend != null && ((trend > 25 && dir === '做空') || (trend < -25 && dir === '做多'))) {
      score -= 12; conflicts.push('趋势与综合方向冲突'); }
    if (z.tooClose && z.nearest && !z.nearest.confirm) {
      if (huntDir) { score -= 6; conflicts.push('反侧' + z.nearest.name + '太近（' + z.nearest.distPct.toFixed(2) + '%）未扫完'); }
      else { score -= 12; conflicts.push('猎杀区太近（' + z.nearest.distPct.toFixed(2) + '%）未扫完'); }
    }
    if (lose > win * 0.6 && win > 0) { score -= 8; conflicts.push('多空证据接近，分歧大'); }
    /* v3.56 单一证据族不判方向：猎杀+插针同源、费率单项、趋势单项
       最高封顶54弃权，须至少两族同向（猎杀/费率/趋势/聪明钱）。 */
    var fam = {};
    parts.forEach(function (pt) {
      if (!pt.pts || pt.dir === 'flat') return;
      var k = (pt.name === '猎杀区' || pt.name === '插针') ? 'hunt'
        : pt.name === '资金费率' ? 'funding' : pt.name === '趋势证据' ? 'trend'
        : pt.name === '聪明钱' ? 'smart' : null; /* OI依附趋势不算独立族 */
      if (k && ((dir === '做多' && pt.dir === 'long') || (dir === '做空' && pt.dir === 'short'))) fam[k] = 1;
    });
    var famCount = Object.keys(fam).length;
    if (dir !== '弃权' && famCount < 2) {
      score = Math.min(score, 54);
      conflicts.push('只有单一证据族同向，未达两族确认');
    }
    score = Math.max(0, Math.min(100, score));
    if (score < 55) dir = '弃权';
    var zone = dir === '做空' ? z.upper : dir === '做多' ? z.lower : null;
    var trigger;
    if (dir === '弃权') trigger = '等猎杀区扫完收盘收回、或费率/趋势/聪明钱至少两族同向再评估';
    else if (huntDir) trigger = dir === '做空' ? '上方猎杀区已扫收回，等收盘跌破触发位再做空（模拟）'
      : '下方猎杀区已扫收回，等收盘站上触发位再做多（模拟）';
    else trigger = '猎杀区未确认，方向来自费率/趋势/聪明钱两族以上同向；等回踩或猎杀确认再动手，别追';
    return { score: score, dir: dir, rawDir: longPts === shortPts ? '弃权' : longPts > shortPts ? '做多' : '做空', parts: parts, conflicts: conflicts,
      longPts: Math.round(longPts), shortPts: Math.round(shortPts), wick: wick,
      families: famCount, huntDistPct: z.nearest ? z.nearest.distPct : null, tooClose: z.tooClose,
      trigger: trigger,
      invalidation: zone ? (dir === '做空' ? zone.hi : zone.lo) : null,
      note: '综合强度是证据分（0-100），不是胜率保证' };
  }

  var api = { compute: compute, composite: composite, wickInfo: wickInfo, rankRows: rankRows, atr: atr, _liqBuckets: liqBuckets };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  g.CRHunting = api;
})(typeof window !== 'undefined' ? window : globalThis);
