/*
 * 链上雷达 ChainRadar — 图表引擎 v3 (js/chart.js)
 *
 * 零依赖纯 vanilla Canvas，桌面浏览器 + Android WebView 通用，HiDPI 自适应，
 * 多实例互不干扰（双图/多图工作区）。深色专业交易终端样式。
 *
 * 接口:
 *   var chart = ChartEngine.create(el, {
 *     upColor: '#16c784', downColor: '#ea3943',   // 涨/跌色 (也支持 cnColors:true 红涨绿跌)
 *     symbol: 'BTC',                               // 画线持久化按币种隔离
 *     indicators: ['MA', 'MACD'],                  // 初始指标 (数组或 {ma:true,...} 对象)
 *     onMarkerClick: function (marker) {},         // 点击标记回调 (聚合徽标传代表标记)
 *     onMarkerClusterClick: function (markers) {}, // 可选: 点击聚合徽标时传整簇
 *     onCrosshair: function (info) {},             // 可选: {candle,index,changePct} 或 null
 *     onDrawingToolChange: function (name) {}      // 可选: 画线工具变化 (放置完成自动回 cursor)
 *   });
 *   chart.setData(candles, markers);
 *     candles: [{time(ms),open,high,low,close,volume}] 升序
 *              可选字段 takerBuy/takerSell(或 delta/cvd) 用于 CVD 副图
 *     markers: [{time,price,side:'buy'|'sell',kind:'open'|'close',sizeUsd,address,coin}]
 *              可选字段 score/signalScore/confidence (0~1 或 0~100) 信号评分样式
 *              markers 省略=保留旧标记, 传 null=清空。数量不限(数千):
 *              视口裁剪 + 低缩放级别按屏幕网格聚合为计数徽标, 不卡顿。
 *   chart.setIndicators(list);        // ['MA','EMA','BOLL','MACD','RSI','CVD','VOL'] 任意组合
 *                                     // 也接受 {ma:true,macd:false} 对象形式
 *   chart.setDrawingTool(name);       // 'trend'|'hline'|'fib'|'delete'|null('cursor')
 *                                     // 点击放置, Esc 取消, 选中后 Delete 删除,
 *                                     // 按币种持久化 localStorage
 *   chart.setMarkerFilter(filter);    // {mode:'all'|'open'|'large'|'watched',
 *                                     //  minUsd: 大单门槛(仅 large, 默认100000),
 *                                     //  watched: Set/array 地址(仅 watched)}
 *   chart.setSymbolInfo(info);        // {symbol, interval, precision, ...} 或字符串
 *   chart.setLiquidationLevels(levels); // 可选: [{price, amountUsd, side:'long'|'short'}]
 *                                     // 清算热力带叠加; null/[] 清除, 非法输入容错
 *   chart.setWallLevels(levels);      // 可选: [{price, sizeUsd, side:'bid'|'ask'}]
 *                                     // 大单墙价位线叠加; null/[] 清除, 非法输入容错
 *   chart.resize(); chart.destroy();
 * v3 新增:
 *   chart.updateTick({time,price,qty,side}) / pushTrade 同义 / updateLastCandle(c)
 *     实时跳动更新最后一根(按周期分桶, 秒级 1s/5s/15s 自动新开一根), 涨跌闪烁
 *   chart.setPeriod('1s'|'5s'|'15s'|'1m'|...|ms)  秒级聚合: setData 的细粒度
 *     K线/逐笔 tick 按周期聚合; ChartEngine.aggregateCandles/aggregateTrades 纯函数
 *   chart.setLinkGroup(id)  多图联动十字光标(按时间同步, options.linkGroup 同义)
 *   chart.setOrderBook({bids,asks})  盘口大单墙自动叠加到主图
 *   画线: trend/hline/vline/fib/rect/arrow/delete/clear(别名 trendline 等),
 *     选中/Delete/保存 localStorage 按币种隔离
 *   指标: MA/EMA/BOLL/MACD/RSI/KDJ/ATR/VWAP/VOL/PROFILE(筹码分布)/CVD
 *   ChartEngine.createDepth(el,{onWallClick})  深度图+大单墙组件
 *     .setData({bids:[[price,qty]..],asks:[..]}) .resize() .destroy()
 *   ChartEngine.createTape(el,{largeUsd})  实时成交带, 大额高亮
 *     .setTrades(list) .addTrade(t) .destroy()
 *   性能: 离屏缓存静态层(十字/闪烁只重绘叠加层), rAF 节流, 像素列聚合,
 *     标记同像素网格聚合徽标不限量, 惯性平移, 双指捏合
 *   附加(可选): clearDrawings(), getDrawings(), deleteSelectedDrawing(),
 *               getDrawingTool(), setMarkers(list), onCrosshair(cb)
 *
 * 交互: 滚轮/双指缩放, 拖动平移, 十字光标 OHLC 读数, 双击复位,
 *       买=绿上三角/卖=红下三角, 开仓实心/平仓空心, 高分信号金色光环,
 *       悬停标记看详情, 点击标记回调。移动端触摸可用 (点按/拖动/捏合)。
 *
 * 兼容 v1: window.CRChart 别名; candles 的 {t,o,h,l,c,v} 短字段;
 *          markers 的 {t,dir,label,detail} 旧字段; setMarkers/onCrosshair。
 */
