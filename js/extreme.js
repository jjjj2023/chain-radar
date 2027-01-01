/* 链上雷达 v3.62 —— 🔥极端共振榜 + 🧭周期仪表盘 纯判定模块。
 * 极端共振：多个极端指标同向共振才有价值，单指标极端只记分不判方向。
 *   因子：资金费拥挤 / OI变化 / 爆仓占比 / RSI极端与背离 / 量价背离 / CVD背离(近似) / VWAP偏离 /
 *         布林带宽收窄(蓄势放大器) / 量比 / 均线偏离(ATR归一) / 插针确认
 *   每因子 signed -1..1（正=做多向证据），加权合成共振分0-100与方向；
 *   同向极端因子≥3且同向占比≥70%才标「共振」，否则中性观察；
 *   布林收窄 signed=0 无方向，不凑共振数（v3.63）。
 *   数据缺失因子标未知不给分、不借别币数据。证据分非胜率。
 * 周期仪表盘：BTC 周期位置（底↔顶），免费源实测核实（2027-01-01）：
 *   MVRV/NUPL/SOPR/Puell/Mayer = bitcoin-data.com 免费API（日频，有滞后，
 *     界面标数据日期与年龄）；恐惧贪婪 = alternative.me；
 *   基差 = Hyperliquid 永续瞬时溢价%（近似，标口径，不是%/8h）；
 *   交易所净流免费源无（CryptoQuant/Glassnode付费），标未知不编造。
 *   周期分0-100：0=历史底部区 100=历史顶部区，各指标分区映射后平均，
 *   缺失指标不计入分母并明示覆盖数。不是买卖信号。 */
