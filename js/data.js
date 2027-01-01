/*
 * 链上雷达 ChainRadar v3.7 —— 数据层 (js/data.js)
 * v3 新增：WebSocket 实时层集成（js/ws.js，须在本文件之前引入）+ 事件总线
 *   CRData.on/emit + 延迟统计 getRealtimeStats + 多源聚合价 getAggregatedPrice
 *   + 排行榜/资金费率历史/OI快照/地址持仓·成交·挂单 REST。旧接口全部兼容。
 * 原生 JS、无依赖、无 CDN、无 API key；浏览器 / Android WebView / file:// 可直接引入。
 *
 * 新接口 window.DataAPI（全部 Promise、永不抛未捕获异常）：
 *   getTickers() / getKlines(symbol,interval,limit) / getDerivatives(symbol)
 *   getLargeTrades(symbol,threshold) / getOrderBook(symbol) / getFearGreed()
 *   searchSymbols(q) / getFundFlow(symbol)
 *   机构级扩展：getCVD(symbol) 主动买卖量/CVD、getBasis(symbol) 资金费率与基差、
 *   getOpenInterestHistory(symbol) 持仓量变化序列、getSignalInputs(symbol) 信号评分字段、
 *   getLiquidationHeatmap(symbol)（委托 SmartMoney，估算并标注）
 * 兼容 v1：window.CRData（getPrices/getCandles/... 语义不变）。
 *
 * 数据源（2026-12-16 本环境实测，见 DATA_NOTES.md）：
 *   - Hyperliquid 公共 Info API：全币种行情/K线(单次上限5000根,分页拉满)/盘口/
 *     资金费率历史/最近成交 —— 可用，CORS *
 *   - Binance 现货公开数据镜像 data-api.binance.vision：现货价/K线(含主动买入量)/
 *     聚合成交/深度 —— 本环境可用，CORS *（主站 api/fapi.binance.com 返回 451 地区限制）
 *   - Binance 合约 fapi（多空比/溢价指数/OI历史）：本环境 451，优雅降级标注暂不可用；
 *     用户地区可达时同一代码自动拿到真实数据。
 *   - alternative.me 恐慌贪婪指数 —— 可用。
 * 原则：绝不编造。每个结果带 source 与 updatedAt；失败返回 {error:'暂不可用',...}
 *       或空数组（附 .error/.source/.updatedAt/.message 属性），不抛错（DataAPI）。
 *       估算/本地累积数据明确标注 estimate / note。
 * 数值约定：number 或 null；百分比为「百分点」（-2.85 表示 -2.85%），
 *           funding 为原始小数费率（Hyperliquid 为每小时费率）。
 */