(function (global) {
  'use strict';

  /* ================= 工具函数 ================= */

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v) { var n = +v; return isFinite(n) ? n : null; }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function fmtPrice(v, precision) {
    if (!isNum(v)) return '--';
    if (precision != null && precision >= 0) return v.toFixed(Math.min(12, precision));
    var a = Math.abs(v), d;
    if (a >= 1000) d = 1;
    else if (a >= 100) d = 2;
    else if (a >= 1) d = 3;
    else if (a >= 0.01) d = 5;
    else if (a > 0) d = 8;
    else d = 2;
    var s = v.toFixed(d);
    if (d > 2) s = s.replace(/0+$/, '').replace(/\.$/, '.00');
    return s;
  }

  function fmtVol(v) {
    if (!isNum(v)) return '--';
    var a = Math.abs(v), sign = v < 0 ? '-' : '';
    if (a >= 1e8) return sign + (a / 1e8).toFixed(2) + '亿';
    if (a >= 1e4) return sign + (a / 1e4).toFixed(2) + '万';
    if (a >= 100) return sign + a.toFixed(0);
    if (a >= 1) return sign + a.toFixed(2);
    return sign + a.toFixed(4);
  }

  function fmtUsd(v) {
    if (!isNum(v)) return '--';
    var a = Math.abs(v), sign = v < 0 ? '-$' : '$';
    if (a >= 1e9) return sign + (a / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return sign + (a / 1e6).toFixed(2) + 'M';
    if (a >= 1e3) return sign + (a / 1e3).toFixed(1) + 'K';
    return sign + a.toFixed(0);
  }

  function fmtTime(t, spanMs) {
    var d = new Date(t);
    if (spanMs <= 15 * 60e3) return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
    if (spanMs <= 2 * 864e5) return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    if (spanMs <= 90 * 864e5) {
      return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' +
        pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    }
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function fmtTimeFull(t, withSeconds) {
    var d = new Date(t);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) +
      (withSeconds ? ':' + pad2(d.getSeconds()) : '');
  }
  // 周期解析: '1s'/'5s'/'15s'/'1m'/'1h'/'1d'/毫秒数 -> ms (非法 null)
  function parseInterval(v) {
    if (typeof v === 'number' && isFinite(v) && v > 0) return v;
    if (v == null) return null;
    var m = String(v).trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(s|sec|m|min|h|d|w)?$/);
    if (!m) return null;
    var mult = { s: 1e3, sec: 1e3, m: 60e3, min: 60e3, h: 3600e3, d: 86400e3, w: 604800e3 }[m[2] || 'm'];
    return parseFloat(m[1]) * mult;
  }

  // 价格轴“好看”的步长: 1/2/2.5/5 × 10^n
  function niceStep(range, targetTicks) {
    if (!(range > 0) || !isFinite(range)) return 1;
    var raw = range / Math.max(1, targetTicks || 5);
    var mag = Math.pow(10, Math.floor(Math.log(raw) / Math.LN10));
    var norm = raw / mag;
    var step = norm < 1.5 ? 1 : norm < 2.25 ? 2 : norm < 3.5 ? 2.5 : norm < 7.5 ? 5 : 10;
    return step * mag;
  }

  function shortAddr(a) {
    if (!a) return '';
    a = String(a);
    return a.length > 13 ? a.slice(0, 6) + '…' + a.slice(-4) : a;
  }

  /* ================= 指标计算 (纯函数) ================= */

  function smaSeries(closes, period) {
    var out = new Array(closes.length), sum = 0, i;
    for (i = 0; i < closes.length; i++) {
      sum += closes[i];
      if (i >= period) sum -= closes[i - period];
      out[i] = i >= period - 1 ? sum / period : null;
    }
    return out;
  }

  // EMA: 前 period 个有效值 SMA 作种子(行业标准), 之后 k=2/(n+1) 递推
  function emaSeries(values, period) {
    var out = new Array(values.length), k = 2 / (period + 1), ema = null, i;
    var seedSum = 0, seedCount = 0;
    for (i = 0; i < values.length; i++) {
      if (values[i] == null || !isFinite(values[i])) { out[i] = null; continue; }
      if (ema == null) {
        seedSum += values[i]; seedCount++;
        if (seedCount < period) { out[i] = null; continue; }
        ema = seedSum / period;
      } else ema = values[i] * k + ema * (1 - k);
      out[i] = ema;
    }
    return out;
  }

  // BOLL 滑动窗口 O(n)
  function bollSeries(closes, period, mult) {
    var n = closes.length;
    var mid = new Array(n), upper = new Array(n), lower = new Array(n);
    var sum = 0, sumSq = 0, i;
    for (i = 0; i < n; i++) {
      sum += closes[i]; sumSq += closes[i] * closes[i];
      if (i >= period) {
        sum -= closes[i - period];
        sumSq -= closes[i - period] * closes[i - period];
      }
      if (i < period - 1) { mid[i] = upper[i] = lower[i] = null; continue; }
      var mean = sum / period;
      var variance = sumSq / period - mean * mean;
      var sd = Math.sqrt(variance > 0 ? variance : 0);
      mid[i] = mean; upper[i] = mean + mult * sd; lower[i] = mean - mult * sd;
    }
    return { mid: mid, upper: upper, lower: lower };
  }

  function macdSeries(closes) {
    var emaFast = emaSeries(closes, 12);
    var emaSlow = emaSeries(closes, 26);
    var dif = new Array(closes.length), i;
    for (i = 0; i < closes.length; i++) {
      dif[i] = (emaFast[i] != null && emaSlow[i] != null)
        ? emaFast[i] - emaSlow[i] : null;
    }
    var dea = emaSeries(dif, 9);
    var hist = new Array(closes.length);
    for (i = 0; i < closes.length; i++) {
      hist[i] = dea[i] != null ? (dif[i] - dea[i]) * 2 : null; // 国内习惯 ×2
    }
    return { dif: dif, dea: dea, hist: hist };
  }

  function rsiSeries(closes, period) {
    var out = new Array(closes.length), i;
    for (i = 0; i < closes.length; i++) out[i] = null;
    if (closes.length <= period) return out;
    var gain = 0, loss = 0, diff;
    for (i = 1; i <= period; i++) {
      diff = closes[i] - closes[i - 1];
      if (diff > 0) gain += diff; else loss -= diff;
    }
    gain /= period; loss /= period;
    /* 全平盘 gain=loss=0 时 RSI 中性 50，不假超买 100 */
    out[period] = (loss === 0 && gain === 0) ? 50
      : loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
    for (i = period + 1; i < closes.length; i++) {
      diff = closes[i] - closes[i - 1];
      gain = (gain * (period - 1) + (diff > 0 ? diff : 0)) / period;
      loss = (loss * (period - 1) + (diff < 0 ? -diff : 0)) / period;
      out[i] = (loss === 0 && gain === 0) ? 50
        : loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
    }
    return out;
  }

  // KDJ(9,3,3): RSV 未成熟随机值, K/D 以 1/3 平滑(初值50), J=3K-2D
  function kdjSeries(candles, period) {
    period = period || 9;
    var n = candles.length;
    var K = new Array(n), D = new Array(n), J = new Array(n);
    var k = 50, d = 50, i, j;
    for (i = 0; i < n; i++) {
      if (i < period - 1) { K[i] = D[i] = J[i] = null; continue; }
      var hh = -Infinity, ll = Infinity;
      for (j = i - period + 1; j <= i; j++) {
        if (candles[j].h > hh) hh = candles[j].h;
        if (candles[j].l < ll) ll = candles[j].l;
      }
      var rsv = hh === ll ? 50 : (candles[i].c - ll) / (hh - ll) * 100;
      k = (2 * k + rsv) / 3;
      d = (2 * d + k) / 3;
      K[i] = k; D[i] = d; J[i] = 3 * k - 2 * d;
    }
    return { k: K, d: D, j: J };
  }

  // ATR(14) Wilder 平滑: 首值=前14个TR均值, 之后 (ATR*13+TR)/14
  function atrSeries(candles, period) {
    period = period || 14;
    var n = candles.length, out = new Array(n), i;
    for (i = 0; i < n; i++) out[i] = null;
    if (n <= period) return out;
    function tr(i) {
      var c = candles[i], pc = candles[i - 1].c;
      return Math.max(c.h - c.l, Math.abs(c.h - pc), Math.abs(c.l - pc));
    }
    var sum = 0;
    for (i = 1; i <= period; i++) sum += tr(i);
    var atr = sum / period;
    out[period] = atr;
    for (i = period + 1; i < n; i++) {
      atr = (atr * (period - 1) + tr(i)) / period;
      out[i] = atr;
    }
    return out;
  }

  // VWAP: 累计 典型价(h+l+c)/3 × 量 / 累计量 (全序列累计; 无量时退化为典型价均值)
  function vwapSeries(candles) {
    var out = new Array(candles.length), pv = 0, vol = 0, tpSum = 0, i;
    for (i = 0; i < candles.length; i++) {
      var c = candles[i], tp = (c.h + c.l + c.c) / 3;
      pv += tp * (c.v || 0); vol += c.v || 0; tpSum += tp;
      out[i] = vol > 0 ? pv / vol : tpSum / (i + 1);
    }
    return out;
  }

  // 成交量分布/筹码: 可见区间按价格分 rows 档, 量按K线高低区间均摊,
  // 涨K记买量/跌K记卖量; 返回 {rows:[{price,lo,hi,buy,sell,total}],poc,valueArea}
  function volumeProfile(candles, i0, i1, rows) {
    rows = rows || 24;
    i0 = Math.max(0, i0 || 0);
    i1 = Math.min(candles.length - 1, i1 == null ? candles.length - 1 : i1);
    if (!candles.length || i1 < i0) return { rows: [], poc: null, valueArea: null, maxTotal: 0 };
    var lo = Infinity, hi = -Infinity, i, c;
    for (i = i0; i <= i1; i++) { c = candles[i]; if (c.l < lo) lo = c.l; if (c.h > hi) hi = c.h; }
    if (!(hi > lo)) { hi = lo + Math.abs(lo) * 0.01 + 1e-9; }
    var step = (hi - lo) / rows, bins = [];
    for (i = 0; i < rows; i++) bins.push({ lo: lo + i * step, hi: lo + (i + 1) * step,
      price: lo + (i + 0.5) * step, buy: 0, sell: 0, total: 0 });
    for (i = i0; i <= i1; i++) {
      c = candles[i];
      var v = c.v || 0; if (!v) continue;
      var a = clamp(Math.floor((c.l - lo) / step), 0, rows - 1);
      var b = clamp(Math.floor((c.h - lo) / step), 0, rows - 1);
      var share = v / (b - a + 1);
      for (var r = a; r <= b; r++) {
        if (c.c >= c.o) bins[r].buy += share; else bins[r].sell += share;
        bins[r].total += share;
      }
    }
    var poc = bins[0], total = 0, maxTotal = 0;
    bins.forEach(function (bin) { total += bin.total; if (bin.total > maxTotal) { maxTotal = bin.total; poc = bin; } });
    // 价值区: 从 POC 向两侧贪心扩展至 70% 量
    var vaLo = bins.indexOf(poc), vaHi = vaLo, acc = poc.total;
    while (total > 0 && acc < total * 0.7 && (vaLo > 0 || vaHi < rows - 1)) {
      var nextLo = vaLo > 0 ? bins[vaLo - 1].total : -1;
      var nextHi = vaHi < rows - 1 ? bins[vaHi + 1].total : -1;
      if (nextHi >= nextLo) { vaHi++; acc += bins[vaHi].total; }
      else { vaLo--; acc += bins[vaLo].total; }
    }
    return { rows: bins, poc: poc, maxTotal: maxTotal,
      valueArea: { lo: bins[vaLo].lo, hi: bins[vaHi].hi, pct: total ? acc / total : 0 } };
  }

  // 秒级/任意周期聚合: 细粒度K线 -> intervalMs 桶 (桶起点对齐 epoch)
  function aggregateCandles(list, intervalMs) {
    var src = normalizeCandles(list);
    if (!intervalMs || intervalMs <= 0) return src;
    var out = [], cur = null;
    src.forEach(function (c) {
      var bucket = Math.floor(c.t / intervalMs) * intervalMs;
      if (!cur || cur.t !== bucket) {
        cur = { t: bucket, o: c.o, h: c.h, l: c.l, c: c.c, v: c.v || 0,
          delta: c.delta, cvd: c.cvd };
        out.push(cur);
      } else {
        if (c.h > cur.h) cur.h = c.h;
        if (c.l < cur.l) cur.l = c.l;
        cur.c = c.c; cur.v += c.v || 0;
        if (c.delta != null) cur.delta = (cur.delta || 0) + c.delta;
        if (c.cvd != null) cur.cvd = c.cvd;
      }
    });
    return out;
  }

  // 逐笔 tick -> K线: ticks [{time,price,qty|volume,side:'buy'|'sell'}]
  function aggregateTrades(ticks, intervalMs) {
    intervalMs = intervalMs || 1000;
    var sorted = (Array.isArray(ticks) ? ticks : []).filter(function (t) {
      return t && num(t.time != null ? t.time : t.t) != null &&
        num(t.price != null ? t.price : t.p) != null;
    }).map(function (t) {
      return { t: num(t.time != null ? t.time : t.t),
        p: num(t.price != null ? t.price : t.p),
        q: num(t.qty != null ? t.qty : t.volume != null ? t.volume : t.q) || 0,
        side: t.side === 'sell' || t.isBuyerMaker ? 'sell' : 'buy' };
    }).sort(function (a, b) { return a.t - b.t; });
    var out = [], cur = null, cvd = 0;
    sorted.forEach(function (tk) {
      var bucket = Math.floor(tk.t / intervalMs) * intervalMs;
      var delta = tk.side === 'sell' ? -tk.q : tk.q;
      cvd += delta;
      if (!cur || cur.t !== bucket) {
        cur = { t: bucket, o: tk.p, h: tk.p, l: tk.p, c: tk.p, v: tk.q, delta: delta, cvd: cvd };
        out.push(cur);
      } else {
        if (tk.p > cur.h) cur.h = tk.p;
        if (tk.p < cur.l) cur.l = tk.p;
        cur.c = tk.p; cur.v += tk.q; cur.delta += delta; cur.cvd = cvd;
      }
    });
    return out;
  }

  // 盘口归一+累计深度: book {bids,asks} 每档 [price,qty] 或 {price,qty}
  function normalizeBook(book) {
    function side(list, desc) {
      var map = {};
      (Array.isArray(list) ? list : []).forEach(function (lv) {
        var price = num(Array.isArray(lv) ? lv[0] : lv && lv.price);
        var qty = num(Array.isArray(lv) ? lv[1] : lv && (lv.qty != null ? lv.qty : lv.size));
        if (price == null || qty == null || price <= 0 || qty <= 0) return;
        map[price] = (map[price] || 0) + qty;
      });
      var arr = Object.keys(map).map(function (k) {
        return { price: +k, qty: map[k], usd: +k * map[k] };
      }).sort(function (a, b) { return desc ? b.price - a.price : a.price - b.price; });
      var cum = 0, cumUsd = 0;
      arr.forEach(function (lv) { cum += lv.qty; cumUsd += lv.usd; lv.cum = cum; lv.cumUsd = cumUsd; });
      return arr;
    }
    var bids = side(book && book.bids, true), asks = side(book && book.asks, false);
    var bestBid = bids.length ? bids[0].price : null;
    var bestAsk = asks.length ? asks[0].price : null;
    // 大单墙: 单档金额 >= 中位档 4 倍且进前 5 大
    function walls(arr, sideName) {
      if (!arr.length) return [];
      var sorted = arr.slice().sort(function (a, b) { return b.usd - a.usd; });
      var median = sorted[Math.floor(sorted.length / 2)].usd || 0;
      return sorted.slice(0, 5).filter(function (lv) { return lv.usd >= median * 4 && lv.usd > 0; })
        .map(function (lv) { return { price: lv.price, qty: lv.qty, sizeUsd: lv.usd, side: sideName }; });
    }
    return { bids: bids, asks: asks, bestBid: bestBid, bestAsk: bestAsk,
      mid: bestBid != null && bestAsk != null ? (bestBid + bestAsk) / 2 : (bestBid || bestAsk),
      spread: bestBid != null && bestAsk != null ? bestAsk - bestBid : null,
      walls: walls(bids, 'bid').concat(walls(asks, 'ask')) };
  }

  // 画线命中(纯函数, 屏幕坐标): pts=[{x,y}], geom={left,plotW,paneY,paneH,yOfPrice}
  function distToSegment(px, py, x1, y1, x2, y2) {
    var dx = x2 - x1, dy = y2 - y1, len2 = dx * dx + dy * dy;
    var t = len2 ? clamp(((px - x1) * dx + (py - y1) * dy) / len2, 0, 1) : 0;
    var ex = x1 + t * dx - px, ey = y1 + t * dy - py;
    return Math.sqrt(ex * ex + ey * ey);
  }
  function hitTestDrawing(d, pts, x, y, geom) {
    if (!d || !pts || !pts.length) return false;
    var tol = (geom && geom.tol) || 8;
    if (d.type === 'hline') return Math.abs(y - pts[0].y) <= tol &&
      x >= geom.left && x <= geom.left + geom.plotW;
    if (d.type === 'vline') return Math.abs(x - pts[0].x) <= tol &&
      y >= geom.paneY && y <= geom.paneY + geom.paneH;
    if (pts.length < 2) return false;
    if (d.type === 'ray') { var rdx=pts[1].x-pts[0].x, rdy=pts[1].y-pts[0].y, rl=Math.sqrt(rdx*rdx+rdy*rdy)||1;
      var ex2=pts[0].x+rdx/rl*4000, ey2=pts[0].y+rdy/rl*4000;
      return distToSegment(x,y,pts[0].x,pts[0].y,ex2,ey2)<=tol; }
    if (d.type === 'trend' || d.type === 'arrow') {
      if (distToSegment(x, y, pts[0].x, pts[0].y, pts[1].x, pts[1].y) <= tol) return true;
      if (d.type === 'arrow') { // 箭头头部
        var ang = Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x);
        for (var s = -1; s <= 1; s += 2) {
          var hx = pts[1].x - 14 * Math.cos(ang + s * 0.45);
          var hy = pts[1].y - 14 * Math.sin(ang + s * 0.45);
          if (distToSegment(x, y, pts[1].x, pts[1].y, hx, hy) <= tol) return true;
        }
      }
      return false;
    }
    if (d.type === 'rect') {
      var x0 = Math.min(pts[0].x, pts[1].x), x1 = Math.max(pts[0].x, pts[1].x);
      var y0 = Math.min(pts[0].y, pts[1].y), y1 = Math.max(pts[0].y, pts[1].y);
      var onEdge = (Math.abs(x - x0) <= tol || Math.abs(x - x1) <= tol) && y >= y0 - tol && y <= y1 + tol ||
        (Math.abs(y - y0) <= tol || Math.abs(y - y1) <= tol) && x >= x0 - tol && x <= x1 + tol;
      return onEdge || (x > x0 && x < x1 && y > y0 && y < y1);
    }
    if (d.type === 'fib') {
      var fx0 = Math.min(pts[0].x, pts[1].x);
      if (x < fx0 - 4 || !geom.yOfPrice) return false;
      var p0 = d.points[0].price, p1 = d.points[1].price;
      for (var j = 0; j < FIB_LEVELS.length; j++) {
        var ly = geom.yOfPrice(p0 + (p1 - p0) * FIB_LEVELS[j]);
        if (ly >= geom.paneY && ly <= geom.paneY + geom.paneH && Math.abs(y - ly) <= 6) return true;
      }
      return false;
    }
    return false;
  }

  // CVD: 优先 candle.cvd 直给序列; 其次 delta 累加; 其次 takerBuy-takerSell 累加。
  // 无任何数据返回 null (副图显示“无数据”而不是假曲线)。
  function cvdSeries(candles) {
    var n = candles.length, i, c;
    var hasCvd = false, hasDelta = false;
    for (i = 0; i < n; i++) {
      if (candles[i].cvd != null) hasCvd = true;
      if (candles[i].delta != null) hasDelta = true;
      if (hasCvd && hasDelta) break;
    }
    if (!hasCvd && !hasDelta) return null;
    var out = new Array(n), acc = 0, last = null;
    for (i = 0; i < n; i++) {
      c = candles[i];
      if (hasCvd) {
        if (c.cvd != null) last = c.cvd;
        out[i] = last;
      } else {
        acc += c.delta != null ? c.delta : 0;
        out[i] = acc;
      }
    }
    return out;
  }

  /* ================= 数据归一化 ================= */

  function normalizeCandles(data) {
    if (!Array.isArray(data)) return [];
    var out = [];
    for (var i = 0; i < data.length; i++) {
      var d = data[i];
      if (!d) continue;
      var t = num(d.time != null ? d.time : d.t);
      var o = num(d.open != null ? d.open : d.o);
      var h = num(d.high != null ? d.high : d.h);
      var l = num(d.low != null ? d.low : d.l);
      var c = num(d.close != null ? d.close : d.c);
      if (t == null || o == null || h == null || l == null || c == null) continue;
      if (h < l) { var tmp = h; h = l; l = tmp; }
      var tb = num(d.takerBuy != null ? d.takerBuy :
        d.takerBuyVolume != null ? d.takerBuyVolume :
        d.buyVolume != null ? d.buyVolume : d.taker_buy);
      var ts = num(d.takerSell != null ? d.takerSell :
        d.takerSellVolume != null ? d.takerSellVolume :
        d.sellVolume != null ? d.sellVolume : d.taker_sell);
      var delta = num(d.delta);
      if (delta == null && tb != null && ts != null) delta = tb - ts;
      out.push({
        t: t, o: o, h: h, l: l, c: c,
        v: num(d.volume != null ? d.volume : d.v) || 0,
        cvd: num(d.cvd), delta: delta
      });
    }
    out.sort(function (a, b) { return a.t - b.t; });
    // 同一时间戳去重, 保留最后一条 (实时更新同一根K线)
    var dedup = [];
    for (var j = 0; j < out.length; j++) {
      if (dedup.length && dedup[dedup.length - 1].t === out[j].t) {
        dedup[dedup.length - 1] = out[j];
      } else dedup.push(out[j]);
    }
    return dedup;
  }

  function normalizeScore(m) {
    var s = num(m.score != null ? m.score :
      m.signalScore != null ? m.signalScore :
      m.confidence != null ? m.confidence : m.strength);
    if (s == null) return null;
    /* AI 做空标记的 score 常为负（如 -80 / -0.8 表示做空强度），归一化取绝对值，
       否则被 clamp 到 0、做空标记恒显最弱。仅 AI 信号/做空方向取绝对值，
       普通标记的负分仍按 0 处理。 */
    var isAiShort = m.kind === 'ai-signal' ||
      /做空|short/i.test(String(m.direction || '')) ||
      (m.side === 'sell' && m.kind === 'ai-signal');
    if (isAiShort) s = Math.abs(s);
    if (s > 1) s = s / 100;
    return clamp(s, 0, 1);
  }

  function normalizeMarkers(list) {
    if (!Array.isArray(list)) return [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      if (!m) continue;
      var t = num(m.time != null ? m.time : m.t);
      if (t == null) continue;
      var dir = m.dir != null ? String(m.dir) : '';
      var label = m.label != null ? String(m.label) : '';
      var probe = (dir + ' ' + label).toLowerCase();
      var kind = (m.kind === 'open' || m.kind === 'close' || m.kind === 'ai-signal') ? m.kind
        : /^open_/.test(String(m.kind || '')) ? 'open'
        : /^close_/.test(String(m.kind || '')) ? 'close'
        : /close|平/.test(probe) ? 'close'
        : /open|开/.test(probe) ? 'open' : '';
      var side;
      if (m.side === 'buy' || m.side === 'sell') side = m.side;
      else if (/close\s*long|平多|open\s*short|开空/.test(probe)) side = 'sell';
      else if (/close\s*short|平空|open\s*long|开多/.test(probe)) side = 'buy';
      else side = /sell|卖/.test(probe) ? 'sell' : 'buy';
      out.push({
        raw: m, // 回调时把原始对象原样传回
        t: t, side: side, kind: kind,
        price: num(m.price),
        sizeUsd: num(m.sizeUsd != null ? m.sizeUsd :
          m.amountUsd != null ? m.amountUsd : m.usd),
        address: m.address != null ? String(m.address) : '',
        coin: m.coin != null ? String(m.coin) : '',
        score: normalizeScore(m),
        watched: !!m.watched, direction: m.direction || '', strength: num(m.strength),
        rawKind: m.kind || '', dirZh: m.dirZh || '', actionZh: m.actionZh || '',
        label: label, dir: dir,
        detail: m.detail != null ? String(m.detail) : ''
      });
    }
    out.sort(function (a, b) { return a.t - b.t; });
    return out;
  }

  // 清算/大单墙价位归一化: 容错 null / {levels:[...]} / 字段别名 / 非法条目
  function normalizeLevels(levels, kind) {
    var arr = Array.isArray(levels) ? levels
      : (levels && Array.isArray(levels.levels)) ? levels.levels : [];
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      var lv = arr[i];
      if (!lv) continue;
      var price = num(lv.price);
      if (price == null || price <= 0) continue;
      var amount = num(lv.amountUsd != null ? lv.amountUsd :
        lv.sizeUsd != null ? lv.sizeUsd :
        lv.usd != null ? lv.usd :
        lv.amount != null ? lv.amount :
        lv.qty != null ? lv.qty : lv.size);
      var side = lv.side != null ? String(lv.side).toLowerCase() : '';
      if (kind === 'wall') {
        side = (side === 'ask' || side === 'sell' || side === 'short') ? 'ask' : 'bid';
      } else {
        side = (side === 'short') ? 'short' : 'long';
      }
      out.push({ price: price, amount: amount != null ? Math.abs(amount) : 0, side: side, raw: lv });
    }
    out.sort(function (a, b) { return b.amount - a.amount; }); // 大的优先, 便于截断
    return out;
  }

  /* ================= 标记过滤与聚合 (纯函数) ================= */

  function normalizeFilter(filter) {
    var f = { mode: 'all', minUsd: null, watched: null };
    if (typeof filter === 'string') filter = { mode: filter }; // app 传字符串形式
    if (!filter || typeof filter !== 'object') return f;
    if (filter.mode === 'open' || filter.mode === 'large' || filter.mode === 'off' ||
        filter.mode === 'watched' || filter.mode === 'all') f.mode = filter.mode;
    var min = num(filter.minUsd);
    if (min != null && min > 0) f.minUsd = min;
    if (filter.watched) {
      var set = {};
      var list = (typeof filter.watched.forEach === 'function' &&
        !Array.isArray(filter.watched))
        ? null : filter.watched;
      if (list) {
        for (var i = 0; i < list.length; i++) {
          if (list[i] != null) set[String(list[i]).toLowerCase()] = true;
        }
      } else {
        filter.watched.forEach(function (a) {
          if (a != null) set[String(a).toLowerCase()] = true;
        });
      }
      f.watched = set;
    }
    return f;
  }

  function filterMarkers(markers, filter) {
    var f = normalizeFilter(filter);
    if (f.mode === 'off') return [];
    if (f.mode === 'all') return markers.slice();
    var minUsd = f.minUsd != null ? f.minUsd : 100000;
    return markers.filter(function (m) {
      if (m.kind === 'ai-signal') return true; // AI 买卖提示独立开关控制
      if (f.mode === 'open') return m.kind === 'open';
      if (f.mode === 'large') return m.sizeUsd != null && m.sizeUsd >= minUsd;
      if (f.mode === 'watched') {
        return !!(f.watched && m.address &&
          f.watched[m.address.toLowerCase()]);
      }
      return true;
    });
  }

  /* v3.28 聪明钱开多/开空图上标签：时间+方向+金额+短地址。
     只标开仓（平仓仍是空心三角），与 v328.js labelText 同口径。 */
  function smartOpenDir(m) {
    if (!m || m.kind === 'ai-signal') return '';
    var rawKind = String(m.rawKind || m.kind || '').toLowerCase();
    if (rawKind === 'open_long') return '开多';
    if (rawKind === 'open_short') return '开空';
    if (/close|flip/.test(rawKind)) return '';
    if (m.dirZh === '开多' || /open\s*long/i.test(String(m.dir || ''))) return '开多';
    if (m.dirZh === '开空' || /open\s*short/i.test(String(m.dir || ''))) return '开空';
    if (m.kind === 'open' && m.address) return m.side === 'sell' ? '开空' : '开多';
    return '';
  }
  function smartLabelText(m) {
    var dir = smartOpenDir(m);
    if (!dir) return '';
    var d = new Date(m.t), hh = isNaN(d) ? '--:--'
      : (d.getHours() < 10 ? '0' : '') + d.getHours() + ':' +
        (d.getMinutes() < 10 ? '0' : '') + d.getMinutes();
    var usd = m.sizeUsd, amt = usd == null ? '金额未知'
      : Math.abs(usd) >= 1e9 ? '$' + (Math.abs(usd) / 1e9).toFixed(2) + 'B'
      : Math.abs(usd) >= 1e6 ? '$' + (Math.abs(usd) / 1e6).toFixed(2) + 'M'
      : Math.abs(usd) >= 1e3 ? '$' + (Math.abs(usd) / 1e3).toFixed(1) + 'K'
      : '$' + Math.abs(usd).toFixed(0);
    var a = String(m.address || '');
    var short = a.length > 12 ? a.slice(0, 6) + '…' + a.slice(-4) : (a || '未知地址');
    return hh + ' ' + dir + ' ' + amt + ' ' + short;
  }
  /* 标签避让布局（纯函数，measure 由调用方注入便于单测）：
     优先关注地址、金额大、新近；逐个试候选位（同侧/翻侧/错层/横移），
     与已放标签（含 AI 标签）重叠就换位，全冲突则不画标签只留三角，
     保证标签互不遮挡、数量有界。返回 [{x,y,marker,text,rect}] */
  function layoutSmartLabels(items, opts) {
    opts = opts || {};
    var measure = opts.measure || function (t) { return t.length * 6.2; };
    var maxLabels = opts.maxLabels == null ? 10 : opts.maxLabels;
    var placed = (opts.placed || []).slice();
    var cands = (items || []).filter(function (it) { return smartOpenDir(it.marker); });
    cands.sort(function (a, b) {
      return ((b.marker.watched ? 1 : 0) - (a.marker.watched ? 1 : 0)) ||
        ((b.marker.sizeUsd || 0) - (a.marker.sizeUsd || 0)) ||
        (b.marker.t - a.marker.t);
    });
    var out = [];
    for (var i = 0; i < cands.length && out.length < maxLabels; i++) {
      var it = cands[i], m = it.marker, text = smartLabelText(m);
      var w = Math.ceil(measure(text)) + 12, h = 17;
      var below = m.side !== 'sell'; /* 开多三角在价下，标签再往下；开空反之 */
      var tries = [];
      [0, 1, 2].forEach(function (lane) {
        tries.push({ dy: (below ? 1 : -1) * (10 + lane * 20), dx: 0 });
        tries.push({ dy: (below ? -1 : 1) * (10 + lane * 20), dx: 0 });
        tries.push({ dy: (below ? 1 : -1) * (10 + lane * 20), dx: w / 2 + 14 });
        tries.push({ dy: (below ? 1 : -1) * (10 + lane * 20), dx: -w / 2 - 14 });
      });
      for (var j = 0; j < tries.length; j++) {
        var cx = it.x + tries[j].dx;
        var lx = clamp(cx - w / 2, opts.plotLeft + 2, opts.plotLeft + opts.plotW - w - 2);
        var ly = tries[j].dy > 0 ? it.y + tries[j].dy : it.y + tries[j].dy - h;
        ly = clamp(ly, opts.paneY + 50, opts.paneY + opts.paneH - h - 2); /* v3.51 聪明钱标签避让标题栏 */
        var rect = { x: lx, y: ly, w: w, h: h };
        var hit = placed.some(function (r) {
          return rect.x < r.x + r.w + 4 && rect.x + rect.w + 4 > r.x &&
                 rect.y < r.y + r.h + 3 && rect.y + rect.h + 3 > r.y;
        });
        if (!hit) {
          placed.push(rect);
          out.push({ x: it.x, y: it.y, marker: m, text: text, rect: rect });
          break;
        }
      }
    }
    return out;
  }

  // 把已投影到屏幕坐标的标记按网格聚合。
  // items: [{x,y,marker}] -> [{x,y,count,buy,sell,rep,markers}]
  // rep = 簇内“最重要”标记 (评分优先, 其次金额), 点击徽标时回调它。
  function aggregateMarkers(items, cellX, cellY) {
    var buckets = {}, order = [], i, it, key, b;
    for (i = 0; i < items.length; i++) {
      it = items[i];
      key = Math.floor(it.x / cellX) + ':' + Math.floor(it.y / cellY);
      b = buckets[key];
      if (!b) {
        b = buckets[key] = {
          x: 0, y: 0, count: 0, buy: 0, sell: 0,
          rep: it.marker, repWeight: -Infinity, markers: []
        };
        order.push(b);
      }
      b.x += it.x; b.y += it.y; b.count++;
      if (it.marker.side === 'sell') b.sell++; else b.buy++;
      b.markers.push(it.marker);
      var w = (it.marker.score != null ? it.marker.score * 10 : 0) +
        Math.log10(1 + (it.marker.sizeUsd || 0));
      if (w > b.repWeight) { b.repWeight = w; b.rep = it.marker; }
    }
    for (i = 0; i < order.length; i++) {
      order[i].x /= order[i].count;
      order[i].y /= order[i].count;
    }
    return order;
  }

  // 是否需要聚合 / 用多大网格: 可见标记越多或缩放越低, 网格越大,
  // 保证最终绘制的徽标数量有界 (约 <= 450), 数千标记也不卡。
  function aggregationCell(visibleCount, stepPx) {
    if (visibleCount <= 420 && stepPx >= 6.5) return 0; // 不聚合, 逐个画
    var scale = Math.sqrt(Math.max(1, visibleCount) / 420);
    return clamp(18 * scale, 18, 56);
  }

  /* ================= 实例注册表 (同币种画线同步 + 键盘焦点) ================= */
  var instances = [];
  var activeInstance = null;

  var FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
  var FIB_COLORS = ['#8b949e', '#f0b90b', '#ff8c42', '#4da3ff', '#b388ff', '#e84393', '#8b949e'];

  /* ================= 图表实例 ================= */

  function create(container, options) {
    if (!container || !container.appendChild) {
      throw new Error('ChartEngine.create: container 必须是 DOM 元素');
    }
    options = options || {};

    var cnColors = options.cnColors === true;
    var theme = options.theme === 'light' ? 'light' : 'dark';
    var upColor = options.upColor || (cnColors ? '#ea3943' : '#16c784');
    var downColor = options.downColor || (cnColors ? '#16c784' : '#ea3943');
    var BUY = '#16c784', SELL = '#ea3943'; // 标记恒定: 买绿卖红

    var palette = theme === 'light' ? {
      bg: options.background || '#ffffff',
      text: '#57606a', grid: 'rgba(0,0,0,0.07)', axis: 'rgba(0,0,0,0.14)',
      crosshair: 'rgba(0,0,0,0.45)', legend: '#24292f',
      tooltipBg: 'rgba(255,255,255,0.97)', tooltipText: '#24292f',
      tooltipBorder: 'rgba(0,0,0,0.15)', tagBg: '#57606a', stroke: '#ffffff'
    } : {
      bg: options.background || '#0b0e14',
      text: '#8b949e', grid: 'rgba(139,148,158,0.10)', axis: 'rgba(139,148,158,0.22)',
      crosshair: 'rgba(201,209,217,0.55)', legend: '#e6edf3',
      tooltipBg: 'rgba(22,27,34,0.97)', tooltipText: '#e6edf3',
      tooltipBorder: 'rgba(139,148,158,0.35)', tagBg: '#30363d', stroke: '#0b0e14'
    };

    var indicators = { ma: true, ema: false, boll: false, vwap: false, profile: false, volume: true, macd: true, rsi: false, kdj: false, atr: false, cvd: false };
    var volManaged = false; // 数组里出现过 VOL 后, 缺席才表示关成交量
    function applyIndicatorList(list) {
      if (!list) return;
      var alias = { MA: 'ma', SMA: 'ma', EMA: 'ema', BOLL: 'boll', BB: 'boll',
        MACD: 'macd', RSI: 'rsi', KDJ: 'kdj', ATR: 'atr', VWAP: 'vwap',
        PROFILE: 'profile', CHIP: 'profile', CVD: 'cvd', VOL: 'volume', VOLUME: 'volume' };
      if (Array.isArray(list)) {
        var next = { ma: false, ema: false, boll: false, vwap: false, profile: false,
          macd: false, rsi: false, kdj: false, atr: false, cvd: false,
          volume: indicators.volume };
        var sawVol = false;
        list.forEach(function (name) {
          var k = alias[String(name).toUpperCase()];
          if (k) { next[k] = true; if (k === 'volume') sawVol = true; }
        });
        if (sawVol) volManaged = true;
        else if (volManaged) next.volume = false;
        indicators = next;
      } else if (typeof list === 'object') {
        for (var key in list) {
          var k2 = alias[String(key).toUpperCase()] || String(key).toLowerCase();
          if (Object.prototype.hasOwnProperty.call(indicators, k2)) {
            indicators[k2] = !!list[key];
            if (k2 === 'volume') volManaged = true;
          }
        }
      }
    }
    if (options.indicators) applyIndicatorList(options.indicators);
    if (options.showVolume === false) { indicators.volume = false; volManaged = true; }

    /* ----- 状态 ----- */
    var symbolInfo = { symbol: '', interval: '', precision: null };
    if (options.symbol) symbolInfo.symbol = String(options.symbol);
    if (options.coin) symbolInfo.symbol = String(options.coin);
    if (options.interval != null) symbolInfo.interval = String(options.interval);
    else if (options.period != null) symbolInfo.interval = String(options.period);
    var intervalMs = parseInterval(options.intervalMs != null ? options.intervalMs
      : options.period != null ? options.period : options.interval);
    var linkGroup = options.linkGroup != null ? String(options.linkGroup)
      : options.linkId != null ? String(options.linkId) : null;
    var maxCandles = options.maxCandles > 0 ? options.maxCandles : 20000;

    var candles = [], rawCandles = [], markers = [], filteredMarkers = [];
    var dataVersion = 0, markerVersion = 0, drawVersion = 0, levelsVersion = 0;
    var flash = null; // {dir:1|-1, until:ms} 涨跌闪烁
    var lastTickPrice = null;
    var markerFilter = { mode: 'all' };
    var liqLevels = [], wallLevels = [], huntingZones = null; /* v3.51 猎杀区热力带 */
    var indCache = null;           // 指标缓存, 数据变更时失效, 按需计算
    var view = { start: 0, count: 0, initialized: false };
    var W = 0, H = 0, lastDpr = 0;
    var layout = null;
    var markerHits = [];           // [{x,y,r,marker,cluster|null}]
    var crosshair = null;          // {x,y,index}
    var crosshairCb = typeof options.onCrosshair === 'function' ? options.onCrosshair : null;
    var lastCbIndex = -2;
    var destroyed = false, rafId = 0, dirtyWhileHidden = false, isVisible = true;
    var drawingTool = null;        // null|'trend'|'hline'|'fib'|'delete'
    var drawings = [], selectedDrawingId = null, pendingPoint = null, pendingHover = null;
    var undoStack = [];
    var drawingSeq = 1;

    var FONT = '11px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", ' +
      '"Microsoft YaHei", Roboto, sans-serif';
    var FONT_BOLD = '600 ' + FONT;

    /* ----- DOM ----- */
    var prevPosition = '', changedPosition = false;
    try {
      if (global.getComputedStyle &&
          global.getComputedStyle(container).position === 'static') {
        prevPosition = container.style.position;
        container.style.position = 'relative';
        changedPosition = true;
      }
    } catch (e) { /* 忽略 */ }

    var canvas = document.createElement('canvas');
    canvas.style.cssText = 'display:block;width:100%;height:100%;' +
      'touch-action:none;cursor:crosshair;-webkit-tap-highlight-color:transparent;user-select:none;';
    container.appendChild(canvas);
    var ctx = canvas.getContext('2d');

    var tooltip = document.createElement('div');
    tooltip.style.cssText = 'position:absolute;display:none;pointer-events:none;z-index:10;' +
      'max-width:270px;padding:7px 10px;border-radius:6px;font-size:12px;line-height:1.55;' +
      'background:' + palette.tooltipBg + ';color:' + palette.tooltipText + ';' +
      'border:1px solid ' + palette.tooltipBorder + ';' +
      'box-shadow:0 4px 16px rgba(0,0,0,0.35);word-break:break-word;';
    container.appendChild(tooltip);
    function hideTooltip() { tooltip.style.display = 'none'; }

    /* ----- 画线持久化 (按币种) ----- */
    function drawingsKey() {
      return 'chainradar.drawings.v2.' + (symbolInfo.symbol || 'default');
    }
    function loadDrawings() {
      drawings = []; selectedDrawingId = null; pendingPoint = null; undoStack = [];
      try {
        var raw = global.localStorage && global.localStorage.getItem(drawingsKey());
        var arr = raw ? JSON.parse(raw) : [];
        if (Array.isArray(arr)) {
          drawings = arr.filter(function (d) {
            return d && ['trend','hline','vline','fib','rect','arrow','ray'].indexOf(d.type) >= 0 &&
              Array.isArray(d.points) && d.points.length >= 1 &&
              d.points.every(function (p) { return p && isNum(+p.time) && isNum(+p.price); });
          }).slice(0, 200).map(function (d) {
            return {
              id: d.id != null ? d.id : ('d' + (drawingSeq++)),
              type: d.type,
              points: d.points.map(function (p) { return { time: +p.time, price: +p.price }; })
            };
          });
        }
      } catch (e) { drawings = []; }
    }
    function saveDrawings(sync) {
      drawVersion++;
      try {
        if (global.localStorage) {
          global.localStorage.setItem(drawingsKey(), JSON.stringify(drawings));
        }
      } catch (e) { /* 存储不可用时静默 */ }
      if (sync !== false) {
        // 同币种的其它实例实时同步 (双图同币)
        instances.forEach(function (inst) {
          if (inst !== api && inst._symbol() === (symbolInfo.symbol || 'default')) {
            inst._adoptDrawings(JSON.parse(JSON.stringify(drawings)));
          }
        });
      }
    }
    function pushUndo() {
      undoStack.push(JSON.stringify(drawings));
      if (undoStack.length > 50) undoStack.shift();
    }
    loadDrawings();

    /* ----- 指标 (懒计算) ----- */
    function ensureInd(name) {
      if (!indCache) indCache = {};
      if (indCache[name] !== undefined) return indCache[name];
      var closes = candles.map(function (c) { return c.c; });
      var v = null;
      if (name === 'ma') v = { ma7: smaSeries(closes, 7), ma25: smaSeries(closes, 25), ma99: smaSeries(closes, 99) };
      else if (name === 'ema') v = { ema12: emaSeries(closes, 12), ema26: emaSeries(closes, 26) };
      else if (name === 'boll') v = bollSeries(closes, 20, 2);
      else if (name === 'macd') v = macdSeries(closes);
      else if (name === 'rsi') v = rsiSeries(closes, 14);
      else if (name === 'kdj') v = kdjSeries(candles, 9);
      else if (name === 'atr') v = atrSeries(candles, 14);
      else if (name === 'vwap') v = vwapSeries(candles);
      else if (name === 'cvd') v = cvdSeries(candles);
      indCache[name] = v;
      return v;
    }

    /* ----- 视图 ----- */
    function defaultCount() {
      var n = candles.length;
      return n ? clamp(Math.min(140, n), Math.min(30, n), n) : 0;
    }
    function resetView() {
      var n = candles.length;
      view.count = defaultCount();
      var pad = Math.min(8, view.count * 0.06);
      view.start = n - view.count + pad;
      view.initialized = n > 0;
      clampView();
    }
    function clampView() {
      var n = candles.length;
      if (!n) { view.start = 0; view.count = 0; return; }
      view.count = clamp(view.count || defaultCount(), Math.min(8, n), Math.max(8, n * 1.6));
      var minVisible = Math.min(10, view.count * 0.25);
      view.start = clamp(view.start, -(view.count - minVisible), n - minVisible);
    }

    /* ----- 布局与坐标换算 ----- */
    function computeLayout() {
      var axisW = W < 420 ? 60 : 72;
      var left = 2, top = 2, bottomH = 24;
      var plotW = Math.max(40, W - left - axisW);
      var plotH = Math.max(40, H - top - bottomH);
      var defs = [{ key: 'price', weight: 5 }];
      if (indicators.volume) defs.push({ key: 'volume', weight: 1.1 });
      if (indicators.cvd) defs.push({ key: 'cvd', weight: 1.25 });
      if (indicators.macd) defs.push({ key: 'macd', weight: 1.35 });
      if (indicators.rsi) defs.push({ key: 'rsi', weight: 1.35 });
      if (indicators.kdj) defs.push({ key: 'kdj', weight: 1.35 });
      if (indicators.atr) defs.push({ key: 'atr', weight: 1.1 });
      var gap = 5, totalW = 0, i;
      for (i = 0; i < defs.length; i++) totalW += defs[i].weight;
      var avail = plotH - gap * (defs.length - 1);
      var y = top, panes = {};
      for (i = 0; i < defs.length; i++) {
        var h = Math.max(22, avail * defs[i].weight / totalW);
        if (i === defs.length - 1) h = top + plotH - y;
        panes[defs[i].key] = { key: defs[i].key, y: y, h: h };
        y += h + gap;
      }
      return {
        left: left, top: top, axisW: axisW, plotW: plotW, plotH: plotH,
        bottomY: top + plotH, panes: panes,
        step: view.count > 0 ? plotW / view.count : plotW,
        pMin: 0, pMax: 1, i0: 0, i1: -1
      };
    }
    function xOfIndex(f) { return layout.left + (f - view.start + 0.5) * layout.step; }
    function indexFloatAtX(x) { return view.start + (x - layout.left) / layout.step - 0.5; }
    function yOfPrice(v) {
      var p = layout.panes.price;
      return p.y + (layout.pMax - v) / ((layout.pMax - layout.pMin) || 1) * p.h;
    }
    function priceAtY(y) {
      var p = layout.panes.price;
      return layout.pMax - (y - p.y) / p.h * (layout.pMax - layout.pMin);
    }
    function avgInterval() {
      var n = candles.length;
      return n > 1 ? (candles[n - 1].t - candles[0].t) / (n - 1) : 3600e3;
    }
    function timeOfIndexFloat(f) {
      var n = candles.length;
      if (!n) return 0;
      if (f <= 0) return candles[0].t + f * avgInterval();
      if (f >= n - 1) return candles[n - 1].t + (f - (n - 1)) * avgInterval();
      var i = Math.floor(f), frac = f - i;
      return candles[i].t + (candles[i + 1].t - candles[i].t) * frac;
    }
    function indexFloatOfTime(t) {
      var n = candles.length;
      if (!n) return 0;
      if (t <= candles[0].t) return (t - candles[0].t) / avgInterval();
      if (t >= candles[n - 1].t) return (n - 1) + (t - candles[n - 1].t) / avgInterval();
      var lo = 0, hi = n - 1;
      while (lo < hi) {
        var mid = (lo + hi) >> 1;
        if (candles[mid].t < t) lo = mid + 1; else hi = mid;
      }
      var i = lo; // 第一个 >= t
      var span = candles[i].t - candles[i - 1].t || 1;
      return (i - 1) + (t - candles[i - 1].t) / span;
    }
    var baseRendering = false;
    function focusIndex(fallback) {
      if (!baseRendering && crosshair && crosshair.index >= 0 && crosshair.index < candles.length) {
        return crosshair.index;
      }
      return fallback;
    }
    function fp(v) { return fmtPrice(v, symbolInfo.precision); }

    /* ----- 绘制原语 ----- */
    function drawLine(pane, values, i0, i1, min, max, color, width, dashed) {
      if (!values) return;
      var range = (max - min) || 1;
      var stride = Math.max(1, Math.floor((i1 - i0 + 1) / (layout.plotW * 1.5)));
      ctx.beginPath();
      ctx.strokeStyle = color;
      ctx.lineWidth = width || 1;
      ctx.lineJoin = 'round';
      if (dashed && ctx.setLineDash) ctx.setLineDash([4, 3]);
      var started = false, lastDrawn = -1;
      for (var i = i0; i <= i1; i += stride) {
        var v = values[i];
        if (v == null || !isFinite(v)) { started = false; continue; }
        var x = xOfIndex(i), y = pane.y + (max - v) / range * pane.h;
        if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
        lastDrawn = i;
      }
      if (started && lastDrawn !== i1 && values[i1] != null) {
        ctx.lineTo(xOfIndex(i1), pane.y + (max - values[i1]) / range * pane.h);
      }
      ctx.stroke();
      if (ctx.setLineDash) ctx.setLineDash([]);
    }
    function axisLabel(y, text, color) {
      ctx.fillStyle = color || palette.text;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, layout.left + layout.plotW + 5, y);
    }
    function paneLabel(pane, text) {
      ctx.fillStyle = palette.text;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(text, layout.left + 5, pane.y + 3);
    }
    function clipPlot(pane) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(layout.left, pane.y, layout.plotW, pane.h);
      ctx.clip();
    }

    /* ----- 主绘制: 静态层离屏缓存 + 叠加层(十字/图例/闪烁) ----- */
    var baseCanvas = null, baseCtx = null, baseKey = '', lastRender = null;
    function baseSignature() {
      return [W, H, lastDpr, view.start.toFixed(4), view.count.toFixed(4),
        dataVersion, markerVersion, drawVersion, levelsVersion,
        JSON.stringify(indicators), symbolInfo.symbol, symbolInfo.interval,
        selectedDrawingId, drawingTool,
        pendingPoint ? pendingPoint.time + ':' + pendingPoint.price : '',
        pendingHover ? pendingHover.time + ':' + pendingHover.price : '',
        upColor, downColor].join('|');
    }
    function draw() {
      rafId = 0;
      if (destroyed || W <= 0 || H <= 0) return;
      if (!isVisible) { dirtyWhileHidden = true; return; }
      dirtyWhileHidden = false;
      var key = baseSignature(), mainCtx = ctx;
      if (key !== baseKey || !baseCanvas) {
        if (!baseCanvas) { baseCanvas = document.createElement('canvas'); baseCtx = baseCanvas.getContext('2d'); }
        var bw = Math.round(W * lastDpr), bh = Math.round(H * lastDpr);
        if (baseCanvas.width !== bw || baseCanvas.height !== bh) { baseCanvas.width = bw; baseCanvas.height = bh; }
        ctx = baseCtx;
        ctx.setTransform(lastDpr, 0, 0, lastDpr, 0, 0);
        baseRendering = true;
        try { renderBase(); } finally { baseRendering = false; ctx = mainCtx; }
        baseKey = key;
      }
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(baseCanvas, 0, 0);
      ctx.restore();
      drawOverlay();
      if (flash && Date.now() < flash.until) requestDraw(); // 闪烁动画帧
      else flash = null;
    }
    function drawOverlay() {
      if (!candles.length || !layout || !lastRender) return;
      ctx.font = FONT;
      drawLegend(lastRender.i1, layout.panes.price);
      drawCrosshair(lastRender.i0, lastRender.i1, layout.panes.price);
      if (flash && Date.now() < flash.until) {
        var remain = (flash.until - Date.now()) / 450;
        var pane = layout.panes.price, last = candles[candles.length - 1];
        var x = xOfIndex(candles.length - 1), y = yOfPrice(last.c);
        var col = flash.dir >= 0 ? upColor : downColor;
        ctx.save();
        ctx.globalAlpha = 0.25 + 0.55 * remain;
        ctx.strokeStyle = col; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(clamp(x, layout.left, layout.left + layout.plotW), y, 7 + (1 - remain) * 9, 0, Math.PI * 2); ctx.stroke();
        ctx.globalAlpha = 0.10 * remain;
        ctx.fillStyle = col;
        ctx.fillRect(layout.left, pane.y, layout.plotW, pane.h);
        ctx.restore();
      }
    }
    function renderBase() {

      if (palette.bg !== 'transparent') {
        ctx.fillStyle = palette.bg;
        ctx.fillRect(0, 0, W, H);
      } else ctx.clearRect(0, 0, W, H);
      ctx.font = FONT;

      if (!candles.length) {
        layout = computeLayout();
        markerHits = []; lastRender = null;
        ctx.fillStyle = palette.text;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText((symbolInfo.symbol ? symbolInfo.symbol + ' · ' : '') + '暂无数据', W / 2, H / 2);
        return;
      }

      clampView();
      layout = computeLayout();
      var L = layout, panes = L.panes, pricePane = panes.price;
      var n = candles.length;
      var i0 = clamp(Math.floor(view.start), 0, n - 1);
      var i1 = clamp(Math.ceil(view.start + view.count) - 1, i0, n - 1);
      L.i0 = i0; L.i1 = i1;
      var i, c;

      /* 价格范围 (含主图叠加指标防裁切; 热力/墙不撑范围) */
      var pMin = Infinity, pMax = -Infinity;
      var overlays = [];
      if (indicators.ma) { var ma = ensureInd('ma'); overlays.push(ma.ma7, ma.ma25, ma.ma99); }
      if (indicators.ema) { var ema = ensureInd('ema'); overlays.push(ema.ema12, ema.ema26); }
      if (indicators.boll) { var boll = ensureInd('boll'); overlays.push(boll.upper, boll.lower); }
      if (indicators.vwap) overlays.push(ensureInd('vwap'));
      for (i = i0; i <= i1; i++) {
        c = candles[i];
        if (c.l < pMin) pMin = c.l;
        if (c.h > pMax) pMax = c.h;
        for (var s = 0; s < overlays.length; s++) {
          var ov = overlays[s][i];
          if (ov != null && isFinite(ov)) {
            if (ov < pMin) pMin = ov;
            if (ov > pMax) pMax = ov;
          }
        }
      }
      if (!isFinite(pMin) || !isFinite(pMax)) { pMin = 0; pMax = 1; }
      if (pMax === pMin) { var d0 = Math.abs(pMax) * 0.01 + 1e-9; pMax += d0; pMin -= d0; }
      var pad = (pMax - pMin) * 0.07;
      pMax += pad; pMin -= pad;
      L.pMin = pMin; L.pMax = pMax;
      var pRange = pMax - pMin;

      /* 时间网格 + 轴 */
      var spanMs = Math.max(1, candles[i1].t - candles[i0].t);
      var tickCount = clamp(Math.floor(L.plotW / 110), 2, 8);
      var lastTickText = '';
      ctx.textBaseline = 'top';
      for (var tIdx = 0; tIdx <= tickCount; tIdx++) {
        var ti = Math.round(i0 + (i1 - i0) * tIdx / tickCount);
        var tx = xOfIndex(ti);
        if (tx < L.left || tx > L.left + L.plotW) continue;
        ctx.strokeStyle = palette.grid;
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(tx, L.top); ctx.lineTo(tx, L.bottomY); ctx.stroke();
        var tText = fmtTime(candles[ti].t, spanMs);
        if (tText === lastTickText) continue;
        lastTickText = tText;
        ctx.fillStyle = palette.text;
        ctx.textAlign = tIdx === 0 ? 'left' : (tIdx === tickCount ? 'right' : 'center');
        ctx.fillText(tText, tx, L.bottomY + 6);
      }

      /* 价格网格 (nice ticks) + 右轴 */
      var step = niceStep(pRange, Math.max(3, Math.floor(pricePane.h / 52)));
      var firstTick = Math.ceil(pMin / step) * step;
      for (var pv = firstTick; pv <= pMax; pv += step) {
        var py = yOfPrice(pv);
        ctx.strokeStyle = palette.grid;
        ctx.beginPath(); ctx.moveTo(L.left, py); ctx.lineTo(L.left + L.plotW, py); ctx.stroke();
        axisLabel(py, fp(pv));
      }

      clipPlot(pricePane);

      /* 清算热力带 (K线之下): 颜色分多空, 透明度/厚度按金额对数归一 */
      drawLiquidationHeat(pricePane); drawHuntingZones(pricePane);
      /* 大单墙价位线 (K线之下, 标签在 K线之上补画) */
      var wallLabels = drawWalls(pricePane, false);

      /* BOLL 填充带 */
      if (indicators.boll) {
        var b = ensureInd('boll');
        var strideB = Math.max(1, Math.floor((i1 - i0 + 1) / (L.plotW * 1.5)));
        ctx.beginPath();
        var startedUp = false;
        for (i = i0; i <= i1; i += strideB) {
          if (b.upper[i] == null) continue;
          var bx = xOfIndex(i), by = yOfPrice(b.upper[i]);
          if (!startedUp) { ctx.moveTo(bx, by); startedUp = true; } else ctx.lineTo(bx, by);
        }
        for (i = i1; i >= i0; i -= strideB) {
          if (b.lower[i] == null) continue;
          ctx.lineTo(xOfIndex(i), yOfPrice(b.lower[i]));
        }
        if (startedUp) {
          ctx.closePath();
          ctx.fillStyle = theme === 'light' ? 'rgba(88,80,236,0.07)' : 'rgba(124,92,255,0.10)';
          ctx.fill();
        }
      }

      /* K线: step 过小时按像素列聚合 OHLC, 万根可见也不卡 */
      var bodyW = clamp(L.step * 0.65, 1, 18);
      var colAgg = null;
      if (L.step < 1.6) {
        colAgg = {};
        for (i = i0; i <= i1; i++) {
          c = candles[i];
          var px = Math.floor(xOfIndex(i));
          var col = colAgg[px];
          if (!col) colAgg[px] = { x: px + 0.5, o: c.o, h: c.h, l: c.l, c: c.c, v: c.v };
          else {
            if (c.h > col.h) col.h = c.h;
            if (c.l < col.l) col.l = c.l;
            col.c = c.c; col.v += c.v;
          }
        }
        for (var pxKey in colAgg) {
          var cc = colAgg[pxKey];
          var colColor = cc.c >= cc.o ? upColor : downColor;
          ctx.strokeStyle = colColor;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(cc.x, yOfPrice(cc.h));
          ctx.lineTo(cc.x, yOfPrice(cc.l));
          ctx.stroke();
          var cyO = yOfPrice(cc.o), cyC = yOfPrice(cc.c);
          ctx.fillStyle = colColor;
          ctx.fillRect(cc.x - 0.5, Math.min(cyO, cyC), 1, Math.max(1, Math.abs(cyC - cyO)));
        }
      } else {
        for (i = i0; i <= i1; i++) {
          c = candles[i];
          var color = c.c >= c.o ? upColor : downColor;
          var cx = xOfIndex(i);
          ctx.strokeStyle = color;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(cx, yOfPrice(c.h));
          ctx.lineTo(cx, yOfPrice(c.l));
          ctx.stroke();
          var yO = yOfPrice(c.o), yC = yOfPrice(c.c);
          ctx.fillStyle = color;
          ctx.fillRect(cx - bodyW / 2, Math.min(yO, yC), bodyW, Math.max(1, Math.abs(yC - yO)));
        }
      }

      /* 主图指标线 */
      if (indicators.boll) {
        var bb = ensureInd('boll');
        drawLine(pricePane, bb.upper, i0, i1, pMin, pMax, '#7c5cff', 1);
        drawLine(pricePane, bb.mid, i0, i1, pMin, pMax, '#9e8cff', 1, true);
        drawLine(pricePane, bb.lower, i0, i1, pMin, pMax, '#7c5cff', 1);
      }
      if (indicators.ma) {
        var mm = ensureInd('ma');
        drawLine(pricePane, mm.ma7, i0, i1, pMin, pMax, '#f0b90b', 1);
        drawLine(pricePane, mm.ma25, i0, i1, pMin, pMax, '#e84393', 1);
        drawLine(pricePane, mm.ma99, i0, i1, pMin, pMax, '#4da3ff', 1);
      }
      if (indicators.ema) {
        var ee = ensureInd('ema');
        drawLine(pricePane, ee.ema12, i0, i1, pMin, pMax, '#00b8c4', 1);
        drawLine(pricePane, ee.ema26, i0, i1, pMin, pMax, '#ff8c42', 1, true);
      }

      if (indicators.vwap) drawLine(pricePane, ensureInd('vwap'), i0, i1, pMin, pMax, '#ffcf5c', 1.4);
      if (indicators.profile) drawProfile(pricePane, i0, i1);

      /* 最新价线 */
      var last = candles[n - 1];
      var lastY = yOfPrice(last.c);
      var lastColor = last.c >= last.o ? upColor : downColor;
      if (lastY >= pricePane.y && lastY <= pricePane.y + pricePane.h) {
        ctx.strokeStyle = lastColor;
        ctx.globalAlpha = 0.7;
        if (ctx.setLineDash) ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(L.left, lastY); ctx.lineTo(L.left + L.plotW, lastY);
        ctx.stroke();
        if (ctx.setLineDash) ctx.setLineDash([]);
        ctx.globalAlpha = 1;
      }

      /* 画线工具 (趋势/水平/斐波) */
      drawDrawings(pricePane);
      /* 大单墙标签 */
      drawWalls(pricePane, true, wallLabels);
      /* 巨鲸/信号标记 (裁剪+聚合) */
      drawMarkers(pricePane, i0, i1);

      ctx.restore(); // 解除主图裁剪

      /* 最新价轴标签 */
      if (lastY >= pricePane.y && lastY <= pricePane.y + pricePane.h) {
        ctx.fillStyle = lastColor;
        ctx.fillRect(L.left + L.plotW + 1, lastY - 9, L.axisW - 2, 18);
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(fp(last.c), L.left + L.plotW + 1 + (L.axisW - 2) / 2, lastY);
      }

      /* 副图 */
      if (panes.volume) drawVolume(panes.volume, i0, i1, bodyW, colAgg);
      if (panes.cvd) drawCvd(panes.cvd, i0, i1);
      if (panes.macd) drawMacd(panes.macd, i0, i1, bodyW);
      if (panes.rsi) drawRsi(panes.rsi, i0, i1);
      if (panes.kdj) drawKdj(panes.kdj, i0, i1);
      if (panes.atr) drawAtr(panes.atr, i0, i1);

      /* 副图分隔线 */
      ctx.strokeStyle = palette.axis;
      ctx.lineWidth = 1;
      ['volume', 'cvd', 'macd', 'rsi', 'kdj', 'atr'].forEach(function (k) {
        if (!panes[k]) return;
        ctx.beginPath();
        ctx.moveTo(L.left, panes[k].y - 2.5);
        ctx.lineTo(L.left + L.plotW, panes[k].y - 2.5);
        ctx.stroke();
      });

      lastRender = { i0: i0, i1: i1 };
    }


    /* ----- v3.51 猎杀区热力带：上方红带空头猎杀/下方绿带多头猎杀，
       深浅=估算强度，向右延伸，扫过变暗标已扫，刺穿收回标猎杀确认 ----- */
    function drawHuntingZones(pane) {
      if (!huntingZones) return;
      var L = layout;
      [huntingZones.upper, huntingZones.lower].forEach(function (z) {
        if (!z) return;
        if (z.hi < L.pMin || z.lo > L.pMax) {
          /* 带在可视范围外：边缘指示，不让用户以为没区 */
          var above = z.lo > L.pMax;
          var ey = above ? pane.y + 64 : pane.y + pane.h - 14; if (L.plotW < 430) ey += above ? 0 : -18;
          var etext = (above ? '↑ ' : '↓ ') + (z.side === 'upper' ? '空头猎杀区 +' : '多头猎杀区 -') +
            z.distPct.toFixed(2) + '% 强度' + z.strength + '（估算·' + (huntingZones.period || '') + '，在图外）';
          ctx.font = 'bold 10px ' + FONT.slice(FONT.indexOf(' ') + 1);
          var etw = Math.min(L.plotW - 8, ctx.measureText(etext).width + 10);
          ctx.fillStyle = z.side === 'upper' ? 'rgba(120,20,20,0.88)' : 'rgba(8,90,55,0.88)';
          ctx.fillRect(L.left + L.plotW - etw - 4, ey - 8, etw, 16);
          ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
          ctx.fillText(etext, L.left + L.plotW - etw + 1, ey);
          ctx.font = FONT;
          return;
        }
        var y1 = yOfPrice(Math.min(z.hi, L.pMax)), y2 = yOfPrice(Math.max(z.lo, L.pMin));
        var rgb = z.side === 'upper' ? '255,70,70' : '40,220,140';
        var a = (z.confirm ? 0.14 : z.swept ? 0.05 : 0.08) + (z.strength / 100) * (z.confirm ? 0.26 : z.swept ? 0.08 : 0.22);
        var grad = ctx.createLinearGradient(L.left, 0, L.left + L.plotW, 0);
        grad.addColorStop(0, 'rgba(' + rgb + ',' + (a * 0.45).toFixed(3) + ')');
        grad.addColorStop(1, 'rgba(' + rgb + ',' + a.toFixed(3) + ')');
        ctx.fillStyle = grad;
        ctx.fillRect(L.left, Math.min(y1, y2), L.plotW, Math.max(4, Math.abs(y2 - y1)));
        ctx.fillStyle = 'rgba(' + rgb + ',0.75)';
        ctx.fillRect(L.left, yOfPrice(z.center) - 0.5, L.plotW, 1);
        var narrow = L.plotW < 430;
        var text = narrow
          ? (z.side === 'upper' ? '空猎 +' : '多猎 -') + z.distPct.toFixed(2) + '% 强' + z.strength +
            (z.confirm ? ' 确认' : z.broke ? ' 突破' : z.swept ? ' 已扫' : '') + ' 估算'
          : (z.side === 'upper' ? '空头猎杀区 +' : '多头猎杀区 -') +
            z.distPct.toFixed(2) + '% 强度' + z.strength + ' 估算·' + (huntingZones.period || '') +
            (z.confirm ? ' · ' + z.confirm + '确认' : z.broke ? ' · 已突破' : z.swept ? ' · 已扫' : '') +
            (z.tooClose && !z.broke ? ' · 太近风险高' : '');
        ctx.font = 'bold 10px ' + FONT.slice(FONT.indexOf(' ') + 1);
        var tw = ctx.measureText(text).width + 10;
        var ly = Math.max(pane.y + 58, Math.min(pane.y + pane.h - 12, yOfPrice(z.center)));
        /* v3.56 标签避让:上下带靠太近时上移/下移错开,窄屏左右分置不重叠挡字 */
        var other = z.side === 'upper' ? huntingZones.lower : huntingZones.upper;
        if (other && Math.abs(yOfPrice(other.center) - yOfPrice(z.center)) < 34)
          ly += z.side === 'upper' ? -13 : 13;
        ly = Math.max(pane.y + 50, Math.min(pane.y + pane.h - 10, ly));
        ctx.fillStyle = z.side === 'upper' ? 'rgba(120,20,20,0.88)' : 'rgba(8,90,55,0.88)';
        tw = Math.min(tw, L.plotW - 8);
        var lx = (narrow && z.side === 'lower') ? L.left + 4 : Math.max(L.left + 2, L.left + L.plotW - tw - 4);
        ctx.fillRect(lx, ly - 8, tw, 16);
        ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        ctx.fillText(text, lx + 5, ly);
        ctx.font = FONT;
      });
      /* 阶段1 真实(HL)清算带：黄虚线框+标签，与红绿估算带分开；
         只HL一所样本地址真实仓位聚合，非全市场。无数据不画不冒充。 */
      var real = huntingZones.real;
      if (real && real.available && real.nearest) {
        [real.nearest.upper, real.nearest.lower].forEach(function (b) {
          if (!b || b.priceHi < L.pMin || b.priceLo > L.pMax) return;
          var ry1 = yOfPrice(Math.min(b.priceHi, L.pMax));
          var ry2 = yOfPrice(Math.max(b.priceLo, L.pMin));
          ctx.save();
          ctx.fillStyle = 'rgba(255,209,102,0.10)';
          ctx.fillRect(L.left, Math.min(ry1, ry2), L.plotW, Math.max(3, Math.abs(ry2 - ry1)));
          ctx.strokeStyle = 'rgba(255,209,102,0.9)';
          ctx.setLineDash([5, 4]); ctx.lineWidth = 1;
          ctx.strokeRect(L.left + 0.5, Math.min(ry1, ry2) + 0.5,
            L.plotW - 1, Math.max(3, Math.abs(ry2 - ry1)));
          ctx.setLineDash([]);
          var usd = b.notionalUsd >= 1e4
            ? '$' + (b.notionalUsd / 1e4).toFixed(1).replace(/\.0$/, '') + '万'
            : '$' + Math.round(b.notionalUsd);
          var rtext = '真实(HL) ' + (b.side === 'upper' ? '空清 +' : '多清 -') +
            b.distPct.toFixed(2) + '% ' + usd + ' ' + b.count + '仓';
          ctx.font = 'bold 10px ' + FONT.slice(FONT.indexOf(' ') + 1);
          var rtw = Math.min(L.plotW - 8, ctx.measureText(rtext).width + 10);
          var rly = Math.max(pane.y + 58, Math.min(pane.y + pane.h - 12, yOfPrice(b.center)));
          ctx.fillStyle = 'rgba(90,64,0,0.92)';
          ctx.fillRect(L.left + 4, rly - 8, rtw, 16);
          ctx.fillStyle = '#ffd166'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
          ctx.fillText(rtext, L.left + 9, rly);
          ctx.font = FONT;
          ctx.restore();
        });
      }
    }
    /* ----- 清算热力带 ----- */
    function drawLiquidationHeat(pane) {
      if (!liqLevels.length) return;
      var L = layout;
      var inView = [];
      for (var i = 0; i < liqLevels.length && inView.length < 140; i++) {
        var lv = liqLevels[i];
        if (lv.price >= L.pMin && lv.price <= L.pMax) inView.push(lv);
      }
      if (!inView.length) return;
      var maxAmt = inView[0].amount || 1; // 已按金额降序
      var labeledY = [];
      // 小的先画, 大的压在上面
      for (var j = inView.length - 1; j >= 0; j--) {
        var level = inView[j];
        var y = yOfPrice(level.price);
        var intensity = level.amount > 0
          ? Math.log10(1 + level.amount) / Math.log10(1 + maxAmt) : 0.15;
        var bandH = 3 + intensity * 11;
        var rgb = level.side === 'short' ? '46,230,168' : '255,92,92';
        ctx.fillStyle = 'rgba(' + rgb + ',' + (0.05 + intensity * 0.30).toFixed(3) + ')';
        ctx.fillRect(L.left, y - bandH / 2, L.plotW, bandH);
        ctx.fillStyle = 'rgba(' + rgb + ',' + (0.25 + intensity * 0.55).toFixed(3) + ')';
        ctx.fillRect(L.left, y - 0.5, L.plotW, 1);
      }
      // 仅给最大的几条打标签, 且互不重叠
      ctx.font = '10px ' + FONT.slice(FONT.indexOf(' ') + 1);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      for (var k = 0; k < inView.length && labeledY.length < 5; k++) {
        var top = inView[k];
        if (!(top.amount > 0)) break;
        var ty = yOfPrice(top.price);
        var clash = labeledY.some(function (yy) { return Math.abs(yy - ty) < 15; });
        if (clash) continue;
        labeledY.push(ty);
        var text = '强平' + (top.side === 'short' ? '空 ' : '多 ') + fmtUsd(top.amount);
        var tw = ctx.measureText(text).width + 8;
        ctx.fillStyle = top.side === 'short' ? 'rgba(10,80,60,0.85)' : 'rgba(110,25,25,0.85)';
        ctx.fillRect(L.left + 4, ty - 8, tw, 16);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(text, L.left + 8, ty);
      }
      ctx.font = FONT;
    }

    /* ----- 大单墙 ----- */
    function drawWalls(pane, labelsOnly, precomputed) {
      var L = layout;
      if (labelsOnly) {
        if (!precomputed || !precomputed.length) return;
        ctx.font = '10px ' + FONT.slice(FONT.indexOf(' ') + 1);
        ctx.textBaseline = 'middle';
        precomputed.forEach(function (lb) {
          var tw = ctx.measureText(lb.text).width + 8;
          ctx.fillStyle = lb.side === 'ask' ? 'rgba(110,25,25,0.88)' : 'rgba(10,80,60,0.88)';
          ctx.fillRect(L.left + L.plotW - tw - 4, lb.y - 8, tw, 16);
          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'left';
          ctx.fillText(lb.text, L.left + L.plotW - tw, lb.y);
        });
        ctx.font = FONT;
        return;
      }
      if (!wallLevels.length) return [];
      var inView = [];
      for (var i = 0; i < wallLevels.length && inView.length < 60; i++) {
        var lv = wallLevels[i];
        if (lv.price >= L.pMin && lv.price <= L.pMax) inView.push(lv);
      }
      if (!inView.length) return [];
      var maxAmt = inView[0].amount || 1;
      for (var j = inView.length - 1; j >= 0; j--) {
        var level = inView[j];
        var y = yOfPrice(level.price);
        var intensity = level.amount > 0
          ? Math.log10(1 + level.amount) / Math.log10(1 + maxAmt) : 0.2;
        ctx.strokeStyle = level.side === 'ask'
          ? 'rgba(234,57,67,' + (0.35 + intensity * 0.6).toFixed(3) + ')'
          : 'rgba(22,199,132,' + (0.35 + intensity * 0.6).toFixed(3) + ')';
        ctx.lineWidth = 1 + intensity * 2.5;
        if (ctx.setLineDash) ctx.setLineDash([7, 4]);
        ctx.beginPath();
        ctx.moveTo(L.left, y); ctx.lineTo(L.left + L.plotW, y);
        ctx.stroke();
        if (ctx.setLineDash) ctx.setLineDash([]);
      }
      ctx.lineWidth = 1;
      var labels = [], labeledY = [];
      for (var k = 0; k < inView.length && labels.length < 8; k++) {
        var top = inView[k];
        var ty = yOfPrice(top.price);
        if (labeledY.some(function (yy) { return Math.abs(yy - ty) < 15; })) continue;
        labeledY.push(ty);
        labels.push({
          y: ty, side: top.side,
          text: (top.side === 'ask' ? '卖墙 ' : '买墙 ') +
            (top.amount > 0 ? fmtUsd(top.amount) : fp(top.price))
        });
      }
      return labels;
    }

    /* ----- 副图: 成交量 / CVD / MACD / RSI ----- */
    function drawVolume(pane, i0, i1, bodyW, colAgg) {
      var L = layout, i, c;
      var vMax = 0;
      if (colAgg) {
        for (var k in colAgg) if (colAgg[k].v > vMax) vMax = colAgg[k].v;
      } else {
        for (i = i0; i <= i1; i++) if (candles[i].v > vMax) vMax = candles[i].v;
      }
      if (vMax <= 0) vMax = 1;
      ctx.globalAlpha = 0.65;
      if (colAgg) {
        for (var px in colAgg) {
          var col = colAgg[px];
          var vh = col.v / vMax * (pane.h - 14);
          ctx.fillStyle = col.c >= col.o ? upColor : downColor;
          ctx.fillRect(col.x - 0.5, pane.y + pane.h - vh, 1, vh);
        }
      } else {
        for (i = i0; i <= i1; i++) {
          c = candles[i];
          var h = c.v / vMax * (pane.h - 14);
          ctx.fillStyle = c.c >= c.o ? upColor : downColor;
          ctx.fillRect(xOfIndex(i) - bodyW / 2, pane.y + pane.h - h, bodyW, h);
        }
      }
      ctx.globalAlpha = 1;
      paneLabel(pane, '量 ' + fmtVol(candles[focusIndex(i1)].v));
      axisLabel(pane.y + 7, fmtVol(vMax));
    }

    function drawCvd(pane, i0, i1) {
      var series = ensureInd('cvd');
      if (!series) {
        paneLabel(pane, 'CVD 无数据 (需 takerBuy/takerSell 或 cvd 序列)');
        return;
      }
      var min = Infinity, max = -Infinity, i, v;
      for (i = i0; i <= i1; i++) {
        v = series[i];
        if (v == null) continue;
        if (v < min) min = v;
        if (v > max) max = v;
      }
      if (!isFinite(min)) { paneLabel(pane, 'CVD --'); return; }
      if (max === min) { max += 1; min -= 1; }
      var padY = (max - min) * 0.1;
      max += padY; min -= padY;
      function yCvd(val) { return pane.y + (max - val) / (max - min) * pane.h; }
      // 零轴
      if (min < 0 && max > 0) {
        ctx.strokeStyle = palette.axis;
        ctx.beginPath();
        ctx.moveTo(layout.left, yCvd(0));
        ctx.lineTo(layout.left + layout.plotW, yCvd(0));
        ctx.stroke();
      }
      // 面积填充 (相对零轴或底部)
      var baseY = (min < 0 && max > 0) ? yCvd(0) : pane.y + pane.h;
      var stride = Math.max(1, Math.floor((i1 - i0 + 1) / (layout.plotW * 1.5)));
      ctx.beginPath();
      var started = false, firstX = 0, lastX = 0;
      for (i = i0; i <= i1; i += stride) {
        v = series[i];
        if (v == null) continue;
        var x = xOfIndex(i);
        if (!started) { ctx.moveTo(x, yCvd(v)); firstX = x; started = true; }
        else ctx.lineTo(x, yCvd(v));
        lastX = x;
      }
      if (started) {
        ctx.lineTo(lastX, baseY); ctx.lineTo(firstX, baseY); ctx.closePath();
        ctx.fillStyle = 'rgba(0,184,196,0.13)';
        ctx.fill();
      }
      drawLine(pane, series, i0, i1, min, max, '#00b8c4', 1.3);
      var fv = series[focusIndex(i1)];
      paneLabel(pane, 'CVD ' + (fv == null ? '--' : fmtVol(fv)));
      axisLabel(pane.y + 7, fmtVol(max - padY));
      axisLabel(pane.y + pane.h - 7, fmtVol(min + padY));
    }

    function drawMacd(pane, i0, i1, bodyW) {
      var macd = ensureInd('macd');
      var mAbs = 0, i;
      for (i = i0; i <= i1; i++) {
        var vals = [macd.dif[i], macd.dea[i], macd.hist[i]];
        for (var vi = 0; vi < 3; vi++) {
          if (vals[vi] != null && Math.abs(vals[vi]) > mAbs) mAbs = Math.abs(vals[vi]);
        }
      }
      if (mAbs <= 0) mAbs = 1;
      mAbs *= 1.15;
      var midY = pane.y + pane.h / 2;
      function yMacd(v) { return midY - v / mAbs * (pane.h / 2); }
      ctx.strokeStyle = palette.axis;
      ctx.beginPath();
      ctx.moveTo(layout.left, midY);
      ctx.lineTo(layout.left + layout.plotW, midY);
      ctx.stroke();
      var stride = Math.max(1, Math.floor((i1 - i0 + 1) / layout.plotW));
      ctx.globalAlpha = 0.7;
      for (i = i0; i <= i1; i += stride) {
        var hv = macd.hist[i];
        if (hv == null) continue;
        ctx.fillStyle = hv >= 0 ? upColor : downColor;
        var hy = yMacd(hv);
        var w = stride > 1 ? 1 : bodyW;
        ctx.fillRect(xOfIndex(i) - w / 2, Math.min(hy, midY), w, Math.max(1, Math.abs(midY - hy)));
      }
      ctx.globalAlpha = 1;
      drawLine(pane, macd.dif, i0, i1, -mAbs, mAbs, '#4da3ff', 1);
      drawLine(pane, macd.dea, i0, i1, -mAbs, mAbs, '#f0b90b', 1);
      var fi = focusIndex(i1);
      paneLabel(pane, layout.plotW < 430 ? 'MACD' : 'MACD  DIF ' + fp(macd.dif[fi]) + '  DEA ' + fp(macd.dea[fi]) + '  柱 ' + fp(macd.hist[fi])); /* v3.51 小图缩短 */
      axisLabel(pane.y + 7, fp(mAbs / 1.15));
      axisLabel(pane.y + pane.h - 7, fp(-mAbs / 1.15));
    }

    function drawRsi(pane, i0, i1) {
      var rsi = ensureInd('rsi');
      function yRsi(v) { return pane.y + (100 - v) / 100 * pane.h; }
      // 超买/超卖区底色
      ctx.fillStyle = 'rgba(234,57,67,0.06)';
      ctx.fillRect(layout.left, yRsi(100), layout.plotW, yRsi(70) - yRsi(100));
      ctx.fillStyle = 'rgba(22,199,132,0.06)';
      ctx.fillRect(layout.left, yRsi(30), layout.plotW, yRsi(0) - yRsi(30));
      ctx.strokeStyle = palette.grid;
      if (ctx.setLineDash) ctx.setLineDash([4, 3]);
      [30, 50, 70].forEach(function (lv) {
        ctx.beginPath();
        ctx.moveTo(layout.left, yRsi(lv));
        ctx.lineTo(layout.left + layout.plotW, yRsi(lv));
        ctx.stroke();
      });
      if (ctx.setLineDash) ctx.setLineDash([]);
      drawLine(pane, rsi, i0, i1, 0, 100, '#b388ff', 1.2);
      var val = rsi[focusIndex(i1)];
      paneLabel(pane, 'RSI14 ' + (val == null ? '--' : val.toFixed(1)));
      axisLabel(yRsi(70), '70');
      axisLabel(yRsi(30), '30');
    }

    /* ----- 画线渲染 ----- */
    function drawingScreenPoints(d) {
      return d.points.map(function (p) {
        return { x: xOfIndex(indexFloatOfTime(p.time)), y: yOfPrice(p.price), price: p.price };
      });
    }
    function drawOneDrawing(d, isPreview) {
      var L = layout, pane = L.panes.price;
      var pts = drawingScreenPoints(d);
      var selected = !isPreview && d.id === selectedDrawingId;
      ctx.save();
      if (isPreview && ctx.setLineDash) ctx.setLineDash([5, 4]);
      if (d.type === 'hline') {
        var y = pts[0].y;
        ctx.strokeStyle = selected ? '#7cc0ff' : '#4da3ff';
        ctx.lineWidth = selected ? 1.8 : 1.2;
        ctx.beginPath();
        ctx.moveTo(L.left, y); ctx.lineTo(L.left + L.plotW, y);
        ctx.stroke();
        // 价格标签贴右内侧
        ctx.font = '10px ' + FONT.slice(FONT.indexOf(' ') + 1);
        var text = fp(pts[0].price);
        var tw = ctx.measureText(text).width + 8;
        ctx.fillStyle = '#1f4d7a';
        ctx.fillRect(L.left + L.plotW - tw - 2, y - 8, tw, 16);
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        ctx.fillText(text, L.left + L.plotW - tw + 2, y);
        ctx.font = FONT;
      } else if (d.type === 'trend' && pts.length >= 2) {
        ctx.strokeStyle = selected ? '#ffd24d' : '#f0b90b';
        ctx.lineWidth = selected ? 2 : 1.5;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        ctx.lineTo(pts[1].x, pts[1].y);
        ctx.stroke();
      } else if (d.type === 'ray' && pts.length >= 2) {
        var rdx2 = pts[1].x - pts[0].x, rdy2 = pts[1].y - pts[0].y;
        var rl2 = Math.sqrt(rdx2*rdx2 + rdy2*rdy2) || 1;
        ctx.strokeStyle = selected ? '#7cc0ff' : '#00b8c4';
        ctx.lineWidth = selected ? 2 : 1.5;
        ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y);
        ctx.lineTo(pts[0].x + rdx2/rl2*4000, pts[0].y + rdy2/rl2*4000); ctx.stroke();
      } else if (d.type === 'vline') {
        ctx.strokeStyle = selected ? '#7cc0ff' : '#4da3ff';
        ctx.lineWidth = selected ? 1.8 : 1.2;
        ctx.beginPath(); ctx.moveTo(pts[0].x, pane.y); ctx.lineTo(pts[0].x, pane.y + pane.h); ctx.stroke();
        ctx.font = '10px ' + FONT.slice(FONT.indexOf(' ') + 1);
        var vt = fmtTimeFull(d.points[0].time, intervalMs && intervalMs < 60000);
        var vtw = ctx.measureText(vt).width + 8;
        ctx.fillStyle = '#1f4d7a';
        ctx.fillRect(clamp(pts[0].x - vtw / 2, L.left, L.left + L.plotW - vtw), pane.y + 2, vtw, 16);
        ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(vt, clamp(pts[0].x, L.left + vtw / 2, L.left + L.plotW - vtw / 2), pane.y + 10);
        ctx.font = FONT;
      } else if (d.type === 'rect' && pts.length >= 2) {
        var rx = Math.min(pts[0].x, pts[1].x), ry = Math.min(pts[0].y, pts[1].y);
        var rw = Math.abs(pts[1].x - pts[0].x), rh = Math.abs(pts[1].y - pts[0].y);
        ctx.fillStyle = selected ? 'rgba(77,163,255,0.18)' : 'rgba(77,163,255,0.10)';
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeStyle = selected ? '#7cc0ff' : '#4da3ff';
        ctx.lineWidth = selected ? 1.8 : 1.2;
        ctx.strokeRect(rx, ry, rw, rh);
        ctx.font = '10px ' + FONT.slice(FONT.indexOf(' ') + 1);
        ctx.fillStyle = '#7cc0ff'; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
        var hiP = Math.max(d.points[0].price, d.points[1].price);
        var loP = Math.min(d.points[0].price, d.points[1].price);
        ctx.fillText(fp(hiP) + ' ~ ' + fp(loP) + (loP ? '  ' + ((hiP - loP) / loP * 100).toFixed(2) + '%' : ''), rx + 3, ry - 2);
        ctx.font = FONT;
      } else if (d.type === 'arrow' && pts.length >= 2) {
        ctx.strokeStyle = selected ? '#ffd24d' : '#f0b90b';
        ctx.fillStyle = ctx.strokeStyle;
        ctx.lineWidth = selected ? 2.2 : 1.8;
        ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y); ctx.lineTo(pts[1].x, pts[1].y); ctx.stroke();
        var ang = Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x), ah = 13;
        ctx.beginPath();
        ctx.moveTo(pts[1].x, pts[1].y);
        ctx.lineTo(pts[1].x - ah * Math.cos(ang - 0.45), pts[1].y - ah * Math.sin(ang - 0.45));
        ctx.lineTo(pts[1].x - ah * Math.cos(ang + 0.45), pts[1].y - ah * Math.sin(ang + 0.45));
        ctx.closePath(); ctx.fill();
      } else if (d.type === 'fib' && pts.length >= 2) {
        var p0 = d.points[0].price, p1 = d.points[1].price;
        var x0 = Math.min(pts[0].x, pts[1].x);
        ctx.font = '10px ' + FONT.slice(FONT.indexOf(' ') + 1);
        ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        FIB_LEVELS.forEach(function (lv, idx) {
          var price = p0 + (p1 - p0) * lv;
          var ly = yOfPrice(price);
          if (ly < pane.y - 4 || ly > pane.y + pane.h + 4) return;
          ctx.strokeStyle = FIB_COLORS[idx];
          ctx.globalAlpha = selected ? 0.95 : 0.75;
          ctx.lineWidth = lv === 0.618 ? 1.6 : 1;
          ctx.beginPath();
          ctx.moveTo(x0, ly); ctx.lineTo(L.left + L.plotW, ly);
          ctx.stroke();
          ctx.globalAlpha = 1;
          ctx.fillStyle = FIB_COLORS[idx];
          ctx.fillText(lv.toFixed(3) + '  ' + fp(price), x0 + 4, ly - 7);
        });
        ctx.font = FONT;
        // 锚点连线
        ctx.strokeStyle = 'rgba(179,136,255,0.6)';
        ctx.lineWidth = 1;
        if (ctx.setLineDash) ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y); ctx.lineTo(pts[1].x, pts[1].y);
        ctx.stroke();
        if (ctx.setLineDash) ctx.setLineDash([]);
      }
      ctx.restore();
      if (selected || isPreview) {
        pts.forEach(function (p) {
          ctx.fillStyle = palette.bg !== 'transparent' ? palette.bg : '#0b0e14';
          ctx.strokeStyle = '#f0b90b';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
          ctx.fill(); ctx.stroke();
        });
      }
    }
    function drawDrawings(pane) {
      drawings.forEach(function (d) { drawOneDrawing(d, false); });
      if (pendingPoint && pendingHover && ['trend','fib','rect','arrow','ray'].indexOf(drawingTool) >= 0) {
        drawOneDrawing({
          id: '__preview', type: drawingTool,
          points: [pendingPoint, pendingHover]
        }, true);
      } else if (pendingHover && (drawingTool === 'hline' || drawingTool === 'vline')) {
        drawOneDrawing({ id: '__preview', type: drawingTool, points: [pendingHover] }, true);
      }
    }

    /* ----- 标记渲染: 裁剪 -> (聚合|逐个) ----- */
    function markerSize(m) {
      var byUsd = m.sizeUsd > 0 ? clamp(Math.log10(m.sizeUsd / 1e4), 0, 2.2) : 0;
      var byScore = m.score != null ? m.score * 1.6 : 0;
      return 5.5 + byUsd * 1.1 + byScore;
    }

    /* v3.7 标注标签避让：按强度+新近优先占位，重叠的只留三角不画标签 */
    function layoutAiLabels(items, pane) {
      var placed = [], show = {};
      var ai = items.filter(function (it) { return it.marker.kind === 'ai-signal' && it.marker.label; });
      ai.sort(function (a, b) {
        return ((b.marker.strength || 0) + b.x / 100) - ((a.marker.strength || 0) + a.x / 100); });
      ctx.font = '700 10.5px ' + FONT.slice(FONT.indexOf(' ') + 1);
      ai.forEach(function (it) {
        var m = it.marker, sz = markerSize(m), isBuy = m.side !== 'sell';
        var tw = ctx.measureText(m.label).width + 12;
        var lx = clamp(it.x - tw / 2, layout.left + 2, layout.left + layout.plotW - tw - 2);
        var ly = isBuy ? it.y + sz + 3 : it.y - sz - 19;
        ly = clamp(ly, pane.y + 2, pane.y + pane.h - 18);
        var rect = { x: lx, y: ly, w: tw, h: 16 };
        var hit = placed.some(function (r) {
          return rect.x < r.x + r.w + 4 && rect.x + rect.w + 4 > r.x &&
                 rect.y < r.y + r.h + 3 && rect.y + rect.h + 3 > r.y; });
        if (!hit) { placed.push(rect); show[m.t + '|' + m.label] = rect; }
      });
      ctx.font = FONT;
      return show;
    }
    function drawMarkers(pane, i0, i1) {
      markerHits = [];
      if (!filteredMarkers.length) return;
      var L = layout;
      var winLo = timeOfIndexFloat(view.start - 1);
      var winHi = timeOfIndexFloat(view.start + view.count);
      // 二分定位时间窗起点, 只遍历窗内标记
      var lo = 0, hi = filteredMarkers.length;
      while (lo < hi) {
        var mid = (lo + hi) >> 1;
        if (filteredMarkers[mid].t < winLo) lo = mid + 1; else hi = mid;
      }
      var items = [];
      var candlePtr = Math.max(0, i0 - 2);
      for (var mi = lo; mi < filteredMarkers.length; mi++) {
        var m = filteredMarkers[mi];
        if (m.t > winHi) break;
        // 指针行走求浮点下标 (标记与K线都已排序, 线性)
        while (candlePtr < candles.length - 1 && candles[candlePtr + 1].t <= m.t) candlePtr++;
        var fIdx;
        if (m.t <= candles[0].t) fIdx = (m.t - candles[0].t) / avgInterval();
        else if (candlePtr >= candles.length - 1) {
          fIdx = (candles.length - 1) + (m.t - candles[candles.length - 1].t) / avgInterval();
        } else {
          var span = candles[candlePtr + 1].t - candles[candlePtr].t || 1;
          fIdx = candlePtr + clamp((m.t - candles[candlePtr].t) / span, 0, 1);
        }
        var x = xOfIndex(fIdx);
        if (x < L.left - 16 || x > L.left + L.plotW + 16) continue;
        var isBuy = m.side !== 'sell';
        var anchorPrice = m.price != null ? m.price
          : candles[clamp(Math.round(fIdx), 0, candles.length - 1)][isBuy ? 'l' : 'h'];
        var anchorY = yOfPrice(anchorPrice);
        if (anchorY < pane.y - 24 || anchorY > pane.y + pane.h + 24) continue; // 价格裁剪
        var sz = markerSize(m);
        var y = clamp(isBuy ? anchorY + sz + 5 : anchorY - sz - 5,
          pane.y + sz, pane.y + pane.h - sz);
        items.push({ x: x, y: y, marker: m });
      }
      if (!items.length) return;

      var labelRects = layoutAiLabels(items, pane);
      var aiItems = items.filter(function (it) { return it.marker.kind === 'ai-signal'; });
      var otherItems = items.filter(function (it) { return it.marker.kind !== 'ai-signal'; });
      aiItems.forEach(function (it) {
        drawSingleMarker(it.x, it.y, it.marker, labelRects[it.marker.t + '|' + it.marker.label] || null); });
      items = otherItems;
      if (!items.length) return;
      /* v3.28 聪明钱开多/开空文字标签：避让 AI 标签与彼此，窄屏少标，
         其余开仓仍有三角可点。标签最后画，保证在最上层可读可点。 */
      ctx.font = '600 10.5px ' + FONT.slice(FONT.indexOf(' ') + 1);
      var smartLabels = layoutSmartLabels(items, {
        plotLeft: L.left, plotW: L.plotW, paneY: pane.y, paneH: pane.h,
        maxLabels: L.plotW < 520 ? 6 : 10,
        placed: Object.keys(labelRects).map(function (k) { return labelRects[k]; }),
        measure: function (t) { return ctx.measureText(t).width; }
      });
      ctx.font = FONT;
      var cell = aggregationCell(items.length, L.step);
      if (cell > 0) {
        var clusters = aggregateMarkers(items, cell, cell);
        clusters.forEach(function (cl) {
          if (cl.count === 1) { drawSingleMarker(cl.x, cl.y, cl.rep); return; }
          var r = clamp(7.5 + Math.log10(cl.count) * 2.2, 7.5, 11);
          var x = clamp(cl.x, L.left + r, L.left + L.plotW - r);
          var y = clamp(cl.y, pane.y + r, pane.y + pane.h - r);
          // 买卖占比饼图徽标
          var buyFrac = cl.buy / cl.count;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fillStyle = SELL;
          ctx.fill();
          if (buyFrac > 0) {
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.arc(x, y, r, -Math.PI / 2, -Math.PI / 2 + buyFrac * Math.PI * 2);
            ctx.closePath();
            ctx.fillStyle = BUY;
            ctx.fill();
          }
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.strokeStyle = palette.stroke;
          ctx.lineWidth = 1.5;
          ctx.stroke();
          ctx.fillStyle = '#ffffff';
          ctx.font = '700 ' + (cl.count >= 100 ? 9 : 10) + 'px ' +
            FONT.slice(FONT.indexOf(' ') + 1);
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(cl.count > 999 ? '999+' : String(cl.count), x, y + 0.5);
          ctx.font = FONT;
          markerHits.push({ x: x, y: y, r: r + 5, marker: cl.rep, cluster: cl.markers });
        });
      } else {
        items.forEach(function (it) { drawSingleMarker(it.x, it.y, it.marker); });
      }
      smartLabels.forEach(function (lb) { drawSmartLabel(lb); });
    }
    function drawSmartLabel(lb) {
      var m = lb.marker, r = lb.rect;
      var color = m.side === 'sell' ? SELL : BUY;
      /* 引线：标签错位时连回三角点位，看清是哪一笔 */
      ctx.strokeStyle = color; ctx.globalAlpha = 0.65; ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(lb.x, lb.y);
      ctx.lineTo(clamp(lb.x, r.x + 6, r.x + r.w - 6), lb.y < r.y ? r.y : r.y + r.h);
      ctx.stroke(); ctx.globalAlpha = 1;
      ctx.fillStyle = 'rgba(10,14,22,0.88)';
      if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(r.x, r.y, r.w, r.h, 4); ctx.fill(); }
      else ctx.fillRect(r.x, r.y, r.w, r.h);
      ctx.strokeStyle = color; ctx.lineWidth = 1;
      if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(r.x, r.y, r.w, r.h, 4); ctx.stroke(); }
      else ctx.strokeRect(r.x, r.y, r.w, r.h);
      ctx.fillStyle = '#ffffff';
      ctx.font = '600 10.5px ' + FONT.slice(FONT.indexOf(' ') + 1);
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(lb.text, r.x + r.w / 2, r.y + r.h / 2 + 0.5);
      ctx.font = FONT;
      markerHits.push({ x: r.x + r.w / 2, y: r.y + r.h / 2, r: 15,
        rect: r, marker: m, cluster: null });
    }

    function drawSingleMarker(x, y, m, labelRect) {
      var isBuy = m.side !== 'sell';
      var isClose = m.kind === 'close';
      var color = isBuy ? BUY : SELL;
      var sz = markerSize(m);
      // 信号评分: 低分淡化, 高分金色光环
      ctx.globalAlpha = (m.score != null && m.score < 0.5) ? 0.5 + m.score : 1;
      if (m.score != null && m.score >= 0.8) {
        ctx.beginPath();
        ctx.arc(x, y, sz + 4.5, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(240,185,11,0.95)';
        ctx.lineWidth = 1.8;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(x, y, sz + 7.5, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(240,185,11,0.35)';
        ctx.lineWidth = 2.5;
        ctx.stroke();
      } else if (m.score != null && m.score >= 0.6) {
        ctx.beginPath();
        ctx.arc(x, y, sz + 3.5, 0, Math.PI * 2);
        ctx.strokeStyle = color;
        ctx.globalAlpha *= 0.55;
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      if (m.watched) {
        ctx.beginPath();
        ctx.arc(x, y, sz + 2.5, 0, Math.PI * 2);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      ctx.beginPath();
      if (isBuy) {
        ctx.moveTo(x, y - sz);
        ctx.lineTo(x - sz, y + sz * 0.8);
        ctx.lineTo(x + sz, y + sz * 0.8);
      } else {
        ctx.moveTo(x, y + sz);
        ctx.lineTo(x - sz, y - sz * 0.8);
        ctx.lineTo(x + sz, y - sz * 0.8);
      }
      ctx.closePath();
      if (isClose) {
        ctx.fillStyle = palette.bg !== 'transparent' ? palette.bg : 'rgba(0,0,0,0)';
        ctx.fill();
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(x, y + (isBuy ? sz * 0.18 : -sz * 0.18), 1.8, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
      } else {
        ctx.fillStyle = color;
        ctx.fill();
        ctx.strokeStyle = palette.stroke;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      if (m.kind === 'ai-signal' && m.label && labelRect) {
        ctx.font = '700 10.5px ' + FONT.slice(FONT.indexOf(' ') + 1);
        var tw = labelRect.w;
        var lx = labelRect.x;
        var ly = labelRect.y;
        ctx.fillStyle = color;
        if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(lx, ly, tw, 16, 8); ctx.fill(); }
        else ctx.fillRect(lx, ly, tw, 16);
        ctx.fillStyle = '#ffffff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(m.label, lx + tw / 2, ly + 8.5);
        ctx.font = FONT;
      }
      markerHits.push({ x: x, y: y, r: m.kind === 'ai-signal' ? 20 : 15, marker: m, cluster: null });
    }

    function drawProfile(pane, i0, i1) {
      var prof = volumeProfile(candles, i0, i1, 28);
      if (!prof.rows.length || !prof.maxTotal) return;
      var L = layout, maxW = Math.min(150, L.plotW * 0.22);
      prof.rows.forEach(function (bin) {
        var yTop = yOfPrice(bin.hi), yBot = yOfPrice(bin.lo);
        if (yBot < pane.y || yTop > pane.y + pane.h) return;
        var h = Math.max(1, yBot - yTop - 1);
        var buyW = bin.buy / prof.maxTotal * maxW, sellW = bin.sell / prof.maxTotal * maxW;
        var inVa = prof.valueArea && bin.hi > prof.valueArea.lo && bin.lo < prof.valueArea.hi;
        ctx.globalAlpha = inVa ? 0.55 : 0.28;
        ctx.fillStyle = BUY;
        ctx.fillRect(L.left + L.plotW - buyW - sellW, yTop, buyW, h);
        ctx.fillStyle = SELL;
        ctx.fillRect(L.left + L.plotW - sellW, yTop, sellW, h);
        ctx.globalAlpha = 1;
        if (bin === prof.poc) {
          ctx.strokeStyle = '#f0b90b'; ctx.lineWidth = 1;
          if (ctx.setLineDash) ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(L.left, (yTop + yBot) / 2);
          ctx.lineTo(L.left + L.plotW, (yTop + yBot) / 2);
          ctx.stroke();
          if (ctx.setLineDash) ctx.setLineDash([]);
          ctx.fillStyle = '#f0b90b'; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom';
          ctx.fillText('POC ' + fp(bin.price), L.left + L.plotW - 4, yTop);
        }
      });
      paneLabel(pane, ''); // 占位保持字体状态一致
      ctx.fillStyle = palette.text; ctx.textAlign = 'right'; ctx.textBaseline = 'top';
      ctx.fillText('筹码分布', L.left + L.plotW - 4, pane.y + 3);
    }
    function drawKdj(pane, i0, i1) {
      var kdj = ensureInd('kdj');
      function yK(v) { return pane.y + (100 - v) / 100 * pane.h; }
      ctx.strokeStyle = palette.grid;
      if (ctx.setLineDash) ctx.setLineDash([4, 3]);
      [20, 50, 80].forEach(function (lv) {
        ctx.beginPath(); ctx.moveTo(layout.left, yK(lv));
        ctx.lineTo(layout.left + layout.plotW, yK(lv)); ctx.stroke();
      });
      if (ctx.setLineDash) ctx.setLineDash([]);
      drawLine(pane, kdj.k, i0, i1, 0, 100, '#4da3ff', 1);
      drawLine(pane, kdj.d, i0, i1, 0, 100, '#f0b90b', 1);
      drawLine(pane, kdj.j, i0, i1, 0, 100, '#e84393', 1);
      var fi = focusIndex(i1);
      function fv(a) { return a[fi] == null ? '--' : a[fi].toFixed(1); }
      paneLabel(pane, 'KDJ  K ' + fv(kdj.k) + '  D ' + fv(kdj.d) + '  J ' + fv(kdj.j));
      axisLabel(yK(80), '80'); axisLabel(yK(20), '20');
    }
    function drawAtr(pane, i0, i1) {
      var atr = ensureInd('atr'), max = 0, i;
      for (i = i0; i <= i1; i++) if (atr[i] != null && atr[i] > max) max = atr[i];
      if (!max) { paneLabel(pane, 'ATR14 --'); return; }
      max *= 1.15;
      drawLine(pane, atr, i0, i1, 0, max, '#ff8c42', 1.2);
      var val = atr[focusIndex(i1)];
      paneLabel(pane, 'ATR14 ' + (val == null ? '--' : fp(val)));
      axisLabel(pane.y + 7, fp(max / 1.15));
    }

    /* ----- 图例 / OHLC 读数 ----- */
    function drawLegend(i1, pricePane) {
      var fi = focusIndex(i1);
      var c = candles[fi];
      if (!c) return;
      var L = layout;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      var prevClose = fi > 0 ? candles[fi - 1].c : c.o;
      var chg = prevClose ? (c.c - prevClose) / prevClose * 100 : 0;
      var amp = prevClose ? (c.h - c.l) / prevClose * 100 : 0;
      var chgColor = chg >= 0 ? upColor : downColor;
      var title = symbolInfo.symbol
        ? symbolInfo.symbol + (symbolInfo.interval ? ' · ' + symbolInfo.interval : '') + '   '
        : '';
      var parts;
      if (L.plotW < 560) { /* v3.51 小图只留币名/收/涨跌，指标数值收起防压字 */
        parts = [
          [title, palette.legend, true],
          ['收 ' + fp(c.c) + '  ', palette.legend],
          [(chg >= 0 ? '+' : '') + chg.toFixed(2) + '%', chgColor]
        ];
      } else {
        parts = [
          [title, palette.legend, true],
          [fmtTimeFull(c.t) + '  ', palette.text],
          ['开 ' + fp(c.o) + '  高 ' + fp(c.h) + '  低 ' + fp(c.l) + '  收 ' + fp(c.c) + '  ', palette.legend],
          [(chg >= 0 ? '+' : '') + chg.toFixed(2) + '%  ', chgColor],
          ['振幅 ' + amp.toFixed(2) + '%  量 ' + fmtVol(c.v), palette.text]
        ];
      }
      var x = L.left + 6, y = pricePane.y + 4;
      parts.forEach(function (p) {
        if (x > L.left + L.plotW - 30) return;
        ctx.font = p[2] ? FONT_BOLD : FONT;
        ctx.fillStyle = p[1];
        ctx.fillText(p[0], x, y);
        x += ctx.measureText(p[0]).width;
      });
      ctx.font = FONT;

      var legend = [];
      if (indicators.ma) {
        var ma = ensureInd('ma');
        legend.push(['MA7 ' + fp(ma.ma7[fi]) + '  ', '#f0b90b']);
        legend.push(['MA25 ' + fp(ma.ma25[fi]) + '  ', '#e84393']);
        legend.push(['MA99 ' + fp(ma.ma99[fi]) + '  ', '#4da3ff']);
      }
      if (indicators.ema) {
        var ema = ensureInd('ema');
        legend.push(['EMA12 ' + fp(ema.ema12[fi]) + '  ', '#00b8c4']);
        legend.push(['EMA26 ' + fp(ema.ema26[fi]) + '  ', '#ff8c42']);
      }
      if (indicators.boll) {
        var boll = ensureInd('boll');
        legend.push(['BOLL ' + fp(boll.upper[fi]) + ' / ' + fp(boll.mid[fi]) +
          ' / ' + fp(boll.lower[fi]), '#9e8cff']);
      }
      if (indicators.vwap) legend.push(['VWAP ' + fp(ensureInd('vwap')[fi]) + '  ', '#ffcf5c']);
      if (legend.length && L.plotW >= 560) { /* v3.51 小图收起MA/BOLL等指标数值行 */
        x = L.left + 6;
        legend.forEach(function (p) {
          if (x > L.left + L.plotW - 40) return;
          ctx.fillStyle = p[1];
          ctx.fillText(p[0], x, y + 15);
          x += ctx.measureText(p[0]).width;
        });
      }
    }

    /* ----- 十字光标 ----- */
    function drawCrosshair(i0, i1, pricePane) {
      if (!crosshair || crosshair.index < i0 || crosshair.index > i1) return;
      var L = layout;
      var ci = crosshair.index;
      var cxX = xOfIndex(ci);
      ctx.strokeStyle = palette.crosshair;
      ctx.lineWidth = 1;
      if (ctx.setLineDash) ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(cxX, L.top); ctx.lineTo(cxX, L.bottomY);
      ctx.stroke();
      if (crosshair.y >= pricePane.y && crosshair.y <= pricePane.y + pricePane.h) {
        ctx.beginPath();
        ctx.moveTo(L.left, crosshair.y);
        ctx.lineTo(L.left + L.plotW, crosshair.y);
        ctx.stroke();
        if (ctx.setLineDash) ctx.setLineDash([]);
        ctx.fillStyle = palette.tagBg;
        ctx.fillRect(L.left + L.plotW + 1, crosshair.y - 9, L.axisW - 2, 18);
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(fp(priceAtY(crosshair.y)), L.left + L.plotW + L.axisW / 2, crosshair.y);
      }
      if (ctx.setLineDash) ctx.setLineDash([]);
      var timeText = fmtTimeFull(candles[ci].t);
      var tw = ctx.measureText(timeText).width + 12;
      var txPos = clamp(cxX - tw / 2, L.left, Math.max(L.left, L.left + L.plotW - tw));
      ctx.fillStyle = palette.tagBg;
      ctx.fillRect(txPos, L.bottomY + 2, tw, 18);
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(timeText, txPos + tw / 2, L.bottomY + 11);
    }

    function requestDraw() {
      if (destroyed || rafId) return;
      if (global.requestAnimationFrame) rafId = global.requestAnimationFrame(draw);
      else draw();
    }

    /* ----- 十字光标回调 / 标记提示 ----- */
    function emitCrosshair() {
      if (!crosshairCb) return;
      if (!crosshair || crosshair.index < 0 || crosshair.index >= candles.length) {
        if (lastCbIndex !== -1) { lastCbIndex = -1; crosshairCb(null); }
        return;
      }
      if (crosshair.index === lastCbIndex) return;
      lastCbIndex = crosshair.index;
      var i = crosshair.index, c = candles[i];
      var base = i > 0 ? candles[i - 1].c : c.o;
      crosshairCb({
        candle: {
          t: c.t, o: c.o, h: c.h, l: c.l, c: c.c, v: c.v,
          time: c.t, open: c.o, high: c.h, low: c.l, close: c.c, volume: c.v
        },
        index: i,
        changePct: base ? (c.c - base) / base * 100 : 0
      });
    }
    var syncingCrosshair = false;
    function broadcastCrosshair(clear) {
      if (!linkGroup || syncingCrosshair) return;
      var pane = layout && layout.panes.price;
      var payload = clear || !crosshair ? null : {
        time: candles[crosshair.index] ? candles[crosshair.index].t : null,
        yRatio: pane ? (crosshair.y - pane.y) / pane.h : 0.5
      };
      instances.forEach(function (inst) {
        if (inst !== api && inst._linkGroup && inst._linkGroup() === linkGroup) {
          inst._syncCrosshair(payload);
        }
      });
    }
    function setCrosshair(x, y) {
      if (!candles.length || !layout) return;
      var idx = clamp(Math.round(indexFloatAtX(x)), 0, candles.length - 1);
      crosshair = { x: x, y: y, index: idx };
      emitCrosshair();
      broadcastCrosshair(false);
      requestDraw();
    }
    function clearCrosshair() {
      if (!crosshair) return;
      crosshair = null;
      emitCrosshair();
      broadcastCrosshair(true);
      requestDraw();
    }

    function markerAt(x, y) {
      for (var ri = markerHits.length - 1; ri >= 0; ri--) {
        var rh = markerHits[ri];
        if (rh.rect && x >= rh.rect.x && x <= rh.rect.x + rh.rect.w &&
            y >= rh.rect.y && y <= rh.rect.y + rh.rect.h) return rh;
      }
      var best = null, bestD2 = Infinity;
      for (var i = 0; i < markerHits.length; i++) {
        var hit = markerHits[i];
        var dx = hit.x - x, dy = hit.y - y, d2 = dx * dx + dy * dy;
        if (d2 < hit.r * hit.r && d2 < bestD2) { bestD2 = d2; best = hit; }
      }
      return best;
    }

    function showTooltip(hit) {
      var m = hit.marker;
      tooltip.textContent = '';
      function line(text, bold, color, opacity, size) {
        var el = document.createElement('div');
        if (bold) el.style.fontWeight = '600';
        if (color) el.style.color = color;
        if (opacity) el.style.opacity = opacity;
        if (size) el.style.fontSize = size;
        el.textContent = text;
        tooltip.appendChild(el);
      }
      if (hit.cluster) {
        var buy = hit.cluster.filter(function (x) { return x.side !== 'sell'; }).length;
        line('聚合 ' + hit.cluster.length + ' 个标记 (买 ' + buy +
          ' / 卖 ' + (hit.cluster.length - buy) + ')', true);
        line('放大查看单个标记, 点击查看代表标记', false, null, '0.7', '11px');
      }
      var title = smartLabelText(m) || m.label || ((m.side === 'sell' ? '卖出' : '买入') +
        (m.kind === 'open' ? ' · 开仓' : m.kind === 'close' ? ' · 平仓' : ''));
      line(title, true, m.side === 'sell' ? SELL : BUY);
      if (m.dir && m.label.indexOf(m.dir) < 0 && m.detail.indexOf(m.dir) < 0) line(m.dir, true);
      if (m.detail) line(m.detail, false, null, '0.85');
      var meta = [];
      if (m.sizeUsd != null) meta.push(fmtUsd(m.sizeUsd));
      if (m.score != null) meta.push('评分 ' + Math.round(m.score * 100));
      if (m.price != null) meta.push('@ ' + fp(m.price));
      if (m.address) meta.push(shortAddr(m.address));
      if (meta.length) line(meta.join(' · '), false, null, '0.85');
      line(fmtTimeFull(m.t) + (m.coin ? ' · ' + m.coin : ''), false, null, '0.65', '11px');

      tooltip.style.display = 'block';
      var tw = tooltip.offsetWidth || 180, th = tooltip.offsetHeight || 60;
      var left = clamp(hit.x + 14, 4, Math.max(4, W - tw - 4));
      if (hit.x + 14 + tw > W - 4 && hit.x - tw - 14 >= 4) left = hit.x - tw - 14;
      var top = clamp(hit.y - th - 12, 4, Math.max(4, H - th - 4));
      tooltip.style.left = left + 'px';
      tooltip.style.top = top + 'px';
    }

    /* ----- 画线命中与放置 ----- */
    function drawingAt(x, y) {
      if (!layout) return null;
      var pane = layout.panes.price;
      var geom = { left: layout.left, plotW: layout.plotW, paneY: pane.y, paneH: pane.h,
        yOfPrice: yOfPrice, tol: 8 };
      for (var i = drawings.length - 1; i >= 0; i--) {
        if (hitTestDrawing(drawings[i], drawingScreenPoints(drawings[i]), x, y, geom)) return drawings[i];
      }
      return null;
    }
    function pointFromXY(x, y) {
      // 磁吸: 靠近某根K线 OHLC (10px 内) 时吸附到该价位与时间
      var fIdx = indexFloatAtX(x);
      var idx = clamp(Math.round(fIdx), 0, candles.length - 1);
      var price = priceAtY(y);
      if (candles.length && Math.abs(xOfIndex(idx) - x) <= Math.max(10, layout.step)) {
        var c = candles[idx];
        var candidates = [c.o, c.h, c.l, c.c];
        for (var i = 0; i < candidates.length; i++) {
          if (Math.abs(yOfPrice(candidates[i]) - y) <= 10) {
            return { time: c.t, price: candidates[i] };
          }
        }
      }
      return { time: Math.round(timeOfIndexFloat(fIdx)), price: price };
    }
    function setTool(name, notify) {
      if (name != null && String(name).toLowerCase() === 'clear') {
        if (drawings.length) { pushUndo(); drawings = []; selectedDrawingId = null; saveDrawings(); }
        name = null;
      }
      var alias = {
        trend: 'trend', trendline: 'trend', line: 'trend',
        hline: 'hline', horizontal: 'hline',
        vline: 'vline', vertical: 'vline',
        rect: 'rect', rectangle: 'rect', box: 'rect',
        arrow: 'arrow', ray: 'ray',
        fib: 'fib', fibonacci: 'fib',
        delete: 'delete', eraser: 'delete',
        cursor: null, select: null, none: null, '': null
      };
      var next = name == null ? null
        : (Object.prototype.hasOwnProperty.call(alias, String(name).toLowerCase())
          ? alias[String(name).toLowerCase()] : null);
      drawingTool = next;
      pendingPoint = null; pendingHover = null;
      canvas.style.cursor = next ? 'crosshair' : 'crosshair';
      if (notify !== false && typeof options.onDrawingToolChange === 'function') {
        options.onDrawingToolChange(next);
      }
      requestDraw();
    }
    function finishDrawing(type, points) {
      pushUndo();
      var d = { id: 'd' + Date.now().toString(36) + (drawingSeq++), type: type, points: points };
      drawings.push(d);
      if (drawings.length > 200) drawings.shift();
      selectedDrawingId = d.id;
      saveDrawings();
      setTool(null); // 放置完成回 cursor (回调通知 UI 同步按钮状态)
    }
    function deleteDrawing(d) {
      pushUndo();
      drawings = drawings.filter(function (x) { return x.id !== d.id; });
      if (selectedDrawingId === d.id) selectedDrawingId = null;
      saveDrawings();
      requestDraw();
    }
    function handleTap(x, y) {
      var pane = layout && layout.panes.price;
      var inPrice = pane && x >= layout.left && x <= layout.left + layout.plotW &&
        y >= pane.y && y <= pane.y + pane.h;
      if (drawingTool === 'delete') {
        var victim = drawingAt(x, y);
        if (victim) deleteDrawing(victim);
        return;
      }
      if (drawingTool && inPrice && candles.length) {
        var pt = pointFromXY(x, y);
        if (drawingTool === 'hline' || drawingTool === 'vline') { finishDrawing(drawingTool, [pt]); return; }
        if (!pendingPoint) {
          pendingPoint = pt;
          pendingHover = pt;
          requestDraw();
        } else {
          finishDrawing(drawingTool, [pendingPoint, pt]);
        }
        return;
      }
      var hit = markerAt(x, y);
      if (hit) {
        showTooltip(hit);
        if (typeof options.onMarkerClick === 'function') options.onMarkerClick(hit.marker.raw);
        if (hit.cluster && typeof options.onMarkerClusterClick === 'function') {
          options.onMarkerClusterClick(hit.cluster.map(function (m) { return m.raw; }));
        }
        return;
      }
      var d = drawingAt(x, y);
      selectedDrawingId = d ? d.id : null;
      if (!d) hideTooltip();
      requestDraw();
    }

    /* ----- 交互: 缩放 / 平移 / 捏合 ----- */
    var pointers = {}, pointerCount = 0, drag = null, pinch = null;
    var momentumId = 0;
    function cancelMomentum() {
      if (momentumId && global.cancelAnimationFrame) global.cancelAnimationFrame(momentumId);
      momentumId = 0;
    }
    function startMomentum(velStartPerMs) {
      cancelMomentum();
      if (!global.requestAnimationFrame || Math.abs(velStartPerMs) < 0.002) return;
      var vel = velStartPerMs, lastT = Date.now();
      function step() {
        momentumId = 0;
        if (destroyed) return;
        var now = Date.now(), dt = Math.min(50, now - lastT); lastT = now;
        view.start += vel * dt;
        var before = view.start; clampView();
        vel *= Math.exp(-dt / 220); // 惯性衰减
        requestDraw();
        if (Math.abs(vel) > 0.0015 && view.start === before) {
          momentumId = global.requestAnimationFrame(step);
        }
      }
      momentumId = global.requestAnimationFrame(step);
    }
    function localPos(e) {
      var rect = canvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    }
    function zoomAt(x, factor) {
      if (!candles.length || !layout) return;
      var anchor = indexFloatAtX(x);
      var ratio = (x - layout.left) / layout.plotW;
      view.count = view.count / factor;
      clampView();
      view.start = anchor + 0.5 - ratio * view.count;
      clampView();
      layout = computeLayout();
      requestDraw();
    }
    function onPointerDown(e) {
      cancelMomentum();
      activeInstance = api;
      var p = localPos(e);
      pointers[e.pointerId] = p;
      pointerCount++;
      try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
      if (pointerCount === 1) {
        drag = {
          startX: p.x, startY: p.y, startView: view.start,
          moved: false, time: Date.now(), type: e.pointerType || 'mouse',
          samples: [{ x: p.x, t: Date.now() }]
        };
        pinch = null;
      } else if (pointerCount === 2) {
        var pts = Object.keys(pointers).map(function (k) { return pointers[k]; });
        var dx = pts[0].x - pts[1].x, dy = pts[0].y - pts[1].y;
        pinch = {
          dist: Math.sqrt(dx * dx + dy * dy) || 1,
          count: view.count, start: view.start,
          midX: (pts[0].x + pts[1].x) / 2
        };
        drag = null;
        hideTooltip();
      }
      if (e.cancelable) e.preventDefault();
    }
    function onPointerMove(e) {
      var p = localPos(e);
      if (pointers[e.pointerId]) pointers[e.pointerId] = p;

      if (pointerCount === 2 && pinch && layout) {
        var pts = Object.keys(pointers).map(function (k) { return pointers[k]; });
        if (pts.length < 2) return;
        var dx = pts[0].x - pts[1].x, dy = pts[0].y - pts[1].y;
        var dist = Math.sqrt(dx * dx + dy * dy) || 1;
        var midX = (pts[0].x + pts[1].x) / 2;
        var anchor = pinch.start + (pinch.midX - layout.left) / (layout.plotW / pinch.count) - 0.5;
        view.count = pinch.count * pinch.dist / dist;
        clampView();
        view.start = anchor + 0.5 - (midX - layout.left) / layout.plotW * view.count;
        clampView();
        requestDraw();
        return;
      }
      if (drag && pointerCount === 1) {
        var moveX = p.x - drag.startX, moveY = p.y - drag.startY;
        if (Math.abs(moveX) > 4 || Math.abs(moveY) > 4) drag.moved = true;
        drag.samples.push({ x: p.x, t: Date.now() });
        while (drag.samples.length > 2 && Date.now() - drag.samples[0].t > 120) drag.samples.shift();
        if (drag.moved && layout) {
          view.start = drag.startView - moveX / layout.step;
          clampView();
          hideTooltip();
          setCrosshair(p.x, p.y);
          requestDraw();
        } else if (drag.type === 'mouse') {
          setCrosshair(p.x, p.y);
          updatePendingHover(p);
        }
        return;
      }
      if (e.pointerType === 'mouse' || !e.pointerType) {
        activeInstance = api;
        setCrosshair(p.x, p.y);
        updatePendingHover(p);
        var hit = markerAt(p.x, p.y);
        if (hit && !drawingTool) showTooltip(hit); else hideTooltip();
        canvas.style.cursor = (hit || drawingAt(p.x, p.y)) && !drawingTool
          ? 'pointer' : 'crosshair';
      }
    }
    function updatePendingHover(p) {
      if (!drawingTool || drawingTool === 'delete' || !layout || !candles.length) return;
      var pane = layout.panes.price;
      if (p.y < pane.y || p.y > pane.y + pane.h) return;
      pendingHover = pointFromXY(p.x, p.y);
      requestDraw();
    }
    function onPointerUp(e) {
      var p = localPos(e);
      var wasDrag = drag;
      delete pointers[e.pointerId];
      pointerCount = Math.max(0, pointerCount - 1);
      if (pointerCount < 2) pinch = null;
      if (pointerCount === 0) {
        if (wasDrag && !wasDrag.moved && Date.now() - wasDrag.time < 600) {
          setCrosshair(p.x, p.y);
          handleTap(p.x, p.y);
        } else if (wasDrag && wasDrag.moved && layout && wasDrag.samples.length >= 2) {
          var a = wasDrag.samples[0], b = wasDrag.samples[wasDrag.samples.length - 1];
          var dt = b.t - a.t;
          if (dt > 0 && Date.now() - b.t < 80) {
            startMomentum(-((b.x - a.x) / dt) / layout.step); // px/ms -> K线/ms
          }
        }
        drag = null;
      }
    }
    function onPointerLeave(e) {
      if (e.pointerType === 'mouse' && pointerCount === 0) {
        clearCrosshair();
        hideTooltip();
        pendingHover = null;
        requestDraw();
      }
    }
    function onWheel(e) {
      cancelMomentum();
      if (e.cancelable) e.preventDefault();
      activeInstance = api;
      var p = localPos(e);
      var speed = e.ctrlKey ? 0.01 : 0.0015; // 触控板捏合带 ctrlKey
      zoomAt(p.x, Math.exp(-e.deltaY * speed));
      setCrosshair(p.x, p.y);
    }
    function onDblClick() {
      if (drawingTool) return;
      resetView();
      hideTooltip();
      requestDraw();
    }
    function onContextMenu(e) {
      if (drawingTool || pendingPoint) {
        if (e.cancelable) e.preventDefault();
        setTool(null);
      }
    }
    function onKeyDown(e) {
      if (activeInstance !== api || destroyed) return;
      var tag = e.target && e.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' ||
          (e.target && e.target.isContentEditable)) return;
      if (e.key === 'Escape') {
        if (pendingPoint) { pendingPoint = null; requestDraw(); }
        else if (drawingTool) setTool(null);
        else if (selectedDrawingId) { selectedDrawingId = null; requestDraw(); }
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedDrawingId) {
        var d = drawings.filter(function (x) { return x.id === selectedDrawingId; })[0];
        if (d) { if (e.cancelable) e.preventDefault(); deleteDrawing(d); }
      } else if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 'z' && undoStack.length) {
        if (e.cancelable) e.preventDefault();
        try { drawings = JSON.parse(undoStack.pop()); } catch (err) { /* 忽略 */ }
        selectedDrawingId = null;
        saveDrawings();
        requestDraw();
      }
    }

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('dblclick', onDblClick);
    canvas.addEventListener('contextmenu', onContextMenu);
    if (global.addEventListener) global.addEventListener('keydown', onKeyDown);

    /* ----- 尺寸 / 可见性 (多实例性能) ----- */
    function resize() {
      if (destroyed) return;
      var w = container.clientWidth || 600;
      var h = container.clientHeight || 400;
      var dpr = clamp(global.devicePixelRatio || 1, 1, 2);
      if (w === W && h === H && dpr === lastDpr) { requestDraw(); return; }
      W = w; H = h; lastDpr = dpr;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      requestDraw();
    }
    var resizeObserver = null, intersectionObserver = null;
    if (typeof global.ResizeObserver === 'function') {
      resizeObserver = new global.ResizeObserver(function () { resize(); });
      resizeObserver.observe(container);
    } else if (global.addEventListener) {
      global.addEventListener('resize', resize);
    }
    if (typeof global.IntersectionObserver === 'function') {
      intersectionObserver = new global.IntersectionObserver(function (entries) {
        isVisible = entries[0] ? entries[0].isIntersecting : true;
        if (isVisible && dirtyWhileHidden) requestDraw();
      }, { threshold: 0.01 });
      intersectionObserver.observe(container);
    }
    resize();

    /* ----- 对外 API ----- */
    var api = {
      setData: function (data, markerList) {
        var oldN = candles.length;
        var wasAtEnd = view.initialized && oldN > 0 &&
          view.start + view.count >= oldN - 2;
        var prevCount = view.count;
        rawCandles = normalizeCandles(data);
        candles = rawCandles;
        if (intervalMs && rawCandles.length > 1) {
          var spacing = (rawCandles[rawCandles.length - 1].t - rawCandles[0].t) / (rawCandles.length - 1);
          if (spacing < intervalMs * 0.9) candles = aggregateCandles(rawCandles, intervalMs);
        }
        if (candles.length > maxCandles) candles = candles.slice(-maxCandles);
        indCache = null; dataVersion++;
        if (candles.length) lastTickPrice = candles[candles.length - 1].c;
        if (markerList !== undefined) {
          markers = markerList === null ? [] : normalizeMarkers(markerList);
          filteredMarkers = filterMarkers(markers, markerFilter);
          markerVersion++;
          hideTooltip();
        }
        if (!view.initialized || !candles.length) {
          resetView();
        } else if (wasAtEnd) {
          view.count = clamp(prevCount || defaultCount(),
            Math.min(8, candles.length), Math.max(8, candles.length * 1.6));
          var pad = Math.min(8, view.count * 0.06);
          view.start = candles.length - view.count + pad;
          clampView();
        } else {
          clampView();
        }
        if (crosshair && crosshair.index >= candles.length) clearCrosshair();
        requestDraw();
      },

      // v1 兼容
      setMarkers: function (list) {
        markers = normalizeMarkers(list || []);
        filteredMarkers = filterMarkers(markers, markerFilter);
        markerVersion++;
        hideTooltip();
        requestDraw();
      },

      setIndicators: function (list) {
        applyIndicatorList(list);
        requestDraw();
      },

      setDrawingTool: function (name) { setTool(name); },
      getDrawingTool: function () { return drawingTool; },
      getDrawings: function () { return JSON.parse(JSON.stringify(drawings)); },
      clearDrawings: function () {
        if (!drawings.length) return;
        pushUndo();
        drawings = [];
        selectedDrawingId = null;
        saveDrawings();
        requestDraw();
      },
      deleteSelectedDrawing: function () {
        var d = drawings.filter(function (x) { return x.id === selectedDrawingId; })[0];
        if (d) deleteDrawing(d);
        return !!d;
      },

      setMarkerFilter: function (filter) {
        markerFilter = filter == null ? { mode: 'all' } : filter;
        filteredMarkers = filterMarkers(markers, markerFilter);
        markerVersion++;
        hideTooltip();
        requestDraw();
      },

      setSymbolInfo: function (info) {
        if (!info) return;
        if (typeof info === 'string') info = { symbol: info };
        var nextSymbol = info.symbol != null ? String(info.symbol)
          : info.coin != null ? String(info.coin)
          : info.name != null ? String(info.name) : symbolInfo.symbol;
        var changed = nextSymbol !== symbolInfo.symbol;
        symbolInfo.symbol = nextSymbol;
        if (info.interval != null) symbolInfo.interval = String(info.interval);
        else if (info.period != null) symbolInfo.interval = String(info.period);
        var prec = num(info.precision != null ? info.precision : info.decimals);
        symbolInfo.precision = prec != null ? prec : symbolInfo.precision;
        if (changed) {
          loadDrawings(); // 切换到该币种的画线
          view.count = defaultCount() || view.count;
          if (candles.length) resetView();
        }
        requestDraw();
      },

      // 可选叠加层, 非法输入一律容错为清空
      setLiquidationLevels: function (levels) {
        try { liqLevels = normalizeLevels(levels, 'liquidation'); }
        catch (e) { liqLevels = []; }
        levelsVersion++; requestDraw();
      },
      setHuntingZones: function (z) { huntingZones = z || null; requestDraw(); },
      setWallLevels: function (levels) {
        try { wallLevels = normalizeLevels(levels, 'wall'); }
        catch (e) { wallLevels = []; }
        levelsVersion++; requestDraw();
      },
      // 盘口 -> 大单墙自动叠加 (深度图组件见 ChartEngine.createDepth)
      setOrderBook: function (book) {
        var nb = normalizeBook(book);
        wallLevels = normalizeLevels(nb.walls, 'wall');
        levelsVersion++; requestDraw();
        return nb;
      },
      setPeriod: function (period) {
        var ms = parseInterval(period);
        if (!ms) return false;
        intervalMs = ms;
        symbolInfo.interval = String(period);
        /* v3.32 切周期不拿旧周期数据聚合冒充新周期；等新数据setData。
           仅当已有数据间距确实细于新周期且是同源细分时才聚合，
           且聚合后根数不少于30才采用，避免十几根日线冒充30m。 */
        var src = rawCandles.length ? rawCandles : candles;
        if (src.length > 1) {
          var spacing = (src[src.length - 1].t - src[0].t) / (src.length - 1);
          if (spacing < ms * 0.9) {
            var agg = aggregateCandles(src, ms);
            if (agg.length >= 30) { candles = agg; indCache = null; }
          }
        }
        dataVersion++;
        if (candles.length) resetView();
        requestDraw();
        return true;
      },
      getPeriod: function () { return symbolInfo.interval; },
      setLinkGroup: function (id) { linkGroup = id == null ? null : String(id); },
      getCandles: function () {
        return candles.map(function (c) {
          return { time: c.t, open: c.o, high: c.h, low: c.l, close: c.c, volume: c.v };
        });
      },
      // 实时 tick: 更新/新开最后一根 (秒级周期按桶), 涨跌闪烁, 跟随尾部
      updateTick: function (tick) {
        if (!tick) return false;
        var price = num(tick.price != null ? tick.price : tick.p);
        if (price == null || price <= 0) return false;
        var t = num(tick.time != null ? tick.time : tick.t);
        t = t == null ? Date.now() : (t < 1e11 ? t * 1000 : t);
        var qty = num(tick.qty != null ? tick.qty : tick.volume != null ? tick.volume : tick.q) || 0;
        var delta = tick.side === 'sell' || tick.isBuyerMaker ? -qty : qty;
        var bucket = intervalMs ? Math.floor(t / intervalMs) * intervalMs
          : (candles.length ? candles[candles.length - 1].t : t);
        var n = candles.length;
        var wasAtEnd = view.initialized && n > 0 && view.start + view.count >= n - 2;
        if (!n || bucket > candles[n - 1].t) {
          var prevCvd = n && candles[n - 1].cvd != null ? candles[n - 1].cvd : 0;
          candles.push({ t: bucket, o: price, h: price, l: price, c: price,
            v: qty, delta: delta, cvd: prevCvd + delta });
          if (candles.length > maxCandles) { candles.shift(); view.start = Math.max(0, view.start - 1); }
          if (wasAtEnd) view.start += 1;
          if (!view.initialized) resetView(); else clampView();
        } else if (bucket === candles[n - 1].t) {
          var last = candles[n - 1];
          if (price > last.h) last.h = price;
          if (price < last.l) last.l = price;
          last.c = price; last.v += qty;
          last.delta = (last.delta || 0) + delta;
          if (last.cvd != null) last.cvd += delta;
        } else return false; // 迟到 tick 不改历史
        if (lastTickPrice != null && price !== lastTickPrice) {
          flash = { dir: price > lastTickPrice ? 1 : -1, until: Date.now() + 450 };
        }
        lastTickPrice = price;
        indCache = null; dataVersion++;
        requestDraw();
        return true;
      },
      updateLastCandle: function (candle) {
        var list = normalizeCandles([candle]);
        if (!list.length) return false;
        var c = list[0], n = candles.length;
        var wasAtEnd = view.initialized && n > 0 && view.start + view.count >= n - 2;
        if (n && c.t === candles[n - 1].t) candles[n - 1] = c;
        else if (!n || c.t > candles[n - 1].t) {
          candles.push(c);
          if (wasAtEnd) view.start += 1;
          if (!view.initialized) resetView(); else clampView();
        } else return false;
        if (lastTickPrice != null && c.c !== lastTickPrice) {
          flash = { dir: c.c > lastTickPrice ? 1 : -1, until: Date.now() + 450 };
        }
        lastTickPrice = c.c;
        indCache = null; dataVersion++;
        requestDraw();
        return true;
      },

      pushTrade: function (tick) { return api.updateTick(tick); },
      onCrosshair: function (cb) {
        crosshairCb = typeof cb === 'function' ? cb : null;
        lastCbIndex = -2;
        emitCrosshair();
      },

      resize: resize,

      destroy: function () {
        if (destroyed) return;
        destroyed = true;
        cancelMomentum();
        if (rafId && global.cancelAnimationFrame) global.cancelAnimationFrame(rafId);
        canvas.removeEventListener('pointerdown', onPointerDown);
        canvas.removeEventListener('pointermove', onPointerMove);
        canvas.removeEventListener('pointerup', onPointerUp);
        canvas.removeEventListener('pointercancel', onPointerUp);
        canvas.removeEventListener('pointerleave', onPointerLeave);
        canvas.removeEventListener('wheel', onWheel);
        canvas.removeEventListener('dblclick', onDblClick);
        canvas.removeEventListener('contextmenu', onContextMenu);
        if (global.removeEventListener) {
          global.removeEventListener('keydown', onKeyDown);
          if (!resizeObserver) global.removeEventListener('resize', resize);
        }
        if (resizeObserver) resizeObserver.disconnect();
        if (intersectionObserver) intersectionObserver.disconnect();
        if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
        if (tooltip.parentNode) tooltip.parentNode.removeChild(tooltip);
        if (changedPosition) container.style.position = prevPosition;
        var idx = instances.indexOf(api);
        if (idx >= 0) instances.splice(idx, 1);
        if (activeInstance === api) activeInstance = null;
        crosshairCb = null;
        candles = []; markers = []; filteredMarkers = []; markerHits = [];
      },

      /* 内部: 同币种画线同步 */
      _symbol: function () { return symbolInfo.symbol || 'default'; },
      _adoptDrawings: function (list) {
        drawings = list;
        selectedDrawingId = null;
        drawVersion++;
        requestDraw();
      },
      _linkGroup: function () { return linkGroup; },
      _syncCrosshair: function (payload) {
        if (destroyed) return;
        syncingCrosshair = true;
        try {
          if (!payload || payload.time == null || !candles.length) {
            crosshair = null; emitCrosshair();
          } else {
            var idx = clamp(Math.round(indexFloatOfTime(payload.time)), 0, candles.length - 1);
            var pane = layout && layout.panes.price;
            crosshair = { x: layout ? xOfIndex(idx) : 0,
              y: pane ? pane.y + (payload.yRatio || 0.5) * pane.h : 0, index: idx };
            emitCrosshair();
          }
        } finally { syncingCrosshair = false; }
        requestDraw();
      }
    };
    instances.push(api);
    return api;
  }

  /* ================= 深度图 + 大单墙组件 ================= */
  function createDepth(container, options) {
    if (!container || !container.appendChild) throw new Error('createDepth: container 必须是 DOM 元素');
    options = options || {};
    var BUY = '#16c784', SELL = '#ea3943';
    var canvas = document.createElement('canvas');
    canvas.style.cssText = 'display:block;width:100%;height:100%;touch-action:none;';
    container.appendChild(canvas);
    var ctx2 = canvas.getContext('2d');
    var book = normalizeBook(null), W = 0, H = 0, raf = 0, destroyed = false, hover = null;
    var maxLevels = options.maxLevels || 200;
    function drawDepth() {
      raf = 0;
      if (destroyed || W <= 0 || H <= 0) return;
      ctx2.fillStyle = options.background || '#0b0e14';
      ctx2.fillRect(0, 0, W, H);
      ctx2.font = '11px sans-serif';
      if (!book.bids.length && !book.asks.length) {
        ctx2.fillStyle = '#8b949e'; ctx2.textAlign = 'center'; ctx2.textBaseline = 'middle';
        ctx2.fillText('暂无盘口数据', W / 2, H / 2); return;
      }
      var bids = book.bids.slice(0, maxLevels), asks = book.asks.slice(0, maxLevels);
      var lo = bids.length ? bids[bids.length - 1].price : book.mid;
      var hi = asks.length ? asks[asks.length - 1].price : book.mid;
      if (!(hi > lo)) { hi = lo * 1.01 + 1e-9; }
      var maxCum = Math.max(bids.length ? bids[bids.length - 1].cumUsd : 0,
        asks.length ? asks[asks.length - 1].cumUsd : 0, 1);
      var padB = 22, plotH = H - padB - 18;
      function X(price) { return (price - lo) / (hi - lo) * W; }
      function Y(cumUsd) { return 18 + plotH - cumUsd / maxCum * plotH; }
      function area(levels, color, fill) {
        if (!levels.length) return;
        ctx2.beginPath();
        ctx2.moveTo(X(levels[0].price), Y(0));
        var prevCum = 0;
        levels.forEach(function (lv) {
          ctx2.lineTo(X(lv.price), Y(prevCum));
          ctx2.lineTo(X(lv.price), Y(lv.cumUsd));
          prevCum = lv.cumUsd;
        });
        ctx2.lineTo(X(levels[levels.length - 1].price), Y(0));
        ctx2.closePath();
        ctx2.fillStyle = fill; ctx2.fill();
        ctx2.strokeStyle = color; ctx2.lineWidth = 1.4; ctx2.stroke();
      }
      area(bids.slice().reverse(), BUY, 'rgba(22,199,132,0.20)');
      area(asks, SELL, 'rgba(234,57,67,0.20)');
      // 大单墙竖线+标签
      ctx2.textBaseline = 'top';
      book.walls.forEach(function (w) {
        if (w.price < lo || w.price > hi) return;
        var x = X(w.price), col = w.side === 'ask' ? SELL : BUY;
        ctx2.strokeStyle = col; ctx2.lineWidth = 2;
        if (ctx2.setLineDash) ctx2.setLineDash([5, 3]);
        ctx2.beginPath(); ctx2.moveTo(x, 18); ctx2.lineTo(x, 18 + plotH); ctx2.stroke();
        if (ctx2.setLineDash) ctx2.setLineDash([]);
        ctx2.fillStyle = col;
        ctx2.textAlign = w.side === 'ask' ? 'left' : 'right';
        ctx2.fillText((w.side === 'ask' ? '卖墙 ' : '买墙 ') + fmtUsd(w.sizeUsd),
          x + (w.side === 'ask' ? 3 : -3), 20);
      });
      // 中价/价差/轴
      ctx2.fillStyle = '#e6edf3'; ctx2.textAlign = 'left';
      ctx2.fillText('深度  中价 ' + fmtPrice(book.mid) +
        (book.spread != null ? '  价差 ' + fmtPrice(book.spread) : ''), 6, 3);
      ctx2.fillStyle = '#8b949e';
      ctx2.fillText(fmtPrice(lo), 4, H - 16);
      ctx2.textAlign = 'right'; ctx2.fillText(fmtPrice(hi), W - 4, H - 16);
      ctx2.textAlign = 'center';
      if (book.mid != null) ctx2.fillText(fmtPrice(book.mid), clamp(X(book.mid), 30, W - 30), H - 16);
      ctx2.textAlign = 'right'; ctx2.fillText(fmtUsd(maxCum), W - 4, 3);
      if (hover) {
        ctx2.strokeStyle = 'rgba(201,209,217,0.6)'; ctx2.lineWidth = 1;
        ctx2.beginPath(); ctx2.moveTo(hover.x, 18); ctx2.lineTo(hover.x, 18 + plotH); ctx2.stroke();
        var price = lo + hover.x / W * (hi - lo);
        var sideArr = price <= (book.mid || price) ? bids : asks;
        var cum = 0;
        sideArr.forEach(function (lv) {
          if ((price <= (book.mid || price) && lv.price >= price) ||
              (price > (book.mid || price) && lv.price <= price)) cum = Math.max(cum, lv.cumUsd);
        });
        var label = fmtPrice(price) + '  累计 ' + fmtUsd(cum);
        ctx2.fillStyle = 'rgba(22,27,34,0.95)';
        var tw = ctx2.measureText(label).width + 12;
        ctx2.fillRect(clamp(hover.x - tw / 2, 2, W - tw - 2), 34, tw, 18);
        ctx2.fillStyle = '#e6edf3'; ctx2.textAlign = 'center';
        ctx2.fillText(label, clamp(hover.x, tw / 2 + 2, W - tw / 2 - 2), 37);
      }
    }
    function request() {
      if (destroyed || raf) return;
      if (global.requestAnimationFrame) raf = global.requestAnimationFrame(drawDepth); else drawDepth();
    }
    function resize() {
      if (destroyed) return;
      W = container.clientWidth || 400; H = container.clientHeight || 240;
      var dpr = clamp(global.devicePixelRatio || 1, 1, 2);
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      ctx2.setTransform(dpr, 0, 0, dpr, 0, 0);
      request();
    }
    var ro = null;
    if (typeof global.ResizeObserver === 'function') { ro = new global.ResizeObserver(resize); ro.observe(container); }
    function onMove(e) {
      var r = canvas.getBoundingClientRect();
      hover = { x: e.clientX - r.left, y: e.clientY - r.top }; request();
    }
    function onLeave() { hover = null; request(); }
    function onClick(e) {
      if (typeof options.onWallClick !== 'function' || !book.walls.length) return;
      var r = canvas.getBoundingClientRect(), x = e.clientX - r.left;
      var bids = book.bids.slice(0, maxLevels), asks = book.asks.slice(0, maxLevels);
      var lo = bids.length ? bids[bids.length - 1].price : book.mid;
      var hi = asks.length ? asks[asks.length - 1].price : book.mid;
      var best = null, bestD = 10;
      book.walls.forEach(function (w) {
        var wx = (w.price - lo) / ((hi - lo) || 1) * W;
        if (Math.abs(wx - x) < bestD) { bestD = Math.abs(wx - x); best = w; }
      });
      if (best) options.onWallClick(best);
    }
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerleave', onLeave);
    canvas.addEventListener('click', onClick);
    resize();
    return {
      setData: function (b) { book = normalizeBook(b); request(); return book; },
      getBook: function () { return book; },
      resize: resize,
      destroy: function () {
        destroyed = true;
        if (raf && global.cancelAnimationFrame) global.cancelAnimationFrame(raf);
        if (ro) ro.disconnect();
        canvas.removeEventListener('pointermove', onMove);
        canvas.removeEventListener('pointerleave', onLeave);
        canvas.removeEventListener('click', onClick);
        if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
      }
    };
  }

  /* ================= 实时成交带 (大额高亮) ================= */
  function createTape(container, options) {
    if (!container || !container.appendChild) throw new Error('createTape: container 必须是 DOM 元素');
    options = options || {};
    var largeUsd = options.largeUsd > 0 ? options.largeUsd : 100000;
    var maxRows = options.maxRows || 60;
    var root = document.createElement('div');
    root.style.cssText = 'overflow:hidden;font-size:12px;line-height:1.7;' +
      'font-variant-numeric:tabular-nums;color:#e6edf3;';
    container.appendChild(root);
    var trades = [], destroyed = false;
    function norm(t) {
      if (!t) return null;
      var price = num(t.price != null ? t.price : t.p);
      if (price == null) return null;
      var qty = num(t.qty != null ? t.qty : t.volume != null ? t.volume : t.q) || 0;
      var usd = num(t.usd != null ? t.usd : t.sizeUsd) || price * qty;
      var time = num(t.time != null ? t.time : t.t);
      return { price: price, qty: qty, usd: usd,
        time: time == null ? Date.now() : (time < 1e11 ? time * 1000 : time),
        side: t.side === 'sell' || t.isBuyerMaker ? 'sell' : 'buy', raw: t };
    }
    function render() {
      root.textContent = '';
      if (!trades.length) {
        var empty = document.createElement('div');
        empty.style.cssText = 'color:#8b949e;padding:6px 8px;';
        empty.textContent = '暂无成交';
        root.appendChild(empty); return;
      }
      trades.slice(0, maxRows).forEach(function (t) {
        var row = document.createElement('div');
        var large = t.usd >= largeUsd;
        var col = t.side === 'sell' ? '#ea3943' : '#16c784';
        row.style.cssText = 'display:flex;justify-content:space-between;gap:8px;padding:1px 8px;' +
          (large ? 'background:' + (t.side === 'sell' ? 'rgba(234,57,67,0.18)' : 'rgba(22,199,132,0.18)') +
            ';font-weight:700;border-left:3px solid ' + col + ';' : '');
        var d = new Date(t.time);
        [pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds()),
         (t.side === 'sell' ? '卖 ' : '买 ') + fmtPrice(t.price),
         fmtVol(t.qty), fmtUsd(t.usd) + (large ? ' 大额' : '')].forEach(function (txt, idx) {
          var span = document.createElement('span');
          span.textContent = txt;
          if (idx === 1) span.style.color = col;
          if (idx === 0) span.style.color = '#8b949e';
          row.appendChild(span);
        });
        if (typeof options.onTradeClick === 'function') {
          row.style.cursor = 'pointer';
          row.addEventListener('click', function () { options.onTradeClick(t.raw); });
        }
        root.appendChild(row);
      });
    }
    render();
    return {
      setTrades: function (list) {
        trades = (Array.isArray(list) ? list : []).map(norm).filter(Boolean)
          .sort(function (a, b) { return b.time - a.time; }).slice(0, maxRows * 2);
        render();
      },
      addTrade: function (t) {
        var n = norm(t); if (!n || destroyed) return false;
        trades.unshift(n);
        if (trades.length > maxRows * 2) trades.length = maxRows * 2;
        render(); return true;
      },
      setLargeUsd: function (v) { if (v > 0) { largeUsd = v; render(); } },
      destroy: function () {
        destroyed = true; trades = [];
        if (root.parentNode) root.parentNode.removeChild(root);
      }
    };
  }

  var ChartEngine = {
    create: create,
    createDepth: createDepth,
    createTape: createTape,
    aggregateCandles: function (list, interval) {
      return aggregateCandles(list, parseInterval(interval) || interval).map(function (c) {
        return { time: c.t, open: c.o, high: c.h, low: c.l, close: c.c, volume: c.v, delta: c.delta, cvd: c.cvd };
      });
    },
    aggregateTrades: function (ticks, interval) {
      return aggregateTrades(ticks, parseInterval(interval) || 1000).map(function (c) {
        return { time: c.t, open: c.o, high: c.h, low: c.l, close: c.c, volume: c.v, delta: c.delta, cvd: c.cvd };
      });
    },
    parseInterval: parseInterval,
    // 供自测/调试的纯函数 (不属于 UI 接口)
    _internals: {
      smaSeries: smaSeries, emaSeries: emaSeries, bollSeries: bollSeries,
      macdSeries: macdSeries, rsiSeries: rsiSeries, kdjSeries: kdjSeries,
      atrSeries: atrSeries, vwapSeries: vwapSeries, volumeProfile: volumeProfile,
      cvdSeries: cvdSeries, aggregateCandles: aggregateCandles,
      aggregateTrades: aggregateTrades, normalizeBook: normalizeBook,
      hitTestDrawing: hitTestDrawing, parseInterval: parseInterval,
      normalizeCandles: normalizeCandles, normalizeMarkers: normalizeMarkers,
      normalizeLevels: normalizeLevels, filterMarkers: filterMarkers,
      aggregateMarkers: aggregateMarkers, aggregationCell: aggregationCell,
      smartOpenDir: smartOpenDir, smartLabelText: smartLabelText,
      layoutSmartLabels: layoutSmartLabels,
      niceStep: niceStep
    }
  };

  global.ChartEngine = ChartEngine;
  global.CRChart = ChartEngine; // v1 兼容别名

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = ChartEngine;
  }
})(typeof window !== 'undefined' ? window : globalThis);