(function (g) {
  'use strict';
  var VERSION = '3.63';
  function num(v) { var n = Number(v); return isFinite(n) ? n : null; }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function clean(cs) {
    return (cs || []).filter(function (c) {
      return c && num(c.open) > 0 && num(c.high) > 0 && num(c.low) > 0 && num(c.close) > 0;
    });
  }
  function emaSeries(cs, n) {
    var k = 2 / (n + 1), out = [], e = cs.length ? cs[0].close : 0;
    cs.forEach(function (c, i) { e = i === 0 ? c.close : c.close * k + e * (1 - k); out.push(e); });
    return out;
  }
  function atr(cs, n) {
    n = n || 14; if (cs.length < 3) return null;
    var a = null;
    for (var i = 1; i < cs.length; i++) {
      var tr = Math.max(cs[i].high - cs[i].low,
        Math.abs(cs[i].high - cs[i - 1].close), Math.abs(cs[i].low - cs[i - 1].close));
      a = a == null ? tr : (a * (n - 1) + tr) / n;
    }
    return a;
  }
  function rsi(cs, n) {
    n = n || 14; if (cs.length < n + 2) return null;
    var gain = 0, loss = 0;
    for (var i = cs.length - n; i < cs.length; i++) {
      var d = cs[i].close - cs[i - 1].close;
      if (d > 0) gain += d; else loss -= d;
    }
    if (loss === 0) return 100;
    return 100 - 100 / (1 + gain / loss);
  }
  function rsiAt(cs, end, n) { return rsi(cs.slice(0, end), n); }
  /* RSI背离：近30根价格新低但RSI抬高=底背离(做多向)；新高RSI走低=顶背离 */
  function rsiDivergence(cs) {
    if (cs.length < 50) return null;
    var recent = cs.slice(-30), prior = cs.slice(-60, -30);
    if (prior.length < 20) return null;
    var rNow = rsi(cs), rPrior = rsiAt(cs, cs.length - 30);
    if (rNow == null || rPrior == null) return null;
    var loNow = Math.min.apply(null, recent.map(function (c) { return c.low; }));
    var loPrior = Math.min.apply(null, prior.map(function (c) { return c.low; }));
    var hiNow = Math.max.apply(null, recent.map(function (c) { return c.high; }));
    var hiPrior = Math.max.apply(null, prior.map(function (c) { return c.high; }));
    if (loNow < loPrior && rNow > rPrior + 3)
      return { kind: 'RSI底背离', dir: 1, rsi: rNow, rsiPrior: rPrior };
    if (hiNow > hiPrior && rNow < rPrior - 3)
      return { kind: 'RSI顶背离', dir: -1, rsi: rNow, rsiPrior: rPrior };
    return { kind: null, dir: 0, rsi: rNow, rsiPrior: rPrior };
  }
  function bollWidthPct(cs, n) {
    n = n || 20; if (cs.length < n + 30) return null;
    function widthAt(end) {
      var seg = cs.slice(end - n, end);
      var mean = seg.reduce(function (a, c) { return a + c.close; }, 0) / n;
      var sd = Math.sqrt(seg.reduce(function (a, c) {
        return a + (c.close - mean) * (c.close - mean); }, 0) / n);
      return mean > 0 ? 4 * sd / mean * 100 : null;
    }
    var now = widthAt(cs.length);
    var hist = [];
    for (var end = cs.length - 100; end < cs.length; end += 5) {
      if (end >= n) { var w = widthAt(end); if (w != null) hist.push(w); }
    }
    if (now == null || hist.length < 8) return null;
    var below = hist.filter(function (w) { return w <= now; }).length;
    return { widthPct: now, percentile: Math.round(below / hist.length * 100) };
  }
  function volRatio(cs) {
    if (cs.length < 22) return null;
    var vols = cs.slice(-21, -1).map(function (c) { return num(c.volume) || 0; })
      .filter(function (v) { return v > 0; }).sort(function (a, b) { return a - b; });
    if (!vols.length) return null;
    var med = vols[Math.floor(vols.length / 2)];
    var last = num(cs[cs.length - 1].volume) || 0;
    return med > 0 && last > 0 ? last / med : null;
  }
  /* resonance(input): {candles, fundingPct8h, oiChangePct, liqPctOfOi,
       wick:{kind,score}|null, price} */
  function resonance(inp) {
    inp = inp || {};
    var cs = clean(inp.candles);
    var parts = [], unknowns = [];
    function add(name, signed, weight, extreme, note) {
      parts.push({ name: name, signed: signed, weight: weight,
        extreme: !!extreme, note: note });
    }
    function unknown(name, why) {
      parts.push({ name: name, signed: null, weight: 0, extreme: false,
        note: '未知：' + why });
      unknowns.push(name);
    }
    /* 资金费：极正=多头拥挤做空向，极负=空头拥挤做多向 */
    var f = num(inp.fundingPct8h);
    if (f == null) unknown('资金费拥挤', '费率拿不到');
    else {
      var fs = clamp(-(f - 0.01) / 0.09, -1, 1);
      add('资金费拥挤', fs, 20, Math.abs(f - 0.01) >= 0.04,
        '费率' + f.toFixed(4) + '%/8h（中性约+0.01%，' +
        (f >= 0.05 ? '多头拥挤' : f <= -0.02 ? '空头拥挤' : '未极端') + '）');
    }
    /* OI变化：配合价格方向才有意义，单独只记极端程度 */
    var oi = num(inp.oiChangePct);
    var chg = cs.length >= 25
      ? (cs[cs.length - 1].close - cs[cs.length - 25].close) / cs[cs.length - 25].close * 100
      : num(inp.change24hPct);
    if (oi == null) unknown('OI变化', '持仓历史不足');
    else if (chg == null) unknown('OI变化', '价格变化拿不到，OI无方向语境');
    else {
      var os = clamp(oi / 30, -1, 1) * (chg >= 0 ? 1 : -1) * 0.7;
      add('OI变化', os, 12, Math.abs(oi) >= 20,
        'OI ' + (oi >= 0 ? '+' : '') + oi.toFixed(1) + '% · 价' +
        (chg >= 0 ? '+' : '') + chg.toFixed(1) + '%（增仓顺势/减仓去杠杆）');
    }
    /* 爆仓占比：空头爆仓大=挤空末段做空向，多头爆仓大=杀多末段做多向。
       v3.63 时间窗门：只有近1h窗口内的数据才判极端——
       有 rows/events 明细按时间过滤近1h重算；有 windowMs/windowMin/
       windowHours 或 since/until 且窗口≤1h 用汇总并标注窗口；
       无时间窗的是「应用打开后累积」口径，累积越久占比越大、不能判极端，
       保守处理：标未知不给分、不计极端（明示累积口径）。 */
    var liq = inp.liquidations;
    if (!liq || !liq.available || num(inp.oiUsd) == null || !(inp.oiUsd > 0))
      unknown('爆仓占比', (liq && liq.reason) || '爆仓源不可用或OI未知');
    else {
      var liqNow = num(inp.now) != null ? num(inp.now)
        : num(liq.until) != null ? num(liq.until)
        : num(liq.endAt) != null ? num(liq.endAt) : Date.now();
      var rows = Array.isArray(liq.rows) ? liq.rows
        : Array.isArray(liq.events) ? liq.events
        : Array.isArray(liq.list) ? liq.list : null;
      var winLong = null, winShort = null, winLabel = null;
      if (rows && rows.length) {
        var timed = rows.filter(function (r) {
          return r && num(r.time != null ? r.time : (r.at != null ? r.at : r.ts)) != null;
        });
        if (timed.length) {
          winLong = 0; winShort = 0;
          timed.forEach(function (r) {
            var t = num(r.time != null ? r.time : (r.at != null ? r.at : r.ts));
            if (t <= liqNow - 3600e3 || t > liqNow) return; /* 只算近1h */
            var usd = num(r.sizeUsd != null ? r.sizeUsd
              : (r.usd != null ? r.usd : r.notionalUsd)) || 0;
            if (r.side === 'long') winLong += usd;
            else if (r.side === 'short') winShort += usd;
          });
          winLabel = '近1h窗口（明细按时间过滤）';
        }
      }
      if (winLabel == null) {
        var winMs = num(liq.windowMs) != null ? num(liq.windowMs)
          : num(liq.windowMin) != null ? num(liq.windowMin) * 60e3
          : num(liq.windowHours) != null ? num(liq.windowHours) * 3600e3
          : num(liq.windowH) != null ? num(liq.windowH) * 3600e3 : null;
        var since = num(liq.since != null ? liq.since
          : (liq.from != null ? liq.from : liq.startAt));
        var until = num(liq.until != null ? liq.until : liq.endAt);
        if (winMs == null && since != null && until != null && until > since)
          winMs = until - since;
        if (winMs != null && winMs > 0 && winMs <= 3600e3) {
          winLong = num(liq.longUsd) || 0;
          winShort = num(liq.shortUsd) || 0;
          winLabel = '近' + Math.round(winMs / 60000) + '分钟窗口（汇总口径）';
        }
      }
      if (winLabel == null)
        unknown('爆仓占比', '爆仓数据无时间窗（累积口径，如应用打开后累积），' +
          '累积占比不能判极端：不给分不计极端，需近1h窗口数据');
      else {
        var sPct = winShort / inp.oiUsd * 100;
        var lPct = winLong / inp.oiUsd * 100;
        var ls = clamp((lPct - sPct) / 2, -1, 1);
        add('爆仓占比', ls, 12, Math.max(sPct, lPct) >= 1,
          winLabel + '：空爆' + sPct.toFixed(2) + '%/多爆' + lPct.toFixed(2) +
          '% of OI（≥1%极端）');
      }
    }
    /* RSI极端+背离 */
    var div = rsiDivergence(cs);
    var r = rsi(cs);
    if (r == null) unknown('RSI背离', 'K线不足算RSI');
    else {
      var rs = r <= 30 ? clamp((30 - r) / 20, 0, 1)
        : r >= 70 ? -clamp((r - 70) / 20, 0, 1) : clamp((50 - r) / 100, -0.3, 0.3);
      if (div && div.dir) rs = clamp(rs + div.dir * 0.6, -1, 1);
      add('RSI背离', rs, 18, r <= 30 || r >= 70 || !!(div && div.dir),
        'RSI ' + r.toFixed(0) + (div && div.kind ? ' · ' + div.kind : ' · 无背离'));
    }
    /* 布林带宽：收窄=蓄势放大器，无方向；张口极端=趋势末段反向记小分 */
    var boll = bollWidthPct(cs);
    var squeeze = false;
    if (!boll) unknown('布林带宽', 'K线不足算带宽分位');
    else {
      squeeze = boll.percentile <= 15;
      var bs = boll.percentile >= 90 && chg != null ? -Math.sign(chg) * 0.4 : 0;
      add('布林带宽', bs, 8, squeeze || boll.percentile >= 90,
        '带宽' + boll.widthPct.toFixed(2) + '% · 历史分位' + boll.percentile +
        (squeeze ? '（收窄蓄势，方向待选）' : boll.percentile >= 90 ? '（张口极端）' : ''));
    }
    /* 量比：放量顺势 */
    var vr = volRatio(cs);
    if (vr == null) unknown('量比', '量数据不足');
    else {
      var vs = chg == null ? 0 : clamp((vr - 1) / 2, 0, 1) * Math.sign(chg) * 0.8;
      add('量比', vs, 10, vr >= 2.5,
        '量比' + vr.toFixed(1) + '倍（对前20根中位量，放量顺势）');
    }
    /* 均线偏离 ATR归一：偏离过大均值回归向 */
    if (cs.length < 55) unknown('均线偏离', 'K线不足55根');
    else {
      var ema = emaSeries(cs, 20), a = atr(cs);
      var dev = a > 0 ? (cs[cs.length - 1].close - ema[ema.length - 1]) / a : null;
      if (dev == null) unknown('均线偏离', 'ATR算不出');
      else add('均线偏离', clamp(-dev / 3, -1, 1), 12, Math.abs(dev) >= 2,
        '价偏离EMA20 ' + dev.toFixed(1) + '×ATR（≥2×ATR极端，均值回归向）');
    }
    /* 量价背离：价新高量萎缩=顶背离做空向；价新低量萎缩=底背离做多向 */
    if (cs.length < 60) unknown('量价背离', 'K线不足60根');
    else {
      var segA = cs.slice(-30), segB = cs.slice(-60, -30);
      var hiA = Math.max.apply(null, segA.map(function (c) { return c.high; }));
      var hiB = Math.max.apply(null, segB.map(function (c) { return c.high; }));
      var loA = Math.min.apply(null, segA.map(function (c) { return c.low; }));
      var loB = Math.min.apply(null, segB.map(function (c) { return c.low; }));
      var volA = segA.reduce(function (a, c) { return a + (num(c.volume) || 0); }, 0) / 30;
      var volB = segB.reduce(function (a, c) { return a + (num(c.volume) || 0); }, 0) / 30;
      var volChg = volB > 0 ? volA / volB : null;
      if (volChg == null) unknown('量价背离', '量数据不足');
      else if (hiA > hiB && volChg < 0.75)
        add('量价背离', -0.8, 12, true, '价创30根新高但均量缩至' + Math.round(volChg * 100) + '%（顶背离）');
      else if (loA < loB && volChg < 0.75)
        add('量价背离', 0.8, 12, true, '价创30根新低但均量缩至' + Math.round(volChg * 100) + '%（底背离，抛压衰竭）');
      else add('量价背离', 0, 12, false, '无量价背离（量比段' + volChg.toFixed(2) + '）');
    }
    /* CVD背离（近似）：用K线涨跌×量估算主动买卖差累积，标近似口径；
       价新高CVD走低=顶背离，价新低CVD抬高=底背离 */
    if (cs.length < 60) unknown('CVD背离', 'K线不足60根');
    else {
      function cvdSlope(seg) {
        var cvd = 0;
        seg.forEach(function (c) {
          var range = c.high - c.low;
          var pos = range > 0 ? (c.close - c.low) / range : 0.5;
          cvd += (pos * 2 - 1) * (num(c.volume) || 0);
        });
        return cvd;
      }
      var cvdA = cvdSlope(cs.slice(-30)), cvdB = cvdSlope(cs.slice(-60, -30));
      var hiA2 = Math.max.apply(null, cs.slice(-30).map(function (c) { return c.high; }));
      var hiB2 = Math.max.apply(null, cs.slice(-60, -30).map(function (c) { return c.high; }));
      var loA2 = Math.min.apply(null, cs.slice(-30).map(function (c) { return c.low; }));
      var loB2 = Math.min.apply(null, cs.slice(-60, -30).map(function (c) { return c.low; }));
      if (hiA2 > hiB2 && cvdA < cvdB * 0.5)
        add('CVD背离', -0.8, 12, true, '价新高但CVD(近似)走弱（顶背离，主动买跟不上）');
      else if (loA2 < loB2 && cvdA > cvdB + Math.abs(cvdB) * 0.5)
        add('CVD背离', 0.8, 12, true, '价新低但CVD(近似)抬高（底背离，主动卖衰竭）');
      else add('CVD背离', 0, 12, false, '无CVD背离（K线位置近似口径）');
    }
    /* VWAP偏离：近48根成交量加权均价，偏离过大均值回归向 */
    if (cs.length < 48) unknown('VWAP偏离', 'K线不足48根');
    else {
      var segV = cs.slice(-48), pv = 0, vv = 0;
      segV.forEach(function (c) {
        var tp = (c.high + c.low + c.close) / 3, v = num(c.volume) || 0;
        pv += tp * v; vv += v;
      });
      var vwap = vv > 0 ? pv / vv : null, aV = atr(cs);
      if (!vwap || !aV) unknown('VWAP偏离', '量或ATR不足');
      else {
        var devV = (cs[cs.length - 1].close - vwap) / aV;
        add('VWAP偏离', clamp(-devV / 3, -1, 1), 10, Math.abs(devV) >= 2,
          '价偏离48根VWAP ' + devV.toFixed(1) + '×ATR（≥2×ATR极端）');
      }
    }
    /* SMC结构（LuxAlgo类方法借鉴，不抄付费信号）：BOS/CHoCH/FVG/订单块/
       等高低扫荡/溢价折价/鲸鱼K线。90%准确宣称不信，成绩单验证。 */
    if (cs.length < 60) unknown('SMC结构', 'K线不足60根');
    else {
      var swHi = [], swLo = [];
      for (var si = 3; si < cs.length - 3; si++) {
        var isH = true, isL = true;
        for (var sj = si - 3; sj <= si + 3; sj++) {
          if (sj === si) continue;
          if (cs[sj].high >= cs[si].high) isH = false;
          if (cs[sj].low <= cs[si].low) isL = false;
        }
        if (isH) swHi.push({ price: cs[si].high, i: si });
        if (isL) swLo.push({ price: cs[si].low, i: si });
      }
      var lastC = cs[cs.length - 1], smcScore = 0, smcNotes = [], smcExtreme = false;
      var lastHi = swHi.length ? swHi[swHi.length - 1] : null;
      var lastLo = swLo.length ? swLo[swLo.length - 1] : null;
      var prevHi = swHi.length > 1 ? swHi[swHi.length - 2] : null;
      var prevLo = swLo.length > 1 ? swLo[swLo.length - 2] : null;
      /* BOS顺势突破 / CHoCH反转突破：收盘破最近摆动点 */
      if (lastHi && lastC.close > lastHi.price && cs.length - 1 - lastHi.i <= 12) {
        var chochUp = prevLo && lastLo && lastLo.price < prevLo.price;
        smcScore += chochUp ? 0.7 : 0.5; smcExtreme = true;
        smcNotes.push((chochUp ? 'CHoCH向上反转突破' : 'BOS向上突破') + '摆动高点');
      }
      if (lastLo && lastC.close < lastLo.price && cs.length - 1 - lastLo.i <= 12) {
        var chochDn = prevHi && lastHi && lastHi.price > prevHi.price;
        smcScore -= chochDn ? 0.7 : 0.5; smcExtreme = true;
        smcNotes.push((chochDn ? 'CHoCH向下反转突破' : 'BOS向下突破') + '摆动低点');
      }
      /* 等高/等低流动性扫荡：刺穿等高收回=扫空头止损后反转做空向 */
      function equalSweep(arr, isHigh) {
        for (var a = arr.length - 1; a >= 1; a--)
          for (var b = a - 1; b >= Math.max(0, a - 4); b--)
            if (Math.abs(arr[a].price - arr[b].price) / arr[a].price < 0.0015)
              return arr[a].price;
        return null;
      }
      var eqHi = equalSweep(swHi, true), eqLo = equalSweep(swLo, false);
      var recent6 = cs.slice(-6);
      if (eqHi && recent6.some(function (c) { return c.high > eqHi && c.close < eqHi; })) {
        smcScore -= 0.6; smcExtreme = true; smcNotes.push('等高流动性已扫荡收回');
      }
      if (eqLo && recent6.some(function (c) { return c.low < eqLo && c.close > eqLo; })) {
        smcScore += 0.6; smcExtreme = true; smcNotes.push('等低流动性已扫荡收回');
      }
      /* FVG失衡区：三根K线缺口未回补，价格在缺口附近 */
      var fvgDir = 0;
      for (var fi = cs.length - 20; fi < cs.length - 2; fi++) {
        if (fi < 0) continue;
        if (cs[fi + 2].low > cs[fi].high && lastC.close >= cs[fi].high &&
            lastC.close <= cs[fi + 2].low * 1.01) fvgDir = 1;
        if (cs[fi + 2].high < cs[fi].low && lastC.close <= cs[fi].low &&
            lastC.close >= cs[fi + 2].high * 0.99) fvgDir = -1;
      }
      if (fvgDir) { smcScore += fvgDir * 0.4; smcNotes.push(fvgDir > 0 ? '看涨FVG回补区' : '看跌FVG回补区'); }
      /* 订单块：大实体突破前的反向K线区，价格回踩 */
      var obDir = 0;
      for (var oi2 = cs.length - 30; oi2 < cs.length - 1; oi2++) {
        if (oi2 < 1) continue;
        var body = Math.abs(cs[oi2].close - cs[oi2].open);
        var aOb = atr(cs.slice(0, oi2 + 1));
        if (!aOb || body < aOb * 1.2) continue;
        if (cs[oi2].close > cs[oi2].open && cs[oi2 - 1].close < cs[oi2 - 1].open &&
            lastC.low <= cs[oi2 - 1].high && lastC.close >= cs[oi2 - 1].low) obDir = 1;
        if (cs[oi2].close < cs[oi2].open && cs[oi2 - 1].close > cs[oi2 - 1].open &&
            lastC.high >= cs[oi2 - 1].low && lastC.close <= cs[oi2 - 1].high) obDir = -1;
      }
      if (obDir) { smcScore += obDir * 0.4; smcNotes.push(obDir > 0 ? '回踩看涨订单块' : '反抽看跌订单块'); }
      /* 溢价/折价：近100根区间位置 */
      var seg100 = cs.slice(-100);
      var hi100 = Math.max.apply(null, seg100.map(function (c) { return c.high; }));
      var lo100 = Math.min.apply(null, seg100.map(function (c) { return c.low; }));
      var posPct = hi100 > lo100 ? (lastC.close - lo100) / (hi100 - lo100) * 100 : 50;
      if (posPct >= 85) { smcScore -= 0.3; smcNotes.push('溢价区' + Math.round(posPct) + '%分位'); }
      else if (posPct <= 15) { smcScore += 0.3; smcNotes.push('折价区' + Math.round(posPct) + '%分位'); }
      /* 鲸鱼K线：量>200%中位且大实体 */
      var volsW = cs.slice(-21, -1).map(function (c) { return num(c.volume) || 0; })
        .filter(function (v) { return v > 0; }).sort(function (a, b) { return a - b; });
      var medW = volsW.length ? volsW[Math.floor(volsW.length / 2)] : 0;
      var lastVol = num(lastC.volume) || 0;
      if (medW > 0 && lastVol > medW * 2) {
        var whaleDir = lastC.close >= lastC.open ? 1 : -1;
        smcScore += whaleDir * 0.5; smcExtreme = true;
        smcNotes.push('鲸鱼K线量' + Math.round(lastVol / medW * 100) + '%中位' +
          (whaleDir > 0 ? '阳线' : '阴线'));
      }
      add('SMC结构', clamp(smcScore, -1, 1), 14, smcExtreme,
        smcNotes.length ? smcNotes.join(' · ') : '无BOS/CHoCH/扫荡/FVG/订单块触发，区间位置' + Math.round(posPct) + '%');
    }
    /* 插针确认：与插针版块同源证据 */
    if (!inp.wick) add('插针确认', 0, 8, false, '近端无确认插针');
    else add('插针确认', (inp.wick.kind === '下插针' ? 1 : -1) *
      clamp((inp.wick.score || 50) / 100, 0.3, 1), 8, true,
      inp.wick.kind + '证据分' + inp.wick.score);
    var known = parts.filter(function (p) { return p.signed != null; });
    var wSum = known.reduce(function (a, p) { return a + p.weight; }, 0);
    var net = wSum ? known.reduce(function (a, p) {
      return a + p.signed * p.weight; }, 0) / wSum : 0;
    var extremes = known.filter(function (p) { return p.extreme; });
    /* 有方向的极端才算数：布林收窄 signed=0 是蓄势放大器、无方向，不凑数 */
    var dirExtremes = extremes.filter(function (p) { return p.signed !== 0; });
    var dirSign = net > 0.08 ? 1 : net < -0.08 ? -1 : 0;
    var sameDir = dirExtremes.filter(function (p) {
      return dirSign !== 0 && Math.sign(p.signed) === dirSign;
    }).length;
    var score = Math.round(clamp(Math.abs(net) * 130 +
      dirExtremes.length * 4 + (squeeze ? 6 : 0), 0, 100));
    var resonant = sameDir >= 3 && dirSign !== 0 &&
      sameDir / Math.max(1, dirExtremes.length) >= 0.7;
    return { score: score, dir: dirSign > 0 ? '做多' : dirSign < 0 ? '做空' : '中性',
      resonant: resonant, extremeCount: extremes.length,
      directionalExtremeCount: dirExtremes.length, sameDir: sameDir,
      squeeze: squeeze, parts: parts, unknowns: unknowns,
      coverage: known.length + '/' + parts.length,
      note: resonant ? '极端共振：' + sameDir + '个同向极端因子（有方向极端共' +
          dirExtremes.length + '个，同向占比≥70%；布林收窄无方向不凑数），' +
          '证据分非胜率，只提醒不下单，山寨只做空规矩不变'
        : '未达共振（需同向极端≥3个且同向占比≥70%，布林收窄 signed=0 不凑数；' +
          '当前同向极端' + sameDir + '个），单指标极端不判方向' };
  }
  /* ── 周期仪表盘 ── */
  var CYCLE_DEFS = [
    { key: 'mvrv', name: 'MVRV', desc: '市值/已实现市值：<1全网浮亏底部区，>3.5历史顶部区',
      zones: [[1, '底部区', 5], [1.5, '偏低', 25], [2.2, '中性', 50], [3, '偏热', 75], [99, '顶部区', 95]] },
    { key: 'nupl', name: 'NUPL', desc: '净未实现盈亏比：<0投降区，>0.75狂热区',
      zones: [[0, '投降区', 5], [0.25, '希望区', 30], [0.5, '乐观区', 55], [0.75, '信仰区', 80], [99, '狂热区', 96]] },
    { key: 'sopr', name: 'SOPR', desc: '花费产出利润比：<1割肉离场，>1.05获利了结',
      zones: [[0.95, '深度割肉', 8], [1, '割肉区', 25], [1.03, '中性', 50], [1.08, '获利了结', 75], [99, '派发区', 92]] },
    { key: 'puell', name: 'Puell倍数', desc: '矿工日收入/365日均值：<0.5矿工投降底，>4顶部',
      zones: [[0.5, '矿工投降', 6], [1, '偏低', 28], [2, '中性', 52], [4, '偏热', 78], [99, '顶部区', 95]] },
    { key: 'mayer', name: 'Mayer倍数', desc: '价格/200日均线：<0.8低估，>2.4历史顶部',
      zones: [[0.8, '低估区', 8], [1, '偏低', 30], [1.5, '中性', 55], [2.4, '偏热', 82], [99, '顶部区', 96]] },
    { key: 'fng', name: '恐惧贪婪', desc: 'alternative.me情绪指数：<25极度恐惧，>75极度贪婪',
      zones: [[25, '极度恐惧', 10], [45, '恐惧', 32], [55, '中性', 50], [75, '贪婪', 72], [101, '极度贪婪', 92]] },
    { key: 'basis', name: '基差(永续溢价)', desc: 'HL永续对现货的瞬时溢价%（即时偏离，不是%/8h资金费）：极正多头拥挤，极负空头拥挤',
      zones: [[-0.02, '空头拥挤', 15], [0.005, '中性', 45], [0.03, '偏热', 65], [0.08, '多头拥挤', 85], [99, '极端拥挤', 96]] }
  ];
  function cycleZone(def, value) {
    if (value == null) return null;
    for (var i = 0; i < def.zones.length; i++)
      if (value < def.zones[i][0])
        return { label: def.zones[i][1], score: def.zones[i][2] };
    var last = def.zones[def.zones.length - 1];
    return { label: last[1], score: last[2] };
  }
  /* parseSeries(arr, field): bitcoin-data 格式 [{d,unixTs,<field>}] 取最新 */
  function parseSeries(arr, field) {
    if (!Array.isArray(arr) || !arr.length) return null;
    for (var i = arr.length - 1; i >= 0; i--) {
      var v = num(arr[i] && arr[i][field]);
      if (v != null) return { value: v, date: arr[i].d || null,
        at: arr[i].unixTs ? arr[i].unixTs * 1000 : null };
    }
    return null;
  }
  function cycleComposite(items) {
    var known = (items || []).filter(function (x) { return x && x.score != null; });
    /* 已知指标<3 标数据不足不定性：1-2个指标的平均不能代表周期位置，
       不给周期分、不说底部/顶部区（单指标卡本身仍可看） */
    if (known.length < 3)
      return { score: null, label: '数据不足', insufficient: true,
        knownCount: known.length,
        coverage: known.length + '/' + (items || []).length,
        note: '周期指标只拿到' + known.length + '个（需≥3个才合成），' +
          '数据不足不定性：不给周期分、不判底部/顶部区' };
    var score = Math.round(known.reduce(function (a, x) { return a + x.score; }, 0) / known.length);
    var label = score < 20 ? '底部区' : score < 40 ? '偏低区' : score < 60 ? '中性区'
      : score < 80 ? '偏热区' : '顶部区';
    return { score: score, label: label, insufficient: false,
      knownCount: known.length,
      coverage: known.length + '/' + (items || []).length,
      note: '周期分0=历史底部区 100=历史顶部区，' + known.length + '个指标平均；' +
        '是周期位置不是买卖信号，底部区也能继续跌、顶部区也能继续涨' };
  }
  var api = { VERSION: VERSION, resonance: resonance, CYCLE_DEFS: CYCLE_DEFS,
    cycleZone: cycleZone, parseSeries: parseSeries, cycleComposite: cycleComposite,
    _rsi: rsi, _boll: bollWidthPct };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  g.CRExtreme = api;
})(typeof window !== 'undefined' ? window : globalThis);
