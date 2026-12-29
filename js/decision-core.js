/* 链上雷达 v3.27 核心引擎（UMD：浏览器挂 window.CRDecisionCore，Node 可 require；无 DOM/网络依赖）
 *
 * 架构铁律：
 *  1) 描述层（trendScore / crossSectionalMomentum / fundingHarvest）只给分数与证据，
 *     不产生任何可执行方向；decide() 是全引擎唯一决策出口。
 *  2) decide() 默认弃权（ABSTAIN）：假设未注册、数据非 point-in-time、覆盖不足、
 *     概率/期望不达标、风控熔断，任一命中即弃权并给出理由。无数据时概率/期望为
 *     null（未知），绝不编造数字补位。
 *  3) 本核心不含同币连亏冷却/黑名单/方向暂停逻辑：过去某币亏过几笔不构成
 *     否决理由，只有组合层面的当日亏损熔断（2%/3%/5%）能拦单。
 *  4) 账本 append-only + SHA-256 哈希链，条目深冻结，无改/删接口。
 *  5) 成绩单胜率含失效（invalidated）亏损：失效且无盈亏记录按 -1R 计入，
 *     不排除、不美化。
 *  6) 本核心不下单、不连交易所；决策默认 paperOnly（模拟），真实执行不在此层。
 *
 * 单位约定（务必看清）：
 *  - 资金费率用十进制：0.0005 = 0.05%。
 *  - 风险百分比用百分数值：1 = 1%，dayPnlPct=-2 表示当日亏 2%。
 *  - 趋势分 -100..100（负=下行结构，正=上行结构）；动量 z 截断 [-3,3]。
 *  - 时间戳毫秒（秒级会自动 ×1000）。
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CRDecisionCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var VERSION = '3.27.0-core';
  var DAY_MS = 86400000;
  var GENESIS_HASH = new Array(65).join('0');

  /* ---------------- 通用 ---------------- */
  function num(x) {
    if (x === null || x === undefined || x === '' || typeof x === 'boolean') return null;
    var n = Number(x); return isFinite(n) ? n : null;
  }
  function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)); }
  function r4(x) { return x === null || x === undefined ? null : Math.round(x * 10000) / 10000; }
  function r2(x) { return x === null || x === undefined ? null : Math.round(x * 100) / 100; }
  function arr(x) { return Array.isArray(x) ? x : []; }
  function tsMs(x) { var t = num(x); if (t === null || t <= 0) return null; return t < 1e12 ? t * 1000 : t; }
  function deepFreeze(o) {
    if (o && typeof o === 'object' && !Object.isFrozen(o)) {
      Object.freeze(o);
      Object.keys(o).forEach(function (k) { deepFreeze(o[k]); });
    }
    return o;
  }
  function jsonClone(o) {
    var s = JSON.stringify(o);
    if (s === undefined) throw new Error('payload 不是可 JSON 序列化的值');
    return JSON.parse(s);
  }
  /* 稳定序列化：键排序，保证同一内容哈希恒定（与键写入顺序无关） */
  function canonical(o) {
    if (o === null || typeof o !== 'object') return JSON.stringify(o);
    if (Array.isArray(o)) return '[' + o.map(canonical).join(',') + ']';
    return '{' + Object.keys(o).sort().map(function (k) {
      return JSON.stringify(k) + ':' + canonical(o[k]);
    }).join(',') + '}';
  }

  /* ---------------- SHA-256（纯 JS，浏览器/Node 同步可用） ---------------- */
  var SHA_K = [
    0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
  function utf8Bytes(str) {
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
        var cp = 0x10000 + ((c - 0xd800) << 10) + (str.charCodeAt(++i) - 0xdc00);
        out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      } else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
    return out;
  }
  function sha256Hex(str) {
    var bytes = utf8Bytes(String(str));
    var bitLen = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    for (var i = 7; i >= 0; i--) bytes.push(Math.floor(bitLen / Math.pow(2, i * 8)) & 0xff);
    var H = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
    var w = new Array(64);
    function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }
    for (var b = 0; b < bytes.length; b += 64) {
      var t;
      for (t = 0; t < 16; t++) {
        w[t] = (bytes[b + t * 4] << 24) | (bytes[b + t * 4 + 1] << 16) |
               (bytes[b + t * 4 + 2] << 8) | bytes[b + t * 4 + 3];
      }
      for (t = 16; t < 64; t++) {
        var s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
        var s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
        w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
      }
      var a = H[0], bb = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (t = 0; t < 64; t++) {
        var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        var ch = (e & f) ^ (~e & g);
        var t1 = (h + S1 + ch + SHA_K[t] + w[t]) | 0;
        var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        var maj = (a & bb) ^ (a & c) ^ (bb & c);
        var t2 = (S0 + maj) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = bb; bb = a; a = (t1 + t2) | 0;
      }
      H = [(H[0] + a) | 0, (H[1] + bb) | 0, (H[2] + c) | 0, (H[3] + d) | 0,
           (H[4] + e) | 0, (H[5] + f) | 0, (H[6] + g) | 0, (H[7] + h) | 0];
    }
    return H.map(function (x) { return ('0000000' + (x >>> 0).toString(16)).slice(-8); }).join('');
  }

  /* ---------------- 假设注册表 ----------------
     每条假设必须可证伪：写明命题、零假设、持有期、所需输入与失效条件。
     status='paper' 表示尚未经账本成绩单验证，只允许模拟；验证靠 scorecard，
     不靠感觉改状态（改状态须走新版本并在账本留痕）。 */
  var HYPOTHESES = deepFreeze({
    'H-TREND': {
      id: 'H-TREND', name: '趋势跟随', status: 'paper', introducedIn: '3.27',
      statement: '趋势分 |score|>=40 的币，未来 5-20 日收益方向与趋势分符号一致的概率 >50%，且扣成本后期望为正。',
      nullHypothesis: '趋势分与未来收益方向无关（胜率=50% 或期望<=0）。',
      horizonDays: [5, 20], actionType: 'directional',
      requiredInputs: ['trendScore(覆盖>=0.9)', 'point-in-time K线', '止损/止盈或 rewardRisk', '组合风控状态'],
      invalidation: '趋势分反号或跌破 |15|；或价格触及止损；或持有超 20 日未达目标。'
    },
    'H-MOM': {
      id: 'H-MOM', name: '横截面动量', status: 'paper', introducedIn: '3.27',
      statement: '30/60/90 日（跳最近7日）加权动量 z>=1 的币未来 7-30 日跑赢横截面均值，z<=-1 的跑输。',
      nullHypothesis: '动量排名与未来相对收益无关。',
      horizonDays: [7, 30], actionType: 'directional',
      requiredInputs: ['crossSectionalMomentum(>=5币,覆盖=1)', 'point-in-time K线', '止损/止盈或 rewardRisk', '组合风控状态'],
      invalidation: 'z 回落至 |z|<0.3；或价格触及止损；或持有超 30 日。'
    },
    'H-FUND': {
      id: 'H-FUND', name: '资金费率收割（Delta中性）', status: 'paper', introducedIn: '3.27',
      statement: '近3期费率均>=0.05% 且预测>=0.03% 时，空永续+多现货对冲收取的费率扣双边手续费与基差损耗后期望为正。',
      nullHypothesis: '费率在建仓后迅速衰减/反转，净收益<=0。',
      horizonDays: [3, 14], actionType: 'delta-neutral',
      requiredInputs: ['近3期已结算费率', '预测费率', '双边手续费', '组合风控状态'],
      invalidation: '预测费率 <0.01% 或转负；或基差偏离超预设；或持有超 14 日。'
    }
  });
  function listHypotheses() {
    return Object.keys(HYPOTHESES).map(function (k) { return HYPOTHESES[k]; });
  }
  function getHypothesis(id) { return HYPOTHESES[String(id || '')] || null; }

  /* ---------------- point-in-time 数据校验 ----------------
     记录字段：t|time|timestamp（事件时间），availableAt|publishedAt|knownAt
     （当时可知时间，可选），closeTime（K线收盘时间，可选）。
     校验：未来记录、当时尚不可知、未收盘K线、乱序、重复时间戳、非有限值。
     opts: {maxAgeMs} 给定时报告 stale（过期不等于造假，单独标记）。
     返回 {ok, violations:[{index,code,message}], usable, stale, ageMs, lastTs} */
  function recordTs(r) {
    if (!r || typeof r !== 'object') return null;
    if (Array.isArray(r)) return tsMs(r[0]);
    return tsMs(r.t !== undefined ? r.t : (r.time !== undefined ? r.time : r.timestamp));
  }
  function validatePointInTime(records, asOf, opts) {
    var op = opts || {}, list = arr(records);
    var at = tsMs(asOf);
    var violations = [], usable = 0, prevTs = null, seen = {}, lastTs = null;
    if (at === null) {
      return { ok: false, asOf: null, count: list.length, usable: 0, stale: null, ageMs: null, lastTs: null,
        violations: [{ index: -1, code: 'MISSING_ASOF', message: '缺 asOf，无法做 point-in-time 校验' }] };
    }
    list.forEach(function (r, i) {
      var t = recordTs(r), bad = false;
      if (t === null) {
        violations.push({ index: i, code: 'MISSING_TS', message: '记录缺时间戳，无法证明当时可知' }); bad = true;
      } else {
        if (t > at) { violations.push({ index: i, code: 'FUTURE_RECORD', message: '记录时间晚于 asOf（未来数据/前视偏差）' }); bad = true; }
        if (prevTs !== null && t < prevTs) violations.push({ index: i, code: 'OUT_OF_ORDER', message: '时间戳乱序' });
        if (seen[t]) violations.push({ index: i, code: 'DUPLICATE_TS', message: '重复时间戳' });
        seen[t] = true; prevTs = t;
        if (t <= at && (lastTs === null || t > lastTs)) lastTs = t;
      }
      if (r && typeof r === 'object' && !Array.isArray(r)) {
        var avail = tsMs(r.availableAt !== undefined ? r.availableAt :
          (r.publishedAt !== undefined ? r.publishedAt : r.knownAt));
        if (avail !== null && avail > at) {
          violations.push({ index: i, code: 'NOT_YET_AVAILABLE', message: '该数据在 asOf 时尚未发布/可知' }); bad = true;
        }
        var closeT = tsMs(r.closeTime);
        if (closeT !== null && closeT > at) {
          violations.push({ index: i, code: 'UNCLOSED_BAR', message: 'K线在 asOf 时尚未收盘' }); bad = true;
        }
        ['close', 'c', 'rate', 'fundingRate'].forEach(function (k) {
          if (r[k] !== undefined && num(r[k]) === null) {
            violations.push({ index: i, code: 'NON_FINITE_VALUE', message: '字段 ' + k + ' 非有限数值' }); bad = true;
          }
        });
      }
      if (!bad) usable++;
    });
    var ageMs = lastTs === null ? null : at - lastTs;
    var stale = (op.maxAgeMs !== undefined && ageMs !== null) ? ageMs > op.maxAgeMs : null;
    return { ok: violations.length === 0, asOf: at, count: list.length, usable: usable,
      violations: violations, stale: stale, ageMs: ageMs, lastTs: lastTs };
  }

  /* K线归一化：支持 {t/time,open,high,low,close} 与 [t,o,h,l,c,v] 数组。
     只保留 close 有限且 >0 的根；按时间升序（无时间戳保持原序）。 */
  function normalizeCandles(candles) {
    var out = [];
    arr(candles).forEach(function (c) {
      var bar = null;
      if (Array.isArray(c)) {
        bar = { t: tsMs(c[0]), open: num(c[1]), high: num(c[2]), low: num(c[3]), close: num(c[4]) };
      } else if (c && typeof c === 'object') {
        bar = { t: recordTs(c), open: num(c.open !== undefined ? c.open : c.o),
          high: num(c.high !== undefined ? c.high : c.h),
          low: num(c.low !== undefined ? c.low : c.l),
          close: num(c.close !== undefined ? c.close : c.c) };
      }
      if (bar && bar.close !== null && bar.close > 0) out.push(bar);
    });
    if (out.every(function (b) { return b.t !== null; })) {
      out.sort(function (a, b) { return a.t - b.t; });
    }
    return out;
  }
  /* 按 asOf 截断（asOf 之后的一律不用），并附 PIT 校验结果 */
  function pitSlice(candles, asOf, opts) {
    var bars = normalizeCandles(candles);
    var at = tsMs(asOf);
    var pit = at === null ? null : validatePointInTime(arr(candles), at, opts);
    if (at !== null) bars = bars.filter(function (b) { return b.t === null || b.t <= at; });
    return { bars: bars, pit: pit };
  }

  /* ---------------- EMA / 趋势分 ---------------- */
  function emaSeries(values, period) {
    var out = new Array(values.length).fill(null);
    if (!values.length || period < 1 || values.length < period) return out;
    var k = 2 / (period + 1), seed = 0, i;
    for (i = 0; i < period; i++) seed += values[i];
    var ema = seed / period;
    out[period - 1] = ema;
    for (i = period; i < values.length; i++) { ema = values[i] * k + ema * (1 - k); out[i] = ema; }
    return out;
  }
  /* 趋势分五分量（权重 25/25/25/15/10，合计100），每分量 -1..1：
       priceVsEma50  现价相对 EMA50 偏离，tanh(偏离/10%)
       ema50VsEma200 EMA50 相对 EMA200 偏离，tanh(偏离/15%)（长周期排列）
       channel55     现价在 55 日高低通道中的位置，2*pos-1
       return90      90 日收益，tanh(收益*2)
       aboveRatio    最近50日收盘站上当日 EMA50 的比例，2*ratio-1
     分量缺数据（如不足200根无 EMA200）记 null 并按已覆盖权重归一；
     覆盖权重 <0.6 时 score=null（样本不足不硬凑分）。 */
  var TREND_WEIGHTS = deepFreeze({ priceVsEma50: 25, ema50VsEma200: 25, channel55: 25, return90: 15, aboveRatio: 10 });
  function trendScore(candles, opts) {
    var op = opts || {};
    var sliced = pitSlice(candles, op.asOf, op);
    var bars = sliced.bars, n = bars.length;
    var closes = bars.map(function (b) { return b.close; });
    var last = n ? closes[n - 1] : null;
    var ema50s = emaSeries(closes, 50), ema200s = emaSeries(closes, 200);
    var ema50 = n ? ema50s[n - 1] : null, ema200 = n ? ema200s[n - 1] : null;
    var comp = {};
    function setComp(key, value, detail) {
      comp[key] = { value: value === null ? null : r4(clamp(value, -1, 1)),
        weight: TREND_WEIGHTS[key], detail: detail };
    }
    setComp('priceVsEma50',
      (last !== null && ema50) ? Math.tanh((last / ema50 - 1) / 0.10) : null,
      ema50 ? '现价/EMA50-1=' + r2((last / ema50 - 1) * 100) + '%' : '不足50根，无EMA50');
    setComp('ema50VsEma200',
      (ema50 && ema200) ? Math.tanh((ema50 / ema200 - 1) / 0.15) : null,
      (ema50 && ema200) ? 'EMA50/EMA200-1=' + r2((ema50 / ema200 - 1) * 100) + '%' : '不足200根，无EMA200');
    var channelPos = null;
    if (n >= 55) {
      var win = bars.slice(n - 55);
      var hi = Math.max.apply(null, win.map(function (b) { return b.high !== null ? b.high : b.close; }));
      var lo = Math.min.apply(null, win.map(function (b) { return b.low !== null ? b.low : b.close; }));
      channelPos = hi > lo ? clamp((last - lo) / (hi - lo), 0, 1) : 0.5;
    }
    setComp('channel55', channelPos === null ? null : 2 * channelPos - 1,
      channelPos === null ? '不足55根' : '55日通道位置=' + r2(channelPos * 100) + '%');
    var ret90 = n >= 91 ? last / closes[n - 91] - 1 : null;
    setComp('return90', ret90 === null ? null : Math.tanh(ret90 * 2),
      ret90 === null ? '不足91根' : '90日收益=' + r2(ret90 * 100) + '%');
    var aboveRatio = null, aboveN = 0, aboveHit = 0;
    for (var i = Math.max(0, n - 50); i < n; i++) {
      if (ema50s[i] !== null) {
        aboveN++;
        if (closes[i] > ema50s[i]) aboveHit++;
        else if (closes[i] === ema50s[i]) aboveHit += 0.5; // 恰在均线上记半数，横盘不偏向
      }
    }
    if (aboveN >= 20) aboveRatio = aboveHit / aboveN;
    setComp('aboveRatio', aboveRatio === null ? null : 2 * aboveRatio - 1,
      aboveRatio === null ? 'EMA50样本不足20日' : '近' + aboveN + '日站上EMA50比例=' + r2(aboveRatio * 100) + '%');

    var covered = 0, weighted = 0;
    Object.keys(comp).forEach(function (k) {
      if (comp[k].value !== null) { covered += comp[k].weight; weighted += comp[k].value * comp[k].weight; }
    });
    var coverage = covered / 100;
    var score = coverage >= 0.6 ? r2(weighted / covered * 100) : null;
    return {
      score: score, components: comp, weights: TREND_WEIGHTS, coverage: r4(coverage),
      bars: n, close: last, ema50: ema50 === null ? null : r4(ema50),
      ema200: ema200 === null ? null : r4(ema200),
      channelPos: channelPos === null ? null : r4(channelPos),
      return90: ret90 === null ? null : r4(ret90),
      aboveRatio: aboveRatio === null ? null : r4(aboveRatio),
      structure: score === null ? 'unknown' : (score >= 15 ? 'up' : (score <= -15 ? 'down' : 'flat')),
      pit: sliced.pit,
      reasons: score === null ? ['趋势分覆盖权重 ' + r2(coverage * 100) + '% <60%，样本不足不给分'] : []
    };
  }

  /* ---------------- 横截面动量 ----------------
     30/60/90 日收益，跳过最近 7 日（skip，避免短期反转污染），权重 30/40/30。
     输入 series：数字收盘数组（假定日线、末尾为 asOf 当日）或 K线数组（按时间戳取价）。
     任一回望期缺数据则 raw=null、coverage<1，不拿短周期冒充长周期。 */
  var MOM_LOOKBACKS = [30, 60, 90], MOM_WEIGHTS = [30, 40, 30], MOM_SKIP_DAYS = 7;
  function closeAtOrBefore(bars, t) {
    var found = null;
    for (var i = 0; i < bars.length; i++) {
      if (bars[i].t !== null && bars[i].t <= t) found = bars[i].close; else if (bars[i].t !== null && bars[i].t > t) break;
    }
    return found;
  }
  function momentumReturns(series, opts) {
    var op = opts || {};
    var skip = op.skipDays !== undefined ? op.skipDays : MOM_SKIP_DAYS;
    var lookbacks = op.lookbacks || MOM_LOOKBACKS, weights = op.weights || MOM_WEIGHTS;
    var returns = {}, coveredW = 0, totalW = 0, weighted = 0, pit = null;
    var isCandles = arr(series).length && typeof series[0] === 'object';
    var endClose = null, startClose = {};
    if (isCandles) {
      var sliced = pitSlice(series, op.asOf, op); pit = sliced.pit;
      var bars = sliced.bars;
      var at = tsMs(op.asOf) || (bars.length ? bars[bars.length - 1].t : null);
      if (at !== null) {
        var endT = at - skip * DAY_MS;
        endClose = closeAtOrBefore(bars, endT);
        lookbacks.forEach(function (L) { startClose[L] = closeAtOrBefore(bars, endT - L * DAY_MS); });
      }
    } else {
      var closes = arr(series).map(num).filter(function (x) { return x !== null && x > 0; });
      var endIdx = closes.length - 1 - skip;
      endClose = endIdx >= 0 ? closes[endIdx] : null;
      lookbacks.forEach(function (L) {
        startClose[L] = (endIdx - L >= 0) ? closes[endIdx - L] : null;
      });
    }
    lookbacks.forEach(function (L, i) {
      totalW += weights[i];
      var s = startClose[L];
      returns[L] = (endClose !== null && s) ? r4(endClose / s - 1) : null;
      if (returns[L] !== null) { coveredW += weights[i]; weighted += returns[L] * weights[i]; }
    });
    var coverage = totalW ? coveredW / totalW : 0;
    return {
      raw: coverage === 1 ? r4(weighted / totalW) : null,
      returns: returns, coverage: r4(coverage), skipDays: skip,
      lookbacks: lookbacks.slice(), weights: weights.slice(), pit: pit,
      reasons: coverage === 1 ? [] : ['动量覆盖 ' + r2(coverage * 100) + '%，历史不足（需 ' +
        (Math.max.apply(null, lookbacks) + skip + 1) + ' 日）']
    };
  }
  /* 横截面 z 分：总体标准差，z 截断 [-3,3] 防极端值主导。
     universe: [{symbol, closes|series|candles}]；有效币 <5 或 std=0 时 z=null。 */
  function crossSectionalMomentum(universe, opts) {
    var op = opts || {};
    var rows = arr(universe).map(function (u) {
      var m = momentumReturns(u && (u.closes || u.series || u.candles) || [], op);
      return { symbol: String((u && u.symbol) || '').toUpperCase(), raw: m.raw,
        returns: m.returns, coverage: m.coverage, z: null, percentile: null, reasons: m.reasons };
    });
    var valid = rows.filter(function (r) { return r.raw !== null; });
    var mean = null, std = null, reasons = [];
    if (valid.length >= 2) {
      mean = valid.reduce(function (s, r) { return s + r.raw; }, 0) / valid.length;
      std = Math.sqrt(valid.reduce(function (s, r) { return s + Math.pow(r.raw - mean, 2); }, 0) / valid.length);
    }
    if (valid.length < 5) reasons.push('横截面有效币 ' + valid.length + ' <5，z 分不可靠不给');
    else if (!std) reasons.push('横截面动量无离散度（std=0），z 分不给');
    else {
      var sorted = valid.slice().sort(function (a, b) { return a.raw - b.raw; });
      valid.forEach(function (r) {
        r.z = r4(clamp((r.raw - mean) / std, -3, 3));
        r.percentile = r2(sorted.indexOf(r) / (sorted.length - 1) * 100);
      });
    }
    rows.sort(function (a, b) {
      if (a.raw === null) return 1; if (b.raw === null) return -1; return b.raw - a.raw;
    });
    return { asOf: tsMs(op.asOf), count: rows.length, validCount: valid.length,
      mean: mean === null ? null : r4(mean), std: std === null ? null : r4(std),
      rows: rows, reasons: reasons };
  }

  /* ---------------- 资金费率收割判定 ----------------
     history: [{t, rate}] 已结算费率（十进制）或数字数组；predicted: 预测费率（十进制）
     或 {rate}。判定（全部满足才 eligible）：
       近3期均值 >= 0.05%（0.0005）；预测 >= 0.03%（0.0003）；
       近3期每期 > 0（无反转）；近3期最高 <= 0.30%（极端拥挤防挤兑）；
       预测 >= 近3期均值的 50%（费率未快速衰减）；
       有时间戳时最后一期距 asOf <= 16 小时（8 小时一期，容忍漏一期）。
     期望收益用保守费率 min(均值, 预测)，扣双边手续费（默认往返 0.15%，
     按 holdDays 默认 7 日摊销）。本函数只判定资格，不产生行动。 */
  var FUNDING_DEFAULTS = deepFreeze({
    meanMin: 0.0005, predictedMin: 0.0003, maxRate: 0.003, decayFloor: 0.5,
    periodsPerDay: 3, roundTripFee: 0.0015, holdDays: 7, maxAgeMs: 16 * 3600000
  });
  function fundingHarvest(history, predicted, opts) {
    var op = opts || {}, cfg = {};
    Object.keys(FUNDING_DEFAULTS).forEach(function (k) {
      cfg[k] = op[k] !== undefined ? op[k] : FUNDING_DEFAULTS[k];
    });
    var pit = tsMs(op.asOf) !== null ? validatePointInTime(arr(history), op.asOf, op) : null;
    var entries = arr(history).map(function (h) {
      if (typeof h === 'number') return { t: null, rate: num(h) };
      if (h && typeof h === 'object') {
        var rate = num(h.rate !== undefined ? h.rate : h.fundingRate);
        if (rate === null && h.fundingRatePct !== undefined) {
          var p = num(h.fundingRatePct); rate = p === null ? null : p / 100;
        }
        return { t: recordTs(h), rate: rate };
      }
      return { t: null, rate: null };
    }).filter(function (e) { return e.rate !== null; });
    if (tsMs(op.asOf) !== null) {
      entries = entries.filter(function (e) { return e.t === null || e.t <= tsMs(op.asOf); });
    }
    if (entries.every(function (e) { return e.t !== null; })) {
      entries.sort(function (a, b) { return a.t - b.t; });
    }
    var pred = (predicted && typeof predicted === 'object')
      ? num(predicted.rate !== undefined ? predicted.rate : predicted.fundingRate)
      : num(predicted);
    var last3 = entries.slice(-3);
    var checks = [], reasons = [];
    function check(key, pass, detail) {
      checks.push({ key: key, pass: !!pass, detail: detail });
      if (!pass) reasons.push(detail);
      return !!pass;
    }
    var mean3 = last3.length === 3
      ? last3.reduce(function (s, e) { return s + e.rate; }, 0) / 3 : null;
    var min3 = last3.length ? Math.min.apply(null, last3.map(function (e) { return e.rate; })) : null;
    var max3 = last3.length ? Math.max.apply(null, last3.map(function (e) { return e.rate; })) : null;
    check('sample', last3.length === 3, '已结算费率样本 ' + entries.length + ' 期，需至少 3 期');
    check('mean3', mean3 !== null && mean3 >= cfg.meanMin,
      '近3期均值 ' + (mean3 === null ? '未知' : r4(mean3 * 100) + '%') + '，需 >= ' + (cfg.meanMin * 100) + '%');
    check('predicted', pred !== null && pred >= cfg.predictedMin,
      '预测费率 ' + (pred === null ? '未知' : r4(pred * 100) + '%') + '，需 >= ' + (cfg.predictedMin * 100) + '%');
    check('allPositive', min3 !== null && min3 > 0, '近3期最低 ' + (min3 === null ? '未知' : r4(min3 * 100) + '%') + '，需每期 >0');
    check('notExtreme', max3 !== null && max3 <= cfg.maxRate,
      '近3期最高 ' + (max3 === null ? '未知' : r4(max3 * 100) + '%') + '，超 ' + (cfg.maxRate * 100) + '% 属极端拥挤');
    check('notDecaying', (mean3 !== null && pred !== null && pred >= mean3 * cfg.decayFloor),
      '预测费率相对近3期均值衰减过快（需 >= 均值的 ' + (cfg.decayFloor * 100) + '%）');
    var lastT = entries.length ? entries[entries.length - 1].t : null;
    if (lastT !== null && tsMs(op.asOf) !== null) {
      check('fresh', tsMs(op.asOf) - lastT <= cfg.maxAgeMs,
        '最后一期费率距 asOf ' + r2((tsMs(op.asOf) - lastT) / 3600000) + ' 小时，需 <= ' + (cfg.maxAgeMs / 3600000) + ' 小时');
    }
    if (pit && !pit.ok) check('pointInTime', false, '费率数据未通过 point-in-time 校验');
    var eligible = checks.every(function (c) { return c.pass; });
    var conservative = (mean3 !== null && pred !== null) ? Math.min(mean3, pred) : null;
    var expected = null;
    if (conservative !== null) {
      var grossDaily = conservative * cfg.periodsPerDay;
      var netDaily = grossDaily - cfg.roundTripFee / cfg.holdDays;
      /* 期望不舍入：费率量级 1e-4，舍入会污染下游期望计算，展示层再格式化 */
      expected = { perPeriod: conservative, grossDaily: grossDaily,
        netDaily: netDaily, grossAnnual: grossDaily * 365, netAnnual: netDaily * 365,
        holdDays: cfg.holdDays, roundTripFee: cfg.roundTripFee };
    }
    var score = null;
    if (mean3 !== null && pred !== null && mean3 > 0) {
      var sd = Math.sqrt(last3.reduce(function (s, e) { return s + Math.pow(e.rate - mean3, 2); }, 0) / 3);
      var stability = 1 - Math.min(sd / mean3, 1);
      score = r2(50 * Math.min(mean3 / 0.001, 1) + 30 * Math.min(pred / 0.0006, 1) + 20 * stability);
    }
    return { eligible: eligible, mean3: mean3 === null ? null : r4(mean3),
      predicted: pred, min3: min3, max3: max3, periods: entries.length,
      checks: checks, reasons: eligible ? [] : reasons, expected: expected,
      score: score, pit: pit, thresholds: cfg };
  }

  /* ---------------- 组合风控 ----------------
     单笔风险硬顶 1% 权益；当日亏损熔断阶梯（边界含等号）：
       亏 >=2%：仓位减半；亏 >=3%：暂停新开仓；亏 >=5%：当日熔断全停。
     另设总开放风险顶 3%（已有 openRiskPct 时新单额度相应扣减）。
     输入百分比均为百分数值：dayPnlPct=-2 即亏 2%，requestedRiskPct=1 即 1%。 */
  var RISK_LIMITS = deepFreeze({ maxSingleRiskPct: 1, maxOpenRiskPct: 3,
    reduceAtLossPct: 2, pauseAtLossPct: 3, haltAtLossPct: 5 });
  function assessRisk(state) {
    var s = state || {};
    var equity = num(s.equity);
    var dayPnlPct = num(s.dayPnlPct);
    if (dayPnlPct === null && equity && num(s.dayPnl) !== null) dayPnlPct = num(s.dayPnl) / equity * 100;
    var requested = num(s.requestedRiskPct);
    var openRisk = num(s.openRiskPct) || 0;
    var reasons = [], tier = 'normal', factor = 1, allowed = true;
    if (dayPnlPct === null) {
      reasons.push('缺当日盈亏，风控状态未知，按暂停新开仓处理');
      tier = 'unknown'; factor = 0; allowed = false;
    } else if (dayPnlPct <= -RISK_LIMITS.haltAtLossPct) {
      tier = 'halt'; factor = 0; allowed = false;
      reasons.push('当日亏损 ' + r2(-dayPnlPct) + '% >=5%，熔断全停');
    } else if (dayPnlPct <= -RISK_LIMITS.pauseAtLossPct) {
      tier = 'pause'; factor = 0; allowed = false;
      reasons.push('当日亏损 ' + r2(-dayPnlPct) + '% >=3%，暂停新开仓（只减仓）');
    } else if (dayPnlPct <= -RISK_LIMITS.reduceAtLossPct) {
      tier = 'reduce'; factor = 0.5;
      reasons.push('当日亏损 ' + r2(-dayPnlPct) + '% >=2%，新单风险减半');
    }
    var cappedRequest = Math.min(requested === null ? RISK_LIMITS.maxSingleRiskPct : requested,
      RISK_LIMITS.maxSingleRiskPct);
    if (requested !== null && requested > RISK_LIMITS.maxSingleRiskPct) {
      reasons.push('单笔请求风险 ' + requested + '% 超硬顶 1%，已钳制');
    }
    var maxRiskPct = cappedRequest * factor;
    var openRoom = Math.max(0, RISK_LIMITS.maxOpenRiskPct - openRisk);
    if (maxRiskPct > openRoom) {
      maxRiskPct = openRoom;
      reasons.push('总开放风险顶 3%，已有 ' + openRisk + '%，新单额度剩 ' + r4(openRoom) + '%');
    }
    if (maxRiskPct <= 0) allowed = false;
    return { allowed: allowed, tier: tier, sizeFactor: factor,
      maxRiskPct: r4(maxRiskPct), dayPnlPct: dayPnlPct === null ? null : r4(dayPnlPct),
      limits: RISK_LIMITS, reasons: reasons };
  }
  /* 按风险定仓：qty = 权益×风险% / |入场-止损|。止损缺失/等于入场价则拒绝定仓。 */
  function positionSize(input) {
    var s = input || {};
    var equity = num(s.equity), entry = num(s.entry), stop = num(s.stop);
    var risk = assessRisk(s);
    if (!equity || equity <= 0) return { ok: false, reasons: ['缺有效权益，无法定仓'], risk: risk };
    if (entry === null || stop === null || entry === stop) {
      return { ok: false, reasons: ['缺入场价/止损价或两者相等，无法定仓'], risk: risk };
    }
    if (!risk.allowed) return { ok: false, reasons: risk.reasons.slice(), risk: risk };
    var riskAmount = equity * risk.maxRiskPct / 100;
    var qty = riskAmount / Math.abs(entry - stop);
    return { ok: true, qty: r4(qty), riskAmount: r2(riskAmount),
      riskPct: risk.maxRiskPct, notional: r2(qty * entry), risk: risk, reasons: risk.reasons.slice() };
  }

  /* ---------------- 唯一决策出口 ----------------
     decide(input, config)：全引擎只有这里产出 action。
     input: {
       hypothesisId, symbol, asOf,
       trend: trendScore 结果, momentum: {z, coverage}（横截面行）,
       funding: fundingHarvest 结果,
       entry, stop, target, rewardRisk, costR（默认 0.05R）,
       dataAgeMs, pitOk（调用方汇总的 PIT 结论；也可由 trend/funding 的 pit 推导）,
       calibration: {sampleSize, ece},           // 账本成绩单校准样本
       risk: {equity, dayPnlPct, requestedRiskPct, openRiskPct},
       holdDays, basisRiskPct（费率收割基差风险，默认 0.5%）
     }
     输出（深冻结）：{action:'ABSTAIN'|'LONG'|'SHORT'|'FUNDING_HARVEST',
       probability, expectedValue, expectedUnit:'R'|'pct', reasons[], invalidation,
       sizing, paperOnly, hypothesisId, symbol, asOf, decisionId, version}
     弃权时 direction 不外泄（action=ABSTAIN 即全部），概率/期望在可算时照常
     给出供审计，不可算时为 null。 */
  var DECIDE_DEFAULTS = deepFreeze({
    minTrendAbs: 40, minMomentumZ: 1.0, minProbability: 0.55, minExpectedR: 0.05,
    minCoverage: 0.9, maxDataAgeMs: 15 * 60000, defaultCostR: 0.05,
    conflictTrendAbs: 25, conflictZ: 0.5, liveApproved: false
  });
  function logistic(x) { return 1 / (1 + Math.exp(-x)); }
  /* 概率收缩：无校准样本时向 0.5 收缩并封顶 0.75；样本越多越接近模型原值，
     总封顶 0.85。概率是待校准的先验，不是胜率承诺。 */
  function shrinkProbability(rawP, calibration) {
    var n = calibration && num(calibration.sampleSize) !== null ? num(calibration.sampleSize) : 0;
    var factor = 0.55 + 0.45 * (n / (n + 100));
    var p = 0.5 + (rawP - 0.5) * factor;
    var cap = n >= 30 ? 0.85 : 0.75;
    return { probability: r4(clamp(p, 0.05, cap)), calibrated: n >= 30, sampleSize: n };
  }
  function decide(input, config) {
    var inp = input || {}, cfg = {};
    Object.keys(DECIDE_DEFAULTS).forEach(function (k) {
      cfg[k] = config && config[k] !== undefined ? config[k] : DECIDE_DEFAULTS[k];
    });
    var asOf = tsMs(inp.asOf) || Date.now();
    var hyp = getHypothesis(inp.hypothesisId);
    var reasons = [], gates = [];
    function gate(key, pass, detail) {
      gates.push({ key: key, pass: !!pass, detail: detail });
      reasons.push((pass ? '✓ ' : '✗ ') + detail);
      return !!pass;
    }
    var trend = inp.trend || null, mom = inp.momentum || null, fund = inp.funding || null;
    var trendScoreVal = trend ? num(trend.score) : null;
    var z = mom ? num(mom.z) : null;

    gate('hypothesis', !!hyp, hyp ? '假设 ' + hyp.id + '（' + hyp.name + '）已注册'
      : '假设未注册：' + String(inp.hypothesisId || '（空）') + '，默认弃权');
    /* PIT：显式 pitOk 优先；否则看 trend/funding 附带的 pit；都没有则视为未校验 */
    var pitOk = inp.pitOk;
    if (pitOk === undefined) {
      var pits = [trend && trend.pit, fund && fund.pit].filter(Boolean);
      pitOk = pits.length ? pits.every(function (p) { return p.ok && !p.stale; }) : undefined;
    }
    gate('pointInTime', pitOk === true,
      pitOk === true ? '数据时间校验通过（point-in-time＝只用当时已收盘的日线，防未来函数）'
        : (pitOk === false ? '数据时间校验没过（有未来/未收盘/过期数据，已拦截）'
          : '还没拿到日线数据，时间校验未做'));
    var age = num(inp.dataAgeMs);
    if (age !== null) gate('freshness', age <= cfg.maxDataAgeMs,
      '数据年龄 ' + r2(age / 60000) + ' 分钟，上限 ' + (cfg.maxDataAgeMs / 60000) + ' 分钟');
    var risk = assessRisk(inp.risk || {});
    gate('portfolioRisk', risk.allowed,
      risk.allowed ? '组合风控通过（档位 ' + risk.tier + '，单笔风险上限 ' + risk.maxRiskPct + '%）'
        : '组合风控拦截：' + (risk.reasons.join('；') || risk.tier));

    var direction = null, rawP = null, expectedValue = null, expectedUnit = 'R';
    var invalidation = { price: num(inp.stop), conditions: [], timeStopDays: null };
    if (hyp) {
      invalidation.conditions.push(hyp.invalidation);
      invalidation.timeStopDays = hyp.horizonDays[1];
    }

    if (hyp && hyp.id === 'H-TREND') {
      gate('trendCoverage', !!trend && num(trend.coverage) !== null && trend.coverage >= cfg.minCoverage,
        '日线覆盖率 ' + (trend && trend.coverage !== undefined && trend.coverage !== null ? r2(trend.coverage * 100) + '%' : '还没算（日线未加载）') +
        '（有足够日线历史的币占比），需 ≥' + (cfg.minCoverage * 100) + '%');
      gate('trendStrength', trendScoreVal !== null && Math.abs(trendScoreVal) >= cfg.minTrendAbs,
        '趋势分 ' + (trendScoreVal === null ? '算不出（日线历史不足）' : trendScoreVal) +
        '（-100最空…+100最多），需绝对值 ≥' + cfg.minTrendAbs);
      if (trendScoreVal !== null && Math.abs(trendScoreVal) >= cfg.minTrendAbs) {
        direction = trendScoreVal > 0 ? 'LONG' : 'SHORT';
        rawP = logistic((Math.abs(trendScoreVal) / 100 - 0.4) * 4);
        if (z !== null) {
          var conflict = (direction === 'LONG' && z <= -cfg.conflictZ) ||
                         (direction === 'SHORT' && z >= cfg.conflictZ);
          gate('momentumConflict', !conflict,
            conflict ? '横截面动量 z=' + z + ' 与趋势方向冲突' : '动量 z=' + z + ' 未与趋势冲突');
          if (!conflict && Math.abs(z) >= cfg.minMomentumZ &&
              ((direction === 'LONG' && z > 0) || (direction === 'SHORT' && z < 0))) {
            rawP = Math.min(0.95, rawP + 0.05);
            reasons.push('动量同向确认（z=' + z + '），概率先验 +0.05');
          }
        }
        invalidation.conditions.push('趋势分反号或 |分|<15');
      }
    } else if (hyp && hyp.id === 'H-MOM') {
      gate('momentumCoverage', !!mom && num(mom.coverage) !== null && mom.coverage >= 1,
        '动量覆盖 ' + (mom && mom.coverage !== undefined ? r2(mom.coverage * 100) + '%' : '未知') + '，需 100%');
      gate('momentumStrength', z !== null && Math.abs(z) >= cfg.minMomentumZ,
        '动量 z=' + (z === null ? '未知' : z) + '，需 |z|>=' + cfg.minMomentumZ);
      if (z !== null && Math.abs(z) >= cfg.minMomentumZ) {
        direction = z > 0 ? 'LONG' : 'SHORT';
        rawP = logistic((Math.abs(z) - 1) * 1.2);
        if (trendScoreVal !== null) {
          var tConflict = (direction === 'LONG' && trendScoreVal <= -cfg.conflictTrendAbs) ||
                          (direction === 'SHORT' && trendScoreVal >= cfg.conflictTrendAbs);
          gate('trendConflict', !tConflict,
            tConflict ? '趋势分 ' + trendScoreVal + ' 与动量方向冲突' : '趋势分 ' + trendScoreVal + ' 未与动量冲突');
        }
        invalidation.conditions.push('动量 z 回落至 |z|<0.3');
      }
    } else if (hyp && hyp.id === 'H-FUND') {
      gate('fundingEligible', !!fund && fund.eligible === true,
        fund && fund.eligible ? '费率收割判定通过（近3期均 ' + r4(fund.mean3 * 100) +
            '%，预测 ' + r4(fund.predicted * 100) + '%）'
          : '费率收割判定未通过：' + ((fund && fund.reasons && fund.reasons.join('；')) || '无费率数据'));
      if (fund && fund.eligible) {
        direction = 'FUNDING_HARVEST';
        rawP = 0.5 + (num(fund.score) || 0) / 100 * 0.35;
        invalidation.conditions.push('预测费率 <0.01% 或转负', '基差偏离超预设');
      }
    }

    var prob = null, calibrated = false;
    if (rawP !== null) {
      var shrunk = shrinkProbability(rawP, inp.calibration);
      prob = shrunk.probability; calibrated = shrunk.calibrated;
      gate('probability', prob >= cfg.minProbability,
        '概率先验 ' + prob + (calibrated ? '（已校准样本 ' + shrunk.sampleSize + '）' : '（未校准，已收缩封顶）') +
        '，需 >=' + cfg.minProbability);
    }
    if (direction === 'LONG' || direction === 'SHORT') {
      var rr = num(inp.rewardRisk);
      if (rr === null && num(inp.entry) !== null && num(inp.stop) !== null && num(inp.target) !== null &&
          inp.entry !== inp.stop) {
        rr = Math.abs(inp.target - inp.entry) / Math.abs(inp.entry - inp.stop);
      }
      var costR = num(inp.costR) !== null ? num(inp.costR) : cfg.defaultCostR;
      if (rr !== null && prob !== null) {
        expectedValue = r4(prob * rr - (1 - prob) - costR);
        gate('expectedValue', expectedValue > cfg.minExpectedR,
          '期望 ' + expectedValue + 'R（胜率先验 ' + prob + ' × 盈亏比 ' + r2(rr) +
          ' − 败率 − 成本 ' + costR + 'R），需 >' + cfg.minExpectedR + 'R');
      } else {
        gate('expectedValue', false, '缺止盈/止损或 rewardRisk，无法计算期望，弃权');
      }
    } else if (direction === 'FUNDING_HARVEST') {
      expectedUnit = 'pct';
      var holdDays = num(inp.holdDays) || (fund.expected && fund.expected.holdDays) || 7;
      var basisRiskPct = num(inp.basisRiskPct) !== null ? num(inp.basisRiskPct) : 0.5;
      if (fund.expected && prob !== null) {
        var gainPct = fund.expected.netDaily * holdDays * 100;
        expectedValue = r4(prob * gainPct - (1 - prob) * basisRiskPct);
        gate('expectedValue', expectedValue > 0,
          '期望 ' + expectedValue + '%（' + holdDays + ' 日净费率收益 ' + r4(gainPct) +
          '% × 概率 ' + prob + ' − 基差风险 ' + basisRiskPct + '% × 败率），需 >0');
      } else {
        gate('expectedValue', false, '缺费率期望数据，无法计算期望，弃权');
      }
    }

    var allPass = gates.every(function (g) { return g.pass; }) && direction !== null;
    var sizing = null;
    if (allPass && inp.risk && num(inp.risk.equity) !== null &&
        num(inp.entry) !== null && num(inp.stop) !== null) {
      sizing = positionSize({ equity: inp.risk.equity, entry: inp.entry, stop: inp.stop,
        dayPnlPct: inp.risk.dayPnlPct, requestedRiskPct: inp.risk.requestedRiskPct,
        openRiskPct: inp.risk.openRiskPct });
    }
    var decision = {
      version: VERSION, decisionId: null,
      action: allPass ? direction : 'ABSTAIN',
      hypothesisId: hyp ? hyp.id : (inp.hypothesisId || null),
      symbol: inp.symbol ? String(inp.symbol).toUpperCase() : null,
      asOf: asOf,
      probability: prob, probabilityCalibrated: calibrated,
      expectedValue: expectedValue, expectedUnit: expectedUnit,
      reasons: reasons, gates: gates, invalidation: invalidation,
      sizing: sizing, riskTier: risk.tier, maxRiskPct: risk.maxRiskPct,
      paperOnly: cfg.liveApproved !== true
    };
    decision.decisionId = sha256Hex(canonical({
      h: decision.hypothesisId, s: decision.symbol, asOf: asOf, action: decision.action,
      p: prob, ev: expectedValue, trend: trendScoreVal, z: z,
      fundMean: fund ? fund.mean3 : null
    })).slice(0, 16);
    return deepFreeze(decision);
  }

  /* ---------------- 不可变账本（哈希链 append-only） ----------------
     条目 {seq, ts, type, payload, prevHash, hash}，hash=SHA256(规范序列化)。
     无 update/delete 接口；entries() 返回冻结副本；payload 深冻结克隆，
     外部改原对象不影响账本。verify 可独立校验任意条目数组（查篡改/断链）。 */
  function entryHash(e) {
    return sha256Hex(canonical({ seq: e.seq, ts: e.ts, type: e.type, payload: e.payload, prevHash: e.prevHash }));
  }
  function verifyLedger(entries) {
    var list = arr(entries), prev = GENESIS_HASH, baseSeq = 0;
    /* v3.51 检查点轮转：首条 CHECKPOINT 锚定被截断旧账本的链头哈希，
       seq 从检查点继续，截断后仍可验链、防马后炮不失效 */
    if (list.length && list[0] && list[0].type === 'CHECKPOINT' && list[0].payload &&
        list[0].payload.droppedHead === list[0].prevHash) {
      prev = list[0].prevHash; baseSeq = list[0].seq - 1;
    }
    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      if (!e || e.seq !== baseSeq + i + 1) return { ok: false, atSeq: baseSeq + i + 1, reason: 'seq 不连续' };
      if (e.prevHash !== prev) return { ok: false, atSeq: e.seq, reason: 'prevHash 断链' };
      if (entryHash(e) !== e.hash) return { ok: false, atSeq: e.seq, reason: 'hash 不符（条目被篡改）' };
      /* 检查点不占链位：下一条的 prevHash 仍锚定被截断账本的链头 */
      if (!(i === 0 && e.type === 'CHECKPOINT')) prev = e.hash;
    }
    return { ok: true, count: list.length, head: prev };
  }
  function createLedger(existing) {
    var store = [];
    if (existing !== undefined) {
      var v = verifyLedger(existing);
      if (!v.ok) throw new Error('账本校验失败（seq ' + v.atSeq + '：' + v.reason + '），拒绝载入');
      store = arr(existing).map(function (e) { return deepFreeze(jsonClone(e)); });
    }
    return {
      append: function (type, payload, ts) {
        var entry = {
          seq: (store.length ? store[store.length - 1].seq : 0) + 1,
          ts: tsMs(ts) || Date.now(),
          type: String(type || 'EVENT'),
          payload: deepFreeze(jsonClone(payload === undefined ? null : payload)),
          prevHash: store.length ? store[store.length - 1].hash : GENESIS_HASH,
          hash: null
        };
        entry.hash = entryHash(entry);
        deepFreeze(entry);
        store.push(entry);
        return entry;
      },
      entries: function () { return Object.freeze(store.slice()); },
      /* v3.51 轮转：只留最近 maxEntries 条，旧条目折叠成一条 CHECKPOINT 锚定链头 */
      rotate: function (maxEntries) {
        var keep = Math.max(50, maxEntries || 1000);
        if (store.length <= keep) return 0;
        var dropped = store.slice(0, store.length - keep);
        var lastDropped = dropped[dropped.length - 1];
        var cp = {
          seq: lastDropped.seq, ts: Date.now(), type: 'CHECKPOINT',
          payload: deepFreeze({ droppedCount: dropped.length,
            droppedHead: lastDropped.hash, note: 'v3.51 日志轮转检查点，旧条目已截断' }),
          prevHash: lastDropped.hash, hash: null
        };
        cp.hash = entryHash(cp); deepFreeze(cp);
        store = [cp].concat(store.slice(store.length - keep));
        return dropped.length;
      },
      head: function () { return store.length ? store[store.length - 1].hash : GENESIS_HASH; },
      length: function () { return store.length; },
      verify: function () { return verifyLedger(store); },
      toJSON: function () { return JSON.stringify(store); }
    };
  }
  function ledgerFromJSON(json) {
    var parsed = typeof json === 'string' ? JSON.parse(json) : json;
    return createLedger(parsed);
  }
  function recordDecision(ledger, decision) {
    if (!ledger || typeof ledger.append !== 'function') throw new Error('recordDecision 需要账本实例');
    return ledger.append('DECISION', decision, decision && decision.asOf);
  }

  /* ---------------- 成绩单 ----------------
     trades: [{pnlR（首选）|pnl, status:'closed'|'invalidated'|'expired'|'open',
               predictedProb|probability, closedAt, hypothesisId}]
     口径：已决 = closed+invalidated+expired；open 单列不进分母。
     invalidated 无 pnlR 按 -1R 计（assumedLosses 计数明示）；expired 无 pnlR 按 0。
     胜率含失效亏损；期望=平均 R；PF=总盈利/|总亏损|；回撤在累计 R 曲线上
     （起始权益默认 100R，即 1R=1% 权益，ddPct 相对峰值权益）；
     ECE：10 个概率桶 |预测均值-实际胜率| 按样本加权；附 Brier。 */
  function scorecardCore(trades, opts) {
    var op = opts || {};
    var startEquityR = num(op.startEquityR) || 100;
    var resolved = [], open = 0, invalidated = 0, assumedLosses = 0;
    arr(trades).slice()
      .sort(function (a, b) { return (tsMs(a && a.closedAt) || 0) - (tsMs(b && b.closedAt) || 0); })
      .forEach(function (t) {
        if (!t || typeof t !== 'object') return;
        var status = String(t.status || 'closed').toLowerCase();
        if (status === 'open') { open++; return; }
        var v = num(t.pnlR) !== null ? num(t.pnlR) : num(t.pnl);
        if (status === 'invalidated') {
          invalidated++;
          if (v === null) { v = -1; assumedLosses++; }
        }
        if (v === null) v = 0;
        var p = num(t.predictedProb) !== null ? num(t.predictedProb) : num(t.probability);
        resolved.push({ value: v, prob: (p !== null && p >= 0 && p <= 1) ? p : null, status: status });
      });
    var n = resolved.length;
    if (!n) {
      return { trades: 0, open: open, invalidated: invalidated, assumedLosses: assumedLosses,
        wins: 0, losses: 0, winRate: null, expectancyR: null, totalR: 0,
        profitFactor: null, avgWinR: null, avgLossR: null,
        maxDrawdownR: 0, maxDrawdownPct: 0,
        calibration: { sampleSize: 0, ece: null, brier: null, bins: [] },
        reasons: ['无已决交易，成绩单为空（不编造胜率）'] };
    }
    var wins = resolved.filter(function (t) { return t.value > 0; });
    var losses = resolved.filter(function (t) { return t.value < 0; });
    var grossWin = wins.reduce(function (s, t) { return s + t.value; }, 0);
    var grossLoss = losses.reduce(function (s, t) { return s + t.value; }, 0);
    var totalR = resolved.reduce(function (s, t) { return s + t.value; }, 0);
    var equity = startEquityR, peak = startEquityR, maxDd = 0, maxDdPct = 0;
    resolved.forEach(function (t) {
      equity += t.value;
      if (equity > peak) peak = equity;
      var dd = peak - equity;
      if (dd > maxDd) { maxDd = dd; maxDdPct = peak > 0 ? dd / peak * 100 : 0; }
    });
    var withProb = resolved.filter(function (t) { return t.prob !== null; });
    var bins = [], ece = null, brier = null;
    if (withProb.length) {
      var weightedGap = 0;
      for (var b = 0; b < 10; b++) {
        var inBin = withProb.filter(function (t) {
          return Math.min(9, Math.floor(t.prob * 10)) === b;
        });
        if (!inBin.length) continue;
        var predMean = inBin.reduce(function (s, t) { return s + t.prob; }, 0) / inBin.length;
        var actual = inBin.filter(function (t) { return t.value > 0; }).length / inBin.length;
        weightedGap += inBin.length / withProb.length * Math.abs(predMean - actual);
        bins.push({ bin: b, range: [b / 10, (b + 1) / 10], count: inBin.length,
          predictedMean: r4(predMean), actualWinRate: r4(actual) });
      }
      ece = r4(weightedGap);
      brier = r4(withProb.reduce(function (s, t) {
        return s + Math.pow(t.prob - (t.value > 0 ? 1 : 0), 2);
      }, 0) / withProb.length);
    }
    return {
      trades: n, open: open, invalidated: invalidated, assumedLosses: assumedLosses,
      wins: wins.length, losses: losses.length,
      winRate: r4(wins.length / n), expectancyR: r4(totalR / n), totalR: r4(totalR),
      profitFactor: grossLoss < 0 ? r4(grossWin / Math.abs(grossLoss))
        : (grossWin > 0 ? Infinity : null),
      avgWinR: wins.length ? r4(grossWin / wins.length) : null,
      avgLossR: losses.length ? r4(grossLoss / losses.length) : null,
      maxDrawdownR: r4(maxDd), maxDrawdownPct: r4(maxDdPct),
      calibration: { sampleSize: withProb.length, ece: ece, brier: brier, bins: bins },
      reasons: []
    };
  }
  function scorecard(trades, opts) {
    var card = scorecardCore(trades, opts);
    var byHypothesis = {};
    arr(trades).forEach(function (t) {
      var id = t && t.hypothesisId ? String(t.hypothesisId) : null;
      if (id) { (byHypothesis[id] = byHypothesis[id] || []).push(t); }
    });
    card.byHypothesis = {};
    Object.keys(byHypothesis).forEach(function (id) {
      card.byHypothesis[id] = scorecardCore(byHypothesis[id], opts);
    });
    return card;
  }

  return {
    VERSION: VERSION, version: VERSION,
    HYPOTHESES: HYPOTHESES, listHypotheses: listHypotheses, getHypothesis: getHypothesis,
    validatePointInTime: validatePointInTime, normalizeCandles: normalizeCandles,
    emaSeries: emaSeries, trendScore: trendScore, TREND_WEIGHTS: TREND_WEIGHTS,
    momentumReturns: momentumReturns, crossSectionalMomentum: crossSectionalMomentum,
    fundingHarvest: fundingHarvest, FUNDING_DEFAULTS: FUNDING_DEFAULTS,
    assessRisk: assessRisk, positionSize: positionSize, RISK_LIMITS: RISK_LIMITS,
    decide: decide, DECIDE_DEFAULTS: DECIDE_DEFAULTS,
    createLedger: createLedger, verifyLedger: verifyLedger,
    ledgerFromJSON: ledgerFromJSON, recordDecision: recordDecision,
    scorecard: scorecard, sha256Hex: sha256Hex, canonical: canonical
  };
});
