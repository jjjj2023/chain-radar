/*
 * 链上雷达 ChainRadar — TVPro 逻辑模块 v3.8 (js/tvpro.js)
 *
 * 原创实现，纯逻辑、零依赖、无 DOM：浏览器全局 window.TVPro +
 * Node module.exports 双兼容，供 chart.js/app.js 后续接入，也可单测。
 *
 * 数据约定（与 chart.js 对齐）:
 *   candle: {time,open,high,low,close,volume} 或短字段 {t,o,h,l,c,v}，
 *           也接受数组 [time,open,high,low,close,volume]。
 *   drawing: {id,type,points:[{time,price},...]}，
 *           type: trend|hline|ray|fib|rect（别名 trendline/horizontal/
 *           fibonacci/rectangle 等自动归一）。
 *   指标序列与输入等长，预热期为 null；默认参数与 chart.js 一致
 *   （MACD 12/26/9 柱 ×2、KDJ 9/3/3、RSI/ATR 14、BOLL 20/2）。
 *
 * 五块能力:
 *   1) indicators  MA/EMA/RSI/MACD/BOLL/KDJ/ATR/VWAP，参数可调
 *   2) drawings    几何、斐波那契价位、序列化、命中、价格穿越判定
 *   3) crosshair   十字光标读数 + 惯性滚动速度衰减
 *   4) alerts      价格/RSI/MACD/均线/画线警报，AND/OR、冷却去重、历史
 *   5) backtest    均线交叉/RSI 反转/MACD 轻量回测（仅模拟参考）
 */
