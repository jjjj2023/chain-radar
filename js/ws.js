/*
 * 链上雷达 ChainRadar v3.7 —— 实时 WebSocket 层 (js/ws.js)
 * 原生 JS、无依赖、无 API key；浏览器 / Android WebView / file:// / Node(测试) 可用。
 * 必须在 js/data.js 之前引入（index.html: ws.js -> data.js -> ...）。
 *
 * 数据源（真实推送，绝不编造）：
 *   - Hyperliquid WS  wss://api.hyperliquid.xyz/ws
 *     allMids / trades / l2Book / candle / activeAssetCtx / userFills / userEvents
 *   - Binance U本位合约 WS  wss://fstream.binance.com/ws （动态 SUBSCRIBE）
 *     aggTrade / depth20@100ms / kline / markPrice@1s / !forceOrder@arr(全市场强平)
 *     地区受限时浏览器拿不到 HTTP 状态码：连续连接失败后标注
 *     state='degraded' + note「地区限制或网络不可达」，降频慢重试，不假装有数据。
 *
 * 机制：断线指数退避重连(带抖动) / HL 应用层 ping 心跳 / 无消息看门狗 /
 *       订阅引用计数管理(重连自动恢复全部订阅) / 高频消息节流合并
 *       (mids/book/candle/markPrice 按键只保留最新，rAF 或定时批量派发；
 *        trades/fills/强平排队批量派发不丢) / 每源延迟与消息量统计。
 *
 * 事件（CRWS.on(type, fn)，fn 收到一个事件对象；'*' 收全部）：
 *   status      {type,source,state,note,attempt,at}        连接状态变化(立即派发)
 *   mids        {type,source:'hyperliquid',mids:{BTC:price},time,recvAt}
 *   price       {type,source,symbol,price,time,recvAt,latencyMs}  仅关注币种
 *   trades      {type,source,symbol,trades:[{time,side,price,size,sizeUsd,hash,users,address,tid}]}
 *   book        {type,source,symbol,bids:[{price,size,orders}],asks:[...],bestBid,bestAsk,midPrice,time}
 *   candle      {type,source,symbol,interval,candle:{t,o,h,l,c,v,n},time}
 *   assetCtx    {type,source:'hyperliquid',symbol,ctx:{funding,openInterest,markPx,midPx,oraclePx,...}}
 *   markPrice   {type,source:'binance-futures',symbol,markPrice,indexPrice,fundingRate,nextFundingTime,time}
 *   liquidation {type,source:'binance-futures',symbol,side,price,size,sizeUsd,time}
 *   userFills   {type,source:'hyperliquid',user,isSnapshot,fills:[...]}
 *   userEvents  {type,source:'hyperliquid',user,data}        原始 data 透传(fills/funding/liquidation等)
 *   error       {type,source,message,at}
 * 数值均为 number 或 null；side 为 'buy'|'sell'（主动方向，强平为被强平方向 long/short 见 liquidation.side 注释）。
 */