(function (global) {
  'use strict';

  var HL_INFO = 'https://api.hyperliquid.xyz/info';
  var FNG_URL = 'https://api.alternative.me/fng/';
  var BINANCE_FAPI = 'https://fapi.binance.com';
  var BINANCE_SPOT = 'https://data-api.binance.vision'; // Binance 官方现货公开数据镜像

  var SYMBOLS = ['BTC', 'ETH', 'SOL', 'HYPE', 'DOGE', 'XRP', 'BNB', 'SUI'];
  var INTERVALS = {
    '1m': 60e3, '3m': 180e3, '5m': 300e3, '15m': 900e3, '30m': 1800e3,
    '1h': 3600e3, '2h': 7200e3, '4h': 14400e3, '8h': 28800e3, '12h': 43200e3,
    '1d': 86400e3, '3d': 259200e3, '1w': 604800e3, '1M': 2592000e3
  };
  // 主流币（搜索添加用；Hyperliquid 无合约的标注 available:false，仍可看 Binance 现货）
  var MAJORS = ['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE', 'ADA', 'TRX', 'LINK', 'AVAX',
    'DOT', 'LTC', 'BCH', 'NEAR', 'UNI', 'APT', 'ARB', 'OP', 'INJ', 'SUI', 'PEPE', 'WIF',
    'TON', 'SHIB', 'BONK', 'FLOKI', 'HYPE', 'ENA', 'TAO', 'FIL', 'ATOM', 'ETC', 'XLM', 'HBAR'];
  var ALIASES = { PEPE: 'kPEPE', SHIB: 'kSHIB', BONK: 'kBONK', FLOKI: 'kFLOKI' };
  /* 千倍币（Hyperliquid k 前缀 / Binance 1000 前缀）已知名单，符号判定用 */
  var MEME_1000 = { PEPE: 1, SHIB: 1, BONK: 1, FLOKI: 1, LUNC: 1, XEC: 1, SATS: 1, RATS: 1 };

  var DEFAULT_TIMEOUT = 8000; /* v3.21 请求超时兜底，慢网不拖启动 */
  var BINANCE_TIMEOUT = 5000;
  var TICKERS_CACHE_MS = 15000;

  /* ---------------- 基础工具 ---------------- */

  function num(v) {
    if (v === null || v === undefined || v === '') return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  }
  /* v3.59 资金费因子与 smart/analysis 统一：扣 11% 年化中性基准，
     -tanh((年化-11)/60)*100；旧版 -tanh(年化/50)*100 在中性年化 11%
     时给 -21.7 分，恒偏空。基准附近≈0。 */
  var FUNDING_BASELINE_ANNUAL_PCT = 11;
  function fundingFactorScore(annualizedPct) {
    var a = num(annualizedPct);
    return a === null ? null
      : -Math.tanh((a - FUNDING_BASELINE_ANNUAL_PCT) / 60) * 100;
  }
  function clampInt(v, dflt, lo, hi) {
    var n = Math.floor(Number(v));
    if (!isFinite(n)) n = dflt;
    return Math.max(lo, Math.min(hi, n));
  }
  function makeError(code, messageZh, source, status) {
    var e = new Error(messageZh);
    e.code = code; e.messageZh = messageZh; e.source = source || null;
    if (status !== undefined) e.status = status;
    return e;
  }
  function unavailable(message, source, extra) {
    var o = { error: '暂不可用', message: message || '数据暂不可用', source: source || null, updatedAt: Date.now() };
    if (extra) for (var k in extra) o[k] = extra[k];
    return o;
  }
  function tagArray(arr, source, extra) {
    arr.source = source; arr.updatedAt = Date.now();
    if (extra) for (var k in extra) arr[k] = extra[k];
    return arr;
  }
  function emptyUnavailable(source, message) {
    return tagArray([], source, { error: '暂不可用', message: message || '数据暂不可用' });
  }


  /* ── v3.5 请求闸门：去重合并 + 缓存 TTL + 429/418 退避暂停 + 400 黑名单 ──
     真机 Bug 总结 1913 次中网络占 1870：HL 429×722、Binance 400 数百次。
     根源是轮询叠加+无效交易对反复重试。闸门在 fetchJson 统一拦截：
     同请求并发只发一次；短 TTL 缓存；限流后暂停该主机并指数退避；
     400（无效交易对等）记黑名单 30 分钟不再请求，调用方自动换源补位。 */
  var gateInflight = {}, gateCache = {}, gateBlacklist = {}, gatePause = {};
  /* v3.9 服务器错误（500/502/503）主机退避：与 429 限流暂停分开记，
   * 短时多次 500 才暂停该主机（指数退避封顶 5 分钟），成功清 strikes。 */
  var gateServerPause = {};
  var gateStats = { deduped: 0, cacheHits: 0, blacklisted: 0, paused: 0, rateLimited: 0,
    serverErrors: 0, serverPaused: 0, localInvalid: 0 };
  function gateHost(url) { var m = String(url).match(/^https?:\/\/([^/]+)/); return m ? m[1] : 'local'; }
  /* v3.6 闸门 key 时间戳归一化：fundingHistory/candleSnapshot/userFillsByTime
   * 及 URL 上的 startTime/endTime 是毫秒时间戳，每次调用都不同，旧 key 使
   * 缓存/去重永远不命中。做法：粗粒度分桶——时间戳向下取整到 1 分钟桶。
   * 不直接剔除：不同数据范围（相差 >1 分钟）仍是不同 key，不会串数据；
   * 同桶内相差 <1 分钟的范围合并，误差上限 1 分钟，且缓存本身有 TTL
   * （candle 10s/funding 60s/userFills 20s）过期即失效，量级一致。
   * 黑名单另按「去范围」key 记录（见 gateKeyNoRange），避免换桶绕过 400 黑名单。 */
  var GATE_TS_BUCKET_MS = 60000;
  function gateBucketTs(v) {
    var n = Number(v);
    return isFinite(n) && n > 0 ? Math.floor(n / GATE_TS_BUCKET_MS) * GATE_TS_BUCKET_MS : v;
  }
  function gateNormalizeBody(body) {
    if (!body || typeof body !== 'string') return body || '';
    try {
      var obj = JSON.parse(body);
      (function walk(o) {
        if (!o || typeof o !== 'object') return;
        Object.keys(o).forEach(function (k) {
          if ((k === 'startTime' || k === 'endTime') && typeof o[k] === 'number') o[k] = gateBucketTs(o[k]);
          else walk(o[k]);
        });
      })(obj);
      return JSON.stringify(obj);
    } catch (e) {
      return body.replace(/"(startTime|endTime)"\s*:\s*\d+/g, function (m, k) {
        return '"' + k + '":' + gateBucketTs(m.replace(/\D/g, ''));
      });
    }
  }
  function gateNormalizeUrl(url) {
    return String(url).replace(/([?&](?:startTime|endTime)=)(\d+)/g, function (m, p, v) {
      return p + gateBucketTs(v);
    });
  }
  function gateKey(url, options) {
    return (options && options.method || 'GET') + ' ' + gateNormalizeUrl(url) + ' ' +
      gateNormalizeBody((options && options.body) || '');
  }
  /* 去范围 key：时间戳参数整体抹掉，仅用于 400 黑名单（无效币种换时间桶也别再刷） */
  function gateKeyNoRange(key) {
    return String(key)
      .replace(/([?&](?:startTime|endTime)=)\d+/g, '$1*')
      .replace(/"(startTime|endTime)":\d+/g, '"$1":*');
  }
  /* v3.9 从闸门 key 提取 HL 请求的 type+coin（body JSON 内，含 candleSnapshot
   * 的 req.coin）：500 多为无效 coin/参数，按 coin+type 黑名单 30 分钟，
   * key 不含时间范围，换时间桶/周期也绕不过；同 coin 其他 type 不误伤。 */
  function gateCoinOf(key) {
    var s = String(key);
    var tm = s.match(/"type"\s*:\s*"([A-Za-z0-9_]+)"/);
    var cm = s.match(/"coin"\s*:\s*"([^"]+)"/);
    return (tm && cm) ? { type: tm[1], coin: cm[1] } : null;
  }
  function gateCoinKey(host, type, coin) { return 'coin|' + host + '|' + type + '|' + coin; }
  /* 同理提取 user+type：无效地址类 500 按地址黑名单，不拖累整主机 */
  function gateUserOf(key) {
    var s = String(key);
    var tm = s.match(/"type"\s*:\s*"([A-Za-z0-9_]+)"/);
    var um = s.match(/"user"\s*:\s*"(0x[0-9a-fA-F]{40})"/);
    return (tm && um) ? { type: tm[1], user: um[1].toLowerCase() } : null;
  }
  function gateUserKey(host, type, user) { return 'user|' + host + '|' + type + '|' + user; }
  function gateTtl(url, options) {
    var body = (options && options.body) || '';
    if (/metaAndAssetCtxs/.test(body)) return 15000;
    if (/l2Book/.test(body)) return 4000;
    if (/recentTrades/.test(body)) return 6000;
    if (/clearinghouseState|openOrders/.test(body)) return 20000;
    if (/userFills/.test(body)) return 20000;
    if (/candleSnapshot/.test(body)) return 20000;
    if (/fundingHistory/.test(body)) return 60000;
    if (/\/depth/.test(url)) return 4000;
    if (/aggTrades/.test(url)) return 6000;
    if (/klines|candlesticks/.test(url)) return 20000;
    if (/bookTicker|premiumIndex/.test(url)) return 20000;
    if (/ticker\/24hr|market\/tickers/.test(url)) return 45000;
    if (/LongShort|openInterestHist/.test(url)) return 60000;
    if (/fng/.test(url)) return 300000;
    return 0;
  }
  function gateCheck(key, url, now, opts) {
    now = now || Date.now();
    var host = gateHost(url);
    /* v3.6：先查新鲜缓存、再查暂停/黑名单——有新鲜缓存时即使端点被
     * 限流暂停或该参数被黑名单，也直接返回缓存，不发网络也不报错；
     * 在途请求同理（加入不产生新请求）。
     * v3.63 opts.queuedOnly：排队出队重检专用——跳过缓存/在途（在途正是
     * 自己），只重检黑名单与主机暂停。 */
    if (!(opts && opts.queuedOnly)) {
      var c = gateCache[key];
      if (c && c.until > now) { gateStats.cacheHits++; return { cached: c.data }; }
      if (gateInflight[key]) { gateStats.deduped++; return { inflight: gateInflight[key] }; }
    }
    var symM2 = String(key).match(/[?&](?:symbol|currency_pair)=([A-Za-z0-9_\-]+)/);
    var coinOf = gateCoinOf(key), userOf = gateUserOf(key);
    var blUntil = Math.max(gateBlacklist[key] || 0, gateBlacklist[gateKeyNoRange(key)] || 0,
      symM2 ? (gateBlacklist['sym|' + host + '|' + symM2[1].toUpperCase()] || 0) : 0,
      symM2 && host.indexOf('binance') >= 0
        ? (gateBlacklist['sym|binance|' + symM2[1].toUpperCase()] || 0) : 0,
      coinOf ? (gateBlacklist[gateCoinKey(host, coinOf.type, coinOf.coin)] || 0) : 0,
      userOf ? (gateBlacklist[gateUserKey(host, userOf.type, userOf.user)] || 0) : 0);
    if (blUntil > now) {
      gateStats.blacklisted++;
      return { blocked: 'blacklist', until: blUntil };
    }
    var pz = gatePause[host];
    if (pz && pz.until > now) { gateStats.paused++; return { blocked: 'paused', until: pz.until }; }
    var spz = gateServerPause[host];
    if (spz && spz.until > now) {
      gateStats.paused++; gateStats.serverPaused++;
      return { blocked: 'paused', reason: 'server', until: spz.until };
    }
    return {};
  }
  function gateOnError(key, url, status, retryAfterSec, now) {
    now = now || Date.now();
    var host = gateHost(url);
    if (status === 429 || status === 418) {
      var pz = gatePause[host] || { strikes: 0, until: 0, lastAt: 0 };
      /* v3.63 strikes 按时间衰减：距上次限流每满 10 分钟减 1 档，
       * 旧账不永久抬高退避；配合成功只减 1（gateOnSuccess），
       * 避免成功清零后每次限流永远回到第一档 30 秒。 */
      if (pz.lastAt && now > pz.lastAt)
        pz.strikes = Math.max(0, pz.strikes - Math.floor((now - pz.lastAt) / 600000));
      pz.strikes++; pz.lastAt = now;
      var wait = retryAfterSec ? retryAfterSec * 1000
        : Math.min(600000, 30000 * Math.pow(2, pz.strikes - 1)) + Math.random() * 5000;
      pz.until = now + wait; gatePause[host] = pz; gateStats.rateLimited++;
      return { pausedMs: Math.round(wait), strikes: pz.strikes };
    }
    if (status === 500 || status === 502 || status === 503) {
      /* v3.9 真机 v3.8：HL HTTP 500 合并 48 次居首，多为无效 coin/参数。
       * 带 coin 的请求按 coin+type 黑名单 30 分钟（调用方换源补位）；
       * 带 user 的按 user+type 黑名单 30 分钟；无参请求（meta 等）只靠主机退避；
       * 同主机 3 分钟内累计 ≥4 次 500 触发主机退避暂停（20s 起指数、封顶 5 分钟），
       * 成功清 strikes（gateOnSuccess）。新鲜缓存仍可读（gateCheck 先查缓存）。 */
      gateStats.serverErrors++;
      var out5 = { serverError: true, status: status };
      var coinOf5 = gateCoinOf(key), userOf5 = gateUserOf(key);
      if (coinOf5) {
        out5.coinKey = gateCoinKey(host, coinOf5.type, coinOf5.coin);
        gateBlacklist[out5.coinKey] = now + 30 * 60000;
        out5.blacklistedMs = 30 * 60000;
      } else if (userOf5) {
        out5.userKey = gateUserKey(host, userOf5.type, userOf5.user);
        gateBlacklist[out5.userKey] = now + 30 * 60000;
        out5.blacklistedMs = 30 * 60000;
      }
      var sp = gateServerPause[host] || { strikes: 0, lastAt: 0, until: 0 };
      if (now - sp.lastAt > 180000) sp.strikes = 0; // 间隔太久不算短时多次
      sp.strikes++; sp.lastAt = now;
      out5.serverStrikes = sp.strikes;
      if (sp.strikes >= 4) {
        var wait5 = Math.min(300000, 20000 * Math.pow(2, sp.strikes - 4));
        sp.until = Math.max(sp.until, now + wait5);
        out5.pausedMs = Math.round(sp.until - now);
      }
      gateServerPause[host] = sp;
      return out5;
    }
    if (status === 400 || status === 404 || status === 422) {
      gateBlacklist[key] = now + 60 * 60000;   // 无效交易对/参数：60 分钟不再刷
      gateBlacklist[gateKeyNoRange(key)] = now + 60 * 60000; // 换时间桶也不绕过
      var symM = String(key).match(/[?&](?:symbol|currency_pair)=([A-Za-z0-9_\-]+)/);
      if (symM) gateBlacklist['sym|' + host + '|' + symM[1].toUpperCase()] = now + 60 * 60000; // 同主机同币跨端点全停
      /* v3.11 aggTrades 等直连单主机 400：同币跨 Binance 家族主机黑名单
         （klines/depth/aggTrades/bookTicker 换端点换主机都不再刷）；
         不跨交易所——Binance 无此币不代表 Bybit/OKX 没有，独有币靠它们补位 */
      if (symM && host.indexOf('binance') >= 0)
        gateBlacklist['sym|binance|' + symM[1].toUpperCase()] = now + 60 * 60000;
      return { blacklistedMs: 60 * 60000 };
    }
    return {};
  }
  function gateOnSuccess(key, url, data, ttl, now) {
    now = now || Date.now();
    var host = gateHost(url);
    /* v3.63 429 strikes 成功只衰减 1 档不清零：反复限流的主机退避
     * 逐档抬高，不因中间一次成功回到第一档；久未限流靠时间衰减归零。 */
    if (gatePause[host]) gatePause[host].strikes = Math.max(0, (gatePause[host].strikes || 0) - 1);
    if (gateServerPause[host]) gateServerPause[host].strikes = 0; // v3.9 成功清 500 strikes
    if (ttl > 0) gateCache[key] = { data: data, until: now + ttl };
    var keys = Object.keys(gateCache);
    if (keys.length > 300) keys.slice(0, keys.length - 300).forEach(function (k) { delete gateCache[k]; });
  }

  /* ── v3.9 HL 本地参数校验：非法 type/coin/user/interval/时间范围直接本地
     拒绝（code=LOCAL_INVALID，不发网络、不进闸门黑名单），调用方换源补位。
     覆盖 hlPost 与直连 fetchJson 的 candleSnapshot/metaAndAssetCtxs 路径。
     coin 格式：字母数字开头，可含 :_-（kPEPE、xyz:NVDA 类 dex 前缀），
     或现货 @序号；含空格/斜杠/空串判非法。未知 type 判非法（防拼写错误打 500）。 */
  var HL_INFO_TYPES = {
    meta: 1, metaAndAssetCtxs: 1, allMids: 1, predictedFundings: 1, perpDexs: 1,
    l2Book: 1, candleSnapshot: 1, recentTrades: 1, fundingHistory: 1,
    clearinghouseState: 1, spotClearinghouseState: 1, openOrders: 1,
    frontendOpenOrders: 1, userFills: 1, userFillsByTime: 1, portfolio: 1,
    userFunding: 1, userNonFundingLedgerUpdates: 1, historicalOrders: 1,
    orderStatus: 1, userTwapSliceFills: 1, subAccounts: 1, vaultDetails: 1,
    userVaultEquities: 1, delegations: 1, delegatorSummary: 1, spotMeta: 1,
    spotMetaAndAssetCtxs: 1, tokenDetails: 1, userFees: 1, referral: 1
  };
  var HL_COIN_TYPES = { l2Book: 1, recentTrades: 1, fundingHistory: 1 };
  var HL_USER_TYPES = {
    clearinghouseState: 1, spotClearinghouseState: 1, openOrders: 1,
    frontendOpenOrders: 1, userFills: 1, userFillsByTime: 1, portfolio: 1,
    userFunding: 1, userNonFundingLedgerUpdates: 1, historicalOrders: 1,
    userTwapSliceFills: 1, subAccounts: 1, userVaultEquities: 1,
    delegations: 1, delegatorSummary: 1, userFees: 1, referral: 1
  };
  function hlCoinValid(coin) {
    return typeof coin === 'string' && coin.length >= 1 && coin.length <= 32 &&
      (/^[A-Za-z0-9][A-Za-z0-9:_-]*$/.test(coin) || /^@\d+$/.test(coin));
  }
  /* 返回 null=合法；否则返回中文原因。body 非对象同样非法。 */
  function validateHlBody(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return '请求体不是对象';
    var type = body.type;
    if (typeof type !== 'string' || !HL_INFO_TYPES[type]) return '不支持的请求类型：' + String(type || '(空)');
    var req = (body.req && typeof body.req === 'object') ? body.req : null;
    var coin = body.coin !== undefined ? body.coin : (req ? req.coin : undefined);
    if (type === 'candleSnapshot') {
      if (!req) return 'candleSnapshot 缺少 req';
      if (!hlCoinValid(req.coin)) return '币种格式无效：' + String(req.coin || '(空)');
      if (!INTERVALS[req.interval]) return 'K线周期无效：' + String(req.interval || '(空)');
    } else if (HL_COIN_TYPES[type] && !hlCoinValid(coin)) {
      return '币种格式无效：' + String(coin || '(空)');
    } else if (coin !== undefined && !hlCoinValid(coin)) {
      return '币种格式无效：' + String(coin || '(空)');
    }
    /* v3.9 HL500 根源审计：币种池含其他交易所币，HL 对无此合约的 coin
       （candleSnapshot/l2Book/recentTrades/fundingHistory）返回 HTTP 500。
       universe 已加载（metaAndAssetCtxs 成功）时本地拦截未知 coin，不发网络、
       调用方换其他交易所补位；universe 未加载时放行（首请求靠 500 黑名单兜底）。
       现货 @序号、dex 前缀（xyz:NVDA）不拦。 */
    if (coin !== undefined && coin !== null && hlCoinValid(coin) &&
        (type === 'candleSnapshot' || HL_COIN_TYPES[type]) &&
        coin.indexOf('@') !== 0 && coin.indexOf(':') < 0 &&
        typeof canonicalByUpper === 'object' && canonicalByUpper &&
        Object.keys(canonicalByUpper).length > 50) {
      var _up = String(coin).toUpperCase();
      var _alias = (typeof ALIASES === 'object' && ALIASES && ALIASES[_up]) ? ALIASES[_up].toUpperCase() : null;
      if (!canonicalByUpper[_up] && !(_alias && canonicalByUpper[_alias])) {
        return 'Hyperliquid 无此合约：' + coin + '（本地拦截，换其他交易所补位）';
      }
    }
    if (HL_USER_TYPES[type] || body.user !== undefined) {
      if (typeof body.user !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(body.user.trim())) {
        return '用户地址无效（需 0x 开头 40 位十六进制）';
      }
    }
    var start = req && req.startTime !== undefined ? req.startTime : body.startTime;
    var end = req && req.endTime !== undefined ? req.endTime : body.endTime;
    if (start !== undefined && !(isFinite(Number(start)) && Number(start) > 0)) return 'startTime 无效';
    if (end !== undefined && !(isFinite(Number(end)) && Number(end) > 0)) return 'endTime 无效';
    if (start !== undefined && end !== undefined && !(Number(start) < Number(end))) {
      return '时间范围无效（startTime 须小于 endTime）';
    }
    if (type === 'candleSnapshot' && (start === undefined || end === undefined)) {
      return 'candleSnapshot 缺少时间范围';
    }
    return null;
  }
  function localInvalidError(reason, sourceName) {
    gateStats.localInvalid++;
    var e = makeError('LOCAL_INVALID',
      (sourceName || 'Hyperliquid') + '参数本地校验未通过（' + reason + '），未发网络请求，自动换源补位',
      sourceName || 'Hyperliquid');
    e.localInvalid = true;
    return e;
  }
  /* fetchJson 入口识别 HL /info 请求并校验（其他交易所请求不拦） */
  function hlBodyOfRequest(url, options) {
    if (!/hyperliquid(-testnet)?\.xyz\/info/.test(String(url))) return undefined;
    var raw = options && options.body;
    if (typeof raw !== 'string' || !raw) return undefined;
    try { return JSON.parse(raw); } catch (e) { return null; }
  }

  function fetchJsonRaw(url, options, timeoutMs, sourceName) {
    options = options || {};
    timeoutMs = timeoutMs || DEFAULT_TIMEOUT;
    if (typeof fetch !== 'function') {
      return Promise.reject(makeError('NO_FETCH', '当前环境不支持网络请求（fetch 不可用）', sourceName));
    }
    var controller = null, timer = null, opts = {};
    for (var k in options) opts[k] = options[k];
    if (typeof AbortController === 'function') {
      controller = new AbortController();
      opts.signal = controller.signal;
    }
    var timeoutPromise = new Promise(function (_, reject) {
      timer = setTimeout(function () {
        if (controller) { try { controller.abort(); } catch (e) { /* ignore */ } }
        reject(makeError('TIMEOUT', (sourceName || '数据源') + '请求超时，请检查网络后重试', sourceName));
      }, timeoutMs);
    });
    var fetchPromise = fetch(url, opts).then(function (res) {
      if (!res.ok) {
        return res.text().then(function (txt) {
          var hint = res.status === 451 ? '（该数据源对当前地区受限）' : '';
          var err = makeError('HTTP_' + res.status,
            (sourceName || '数据源') + '返回错误 ' + res.status + hint, sourceName, res.status);
          err.body = (txt || '').slice(0, 300);
          try { err.retryAfter = Number(res.headers && res.headers.get && res.headers.get('retry-after')) || null; } catch (e2) {}
          throw err;
        }, function () {
          throw makeError('HTTP_' + res.status, (sourceName || '数据源') + '返回错误 ' + res.status, sourceName, res.status);
        });
      }
      return res.json();
    }, function (err) {
      if (err && err.name === 'AbortError') {
        throw makeError('TIMEOUT', (sourceName || '数据源') + '请求超时，请检查网络后重试', sourceName);
      }
      throw makeError('NETWORK', (sourceName || '数据源') + '网络请求失败，请检查网络连接', sourceName);
    });
    return Promise.race([fetchPromise, timeoutPromise]).then(function (v) {
      clearTimeout(timer); return v;
    }, function (e) { clearTimeout(timer); throw e; });
  }

  /* v3.56 全局并发上限:巡检实测1分钟605 fetch,根源多模块轮询叠加无总闸。
     最多6个在途,其余排队(同请求已在闸门去重,排队不重复发);超时从真正发出起算。 */
  var GATE_MAX_CONCURRENT = 6, gateRunning = 0, gateQueue = [];
  /* v3.63 闸门拦截错误统一构造（入口拦截与排队出队重检共用）：
   * code 可识别（RATE_LIMITED/HOST_PAUSED/BLACKLISTED），带 blocked/until。 */
  function gateBlockedError(chk, sourceName, queued) {
    var mins = Math.max(1, Math.round((chk.until - Date.now()) / 60000));
    var err = makeError(
      chk.blocked === 'paused' ? (chk.reason === 'server' ? 'HOST_PAUSED' : 'RATE_LIMITED') : 'BLACKLISTED',
      (sourceName || '数据源') + (chk.blocked === 'paused'
        ? (chk.reason === 'server'
          ? '服务器连续返回错误，自动退避暂停约 ' + mins + ' 分钟后重试（期间用其他交易所/缓存补位）'
          : '已被限流，自动暂停约 ' + mins + ' 分钟后重试（期间用其他交易所/缓存补位）')
        : '该交易对/参数无效，已暂停请求约 ' + mins + ' 分钟（自动换源补位）'), sourceName,
      chk.blocked === 'paused' ? (chk.reason === 'server' ? 503 : 429) : 400);
    err.blocked = chk.blocked; err.until = chk.until;
    if (chk.reason) err.reason = chk.reason;
    if (queued) err.queuedBlocked = true; // 排队期间被暂停/黑名单，本地拒绝未发出
    return err;
  }
  /* guard（可选）：出队真正发出前重检，返回 Error 则本地拒绝不发出。
   * v3.63 排队期间主机可能已被 429 暂停或参数已被黑名单，旧版照样
   * 发出等于继续轰炸被限流主机（Issue #1 网络噪声）。 */
  function gateRun(fn, guard) {
    return new Promise(function (resolve, reject) {
      function start() {
        var blockedErr = null;
        if (guard) { try { blockedErr = guard(); } catch (e) { blockedErr = null; } }
        if (blockedErr) { reject(blockedErr); pump(); return; }
        gateRunning++;
        Promise.resolve().then(fn).then(function (v) { gateRunning--; pump(); resolve(v); },
          function (e) { gateRunning--; pump(); reject(e); }); }
      function pump() { while (gateRunning < GATE_MAX_CONCURRENT && gateQueue.length)
        gateQueue.shift()(); }
      if (gateRunning < GATE_MAX_CONCURRENT) start(); else gateQueue.push(start);
    });
  }
  function fetchJson(url, options, timeoutMs, sourceName) {
    options = options || {};
    var hlBody = hlBodyOfRequest(url, options);
    if (hlBody !== undefined) {
      var invalidReason = hlBody === null ? '请求体不是合法 JSON' : validateHlBody(hlBody);
      if (invalidReason) return Promise.reject(localInvalidError(invalidReason, sourceName));
    }
    var key = gateKey(url, options), ttl = gateTtl(url, options);
    var chk = gateCheck(key, url);
    if (chk.cached !== undefined) return Promise.resolve(chk.cached);
    if (chk.inflight) return chk.inflight;
    if (chk.blocked) return Promise.reject(gateBlockedError(chk, sourceName, false));
    var p = gateRun(function () { return fetchJsonRaw(url, options, timeoutMs, sourceName); },
      function () { /* v3.63 出队重检：排队期间被 429 暂停/黑名单则本地拒绝，不发出 */
        var re = gateCheck(key, url, Date.now(), { queuedOnly: true });
        return re.blocked ? gateBlockedError(re, sourceName, true) : null;
      }).then(function (data) {
      gateOnSuccess(key, url, data, ttl); return data;
    }, function (err) {
      /* 本地拦截错误（blocked）不是服务器新响应，不得再喂 gateOnError 延长暂停 */
      if (err && err.status && !err.blocked) gateOnError(key, url, err.status, err.retryAfter);
      throw err;
    }).then(function (v) { delete gateInflight[key]; return v; },
      function (e) { delete gateInflight[key]; throw e; });
    gateInflight[key] = p;
    return p;
  }

  function hlPost(body, timeoutMs) {
    var invalidReason = validateHlBody(body);
    if (invalidReason) return Promise.reject(localInvalidError(invalidReason, 'Hyperliquid'));
    return fetchJson(HL_INFO, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    }, timeoutMs || DEFAULT_TIMEOUT, 'Hyperliquid');
  }
  // 尝试型请求：失败返回 {ok:false,error} 不抛
  function attempt(p) {
    return p.then(function (d) { return { ok: true, data: d }; },
      function (e) { return { ok: false, error: e }; });
  }
  function mapLimit(list, limit, fn) {
    var results = new Array(list.length), next = 0;
    function worker() {
      if (next >= list.length) return Promise.resolve();
      var i = next++;
      return Promise.resolve().then(function () { return fn(list[i], i); })
        .then(function (r) { results[i] = { ok: true, value: r }; })
        .catch(function (e) { results[i] = { ok: false, error: e }; })
        .then(worker);
    }
    var workers = [];
    for (var k = 0; k < Math.min(limit, list.length); k++) workers.push(worker());
    return Promise.all(workers).then(function () { return results; });
  }

  /* localStorage 安全封装（OI 本地累积序列用） */
  var memoryStore = {};
  var storage = {
    get: function (key) {
      try {
        var v = global.localStorage && global.localStorage.getItem(key);
        return v == null ? (key in memoryStore ? memoryStore[key] : null) : v;
      } catch (e) { return key in memoryStore ? memoryStore[key] : null; }
    },
    set: function (key, value) {
      memoryStore[key] = value;
      try { if (global.localStorage) global.localStorage.setItem(key, value); } catch (e) { /* 内存降级 */ }
    },
    remove: function (key) {
      delete memoryStore[key];
      try { if (global.localStorage) global.localStorage.removeItem(key); } catch (e) {}
    }
  };

  /* ---------------- 币种规范化 ----------------
   * Hyperliquid 币名大小写敏感（如 kPEPE）；用 universe 做大小写不敏感映射到规范名。
   * 兼容 BTC / BTCUSDT / BTC-USDT / BTC-PERP / PEPE(->kPEPE) 等写法。 */
  var canonicalByUpper = {}; // 'KPEPE' -> 'kPEPE'
  function rawSymbol(symbol) {
    var s = String(symbol || '').trim();
    s = s.split(/[-/_]/)[0];
    var up = s.toUpperCase().replace(/(USDT|USDC|PERP)$/, '');
    return up;
  }
  function canonicalSymbol(symbol) {
    var up = rawSymbol(symbol);
    if (!up) return '';
    if (ALIASES[up] && canonicalByUpper[up] === undefined && canonicalByUpper[ALIASES[up].toUpperCase()]) {
      return canonicalByUpper[ALIASES[up].toUpperCase()];
    }
    if (canonicalByUpper[up]) return canonicalByUpper[up];
    if (ALIASES[up]) return ALIASES[up];
    return up;
  }
  /* v3.6 k 前缀判定规则（修 KAVA 类误剥）：
   * 只有真正的千倍币才剥 k，满足任一：
   *   ① 剥掉 K 后的币名在已知千倍名单 MEME_1000 内（kPEPE/KPEPE/kSHIB…）；
   *   ② 输入带小写 k 前缀且其后全大写（HL 规范名形态，如 kXYZ），
   *      正常币名全大写（KAVA/KAS）或全小写输入（kava）都不触发。
   * 其余 K 开头正常币（KAVA/KAS/KILT…）一律不剥。 */
  function isThousandKCoin(symbol) {
    var rawPart = String(symbol || '').trim().split(/[-/_]/)[0];
    var up = rawSymbol(symbol);
    if (!up || up[0] !== 'K' || up.length < 3) return false;
    if (MEME_1000[up.slice(1)]) return true;
    return /^k[A-Z]{2,}$/.test(rawPart.replace(/(USDT|USDC|PERP)$/i, ''));
  }
  function binancePair(symbol) {
    var up = rawSymbol(symbol);
    if (!up) return '';
    if (isThousandKCoin(symbol)) return '1000' + up.slice(1) + 'USDT'; // kPEPE -> 1000PEPEUSDT
    return up + 'USDT'; // KAVA -> KAVAUSDT，PEPE -> PEPEUSDT，1000PEPE -> 1000PEPEUSDT
  }
  /* Binance 现货无 1000 前缀对（现货是 PEPEUSDT，1000PEPEUSDT 仅合约） */
  function binanceSpotPair(symbol) {
    var up = rawSymbol(symbol);
    if (!up) return '';
    if (isThousandKCoin(symbol)) return up.slice(1) + 'USDT';
    var m = up.match(/^1000([A-Z]+)$/);
    if (m && MEME_1000[m[1]]) return m[1] + 'USDT';
    return up + 'USDT';
  }

  /* ---------------- 全币种行情（metaAndAssetCtxs，缓存+去重+旧缓存降级） ---------------- */

  var tickersCache = { at: 0, rows: null, bySymbol: null, inflight: null };

  function parseAssetCtx(ctx) {
    if (!ctx) return null;
    var markPx = num(ctx.markPx), midPx = num(ctx.midPx);
    var price = midPx !== null ? midPx : markPx;
    var prevDayPx = num(ctx.prevDayPx);
    var funding = num(ctx.funding);
    var openInterest = num(ctx.openInterest);
    return {
      price: price, prevDayPx: prevDayPx,
      change24hPct: (price !== null && prevDayPx) ? (price - prevDayPx) / prevDayPx * 100 : null,
      volume24hUsd: num(ctx.dayNtlVlm), volume24hBase: num(ctx.dayBaseVlm),
      funding: funding,
      fundingPctHourly: funding !== null ? funding * 100 : null,
      fundingPct8h: funding !== null ? funding * 8 * 100 : null,
      fundingAnnualizedPct: funding !== null ? funding * 24 * 365 * 100 : null,
      openInterest: openInterest,
      openInterestUsd: (openInterest !== null && price !== null) ? openInterest * price : null,
      markPx: markPx, oraclePx: num(ctx.oraclePx), midPx: midPx,
      premium: num(ctx.premium),
      premiumPct: num(ctx.premium) !== null ? num(ctx.premium) * 100 : null
    };
  }

  function loadTickers(force) {
    var now = Date.now();
    if (!force && tickersCache.rows && now - tickersCache.at < TICKERS_CACHE_MS) {
      return Promise.resolve(tickersCache);
    }
    if (tickersCache.inflight) return tickersCache.inflight;
    var p = fetchWithFailover('hyperliquid', '/info', null, function (url) {
      return fetchJson(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'metaAndAssetCtxs' }) }, DEFAULT_TIMEOUT, 'Hyperliquid');
    }, 'Hyperliquid').then(function (data) {
      if (!Array.isArray(data) || !data[0] || !Array.isArray(data[0].universe) || !Array.isArray(data[1])) {
        throw makeError('BAD_RESPONSE', 'Hyperliquid 行情数据格式异常', 'Hyperliquid');
      }
      var universe = data[0].universe, ctxs = data[1], rows = [], bySymbol = {};
      var updatedAt = Date.now();
      for (var i = 0; i < universe.length; i++) {
        var u = universe[i];
        if (!u || !u.name) continue;
        canonicalByUpper[u.name.toUpperCase()] = u.name;
        var parsed = parseAssetCtx(ctxs[i]);
        if (!parsed) continue;
        parsed.symbol = u.name;
        parsed.maxLeverage = num(u.maxLeverage);
        parsed.szDecimals = num(u.szDecimals);
        parsed.isDelisted = !!u.isDelisted;
        parsed.source = 'Hyperliquid';
        parsed.updatedAt = updatedAt;
        rows.push(parsed);
        bySymbol[u.name] = parsed;
      }
      if (!rows.length) throw makeError('NO_DATA', '未获取到任何币种行情', 'Hyperliquid');
      tickersCache.rows = rows; tickersCache.bySymbol = bySymbol; tickersCache.at = updatedAt;
      recordOiSnapshots(rows);
      return tickersCache;
    }).catch(function (e) {
      if (tickersCache.rows) { tickersCache.staleError = e; return tickersCache; } // 旧缓存降级
      throw e;
    }).then(function (v) { tickersCache.inflight = null; return v; },
      function (e) { tickersCache.inflight = null; throw e; });
    tickersCache.inflight = p;
    return p;
  }

  /**
   * getTickers(opts?) -> [{symbol,price,change24hPct,volume24hUsd,funding,
   *   fundingPctHourly,fundingPct8h,fundingAnnualizedPct,openInterest,openInterestUsd,
   *   markPx,oraclePx,midPx,premium,premiumPct,maxLeverage,isDelisted,source,updatedAt}]
   * Hyperliquid 全部永续合约（实测 235 个，含已下架标记 isDelisted）。
   * opts: {force, includeDelisted=true, sortBy:'volume24hUsd'|'change24hPct'|'openInterestUsd'}
   * 数组附 .source/.updatedAt/.total；失败返回空数组附 .error='暂不可用'。
   */


  /* ── 数据源自愈：多端点备用、健康检查、自动切换、修复日志 ──
     无法保证任何网址永久不失效（交易所关停/改接口/地区限制非 App 能控制）；
     自愈目标是单点失效自动绕过、明确提示。 */
  var ENDPOINTS = {
    hyperliquid: ['https://api.hyperliquid.xyz'],
    binance: ['https://data-api.binance.vision', 'https://api.binance.com',
      'https://api1.binance.com', 'https://api2.binance.com',
      'https://api3.binance.com', 'https://api4.binance.com'],
    okx: ['https://www.okx.com', 'https://my.okx.com'],
    bybit: ['https://api.bybit.com', 'https://api.bytick.com']
  };
  var sourceHealth = {}, repairLog = [];
  function logRepair(msg) {
    repairLog.unshift({ at: Date.now(), msg: msg });
    if (repairLog.length > 50) repairLog.length = 50;
  }
  function healthOf(key) {
    if (!sourceHealth[key]) sourceHealth[key] = {
      key: key, endpoints: (ENDPOINTS[key] || []).slice(), active: 0,
      status: '未知', latencyMs: null, okCount: 0, failCount: 0, lastOkAt: null, lastError: null };
    return sourceHealth[key];
  }
  /* ── v3.9 连接失败源自动降权 ──
     已有机制：fetchWithFailover 端点顺序（active 优先）+ K线多源竞速错峰。
     缺口：失败源每次仍排最前/错峰最早（真机 fapi 连接失败、OKX/Bybit
     连接失败反复出现）。补：失败记降权窗口（15s 起指数、封顶 2 分钟），
     窗口内排序靠后（竞速错峰更晚、胜出者出现即不发请求），不彻底跳过
     以便其他源全挂时仍可补位；成功立即清降权。参数类错误（400/黑名单/
     本地校验）是币种问题不降权该源。 */
  var sourcePenalty = {}; // name -> {fails, until, lastAt}
  function recordSourceResult(name, ok, err, now) {
    if (!name) return null;
    now = now || Date.now();
    if (ok) { delete sourcePenalty[name]; return null; }
    if (err && (err.code === 'LOCAL_INVALID' || err.code === 'BLACKLISTED' ||
        err.status === 400 || err.status === 404 || err.status === 422)) return sourcePenalty[name] || null;
    var p = sourcePenalty[name] || { fails: 0, until: 0, lastAt: 0 };
    if (now - p.lastAt > 300000) p.fails = 0;
    p.fails++; p.lastAt = now;
    p.until = now + Math.min(120000, 15000 * Math.pow(2, p.fails - 1));
    sourcePenalty[name] = p;
    return p;
  }
  function sourceDemotedUntil(name, now) {
    var p = sourcePenalty[name];
    return (p && p.until > (now || Date.now())) ? p.until : 0;
  }
  /* ── v3.11 源级熔断（circuit breaker）──
     真机 v3.11：OKX 双域名连接失败各 49 次占主体。根源：OKX 在 Chen
     网络不可达，但行情池每轮轮询合约+现货各试 www→my 双域名，
     失败不记时间、下轮照刷。降权只改排序、不停请求，治不了整源不可达。
     熔断按源组（okx/bybit/binance/hyperliquid，双域名同组）计数：
     连续 3 次源级失败（网络/超时/5xx/403/451；400 参数错、限流暂停、
     本地校验不算）→ 打开熔断长暂停 3→5→10→15 分钟递增，期间零网络
     请求、本地直接拒绝（不进 Bug 总结），其他交易所补位；暂停到期只放
     一个探针请求（单端点、合约现货不双刷），成功闭合清零，失败重开
     更长暂停。健康分 0-100 供面板标注「不可用已降级」。 */
  var CIRCUIT_THRESHOLD = 3;
  var CIRCUIT_OPEN_MS = [180000, 300000, 600000, 900000];
  var sourceCircuit = {}; // key -> {fails,opens,state,openUntil,probing,lastFailAt,lastOkAt,totalOk,totalFail}
  function circuitOf(key) {
    if (!sourceCircuit[key]) sourceCircuit[key] = { key: key, fails: 0, opens: 0,
      state: 'closed', openUntil: 0, probing: false,
      lastFailAt: null, lastOkAt: null, totalOk: 0, totalFail: 0 };
    return sourceCircuit[key];
  }
  function circuitCountsAsFail(err) {
    if (!err) return true;
    if (err.code === 'LOCAL_INVALID' || err.code === 'BLACKLISTED' ||
        err.code === 'RATE_LIMITED' || err.code === 'HOST_PAUSED' ||
        err.code === 'SOURCE_CIRCUIT_OPEN') return false;
    if (err.status === 400 || err.status === 404 || err.status === 422 ||
        err.status === 429 || err.status === 418) return false;
    return true;
  }
  /* 返回 {allow, probe, until, state}；probe=true 时已占探针位，调用方只试单端点 */
  function circuitAllow(key, now) {
    now = now || Date.now();
    var c = circuitOf(key);
    if (c.probing) return { allow: false, probe: false, state: 'half-open', until: c.openUntil };
    if (c.state !== 'open') return { allow: true, probe: false, state: c.state, until: 0 };
    if (now < c.openUntil) return { allow: false, probe: false, state: 'open', until: c.openUntil };
    c.probing = true; c.state = 'half-open';
    return { allow: true, probe: true, state: 'half-open', until: c.openUntil };
  }
  function circuitIsOpen(key, now) {
    var c = sourceCircuit[key];
    return !!(c && c.state === 'open' && c.openUntil > (now || Date.now()));
  }
  function recordCircuitResult(key, ok, err, now) {
    now = now || Date.now();
    var c = circuitOf(key);
    if (ok) {
      c.fails = 0; c.opens = 0; c.state = 'closed'; c.openUntil = 0;
      c.probing = false; c.lastOkAt = now; c.totalOk++;
      return c;
    }
    if (!circuitCountsAsFail(err)) { c.probing = false; return c; }
    c.totalFail++; c.lastFailAt = now;
    if (c.state === 'half-open' || c.probing) {
      c.probing = false; c.opens++;
      c.state = 'open';
      c.openUntil = now + CIRCUIT_OPEN_MS[Math.min(c.opens - 1, CIRCUIT_OPEN_MS.length - 1)];
      c.fails = CIRCUIT_THRESHOLD;
      logRepair(key + ' 探针仍失败，熔断重开暂停约 ' +
        Math.round((c.openUntil - now) / 60000) + ' 分钟，其他交易所补位');
      return c;
    }
    c.fails++;
    if (c.fails >= CIRCUIT_THRESHOLD && c.state !== 'open') {
      c.opens = 1; c.state = 'open';
      c.openUntil = now + CIRCUIT_OPEN_MS[0];
      logRepair(key + ' 连续失败 ' + c.fails + ' 次，熔断暂停约 ' +
        Math.round(CIRCUIT_OPEN_MS[0] / 60000) + ' 分钟（期间不发请求、其他交易所补位，到期单探针恢复）');
    }
    return c;
  }
  function circuitHealthScore(key, now) {
    var c = sourceCircuit[key];
    if (!c || (!c.totalOk && !c.totalFail)) return null;
    if (circuitIsOpen(key, now)) return 0;
    var total = c.totalOk + c.totalFail;
    var score = Math.round(100 * c.totalOk / total) - c.fails * 15;
    return Math.max(0, Math.min(100, score));
  }
  function circuitSnapshot(key, now) {
    now = now || Date.now();
    var c = circuitOf(key);
    var open = circuitIsOpen(key, now);
    return { key: key, state: open ? 'open' : c.state, open: open,
      openUntil: open ? c.openUntil : null,
      retryInMs: open ? c.openUntil - now : 0,
      fails: c.fails, opens: c.opens, probing: !!c.probing,
      lastFailAt: c.lastFailAt, lastOkAt: c.lastOkAt,
      totalOk: c.totalOk, totalFail: c.totalFail,
      score: circuitHealthScore(key, now) };
  }
  /* 稳定排序：未降权在前、降权在后，组内保持原顺序 */
  function orderByPenalty(list, nameOf, now) {
    now = now || Date.now();
    return list.map(function (item, i) {
      return { item: item, i: i, demoted: sourceDemotedUntil(nameOf(item), now) ? 1 : 0 };
    }).sort(function (a, b) { return (a.demoted - b.demoted) || (a.i - b.i); })
      .map(function (x) { return x.item; });
  }
  /* 通用故障转移：依次试端点，成功记健康/延迟，失败记日志并切换；全挂抛错。
   * v3.6：400（参数/交易对无效，换端点同样无效）、451（地区限制）、
   * 429/418（限流，串行试全部端点等于继续轰炸）直接失败，不再串行试
   * 剩余端点；闸门暂停/黑名单（RATE_LIMITED/BLACKLISTED）同理。
   * 原始状态码保留在抛出的错误对象 status 字段与修复日志中；
   * 全端点失败时 ALL_ENDPOINTS_DOWN 也带最后一次的 status/lastError。 */
  function failoverStopReason(e) {
    if (!e) return null;
    if (e.code === 'LOCAL_INVALID' || e.localInvalid) return '参数本地校验未通过，不发网络、不试其他端点';
    if (e.code === 'HOST_PAUSED') return '主机服务器错误退避暂停，不串行试其他端点';
    if (e.code === 'RATE_LIMITED' || e.blocked === 'paused') return '限流暂停，不串行试其他端点';
    if (e.code === 'BLACKLISTED' || e.blocked === 'blacklist') return '参数无效黑名单，不串行试其他端点';
    if (e.status === 400 || e.status === 404 || e.status === 422) return '参数/交易对无效（HTTP ' + e.status + '），换端点同样无效';
    if (e.status === 451) return '地区限制（HTTP 451），不串行试其他端点';
    if (e.status === 429 || e.status === 418) return '已被限流（HTTP ' + e.status + '），尊重限流不串行轰炸';
    return null;
  }
  function fetchWithFailover(key, path, options, fetchFn, label) {
    var h = healthOf(key), eps = h.endpoints;
    /* v3.11 熔断打开期间零网络：本地拒绝（不走 fetch、不进 Bug 总结），
       调用方用其他交易所/缓存补位；到期只放一个探针且只试单端点。 */
    var gate0 = circuitAllow(key);
    if (!gate0.allow) {
      h.status = '不可用已降级（熔断）';
      var mins0 = Math.max(1, Math.round((gate0.until - Date.now()) / 60000));
      var circErr = makeError('SOURCE_CIRCUIT_OPEN',
        label + ' 当前网络不可达，已熔断降级，约 ' + mins0 +
        ' 分钟后自动探针恢复（期间用其他交易所补位）', label);
      circErr.blocked = 'circuit'; circErr.until = gate0.until;
      return Promise.reject(circErr);
    }
    var isProbe = !!gate0.probe;
    var order = orderByPenalty(
      eps.map(function (_, i) { return (h.active + i) % eps.length; }),
      function (idx) { return key + '|' + eps[idx]; });
    if (isProbe) order = order.slice(0, 1); // 探针只试一个端点，双域名不双刷
    var lastErr = null;
    var attempt = function (idx) {
      if (idx >= order.length) {
        h.status = '不可用';
        logRepair(label + ' 全部端点失败' +
          (lastErr && lastErr.status ? '（最后状态 HTTP ' + lastErr.status + '）' : '') +
          '，已用其他交易所/缓存补位');
        var downErr = makeError('ALL_ENDPOINTS_DOWN',
          label + ' 全部端点不可用' + (lastErr ? '：' + lastErr.message : ''), label,
          lastErr && lastErr.status !== undefined ? lastErr.status : undefined);
        downErr.lastError = lastErr;
        recordCircuitResult(key, false, lastErr); // 一次调用只计一次源级失败
        return Promise.reject(downErr);
      }
      var ep = eps[order[idx]], t0 = Date.now();
      return fetchFn(ep + path, options).then(function (data) {
        recordSourceResult(key + '|' + ep, true);
        recordCircuitResult(key, true);
        h.latencyMs = Date.now() - t0; h.okCount++; h.lastOkAt = Date.now();
        if (order[idx] !== h.active || idx > 0) {
          logRepair(label + ' 已自动切换到备用端点 ' + ep.replace('https://', ''));
        }
        h.active = order[idx];
        h.status = order[idx] === 0 ? '正常' : '已切换备用';
        return data;
      }).catch(function (e) {
        recordSourceResult(key + '|' + ep, false, e);
        h.failCount++; lastErr = e;
        h.lastError = (e && e.message) || String(e);
        h.lastStatus = e && e.status !== undefined ? e.status : null;
        var stop = failoverStopReason(e);
        if (stop) {
          recordCircuitResult(key, false, e); // 451/403 计源级失败，400/限流不计
          logRepair(label + ' 端点 ' + ep.replace('https://', '') + ' 失败（' +
            h.lastError.slice(0, 60) + '）；' + stop + '，直接失败换其他交易所/缓存补位');
          if (e && typeof e === 'object') { e.failoverStopped = true; e.endpoint = ep; }
          throw e; // 保留原始错误与 status，不包装丢失
        }
        logRepair(label + ' 端点 ' + ep.replace('https://', '') + ' 失败（' +
          h.lastError.slice(0, 60) + '），尝试下一个');
        return attempt(idx + 1);
      });
    };
    return attempt(0);
  }
  function poolFetch(key, path, label) {
    return fetchWithFailover(key, path, { method: 'GET' }, function (url, opts) {
      return fetchJson(url, opts, 8000, label);
    }, label);
  }
  function getSourceHealth() {
    return { sources: Object.keys(ENDPOINTS).map(function (k) {
        var h = healthOf(k), circ = circuitSnapshot(k);
        return { key: k,
          status: circ.open ? '不可用已降级（熔断）' : h.status, latencyMs: h.latencyMs,
          activeEndpoint: h.endpoints[h.active], endpointCount: h.endpoints.length,
          okCount: h.okCount, failCount: h.failCount, lastOkAt: h.lastOkAt,
          lastError: h.lastError, lastStatus: h.lastStatus != null ? h.lastStatus : null,
          circuit: circ, healthScore: circ.score }; }),
      sourcePenalties: Object.keys(sourcePenalty).map(function (k) {
        var p = sourcePenalty[k];
        return { name: k, fails: p.fails, demotedUntil: p.until > Date.now() ? p.until : null };
      }),
      repairLog: repairLog.slice() };
  }
  function resetPoolCaches() {
    bnTickersCache = { at: 0, rows: null, inflight: null };
    poolCache = {}; tickersCache.at = 0;
    sourceCircuit = {}; // 手动一键修复：清熔断立即全源探针
    logRepair('手动触发自动修复：全源重新检测（熔断已清）');
  }

  /* Binance 现货全市场 24h（官方公开镜像）：扩充币种池到数百个 USDT 交易对 */
  var bnTickersCache = { at: 0, rows: null, inflight: null };
  function parseBinance24hr(data) {
    if (!Array.isArray(data)) return [];
    var rows = [], seen = {};
    data.forEach(function (r) {
      var pair = String((r && r.symbol) || '');
      if (!/USDT$/.test(pair)) return;
      var base = pair.slice(0, -4);
      if (!base || seen[base] || /(UP|DOWN|BULL|BEAR)$/.test(base)) return;
      var price = num(r.lastPrice);
      if (price === null || price <= 0) return;
      seen[base] = 1;
      rows.push({ symbol: base, price: price, prevDayPx: num(r.prevClosePrice),
        change24hPct: num(r.priceChangePercent), volume24hUsd: num(r.quoteVolume),
        volume24hBase: num(r.volume), high24h: num(r.highPrice), low24h: num(r.lowPrice),
        funding: null, fundingPct8h: null, openInterestUsd: null, premiumPct: null,
        maxLeverage: null, isDelisted: false, source: 'Binance现货', updatedAt: Date.now() });
    });
    return rows;
  }
  function loadBinanceTickers() {
    var now = Date.now();
    if (bnTickersCache.rows && now - bnTickersCache.at < 60000)
      return Promise.resolve(bnTickersCache.rows);
    if (bnTickersCache.inflight) return bnTickersCache.inflight;
    bnTickersCache.inflight = poolFetch('binance', '/api/v3/ticker/24hr', 'Binance').then(function (data) {
      var rows = parseBinance24hr(data);
      if (rows.length) { bnTickersCache.rows = rows; bnTickersCache.at = Date.now(); }
      bnTickersCache.inflight = null;
      return bnTickersCache.rows || [];
    }).catch(function () {
      bnTickersCache.inflight = null;
      return bnTickersCache.rows || []; /* 失败只降级为 HL 池，不拖垮行情 */
    });
    return bnTickersCache.inflight;
  }


  /* OKX / Bybit 公开行情：与 HL + Binance 聚合，去重合并，失败自动降级 */
  function parseOkxTickers(data, instType) {
    var list = data && Array.isArray(data.data) ? data.data : [];
    var rows = [], seen = {};
    list.forEach(function (r) {
      var inst = String((r && r.instId) || '');
      var base = instType === 'SWAP' ? inst.replace(/-USDT-SWAP$/, '')
        : inst.replace(/-USDT$/, '');
      if (!base || base === inst || seen[base]) return;
      var price = num(r.last), open = num(r.open24h);
      if (price === null || price <= 0) return;
      seen[base] = 1;
      rows.push({ symbol: base, price: price, prevDayPx: open,
        change24hPct: open ? (price - open) / open * 100 : null,
        volume24hUsd: num(r.volCcy24h) !== null && price ? num(r.volCcy24h) * price : null,
        high24h: num(r.high24h), low24h: num(r.low24h),
        funding: null, fundingPct8h: null, openInterestUsd: null, premiumPct: null,
        maxLeverage: null, isDelisted: false,
        source: 'OKX' + (instType === 'SWAP' ? '合约' : '现货'), updatedAt: Date.now() });
    });
    return rows;
  }
  function parseBybitTickers(data, category) {
    var list = data && data.result && Array.isArray(data.result.list) ? data.result.list : [];
    var rows = [], seen = {};
    list.forEach(function (r) {
      var pair = String((r && r.symbol) || '');
      if (!/USDT$/.test(pair)) return;
      var base = pair.slice(0, -4);
      if (!base || seen[base]) return;
      var price = num(r.lastPrice);
      if (price === null || price <= 0) return;
      seen[base] = 1;
      rows.push({ symbol: base, price: price, prevDayPx: num(r.prevPrice24h),
        change24hPct: num(r.price24hPcnt) !== null ? num(r.price24hPcnt) * 100 : null,
        volume24hUsd: num(r.turnover24h), high24h: num(r.highPrice24h),
        low24h: num(r.lowPrice24h),
        funding: num(r.fundingRate),
        fundingPct8h: num(r.fundingRate) !== null ? num(r.fundingRate) * 100 : null,
        openInterestUsd: num(r.openInterestValue), premiumPct: null,
        maxLeverage: null, isDelisted: false,
        source: 'Bybit' + (category === 'linear' ? '合约' : '现货'), updatedAt: Date.now() });
    });
    return rows;
  }
  var poolCache = {};
  function loadPoolSource(key, url, parser, label, sourceKey, path) {
    var c = poolCache[key] || (poolCache[key] = { at: 0, rows: null, inflight: null, ok: null,
      failCount: 0, nextRetryAt: 0 });
    if (c.rows && Date.now() - c.at < 60000) return Promise.resolve(c);
    if (c.inflight) return c.inflight;
    /* v3.11 失败退避：旧版失败不记时间，每轮轮询照刷（OKX 双域名×合约现货
       =每轮 4 请求）。失败后至少隔 60s 再试；源熔断打开时等到熔断到期
       探针，不提前刷。期间返回旧缓存（可能为空）由其他交易所补位。 */
    if (c.ok === false && Date.now() < (c.nextRetryAt || 0)) return Promise.resolve(c);
    if (sourceKey && circuitIsOpen(sourceKey)) {
      c.ok = false; c.nextRetryAt = circuitOf(sourceKey).openUntil;
      return Promise.resolve(c);
    }
    c.inflight = (sourceKey ? poolFetch(sourceKey, path, label)
      : fetchJson(url, { method: 'GET' }, 15000, label)).then(function (data) {
      var rows = parser(data);
      if (rows.length) { c.rows = rows; c.at = Date.now(); c.ok = true; c.failCount = 0; c.nextRetryAt = 0; }
      else { c.ok = false; c.failCount = (c.failCount || 0) + 1;
        c.nextRetryAt = Date.now() + Math.min(300000, 60000 * Math.pow(2, c.failCount - 1)); }
      c.inflight = null; return c;
    }).catch(function () {
      c.ok = false; c.failCount = (c.failCount || 0) + 1; c.inflight = null;
      var circUntil = sourceKey && circuitIsOpen(sourceKey) ? circuitOf(sourceKey).openUntil : 0;
      c.nextRetryAt = Math.max(circUntil,
        Date.now() + Math.min(300000, 60000 * Math.pow(2, c.failCount - 1)));
      return c;
    });
    return c.inflight;
  }
  function loadExtraPools() {
    return Promise.all([
      loadPoolSource('okxSwap', 'https://www.okx.com/api/v5/market/tickers?instType=SWAP',
        function (d) { return parseOkxTickers(d, 'SWAP'); }, 'OKX', 'okx', '/api/v5/market/tickers?instType=SWAP'),
      loadPoolSource('bybitLinear', 'https://api.bybit.com/v5/market/tickers?category=linear',
        function (d) { return parseBybitTickers(d, 'linear'); }, 'Bybit', 'bybit', '/v5/market/tickers?category=linear'),
      loadPoolSource('okxSpot', 'https://www.okx.com/api/v5/market/tickers?instType=SPOT',
        function (d) { return parseOkxTickers(d, 'SPOT'); }, 'OKX', 'okx', '/api/v5/market/tickers?instType=SPOT'),
      loadPoolSource('bybitSpot', 'https://api.bybit.com/v5/market/tickers?category=spot',
        function (d) { return parseBybitTickers(d, 'spot'); }, 'Bybit', 'bybit', '/v5/market/tickers?category=spot')
    ]);
  }
  /* 多源去重合并：主源优先，副源补缺；返回 {rows, sources:[{name,count,ok}]} */
  function mergePools(primary, extras) {
    var seen = {}, rows = primary.slice(), sources = [];
    primary.forEach(function (r) { seen[String(r.symbol).toUpperCase()] = 1; });
    extras.forEach(function (ex) {
      var added = 0;
      (ex.rows || []).forEach(function (r) {
        var k = String(r.symbol).toUpperCase();
        if (!seen[k]) { seen[k] = 1; rows.push(r); added++; }
      });
      sources.push({ name: ex.name, count: (ex.rows || []).length, added: added, ok: !!ex.ok });
    });
    return { rows: rows, sources: sources };
  }

  function getTickers(opts) {
    opts = opts || {};
    return loadTickers(!!opts.force).then(function (c) {
      var rows = c.rows.slice();
      // v3：WS allMids 新鲜价覆盖 price（标注 live/liveAt），其余字段仍为 REST 真实值
      var _ws = wsClient();
      if (_ws && opts.live !== false) {
        rows = rows.map(function (r) {
          var lp = _ws.getLivePrice(r.symbol, 15000);
          if (!lp || lp.source !== 'hyperliquid') return r;
          var copy = {};
          for (var k in r) copy[k] = r[k];
          copy.restPrice = r.price;
          copy.price = lp.price;
          copy.midPx = lp.price;
          copy.live = true;
          copy.liveAt = lp.at;
          copy.liveAgeMs = lp.ageMs;
          if (copy.prevDayPx) copy.change24hPct = (lp.price - copy.prevDayPx) / copy.prevDayPx * 100;
          if (copy.openInterest !== null) copy.openInterestUsd = copy.openInterest * lp.price;
          return copy;
        });
      }
      if (opts.includeDelisted === false) rows = rows.filter(function (r) { return !r.isDelisted; });
      var finish = function (all, srcLabel) {
        var key = opts.sortBy || 'volume24hUsd';
        all.sort(function (a, b) { return (num(b[key]) || 0) - (num(a[key]) || 0); });
        if (!finish._savedAt || Date.now() - finish._savedAt > 120000) { finish._savedAt = Date.now();
          try { storage.set('chainradar.tickerCache.v1', JSON.stringify({
            at: Date.now(), rows: all.slice(0, 400) /* v3.51 行情缓存瘦身 */ })); } catch (e) {} }
        return tagArray(all, srcLabel, {
          total: all.length, updatedAt: c.at,
          stale: !!(c.staleError && Date.now() - c.at >= TICKERS_CACHE_MS)
        });
      };
      if (opts.binancePool === false) return finish(rows, 'Hyperliquid');
      return Promise.all([loadBinanceTickers(), loadExtraPools()]).then(function (res) {
        var bn = res[0], pools = res[1];
        var merged = mergePools(rows, [
          { name: 'Binance现货', rows: bn, ok: bn.length > 0 },
          { name: 'OKX合约', rows: pools[0].rows, ok: pools[0].ok },
          { name: 'Bybit合约', rows: pools[1].rows, ok: pools[1].ok },
          { name: 'OKX现货', rows: pools[2].rows, ok: pools[2].ok },
          { name: 'Bybit现货', rows: pools[3].rows, ok: pools[3].ok }
        ]);
        var out = finish(merged.rows, 'Hyperliquid + Binance + OKX + Bybit');
        out.poolSources = [{ name: 'Hyperliquid合约', count: rows.length, ok: true }]
          .concat(merged.sources);
        return out;
      });
    }).catch(function (e) {
      try {
        var cached = JSON.parse(storage.get('chainradar.tickerCache.v1') || 'null');
        if (cached && cached.rows && cached.rows.length) {
          var mins = Math.max(1, Math.round((Date.now() - cached.at) / 60000));
          logRepair('全源失败，显示本地缓存行情（已过期 ' + mins + ' 分钟）');
          return tagArray(cached.rows, '本地缓存', {
            total: cached.rows.length, staleMinutes: mins,
            poolSources: [{ name: '本地缓存', count: cached.rows.length, ok: false }] });
        }
      } catch (e2) {}
      return emptyUnavailable('Hyperliquid', e.message || '行情暂不可用');
    });
  }

  function tickerOf(symbol) {
    return loadTickers(false).then(function (c) {
      var sym = canonicalSymbol(symbol);
      return c.bySymbol[sym] || null;
    });
  }

  /* ---------------- 搜索币种（不限币种） ---------------- */

  /**
   * searchSymbols(q, opts?) -> [{symbol,price,change24hPct,volume24hUsd,
   *   openInterestUsd,maxLeverage,isDelisted,available,market,binanceSymbol,source,updatedAt}]
   * 覆盖 Hyperliquid 全部合约 + 主流币（无 HL 合约的 available:false，标注来源）。
   * q 为空返回成交额前 opts.limit（默认 50）个。排序：精确>前缀>包含，同级按成交额。
   */
  function searchSymbols(q, opts) {
    opts = opts || {};
    var limit = clampInt(opts.limit, 50, 1, 500);
    var query = String(q || '').trim().toUpperCase().replace(/(USDT|USDC)$/, '');
    return loadTickers(false).then(function (c) {
      var seen = {}, scored = [];
      function push(row, score) {
        if (seen[row.symbol]) return;
        seen[row.symbol] = true;
        scored.push({ row: row, score: score });
      }
      c.rows.forEach(function (r) {
        var up = r.symbol.toUpperCase();
        var aliasUp = null;
        for (var a in ALIASES) if (ALIASES[a] === r.symbol) aliasUp = a;
        var score = -1;
        if (!query) score = 1;
        else if (up === query || aliasUp === query) score = 100;
        else if (up.indexOf(query) === 0 || (aliasUp && aliasUp.indexOf(query) === 0)) score = 80;
        else if (up.indexOf(query) !== -1) score = 50;
        if (score < 0) return;
        if (r.isDelisted) score -= 30;
        push({
          symbol: r.symbol, displaySymbol: aliasUp || r.symbol,
          price: r.price, change24hPct: r.change24hPct, volume24hUsd: r.volume24hUsd,
          openInterestUsd: r.openInterestUsd, maxLeverage: r.maxLeverage,
          isDelisted: r.isDelisted, available: !r.isDelisted, market: 'Hyperliquid永续',
          binanceSymbol: binancePair(r.symbol), source: 'Hyperliquid', updatedAt: c.at
        }, score);
      });
      MAJORS.forEach(function (m) {
        if (seen[m] || seen[ALIASES[m]]) return;
        var score = -1;
        if (!query) score = 0;
        else if (m === query) score = 90;
        else if (m.indexOf(query) === 0) score = 70;
        else if (m.indexOf(query) !== -1) score = 40;
        if (score < 0) return;
        push({
          symbol: m, displaySymbol: m, price: null, change24hPct: null, volume24hUsd: null,
          openInterestUsd: null, maxLeverage: null, isDelisted: false, available: false,
          market: '主流币（Hyperliquid无此合约，可查Binance现货）',
          binanceSymbol: m + 'USDT', source: '主流币清单', updatedAt: c.at
        }, score);
      });
      scored.sort(function (a, b) {
        if (b.score !== a.score) return b.score - a.score;
        return (num(b.row.volume24hUsd) || 0) - (num(a.row.volume24hUsd) || 0);
      });
      var out = scored.slice(0, limit).map(function (s) { return s.row; });
      return tagArray(out, 'Hyperliquid', { total: scored.length, query: query, updatedAt: c.at });
    }).catch(function (e) {
      // 行情拉不到时至少返回主流币清单匹配（标注暂不可用行情）
      var out = MAJORS.filter(function (m) { return !query || m.indexOf(query) !== -1; })
        .slice(0, limit).map(function (m) {
          return {
            symbol: m, displaySymbol: m, price: null, change24hPct: null, volume24hUsd: null,
            available: false, market: '主流币（行情暂不可用）', binanceSymbol: m + 'USDT',
            source: '主流币清单', updatedAt: Date.now()
          };
        });
      return tagArray(out, '主流币清单', { error: '暂不可用', message: e.message || '行情暂不可用' });
    });
  }

  /* ---------------- K 线（分页拉满） ----------------
   * Hyperliquid candleSnapshot 单次上限 5000 根（实测）；limit 更大时按时间窗
   * 向前分页（并发 3），去重合并。limit 上限 20000。HL 无数据时尝试 Binance 现货
   * K线（单次 1000 根分页），并在 .source 标注。结果缓存 15 秒。 */
  var klineCache = {}; // key -> {at, rows}

  function hlCandlePage(sym, interval, startTime, endTime) {
    return hlPost({ type: 'candleSnapshot', req: { coin: sym, interval: interval, startTime: startTime, endTime: endTime } }, 20000)
      .then(function (data) {
        if (!Array.isArray(data)) throw makeError('BAD_RESPONSE', 'Hyperliquid K线数据格式异常', 'Hyperliquid');
        return data.map(function (c) {
          return {
            time: num(c.t), t: num(c.t), open: num(c.o), o: num(c.o), high: num(c.h), h: num(c.h),
            low: num(c.l), l: num(c.l), close: num(c.c), c: num(c.c),
            volume: num(c.v), v: num(c.v), trades: num(c.n)
          };
        }).filter(function (c) { return c.t !== null && c.o !== null && c.c !== null; });
      });
  }
  function binanceCandlePage(pair, interval, endTime, limit) {
    var url = BINANCE_SPOT + '/api/v3/klines?symbol=' + encodeURIComponent(pair) +
      '&interval=' + encodeURIComponent(interval) + '&limit=' + limit +
      (endTime ? '&endTime=' + Math.floor(endTime) : '');
    return fetchJson(url, { method: 'GET' }, DEFAULT_TIMEOUT, 'Binance现货').then(function (data) {
      if (!Array.isArray(data)) throw makeError('BAD_RESPONSE', 'Binance K线数据格式异常', 'Binance现货');
      return data.map(function (k) {
        return {
          time: num(k[0]), t: num(k[0]), open: num(k[1]), o: num(k[1]), high: num(k[2]), h: num(k[2]),
          low: num(k[3]), l: num(k[3]), close: num(k[4]), c: num(k[4]),
          volume: num(k[5]), v: num(k[5]), quoteVolume: num(k[7]),
          takerBuyVolume: num(k[9]), takerBuyQuoteVolume: num(k[10]), trades: num(k[8])
        };
      }).filter(function (c) { return c.t !== null && c.o !== null && c.c !== null; });
    });
  }

  /* v3.3 K线多源补位：币种池含 OKX/Bybit/Binance 现货币，旧版只查 HL+Binance现货单端点，
   * 导致很多币有行情没K线。现按所属交易所优先、失败换其他交易所同币种补位并标注来源；
   * 符号容错（kPEPE/1000PEPE/PEPE、后缀 USDT/USD/PERP、现货合约混淆）；周期格式逐所转换；
   * 空数据不当成功；全源失败用本地缓存兜底标过期。 */
  /* MEME_1000 定义在符号规范化处；变体生成同样只剥真正的千倍 k
   * （isThousandKCoin 判定），KAVA/KAS 等正常 K 开头币保持原名。 */
  function symbolVariants(symbol) {
    var raw = rawSymbol(symbol), out = [], seen = {};
    function add(v) { v = String(v || '').toUpperCase(); if (v && !seen[v]) { seen[v] = 1; out.push(v); } }
    var base = raw.replace(/^1000/, '');
    if (isThousandKCoin(symbol)) base = raw.slice(1);
    add(base); add(raw);
    if (MEME_1000[base]) add('1000' + base);
    if (ALIASES[base]) add(ALIASES[base].toUpperCase());
    return out;
  }
  /* v3.23 周期映射铁律：补位源没有等价周期就返回 null 跳过该源，
   * 绝不拿别的周期冒充所选周期（指标/信号/时间轴会按错周期算）。
   * OKX 全周期有等价；Bybit 无 3d（旧版 '3d'->'D' 日线冒充，已删）；
   * Gate/MEXC 无 3m（旧版 '3m'->'5m' 冒充，已删）。HL/Binance 直传
   * 原周期（两家均支持全部 INTERVALS 周期），ws.js 同理直传。 */
  function okxBar(interval) {
    return { '1m': '1m', '3m': '3m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1H',
      '2h': '2H', '4h': '4H', '8h': '8H', '12h': '12H', '1d': '1D', '3d': '3D', '1w': '1W', '1M': '1M' }[interval] || null;
  }
  function bybitInterval(interval) {
    return { '1m': '1', '3m': '3', '5m': '5', '15m': '15', '30m': '30', '1h': '60',
      '2h': '120', '4h': '240', '8h': '480', '12h': '720', '1d': 'D', '1w': 'W', '1M': 'M' }[interval] || null;
  }
  function normCandleRows(rows) {
    var byT = {}, out = [];
    (rows || []).forEach(function (c) {
      if (!c || c.t == null || c.o == null || c.c == null || byT[c.t]) return;
      byT[c.t] = 1; out.push(c);
    });
    return out.sort(function (a, b) { return a.t - b.t; });
  }
  function parseOkxCandles(data) {
    var list = data && Array.isArray(data.data) ? data.data : [];
    return normCandleRows(list.map(function (k) {
      return { time: num(k[0]), t: num(k[0]), open: num(k[1]), o: num(k[1]), high: num(k[2]), h: num(k[2]),
        low: num(k[3]), l: num(k[3]), close: num(k[4]), c: num(k[4]), volume: num(k[5]), v: num(k[5]) };
    }));
  }
  function parseBybitCandles(data) {
    var list = data && data.result && Array.isArray(data.result.list) ? data.result.list : [];
    return normCandleRows(list.map(function (k) {
      return { time: num(k[0]), t: num(k[0]), open: num(k[1]), o: num(k[1]), high: num(k[2]), h: num(k[2]),
        low: num(k[3]), l: num(k[3]), close: num(k[4]), c: num(k[4]), volume: num(k[5]), v: num(k[5]) };
    }));
  }
  function parseBinanceCandles(data) {
    if (!Array.isArray(data)) return [];
    return normCandleRows(data.map(function (k) {
      return { time: num(k[0]), t: num(k[0]), open: num(k[1]), o: num(k[1]), high: num(k[2]), h: num(k[2]),
        low: num(k[3]), l: num(k[3]), close: num(k[4]), c: num(k[4]), volume: num(k[5]), v: num(k[5]),
        quoteVolume: num(k[7]), trades: num(k[8]) };
    }));
  }

  function parseGateCandles(data) {
    if (!Array.isArray(data)) return [];
    return normCandleRows(data.map(function (k) {
      var t = num(k[0]); if (t != null && t < 1e12) t *= 1000;
      return { time: t, t: t, open: num(k[5]), o: num(k[5]), high: num(k[3]), h: num(k[3]),
        low: num(k[4]), l: num(k[4]), close: num(k[2]), c: num(k[2]),
        volume: num(k[6]), v: num(k[6]), quoteVolume: num(k[1]) };
    }));
  }
  function gateInterval(interval) {
    return { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m',
      '1h': '1h', '4h': '4h', '1d': '1d' }[interval] || null;
  }
  /* MEXC 现货 K线周期格式与 Binance 不同：1h 必须写 60m、1w 写 1W
   * （v3.21 修复）。3m/2h/12h/3d 不支持（实测返回 400 Invalid interval）；
   * v3.23 起 3m 也不再映射到 5m 冒充——无等价周期一律返回 null，
   * 该源直接跳过、由其他源补位，不发注定 400 的请求、不拿错周期算指标。 */
  function mexcInterval(interval) {
    return { '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m',
      '1h': '60m', '4h': '4h', '8h': '8h', '1d': '1d', '1w': '1W', '1M': '1M' }[interval] || null;
  }
  /* 单源单符号尝试；返回 rows（可空）或抛错。fetch 全部走多端点自愈。 */
  function klineSourceAttempts(symbol, interval, lim, endTime, preferred) {
    var variants = symbolVariants(symbol);
    var hlSym = canonicalSymbol(symbol);
    var attempts = [];
    function add(name, label, fn) { attempts.push({ name: name, label: label, fn: fn }); }
    add('hyperliquid', 'Hyperliquid合约', function () {
      var pageMs = 5000 * INTERVALS[interval];
      return fetchWithFailover('hyperliquid', '/info', null, function (url) {
        return fetchJson(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'candleSnapshot', req: { coin: hlSym, interval: interval,
            startTime: Math.floor(endTime - pageMs), endTime: Math.floor(endTime) } }) },
          8000, 'Hyperliquid');
      }, 'Hyperliquid').then(function (data) {
        if (!Array.isArray(data)) throw makeError('BAD_RESPONSE', 'Hyperliquid K线格式异常', 'Hyperliquid');
        return normCandleRows(data.map(function (c) {
          return { time: num(c.t), t: num(c.t), open: num(c.o), o: num(c.o), high: num(c.h), h: num(c.h),
            low: num(c.l), l: num(c.l), close: num(c.c), c: num(c.c), volume: num(c.v), v: num(c.v), trades: num(c.n) };
        }));
      });
    });
    variants.forEach(function (v) {
      add('binance-spot', 'Binance现货 ' + v + 'USDT', function () {
        return poolFetch('binance', '/api/v3/klines?symbol=' + v + 'USDT&interval=' + interval +
          '&limit=' + Math.min(lim, 1000), 'Binance').then(parseBinanceCandles);
      });
    });
    variants.forEach(function (v) {
      add('okx-swap', 'OKX合约 ' + v + '-USDT-SWAP', function () {
        var bar = okxBar(interval); if (!bar) return Promise.resolve([]);
        return poolFetch('okx', '/api/v5/market/candles?instId=' + v + '-USDT-SWAP&bar=' + bar +
          '&limit=' + Math.min(lim, 300), 'OKX').then(parseOkxCandles);
      });
      add('bybit-linear', 'Bybit合约 ' + v + 'USDT', function () {
        var iv = bybitInterval(interval); if (!iv) return Promise.resolve([]);
        return poolFetch('bybit', '/v5/market/kline?category=linear&symbol=' + v + 'USDT&interval=' + iv +
          '&limit=' + Math.min(lim, 1000), 'Bybit').then(parseBybitCandles);
      });
    });
    variants.forEach(function (v) {
      add('okx-spot', 'OKX现货 ' + v + '-USDT', function () {
        var bar = okxBar(interval); if (!bar) return Promise.resolve([]);
        return poolFetch('okx', '/api/v5/market/candles?instId=' + v + '-USDT&bar=' + bar +
          '&limit=' + Math.min(lim, 300), 'OKX').then(parseOkxCandles);
      });
      add('bybit-spot', 'Bybit现货 ' + v + 'USDT', function () {
        var iv = bybitInterval(interval); if (!iv) return Promise.resolve([]);
        return poolFetch('bybit', '/v5/market/kline?category=spot&symbol=' + v + 'USDT&interval=' + iv +
          '&limit=' + Math.min(lim, 1000), 'Bybit').then(parseBybitCandles);
      });
    });
    /* Binance 合约 fapi（地区受限时快速失败，不拖慢补位） */
    variants.forEach(function (v) {
      add('binance-futures', 'Binance合约 ' + v + 'USDT', function () {
        return fetchJson(BINANCE_FAPI + '/fapi/v1/klines?symbol=' + v + 'USDT&interval=' + interval +
          '&limit=' + Math.min(lim, 1000), { method: 'GET' }, 6000, 'Binance合约').then(parseBinanceCandles);
      });
    });

    variants.forEach(function (v) {
      add('gate-spot', 'Gate现货 ' + v + '_USDT', function () {
        var iv = gateInterval(interval); if (!iv) return Promise.resolve([]);
        return fetchJson('https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=' +
          v + '_USDT&interval=' + iv + '&limit=' + Math.min(lim, 1000),
          { method: 'GET' }, 8000, 'Gate').then(parseGateCandles);
      });
      add('mexc-spot', 'MEXC现货 ' + v + 'USDT', function () {
        var iv = mexcInterval(interval); if (!iv) return Promise.resolve([]);
        return fetchJson('https://api.mexc.com/api/v3/klines?symbol=' + v +
          'USDT&interval=' + iv + '&limit=' + Math.min(lim, 1000),
          { method: 'GET' }, 8000, 'MEXC').then(parseBinanceCandles);
      });
    });
    /* v3.9 排序：首选源组在前，组内未降权在前、连接失败降权源靠后
     * （竞速错峰更晚启动，胜出者出现后即不再发请求）；组内保持原顺序。 */
    var pref = preferred ? String(preferred).toLowerCase() : '';
    var nowOrd = Date.now();
    attempts = attempts.map(function (a, i) {
      return { a: a, i: i,
        prefGroup: pref && pref.indexOf(a.name.split('-')[0]) >= 0 ? 0 : 1,
        /* v3.11 熔断源竞速靠后（错峰更晚，胜出者出现即不发请求） */
        demoted: (sourceDemotedUntil(a.name, nowOrd) ||
          circuitIsOpen(a.name.split('-')[0], nowOrd)) ? 1 : 0 };
    }).sort(function (x, y) {
      return (x.prefGroup - y.prefGroup) || (x.demoted - y.demoted) || (x.i - y.i);
    }).map(function (x) { return x.a; });
    return attempts;
  }
  function klineCacheStore(key, rows, source) {
    try { /* v3.32 本地K线缓存键封顶40，防配额爆 */
      var idx = [];
      try { idx = JSON.parse(storage.get('chainradar.klineCache.idx') || '[]'); } catch (e) {}
      if (idx.indexOf(key) < 0) idx.push(key);
      while (idx.length > 12) /* v3.51 K线缓存键上限 */ { var oldK = idx.shift();
        try { storage.remove('chainradar.klineCache.v1.' + oldK); } catch (e) {} }
      storage.set('chainradar.klineCache.idx', JSON.stringify(idx));
    } catch (e) {}
    try { storage.set('chainradar.klineCache.v1.' + key,
      JSON.stringify({ at: Date.now(), rows: rows.slice(-200), source: source })); } catch (e) {}
  }
  function klineCacheLoad(key) {
    try { return JSON.parse(storage.get('chainradar.klineCache.v1.' + key) || 'null'); }
    catch (e) { return null; }
  }
  /* v3.6 K线并发合并：同 key（币种|周期|limit|endTime|首选源|force）
   * 并发请求只真正发一次，其余共享结果（返回各自的数组副本防互相改）。
   * 缓存 key 同样带 limit 与 endTime：不同 limit 不串缓存；显式 endTime
   * 按精确值区分，未显式传 endTime 的「最新」请求用 live 桶 + 15 秒 TTL。 */
  var klineInflight = {};
  function cloneTaggedRows(rows) {
    if (!Array.isArray(rows)) return rows;
    var copy = rows.slice();
    Object.keys(rows).forEach(function (k) {
      if (!/^\d+$/.test(k) && k !== 'length') copy[k] = rows[k];
    });
    return copy;
  }
  function getKlines(symbol, interval, limit, opts) {
    opts = opts || {};
    var ms = INTERVALS[interval];
    if (!ms) return Promise.resolve(emptyUnavailable(null,
      '不支持的K线周期：' + interval + '（支持 ' + Object.keys(INTERVALS).join('/') + '）'));
    var lim = clampInt(limit, 500, 1, 20000);
    var explicitEnd = num(opts.endTime);
    var endTime = explicitEnd || Date.now();
    var endKey = explicitEnd ? String(Math.floor(explicitEnd)) : 'live';
    var inflightKey = (canonicalSymbol(symbol) || rawSymbol(symbol)).toUpperCase() + '|' + interval +
      '|' + lim + '|' + endKey + '|' + (opts.source || opts.preferredSource || '') +
      '|' + (opts.force ? 'force' : '');
    if (klineInflight[inflightKey]) return klineInflight[inflightKey].then(cloneTaggedRows);
    var p = getKlinesInner(symbol, interval, lim, opts, endTime, endKey);
    klineInflight[inflightKey] = p;
    var cleanup = function () { if (klineInflight[inflightKey] === p) delete klineInflight[inflightKey]; };
    p.then(cleanup, cleanup);
    return p;
  }
  function getKlinesInner(symbol, interval, lim, opts, endTime, endKey) {
    return loadTickers(false).catch(function () { return null; }).then(function () {
      var sym = canonicalSymbol(symbol) || rawSymbol(symbol);
      if (!sym) return emptyUnavailable(null, '币种不能为空');
      var cacheKey = sym.toUpperCase() + '|' + interval + '|' + lim + '|' + endKey;
      var cached = klineCache[cacheKey];
      if (!opts.force && cached && Date.now() - cached.at < 15000) {
        return tagArray(cached.rows.slice(-lim), cached.source,
          { symbol: sym, interval: interval, total: cached.rows.length, cached: true });
      }
      /* v3.56 缓存合并:同币同周期不同limit共享一份缓存,够根数就切片不重发 */
      if (!opts.force) {
        var prefix = sym.toUpperCase() + '|' + interval + '|';
        var ckeys = Object.keys(klineCache);
        for (var ci = 0; ci < ckeys.length; ci++) {
          var ck2 = ckeys[ci], cv = klineCache[ck2];
          if (ck2.indexOf(prefix) === 0 && ck2.slice(-(endKey.length + 1)) === '|' + endKey &&
              cv && Date.now() - cv.at < 15000 && cv.rows.length >= Math.min(lim, 50)) {
            gateStats.cacheHits++;
            return tagArray(cv.rows.slice(-lim), cv.source,
              { symbol: sym, interval: interval, total: cv.rows.length, cached: true });
          }
        }
      }
      var attempts = klineSourceAttempts(symbol, interval, lim, endTime, opts.source || opts.preferredSource);
      var tried = [], errors = [];
      /* 并行竞速：每轮每交易所取一个尝试错峰加入，首个有数据者胜；
       * v3.6 错峰启动时检查 done——胜出后尚未启动的备用源不再发请求
       * （已发出的无法取消，结果忽略）。tried 只记真正发出的尝试。 */
      function roundsOf(list) {
        var seen = {}, r1 = [], r2 = [];
        list.forEach(function (a) {
          if (!seen[a.name]) { seen[a.name] = 1; r1.push(a); } else r2.push(a);
        });
        return [r1, r2].filter(function (r) { return r.length; });
      }
      function raceRound(round) {
        /* v3.56 单源优先失败再补位:不再六源齐发竞速。
           首选源先发;失败/无数据立即补下一源;首源1200ms未回才并行补一源,
           同轮最多2个在途。胜出后未启动的源永不发请求。 */
        return new Promise(function (resolve) {
          var idx = 0, running = 0, done = false, settled = 0;
          if (!round.length) return resolve(null);
          function finish(win) { if (!done) { done = true; resolve(win); } }
          function launch() {
            if (done || idx >= round.length || running >= 2) return;
            var a = round[idx++];
            running++; tried.push(a.label);
            var slowTimer = setTimeout(function () { launch(); }, 1200);
            var start;
            try { start = a.fn(); } catch (e) { start = Promise.reject(e); }
            Promise.resolve(start).then(function (rows) {
              clearTimeout(slowTimer); running--; settled++;
              rows = normCandleRows(rows).slice(-lim);
              if (rows.length > 2) {
                var diffs = [];
                for (var di = 1; di < rows.length; di++) diffs.push(rows[di].t - rows[di - 1].t);
                diffs.sort(function (x, y) { return x - y; });
                var med = diffs[Math.floor(diffs.length / 2)];
                if (med > INTERVALS[interval] * 1.8) {
                  errors.push(a.label + ' 周期不符已跳过'); rows = [];
                }
              }
              if (rows.length) recordSourceResult(a.name, true);
              if (rows.length && !done) { finish({ attempt: a, rows: rows }); return; }
              if (!rows.length && !done) errors.push(a.label + ' 无数据');
              if (!done) { if (idx < round.length) launch();
                else if (!running) finish(null); }
            }).catch(function (e) {
              clearTimeout(slowTimer); running--; settled++;
              recordSourceResult(a.name, false, e);
              if (!done) errors.push(a.label + '：' + ((e && e.message) || e));
              if (!done) { if (idx < round.length) launch();
                else if (!running) finish(null); }
            });
          }
          launch();
        });
      }
      var rounds = roundsOf(attempts);
      function tryRound(idx) {
        if (idx >= rounds.length) {
          var local = klineCacheLoad(cacheKey);
          if (local && local.rows && local.rows.length) {
            var mins = Math.max(1, Math.round((Date.now() - local.at) / 60000));
            logRepair(sym + ' K线全源失败，显示本地缓存（已过期 ' + mins + ' 分钟）');
            return tagArray(local.rows.slice(-lim), '本地缓存K线', {
              symbol: sym, interval: interval, total: local.rows.length, staleMinutes: mins,
              note: '各交易所K线暂时获取失败，显示本地缓存（已过期 ' + mins + ' 分钟，原来源 ' +
                (local.source || '未知') + '），点重试重新获取。', tried: tried });
          }
          return emptyUnavailable(tried.join('/'),
            sym + ' K线获取失败：已依次尝试 ' + tried.join('、') +
            '，均无数据或请求失败（' + (errors[0] || '无数据') + '）。可能是该币种在这些交易所未上线/已下架，或网络受限，点重试再试。');
        }
        return raceRound(rounds[idx]).then(function (win) {
          if (!win) return tryRound(idx + 1);
          var rows = win.rows, a = win.attempt;
          klineCache[cacheKey] = { at: Date.now(), rows: rows, source: a.label, total: rows.length };
          var ck = Object.keys(klineCache); /* v3.32 长运行缓存封顶 */
          if (ck.length > 60) ck.slice(0, ck.length - 60).forEach(function (k) { delete klineCache[k]; });
          klineCacheStore(cacheKey, rows, a.label);
          logRepair(sym + ' K线来源 ' + a.label + '（单源优先补位）');
          return tagArray(rows.slice(), a.label, { symbol: sym, interval: interval,
            total: rows.length, tried: tried,
            note: a.name === 'hyperliquid' ? undefined :
              '已自动换 ' + a.label + ' 获取K线（多交易所补位）' });
        });
      }
      return tryRound(0);
    }).catch(function (e) {
      return emptyUnavailable('K线多源', e.message || 'K线暂不可用');
    });
  }


  /* ---------------- 盘口 ---------------- */

  /**
   * getOrderBook(symbol, opts?) -> {symbol,bids:[{price,size,orders,totalUsd,cumUsd}],
   *   asks:[...],bestBid,bestAsk,midPrice,spread,spreadPct,bidDepthUsd,askDepthUsd,
   *   imbalance(-1~1,正=买盘厚),time,source,updatedAt}
   * Hyperliquid l2Book 优先；失败尝试 Binance 现货深度。opts:{depth=20}
   */
  function getOrderBook(symbol, opts) {
    opts = opts || {};
    var depth = clampInt(opts.depth, 20, 1, 100);
    return loadTickers(false).catch(function () { return null; }).then(function () {
      var sym = canonicalSymbol(symbol);
      if (!sym) return unavailable('币种不能为空', null);
      // v3：WS 盘口新鲜（<3s）直接用，标注 live；否则走 REST
      var _wsBook = wsClient() ? wsClient().getLiveBook(sym, 3000) : null;
      if (_wsBook && opts.live !== false) {
        var _raw = function (arr) { return arr.map(function (x) { return { px: x.price, sz: x.size, n: x.orders }; }); };
        var _book = buildBook(sym, _raw(_wsBook.bids), _raw(_wsBook.asks), depth,
          _wsBook.time || _wsBook.recvAt,
          _wsBook.source === 'hyperliquid' ? 'Hyperliquid WS l2Book' : 'Binance合约 WS depth20');
        _book.live = true;
        _book.liveAgeMs = Date.now() - _wsBook.recvAt;
        return _book;
      }
      return attempt(hlPost({ type: 'l2Book', coin: sym })).then(function (r) {
        if (r.ok && r.data && Array.isArray(r.data.levels) && r.data.levels.length === 2) {
          return buildBook(sym, r.data.levels[0], r.data.levels[1], depth,
            num(r.data.time), 'Hyperliquid');
        }
        var pair = binanceSpotPair(sym);
        return attempt(fetchJson(BINANCE_SPOT + '/api/v3/depth?symbol=' + encodeURIComponent(pair) +
          '&limit=' + Math.min(100, depth), { method: 'GET' }, DEFAULT_TIMEOUT, 'Binance现货'))
          .then(function (br) {
            if (br.ok && br.data && Array.isArray(br.data.bids)) {
              var bids = br.data.bids.map(function (x) { return { px: x[0], sz: x[1], n: null }; });
              var asks = br.data.asks.map(function (x) { return { px: x[0], sz: x[1], n: null }; });
              var book = buildBook(sym, bids, asks, depth, Date.now(), 'Binance现货');
              book.note = 'Hyperliquid 盘口不可用，已使用 Binance 现货 ' + pair + ' 深度';
              return book;
            }
            return unavailable('盘口暂不可用：' + ((r.error && r.error.message) || 'Hyperliquid 无数据') +
              '；Binance 现货 ' + pair + ' ' + ((br.error && br.error.message) || '无数据'),
              'Hyperliquid/Binance现货', { symbol: sym });
          });
      });
    }).catch(function (e) { return unavailable(e.message || '盘口暂不可用', 'Hyperliquid'); });
  }
  function buildBook(sym, rawBids, rawAsks, depth, time, source) {
    function side(raw) {
      var cum = 0;
      return raw.slice(0, depth).map(function (x) {
        var price = num(x.px), size = num(x.sz);
        var totalUsd = (price !== null && size !== null) ? price * size : null;
        if (totalUsd !== null) cum += totalUsd;
        return { price: price, size: size, orders: num(x.n), totalUsd: totalUsd, cumUsd: cum };
      }).filter(function (x) { return x.price !== null && x.size !== null; });
    }
    var bids = side(rawBids || []), asks = side(rawAsks || []);
    var bestBid = bids.length ? bids[0].price : null;
    var bestAsk = asks.length ? asks[0].price : null;
    var mid = (bestBid !== null && bestAsk !== null) ? (bestBid + bestAsk) / 2 : null;
    var bidDepth = bids.length ? bids[bids.length - 1].cumUsd : 0;
    var askDepth = asks.length ? asks[asks.length - 1].cumUsd : 0;
    return {
      symbol: sym, bids: bids, asks: asks, bestBid: bestBid, bestAsk: bestAsk,
      midPrice: mid,
      spread: (bestBid !== null && bestAsk !== null) ? bestAsk - bestBid : null,
      spreadPct: (mid && bestBid !== null && bestAsk !== null) ? (bestAsk - bestBid) / mid * 100 : null,
      bidDepthUsd: bidDepth, askDepthUsd: askDepth,
      imbalance: (bidDepth + askDepth) > 0 ? (bidDepth - askDepth) / (bidDepth + askDepth) : null,
      time: time || Date.now(), source: source, updatedAt: Date.now()
    };
  }

  /* ---------------- 大额成交 ----------------
   * Hyperliquid recentTrades 只返回最近 10 笔（实测）：本模块持续累积到内存缓冲
   * （每币最多 2000 笔，重复调用自动扩充历史）；同时拉 Binance 现货 aggTrades
   * 最近 1000 笔聚合大单。两源逐笔标注 source，不混淆。 */
  var tradeBuffer = {}; // sym -> {byId:{}, rows:[]}

  /**
   * getLargeTrades(symbol, threshold?, opts?) ->
   *   [{time,side:'buy'|'sell',price,px,size,sz,sizeUsd,usd,hash,users,address,source}]
   * threshold 美元门槛默认 10000（也可传 {threshold,minUsd,limit}）。
   * 数组附 .source/.updatedAt/.totalScanned/.note；双源皆失败空数组附 .error。
   */
  function getLargeTrades(symbol, threshold, opts) {
    if (threshold && typeof threshold === 'object') { opts = threshold; threshold = opts.threshold != null ? opts.threshold : opts.minUsd; }
    opts = opts || {};
    var thr = num(threshold);
    if (thr === null || thr < 0) thr = 10000;
    var limit = clampInt(opts.limit, 200, 1, 2000);
    return loadTickers(false).catch(function () { return null; }).then(function () {
      var sym = canonicalSymbol(symbol);
      if (!sym) return emptyUnavailable(null, '币种不能为空');
      var pair = binanceSpotPair(sym);
      var hlP = attempt(hlPost({ type: 'recentTrades', coin: sym }));
      // Binance aggTrades 向前翻页扫描（每页1000笔，最多 scanPages 页，
      // 找到足够大单提前停），避免只扫最近几十秒漏掉大单
      var scanPages = clampInt(opts.scanPages, 5, 1, 10);
      var bnP = opts.binance === false ? Promise.resolve({ ok: false, error: null })
        : (function scan(page, fromId, acc) {
            var url = BINANCE_SPOT + '/api/v3/aggTrades?symbol=' + encodeURIComponent(pair) +
              '&limit=1000' + (fromId != null ? '&fromId=' + fromId : '');
            return attempt(fetchJson(url, { method: 'GET' }, DEFAULT_TIMEOUT, 'Binance现货'))
              .then(function (r) {
                if (!r.ok || !Array.isArray(r.data) || !r.data.length) {
                  return acc.length ? { ok: true, data: acc, pages: page } : r;
                }
                var all = acc.concat(r.data);
                var found = all.filter(function (t) { return num(t.p) * num(t.q) >= thr; }).length;
                if (page + 1 >= scanPages || found >= 50 || r.data[0].a == null) {
                  return { ok: true, data: all, pages: page + 1 };
                }
                return scan(page + 1, Math.max(0, r.data[0].a - 1000), all);
              });
          })(0, null, []);
      return Promise.all([hlP, bnP]).then(function (res) {
        var hl = res[0], bn = res[1], scanned = 0, notes = [];
        var buf = tradeBuffer[sym] || (tradeBuffer[sym] = { byId: {}, rows: [] });
        if (hl.ok && Array.isArray(hl.data)) {
          scanned += hl.data.length;
          hl.data.forEach(function (t) {
            var px = num(t.px), sz = num(t.sz);
            if (px === null || sz === null) return;
            var id = 'hl:' + (t.tid != null ? t.tid : (t.time + ':' + px + ':' + sz));
            if (buf.byId[id]) return;
            buf.byId[id] = true;
            buf.rows.push({
              time: num(t.time), side: t.side === 'B' ? 'buy' : (t.side === 'A' ? 'sell' : 'unknown'),
              price: px, px: px, size: sz, sz: sz, sizeUsd: px * sz, usd: px * sz,
              hash: t.hash || null, users: Array.isArray(t.users) ? t.users.slice() : [],
              address: (Array.isArray(t.users) && t.users[0]) || null,
              tid: t.tid != null ? t.tid : null, source: 'Hyperliquid'
            });
          });
          if (buf.rows.length > 2000) {
            buf.rows.sort(function (a, b) { return b.time - a.time; });
            buf.rows = buf.rows.slice(0, 2000);
          }
          notes.push('Hyperliquid 每次仅返回最近10笔，已累积缓冲 ' + buf.rows.length + ' 笔');
        } else {
          notes.push('Hyperliquid 最近成交暂不可用：' + ((hl.error && hl.error.message) || '无数据'));
        }
        var bnRows = [];
        if (bn.ok && Array.isArray(bn.data)) {
          scanned += bn.data.length;
          bn.data.forEach(function (t) {
            var px = num(t.p), sz = num(t.q);
            if (px === null || sz === null) return;
            bnRows.push({
              time: num(t.T), side: t.m ? 'sell' : 'buy', // m=买方为挂单方 -> 主动卖出
              price: px, px: px, size: sz, sz: sz, sizeUsd: px * sz, usd: px * sz,
              hash: null, users: [], address: null, tid: t.a != null ? t.a : null,
              source: 'Binance现货'
            });
          });
          notes.push('Binance 现货 ' + pair + ' 聚合成交扫描 ' + bn.data.length + ' 笔（' + (bn.pages || 1) + '页）');
        } else if (opts.binance !== false) {
          notes.push('Binance 现货大单暂不可用：' + ((bn.error && bn.error.message) || '无此交易对'));
        }
        if (!hl.ok && !bn.ok && !(wsClient() && wsClient().getRecentTrades(sym, 1).length)) {
          return emptyUnavailable('Hyperliquid/Binance现货', '大额成交暂不可用：' + notes.join('；'));
        }
        // v3：合并 WS 实时累积成交（双源逐笔标注 source，按 tid+time 去重）
        var wsRows = [];
        var _c = wsClient();
        if (_c) {
          var _seen = {};
          buf.rows.concat(bnRows).forEach(function (t) {
            _seen[t.source + '|' + t.tid + '|' + t.time] = true;
          });
          _c.getRecentTrades(sym, 500).forEach(function (t) {
            var k2 = t.source + '|' + t.tid + '|' + t.time;
            if (!_seen[k2]) { _seen[k2] = true; wsRows.push(t); }
          });
          if (wsRows.length) notes.push('WS 实时累积成交 ' + wsRows.length + ' 笔');
        }
        var all = buf.rows.concat(bnRows).concat(wsRows)
          .filter(function (t) { return t.sizeUsd >= thr; })
          .sort(function (a, b) { return b.time - a.time; })
          .slice(0, limit);
        var buyUsd = 0, sellUsd = 0;
        all.forEach(function (t) { if (t.side === 'buy') buyUsd += t.sizeUsd; else if (t.side === 'sell') sellUsd += t.sizeUsd; });
        return tagArray(all, 'Hyperliquid+Binance现货', {
          symbol: sym, threshold: thr, totalScanned: scanned,
          largeBuyUsd: buyUsd, largeSellUsd: sellUsd, largeNetUsd: buyUsd - sellUsd,
          note: notes.join('；') + '；按 ≥' + fmtUsd(thr) + ' 筛选出 ' + all.length + ' 笔'
        });
      });
    }).catch(function (e) { return emptyUnavailable('Hyperliquid', e.message || '大额成交暂不可用'); });
  }

  /* ---------------- 恐慌贪婪 ---------------- */
  var FNG_LABELS = { 'Extreme Fear': '极度恐慌', 'Fear': '恐慌', 'Neutral': '中性', 'Greed': '贪婪', 'Extreme Greed': '极度贪婪' };
  function fngLabelZh(value, classification) {
    if (classification && FNG_LABELS[classification]) return FNG_LABELS[classification];
    if (value === null) return '未知';
    if (value <= 24) return '极度恐慌';
    if (value <= 44) return '恐慌';
    if (value <= 55) return '中性';
    if (value <= 74) return '贪婪';
    return '极度贪婪';
  }
  var fngCache = { at: 0, data: null };

  /**
   * getFearGreed(limit?) -> {value,labelZh,labelEn,updatedAt,history:[{value,labelZh,labelEn,time}],source}
   * limit 为历史天数（默认 30，上限 365）。失败 {error:'暂不可用',...}。
   */
  function getFearGreed(limit) {
    var lim = clampInt(limit, 30, 1, 365);
    if (fngCache.data && Date.now() - fngCache.at < 10 * 60e3 && fngCache.data.history.length >= lim) {
      var hit = {};
      for (var k in fngCache.data) hit[k] = fngCache.data[k];
      hit.history = fngCache.data.history.slice(0, lim);
      return Promise.resolve(hit);
    }
    return fetchJson(FNG_URL + '?limit=' + lim, { method: 'GET' }, DEFAULT_TIMEOUT, '恐慌贪婪指数')
      .then(function (data) {
        var items = data && Array.isArray(data.data) ? data.data : null;
        if (!items || !items.length) throw makeError('BAD_RESPONSE', '恐慌贪婪指数数据格式异常', 'alternative.me');
        var history = items.map(function (it) {
          var v = num(it.value), ts = num(it.timestamp);
          return {
            value: v !== null ? Math.round(v) : null,
            labelZh: fngLabelZh(v, it.value_classification),
            labelEn: it.value_classification || null,
            time: ts !== null ? ts * 1000 : null
          };
        });
        var out = {
          value: history[0].value, labelZh: history[0].labelZh, labelEn: history[0].labelEn,
          updatedAt: history[0].time, history: history, source: 'alternative.me'
        };
        fngCache = { at: Date.now(), data: out };
        return out;
      }).catch(function (e) {
        if (fngCache.data) return fngCache.data;
        return unavailable(e.message || '恐慌贪婪指数暂不可用', 'alternative.me', { value: null, labelZh: '未知', history: [] });
      });
  }

  /* ---------------- 合约/衍生品（含 Binance 合约降级） ---------------- */

  function binanceFutures(symbol) {
    var pair = binancePair(symbol);
    return Promise.all([
      attempt(fetchJson(BINANCE_FAPI + '/fapi/v1/premiumIndex?symbol=' + encodeURIComponent(pair),
        { method: 'GET' }, BINANCE_TIMEOUT, 'Binance合约')),
      attempt(fetchJson(BINANCE_FAPI + '/futures/data/globalLongShortAccountRatio?symbol=' +
        encodeURIComponent(pair) + '&period=5m&limit=1', { method: 'GET' }, BINANCE_TIMEOUT, 'Binance合约')),
      attempt(fetchJson(BINANCE_FAPI + '/futures/data/topLongShortPositionRatio?symbol=' +
        encodeURIComponent(pair) + '&period=5m&limit=1', { method: 'GET' }, BINANCE_TIMEOUT, 'Binance合约'))
    ]).then(function (res) {
      var prem = res[0], ls = res[1], top = res[2];
      var out = {
        available: false, markPrice: null, indexPrice: null, fundingRate: null,
        longShortRatio: null, longAccountPct: null, shortAccountPct: null,
        topLongShortRatio: null, topLongPositionPct: null, topShortPositionPct: null, error: null
      };
      if (prem.ok && prem.data) {
        out.markPrice = num(prem.data.markPrice);
        out.indexPrice = num(prem.data.indexPrice);
        out.fundingRate = num(prem.data.lastFundingRate);
      }
      if (ls.ok && Array.isArray(ls.data) && ls.data[0]) {
        out.longShortRatio = num(ls.data[0].longShortRatio);
        var la = num(ls.data[0].longAccount), sa = num(ls.data[0].shortAccount);
        out.longAccountPct = la !== null ? la * 100 : null;
        out.shortAccountPct = sa !== null ? sa * 100 : null;
      }
      if (top.ok && Array.isArray(top.data) && top.data[0]) {
        out.topLongShortRatio = num(top.data[0].longShortRatio);
        var tl = num(top.data[0].longAccount), ts = num(top.data[0].shortAccount);
        out.topLongPositionPct = tl !== null ? tl * 100 : null;
        out.topShortPositionPct = ts !== null ? ts * 100 : null;
      }
      out.available = prem.ok || ls.ok || top.ok;
      if (!out.available) {
        var err = prem.error || ls.error || top.error || {};
        out.error = err.status === 451
          ? 'Binance 合约接口在当前地区受限（HTTP 451），多空比暂不可用'
          : ('Binance 合约数据暂不可用：' + (err.message || '请求失败'));
      }
      return out;
    });
  }

  /**
   * getDerivatives(symbol) -> {symbol,price,markPx,oraclePx,premium,premiumPct,
   *   funding,fundingPctHourly,fundingPct8h,fundingAnnualizedPct,openInterest,
   *   openInterestUsd,volume24hUsd,change24hPct,longShortRatio,longAccountPct,
   *   shortAccountPct,binance:{available,...},notes:[],source,updatedAt}
   * Hyperliquid 为主源；Binance 合约多空比拉不到时字段 null + notes 说明，不造数。
   */
  function getDerivatives(symbol) {
    return Promise.all([
      attempt(tickerOf(symbol)),
      binanceFutures(symbol)
    ]).then(function (res) {
      var hl = res[0].ok ? res[0].data : null;
      var binance = res[1];
      var sym = canonicalSymbol(symbol);
      if (!hl) {
        return unavailable('Hyperliquid 未找到币种 ' + (sym || symbol) + ' 的合约数据' +
          (res[0].error ? '：' + res[0].error.message : ''),
          'Hyperliquid', { symbol: sym, binance: binance, longShortRatio: binance.longShortRatio });
      }
      recordOiSnapshot(hl.symbol, hl);
      var notes = ['资金费率与持仓量来自 Hyperliquid（费率为每小时费率）'];
      notes.push(binance.available ? '多空比来自 Binance 合约' : binance.error);
      return {
        symbol: hl.symbol, price: hl.price, markPx: hl.markPx, oraclePx: hl.oraclePx,
        premium: hl.premium, premiumPct: hl.premiumPct,
        funding: hl.funding, fundingPctHourly: hl.fundingPctHourly,
        fundingPct8h: hl.fundingPct8h, fundingAnnualizedPct: hl.fundingAnnualizedPct,
        openInterest: hl.openInterest, openInterestUsd: hl.openInterestUsd,
        volume24hUsd: hl.volume24hUsd, change24hPct: hl.change24hPct,
        maxLeverage: hl.maxLeverage, isDelisted: hl.isDelisted,
        longShortRatio: binance.longShortRatio,
        longAccountPct: binance.longAccountPct, shortAccountPct: binance.shortAccountPct,
        binance: binance, notes: notes,
        source: 'Hyperliquid' + (binance.available ? '+Binance合约' : ''),
        updatedAt: Date.now()
      };
    }).catch(function (e) { return unavailable(e.message || '合约数据暂不可用', 'Hyperliquid'); });
  }

  /* ---------------- 主动买卖量 / CVD / 资金流 ----------------
   * Binance 现货 K线含 takerBuyQuoteVolume（主动买入成交额），由此真实聚合：
   *   主动卖出额 = 总成交额 - 主动买入额；delta = 买 - 卖；CVD = delta 累计。
   * 标注来源为 Binance 现货（非 Hyperliquid 永续，HL 公开接口无 taker 分拆）。 */
  function takerSeries(symbol, interval, limit) {
    var pair = binanceSpotPair(symbol);
    return binanceCandlePage(pair, interval, null, limit).then(function (rows) {
      var cvdUsd = 0, cvdBase = 0;
      var series = rows.map(function (k) {
        var buyUsd = k.takerBuyQuoteVolume;
        var totalUsd = k.quoteVolume;
        var sellUsd = (buyUsd !== null && totalUsd !== null) ? totalUsd - buyUsd : null;
        var deltaUsd = (buyUsd !== null && sellUsd !== null) ? buyUsd - sellUsd : null;
        var buyBase = k.takerBuyVolume;
        var sellBase = (buyBase !== null && k.volume !== null) ? k.volume - buyBase : null;
        var deltaBase = (buyBase !== null && sellBase !== null) ? buyBase - sellBase : null;
        if (deltaUsd !== null) cvdUsd += deltaUsd;
        if (deltaBase !== null) cvdBase += deltaBase;
        return {
          time: k.t, open: k.o, high: k.h, low: k.l, close: k.c,
          volume: k.volume, totalUsd: totalUsd,
          buyVolume: buyBase, sellVolume: sellBase, deltaVolume: deltaBase,
          buyUsd: buyUsd, sellUsd: sellUsd, deltaUsd: deltaUsd, netUsd: deltaUsd,
          buySellRatio: (buyUsd !== null && sellUsd) ? buyUsd / sellUsd : null,
          cvdUsd: deltaUsd !== null ? cvdUsd : null,
          cvdVolume: deltaBase !== null ? cvdBase : null,
          trades: k.trades
        };
      });
      return { pair: pair, series: series };
    });
  }

  /**
   * getCVD(symbol, opts?) -> {symbol,interval,series:[{time,buyVolume,sellVolume,
   *   deltaVolume,buyUsd,sellUsd,deltaUsd,cvdUsd,cvdVolume,buySellRatio,close}],
   *   cvdUsd,cvdVolume,deltaUsd(last bar),buySellRatio,source,updatedAt,note}
   * opts:{interval='1h',limit=48}。拉不到 {error:'暂不可用',series:[],...}。
   */
  function getCVD(symbol, opts) {
    opts = opts || {};
    var interval = INTERVALS[opts.interval] ? opts.interval : '1h';
    var limit = clampInt(opts.limit, 48, 1, 1000);
    var sym = canonicalSymbol(symbol) || rawSymbol(symbol);
    return attempt(takerSeries(sym, interval, limit)).then(function (r) {
      if (!r.ok || !r.data.series.length) {
        return unavailable('主动买卖量/CVD 暂不可用：Binance 现货 ' + binanceSpotPair(sym) + ' ' +
          ((r.error && r.error.message) || '无数据'),
          'Binance现货', { symbol: sym, interval: interval, series: [], cvdUsd: null });
      }
      var s = r.data.series, last = s[s.length - 1];
      return {
        symbol: sym, interval: interval, series: s,
        cvdUsd: last.cvdUsd, cvdVolume: last.cvdVolume,
        deltaUsd: last.deltaUsd, buySellRatio: last.buySellRatio,
        source: 'Binance现货 ' + r.data.pair + ' 主动买卖聚合',
        note: '由 Binance 现货K线 taker 主动买入量聚合（Hyperliquid 公开接口无主动买卖分拆），CVD 为本窗口内累计',
        updatedAt: Date.now()
      };
    });
  }

  /**
   * getFundFlow(symbol, opts?) -> {symbol,available,interval,
   *   series:[{time,buyUsd,sellUsd,netUsd,totalUsd,buySellRatio,cvdUsd,close}],
   *   netUsd24h,buyUsd24h,sellUsd24h,largeNetUsd,largeBuyUsd,largeSellUsd,
   *   openInterestUsd,funding,fundingHistory:[{time,fundingRate,premium}],
   *   source,updatedAt,note,error?}
   * 净流入序列 = Binance 现货主动买卖净额（真实 taker 数据）；大单净额来自
   * getLargeTrades 双源筛选；资金费率历史来自 Hyperliquid。任一部分拉不到
   * 单独标注，不影响其余真实字段；序列拉不到时 error='暂不可用'。
   */
  function getFundFlow(symbol, opts) {
    opts = opts || {};
    var interval = INTERVALS[opts.interval] ? opts.interval : '1h';
    var limit = clampInt(opts.limit, 48, 1, 1000);
    var sym = canonicalSymbol(symbol) || rawSymbol(symbol);
    var cvdP = getCVD(sym, { interval: interval, limit: limit });
    var largeP = getLargeTrades(sym, opts.largeThreshold != null ? opts.largeThreshold : 50000, { limit: 500 });
    var derivP = attempt(tickerOf(sym));
    var fundingP = attempt(hlPost({
      type: 'fundingHistory', coin: sym, startTime: Date.now() - 48 * 3600e3
    })).then(function (r) {
      if (!r.ok || !Array.isArray(r.data)) return null;
      return r.data.map(function (f) {
        return { time: num(f.time), fundingRate: num(f.fundingRate), premium: num(f.premium) };
      }).filter(function (f) { return f.time !== null; });
    });
    return Promise.all([cvdP, largeP, derivP, fundingP]).then(function (res) {
      var cvd = res[0], large = res[1], hl = res[2].ok ? res[2].data : null;
      var series = cvd.series || [];
      var bars24 = interval === '1h' ? series.slice(-24) : series;
      var net24 = 0, buy24 = 0, sell24 = 0, has24 = false;
      bars24.forEach(function (b) {
        if (b.netUsd !== null) { net24 += b.netUsd; buy24 += b.buyUsd || 0; sell24 += b.sellUsd || 0; has24 = true; }
      });
      var out = {
        symbol: sym, available: series.length > 0, interval: interval,
        series: series,
        netUsd24h: has24 ? net24 : null, buyUsd24h: has24 ? buy24 : null, sellUsd24h: has24 ? sell24 : null,
        cvdUsd: cvd.cvdUsd != null ? cvd.cvdUsd : null,
        largeNetUsd: large.largeNetUsd != null ? large.largeNetUsd : null,
        largeBuyUsd: large.largeBuyUsd != null ? large.largeBuyUsd : null,
        largeSellUsd: large.largeSellUsd != null ? large.largeSellUsd : null,
        largeTradesNote: large.note || large.message || null,
        openInterestUsd: hl ? hl.openInterestUsd : null,
        funding: hl ? hl.funding : null,
        fundingPctHourly: hl ? hl.fundingPctHourly : null,
        fundingHistory: res[3],
        source: 'Binance现货主动买卖+Hyperliquid',
        note: '净流入序列为 Binance 现货主动买卖净额（taker buy-sell）；大单净额为双源大额成交筛选合计；资金费率/OI 来自 Hyperliquid',
        updatedAt: Date.now()
      };
      if (!series.length) {
        out.error = '暂不可用';
        out.message = cvd.message || '资金流序列暂不可用';
      }
      return out;
    }).catch(function (e) {
      return unavailable(e.message || '资金流暂不可用', 'Binance现货/Hyperliquid',
        { symbol: sym, available: false, series: [] });
    });
  }

  /* ---------------- 基差（现货-合约价差）+ 资金费率 ---------------- */

  /**
   * getBasis(symbol) -> {symbol,perpMarkPx,perpMidPx,oraclePx,spotPrice,spotBid,spotAsk,
   *   basisUsd(合约-现货),basisPct,oracleBasisPct,funding,fundingPctHourly,fundingPct8h,
   *   fundingAnnualizedPct,premium,premiumPct,binanceFutures:{available,...},
   *   source,updatedAt,note,error?}
   * 现货价来自 Binance 现货镜像；拉不到时 basis 字段 null 并标注暂不可用。
   */
  function getBasis(symbol) {
    var sym = canonicalSymbol(symbol) || rawSymbol(symbol);
    var pair = binanceSpotPair(sym);
    var spotScale = isThousandKCoin(sym) ? 1000 : 1; // kPEPE 合约价为千倍单位，现货价需 ×1000 对齐
    return Promise.all([
      attempt(tickerOf(sym)),
      attempt(fetchJson(BINANCE_SPOT + '/api/v3/ticker/bookTicker?symbol=' + encodeURIComponent(pair),
        { method: 'GET' }, BINANCE_TIMEOUT, 'Binance现货')),
      binanceFutures(sym)
    ]).then(function (res) {
      var hl = res[0].ok ? res[0].data : null;
      var spot = res[1].ok ? res[1].data : null;
      var spotBid = spot ? num(spot.bidPrice) : null;
      var spotAsk = spot ? num(spot.askPrice) : null;
      var spotPrice = (spotBid !== null && spotAsk !== null) ? (spotBid + spotAsk) / 2 : null;
      var perpPx = hl ? (hl.markPx !== null ? hl.markPx : hl.price) : null;
      var spotScaled = spotPrice !== null ? spotPrice * spotScale : null;
      var basisUsd = (perpPx !== null && spotScaled) ? perpPx - spotScaled : null;
      var out = {
        symbol: sym, spotPair: pair, spotScale: spotScale,
        perpMarkPx: hl ? hl.markPx : null, perpMidPx: hl ? hl.midPx : null,
        oraclePx: hl ? hl.oraclePx : null,
        spotPrice: spotPrice, spotBid: spotBid, spotAsk: spotAsk,
        basisUsd: basisUsd,
        basisPct: (basisUsd !== null && spotScaled) ? basisUsd / spotScaled * 100 : null,
        oracleBasisPct: (hl && hl.markPx !== null && hl.oraclePx)
          ? (hl.markPx - hl.oraclePx) / hl.oraclePx * 100 : null,
        funding: hl ? hl.funding : null,
        fundingPctHourly: hl ? hl.fundingPctHourly : null,
        fundingPct8h: hl ? hl.fundingPct8h : null,
        fundingAnnualizedPct: hl ? hl.fundingAnnualizedPct : null,
        premium: hl ? hl.premium : null, premiumPct: hl ? hl.premiumPct : null,
        binanceFutures: res[2],
        source: 'Hyperliquid永续 vs Binance现货 ' + pair,
        note: '基差=Hyperliquid 标记价-Binance 现货中间价；资金费率为 Hyperliquid 每小时费率（8h/年化为换算值）',
        updatedAt: Date.now()
      };
      if (!hl && !spot) {
        out.error = '暂不可用';
        out.message = '基差暂不可用：Hyperliquid 与 Binance 现货均无 ' + sym + ' 数据';
      } else if (!spot) {
        out.error = '暂不可用';
        out.message = 'Binance 现货 ' + pair + ' 暂不可用，基差无法计算（合约侧字段为真实值）';
      } else if (!hl) {
        out.error = '暂不可用';
        out.message = 'Hyperliquid 无 ' + sym + ' 永续合约，基差无法计算（现货字段为真实值）';
      }
      return out;
    }).catch(function (e) { return unavailable(e.message || '基差暂不可用', 'Hyperliquid/Binance现货', { symbol: sym }); });
  }

  /* ---------------- 持仓量变化序列 ----------------
   * Hyperliquid 公开接口无 OI 历史；Binance 合约 OI 历史本环境 451。
   * 策略：先尝试 Binance 合约 openInterestHist（地区可达时为真实序列）；
   * 否则返回本地累积观测序列（每次行情刷新记录真实快照，localStorage 持久化，
   * 明确标注 source='本地累积观测'，从首次打开应用起累积，不回填、不编造）。 */
  var OI_KEY = 'chainradar.oiHistory.v2';
  var oiLastRecordAt = {};
  function readOiStore() {
    try {
      var raw = storage.get(OI_KEY);
      var v = raw ? JSON.parse(raw) : {};
      return (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
    } catch (e) { return {}; }
  }
  function recordOiSnapshot(sym, row) {
    if (!sym || !row || row.openInterestUsd === null) return;
    var now = Date.now();
    if (oiLastRecordAt[sym] && now - oiLastRecordAt[sym] < 60e3) return;
    oiLastRecordAt[sym] = now;
    var store = readOiStore();
    var arr = Array.isArray(store[sym]) ? store[sym] : [];
    var last = arr[arr.length - 1];
    if (!last || now - last[0] >= 55e3) {
      arr.push([now, row.openInterestUsd, row.openInterest, row.price]);
      var cutoff = now - 30 * 86400e3;
      arr = arr.filter(function (x) { return x[0] >= cutoff; }).slice(-2000);
      store[sym] = arr;
      // 只保留最近活跃的 40 个币种，避免 localStorage 膨胀
      var keys = Object.keys(store);
      if (keys.length > 40) {
        keys.sort(function (a, b) {
          var la = store[a][store[a].length - 1], lb = store[b][store[b].length - 1];
          return (lb ? lb[0] : 0) - (la ? la[0] : 0);
        });
        keys.slice(40).forEach(function (k) { delete store[k]; });
      }
      try { storage.set(OI_KEY, JSON.stringify(store)); } catch (e) { /* 容量不足忽略 */ }
    }
  }
  function recordOiSnapshots(rows) {
    // 行情全量刷新时只记录主流币，避免 235 币写爆存储；其余币在被查询时记录
    rows.forEach(function (r) { if (SYMBOLS.indexOf(r.symbol) !== -1) recordOiSnapshot(r.symbol, r); });
  }

  /**
   * getOpenInterestHistory(symbol, opts?) -> {symbol,series:[{time,openInterest,
   *   openInterestUsd,price,changeUsd,changePct}],current,change1hPct,change24hPct,
   *   source,updatedAt,note,error?}
   * opts:{period='1h',limit=48}（Binance 合约口径；本地序列按实际采样返回）
   */
  function getOpenInterestHistory(symbol, opts) {
    opts = opts || {};
    var sym = canonicalSymbol(symbol) || rawSymbol(symbol);
    var pair = binancePair(sym);
    var period = ['5m', '15m', '30m', '1h', '2h', '4h', '6h', '12h', '1d'].indexOf(opts.period) !== -1 ? opts.period : '1h';
    var limit = clampInt(opts.limit, 48, 1, 500);
    var bnP = attempt(fetchJson(BINANCE_FAPI + '/futures/data/openInterestHist?symbol=' +
      encodeURIComponent(pair) + '&period=' + period + '&limit=' + limit,
      { method: 'GET' }, BINANCE_TIMEOUT, 'Binance合约'));
    var hlP = attempt(tickerOf(sym));
    return Promise.all([bnP, hlP]).then(function (res) {
      var hl = res[1].ok ? res[1].data : null;
      if (hl) recordOiSnapshot(hl.symbol, hl);
      var bn = res[0];
      if (bn.ok && Array.isArray(bn.data) && bn.data.length) {
        var series = bn.data.map(function (d) {
          return {
            time: num(d.timestamp), openInterest: num(d.sumOpenInterest),
            openInterestUsd: num(d.sumOpenInterestValue), price: null
          };
        }).filter(function (d) { return d.time !== null; });
        return finishOi(sym, series, 'Binance合约 ' + pair + ' openInterestHist',
          'Binance 合约持仓量历史（' + period + '）', hl);
      }
      var store = readOiStore();
      var local = (store[sym] || []).map(function (x) {
        return { time: x[0], openInterestUsd: num(x[1]), openInterest: num(x[2]), price: num(x[3]) };
      });
      if (local.length) {
        return finishOi(sym, local, '本地累积观测（Hyperliquid 快照）',
          'Hyperliquid 无 OI 历史接口、Binance 合约 OI 历史' +
          (bn.error && bn.error.status === 451 ? '在当前地区受限（HTTP 451）' : '暂不可用') +
          '；序列为本应用打开期间记录的真实 OI 快照（约每分钟一点），不回填历史', hl);
      }
      var out = finishOi(sym, [], 'Hyperliquid', null, hl);
      out.error = '暂不可用';
      out.message = '持仓量变化序列暂不可用：Hyperliquid 无 OI 历史接口，Binance 合约 OI 历史' +
        (bn.error && bn.error.status === 451 ? '在当前地区受限（HTTP 451）' : '请求失败') +
        '；本地累积刚开始，稍后（约1分钟后）将有观测点';
      return out;
    }).catch(function (e) {
      return unavailable(e.message || '持仓量序列暂不可用', 'Hyperliquid/Binance合约', { symbol: sym, series: [] });
    });
  }
  function finishOi(sym, series, source, note, hl) {
    series = series.slice().sort(function (a, b) { return a.time - b.time; });
    for (var i = 0; i < series.length; i++) {
      var prev = i > 0 ? series[i - 1].openInterestUsd : null;
      series[i].changeUsd = (prev !== null && series[i].openInterestUsd !== null)
        ? series[i].openInterestUsd - prev : null;
      series[i].changePct = (prev && series[i].openInterestUsd !== null)
        ? (series[i].openInterestUsd - prev) / prev * 100 : null;
    }
    function changeSince(ms) {
      if (series.length < 2) return null;
      var last = series[series.length - 1];
      var target = last.time - ms, base = null;
      for (var i = 0; i < series.length; i++) {
        if (series[i].time <= target) base = series[i]; else break;
      }
      if (!base || !base.openInterestUsd || last.openInterestUsd === null) return null;
      return (last.openInterestUsd - base.openInterestUsd) / base.openInterestUsd * 100;
    }
    return {
      symbol: sym, series: series,
      current: hl ? { openInterest: hl.openInterest, openInterestUsd: hl.openInterestUsd, price: hl.price } : null,
      change1hPct: changeSince(3600e3), change24hPct: changeSince(86400e3),
      source: source, note: note, updatedAt: Date.now()
    };
  }

  /* ---------------- 清算热力（委托 SmartMoney，估算标注） ---------------- */
  function getLiquidationHeatmap(symbol, opts) {
    var sm = global.SmartMoney;
    if (sm && typeof sm.getLiquidationHeatmap === 'function') {
      return sm.getLiquidationHeatmap(symbol, opts);
    }
    return Promise.resolve(unavailable('清算热力需 SmartMoney 模块（smart.js 未加载）', null,
      { symbol: canonicalSymbol(symbol), estimate: true, buckets: [] }));
  }

  /* ---------------- 信号评分所需字段 ----------------
   * 汇总各真实指标 + 透明规则评分（每项贡献可查，标注非预测、非投资建议）。
   * 缺失指标贡献 0 并在 components 中标注 available:false。 */
  function getSignalInputs(symbol, opts) {
    opts = opts || {};
    var sym = canonicalSymbol(symbol) || rawSymbol(symbol);
    var jobs = [
      attempt(tickerOf(sym)),
      getCVD(sym, { interval: '1h', limit: 24 }),
      getBasis(sym),
      getOrderBook(sym, { depth: 20 }),
      getLargeTrades(sym, 10000, { limit: 200 }),
      getFearGreed(1),
      getOpenInterestHistory(sym, { period: '1h', limit: 48 })
    ];
    if (opts.includeConsensus && global.SmartMoney && global.SmartMoney.getConsensus) {
      jobs.push(attempt(global.SmartMoney.getConsensus(sym, opts.consensusOpts || {})));
    }
    return Promise.all(jobs).then(function (res) {
      var hl = res[0].ok ? res[0].data : null;
      var cvd = res[1], basis = res[2], book = res[3], large = res[4], fng = res[5], oi = res[6];
      var consensus = res[7] && res[7].ok ? res[7].data : null;
      var cvdDeltaRatio = null;
      if (cvd.series && cvd.series.length) {
        var tot = 0, net = 0;
        cvd.series.slice(-6).forEach(function (b) { tot += b.totalUsd || 0; net += b.deltaUsd || 0; });
        cvdDeltaRatio = tot > 0 ? net / tot : null;
      }
      var largeRatio = null;
      if (large.largeBuyUsd != null && (large.largeBuyUsd + large.largeSellUsd) > 0) {
        largeRatio = large.largeNetUsd / (large.largeBuyUsd + large.largeSellUsd);
      }
      var fields = {
        price: hl ? hl.price : null,
        change24hPct: hl ? hl.change24hPct : null,
        volume24hUsd: hl ? hl.volume24hUsd : null,
        fundingPctHourly: hl ? hl.fundingPctHourly : null,
        fundingAnnualizedPct: hl ? hl.fundingAnnualizedPct : null,
        premiumPct: hl ? hl.premiumPct : null,
        basisPct: basis.basisPct != null ? basis.basisPct : null,
        openInterestUsd: hl ? hl.openInterestUsd : null,
        oiChange1hPct: oi.change1hPct != null ? oi.change1hPct : null,
        oiChange24hPct: oi.change24hPct != null ? oi.change24hPct : null,
        cvdUsd24h: cvd.cvdUsd != null ? cvd.cvdUsd : null,
        cvdDeltaRatio6h: cvdDeltaRatio,
        orderBookImbalance: book.imbalance != null ? book.imbalance : null,
        spreadPct: book.spreadPct != null ? book.spreadPct : null,
        largeNetUsd: large.largeNetUsd != null ? large.largeNetUsd : null,
        largeNetRatio: largeRatio,
        fearGreed: fng.value != null ? fng.value : null,
        longShortRatio: basis.binanceFutures ? basis.binanceFutures.longShortRatio : null,
        smartConsensusScore: consensus && consensus.consensusScore != null ? consensus.consensusScore : null,
        smartNetDirection: consensus ? consensus.netDirection : null
      };
      function comp(name, value, score, weight, note) {
        return { name: name, value: value, score: value === null ? null : score, weight: weight, available: value !== null, note: note || null };
      }
      function tanhScore(x, scale) { return Math.tanh(x / scale) * 100; }
      var components = [
        comp('24h涨跌动量', fields.change24hPct, fields.change24hPct !== null ? tanhScore(fields.change24hPct, 5) : null, 0.15),
        comp('CVD主动买卖(6h)', cvdDeltaRatio, cvdDeltaRatio !== null ? tanhScore(cvdDeltaRatio, 0.15) : null, 0.25, 'Binance现货'),
        comp('盘口失衡', fields.orderBookImbalance, fields.orderBookImbalance !== null ? fields.orderBookImbalance * 100 : null, 0.15),
        comp('大单净额比', largeRatio, largeRatio !== null ? largeRatio * 100 : null, 0.15),
        comp('资金费率(反向拥挤)', fields.fundingAnnualizedPct,
          fundingFactorScore(fields.fundingAnnualizedPct), 0.10,
          '扣11%年化中性基准（与smart/analysis一致）；费率极高=多头拥挤，规则上扣分'),
        comp('基差', fields.basisPct, fields.basisPct !== null ? tanhScore(fields.basisPct, 0.3) : null, 0.05),
        comp('恐慌贪婪(反向)', fields.fearGreed,
          fields.fearGreed !== null ? (50 - fields.fearGreed) : null, 0.05, '极度恐慌规则上加分'),
        comp('聪明钱共识', fields.smartConsensusScore, fields.smartConsensusScore, 0.10,
          opts.includeConsensus ? 'SmartMoney 共识分' : '未请求（opts.includeConsensus）')
      ];
      var wSum = 0, sSum = 0;
      components.forEach(function (c) {
        if (c.available && c.score !== null) { wSum += c.weight; sSum += c.score * c.weight; }
      });
      var score = wSum > 0 ? sSum / wSum : null;
      return {
        symbol: sym, fields: fields, components: components,
        score: score,
        scoreLabel: score === null ? '暂不可用'
          : score >= 40 ? '偏多' : score >= 15 ? '略偏多' : score <= -40 ? '偏空' : score <= -15 ? '略偏空' : '中性',
        coverage: wSum,
        note: '规则评分（-100~100）由上述真实指标按固定权重合成，仅供参考，非预测、非投资建议；缺失指标不计入并降低覆盖率',
        sources: {
          hyperliquid: 'Hyperliquid 行情/费率/OI/盘口',
          binanceSpot: 'Binance 现货 CVD/基差/大单',
          fearGreed: fng.source || 'alternative.me',
          binanceFutures: basis.binanceFutures && basis.binanceFutures.available ? 'Binance 合约' : '暂不可用（见 getDerivatives notes）'
        },
        updatedAt: Date.now()
      };
    }).catch(function (e) {
      return unavailable(e.message || '信号字段暂不可用', null, { symbol: sym, fields: {}, components: [], score: null });
    });
  }

  /* ---------------- 格式化 helpers（v1 兼容） ---------------- */
  function withCommas(n, decimals) {
    var s = Math.abs(n).toFixed(decimals);
    var parts = s.split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (n < 0 ? '-' : '') + parts.join('.');
  }
  function trimZero(n, decimals) {
    var s = n.toFixed(decimals);
    if (s.indexOf('.') !== -1) s = s.replace(/0+$/, '').replace(/\.$/, '');
    return s;
  }
  function fmtUsd(v) {
    var n = num(v);
    if (n === null) return '--';
    var sign = n < 0 ? '-' : '', a = Math.abs(n);
    if (a >= 1e8) return sign + '$' + trimZero(a / 1e8, 2) + '亿';
    if (a >= 1e4) return sign + '$' + trimZero(a / 1e4, 1) + '万';
    if (a >= 1) return sign + '$' + withCommas(a, 2);
    if (a === 0) return '$0';
    return sign + '$' + trimZero(a, 4);
  }
  function fmtPrice(v) {
    var n = num(v);
    if (n === null) return '--';
    var a = Math.abs(n);
    if (a >= 100) return withCommas(n, 2);
    if (a >= 1) return trimZero(n, 4);
    if (a >= 0.01) return trimZero(n, 5);
    return trimZero(n, 8);
  }
  function fmtPct(v, decimals) {
    var n = num(v);
    if (n === null) return '--';
    var d = (decimals === undefined ? 2 : decimals);
    return (n > 0 ? '+' : '') + n.toFixed(d) + '%';
  }
  function fmtNum(v) {
    var n = num(v);
    if (n === null) return '--';
    var sign = n < 0 ? '-' : '', a = Math.abs(n);
    if (a >= 1e8) return sign + trimZero(a / 1e8, 2) + '亿';
    if (a >= 1e4) return sign + trimZero(a / 1e4, 1) + '万';
    if (a >= 100) return withCommas(n, 1);
    if (a >= 1) return trimZero(n, 3);
    if (a === 0) return '0';
    return trimZero(n, 6);
  }
  function timeAgoZh(ts) {
    var n = num(ts);
    if (n === null) return '--';
    if (n < 1e12) n = n * 1000;
    var diff = Date.now() - n;
    if (diff < 0) return '刚刚';
    var sec = Math.floor(diff / 1000);
    if (sec < 60) return '刚刚';
    var min = Math.floor(sec / 60);
    if (min < 60) return min + '分钟前';
    var hour = Math.floor(min / 60);
    if (hour < 24) return hour + '小时前';
    var day = Math.floor(hour / 24);
    if (day < 30) return day + '天前';
    var month = Math.floor(day / 30);
    if (month < 12) return month + '个月前';
    return Math.floor(month / 12) + '年前';
  }
  function shortAddr(addr) {
    if (!addr || typeof addr !== 'string') return '--';
    if (addr.length <= 13) return addr;
    return addr.slice(0, 6) + '…' + addr.slice(-4);
  }

  /* ================================================================
   * v3 实时层 + REST 补充
   * 实时推送由 js/ws.js（window.CRWS）提供，须在 data.js 之前引入；
   * 未引入时 REST 全部照常，实时接口返回标注「暂不可用」不编造。
   * 浏览器环境自动启动：HL allMids + Binance 全市场强平流；
   * setFocusSymbol(coin) 订阅该币双源 trades/book/candle/ctx/markPrice。
   * 事件：CRData.on(type,fn) —— status/mids/price/trades/book/candle/
   *       assetCtx/markPrice/liquidation/userFills/userEvents/error/'*'
   * ================================================================ */
  var localBus = (global.CRWS && global.CRWS.createBus) ? global.CRWS.createBus() : null;
  if (!localBus) { // ws.js 未加载时的最小总线（仅本地 emit/on）
    var _handlers = {};
    localBus = {
      on: function (t, fn) { (_handlers[t] = _handlers[t] || []).push(fn);
        return function () { var a = _handlers[t] || []; var i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); }; },
      once: function (t, fn) { var un = localBus.on(t, function (e) { un(); fn(e); }); return un; },
      off: function (t, fn) { if (!fn) { delete _handlers[t]; return; }
        var a = _handlers[t] || []; var i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); },
      emit: function (t, ev) { ev = ev || {}; if (!ev.type) ev.type = t;
        [ _handlers[t], _handlers['*'] ].forEach(function (a) { (a || []).slice().forEach(function (fn) {
          try { fn(ev); } catch (e) {} }); }); return ev; }
    };
  }
  var realtimeBound = false;
  var focusState = { symbol: null, interval: null, unsubscribe: null };
  var watchedAddresses = {}; // addr -> unsubscribe

  function wsClient() { return global.CRWS || null; }
  function bindRealtime() {
    var c = wsClient();
    if (!c || realtimeBound) return !!c;
    realtimeBound = true;
    c.on('*', function (ev) { localBus.emit(ev.type, ev); });
    return true;
  }

  /**
   * startRealtime(opts?) -> {ok, running, stats} 或 {error:'暂不可用',message}
   * opts:{allMids=true, liquidations=true, focusSymbol, interval='1m', binance=true}
   */
  function startRealtime(opts) {
    opts = opts || {};
    var c = wsClient();
    if (!c) {
      return { error: '暂不可用', ok: false,
        message: '实时层未加载：请在 index.html 中于 js/data.js 之前引入 js/ws.js（REST 数据不受影响）' };
    }
    bindRealtime();
    if (!startRealtime._baseSubs) {
      startRealtime._baseSubs = [];
      if (opts.allMids !== false) startRealtime._baseSubs.push(c.subscribeAllMids());
      if (opts.liquidations !== false) startRealtime._baseSubs.push(c.subscribeLiquidations());
    }
    c.start();
    if (opts.focusSymbol) setFocusSymbol(opts.focusSymbol, opts.interval);
    return { ok: true, running: c.isRunning(), stats: c.getStats() };
  }
  function stopRealtime() {
    var c = wsClient();
    if (!c) return { ok: false, error: '暂不可用', message: '实时层未加载（js/ws.js）' };
    c.stop();
    return { ok: true, running: false, stats: c.getStats() };
  }
  /** 切换关注币种（双源 trades/l2Book/candle/activeAssetCtx + aggTrade/depth20/kline/markPrice） */
  function setFocusSymbol(symbol, interval) {
    var c = wsClient();
    if (!c) return { error: '暂不可用', ok: false, message: '实时层未加载：请先引入 js/ws.js' };
    bindRealtime();
    var sym = canonicalSymbol(symbol) || rawSymbol(symbol);
    if (!sym) return { error: '暂不可用', ok: false, message: '币种不能为空' };
    var iv = INTERVALS[interval] ? interval : '1m';
    if (focusState.symbol === sym && focusState.interval === iv && focusState.unsubscribe) {
      return { ok: true, symbol: sym, interval: iv, unchanged: true };
    }
    if (focusState.unsubscribe) focusState.unsubscribe();
    focusState = { symbol: sym, interval: iv, unsubscribe: c.watchSymbol(sym, { interval: iv }) };
    if (!c.isRunning()) c.start();
    return { ok: true, symbol: sym, interval: iv,
      streams: ['hyperliquid:trades/l2Book/candle/activeAssetCtx',
        'binance-futures:aggTrade/depth20@100ms/kline_' + iv + '/markPrice@1s'] };
  }
  /** 关注地址实时成交/事件（HL userFills+userEvents）；返回 {ok,address} 或标注错误 */
  function watchAddress(address) {
    var c = wsClient();
    if (!c) return { error: '暂不可用', ok: false, message: '实时层未加载：请先引入 js/ws.js' };
    if (!c.isAddress(address)) return { error: '暂不可用', ok: false, message: '地址格式无效（需 0x 开头 40 位十六进制）' };
    var addr = address.trim().toLowerCase();
    bindRealtime();
    if (!watchedAddresses[addr]) watchedAddresses[addr] = c.watchAddress(addr);
    if (!c.isRunning()) c.start();
    return { ok: true, address: addr, watched: Object.keys(watchedAddresses) };
  }
  function unwatchAddress(address) {
    var addr = String(address || '').trim().toLowerCase();
    if (watchedAddresses[addr]) { watchedAddresses[addr](); delete watchedAddresses[addr]; }
    return { ok: true, watched: Object.keys(watchedAddresses) };
  }
  /**
   * getRealtimeStats() -> {running, sources:{'hyperliquid':{state,degraded,note,
   *   lastMsgAt,lastMsgAgeMs,lastLatencyMs,avgLatencyMs,msgCount,reconnects,
   *   subscriptions:[...]}, 'binance-futures':{...}}, batcher, focus, watchedAddresses}
   * ws.js 未加载时 {error:'暂不可用', running:false, message}。
   */
  function getRealtimeStats() {
    var c = wsClient();
    if (!c) return { error: '暂不可用', running: false,
      message: '实时层未加载：请在 index.html 中于 js/data.js 之前引入 js/ws.js', sources: {} };
    var s = c.getStats();
    s.focus = { symbol: focusState.symbol, interval: focusState.interval };
    s.watchedAddresses = Object.keys(watchedAddresses);
    return s;
  }
  function getLivePrice(symbol, maxAgeMs) {
    var c = wsClient();
    if (!c) return null;
    return c.getLivePrice(canonicalSymbol(symbol) || rawSymbol(symbol), maxAgeMs == null ? 15000 : maxAgeMs);
  }

  /* ---------------- 通用 REST 缓存 + 去重 ---------------- */
  var restCache = {}; // key -> {at, ttl, value, inflight}
  function cachedRequest(key, ttlMs, producer) {
    var now = Date.now();
    var entry = restCache[key];
    if (entry && entry.value !== undefined && now - entry.at < ttlMs) {
      return Promise.resolve(entry.value);
    }
    if (entry && entry.inflight) return entry.inflight;
    var p = Promise.resolve().then(producer).then(function (v) {
      restCache[key] = { at: Date.now(), ttl: ttlMs, value: v, inflight: null };
      return v;
    }, function (e) {
      if (restCache[key]) restCache[key].inflight = null;
      throw e;
    });
    restCache[key] = { at: entry ? entry.at : 0, ttl: ttlMs,
      value: entry ? entry.value : undefined, inflight: p };
    return p;
  }

  /* ---------------- 排行榜（基于全币种真实行情） ---------------- */
  /**
   * getRankings(opts?) -> {by, rows:[ticker...], source, updatedAt, error?}
   * opts.by: 'gainers'|'losers'|'volume24hUsd'|'fundingAbs'|'fundingHigh'|
   *          'fundingLow'|'openInterestUsd'|'change24hPct'（默认 volume24hUsd）
   * opts.limit 默认 20；opts.minVolumeUsd 过滤低流动性（涨跌榜默认 100万）。
   */
  function getRankings(opts) {
    opts = opts || {};
    var by = opts.by || 'volume24hUsd';
    var limit = clampInt(opts.limit, 20, 1, 235);
    return getTickers({ includeDelisted: false }).then(function (rows) {
      if (rows.error) return unavailable(rows.message || '排行榜暂不可用', 'Hyperliquid', { by: by, rows: [] });
      var minVol = num(opts.minVolumeUsd);
      if (minVol === null && (by === 'gainers' || by === 'losers')) minVol = 1e6;
      var pool = rows.filter(function (r) {
        return minVol === null || (r.volume24hUsd || 0) >= minVol;
      });
      var keyFn = {
        gainers: function (r) { return r.change24hPct; },
        losers: function (r) { return r.change24hPct; },
        change24hPct: function (r) { return r.change24hPct; },
        volume24hUsd: function (r) { return r.volume24hUsd; },
        openInterestUsd: function (r) { return r.openInterestUsd; },
        fundingAbs: function (r) { return r.funding === null ? null : Math.abs(r.funding); },
        fundingHigh: function (r) { return r.funding; },
        fundingLow: function (r) { return r.funding; }
      }[by] || function (r) { return r.volume24hUsd; };
      var asc = (by === 'losers' || by === 'fundingLow');
      pool = pool.filter(function (r) { return keyFn(r) !== null && keyFn(r) !== undefined; });
      pool.sort(function (a, b) { return asc ? keyFn(a) - keyFn(b) : keyFn(b) - keyFn(a); });
      return { by: by, rows: pool.slice(0, limit), total: pool.length,
        minVolumeUsd: minVol, source: 'Hyperliquid 全币种行情', updatedAt: rows.updatedAt || Date.now() };
    });
  }

  /* ---------------- 资金费率历史（分页） ---------------- */
  /**
   * getFundingHistory(symbol, opts?) -> {symbol, rows:[{time,fundingRate,
   *   fundingPctHourly,premium}], source, updatedAt, error?}
   * opts:{startTime, endTime, days=7}；按 20 天窗口分页（HL 每小时一条）。
   */
  function getFundingHistory(symbol, opts) {
    opts = opts || {};
    var sym = canonicalSymbol(symbol) || rawSymbol(symbol);
    var end = num(opts.endTime) || Date.now();
    var start = num(opts.startTime) || (end - clampInt(opts.days, 7, 1, 365) * 86400e3);
    var cacheKey = 'funding|' + sym + '|' + Math.floor(start / 3600e3) + '|' + Math.floor(end / 3600e3);
    return cachedRequest(cacheKey, 60000, function () {
      var windows = [];
      var W = 20 * 86400e3;
      for (var t = start; t < end && windows.length < 20; t += W) {
        windows.push({ start: t, end: Math.min(end, t + W) });
      }
      return mapLimit(windows, 3, function (w) {
        return hlPost({ type: 'fundingHistory', coin: sym,
          startTime: Math.floor(w.start), endTime: Math.floor(w.end) });
      }).then(function (results) {
        var byTime = {}, rows = [], anyOk = false, lastErr = null;
        results.forEach(function (r) {
          if (!r.ok) { lastErr = r.error; return; }
          anyOk = true;
          (Array.isArray(r.value) ? r.value : []).forEach(function (f) {
            var time = num(f.time);
            if (time === null || byTime[time]) return;
            byTime[time] = true;
            var rate = num(f.fundingRate);
            rows.push({ time: time, fundingRate: rate,
              fundingPctHourly: rate !== null ? rate * 100 : null,
              fundingAnnualizedPct: rate !== null ? rate * 24 * 365 * 100 : null,
              premium: num(f.premium) });
          });
        });
        rows.sort(function (a, b) { return a.time - b.time; });
        if (!anyOk) {
          return unavailable('资金费率历史暂不可用：' + ((lastErr && lastErr.message) || '请求失败'),
            'Hyperliquid', { symbol: sym, rows: [] });
        }
        return { symbol: sym, rows: rows, total: rows.length,
          source: 'Hyperliquid fundingHistory', updatedAt: Date.now() };
      });
    }).catch(function (e) {
      return unavailable(e.message || '资金费率历史暂不可用', 'Hyperliquid', { symbol: sym, rows: [] });
    });
  }

  /* ---------------- 持仓量快照 ---------------- */
  /** getOpenInterest(symbol) -> {symbol,openInterest,openInterestUsd,price,
   *   funding,...,live:boolean,source,updatedAt,error?} 优先 WS ctx 新鲜值 */
  function getOpenInterest(symbol) {
    var sym = canonicalSymbol(symbol) || rawSymbol(symbol);
    var c = wsClient();
    var liveCtx = c ? c.getLiveCtx(sym) : null;
    if (liveCtx && Date.now() - liveCtx.updatedAt < 15000) {
      return Promise.resolve({ symbol: sym, openInterest: liveCtx.openInterest,
        openInterestUsd: liveCtx.openInterestUsd, price: liveCtx.price,
        funding: liveCtx.funding, fundingPctHourly: liveCtx.fundingPctHourly,
        live: true, source: 'Hyperliquid WS activeAssetCtx', updatedAt: liveCtx.updatedAt });
    }
    return attempt(tickerOf(sym)).then(function (r) {
      var hl = r.ok ? r.data : null;
      if (!hl) return unavailable('持仓量暂不可用：Hyperliquid 无 ' + sym + ' 合约数据',
        'Hyperliquid', { symbol: sym, openInterest: null, openInterestUsd: null });
      return { symbol: hl.symbol, openInterest: hl.openInterest,
        openInterestUsd: hl.openInterestUsd, price: hl.price, funding: hl.funding,
        fundingPctHourly: hl.fundingPctHourly, live: false,
        source: 'Hyperliquid metaAndAssetCtxs', updatedAt: hl.updatedAt };
    });
  }

  /* ---------------- 地址持仓 / 成交 / 挂单（REST） ---------------- */
  function validAddressOrNull(a) {
    return (typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a.trim()))
      ? a.trim().toLowerCase() : null;
  }
  /**
   * getAddressState(address, opts?) -> {address, accountValueUsd, withdrawableUsd,
   *   totalMarginUsedUsd, totalNtlPosUsd, longNtlUsd, shortNtlUsd, netNtlUsd,
   *   positions:[{coin,size,side,entryPx,positionValueUsd,unrealizedPnlUsd,
   *     returnOnEquityPct,liquidationPx,leverage,leverageType,marginUsedUsd}],
   *   spotBalances?, source, updatedAt, error?}
   * opts:{spot:true} 附带现货余额。缓存 5 秒。
   */
  function getAddressState(address, opts) {
    opts = opts || {};
    var addr = validAddressOrNull(address);
    if (!addr) return Promise.resolve(unavailable('地址格式无效（需 0x 开头 40 位十六进制）', null,
      { address: address || null, positions: [] }));
    return cachedRequest('addrState|' + addr + '|' + (opts.spot ? 1 : 0), 5000, function () {
      var jobs = [hlPost({ type: 'clearinghouseState', user: addr })];
      if (opts.spot) jobs.push(attempt(hlPost({ type: 'spotClearinghouseState', user: addr })));
      return Promise.all(jobs).then(function (res) {
        var d = res[0] || {};
        var positions = (Array.isArray(d.assetPositions) ? d.assetPositions : []).map(function (ap) {
          var p = (ap && ap.position) || {};
          var size = num(p.szi);
          return {
            coin: p.coin || null, size: size,
            side: size === null ? null : (size > 0 ? 'long' : (size < 0 ? 'short' : 'flat')),
            entryPx: num(p.entryPx), positionValueUsd: num(p.positionValue),
            unrealizedPnlUsd: num(p.unrealizedPnl),
            returnOnEquityPct: num(p.returnOnEquity) !== null ? num(p.returnOnEquity) * 100 : null,
            liquidationPx: num(p.liquidationPx),
            leverage: p.leverage ? num(p.leverage.value) : null,
            leverageType: p.leverage ? (p.leverage.type || null) : null,
            marginUsedUsd: num(p.marginUsed),
            cumFundingUsd: p.cumFunding ? num(p.cumFunding.allTime) : null
          };
        }).filter(function (p) { return p.coin && p.size; });
        var longNtl = 0, shortNtl = 0;
        positions.forEach(function (p) {
          var v = Math.abs(p.positionValueUsd || 0);
          if (p.side === 'long') longNtl += v; else if (p.side === 'short') shortNtl += v;
        });
        var ms = d.marginSummary || {}, cms = d.crossMarginSummary || {};
        var out = {
          address: addr,
          accountValueUsd: num(ms.accountValue),
          crossAccountValueUsd: num(cms.accountValue),
          totalMarginUsedUsd: num(ms.totalMarginUsed),
          totalNtlPosUsd: num(ms.totalNtlPos),
          totalRawUsd: num(ms.totalRawUsd),
          withdrawableUsd: num(d.withdrawable),
          longNtlUsd: longNtl, shortNtlUsd: shortNtl, netNtlUsd: longNtl - shortNtl,
          positions: positions, positionCount: positions.length,
          time: num(d.time), source: 'Hyperliquid clearinghouseState', updatedAt: Date.now()
        };
        if (opts.spot) {
          var sp = res[1];
          out.spotBalances = (sp && sp.ok && sp.data && Array.isArray(sp.data.balances))
            ? sp.data.balances.map(function (b) {
                return { coin: b.coin, total: num(b.total), hold: num(b.hold), entryNtl: num(b.entryNtl) };
              })
            : null;
          if (!out.spotBalances) out.spotNote = '现货余额暂不可用';
        }
        return out;
      });
    }).catch(function (e) {
      return unavailable('地址持仓暂不可用：' + (e.message || '请求失败'), 'Hyperliquid',
        { address: addr, positions: [] });
    });
  }
  /**
   * getAddressFills(address, opts?) -> {address, fills:[{time,coin,side,dir,px,sz,
   *   sizeUsd,closedPnlUsd,feeUsd,hash,oid,tid,crossed}], total, source, updatedAt, error?}
   * opts:{startTime,endTime,limit=500(上限10000分页),aggregateByTime}
   * 无 startTime 用 userFills（最近成交）；有则 userFillsByTime 向前分页去重。
   */
  function getAddressFills(address, opts) {
    opts = opts || {};
    var addr = validAddressOrNull(address);
    if (!addr) return Promise.resolve(unavailable('地址格式无效（需 0x 开头 40 位十六进制）', null,
      { address: address || null, fills: [] }));
    var limit = clampInt(opts.limit, 500, 1, 10000);
    var start = num(opts.startTime), end = num(opts.endTime) || Date.now();
    function normFill(f) {
      var px = num(f.px), sz = num(f.sz);
      return { time: num(f.time), coin: f.coin || null,
        side: f.side === 'B' ? 'buy' : (f.side === 'A' ? 'sell' : (f.side || null)),
        dir: f.dir || null, px: px, sz: sz,
        sizeUsd: (px !== null && sz !== null) ? px * sz : null,
        startPosition: num(f.startPosition), closedPnlUsd: num(f.closedPnl),
        feeUsd: num(f.fee), feeToken: f.feeToken || null, hash: f.hash || null,
        oid: f.oid != null ? f.oid : null, tid: f.tid != null ? f.tid : null,
        crossed: !!f.crossed, cloid: f.cloid || null };
    }
    function page(endTime, acc, seen, pagesLeft) {
      var body = start !== null
        ? { type: 'userFillsByTime', user: addr, startTime: Math.floor(start),
            endTime: Math.floor(endTime), aggregateByTime: !!opts.aggregateByTime }
        : { type: 'userFills', user: addr, aggregateByTime: !!opts.aggregateByTime };
      return hlPost(body, 20000).then(function (data) {
        var rows = (Array.isArray(data) ? data : []).map(normFill)
          .filter(function (f) { return f.time !== null; });
        var added = 0, oldest = null;
        rows.forEach(function (f) {
          var id = (f.tid != null ? 't' + f.tid : f.time + ':' + f.coin + ':' + f.px + ':' + f.sz);
          if (oldest === null || f.time < oldest) oldest = f.time;
          if (seen[id]) return;
          seen[id] = true; acc.push(f); added++;
        });
        if (start === null || acc.length >= limit || pagesLeft <= 1 ||
            rows.length < 100 || oldest === null || oldest <= start || added === 0) {
          return acc;
        }
        return page(oldest - 1, acc, seen, pagesLeft - 1);
      });
    }
    return page(end, [], {}, 6).then(function (fills) {
      fills.sort(function (a, b) { return b.time - a.time; });
      fills = fills.slice(0, limit);
      return { address: addr, fills: fills, total: fills.length,
        source: 'Hyperliquid ' + (start !== null ? 'userFillsByTime' : 'userFills'),
        updatedAt: Date.now() };
    }).catch(function (e) {
      return unavailable('地址成交暂不可用：' + (e.message || '请求失败'), 'Hyperliquid',
        { address: addr, fills: [] });
    });
  }
  /** getAddressOrders(address) -> {address, orders:[{coin,side,limitPx,size,origSize,oid,timestamp,orderType,reduceOnly}], source, updatedAt, error?} */
  function getAddressOrders(address) {
    var addr = validAddressOrNull(address);
    if (!addr) return Promise.resolve(unavailable('地址格式无效（需 0x 开头 40 位十六进制）', null,
      { address: address || null, orders: [] }));
    return cachedRequest('addrOrders|' + addr, 5000, function () {
      return attempt(hlPost({ type: 'frontendOpenOrders', user: addr })).then(function (r) {
        if (r.ok && Array.isArray(r.data)) return { rows: r.data, kind: 'frontendOpenOrders' };
        return hlPost({ type: 'openOrders', user: addr }).then(function (d) {
          return { rows: Array.isArray(d) ? d : [], kind: 'openOrders' };
        });
      }).then(function (res) {
        var orders = res.rows.map(function (o) {
          return { coin: o.coin || null,
            side: o.side === 'B' ? 'buy' : (o.side === 'A' ? 'sell' : (o.side || null)),
            limitPx: num(o.limitPx), size: num(o.sz), origSize: num(o.origSz),
            oid: o.oid != null ? o.oid : null, timestamp: num(o.timestamp),
            orderType: o.orderType || null, reduceOnly: !!o.reduceOnly,
            triggerPx: num(o.triggerPx), isTrigger: !!o.isTrigger, cloid: o.cloid || null };
        });
        return { address: addr, orders: orders, total: orders.length,
          source: 'Hyperliquid ' + res.kind, updatedAt: Date.now() };
      });
    }).catch(function (e) {
      return unavailable('地址挂单暂不可用：' + (e.message || '请求失败'), 'Hyperliquid',
        { address: addr, orders: [] });
    });
  }

  /* ---------------- 多源聚合价格 ---------------- */
  function localComputeAggregate(samples) { // ws.js 缺失时的同口径兜底
    if (global.CRWS && global.CRWS.computeAggregate) return global.CRWS.computeAggregate(samples);
    var used = [], excluded = [];
    (samples || []).forEach(function (s) {
      var p = s ? num(s.price) : null;
      if (!s || p === null || p <= 0) { excluded.push({ source: (s && s.source) || 'unknown', reason: '无有效价格', stale: !!(s && s.stale), ageMs: s && s.ageMs != null ? s.ageMs : null }); return; }
      if (s.stale) { excluded.push({ source: s.source, reason: '数据过期' + (s.ageMs != null ? '（' + Math.round(s.ageMs) + 'ms）' : ''), stale: true, ageMs: s.ageMs != null ? s.ageMs : null, at: s.at != null ? s.at : null }); return; }
      used.push({ source: s.source, price: p, weight: num(s.weight) > 0 ? num(s.weight) : 1, ageMs: s.ageMs != null ? s.ageMs : null, stale: false, at: s.at != null ? s.at : null });
    });
    if (!used.length) return { price: null, median: null, weightedMean: null, spreadPct: null, used: [], excluded: excluded, method: '无可用来源，未聚合' };
    var sorted = used.map(function (u) { return u.price; }).sort(function (a, b) { return a - b; });
    var mid = Math.floor(sorted.length / 2);
    var median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    var wSum = 0, acc = 0;
    used.forEach(function (u) { wSum += u.weight; acc += u.price * u.weight; });
    var wm = acc / wSum;
    used.forEach(function (u) { u.weight = u.weight / wSum; });
    return { price: wm, median: median, weightedMean: wm,
      spreadPct: median > 0 ? (sorted[sorted.length - 1] - sorted[0]) / median * 100 : null,
      used: used, excluded: excluded, method: '多源加权均价（权重见 used），median 为中位价' };
  }
  /**
   * getAggregatedPrice(symbol, opts?) -> {symbol, price(加权), median, weightedMean,
   *   spreadPct, used:[{source,price,weight,ageMs}], excluded:[{source,reason}],
   *   method, source, updatedAt, error?}
   * 来源与权重：Hyperliquid(WS mid 优先，否则 REST) 0.45 / Binance合约
   * (WS markPrice 优先，否则 REST premiumIndex) 0.35 / Binance现货中间价 0.20。
   * WS 样本超过 opts.maxAgeMs（默认 15s）标 stale 剔除并回退该源 REST
   * 补位（v3.6，旧版过期 WS 会挡住 REST）；地区受限源自动剔除标注。
   * used/excluded 每项带 stale 与 ageMs，副源旧数据一眼可见。
   */
  function getAggregatedPrice(symbol, opts) {
    opts = opts || {};
    var sym = canonicalSymbol(symbol) || rawSymbol(symbol);
    var maxAge = clampInt(opts.maxAgeMs, 15000, 1000, 300000);
    var pair = binancePair(sym);            // 合约对（kPEPE -> 1000PEPEUSDT）
    var spotPair = binanceSpotPair(sym);    // 现货对（kPEPE -> PEPEUSDT）
    var spotScale = isThousandKCoin(sym) ? 1000 : 1;
    var c = wsClient();
    var wsSamples = c ? c.getLivePricesBySource(sym) : [];
    function wsSample(sourceName) {
      for (var i = 0; i < wsSamples.length; i++) {
        if (wsSamples[i].source === sourceName) return wsSamples[i];
      }
      return null;
    }
    var hlWs = wsSample('hyperliquid'), bnWs = wsSample('binance-futures');
    var hlWsFresh = hlWs && hlWs.ageMs <= maxAge;
    var bnWsFresh = bnWs && bnWs.ageMs <= maxAge;
    var jobs = [
      hlWsFresh ? Promise.resolve(null) : attempt(tickerOf(sym)),
      bnWsFresh ? Promise.resolve(null)
        : attempt(fetchJson(BINANCE_FAPI + '/fapi/v1/premiumIndex?symbol=' + encodeURIComponent(pair),
            { method: 'GET' }, BINANCE_TIMEOUT, 'Binance合约')),
      attempt(fetchJson(BINANCE_SPOT + '/api/v3/ticker/bookTicker?symbol=' + encodeURIComponent(spotPair),
        { method: 'GET' }, BINANCE_TIMEOUT, 'Binance现货'))
    ];
    return Promise.all(jobs).then(function (res) {
      var samples = [];
      if (hlWs && !hlWsFresh) { // 过期 WS 样本：标 stale 进 excluded，REST 补位
        samples.push({ source: 'Hyperliquid WS mid', price: hlWs.price, weight: 0.45,
          ageMs: hlWs.ageMs, at: hlWs.at, stale: true });
      }
      if (hlWsFresh) {
        samples.push({ source: 'Hyperliquid WS mid', price: hlWs.price, weight: 0.45,
          ageMs: hlWs.ageMs, at: hlWs.at, stale: false });
      } else if (res[0] && res[0].ok && res[0].data) {
        var hlRestAge = Date.now() - (res[0].data.updatedAt || Date.now());
        samples.push({ source: 'Hyperliquid REST', price: res[0].data.price, weight: 0.45,
          ageMs: hlRestAge, at: res[0].data.updatedAt || null, stale: hlRestAge > maxAge });
      } else if (!hlWs) {
        samples.push({ source: 'Hyperliquid', price: null, weight: 0.45 });
      }
      if (bnWs && !bnWsFresh) {
        samples.push({ source: 'Binance合约 WS markPrice', price: bnWs.price, weight: 0.35,
          ageMs: bnWs.ageMs, at: bnWs.at, stale: true });
      }
      if (bnWsFresh) {
        samples.push({ source: 'Binance合约 WS markPrice', price: bnWs.price, weight: 0.35,
          ageMs: bnWs.ageMs, at: bnWs.at, stale: false });
      } else if (res[1] && res[1].ok && res[1].data) {
        samples.push({ source: 'Binance合约 REST markPrice', price: num(res[1].data.markPrice), weight: 0.35, ageMs: 0 });
      } else if (!bnWs) {
        var bnErr = res[1] && res[1].error;
        samples.push({ source: 'Binance合约' + (bnErr && bnErr.status === 451 ? '（地区受限 HTTP 451）' : '（暂不可用）'),
          price: null, weight: 0.35 });
      }
      var spot = res[2] && res[2].ok ? res[2].data : null;
      var spotMid = spot && num(spot.bidPrice) !== null && num(spot.askPrice) !== null
        ? (num(spot.bidPrice) + num(spot.askPrice)) / 2 : null;
      samples.push({ source: 'Binance现货中间价 ' + spotPair + (spotScale > 1 ? '×' + spotScale : ''),
        price: spotMid !== null ? spotMid * spotScale : null, weight: 0.20,
        ageMs: spotMid !== null ? 0 : null, stale: false });
      var agg = localComputeAggregate(samples);
      agg.symbol = sym;
      agg.source = agg.used.map(function (u) { return u.source; }).join(' + ') || null;
      agg.updatedAt = Date.now();
      if (agg.price === null) {
        agg.error = '暂不可用';
        agg.message = '聚合价格暂不可用：全部来源无有效价格（见 excluded）';
      }
      return agg;
    }).catch(function (e) {
      return unavailable(e.message || '聚合价格暂不可用', null, { symbol: sym, price: null, used: [], excluded: [] });
    });
  }

  /* ---------------- v1 兼容层 CRData（旧语义：失败抛中文错误） ---------------- */
  function getPrices(force) {
    return loadTickers(!!force).then(function (c) {
      var out = {};
      SYMBOLS.forEach(function (sym) { if (c.bySymbol[sym]) out[sym] = c.bySymbol[sym]; });
      if (!Object.keys(out).length) throw makeError('NO_DATA', '未获取到任何币种行情', 'Hyperliquid');
      CRData.lastPricesAt = c.at;
      return out;
    });
  }
  function getCandles(symbol, interval, limit) {
    if (!INTERVALS[interval]) {
      return Promise.reject(makeError('BAD_INTERVAL',
        '不支持的 K 线周期：' + interval + '（支持 ' + Object.keys(INTERVALS).join('/') + '）', null));
    }
    var lim = clampInt(limit, 200, 1, 20000);
    return getKlines(symbol, interval, lim).then(function (rows) {
      if (rows.error) throw makeError('NO_DATA', rows.message || 'K线暂不可用', rows.source);
      return rows.map(function (c) { return { t: c.t, o: c.o, h: c.h, l: c.l, c: c.c, v: c.v }; });
    });
  }
  function getLiquidations(symbol) {
    // v3：Binance 合约 WS !forceOrder@arr 实时强平缓冲（真实推送；地区受限时为空）
    var _c = wsClient();
    var _sym = symbol ? (canonicalSymbol(symbol) || rawSymbol(symbol)) : null;
    var _rows = _c ? _c.getLiquidations(_sym, 200) : [];
    if (_rows.length) {
      var _longUsd = 0, _shortUsd = 0;
      _rows.forEach(function (r) {
        if (r.side === 'long') _longUsd += r.sizeUsd || 0;
        else if (r.side === 'short') _shortUsd += r.sizeUsd || 0;
      });
      return Promise.resolve({
        available: true, symbol: _sym, rows: _rows, total: _rows.length,
        longLiquidatedUsd: _longUsd, shortLiquidatedUsd: _shortUsd,
        source: 'Binance合约 WS !forceOrder@arr（实时累积，应用打开后开始）',
        updatedAt: Date.now(),
        note: '仅含本应用运行期间收到的强平推送，非全历史；Hyperliquid 不提供爆仓查询'
      });
    }
    var _bnState = _c ? _c.getStats().sources['binance-futures'] : null;
    return Promise.resolve({
      available: false,
      rows: [],
      wsState: _bnState ? _bnState.state : '未加载实时层',
      wsNote: _bnState ? _bnState.note : '请在 index.html 中于 js/data.js 之前引入 js/ws.js',
      symbol: String(symbol || '').trim().toUpperCase() || null,
      reason: '暂无可用的免费全市场爆仓数据源：Hyperliquid 公共接口不提供爆仓查询，' +
        'Binance 强平接口在当前地区受限（HTTP 451），CoinGlass 需要 API Key。' +
        '可用 SmartMoney.getLiquidationHeatmap 查看基于聪明钱持仓强平价的估算分布（标注估算）。'
    });
  }

  var DataAPI = {
    SYMBOLS: SYMBOLS.slice(),
    MAJORS: MAJORS.slice(),
    INTERVALS: Object.keys(INTERVALS),
    getTickers: getTickers,
    getKlines: getKlines,
    getDerivatives: getDerivatives,
    getLargeTrades: getLargeTrades,
    getOrderBook: getOrderBook,
    getFearGreed: getFearGreed,
    searchSymbols: searchSymbols,
    getFundFlow: getFundFlow,
    getSourceHealth: getSourceHealth, resetPoolCaches: resetPoolCaches,
    getCircuitSnapshot: circuitSnapshot, /* v3.11 源熔断状态（面板/自测） */
    // 机构级扩展
    getCVD: getCVD,
    getBasis: getBasis,
    getOpenInterestHistory: getOpenInterestHistory,
    getLiquidationHeatmap: getLiquidationHeatmap,
    getSignalInputs: getSignalInputs,
    // v3 实时层
    on: localBus.on, once: localBus.once, off: localBus.off, emit: localBus.emit,
    startRealtime: startRealtime, stopRealtime: stopRealtime,
    setFocusSymbol: setFocusSymbol, watchAddress: watchAddress, unwatchAddress: unwatchAddress,
    getRealtimeStats: getRealtimeStats, getLivePrice: getLivePrice,
    getAggregatedPrice: getAggregatedPrice,
    // v3 REST 补充
    getRankings: getRankings, getFundingHistory: getFundingHistory,
    getOpenInterest: getOpenInterest,
    getAddressState: getAddressState, getAddressFills: getAddressFills,
    getAddressOrders: getAddressOrders, getLiquidations: getLiquidations,
    // 工具
    canonicalSymbol: canonicalSymbol,
    fmtUsd: fmtUsd, fmtPrice: fmtPrice, fmtPct: fmtPct, fmtNum: fmtNum,
    timeAgoZh: timeAgoZh, shortAddr: shortAddr
  };

  var CRData = {
    SYMBOLS: SYMBOLS.slice(),
    INTERVALS: Object.keys(INTERVALS),
    lastPricesAt: null,
    getPrices: getPrices,
    getCandles: getCandles,
    getFearGreed: function () {
      return getFearGreed(1).then(function (r) {
        if (r.error) throw makeError('NO_DATA', r.message || '恐慌贪婪指数暂不可用', 'alternative.me');
        return { value: r.value, labelZh: r.labelZh, labelEn: r.labelEn, updatedAt: r.updatedAt };
      });
    },
    getDerivatives: function (symbol) {
      return getDerivatives(symbol).then(function (r) {
        if (r.error && r.price == null) throw makeError('NO_DATA', r.message || '合约数据暂不可用', 'Hyperliquid');
        r.sources = {
          hyperliquid: 'Hyperliquid metaAndAssetCtxs',
          binance: r.binance && r.binance.available ? 'Binance 合约 premiumIndex / 多空比' : 'Binance 不可用（见 notes）'
        };
        return r;
      });
    },
    getLargeTrades: function (symbol, minUsd) {
      return getLargeTrades(symbol, minUsd == null ? 10000 : minUsd, { binance: false }).then(function (rows) {
        if (rows.error) throw makeError('NO_DATA', rows.message || '大额成交暂不可用', 'Hyperliquid');
        return rows;
      });
    },
    getLiquidations: getLiquidations,
    // v3：事件总线 + 实时层（与 DataAPI 同口径）
    on: localBus.on, once: localBus.once, off: localBus.off, emit: localBus.emit,
    startRealtime: startRealtime, stopRealtime: stopRealtime,
    setFocusSymbol: setFocusSymbol, watchAddress: watchAddress, unwatchAddress: unwatchAddress,
    getRealtimeStats: getRealtimeStats, getLivePrice: getLivePrice,
    getAggregatedPrice: getAggregatedPrice,
    getRankings: getRankings, getFundingHistory: getFundingHistory,
    getOpenInterest: getOpenInterest,
    getAddressState: getAddressState, getAddressFills: getAddressFills,
    getAddressOrders: getAddressOrders,
    getTickers: getTickers, getKlines: getKlines, getOrderBook: getOrderBook,
    searchSymbols: searchSymbols, getFundFlow: getFundFlow, getCVD: getCVD,
    getBasis: getBasis, getOpenInterestHistory: getOpenInterestHistory,
    canonicalSymbol: canonicalSymbol,
    fmtUsd: fmtUsd, fmtPrice: fmtPrice, fmtPct: fmtPct, fmtNum: fmtNum,
    timeAgoZh: timeAgoZh, shortAddr: shortAddr
  };

  global.DataAPI = DataAPI;
  global.CRData = CRData;
  DataAPI.version = '3.14';
  CRData.version = '3.14';
  // 浏览器/WebView 自动启动实时层（allMids + 全市场强平）；Node 测试环境不自动连。
  // 如需禁用：引入 data.js 前设置 window.CR_DISABLE_AUTOSTART = true。
  if (typeof window !== 'undefined' && typeof WebSocket === 'function' &&
      global.CRWS && !global.CR_DISABLE_AUTOSTART) {
    setTimeout(function () { try { startRealtime(); } catch (e) { /* REST 不受影响 */ } }, 0);
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = DataAPI;
    module.exports.CRData = CRData;
    module.exports._test = { computeAggregate: localComputeAggregate, cachedRequest: cachedRequest,
      parseBinance24hr: parseBinance24hr, parseOkxTickers: parseOkxTickers,
      parseBybitTickers: parseBybitTickers, mergePools: mergePools,
      fetchWithFailover: fetchWithFailover, getSourceHealth: getSourceHealth, ENDPOINTS: ENDPOINTS,
      symbolVariants: symbolVariants, okxBar: okxBar, bybitInterval: bybitInterval,
      parseOkxCandles: parseOkxCandles, parseBybitCandles: parseBybitCandles,
      parseBinanceCandles: parseBinanceCandles, parseGateCandles: parseGateCandles, gateInterval: gateInterval, mexcInterval: mexcInterval, klineSourceAttempts: klineSourceAttempts,
      gateKey: gateKey, gateKeyNoRange: gateKeyNoRange, gateTtl: gateTtl, gateCheck: gateCheck,
      gateOnError: gateOnError, gateOnSuccess: gateOnSuccess, gateStats: gateStats, fetchJson: fetchJson,
      gateRun: gateRun, gateBlockedError: gateBlockedError,
      gateCoinOf: gateCoinOf, gateCoinKey: gateCoinKey, validateHlBody: validateHlBody, hlPost: hlPost,
      recordSourceResult: recordSourceResult, sourceDemotedUntil: sourceDemotedUntil,
      orderByPenalty: orderByPenalty,
      circuitAllow: circuitAllow, circuitIsOpen: circuitIsOpen,
      recordCircuitResult: recordCircuitResult, circuitSnapshot: circuitSnapshot,
      circuitHealthScore: circuitHealthScore, loadPoolSource: loadPoolSource,
      resetPoolCaches: resetPoolCaches,
      binancePair: binancePair, binanceSpotPair: binanceSpotPair, isThousandKCoin: isThousandKCoin,
      failoverStopReason: failoverStopReason, fundingFactorScore: fundingFactorScore,
      FUNDING_BASELINE_ANNUAL_PCT: FUNDING_BASELINE_ANNUAL_PCT };
  }
})(typeof window !== 'undefined' ? window : globalThis);