(function (global) {
  'use strict';

  var VERSION = '3.12';
  var FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
  var BACKTEST_DISCLAIMER = '仅模拟参考，不构成投资建议；历史回测不代表未来收益';

  /* ================= 基础工具 ================= */

  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v) {
    if (v == null || v === '') return null;
    var n = +v;
    return isFinite(n) ? n : null;
  }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function isPlainObj(v) { return v != null && typeof v === 'object' && !Array.isArray(v); }

  // 周期参数校验：正整数，非法抛 RangeError（调用方传错应尽早暴露）
  function periodOf(v, fallback, name) {
    var p = v == null ? fallback : Math.floor(+v);
    if (!isFinite(p) || p < 1) throw new RangeError((name || 'period') + ' 必须是正整数');
    return p;
  }
  // 指标入参既可传周期数字，也可传参数对象
  function optsOf(arg, key) {
    if (arg == null) return {};
    if (typeof arg === 'number') { var o = {}; o[key || 'period'] = arg; return o; }
    return arg;
  }

  /* ================= 蜡烛归一 ================= */

  function normalizeCandle(d) {
    if (!d) return null;
    var t, o, h, l, c, v;
    if (Array.isArray(d)) {
      t = num(d[0]); o = num(d[1]); h = num(d[2]); l = num(d[3]); c = num(d[4]); v = num(d[5]);
    } else {
      t = num(d.time != null ? d.time : d.t);
      o = num(d.open != null ? d.open : d.o);
      h = num(d.high != null ? d.high : d.h);
      l = num(d.low != null ? d.low : d.l);
      c = num(d.close != null ? d.close : d.c);
      v = num(d.volume != null ? d.volume : d.v);
    }
    if (t == null || o == null || h == null || l == null || c == null) return null;
    if (h < l) { var tmp = h; h = l; l = tmp; }
    return { time: t, open: o, high: h, low: l, close: c, volume: v || 0 };
  }

  // 升序排序 + 同时间戳保留最后一条（实时更新同一根 K 线）
  function normalizeCandles(list) {
    if (!Array.isArray(list)) return [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var c = normalizeCandle(list[i]);
      if (c) out.push(c);
    }
    out.sort(function (a, b) { return a.time - b.time; });
    var dedup = [];
    for (var j = 0; j < out.length; j++) {
      if (dedup.length && dedup[dedup.length - 1].time === out[j].time) {
        dedup[dedup.length - 1] = out[j];
      } else dedup.push(out[j]);
    }
    return dedup;
  }

  // 从蜡烛或纯数值数组抽取数值序列；source: close|open|high|low|hl2|hlc3|ohlc4
  function valuesOf(input, source) {
    if (!Array.isArray(input)) return [];
    if (!input.length) return [];
    if (typeof input[0] === 'number' || input[0] == null) {
      return input.map(function (v) { return num(v); });
    }
    var cs = normalizeCandles(input);
    return cs.map(function (c) {
      switch (source) {
        case 'open': return c.open;
        case 'high': return c.high;
        case 'low': return c.low;
        case 'hl2': return (c.high + c.low) / 2;
        case 'hlc3': return (c.high + c.low + c.close) / 3;
        case 'ohlc4': return (c.open + c.high + c.low + c.close) / 4;
        default: return c.close;
      }
    });
  }
  function candlesOf(input) {
    return Array.isArray(input) && input.length && typeof input[0] !== 'number'
      ? normalizeCandles(input) : [];
  }

  /* ================= 1) 指标库 ================= */

  // MA 简单移动平均；ma(values|candles, period|{period,source})
  function ma(input, arg) {
    var o = optsOf(arg), p = periodOf(o.period, 20);
    var vs = valuesOf(input, o.source), out = new Array(vs.length);
    var sum = 0, valid = 0;
    for (var i = 0; i < vs.length; i++) {
      if (vs[i] != null) { sum += vs[i]; valid++; }
      if (i >= p && vs[i - p] != null) { sum -= vs[i - p]; valid--; }
      out[i] = (i >= p - 1 && valid === p) ? sum / p : null;
    }
    return out;
  }

  // EMA 指数移动平均：前 period 个有效值 SMA 作种子，k=2/(n+1) 递推
  // opts.seed: 'sma'（默认）|'first'（首值作种子，无预热）
  function ema(input, arg) {
    var o = optsOf(arg), p = periodOf(o.period, 12);
    var vs = valuesOf(input, o.source), out = new Array(vs.length);
    var k = 2 / (p + 1), cur = null, seedSum = 0, seedCount = 0;
    for (var i = 0; i < vs.length; i++) {
      if (vs[i] == null) { out[i] = null; continue; }
      if (cur == null) {
        if (o.seed === 'first') cur = vs[i];
        else {
          seedSum += vs[i]; seedCount++;
          if (seedCount < p) { out[i] = null; continue; }
          cur = seedSum / p;
        }
      } else cur = vs[i] * k + cur * (1 - k);
      out[i] = cur;
    }
    return out;
  }

  // RSI Wilder 平滑；全平盘为中性 50，只涨 100、只跌 0
  function rsi(input, arg) {
    var o = optsOf(arg), p = periodOf(o.period, 14);
    var vs = valuesOf(input, o.source), out = new Array(vs.length);
    var i;
    for (i = 0; i < vs.length; i++) out[i] = null;
    // 跳过头部 null，取连续有效段
    var start = 0;
    while (start < vs.length && vs[start] == null) start++;
    if (vs.length - start <= p) return out;
    var gain = 0, loss = 0, diff;
    for (i = start + 1; i <= start + p; i++) {
      if (vs[i] == null || vs[i - 1] == null) return out;
      diff = vs[i] - vs[i - 1];
      if (diff > 0) gain += diff; else loss -= diff;
    }
    gain /= p; loss /= p;
    out[start + p] = rsiFrom(gain, loss);
    for (i = start + p + 1; i < vs.length; i++) {
      if (vs[i] == null || vs[i - 1] == null) { out[i] = null; continue; }
      diff = vs[i] - vs[i - 1];
      gain = (gain * (p - 1) + (diff > 0 ? diff : 0)) / p;
      loss = (loss * (p - 1) + (diff < 0 ? -diff : 0)) / p;
      out[i] = rsiFrom(gain, loss);
    }
    return out;
  }
  function rsiFrom(gain, loss) {
    if (loss === 0) return gain === 0 ? 50 : 100;
    return 100 - 100 / (1 + gain / loss);
  }

  // MACD：macd(input,{fast:12,slow:26,signal:9,histFactor:2,source})
  // 返回 {dif,dea,hist}；hist=(dif-dea)*histFactor（国内习惯 ×2，可设 1）
  function macd(input, arg) {
    var o = isPlainObj(arg) ? arg : {};
    var fast = periodOf(o.fast, 12, 'fast'), slow = periodOf(o.slow, 26, 'slow');
    var signal = periodOf(o.signal, 9, 'signal');
    var histFactor = o.histFactor == null ? 2 : +o.histFactor;
    if (!isFinite(histFactor)) throw new RangeError('histFactor 必须是数字');
    var vs = valuesOf(input, o.source);
    var ef = ema(vs, fast), es = ema(vs, slow);
    var dif = vs.map(function (_, i) {
      return (ef[i] != null && es[i] != null) ? ef[i] - es[i] : null;
    });
    var dea = ema(dif, signal);
    var hist = dif.map(function (d, i) {
      return (d != null && dea[i] != null) ? (d - dea[i]) * histFactor : null;
    });
    return { dif: dif, dea: dea, hist: hist };
  }

  // BOLL：boll(input,{period:20,mult:2,source}) -> {mid,upper,lower,pctB,bandwidth}
  function boll(input, arg) {
    var o = optsOf(arg), p = periodOf(o.period, 20);
    var mult = o.mult == null ? 2 : +o.mult;
    if (!isFinite(mult) || mult < 0) throw new RangeError('mult 必须是非负数字');
    var vs = valuesOf(input, o.source), n = vs.length;
    var mid = new Array(n), upper = new Array(n), lower = new Array(n);
    var pctB = new Array(n), bandwidth = new Array(n);
    var sum = 0, sumSq = 0, valid = 0;
    for (var i = 0; i < n; i++) {
      if (vs[i] != null) { sum += vs[i]; sumSq += vs[i] * vs[i]; valid++; }
      if (i >= p && vs[i - p] != null) {
        sum -= vs[i - p]; sumSq -= vs[i - p] * vs[i - p]; valid--;
      }
      if (i < p - 1 || valid !== p) {
        mid[i] = upper[i] = lower[i] = pctB[i] = bandwidth[i] = null; continue;
      }
      var mean = sum / p;
      var variance = sumSq / p - mean * mean;
      var sd = Math.sqrt(variance > 0 ? variance : 0);
      mid[i] = mean; upper[i] = mean + mult * sd; lower[i] = mean - mult * sd;
      pctB[i] = upper[i] > lower[i] ? (vs[i] - lower[i]) / (upper[i] - lower[i]) : 0.5;
      bandwidth[i] = mean !== 0 ? (upper[i] - lower[i]) / Math.abs(mean) * 100 : null;
    }
    return { mid: mid, upper: upper, lower: lower, pctB: pctB, bandwidth: bandwidth };
  }

  // KDJ：kdj(candles,{period:9,m1:3,m2:3}) -> {k,d,j}，K/D 初值 50
  function kdj(candles, arg) {
    var o = optsOf(arg), p = periodOf(o.period, 9);
    var m1 = periodOf(o.m1, 3, 'm1'), m2 = periodOf(o.m2, 3, 'm2');
    var cs = candlesOf(candles), n = cs.length;
    var K = new Array(n), D = new Array(n), J = new Array(n);
    var k = 50, d = 50;
    for (var i = 0; i < n; i++) {
      if (i < p - 1) { K[i] = D[i] = J[i] = null; continue; }
      var hh = -Infinity, ll = Infinity;
      for (var j = i - p + 1; j <= i; j++) {
        if (cs[j].high > hh) hh = cs[j].high;
        if (cs[j].low < ll) ll = cs[j].low;
      }
      var rsv = hh === ll ? 50 : (cs[i].close - ll) / (hh - ll) * 100;
      k = ((m1 - 1) * k + rsv) / m1;
      d = ((m2 - 1) * d + k) / m2;
      K[i] = k; D[i] = d; J[i] = 3 * k - 2 * d;
    }
    return { k: K, d: D, j: J };
  }

  // ATR Wilder：atr(candles,{period:14})，首值=前 period 个 TR 均值
  function atr(candles, arg) {
    var o = optsOf(arg), p = periodOf(o.period, 14);
    var cs = candlesOf(candles), n = cs.length, out = new Array(n), i;
    for (i = 0; i < n; i++) out[i] = null;
    if (n <= p) return out;
    function tr(idx) {
      var c = cs[idx], pc = cs[idx - 1].close;
      return Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
    }
    var sum = 0;
    for (i = 1; i <= p; i++) sum += tr(i);
    var cur = sum / p;
    out[p] = cur;
    for (i = p + 1; i < n; i++) {
      cur = (cur * (p - 1) + tr(i)) / p;
      out[i] = cur;
    }
    return out;
  }

  // VWAP：vwap(candles,{period:0,anchor:'none'|'day',anchorIndex})
  //   默认全序列累计典型价加权；period>0 为滚动窗口；
  //   anchor:'day' 按 UTC 日重置；anchorIndex 从该根起累计（之前 null）。
  //   无成交量时退化为典型价均值，避免假 0。
  function vwap(candles, arg) {
    var o = optsOf(arg);
    var cs = candlesOf(candles), n = cs.length, out = new Array(n);
    var p = o.period ? periodOf(o.period, 0) : 0;
    var anchorIndex = o.anchorIndex == null ? 0 : Math.max(0, Math.floor(+o.anchorIndex) || 0);
    var pv = 0, vol = 0, tpSum = 0, count = 0, curDay = null;
    var window = []; // 滚动模式的 {pv,vol,tp}
    for (var i = 0; i < n; i++) {
      if (i < anchorIndex) { out[i] = null; continue; }
      var c = cs[i], tp = (c.high + c.low + c.close) / 3, v = c.volume || 0;
      if (p > 0) {
        window.push({ pv: tp * v, vol: v, tp: tp });
        pv += tp * v; vol += v; tpSum += tp; count++;
        if (window.length > p) {
          var old = window.shift();
          pv -= old.pv; vol -= old.vol; tpSum -= old.tp; count--;
        }
      } else {
        if (o.anchor === 'day') {
          var day = Math.floor(c.time / 86400000);
          if (curDay !== day) { curDay = day; pv = 0; vol = 0; tpSum = 0; count = 0; }
        }
        pv += tp * v; vol += v; tpSum += tp; count++;
      }
      out[i] = vol > 0 ? pv / vol : (count ? tpSum / count : null);
    }
    return out;
  }

  // 一次算全套：computeIndicators(candles,{ma:[7,25],ema:[12,26],rsi:14,
  //   macd:{...},boll:{...},kdj:{...},atr:14,vwap:{...}}) 只算配置里有的；
  //   不传 config 时按 chart.js 默认全算。
  function computeIndicators(candles, config) {
    var cs = normalizeCandles(candles);
    var cfg = config || {
      ma: [7, 25, 99], ema: [12, 26], rsi: 14, macd: {}, boll: {},
      kdj: {}, atr: 14, vwap: {}
    };
    var out = {};
    if (cfg.ma) {
      out.ma = {};
      (Array.isArray(cfg.ma) ? cfg.ma : [cfg.ma]).forEach(function (p) {
        out.ma['ma' + p] = ma(cs, p);
      });
    }
    if (cfg.ema) {
      out.ema = {};
      (Array.isArray(cfg.ema) ? cfg.ema : [cfg.ema]).forEach(function (p) {
        out.ema['ema' + p] = ema(cs, p);
      });
    }
    if (cfg.rsi != null && cfg.rsi !== false) out.rsi = rsi(cs, cfg.rsi === true ? 14 : cfg.rsi);
    if (cfg.macd != null && cfg.macd !== false) out.macd = macd(cs, cfg.macd === true ? {} : cfg.macd);
    if (cfg.boll != null && cfg.boll !== false) out.boll = boll(cs, cfg.boll === true ? {} : cfg.boll);
    if (cfg.kdj != null && cfg.kdj !== false) out.kdj = kdj(cs, cfg.kdj === true ? {} : cfg.kdj);
    if (cfg.atr != null && cfg.atr !== false) out.atr = atr(cs, cfg.atr === true ? 14 : cfg.atr);
    if (cfg.vwap != null && cfg.vwap !== false) out.vwap = vwap(cs, cfg.vwap === true ? {} : cfg.vwap);
    return out;
  }

  // 交叉判定：a 上穿 b（前一根 a<=b 且当前 a>b），支持数值或序列末两点
  function crossState(aPrev, aCurr, bPrev, bCurr) {
    if (![aPrev, aCurr, bPrev, bCurr].every(isNum)) return null;
    if (aPrev <= bPrev && aCurr > bCurr) return 'up';
    if (aPrev >= bPrev && aCurr < bCurr) return 'down';
    return null;
  }
  function lastCross(seriesA, seriesB) {
    var n = Math.min(seriesA.length, seriesB.length);
    if (n < 2) return null;
    return crossState(seriesA[n - 2], seriesA[n - 1], seriesB[n - 2], seriesB[n - 1]);
  }

  /* ================= 2) 画线几何 ================= */

  var DRAWING_TYPES = ['trend', 'hline', 'ray', 'fib', 'rect'];
  var DRAWING_ALIASES = {
    trend: 'trend', trendline: 'trend', line: 'trend', segment: 'trend',
    hline: 'hline', horizontal: 'hline', horizontalline: 'hline', price: 'hline',
    ray: 'ray', fib: 'fib', fibonacci: 'fib', retracement: 'fib',
    rect: 'rect', rectangle: 'rect', box: 'rect', zone: 'rect'
  };
  var drawingSeq = 1;

  function normalizeDrawingType(type) {
    if (!type) return null;
    var key = String(type).toLowerCase().replace(/[\s_-]/g, '');
    return DRAWING_ALIASES[key] || null;
  }
  function normalizePoint(p) {
    if (!p) return null;
    if (Array.isArray(p)) {
      var at = num(p[0]), ap = num(p[1]);
      return (at != null && ap != null) ? { time: at, price: ap } : null;
    }
    var t = num(p.time != null ? p.time : p.t);
    var price = num(p.price != null ? p.price : p.p);
    return (t != null && price != null) ? { time: t, price: price } : null;
  }
  function pointsNeeded(type) { return type === 'hline' ? 1 : 2; }

  // 归一单个画线：非法返回 null；保留 id/style/meta（浅拷贝）
  function normalizeDrawing(d) {
    if (!isPlainObj(d)) return null;
    var type = normalizeDrawingType(d.type);
    if (!type || !Array.isArray(d.points)) return null;
    var pts = d.points.map(normalizePoint).filter(Boolean);
    if (pts.length < pointsNeeded(type)) return null;
    pts = pts.slice(0, pointsNeeded(type));
    // 趋势线/射线两点重合无方向，视为非法
    if ((type === 'trend' || type === 'ray') &&
        pts[0].time === pts[1].time && pts[0].price === pts[1].price) return null;
    var out = {
      id: d.id != null ? String(d.id) : 'tv' + (drawingSeq++),
      type: type,
      points: pts
    };
    if (isPlainObj(d.style)) out.style = Object.assign({}, d.style);
    if (isPlainObj(d.meta)) out.meta = Object.assign({}, d.meta);
    if (d.symbol != null) out.symbol = String(d.symbol);
    return out;
  }
  function validateDrawing(d) { return normalizeDrawing(d) != null; }

  function createDrawing(type, points, opts) {
    opts = opts || {};
    var d = normalizeDrawing({
      id: opts.id, type: type, points: points,
      style: opts.style, meta: opts.meta, symbol: opts.symbol
    });
    if (!d) throw new TypeError('createDrawing: 类型或点位非法 (' + type + ')');
    return d;
  }
  function cloneDrawing(d) {
    var n = normalizeDrawing(d);
    return n ? JSON.parse(JSON.stringify(n)) : null;
  }
  function moveDrawing(d, deltaTime, deltaPrice) {
    var n = normalizeDrawing(d);
    if (!n) return null;
    var dt = num(deltaTime) || 0, dp = num(deltaPrice) || 0;
    n.points = n.points.map(function (p) {
      return { time: p.time + dt, price: p.price + dp };
    });
    return n;
  }

  // 序列化：{version:1,drawings:[...]} 的 JSON 字符串，便于 localStorage 保存
  function serializeDrawings(list) {
    var clean = (Array.isArray(list) ? list : []).map(normalizeDrawing).filter(Boolean);
    return JSON.stringify({ version: 1, drawings: clean });
  }
  // 恢复：接受字符串/对象/裸数组（兼容 chart.js 旧格式），非法条目过滤
  function deserializeDrawings(raw) {
    var data = raw;
    if (typeof raw === 'string') {
      if (!raw.trim()) return [];
      try { data = JSON.parse(raw); } catch (e) { return []; }
    }
    var arr = Array.isArray(data) ? data
      : (data && Array.isArray(data.drawings) ? data.drawings : []);
    return arr.map(normalizeDrawing).filter(Boolean);
  }

  // 斐波那契价位：fibLevels(drawing) 或 fibLevels(price0, price1, levels?)
  // price = p0 + (p1-p0)*level，与 chart.js 画法一致
  function fibLevels(a, b, levels) {
    var p0, p1;
    if (isPlainObj(a)) {
      var d = normalizeDrawing(a);
      if (!d || d.points.length < 2) return [];
      p0 = d.points[0].price; p1 = d.points[1].price;
      if (Array.isArray(b)) levels = b;
    } else { p0 = num(a); p1 = num(b); }
    if (p0 == null || p1 == null) return [];
    var lvs = Array.isArray(levels) && levels.length ? levels : FIB_LEVELS;
    return lvs.map(function (lv) {
      return { level: lv, price: p0 + (p1 - p0) * lv, label: (+lv).toFixed(3) };
    });
  }

  function rectBounds(d) {
    var n = normalizeDrawing(d);
    if (!n || n.type !== 'rect') return null;
    var a = n.points[0], b = n.points[1];
    return {
      timeStart: Math.min(a.time, b.time), timeEnd: Math.max(a.time, b.time),
      priceLow: Math.min(a.price, b.price), priceHigh: Math.max(a.price, b.price)
    };
  }

  // 包围盒：ray/fib 向右无界时 timeEnd=null
  function drawingBounds(d) {
    var n = normalizeDrawing(d);
    if (!n) return null;
    if (n.type === 'rect') return rectBounds(n);
    var times = n.points.map(function (p) { return p.time; });
    var prices = n.points.map(function (p) { return p.price; });
    if (n.type === 'fib') {
      prices = fibLevels(n).map(function (x) { return x.price; });
    }
    return {
      timeStart: Math.min.apply(null, times),
      timeEnd: (n.type === 'ray' || n.type === 'fib' || n.type === 'hline')
        ? null : Math.max.apply(null, times),
      priceLow: Math.min.apply(null, prices),
      priceHigh: Math.max.apply(null, prices)
    };
  }

  // 画线在某时刻的价格（线本身的位置）：
  //   hline 恒定；trend 段内插值、段外 null；ray 从锚点沿方向外推
  //   （锚点之前 null）；fib/rect 无单一价格返回 null（用 fibLevels/rectBounds）
  function drawingPriceAt(d, time) {
    var n = normalizeDrawing(d), t = num(time);
    if (!n || t == null) return null;
    if (n.type === 'hline') return n.points[0].price;
    if (n.type !== 'trend' && n.type !== 'ray') return null;
    var a = n.points[0], b = n.points[1];
    if (a.time === b.time) return null; // 竖直方向无函数值
    var ratio = (t - a.time) / (b.time - a.time);
    if (n.type === 'trend' && (ratio < 0 || ratio > 1)) return null;
    if (n.type === 'ray' && ratio < 0) return null;
    return a.price + (b.price - a.price) * ratio;
  }

  function distToSegment(px, py, x1, y1, x2, y2) {
    var dx = x2 - x1, dy = y2 - y1, len2 = dx * dx + dy * dy;
    var t = len2 ? clamp(((px - x1) * dx + (py - y1) * dy) / len2, 0, 1) : 0;
    var ex = x1 + t * dx - px, ey = y1 + t * dy - py;
    return Math.sqrt(ex * ex + ey * ey);
  }

  /*
   * 命中检测 hitTestDrawing(drawing, point, geom)
   * 屏幕模式: point={x,y}; geom={tol=8,left,plotW,paneY,paneH,
   *   points:[{x,y}...] 或 xOfTime(time)/yOfPrice(price) 函数,
   *   fibExtend=true, rectInterior=true}
   * 数据模式: point={time,price}; geom={timeTol,priceTol,fibExtend,rectInterior}
   *   （归一化坐标距离 <=1 视为命中）
   */
  function hitTestDrawing(d, point, geom) {
    var n = normalizeDrawing(d);
    if (!n || !point) return false;
    geom = geom || {};
    if (isNum(point.x) && isNum(point.y)) return hitScreen(n, point, geom);
    var pt = normalizePoint(point);
    if (pt) return hitData(n, pt, geom);
    return false;
  }

  function screenPoints(n, geom) {
    if (Array.isArray(geom.points) && geom.points.length >= n.points.length) {
      return geom.points;
    }
    if (typeof geom.xOfTime === 'function' && typeof geom.yOfPrice === 'function') {
      return n.points.map(function (p) {
        return { x: geom.xOfTime(p.time), y: geom.yOfPrice(p.price) };
      });
    }
    return null;
  }

  function hitScreen(n, point, geom) {
    var pts = screenPoints(n, geom);
    if (!pts) return false;
    var tol = geom.tol != null ? geom.tol : 8;
    var left = geom.left || 0, plotW = geom.plotW != null ? geom.plotW : Infinity;
    var paneY = geom.paneY || 0, paneH = geom.paneH != null ? geom.paneH : Infinity;
    var x = point.x, y = point.y;
    if (n.type === 'hline') {
      return Math.abs(y - pts[0].y) <= tol && x >= left - tol && x <= left + plotW + tol;
    }
    if (pts.length < 2) return false;
    if (n.type === 'trend') {
      return distToSegment(x, y, pts[0].x, pts[0].y, pts[1].x, pts[1].y) <= tol;
    }
    if (n.type === 'ray') {
      var dx = pts[1].x - pts[0].x, dy = pts[1].y - pts[0].y;
      var len = Math.sqrt(dx * dx + dy * dy);
      if (!len) return false;
      var scale = ((isFinite(plotW) ? plotW : 2000) + (isFinite(paneH) ? paneH : 1000)) * 4 / len;
      return distToSegment(x, y, pts[0].x, pts[0].y,
        pts[0].x + dx * scale, pts[0].y + dy * scale) <= tol;
    }
    if (n.type === 'rect') {
      var x0 = Math.min(pts[0].x, pts[1].x), x1 = Math.max(pts[0].x, pts[1].x);
      var y0 = Math.min(pts[0].y, pts[1].y), y1 = Math.max(pts[0].y, pts[1].y);
      var onEdge = ((Math.abs(x - x0) <= tol || Math.abs(x - x1) <= tol) &&
          y >= y0 - tol && y <= y1 + tol) ||
        ((Math.abs(y - y0) <= tol || Math.abs(y - y1) <= tol) &&
          x >= x0 - tol && x <= x1 + tol);
      if (onEdge) return true;
      return geom.rectInterior !== false && x > x0 && x < x1 && y > y0 && y < y1;
    }
    if (n.type === 'fib') {
      if (typeof geom.yOfPrice !== 'function') return false;
      var fx0 = Math.min(pts[0].x, pts[1].x);
      var fx1 = geom.fibExtend === false ? Math.max(pts[0].x, pts[1].x) : left + plotW;
      if (x < fx0 - tol || x > fx1 + tol) return false;
      var levels = fibLevels(n);
      for (var i = 0; i < levels.length; i++) {
        var ly = geom.yOfPrice(levels[i].price);
        if (ly >= paneY - tol && ly <= paneY + paneH + tol && Math.abs(y - ly) <= tol) {
          return true;
        }
      }
      // 锚点连线也可抓取
      return distToSegment(x, y, pts[0].x, pts[0].y, pts[1].x, pts[1].y) <= tol;
    }
    return false;
  }

  function hitData(n, pt, geom) {
    var priceTol = geom.priceTol != null ? Math.abs(geom.priceTol) : 0;
    var timeTol = geom.timeTol != null ? Math.abs(geom.timeTol) : 0;
    if (n.type === 'hline') return Math.abs(pt.price - n.points[0].price) <= priceTol;
    var a = n.points[0], b = n.points[1];
    if (n.type === 'rect') {
      var rb = rectBounds(n);
      var inside = pt.time >= rb.timeStart - timeTol && pt.time <= rb.timeEnd + timeTol &&
        pt.price >= rb.priceLow - priceTol && pt.price <= rb.priceHigh + priceTol;
      if (!inside) return false;
      if (geom.rectInterior === false) {
        return Math.abs(pt.price - rb.priceLow) <= priceTol ||
          Math.abs(pt.price - rb.priceHigh) <= priceTol ||
          Math.abs(pt.time - rb.timeStart) <= timeTol ||
          Math.abs(pt.time - rb.timeEnd) <= timeTol;
      }
      return true;
    }
    if (n.type === 'fib') {
      var t0 = Math.min(a.time, b.time), t1 = Math.max(a.time, b.time);
      if (pt.time < t0 - timeTol) return false;
      if (geom.fibExtend === false && pt.time > t1 + timeTol) return false;
      return fibLevels(n).some(function (lv) {
        return Math.abs(pt.price - lv.price) <= priceTol;
      });
    }
    // trend / ray：归一化坐标 (time/timeTol, price/priceTol) 下点到线段距离
    var sx = timeTol > 0 ? 1 / timeTol : 0, sy = priceTol > 0 ? 1 / priceTol : 0;
    if (!sx && !sy) return false;
    if (!sx) sx = sy; if (!sy) sy = sx;
    var ax = a.time * sx, ay = a.price * sy, bx = b.time * sx, by = b.price * sy;
    var px = pt.time * sx, py = pt.price * sy;
    if (n.type === 'ray') {
      var dx = bx - ax, dy = by - ay, len = Math.sqrt(dx * dx + dy * dy);
      if (!len) return false;
      bx = ax + dx / len * 1e6; by = ay + dy / len * 1e6;
    }
    return distToSegment(px, py, ax, ay, bx, by) <= 1;
  }

  // 在一组画线里找最上层（数组靠后）命中的一条，无则 null
  function hitTestDrawings(list, point, geom) {
    var arr = Array.isArray(list) ? list : [];
    for (var i = arr.length - 1; i >= 0; i--) {
      if (hitTestDrawing(arr[i], point, geom)) return normalizeDrawing(arr[i]);
    }
    return null;
  }

  /*
   * 价格穿越画线判定 crossesDrawing(drawing, prev, curr)
   * prev/curr: {time,price}；hline/fib/rect 也可直接传价格数字。
   * 返回 null（未穿越）或 {crossed:true,direction:'up'|'down',
   *   levelPrice, level?(fib 档位), edge?(rect 'top'|'bottom'), drawingId,type}
   * 恰好落在画线上算穿越到达；从线上出发不重复计（避免连环触发）。
   */
  function crossesDrawing(d, prev, curr) {
    var n = normalizeDrawing(d);
    if (!n) return null;
    var p0 = typeof prev === 'number' ? { time: null, price: prev } : normalizePoint(prev);
    var p1 = typeof curr === 'number' ? { time: null, price: curr } : normalizePoint(curr);
    if (!p0 || !p1) return null;

    function check(levelPrev, levelCurr, extra) {
      if (levelPrev == null || levelCurr == null) return null;
      var d0 = p0.price - levelPrev, d1 = p1.price - levelCurr;
      if (d0 === 0) return null; // 起点在线上，不重复计
      if ((d0 < 0 && d1 >= 0) || (d0 > 0 && d1 <= 0)) {
        var out = {
          crossed: true,
          direction: d1 > d0 ? 'up' : 'down',
          levelPrice: levelCurr,
          drawingId: n.id, type: n.type
        };
        if (extra) Object.assign(out, extra);
        return out;
      }
      return null;
    }

    if (n.type === 'hline') return check(n.points[0].price, n.points[0].price);
    if (n.type === 'trend' || n.type === 'ray') {
      if (p0.time == null || p1.time == null) return null;
      return check(drawingPriceAt(n, p0.time), drawingPriceAt(n, p1.time));
    }
    if (n.type === 'fib') {
      var levels = fibLevels(n);
      // 多档同时穿越时报离现价最近的一档
      var hits = [];
      levels.forEach(function (lv) {
        var hit = check(lv.price, lv.price, { level: lv.level });
        if (hit) hits.push(hit);
      });
      if (!hits.length) return null;
      hits.sort(function (x, y) {
        return Math.abs(x.levelPrice - p1.price) - Math.abs(y.levelPrice - p1.price);
      });
      return hits[0];
    }
    if (n.type === 'rect') {
      // 只认上下边穿越（进出区间），且时刻需落在矩形时间范围内（有时刻时）
      var rb = rectBounds(n);
      if (p1.time != null && (p1.time < rb.timeStart || p1.time > rb.timeEnd)) return null;
      return check(rb.priceHigh, rb.priceHigh, { edge: 'top' }) ||
        check(rb.priceLow, rb.priceLow, { edge: 'bottom' });
    }
    return null;
  }
  function priceCrossedDrawing(d, prev, curr) {
    return crossesDrawing(d, prev, curr) != null;
  }

  /* ================= 3) 十字光标读数 + 惯性 ================= */

  // 十字光标读数：crosshairReadout(candles,index,{clamp:false})
  // changePct 相对上一根收盘（第一根相对自身开盘），与 chart.js 一致
  function crosshairReadout(candles, index, opts) {
    opts = opts || {};
    var cs = normalizeCandles(candles);
    if (!cs.length) return null;
    var i = Math.floor(+index);
    if (!isFinite(i)) return null;
    if (opts.clamp) i = clamp(i, 0, cs.length - 1);
    if (i < 0 || i >= cs.length) return null;
    var c = cs[i];
    var base = i > 0 ? cs[i - 1].close : c.open;
    var change = c.close - base;
    return {
      index: i,
      time: c.time,
      open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume,
      change: change,
      changePct: base ? change / base * 100 : 0,
      amplitudePct: base ? (c.high - c.low) / base * 100 : 0,
      bodyPct: c.open ? (c.close - c.open) / c.open * 100 : 0,
      direction: c.close > c.open ? 'up' : (c.close < c.open ? 'down' : 'flat'),
      isUp: c.close >= c.open,
      candle: {
        time: c.time, open: c.open, high: c.high, low: c.low,
        close: c.close, volume: c.volume,
        t: c.time, o: c.open, h: c.high, l: c.low, c: c.close, v: c.volume
      }
    };
  }

  // 按时间找最近一根 K 线下标（二分），空数组 -1
  function nearestCandleIndex(candles, time) {
    var cs = normalizeCandles(candles), t = num(time);
    if (!cs.length || t == null) return -1;
    var lo = 0, hi = cs.length - 1;
    if (t <= cs[0].time) return 0;
    if (t >= cs[hi].time) return hi;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (cs[mid].time < t) lo = mid + 1; else hi = mid;
    }
    return (t - cs[lo - 1].time <= cs[lo].time - t) ? lo - 1 : lo;
  }

  /*
   * 惯性滚动：指数衰减 v(t)=v0*exp(-t/tau)，tau 默认 220ms（与 chart.js 一致）。
   * 速度单位自定（px/ms、根/ms 等），位移与速度同单位体系。
   */
  var INERTIA_TAU_MS = 220;
  function decayVelocity(velocity, dtMs, tauMs) {
    var v = num(velocity) || 0, dt = Math.max(0, num(dtMs) || 0);
    var tau = tauMs > 0 ? tauMs : INERTIA_TAU_MS;
    return v * Math.exp(-dt / tau);
  }
  // 一步推进：返回 {velocity(步末),delta(本步位移,解析积分),active}
  function inertiaStep(state, dtMs, opts) {
    opts = opts || {};
    var tau = opts.tauMs > 0 ? opts.tauMs : INERTIA_TAU_MS;
    var minV = opts.minVelocity != null ? Math.abs(opts.minVelocity) : 0.0015;
    var v0 = isPlainObj(state) ? (num(state.velocity) || 0) : (num(state) || 0);
    var dt = clamp(num(dtMs) || 0, 0, opts.maxDtMs != null ? opts.maxDtMs : 50);
    var decay = Math.exp(-dt / tau);
    var delta = v0 * tau * (1 - decay); // ∫v dt 解析解，帧率无关
    var v1 = v0 * decay;
    var active = Math.abs(v1) > minV;
    return { velocity: active ? v1 : 0, delta: delta, active: active };
  }
  // 惯性总位移（衰减到零）：v0*tau
  function inertiaTotalDisplacement(velocity, tauMs) {
    var tau = tauMs > 0 ? tauMs : INERTIA_TAU_MS;
    return (num(velocity) || 0) * tau;
  }
  // 由拖动采样估初速度：samples=[{x|pos,t|time}]，取最近 windowMs 内
  // 首尾差分（抗抖动），单位 位置/ms
  function estimateVelocity(samples, windowMs) {
    if (!Array.isArray(samples) || samples.length < 2) return 0;
    var pts = samples.map(function (s) {
      if (!s) return null;
      var x = num(s.x != null ? s.x : s.pos);
      var t = num(s.t != null ? s.t : s.time);
      return (x != null && t != null) ? { x: x, t: t } : null;
    }).filter(Boolean).sort(function (a, b) { return a.t - b.t; });
    if (pts.length < 2) return 0;
    var win = windowMs > 0 ? windowMs : 100;
    var last = pts[pts.length - 1], first = pts[0];
    for (var i = pts.length - 1; i >= 0; i--) {
      if (last.t - pts[i].t <= win) first = pts[i]; else break;
    }
    var dt = last.t - first.t;
    return dt > 0 ? (last.x - first.x) / dt : 0;
  }
  // 有状态惯性器：createInertia({velocity,tauMs,minVelocity})
  //   .step(dtMs) .velocity() .active() .stop() .kick(v)
  function createInertia(opts) {
    opts = opts || {};
    var velocity = num(opts.velocity) || 0;
    var tauMs = opts.tauMs, minVelocity = opts.minVelocity;
    return {
      step: function (dtMs) {
        var r = inertiaStep(velocity, dtMs, { tauMs: tauMs, minVelocity: minVelocity });
        velocity = r.velocity;
        return r;
      },
      velocity: function () { return velocity; },
      active: function () {
        var minV = minVelocity != null ? Math.abs(minVelocity) : 0.0015;
        return Math.abs(velocity) > minV;
      },
      kick: function (v) { velocity = num(v) || 0; },
      stop: function () { velocity = 0; }
    };
  }

  /* ================= 4) 警报引擎 ================= */

  var ALERT_CONDITION_TYPES = [
    'price_cross', 'price_above', 'price_below',
    'rsi_overbought', 'rsi_oversold', 'rsi_above', 'rsi_below',
    'macd_cross', 'ma_cross', 'drawing_cross'
  ];
  var alertSeq = 1;

  function normalizeCondition(cond) {
    if (!isPlainObj(cond) || !cond.type) return null;
    var type = String(cond.type).toLowerCase().replace(/[\s-]/g, '_');
    var aliases = {
      price: 'price_cross', rsi: 'rsi_above',
      macd: 'macd_cross', ma: 'ma_cross', drawing: 'drawing_cross'
    };
    if (aliases[type]) type = aliases[type];
    if (ALERT_CONDITION_TYPES.indexOf(type) < 0) return null;
    var out = { type: type };
    if (type.indexOf('price_') === 0) {
      out.price = num(cond.price != null ? cond.price : cond.level);
      if (out.price == null) return null;
      out.direction = ['up', 'down'].indexOf(cond.direction) >= 0 ? cond.direction : 'any';
    } else if (type.indexOf('rsi_') === 0) {
      out.period = periodOf(cond.period, 14);
      var defTh = type === 'rsi_overbought' ? 70 : (type === 'rsi_oversold' ? 30 : 50);
      out.threshold = num(cond.threshold != null ? cond.threshold : cond.level);
      if (out.threshold == null) out.threshold = defTh;
    } else if (type === 'macd_cross') {
      out.fast = periodOf(cond.fast, 12, 'fast');
      out.slow = periodOf(cond.slow, 26, 'slow');
      out.signal = periodOf(cond.signal, 9, 'signal');
      out.direction = ['golden', 'death', 'up', 'down'].indexOf(cond.direction) >= 0
        ? (cond.direction === 'up' ? 'golden' : cond.direction === 'down' ? 'death' : cond.direction)
        : 'any';
    } else if (type === 'ma_cross') {
      out.fastPeriod = periodOf(cond.fastPeriod != null ? cond.fastPeriod : cond.fast, 7, 'fastPeriod');
      out.slowPeriod = periodOf(cond.slowPeriod != null ? cond.slowPeriod : cond.slow, 25, 'slowPeriod');
      out.maType = cond.maType === 'ema' ? 'ema' : 'sma';
      out.direction = ['up', 'down', 'golden', 'death'].indexOf(cond.direction) >= 0
        ? (cond.direction === 'golden' ? 'up' : cond.direction === 'death' ? 'down' : cond.direction)
        : 'any';
    } else if (type === 'drawing_cross') {
      if (cond.drawing) {
        out.drawing = normalizeDrawing(cond.drawing);
        if (!out.drawing) return null;
      } else if (cond.drawingId != null) out.drawingId = String(cond.drawingId);
      else return null;
      out.direction = ['up', 'down'].indexOf(cond.direction) >= 0 ? cond.direction : 'any';
    }
    return out;
  }

  function normalizeAlertRule(rule) {
    if (!isPlainObj(rule)) return null;
    var rawConds = Array.isArray(rule.conditions) ? rule.conditions
      : (rule.condition ? [rule.condition] : []);
    var conds = rawConds.map(normalizeCondition).filter(Boolean);
    if (!conds.length) return null;
    return {
      id: rule.id != null ? String(rule.id) : 'alert' + (alertSeq++),
      name: rule.name != null ? String(rule.name) : '',
      symbol: rule.symbol != null ? String(rule.symbol) : null,
      enabled: rule.enabled !== false,
      logic: String(rule.logic || 'AND').toUpperCase() === 'OR' ? 'OR' : 'AND',
      cooldownMs: Math.max(0, num(rule.cooldownMs) || 0),
      conditions: conds
    };
  }

  /*
   * 单条件评估 evaluateCondition(cond, context)
   * context: {candles, price?, prevPrice?, time?, drawings?}
   * 返回 {type, matched, triggered, value, detail}
   *   matched   — 当前是否满足（状态型条件在区间内持续为 true，
   *               穿越型条件仅穿越当根为 true），供 AND/OR 组合；
   *   triggered — 本根是否发生边沿触发（进入超买/穿越等），
   *               规则触发要求至少一个条件 triggered，防持续刷屏。
   */
  function evaluateCondition(cond, context) {
    var c = normalizeCondition(cond);
    if (!c) return { type: cond && cond.type, matched: false, triggered: false, value: null, detail: '条件非法' };
    context = context || {};
    var cs = normalizeCandles(context.candles);
    var last = cs[cs.length - 1], prev = cs[cs.length - 2];
    var price = num(context.price) != null ? num(context.price) : (last ? last.close : null);
    var prevPrice = num(context.prevPrice) != null ? num(context.prevPrice)
      : (prev ? prev.close : null);
    var time = num(context.time) != null ? num(context.time) : (last ? last.time : null);
    var prevTime = prev ? prev.time : (time != null ? time - 1 : null);
    var res = { type: c.type, matched: false, triggered: false, value: price, detail: '' };

    if (c.type === 'price_cross') {
      if (price == null || prevPrice == null) { res.detail = '无价格'; return res; }
      var dir = crossState(prevPrice, price, c.price, c.price);
      res.matched = res.triggered = !!dir && (c.direction === 'any' || c.direction === dir);
      res.direction = dir;
      res.detail = '价格' + (dir === 'up' ? '上穿' : dir === 'down' ? '下穿' : '未穿越') + ' ' + c.price;
      return res;
    }
    if (c.type === 'price_above' || c.type === 'price_below') {
      if (price == null) { res.detail = '无价格'; return res; }
      var above = c.type === 'price_above';
      res.matched = above ? price > c.price : price < c.price;
      res.triggered = prevPrice != null &&
        (above ? (prevPrice <= c.price && price > c.price)
               : (prevPrice >= c.price && price < c.price));
      res.detail = '价格' + (above ? '>' : '<') + ' ' + c.price;
      return res;
    }
    if (c.type.indexOf('rsi_') === 0) {
      var series = rsi(cs, c.period);
      var cur = series[series.length - 1], before = series[series.length - 2];
      res.value = cur;
      if (cur == null) { res.detail = 'RSI 预热中'; return res; }
      if (c.type === 'rsi_overbought' || c.type === 'rsi_above') {
        res.matched = cur >= c.threshold;
        res.triggered = before != null && before < c.threshold && cur >= c.threshold;
      } else {
        res.matched = cur <= c.threshold;
        res.triggered = before != null && before > c.threshold && cur <= c.threshold;
      }
      res.detail = 'RSI' + c.period + '=' + cur.toFixed(1) +
        (c.type === 'rsi_overbought' ? ' 超买线' : c.type === 'rsi_oversold' ? ' 超卖线' : ' 阈值') +
        c.threshold;
      return res;
    }
    if (c.type === 'macd_cross') {
      var m = macd(cs, c);
      var cross = lastCross(m.dif, m.dea);
      var want = c.direction === 'golden' ? 'up' : c.direction === 'death' ? 'down' : null;
      res.value = m.dif[m.dif.length - 1];
      res.direction = cross === 'up' ? 'golden' : cross === 'down' ? 'death' : null;
      res.matched = res.triggered = !!cross && (!want || want === cross);
      res.detail = cross === 'up' ? 'MACD 金叉' : cross === 'down' ? 'MACD 死叉' : 'MACD 未交叉';
      return res;
    }
    if (c.type === 'ma_cross') {
      var fn = c.maType === 'ema' ? ema : ma;
      var fastS = fn(cs, c.fastPeriod), slowS = fn(cs, c.slowPeriod);
      var mc = lastCross(fastS, slowS);
      res.value = fastS[fastS.length - 1];
      res.direction = mc;
      res.matched = res.triggered = !!mc && (c.direction === 'any' || c.direction === mc);
      res.detail = (c.maType === 'ema' ? 'EMA' : 'MA') + c.fastPeriod + '/' + c.slowPeriod +
        (mc === 'up' ? ' 金叉' : mc === 'down' ? ' 死叉' : ' 未交叉');
      return res;
    }
    if (c.type === 'drawing_cross') {
      var drawing = c.drawing || null;
      if (!drawing && c.drawingId && Array.isArray(context.drawings)) {
        for (var i = 0; i < context.drawings.length; i++) {
          var nd = normalizeDrawing(context.drawings[i]);
          if (nd && nd.id === c.drawingId) { drawing = nd; break; }
        }
      }
      if (!drawing) { res.detail = '画线不存在'; return res; }
      if (price == null || prevPrice == null) { res.detail = '无价格'; return res; }
      var hit = crossesDrawing(drawing,
        { time: prevTime, price: prevPrice }, { time: time, price: price });
      res.direction = hit ? hit.direction : null;
      res.levelPrice = hit ? hit.levelPrice : null;
      if (hit && hit.level != null) res.level = hit.level;
      res.matched = res.triggered = !!hit &&
        (c.direction === 'any' || c.direction === hit.direction);
      res.detail = hit ? ('价格穿越画线 ' + hit.levelPrice) : '未穿越画线';
      return res;
    }
    return res;
  }

  // 规则评估（无状态）：组合 matched，且至少一个条件边沿触发才算 fired
  function evaluateRule(rule, context) {
    var r = normalizeAlertRule(rule);
    if (!r) return { rule: null, fired: false, results: [] };
    var results = r.conditions.map(function (cond) {
      return evaluateCondition(cond, context);
    });
    var combined = r.logic === 'OR'
      ? results.some(function (x) { return x.matched; })
      : results.every(function (x) { return x.matched; });
    var anyTriggered = results.some(function (x) { return x.triggered; });
    return {
      rule: r, results: results, combined: combined,
      fired: r.enabled && combined && anyTriggered
    };
  }

  /*
   * 警报引擎 createAlertEngine({cooldownMs:默认冷却, maxHistory:200})
   *   addRule(rule)->归一规则（非法抛 TypeError） removeRule(id)
   *   listRules() setEnabled(id,bool)
   *   evaluate(context)->本轮触发的警报数组（已过冷却/去重，并写入历史）
   *   history() clearHistory() reset()（清冷却与历史，保留规则）
   * 去重：同一规则同一时刻（context.time/末根时间）只触发一次；
   * 冷却：规则 cooldownMs 优先，其次引擎默认。
   */
  function createAlertEngine(opts) {
    opts = opts || {};
    var defaultCooldown = Math.max(0, num(opts.cooldownMs) || 0);
    var maxHistory = opts.maxHistory > 0 ? Math.floor(opts.maxHistory) : 200;
    var rules = {};      // id -> rule
    var order = [];      // id 顺序
    var lastFiredAt = {}; // id -> time
    var lastFiredKey = {}; // id -> time|price 签名
    var historyList = [];
    var historySeq = 1;

    function addRule(rule) {
      var r = normalizeAlertRule(rule);
      if (!r) throw new TypeError('addRule: 规则或条件非法');
      if (!rules[r.id]) order.push(r.id);
      rules[r.id] = r;
      return r;
    }
    function removeRule(id) {
      id = String(id);
      if (!rules[id]) return false;
      delete rules[id]; delete lastFiredAt[id]; delete lastFiredKey[id];
      order = order.filter(function (x) { return x !== id; });
      return true;
    }
    function evaluate(context) {
      context = context || {};
      var cs = normalizeCandles(context.candles);
      var last = cs[cs.length - 1];
      var time = num(context.time) != null ? num(context.time)
        : (last ? last.time : Date.now());
      var price = num(context.price) != null ? num(context.price)
        : (last ? last.close : null);
      var fired = [];
      order.forEach(function (id) {
        var rule = rules[id];
        if (!rule || !rule.enabled) return;
        var ev = evaluateRule(rule, context);
        if (!ev.fired) return;
        var key = time + '|' + price;
        if (lastFiredKey[id] === key) return; // 同一时刻去重
        var cooldown = rule.cooldownMs > 0 ? rule.cooldownMs : defaultCooldown;
        if (cooldown > 0 && lastFiredAt[id] != null &&
            time - lastFiredAt[id] < cooldown) return;
        lastFiredAt[id] = time;
        lastFiredKey[id] = key;
        var alert = {
          id: 'h' + (historySeq++),
          ruleId: rule.id,
          ruleName: rule.name,
          symbol: rule.symbol,
          logic: rule.logic,
          time: time,
          price: price,
          conditions: ev.results,
          message: (rule.name || rule.id) + ': ' +
            ev.results.map(function (x) { return x.detail; }).join('；')
        };
        historyList.push(alert);
        if (historyList.length > maxHistory) {
          historyList.splice(0, historyList.length - maxHistory);
        }
        fired.push(alert);
      });
      return fired;
    }
    return {
      addRule: addRule,
      removeRule: removeRule,
      listRules: function () {
        return order.map(function (id) { return rules[id]; });
      },
      setEnabled: function (id, enabled) {
        var r = rules[String(id)];
        if (!r) return false;
        r.enabled = enabled !== false;
        return true;
      },
      evaluate: evaluate,
      history: function () { return historyList.slice(); },
      clearHistory: function () { historyList = []; },
      reset: function () {
        historyList = []; lastFiredAt = {}; lastFiredKey = {};
      }
    };
  }

  /* ================= 5) 轻量回测 ================= */

  var BACKTEST_STRATEGIES = ['ma_cross', 'rsi_reversal', 'macd'];

  function normalizeStrategy(strategy) {
    var s = typeof strategy === 'string' ? { type: strategy }
      : (isPlainObj(strategy) ? strategy : {});
    var type = String(s.type || s.name || 'ma_cross').toLowerCase()
      .replace(/[\s-]/g, '_');
    var aliases = {
      ma: 'ma_cross', macross: 'ma_cross', sma_cross: 'ma_cross',
      rsi: 'rsi_reversal', macd_cross: 'macd'
    };
    if (aliases[type]) type = aliases[type];
    if (BACKTEST_STRATEGIES.indexOf(type) < 0) {
      throw new TypeError('backtest: 未知策略 ' + type +
        '（支持 ' + BACKTEST_STRATEGIES.join('/') + '）');
    }
    var params = Object.assign({}, s.params || {}, s);
    delete params.type; delete params.name; delete params.params;
    if (type === 'ma_cross') {
      params.fastPeriod = periodOf(
        params.fastPeriod != null ? params.fastPeriod : params.fast, 7, 'fastPeriod');
      params.slowPeriod = periodOf(
        params.slowPeriod != null ? params.slowPeriod : params.slow, 25, 'slowPeriod');
      params.maType = params.maType === 'ema' ? 'ema' : 'sma';
      delete params.fast; delete params.slow;
    } else if (type === 'rsi_reversal') {
      params.period = periodOf(params.period, 14);
      params.oversold = num(params.oversold) != null ? num(params.oversold) : 30;
      params.overbought = num(params.overbought) != null ? num(params.overbought) : 70;
    } else {
      params.fast = periodOf(params.fast, 12, 'fast');
      params.slow = periodOf(params.slow, 26, 'slow');
      params.signal = periodOf(params.signal, 9, 'signal');
    }
    return { type: type, params: params };
  }

  // 逐根信号：1=买入信号，-1=卖出信号，0=无（信号在该根收盘确认）
  function strategySignals(cs, strat) {
    var n = cs.length, signals = new Array(n).fill(0), i, cross;
    if (strat.type === 'ma_cross') {
      var fn = strat.params.maType === 'ema' ? ema : ma;
      var f = fn(cs, strat.params.fastPeriod), s = fn(cs, strat.params.slowPeriod);
      for (i = 1; i < n; i++) {
        cross = crossState(f[i - 1], f[i], s[i - 1], s[i]);
        if (cross === 'up') signals[i] = 1;
        else if (cross === 'down') signals[i] = -1;
      }
    } else if (strat.type === 'macd') {
      var m = macd(cs, strat.params);
      for (i = 1; i < n; i++) {
        cross = crossState(m.dif[i - 1], m.dif[i], m.dea[i - 1], m.dea[i]);
        if (cross === 'up') signals[i] = 1;
        else if (cross === 'down') signals[i] = -1;
      }
    } else { // rsi_reversal：RSI 上穿超卖线买入，下穿超买线卖出
      var r = rsi(cs, strat.params.period);
      for (i = 1; i < n; i++) {
        if (r[i] == null || r[i - 1] == null) continue;
        if (r[i - 1] <= strat.params.oversold && r[i] > strat.params.oversold) {
          signals[i] = 1;
        } else if (r[i - 1] >= strat.params.overbought && r[i] < strat.params.overbought) {
          signals[i] = -1;
        }
      }
    }
    return signals;
  }

  /*
   * 轻量回测 backtest(candles, strategy, opts) —— 仅做多、全仓进出。
   * strategy: 'ma_cross'|'rsi_reversal'|'macd' 或 {type, ...参数}
   * opts: {initialCapital:10000, feeRate:0.001, slippageRate:0.0005,
   *        positionPct:1, execution:'nextOpen'(默认,防未来函数)|'close'}
   * 返回 {strategy,params,simulated,disclaimer,trades,tradeCount,
   *   winCount,lossCount,winRate,winRatePct,totalPnl,totalReturnPct,
   *   finalEquity,initialCapital,maxDrawdown,maxDrawdownPct,equityCurve}
   */
  function backtest(candles, strategy, opts) {
    opts = opts || {};
    var cs = normalizeCandles(candles);
    var strat = normalizeStrategy(strategy);
    var initialCapital = num(opts.initialCapital) > 0 ? num(opts.initialCapital) : 10000;
    var feeRate = Math.max(0, num(opts.feeRate) || 0);
    var slippageRate = Math.max(0, num(opts.slippageRate) || 0);
    var positionPct = clamp(num(opts.positionPct) != null ? num(opts.positionPct) : 1, 0, 1);
    var execution = opts.execution === 'close' ? 'close' : 'nextOpen';

    var signals = strategySignals(cs, strat);
    var cash = initialCapital, qty = 0, entry = null;
    var trades = [], equityCurve = [];

    function buy(index, rawPrice) {
      var price = rawPrice * (1 + slippageRate);
      var budget = cash * positionPct;
      if (!(price > 0) || budget <= 0) return;
      qty = budget / (price * (1 + feeRate));
      var fee = qty * price * feeRate;
      cash -= qty * price + fee;
      entry = { index: index, time: cs[index].time, price: price, qty: qty, fee: fee };
    }
    function sell(index, rawPrice, reason) {
      if (!entry || qty <= 0) return;
      var price = rawPrice * (1 - slippageRate);
      var proceeds = qty * price;
      var fee = proceeds * feeRate;
      cash += proceeds - fee;
      var grossPnl = (price - entry.price) * qty;
      var netPnl = grossPnl - entry.fee - fee;
      var cost = entry.price * qty + entry.fee;
      trades.push({
        entryIndex: entry.index, entryTime: entry.time, entryPrice: entry.price,
        exitIndex: index, exitTime: cs[index].time, exitPrice: price,
        qty: qty, grossPnl: grossPnl, fees: entry.fee + fee, netPnl: netPnl,
        returnPct: cost > 0 ? netPnl / cost * 100 : 0,
        exitReason: reason
      });
      qty = 0; entry = null;
    }

    for (var i = 0; i < cs.length; i++) {
      var sig = signals[i];
      if (sig !== 0) {
        if (execution === 'close') {
          if (sig === 1 && !entry) buy(i, cs[i].close);
          else if (sig === -1 && entry) sell(i, cs[i].close, 'signal');
        } else if (i + 1 < cs.length) {
          // 信号根收盘确认，下一根开盘成交；权益曲线在成交根记录
          if (sig === 1 && !entry) buy(i + 1, cs[i + 1].open);
          else if (sig === -1 && entry) sell(i + 1, cs[i + 1].open, 'signal');
        }
      }
      equityCurve.push({
        index: i, time: cs[i].time,
        equity: cash + qty * cs[i].close
      });
    }
    // 期末仍有持仓：按最后一根收盘强制平仓计入统计
    if (entry && cs.length) {
      sell(cs.length - 1, cs[cs.length - 1].close, 'forced_end');
      equityCurve[equityCurve.length - 1].equity = cash;
    }

    var peak = initialCapital, maxDrawdown = 0, maxDrawdownPct = 0;
    equityCurve.forEach(function (pt) {
      if (pt.equity > peak) peak = pt.equity;
      var dd = peak - pt.equity;
      if (dd > maxDrawdown) maxDrawdown = dd;
      if (peak > 0 && dd / peak * 100 > maxDrawdownPct) {
        maxDrawdownPct = dd / peak * 100;
      }
    });
    var winCount = trades.filter(function (t) { return t.netPnl > 0; }).length;
    var finalEquity = cash;
    return {
      strategy: strat.type,
      params: strat.params,
      simulated: true,
      disclaimer: BACKTEST_DISCLAIMER,
      execution: execution,
      feeRate: feeRate,
      slippageRate: slippageRate,
      initialCapital: initialCapital,
      finalEquity: finalEquity,
      totalPnl: finalEquity - initialCapital,
      totalReturnPct: (finalEquity - initialCapital) / initialCapital * 100,
      trades: trades,
      tradeCount: trades.length,
      winCount: winCount,
      lossCount: trades.length - winCount,
      winRate: trades.length ? winCount / trades.length : 0,
      winRatePct: trades.length ? winCount / trades.length * 100 : 0,
      maxDrawdown: maxDrawdown,
      maxDrawdownPct: maxDrawdownPct,
      equityCurve: equityCurve
    };
  }

  /* ================= 导出 ================= */

  var TVPro = {
    version: VERSION,
    FIB_LEVELS: FIB_LEVELS.slice(),
    DRAWING_TYPES: DRAWING_TYPES.slice(),
    ALERT_CONDITION_TYPES: ALERT_CONDITION_TYPES.slice(),
    BACKTEST_STRATEGIES: BACKTEST_STRATEGIES.slice(),
    BACKTEST_DISCLAIMER: BACKTEST_DISCLAIMER,
    INERTIA_TAU_MS: INERTIA_TAU_MS,
    // 数据
    normalizeCandles: normalizeCandles,
    normalizeCandle: normalizeCandle,
    // 指标
    indicators: {
      ma: ma, ema: ema, rsi: rsi, macd: macd, boll: boll,
      kdj: kdj, atr: atr, vwap: vwap, compute: computeIndicators
    },
    ma: ma, ema: ema, rsi: rsi, macd: macd, boll: boll,
    kdj: kdj, atr: atr, vwap: vwap,
    computeIndicators: computeIndicators,
    crossState: crossState,
    lastCross: lastCross,
    // 画线
    drawings: {
      create: createDrawing, normalize: normalizeDrawing,
      validate: validateDrawing, clone: cloneDrawing, move: moveDrawing,
      serialize: serializeDrawings, deserialize: deserializeDrawings,
      fibLevels: fibLevels, rectBounds: rectBounds, bounds: drawingBounds,
      priceAt: drawingPriceAt, hitTest: hitTestDrawing,
      hitTestAll: hitTestDrawings, crosses: crossesDrawing,
      priceCrossed: priceCrossedDrawing
    },
    createDrawing: createDrawing,
    normalizeDrawing: normalizeDrawing,
    validateDrawing: validateDrawing,
    cloneDrawing: cloneDrawing,
    moveDrawing: moveDrawing,
    serializeDrawings: serializeDrawings,
    deserializeDrawings: deserializeDrawings,
    fibLevels: fibLevels,
    rectBounds: rectBounds,
    drawingBounds: drawingBounds,
    drawingPriceAt: drawingPriceAt,
    hitTestDrawing: hitTestDrawing,
    hitTestDrawings: hitTestDrawings,
    crossesDrawing: crossesDrawing,
    priceCrossedDrawing: priceCrossedDrawing,
    // 十字光标 + 惯性
    crosshairReadout: crosshairReadout,
    nearestCandleIndex: nearestCandleIndex,
    inertia: {
      decayVelocity: decayVelocity, step: inertiaStep,
      totalDisplacement: inertiaTotalDisplacement,
      estimateVelocity: estimateVelocity, create: createInertia
    },
    decayVelocity: decayVelocity,
    inertiaStep: inertiaStep,
    inertiaTotalDisplacement: inertiaTotalDisplacement,
    estimateVelocity: estimateVelocity,
    createInertia: createInertia,
    // 警报
    alerts: {
      createEngine: createAlertEngine,
      normalizeRule: normalizeAlertRule,
      normalizeCondition: normalizeCondition,
      evaluateCondition: evaluateCondition,
      evaluateRule: evaluateRule
    },
    createAlertEngine: createAlertEngine,
    normalizeAlertRule: normalizeAlertRule,
    normalizeCondition: normalizeCondition,
    evaluateCondition: evaluateCondition,
    evaluateRule: evaluateRule,
    // 回测
    backtest: backtest,
    normalizeStrategy: normalizeStrategy
  };

  global.TVPro = TVPro;
  global.ChainRadarTVPro = TVPro;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = TVPro;
  }
})(typeof window !== 'undefined' ? window : globalThis);