(function (global) {
  'use strict';

  /* ---------------- 基础工具 ---------------- */
  function num(v) {
    if (v === null || v === undefined || v === '') return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function isAddress(a) { return typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a.trim()); }
  var K_ALIASES = { kPEPE: '1000PEPE', kSHIB: '1000SHIB', kBONK: '1000BONK', kFLOKI: '1000FLOKI' };
  function binanceStreamSymbol(coin) {
    var c = String(coin || '').trim();
    if (K_ALIASES[c]) c = K_ALIASES[c];
    return c.replace(/[-/_]/g, '').toUpperCase().replace(/(USDT|USDC|PERP)$/, '') + 'USDT';
  }
  function coinFromBinanceSymbol(sym) {
    var s = String(sym || '').toUpperCase().replace(/USDT$/, '');
    var m = s.match(/^1000([A-Z]+)$/);
    if (m && K_ALIASES['k' + m[1]]) return 'k' + m[1];
    return s;
  }

  /* ---------------- 事件总线 ---------------- */
  function createBus() {
    var handlers = {}; // type -> [fn]
    function on(type, fn) {
      if (typeof fn !== 'function') return function () {};
      (handlers[type] = handlers[type] || []).push(fn);
      return function () { off(type, fn); };
    }
    function once(type, fn) {
      var un = on(type, function (e) { un(); fn(e); });
      return un;
    }
    function off(type, fn) {
      var arr = handlers[type];
      if (!arr) return;
      if (!fn) { delete handlers[type]; return; }
      var i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    }
    function emit(type, event) {
      var ev = event || {};
      if (!ev.type) ev.type = type;
      [handlers[type], handlers['*']].forEach(function (arr) {
        if (!arr) return;
        arr.slice().forEach(function (fn) {
          try { fn(ev); } catch (e) { /* 监听器异常不影响数据层 */ }
        });
      });
      return ev;
    }
    return { on: on, once: once, off: off, emit: emit };
  }

  /* ---------------- 退避与聚合（纯函数，可单测） ---------------- */
  // attempt 从 0 起：base * 2^attempt，封顶 maxMs，±jitterRatio 抖动
  function backoffDelay(attempt, opts, rand) {
    opts = opts || {};
    var base = opts.baseMs || 1000;
    var max = opts.maxMs || 30000;
    var jitter = opts.jitterRatio != null ? opts.jitterRatio : 0.3;
    var d = Math.min(max, base * Math.pow(2, Math.max(0, attempt)));
    var r = (typeof rand === 'function' ? rand() : Math.random()) * 2 - 1; // -1..1
    return Math.max(100, Math.round(d * (1 + r * jitter)));
  }

  /* v3.9 重连退避（纯函数）：区分失败类型与连续失败降权，只拉长不缩短。
   * - timeout（握手超时，多为地区限制/网络不可达）：基础间隔 ×1.5；
   * - abnormal（1006 异常断开）：标准退避；
   * - watchdog（无数据主动断开）：×1.25；normal（1000/1001）：标准退避；
   * - 连续失败 ≥3 次起额外升指数（降权该源），额外档位封顶 +4；
   * 连接稳定存活>=60秒后 consecutiveFails/attempt 才清零（v3.63，见 handleRaw/onclose）。 */
  function reconnectDelay(attempt, failKind, opts, rand) {
    opts = opts || {};
    var base = opts.baseMs || 5000;
    var mult = failKind === 'timeout' ? 1.5
      : failKind === 'watchdog' ? 1.25 : 1;
    var extra = Math.min(4, Math.max(0, (opts.consecutiveFails || 0) - 2));
    return backoffDelay(Math.max(0, attempt || 0) + extra,
      { baseMs: Math.round(base * mult), maxMs: opts.maxMs || 120000,
        jitterRatio: opts.jitterRatio }, rand);
  }

  /* v3.63 稳定存活判定（纯函数）：连接须存活 >=60 秒才算真恢复，
   * attempt/consecutiveFails 只在稳定后清零；连上推几帧就断的抖动环
   * 保留计数、退避逐档拉长，不再每 5 秒重连刷屏（Issue #1）。 */
  var STABLE_MS = 60000;
  function isStableConnection(connectedAt, now, stableMs) {
    return !!connectedAt && (now || Date.now()) - connectedAt >= (stableMs || STABLE_MS);
  }

  /**
   * 多源聚合价格（纯函数）。
   * samples: [{source, price, weight?, ageMs?, stale?}] —— price<=0/null 或 stale 的样本剔除并标注。
   * 返回 {price(加权均价), median, weightedMean, spreadPct(最高-最低/中位*100),
   *       used:[{source,price,weight(归一化),ageMs}], excluded:[{source,reason}], method}
   * 无可用样本时 price/median/weightedMean 为 null（不编造）。
   */
  function computeAggregate(samples) {
    var used = [], excluded = [];
    (samples || []).forEach(function (s) {
      var p = s ? num(s.price) : null;
      if (!s || p === null || p <= 0) {
        excluded.push({ source: (s && s.source) || 'unknown', reason: '无有效价格',
          stale: !!(s && s.stale), ageMs: s && s.ageMs != null ? s.ageMs : null });
        return;
      }
      if (s.stale) {
        excluded.push({ source: s.source, stale: true,
          reason: '数据过期' + (s.ageMs != null ? '（' + Math.round(s.ageMs) + 'ms）' : ''),
          ageMs: s.ageMs != null ? s.ageMs : null, at: s.at != null ? s.at : null });
        return;
      }
      used.push({ source: s.source, price: p, weight: num(s.weight) > 0 ? num(s.weight) : 1,
        ageMs: s.ageMs != null ? s.ageMs : null, stale: false, at: s.at != null ? s.at : null });
    });
    if (!used.length) {
      return { price: null, median: null, weightedMean: null, spreadPct: null, used: [], excluded: excluded,
        method: '无可用来源，未聚合' };
    }
    var sorted = used.map(function (u) { return u.price; }).sort(function (a, b) { return a - b; });
    var mid = Math.floor(sorted.length / 2);
    var median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    var wSum = 0, acc = 0;
    used.forEach(function (u) { wSum += u.weight; acc += u.price * u.weight; });
    var weightedMean = acc / wSum;
    used.forEach(function (u) { u.weight = u.weight / wSum; });
    return {
      price: weightedMean, median: median, weightedMean: weightedMean,
      spreadPct: median > 0 ? (sorted[sorted.length - 1] - sorted[0]) / median * 100 : null,
      used: used, excluded: excluded,
      method: used.length === 1 ? '单一来源（' + used[0].source + '），未做多源聚合'
        : '多源加权均价（权重见 used），median 为中位价，spreadPct 为源间价差'
    };
  }

  /* ---------------- 消息解析（纯函数，可单测） ---------------- */
  function latencyOf(eventTime, recvAt) {
    var t = num(eventTime);
    if (t === null || !recvAt) return null;
    var d = recvAt - t;
    if (d < -120000 || d > 120000) return null; // 偏差过大不报假延迟
    return d; // 带符号：负值表示服务器时钟快于本机（实测 HL 约快 0.3~0.9s）
  }
  function normTrade(t, source) {
    var px = num(t.px != null ? t.px : t.price);
    var sz = num(t.sz != null ? t.sz : t.size);
    if (px === null || sz === null) return null;
    return {
      time: num(t.time), side: t.side === 'B' ? 'buy' : (t.side === 'A' ? 'sell' : (t.side || 'unknown')),
      price: px, px: px, size: sz, sz: sz, sizeUsd: px * sz, usd: px * sz,
      hash: t.hash || null,
      users: Array.isArray(t.users) ? t.users.slice() : [],
      address: (Array.isArray(t.users) && t.users[0]) || null,
      tid: t.tid != null ? t.tid : null, source: source
    };
  }
  function normLevels(raw) {
    return (raw || []).map(function (x) {
      if (Array.isArray(x)) return { price: num(x[0]), size: num(x[1]), orders: null };
      return { price: num(x.px), size: num(x.sz), orders: num(x.n) };
    }).filter(function (x) { return x.price !== null && x.size !== null; });
  }
  function bookEvent(source, symbol, rawBids, rawAsks, time, recvAt) {
    var bids = normLevels(rawBids), asks = normLevels(rawAsks);
    var bestBid = bids.length ? bids[0].price : null;
    var bestAsk = asks.length ? asks[0].price : null;
    return {
      type: 'book', source: source, symbol: symbol, bids: bids, asks: asks,
      bestBid: bestBid, bestAsk: bestAsk,
      midPrice: (bestBid !== null && bestAsk !== null) ? (bestBid + bestAsk) / 2 : null,
      spreadPct: (bestBid !== null && bestAsk !== null && bestBid + bestAsk > 0)
        ? (bestAsk - bestBid) / ((bestBid + bestAsk) / 2) * 100 : null,
      time: time, recvAt: recvAt, latencyMs: latencyOf(time, recvAt)
    };
  }

  /** Hyperliquid WS 消息 -> 规范化事件数组（未知 channel 返回 []） */
  function parseHLMessage(msg, recvAt) {
    recvAt = recvAt || Date.now();
    if (!msg || typeof msg !== 'object') return [];
    var ch = msg.channel, d = msg.data;
    if (ch === 'pong') return [{ type: '_pong', source: 'hyperliquid', recvAt: recvAt }];
    if (ch === 'subscriptionResponse') return [{ type: '_subscribed', source: 'hyperliquid', data: d, recvAt: recvAt }];
    if (ch === 'error') return [{ type: 'error', source: 'hyperliquid', message: String(d || 'Hyperliquid WS 错误'), at: recvAt }];
    if (!d) return [];
    if (ch === 'allMids' && d.mids) {
      var mids = {};
      Object.keys(d.mids).forEach(function (k) { var v = num(d.mids[k]); if (v !== null) mids[k] = v; });
      return [{ type: 'mids', source: 'hyperliquid', mids: mids, time: null, recvAt: recvAt, latencyMs: null }];
    }
    if (ch === 'trades' && Array.isArray(d)) {
      var byCoin = {};
      d.forEach(function (t) {
        var nt = normTrade(t, 'Hyperliquid');
        if (!nt || !t.coin) return;
        (byCoin[t.coin] = byCoin[t.coin] || []).push(nt);
      });
      return Object.keys(byCoin).map(function (coin) {
        var arr = byCoin[coin];
        return { type: 'trades', source: 'hyperliquid', symbol: coin, trades: arr,
          time: arr[arr.length - 1].time, recvAt: recvAt,
          latencyMs: latencyOf(arr[arr.length - 1].time, recvAt) };
      });
    }
    if (ch === 'l2Book' && Array.isArray(d.levels)) {
      return [bookEvent('hyperliquid', d.coin, d.levels[0], d.levels[1], num(d.time), recvAt)];
    }
    if (ch === 'candle') {
      return [{ type: 'candle', source: 'hyperliquid', symbol: d.s, interval: d.i,
        candle: { t: num(d.t), T: num(d.T), o: num(d.o), h: num(d.h), l: num(d.l), c: num(d.c), v: num(d.v), n: num(d.n) },
        time: num(d.T) || num(d.t), recvAt: recvAt, latencyMs: null }]; // T 为K线结束时刻，非事件时间
    }
    if (ch === 'activeAssetCtx' && d.ctx) {
      var c = d.ctx;
      var funding = num(c.funding), markPx = num(c.markPx), midPx = num(c.midPx);
      var price = midPx !== null ? midPx : markPx;
      var prevDayPx = num(c.prevDayPx), oi = num(c.openInterest);
      return [{ type: 'assetCtx', source: 'hyperliquid', symbol: d.coin, recvAt: recvAt,
        time: null, latencyMs: null,
        ctx: {
          symbol: d.coin, price: price, markPx: markPx, midPx: midPx, oraclePx: num(c.oraclePx),
          prevDayPx: prevDayPx,
          change24hPct: (price !== null && prevDayPx) ? (price - prevDayPx) / prevDayPx * 100 : null,
          funding: funding,
          fundingPctHourly: funding !== null ? funding * 100 : null,
          fundingPct8h: funding !== null ? funding * 8 * 100 : null,
          fundingAnnualizedPct: funding !== null ? funding * 24 * 365 * 100 : null,
          openInterest: oi,
          openInterestUsd: (oi !== null && price !== null) ? oi * price : null,
          volume24hUsd: num(c.dayNtlVlm), volume24hBase: num(c.dayBaseVlm),
          premium: num(c.premium), premiumPct: num(c.premium) !== null ? num(c.premium) * 100 : null,
          source: 'Hyperliquid', updatedAt: recvAt
        } }];
    }
    if (ch === 'userFills') {
      return [{ type: 'userFills', source: 'hyperliquid', user: d.user || null,
        isSnapshot: !!d.isSnapshot, fills: Array.isArray(d.fills) ? d.fills : [], recvAt: recvAt }];
    }
    if (ch === 'userEvents') {
      return [{ type: 'userEvents', source: 'hyperliquid', user: d.user || null, data: d, recvAt: recvAt }];
    }
    if (ch === 'orderUpdates') {
      return [{ type: 'orderUpdates', source: 'hyperliquid', data: d, recvAt: recvAt }];
    }
    return [];
  }

  /** Binance 合约 WS 消息（兼容 raw 与 combined {stream,data}） -> 规范化事件数组 */
  function parseBinanceMessage(msg, recvAt) {
    recvAt = recvAt || Date.now();
    if (!msg || typeof msg !== 'object') return [];
    if (msg.result !== undefined && msg.id !== undefined) {
      return [{ type: '_subscribed', source: 'binance-futures', data: msg, recvAt: recvAt }];
    }
    var d = (msg.stream && msg.data) ? msg.data : msg;
    if (Array.isArray(d)) { // !forceOrder@arr 某些形态为数组
      var out = [];
      d.forEach(function (x) { out = out.concat(parseBinanceMessage(x, recvAt)); });
      return out;
    }
    if (!d || typeof d !== 'object') return [];
    // depth20 partial book：无 e 字段，靠 bids/asks + stream 名识别币种
    if (Array.isArray(d.bids) && Array.isArray(d.asks) && !d.e) {
      var symFromStream = msg.stream ? coinFromBinanceSymbol(String(msg.stream).split('@')[0]) : null;
      return [bookEvent('binance-futures', symFromStream, d.bids, d.asks, num(d.E) || num(d.T), recvAt)];
    }
    var coin = d.s ? coinFromBinanceSymbol(d.s) : null;
    if (d.e === 'aggTrade') {
      var px = num(d.p), sz = num(d.q);
      if (px === null || sz === null) return [];
      var trade = { time: num(d.T), side: d.m ? 'sell' : 'buy', price: px, px: px, size: sz, sz: sz,
        sizeUsd: px * sz, usd: px * sz, hash: null, users: [], address: null,
        tid: d.a != null ? d.a : null, source: 'Binance合约' };
      return [{ type: 'trades', source: 'binance-futures', symbol: coin, trades: [trade],
        time: trade.time, recvAt: recvAt, latencyMs: latencyOf(d.E || d.T, recvAt) }];
    }
    if (d.e === 'depthUpdate') {
      return [bookEvent('binance-futures', coin, d.b, d.a, num(d.E) || num(d.T), recvAt)];
    }
    if (d.e === 'kline' && d.k) {
      var k = d.k;
      return [{ type: 'candle', source: 'binance-futures', symbol: coin, interval: k.i,
        candle: { t: num(k.t), T: num(k.T), o: num(k.o), h: num(k.h), l: num(k.l), c: num(k.c),
          v: num(k.v), n: num(k.n), closed: !!k.x, quoteVolume: num(k.q),
          takerBuyVolume: num(k.V), takerBuyQuoteVolume: num(k.Q) },
        time: num(d.E), recvAt: recvAt, latencyMs: latencyOf(d.E, recvAt) }];
    }
    if (d.e === 'markPriceUpdate') {
      var fr = num(d.r);
      return [{ type: 'markPrice', source: 'binance-futures', symbol: coin,
        markPrice: num(d.p), indexPrice: num(d.i), estimatedSettlePrice: num(d.P),
        fundingRate: fr, fundingPct8h: fr !== null ? fr * 100 : null,
        nextFundingTime: num(d.T), time: num(d.E), recvAt: recvAt, latencyMs: latencyOf(d.E, recvAt) }];
    }
    if (d.e === 'forceOrder' && d.o) {
      var o = d.o, opx = num(o.ap) !== null ? num(o.ap) : num(o.p), osz = num(o.q);
      // o.S='SELL' 表示多头被强平卖出；'BUY' 表示空头被强平买入
      return [{ type: 'liquidation', source: 'binance-futures',
        symbol: o.s ? coinFromBinanceSymbol(o.s) : coin,
        side: o.S === 'SELL' ? 'long' : (o.S === 'BUY' ? 'short' : 'unknown'),
        orderSide: o.S || null, price: opx, size: osz,
        sizeUsd: (opx !== null && osz !== null) ? opx * osz : null,
        status: o.X || null, time: num(o.T) || num(d.E), recvAt: recvAt,
        latencyMs: latencyOf(d.E, recvAt) }];
    }
    return [];
  }

  /* ---------------- 节流合并派发 ----------------
   * coalesce: 同 key 只保留最新（mids/book/candle/markPrice/price/assetCtx）
   * queue:    全部排队、批量合并同类 trades（不丢成交/强平/fills）
   * 派发时机：requestAnimationFrame（浏览器）或 flushMs 定时器，取先到者。 */
  function createBatcher(opts, dispatch) {
    opts = opts || {};
    var flushMs = opts.flushMs != null ? opts.flushMs : 50;
    var coalesced = {};   // key -> event
    var queued = [];      // events
    var timer = null, rafId = null;
    var stats = { pushed: 0, dispatched: 0, coalescedDropped: 0, flushes: 0 };
    function schedule() {
      if (timer !== null || rafId !== null) return;
      if (typeof requestAnimationFrame === 'function' && !opts.noRaf) {
        rafId = requestAnimationFrame(function () { rafId = null; flush(); });
        // rAF 在后台标签页会暂停，定时器兜底
        timer = setTimeout(function () { timer = null; flush(); }, Math.max(flushMs, 250));
      } else {
        timer = setTimeout(function () { timer = null; flush(); }, flushMs);
      }
    }
    function pushCoalesce(key, event) {
      stats.pushed++;
      if (coalesced[key]) stats.coalescedDropped++;
      coalesced[key] = event;
      schedule();
    }
    function pushQueue(event) {
      stats.pushed++;
      queued.push(event);
      if (queued.length >= (opts.maxQueue || 1000)) flush();
      else schedule();
    }
    function flush() {
      if (timer !== null) { clearTimeout(timer); timer = null; }
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId); rafId = null;
      }
      var keys = Object.keys(coalesced);
      if (!keys.length && !queued.length) return;
      stats.flushes++;
      // trades 按 source+symbol 合并成一条事件，减少 UI 刷新次数
      var tradeGroups = {}, rest = [];
      queued.forEach(function (ev) {
        if (ev.type === 'trades') {
          var k = ev.source + '|' + ev.symbol;
          if (!tradeGroups[k]) {
            tradeGroups[k] = { type: 'trades', source: ev.source, symbol: ev.symbol, trades: [],
              time: ev.time, recvAt: ev.recvAt, latencyMs: ev.latencyMs };
          }
          tradeGroups[k].trades = tradeGroups[k].trades.concat(ev.trades);
          tradeGroups[k].time = ev.time; tradeGroups[k].recvAt = ev.recvAt;
          tradeGroups[k].latencyMs = ev.latencyMs;
        } else rest.push(ev);
      });
      var events = keys.map(function (k) { return coalesced[k]; })
        .concat(Object.keys(tradeGroups).map(function (k) { return tradeGroups[k]; }))
        .concat(rest);
      coalesced = {}; queued = [];
      events.forEach(function (ev) { stats.dispatched++; dispatch(ev); });
    }
    return { pushCoalesce: pushCoalesce, pushQueue: pushQueue, flush: flush,
      stats: function () { return { pushed: stats.pushed, dispatched: stats.dispatched,
        coalescedDropped: stats.coalescedDropped, flushes: stats.flushes,
        pending: Object.keys(coalesced).length + queued.length }; } };
  }

  /* ---------------- 实时客户端 ---------------- */
  var SOURCE_DEFS = {
    'hyperliquid': { url: 'wss://api.hyperliquid.xyz/ws', label: 'Hyperliquid' },
    'binance-futures': { url: 'wss://fstream.binance.com/ws', label: 'Binance合约' }
  };

  function createRealtime(opts) {
    opts = opts || {};
    var bus = createBus();
    var WSImpl = opts.WebSocketImpl || global.WebSocket;
    var heartbeatMs = opts.heartbeatMs || 30000;
    var watchdogMs = opts.watchdogMs || 45000;
    /* 稀疏流（Binance 全市场强平、HL 地址事件）长时间无数据是常态，
     * 看门狗单独放宽，避免误杀健康连接 */
    var sparseWatchdogMs = opts.sparseWatchdogMs || Math.max(watchdogMs * 10, 600000);
    var reconnectOpts = opts.reconnect || {};
    var stableMs = reconnectOpts.stableMs || STABLE_MS; /* v3.63 稳定存活门槛，测试可压小 */
    var enabled = { 'hyperliquid': true, 'binance-futures': true };
    if (opts.sources) {
      enabled['hyperliquid'] = opts.sources.hyperliquid !== false;
      enabled['binance-futures'] = opts.sources.binance !== false && opts.sources['binance-futures'] !== false;
    }
    var running = false;
    var watched = {}; // coin -> refcount（price 事件只发关注币种）
    var live = {
      mids: {},            // coin -> {price, at, source}
      prices: {},          // source|coin -> {price, at}
      books: {},           // source|coin -> bookEvent
      candles: {},         // source|coin|interval -> candleEvent
      ctx: {},             // coin -> ctx
      markPrices: {},      // coin -> markPriceEvent
      trades: {},          // coin -> [trade] 最近 500 笔（双源，逐笔标注 source）
      liquidations: []     // 最近 500 条强平
    };
    var batcher = createBatcher({ flushMs: opts.flushMs, noRaf: opts.noRaf }, function (ev) {
      bus.emit(ev.type, ev);
    });

    function newSourceState(name) {
      return {
        name: name, label: SOURCE_DEFS[name].label, url: (opts.urls && opts.urls[name]) || SOURCE_DEFS[name].url,
        ws: null, state: 'idle', attempt: 0, everOpened: false, gotMessage: false,
        connectedAt: null, lastMsgAt: null, lastDataAt: null,
        msgCount: 0, dataMsgCount: 0, eventCount: 0, bytesApprox: 0,
        reconnects: 0, lastLatencyMs: null, avgLatencyMs: null, latencySamples: 0,
        lastError: null, note: null, degraded: false,
        /* v3.9 失败分类计数与连续失败降权（v3.63 稳定存活>=60秒才清零） */
        failCounts: { timeout: 0, abnormal: 0, watchdog: 0, normal: 0, other: 0 },
        consecutiveFails: 0, lastFailKind: null, pendingFailKind: null,
        subs: {},        // key -> {refcount, send:fn(ws), meta}
        timers: { reconnect: null, heartbeat: null, watchdog: null, connect: null }
      };
    }
    var sources = {
      'hyperliquid': newSourceState('hyperliquid'),
      'binance-futures': newSourceState('binance-futures')
    };

    function setState(src, state, note) {
      src.state = state;
      if (note !== undefined) src.note = note;
      bus.emit('status', { type: 'status', source: src.name, label: src.label, state: state,
        note: src.note, attempt: src.attempt, degraded: src.degraded, at: Date.now() });
    }
    function clearTimer(src, k) {
      if (src.timers[k] !== null) { clearTimeout(src.timers[k]); clearInterval(src.timers[k]); src.timers[k] = null; }
    }
    function sendRaw(src, obj) {
      if (src.ws && src.ws.readyState === 1) {
        try { src.ws.send(JSON.stringify(obj)); return true; } catch (e) { return false; }
      }
      return false;
    }

    /* v3.9 失败分类计数：timeout/abnormal(1006)/watchdog/normal/other 分开记，
     * 连续失败用于降权拉长退避；每条断开路径只记一次（pendingFailKind 传递）。 */
    function recordFailure(src, kind) {
      if (!Object.prototype.hasOwnProperty.call(src.failCounts, kind)) kind = 'other';
      src.failCounts[kind]++;
      src.consecutiveFails++;
      src.lastFailKind = kind;
      src.pendingFailKind = null;
    }
    function scheduleReconnect(src) {
      if (!running || !enabled[src.name]) return;
      /* v3.9 降权源（degraded 或连续失败≥3）退避封顶放宽到 5 分钟慢重试；
       * 显式传入的 degradedMaxMs/maxMs 仍尊重（测试可压小）。 */
      var demoted = src.degraded || src.consecutiveFails >= 3;
      var maxMs = demoted ? (reconnectOpts.degradedMaxMs || 300000)
        : (reconnectOpts.maxMs || 120000);
      var delay = reconnectDelay(src.attempt, src.lastFailKind, {
        baseMs: reconnectOpts.baseMs || 5000, maxMs: maxMs,
        consecutiveFails: src.consecutiveFails });
      src.attempt++;
      src.reconnects++;
      clearTimer(src, 'reconnect');
      src.timers.reconnect = setTimeout(function () { src.timers.reconnect = null; connect(src); }, delay);
      src.nextRetryInMs = delay; src.nextRetryAt = Date.now() + delay; /* v3.60 下次重试时刻，胶囊倒计时用 */
    }

    /* 当前订阅是否全是稀疏流：Binance 只有 !forceOrder@arr 强平流，
     * 或 HL 只有 userFills/userEvents/orderUpdates 地址事件 */
    function isSparseOnly(src) {
      var metas = Object.keys(src.subs).map(function (k) { return String(src.subs[k].meta || ''); });
      if (!metas.length) return false;
      return metas.every(function (m) {
        return m.indexOf('forceOrder') !== -1 ||
          /^(userFills|userEvents|orderUpdates)(:|$)/.test(m);
      });
    }
    function effectiveWatchdogMs(src) {
      return isSparseOnly(src) ? sparseWatchdogMs : watchdogMs;
    }
    /* v3.6 数据看门狗：只认数据帧。pong/订阅确认只保活连接层，
     * 不重置看门狗——连接活着但数据停了也要主动重连。 */
    function armWatchdog(src) {
      clearTimer(src, 'watchdog');
      var limit = effectiveWatchdogMs(src);
      src.timers.watchdog = setTimeout(function () {
        src.lastError = '超过 ' + Math.round(limit / 1000) + ' 秒无数据帧（pong 不算），主动重连';
        src.pendingFailKind = 'watchdog';
        try { if (src.ws) src.ws.close(); } catch (e) { /* ignore */ }
      }, limit);
    }

    function connect(src) {
      if (!running || !enabled[src.name]) return;
      if (typeof WSImpl !== 'function') {
        src.degraded = true;
        setState(src, 'degraded', '当前环境不支持 WebSocket，实时推送暂不可用（REST 数据不受影响）');
        return;
      }
      if (src.ws && (src.ws.readyState === 0 || src.ws.readyState === 1)) return;
      src.connectedAt = null; /* v3.63 新连接重新计时，旧连接存活时长不得带入 */
      if (src.degraded && !src.everOpened) setState(src, 'degraded', src.note);
      else setState(src, 'connecting', src.attempt > 0 ? '重连中（第 ' + src.attempt + ' 次）' : null);
      var ws;
      try { ws = new WSImpl(src.url); } catch (e) {
        src.lastError = String(e && e.message || e);
        recordFailure(src, 'other');
        scheduleReconnect(src);
        return;
      }
      src.ws = ws;
      clearTimer(src, 'connect');
      src.timers.connect = setTimeout(function () {
        // 握手长时间无响应（地区限制常见形态）：主动断开走退避重连/降级
        if (src.ws === ws && ws.readyState === 0) {
          src.lastError = '连接超时（' + Math.round((opts.connectTimeoutMs || 10000) / 1000) + ' 秒未建立）';
          src.pendingFailKind = 'timeout';
          try { ws.close(); } catch (e) { /* ignore */ }
          if (ws.readyState !== 3 && src.ws === ws) {
            /* socket 未真正关闭、onclose 将被守卫忽略：此处记一次超时失败 */
            src.ws = null;
            recordFailure(src, 'timeout');
            if (src.consecutiveFails >= 4 || (!src.everOpened && src.attempt >= 2)) src.degraded = true;
            if (running) { setState(src, src.degraded ? 'degraded' : 'closed', src.lastError); scheduleReconnect(src); }
          }
        }
      }, opts.connectTimeoutMs || 10000);
      ws.onopen = function () {
        if (src.ws !== ws) return;
        clearTimer(src, 'connect');
        src.everOpened = true;
        src.connectedAt = Date.now();
        src.degraded = false; src.nextRetryAt = null; src.nextRetryInMs = null;
        setState(src, 'open', null);
        // 恢复全部订阅（引用计数 > 0 的）
        Object.keys(src.subs).forEach(function (k) {
          if (src.subs[k].refcount > 0) src.subs[k].send(ws);
        });
        if (src.name === 'hyperliquid') {
          clearTimer(src, 'heartbeat');
          src.timers.heartbeat = setInterval(function () {
            sendRaw(src, { method: 'ping' });
          }, heartbeatMs);
        }
        // Binance 合约服务端主动 ping，浏览器自动 pong；靠看门狗判活
        armWatchdog(src);
      };
      ws.onmessage = function (ev) {
        if (src.ws !== ws) return;
        handleRaw(src, ev && ev.data);
      };
      ws.onerror = function () {
        if (src.ws !== ws) return;
        src.lastError = 'WebSocket 连接错误';
        // onclose 紧随其后，统一在 onclose 处理重连
      };
      ws.onclose = function (ev) {
        if (src.ws !== ws) return;
        src.ws = null;
        clearTimer(src, 'connect');
        clearTimer(src, 'heartbeat'); clearTimer(src, 'watchdog');
        if (!running) { src.pendingFailKind = null; setState(src, 'stopped', null); return; }
        var failKind = src.pendingFailKind ||
          (ev && ev.code === 1006 ? 'abnormal'
            : (ev && (ev.code === 1000 || ev.code === 1001) ? 'normal' : 'other'));
        /* v3.63 存活 >=60 秒才算真恢复：清 attempt/consecutiveFails 后
         * 本次断开记第 1 次；存活不足保留计数继续退避（抖动环逐档拉长）。 */
        if (isStableConnection(src.connectedAt, Date.now(), stableMs)) {
          src.attempt = 0; src.consecutiveFails = 0; src.lastFailKind = null;
        }
        src.connectedAt = null;
        recordFailure(src, failKind);
        if ((!src.everOpened && src.attempt >= 2) || src.consecutiveFails >= 4) {
          // 从未连上且多次失败：大概率地区限制（Binance）或网络不可达，标注降级、慢重试；
          // 曾连上但连续失败≥4 同样降权慢重试（稳定存活>=60秒后恢复）
          src.degraded = true;
          setState(src, 'degraded', !src.everOpened
            ? (src.name === 'binance-futures'
              ? 'Binance 合约 WS 多次连接失败，疑似地区限制或网络不可达；已降频重试，Hyperliquid 实时数据不受影响'
              : 'Hyperliquid WS 多次连接失败，疑似网络不可达；已降频重试')
            : src.label + ' WS 连续失败 ' + src.consecutiveFails + ' 次（' + failKind +
              '），已降权慢重试，REST 与其他源数据不受影响');
        } else {
          setState(src, 'closed', '连接断开（code ' + (ev && ev.code != null ? ev.code : '?') + '），自动重连中');
        }
        scheduleReconnect(src);
      };
    }

    function recordLatency(src, ms) {
      /* v3.60 延迟封顶：负数/超10秒多为时钟偏差或旧帧，不计入，防胶囊出现135154ms */
      if (ms === null || ms === undefined || !isFinite(ms) || ms < 0 || ms > 10000) return;
      src.lastLatencyMs = ms;
      src.latencySamples++;
      src.avgLatencyMs = src.avgLatencyMs === null ? ms : src.avgLatencyMs * 0.9 + ms * 0.1;
    }

    function handleRaw(src, raw) {
      var recvAt = Date.now();
      src.msgCount++;
      src.lastMsgAt = recvAt; // 任何帧都更新连接层活跃时间
      if (typeof raw === 'string') src.bytesApprox += raw.length;
      var msg = raw;
      if (typeof raw === 'string') {
        try { msg = JSON.parse(raw); } catch (e) { return; }
      }
      var events = src.name === 'hyperliquid'
        ? parseHLMessage(msg, recvAt) : parseBinanceMessage(msg, recvAt);
      var isData = events.some(function (ev) {
        return ev.type !== '_pong' && ev.type !== '_subscribed' && ev.type !== 'error';
      });
      if (isData) {
        src.lastDataAt = recvAt;
        src.dataMsgCount++;
        src.gotMessage = true;
        /* v3.63 收到数据不再立即清零：连接稳定存活 >=60 秒后才清
         * attempt/consecutiveFails（pong 不算数据帧，仍不触发）；
         * 短命连接推几帧就断时保留计数，退避继续逐档拉长。 */
        if (isStableConnection(src.connectedAt, recvAt, stableMs)) {
          src.attempt = 0;
          src.consecutiveFails = 0; // 累计 failCounts 保留统计
          src.lastFailKind = null;
        }
        armWatchdog(src);
      }
      events.forEach(function (ev) { routeEvent(src, ev); });
    }

    function pushTrade(coin, trade) {
      var arr = live.trades[coin] || (live.trades[coin] = []);
      arr.push(trade);
      if (arr.length > 500) arr.splice(0, arr.length - 500);
    }

    function routeEvent(src, ev) {
      if (ev.type === '_pong' || ev.type === '_subscribed') return;
      src.eventCount++;
      recordLatency(src, ev.latencyMs);
      var coin = ev.symbol;
      if (ev.type === 'mids') {
        Object.keys(ev.mids).forEach(function (c) {
          live.mids[c] = { price: ev.mids[c], at: ev.recvAt, source: 'hyperliquid' };
          live.prices['hyperliquid|' + c] = { price: ev.mids[c], at: ev.recvAt };
          if (watched[c]) {
            batcher.pushCoalesce('price|hyperliquid|' + c, {
              type: 'price', source: 'hyperliquid', symbol: c, price: ev.mids[c],
              time: null, recvAt: ev.recvAt, latencyMs: null });
          }
        });
        batcher.pushCoalesce('mids', ev);
      } else if (ev.type === 'trades') {
        ev.trades.forEach(function (t) {
          pushTrade(coin, t);
          live.prices[src.name + '|' + coin] = { price: t.price, at: ev.recvAt };
        });
        batcher.pushQueue(ev);
      } else if (ev.type === 'book') {
        if (coin) {
          live.books[src.name + '|' + coin] = ev;
          if (ev.midPrice !== null) live.prices[src.name + '|' + coin] = { price: ev.midPrice, at: ev.recvAt };
        }
        batcher.pushCoalesce('book|' + src.name + '|' + coin, ev);
      } else if (ev.type === 'candle') {
        live.candles[src.name + '|' + coin + '|' + ev.interval] = ev;
        if (ev.candle && ev.candle.c !== null) {
          live.prices[src.name + '|' + coin] = { price: ev.candle.c, at: ev.recvAt };
        }
        batcher.pushCoalesce('candle|' + src.name + '|' + coin + '|' + ev.interval, ev);
      } else if (ev.type === 'assetCtx') {
        live.ctx[coin] = ev.ctx;
        if (ev.ctx.price !== null) live.prices['hyperliquid|' + coin] = { price: ev.ctx.price, at: ev.recvAt };
        batcher.pushCoalesce('assetCtx|' + coin, ev);
      } else if (ev.type === 'markPrice') {
        live.markPrices[coin] = ev;
        if (ev.markPrice !== null) live.prices['binance-futures|' + coin] = { price: ev.markPrice, at: ev.recvAt };
        batcher.pushCoalesce('markPrice|' + coin, ev);
      } else if (ev.type === 'liquidation') {
        live.liquidations.push(ev);
        if (live.liquidations.length > 500) live.liquidations.splice(0, live.liquidations.length - 500);
        batcher.pushQueue(ev);
      } else if (ev.type === 'userFills' || ev.type === 'userEvents' || ev.type === 'orderUpdates') {
        batcher.pushQueue(ev); // 关注地址事件不合并、不丢
      } else if (ev.type === 'error') {
        src.lastError = ev.message;
        bus.emit('error', ev);
      }
    }

    /* -------- 订阅管理（引用计数；返回退订函数） -------- */
    function addSub(src, key, sendFn, unsubFn, meta) {
      var existing = src.subs[key];
      if (existing) {
        existing.refcount++;
      } else {
        src.subs[key] = { refcount: 1, send: sendFn, unsub: unsubFn, meta: meta || key };
        if (src.ws && src.ws.readyState === 1) { sendFn(src.ws); armWatchdog(src); }
      }
      var done = false;
      return function unsubscribe() {
        if (done) return;
        done = true;
        var s = src.subs[key];
        if (!s) return;
        s.refcount--;
        if (s.refcount <= 0) {
          delete src.subs[key];
          if (src.ws && src.ws.readyState === 1) {
            if (s.unsub) { try { s.unsub(src.ws); } catch (e) { /* ignore */ } }
            armWatchdog(src);
          }
        }
      };
    }
    function subscribeHL(subscription) {
      var src = sources['hyperliquid'];
      var key = 'hl:' + JSON.stringify(subscription);
      return addSub(src, key,
        function (ws) { try { ws.send(JSON.stringify({ method: 'subscribe', subscription: subscription })); } catch (e) {} },
        function (ws) { try { ws.send(JSON.stringify({ method: 'unsubscribe', subscription: subscription })); } catch (e) {} },
        subscription.type + (subscription.coin ? ':' + subscription.coin : '') +
          (subscription.user ? ':' + subscription.user : ''));
    }
    var binanceSubId = 1;
    function subscribeBinance(stream) {
      var src = sources['binance-futures'];
      var key = 'bn:' + stream;
      return addSub(src, key,
        function (ws) { try { ws.send(JSON.stringify({ method: 'SUBSCRIBE', params: [stream], id: binanceSubId++ })); } catch (e) {} },
        function (ws) { try { ws.send(JSON.stringify({ method: 'UNSUBSCRIBE', params: [stream], id: binanceSubId++ })); } catch (e) {} },
        stream);
    }

    /** 关注一个币种的全部实时流（双源）。返回退订函数。 */
    function watchSymbol(coin, wopts) {
      wopts = wopts || {};
      var interval = wopts.interval || '1m';
      var pair = binanceStreamSymbol(coin).toLowerCase();
      watched[coin] = (watched[coin] || 0) + 1;
      var unsubs = [];
      if (wopts.hyperliquid !== false) {
        unsubs.push(subscribeHL({ type: 'trades', coin: coin }));
        unsubs.push(subscribeHL({ type: 'l2Book', coin: coin }));
        unsubs.push(subscribeHL({ type: 'candle', coin: coin, interval: interval }));
        unsubs.push(subscribeHL({ type: 'activeAssetCtx', coin: coin }));
      }
      if (wopts.binance !== false) {
        unsubs.push(subscribeBinance(pair + '@aggTrade'));
        unsubs.push(subscribeBinance(pair + '@depth20@100ms'));
        unsubs.push(subscribeBinance(pair + '@kline_' + interval));
        unsubs.push(subscribeBinance(pair + '@markPrice@1s'));
      }
      var done = false;
      return function () {
        if (done) return;
        done = true;
        watched[coin]--;
        if (watched[coin] <= 0) delete watched[coin];
        unsubs.forEach(function (u) { u(); });
      };
    }
    /** 关注地址成交/事件（Hyperliquid userFills + userEvents）。返回退订函数或 null（地址无效）。 */
    function watchAddress(address) {
      if (!isAddress(address)) return null;
      var addr = address.trim().toLowerCase();
      var unsubs = [
        subscribeHL({ type: 'userFills', user: addr }),
        subscribeHL({ type: 'userEvents', user: addr })
      ];
      return function () { unsubs.forEach(function (u) { u(); }); };
    }
    function subscribeAllMids() { return subscribeHL({ type: 'allMids' }); }
    function subscribeLiquidations() { return subscribeBinance('!forceOrder@arr'); }

    /* -------- 启停与统计 -------- */
    function start() {
      if (running) return api;
      running = true;
      Object.keys(sources).forEach(function (k) { connect(sources[k]); });
      return api;
    }
    function stop() {
      running = false;
      Object.keys(sources).forEach(function (k) {
        var src = sources[k];
        clearTimer(src, 'reconnect'); clearTimer(src, 'heartbeat'); clearTimer(src, 'watchdog'); clearTimer(src, 'connect');
        if (src.ws) { try { src.ws.close(); } catch (e) {} src.ws = null; }
        setState(src, 'stopped', null);
      });
      batcher.flush();
      return api;
    }
    function sourceStats(src) {
      var now = Date.now();
      return {
        source: src.name, label: src.label, url: src.url, state: src.state,
        degraded: src.degraded, note: src.note, lastError: src.lastError,
        connectedAt: src.connectedAt,
        lastMsgAt: src.lastMsgAt,
        lastMsgAgeMs: src.lastMsgAt ? now - src.lastMsgAt : null,
        lastDataAt: src.lastDataAt,
        lastDataAgeMs: src.lastDataAt ? now - src.lastDataAt : null,
        watchdogMs: effectiveWatchdogMs(src), sparseStream: isSparseOnly(src),
        msgCount: src.msgCount, dataMsgCount: src.dataMsgCount,
        eventCount: src.eventCount, bytesApprox: src.bytesApprox,
        reconnects: src.reconnects, attempt: src.attempt,
        failCounts: { timeout: src.failCounts.timeout, abnormal: src.failCounts.abnormal,
          watchdog: src.failCounts.watchdog, normal: src.failCounts.normal,
          other: src.failCounts.other },
        consecutiveFails: src.consecutiveFails, lastFailKind: src.lastFailKind,
        demoted: src.degraded || src.consecutiveFails >= 3,
        nextRetryInMs: src.state === 'open' ? null : (src.nextRetryAt ? Math.max(0, src.nextRetryAt - Date.now()) : (src.nextRetryInMs || null)),
        nextRetryAt: src.state === 'open' ? null : (src.nextRetryAt || null),
        lastLatencyMs: src.lastLatencyMs,
        avgLatencyMs: src.avgLatencyMs !== null ? Math.round(src.avgLatencyMs * 10) / 10 : null,
        latencySamples: src.latencySamples,
        subscriptions: Object.keys(src.subs).map(function (k) {
          return { key: src.subs[k].meta, refcount: src.subs[k].refcount };
        })
      };
    }
    function getStats() {
      return {
        running: running,
        sources: {
          'hyperliquid': sourceStats(sources['hyperliquid']),
          'binance-futures': sourceStats(sources['binance-futures'])
        },
        batcher: batcher.stats(),
        watchedSymbols: Object.keys(watched),
        updatedAt: Date.now()
      };
    }
    function fresh(entry, maxAgeMs) {
      if (!entry) return null;
      var age = Date.now() - entry.at;
      if (maxAgeMs != null && age > maxAgeMs) return null;
      return age;
    }
    var api = {
      on: bus.on, once: bus.once, off: bus.off, emit: bus.emit,
      start: start, stop: stop,
      isRunning: function () { return running; },
      subscribeHL: subscribeHL, subscribeBinance: subscribeBinance,
      subscribeAllMids: subscribeAllMids, subscribeLiquidations: subscribeLiquidations,
      watchSymbol: watchSymbol, watchAddress: watchAddress,
      getStats: getStats,
      flush: function () { batcher.flush(); },
      getLiveMids: function () {
        var out = {};
        Object.keys(live.mids).forEach(function (c) { out[c] = live.mids[c].price; });
        return out;
      },
      /* v3.6 跨源比较时间戳取最新者（旧版 HL 优先，HL 过期时即使
       * Binance 新鲜也返回 null）；maxAgeMs 内无新鲜样本返回 null。
       * 返回带 stale 标志（未传 maxAgeMs 时以 15 秒为过期线）。 */
      getLivePrice: function (coin, maxAgeMs) {
        var now = Date.now(), best = null;
        ['hyperliquid', 'binance-futures'].forEach(function (s) {
          var e = live.prices[s + '|' + coin];
          if (!e) return;
          var age = now - e.at;
          if (maxAgeMs != null && age > maxAgeMs) return;
          if (!best || e.at > best.at) {
            best = { symbol: coin, price: e.price, source: s, at: e.at, ageMs: age,
              stale: age > (maxAgeMs != null ? maxAgeMs : 15000) };
          }
        });
        return best;
      },
      getLivePricesBySource: function (coin, maxAgeMs) {
        var out = [], now = Date.now();
        var staleLine = maxAgeMs != null ? maxAgeMs : 15000;
        ['hyperliquid', 'binance-futures'].forEach(function (s) {
          var e = live.prices[s + '|' + coin];
          if (e) {
            var age = now - e.at;
            out.push({ source: s, price: e.price, at: e.at, ageMs: age, stale: age > staleLine });
          }
        });
        return out;
      },
      getLiveBook: function (coin, maxAgeMs) {
        var candidates = [live.books['hyperliquid|' + coin], live.books['binance-futures|' + coin]]
          .filter(Boolean)
          .filter(function (b) { return maxAgeMs == null || Date.now() - b.recvAt <= maxAgeMs; })
          .sort(function (a, b) { return b.recvAt - a.recvAt; });
        return candidates[0] || null;
      },
      getLiveCandle: function (coin, interval, source) {
        return live.candles[(source || 'hyperliquid') + '|' + coin + '|' + interval] || null;
      },
      getLiveCtx: function (coin) { return live.ctx[coin] || null; },
      getLiveMarkPrice: function (coin) { return live.markPrices[coin] || null; },
      getRecentTrades: function (coin, limit) {
        var arr = live.trades[coin] || [];
        return arr.slice(-(limit || 200)).reverse();
      },
      getLiquidations: function (coin, limit) {
        var arr = coin ? live.liquidations.filter(function (x) { return x.symbol === coin; }) : live.liquidations;
        return arr.slice(-(limit || 100)).reverse();
      },
      // 测试钩子：注入原始消息（不经真实 socket）
      _handleRaw: function (sourceName, raw) {
        var src = sources[sourceName];
        if (src) handleRaw(src, raw);
      },
      _sources: sources
    };
    return api;
  }

  /* ---------------- 默认单例（不自动启动，由 data.js/app 决定） ---------------- */
  var CRWS = createRealtime();
  CRWS.createClient = createRealtime;
  CRWS.createBus = createBus;
  CRWS.createBatcher = createBatcher;
  CRWS.parseHLMessage = parseHLMessage;
  CRWS.parseBinanceMessage = parseBinanceMessage;
  CRWS.computeAggregate = computeAggregate;
  CRWS.backoffDelay = backoffDelay;
  CRWS.isStableConnection = isStableConnection;
  CRWS.STABLE_MS = STABLE_MS;
  CRWS.reconnectDelay = reconnectDelay;
  CRWS.binanceStreamSymbol = binanceStreamSymbol;
  CRWS.coinFromBinanceSymbol = coinFromBinanceSymbol;
  CRWS.isAddress = isAddress;
  CRWS.version = '3.14';

  global.CRWS = CRWS;
  if (typeof module !== 'undefined' && module.exports) module.exports = CRWS;
})(typeof window !== 'undefined' ? window : globalThis);
