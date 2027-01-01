/* 链上雷达 v3.62 —— 📌插针指标（黄金插针逻辑加密化）。
 * 借鉴黄金 XAUUSD 插针指标方法：ATR 通道 + 影线刺穿收回 + 量比确认。
 * 加密波动远大于黄金，参数全部 ATR 归一、不照搬黄金点数：
 *   通道 = EMA20 中轴 ± k×ATR14（k 默认1.6，黄金常用约1.0-1.5，
 *          加密影线更长，k 太小满屏假针，故放宽并要求多重确认）
 *   下插针(做多向) = 最低价刺穿下轨、收盘收回轨内、
 *          下影线占比≥55%、整根振幅≥0.8×ATR、量比≥1.3（对前20根中位量）
 *   上插针(做空向) = 对称。
 * 防未来函数：通道/ATR/量比基线只用信号根之前的K线算。
 * 形成中K线只标「盘中刺穿未确认」，收盘确认才提醒/入账。
 * v3.63 收紧：信号 time=15m开盘时刻、at=收盘时刻(time+15m)，判定以收盘为准；
 *   提醒/入账加墙钟新鲜度（收盘后<45分钟，数据冻结的旧针不冒充新针）；
 *   量比未知或量样本<10根只标「未确认（量未知）」，不确认/不提醒/不入账；
 *   成绩单判定宽限15分钟，迟到标错过、不用现价冒充到期价。
 * 证据分0-100是证据强弱不是胜率；只提醒不自动下单；账本哈希链
 * 1h/4h/24h判定，样本<20不报胜率。山寨做多向只作风险提示语境，
 * 不触发模拟多单（与山寨只做空规矩一致，界面明示）。 */
(function (g) {
  'use strict';
  var VERSION = '3.63';
  var DEFAULTS = { emaN: 20, atrN: 14, k: 1.6, wickRatio: 0.55,
    rangeAtr: 0.8, volRatio: 1.3, volBaseN: 20, pierceAtr: 0.12 };
  var BAR_MS = 15 * 60e3;          /* 15m 一根 */
  var FRESH_MS = 45 * 60e3;        /* 收盘后45分钟内才算新针 */
  var MIN_VOL_SAMPLES = 10;        /* 量比基线至少10根有量才可信 */
  var CLOCK_SKEW_MS = 5 * 60e3;    /* 允许的时钟偏差（收盘时刻略超前不误杀） */
  function num(v) { var n = Number(v); return isFinite(n) ? n : null; }
  function median(a) {
    if (!a.length) return null;
    var s = a.slice().sort(function (x, y) { return x - y; });
    return s[Math.floor(s.length / 2)];
  }
  function clean(cs) {
    return (cs || []).filter(function (c) {
      return c && num(c.open) > 0 && num(c.high) > 0 && num(c.low) > 0 && num(c.close) > 0;
    });
  }
  /* 信号收盘时刻：优先 at/closeTime（已是收盘），否则 time(开盘)+15m */
  function closeTimeOf(sig) {
    if (!sig) return null;
    var at = num(sig.at != null ? sig.at : sig.closeTime);
    if (at != null) return at;
    var t = num(sig.time != null ? sig.time : sig.t);
    return t == null ? null : t + BAR_MS;
  }
  /* 墙钟新鲜度：收盘后 [−时钟偏差, 45分钟) 才算新；时刻未知返回 null（不可核实） */
  function freshAgeMs(sig, now) {
    var close = closeTimeOf(sig);
    if (close == null || num(now) == null) return null;
    return now - close;
  }
  function isFresh(sig, now) {
    var age = freshAgeMs(sig, now);
    return age != null && age >= -CLOCK_SKEW_MS && age < FRESH_MS;
  }
  /* 量是否可信：量比算得出且基线样本≥10。字段缺失（旧调用方）返回 null 不误杀，
     scan 产出的信号恒带 volRatio/volSamples/confirmed，真实路径必被核到。 */
  function volKnown(sig) {
    if (!sig) return false;
    if (sig.confirmed === false) return false;
    if (sig.volRatio === null) return false;
    if (sig.volSamples != null && sig.volSamples < MIN_VOL_SAMPLES) return false;
    return true;
  }
  /* 信号根 i 之前的 EMA/ATR（Wilder 平滑），样本不足返回 null */
  function baseAt(cs, i, o) {
    if (i < Math.max(o.emaN, o.atrN) + 2) return null;
    var kE = 2 / (o.emaN + 1), ema = cs[0].close, atr = null;
    for (var j = 1; j < i; j++) {
      ema = cs[j].close * kE + ema * (1 - kE);
      var tr = Math.max(cs[j].high - cs[j].low,
        Math.abs(cs[j].high - cs[j - 1].close), Math.abs(cs[j].low - cs[j - 1].close));
      atr = atr == null ? tr : (atr * (o.atrN - 1) + tr) / o.atrN;
    }
    if (!(atr > 0)) return null;
    var vols = cs.slice(Math.max(0, i - o.volBaseN), i)
      .map(function (c) { return num(c.volume) || 0; }).filter(function (v) { return v > 0; });
    return { ema: ema, atr: atr, upper: ema + o.k * atr, lower: ema - o.k * atr,
      medVol: median(vols), volSamples: vols.length };
  }
  function detectAt(cs, i, o, forming) {
    var c = cs[i], b = baseAt(cs, i, o);
    if (!b) return null;
    var range = c.high - c.low;
    if (!(range > 0) || range < o.rangeAtr * b.atr) return null;
    var dnWick = (Math.min(c.open, c.close) - c.low) / range;
    var upWick = (c.high - Math.max(c.open, c.close)) / range;
    var vol = num(c.volume) || 0;
    var vr = b.medVol > 0 && vol > 0 ? vol / b.medVol : null;
    var needPierce = o.pierceAtr * b.atr;
    /* 量确认门：量比未知或基线样本<10，形态再像也只标未确认（量未知） */
    var volOk = vr != null && b.volSamples >= MIN_VOL_SAMPLES;
    var mk = function (kind, dir, ratio, pierce, band) {
      var confirmed = volOk && vr >= o.volRatio && !forming;
      var score = Math.round(Math.min(100,
        40 + (ratio - o.wickRatio) * 80 +
        Math.min(20, pierce / b.atr * 25) +
        (vr == null ? 0 : Math.min(15, (vr - o.volRatio) * 8)) +
        Math.min(10, range / b.atr * 4)));
      var openTime = c.time != null ? num(c.time) : num(c.t);
      return { kind: kind, dir: dir, time: openTime,
        at: openTime == null ? null : openTime + BAR_MS,
        closeTime: openTime == null ? null : openTime + BAR_MS,
        price: c.close, tip: dir === '做多' ? c.low : c.high,
        stop: dir === '做多' ? c.low - 0.15 * b.atr : c.high + 0.15 * b.atr,
        target: b.ema, band: band, ema: b.ema, atr: b.atr,
        atrPct: b.atr / c.close * 100, wickRatio: ratio,
        rangeAtr: range / b.atr, pierceAtr: pierce / b.atr,
        volRatio: vr, volSamples: b.volSamples, score: score,
        forming: !!forming, confirmed: confirmed,
        unconfirmedReason: confirmed ? null
          : forming ? '盘中未收盘，未确认'
          : !volOk ? '未确认（量未知）：' + (vr == null
              ? '量比算不出（信号根或基线量缺失）'
              : '量比基线仅' + b.volSamples + '根有量（需≥' + MIN_VOL_SAMPLES + '根）') +
            '，不确认不提醒不入账'
          : '量比未达阈值，未确认',
        evidence: kind + (confirmed ? '' : '（未确认）') + '：影线占比' +
          Math.round(ratio * 100) + '%（阈值≥' +
          Math.round(o.wickRatio * 100) + '%）· 刺穿通道' + (pierce / b.atr).toFixed(2) +
          '×ATR后收盘收回 · 振幅' + (range / b.atr).toFixed(1) + '×ATR · 量比' +
          (!volOk ? '未知（基线' + b.volSamples + '/' + o.volBaseN + '根有量，需≥' +
              MIN_VOL_SAMPLES + '根，未确认量未知）'
            : vr.toFixed(1) + '倍（阈值≥' + o.volRatio + '，基线' + b.volSamples + '根）') +
          ' · 通道EMA' + o.emaN + '±' + o.k + '×ATR（加密归一，非黄金点数）' };
    };
    /* 下插针：刺穿下轨够深、收盘收回轨内、影线占比达标；
       量可信时还须量比达标才算确认，量未知只返回未确认形态（scan 不进确认列表） */
    if (c.low <= b.lower - needPierce && c.close > b.lower && dnWick >= o.wickRatio &&
        (!volOk || vr >= o.volRatio))
      return mk('下插针', '做多', dnWick, b.lower - c.low, b.lower);
    if (c.high >= b.upper + needPierce && c.close < b.upper && upWick >= o.wickRatio &&
        (!volOk || vr >= o.volRatio))
      return mk('上插针', '做空', upWick, c.high - b.upper, b.upper);
    return null;
  }
  /* scan(cs, opts): opts.excludeLast=true 时末根为形成中，只标未确认。
     返回 {signals(已收盘且已确认,近→远), latest, forming,
           unconfirmed(量未知未确认,近→远), base(当前通道), unknown}
     量未知形态不进 signals/latest，避免界面/提醒/入账把它当确认针。 */
  function scan(csIn, opts) {
    opts = opts || {};
    var o = Object.assign({}, DEFAULTS, opts.params || {});
    var cs = clean(csIn);
    var need = Math.max(o.emaN, o.atrN) + 3;
    if (cs.length < need)
      return { signals: [], latest: null, forming: null, unconfirmed: [],
        base: null,
        unknown: 'K线只有' + cs.length + '根（需≥' + need + '根算EMA/ATR通道），判未知不编信号' };
    var closedN = opts.excludeLast ? cs.length - 1 : cs.length;
    var signals = [], unconfirmed = [];
    for (var i = need - 1; i < closedN; i++) {
      var s = detectAt(cs, i, o, false);
      if (s) {
        s.ageBars = closedN - 1 - i;
        if (s.confirmed) signals.push(s); else unconfirmed.push(s);
      }
    }
    signals.reverse(); unconfirmed.reverse();
    var forming = null;
    if (opts.excludeLast) {
      forming = detectAt(cs, cs.length - 1, o, true);
      if (forming) forming.note = '盘中刺穿未确认：等这根收盘收回才算插针，盘中不提醒不入账' +
        (forming.volRatio == null || forming.volSamples < MIN_VOL_SAMPLES
          ? '；且量未知（基线' + forming.volSamples + '根），收盘后量仍未知也不确认' : '');
    }
    var latest = signals[0] || null;
    return { signals: signals.slice(0, 30), latest: latest,
      forming: forming, unconfirmed: unconfirmed.slice(0, 30),
      base: baseAt(cs, closedN, o), params: o, bars: cs.length,
      /* 无确认针但有量未知形态时借 unknown 通道明示，界面不显示成「正常波动」 */
      unknown: !latest && unconfirmed.length
        ? '近端有' + unconfirmed[0].kind + '形态但' + unconfirmed[0].unconfirmedReason
        : null };
  }
  /* 全市场预筛：成交额前列 + 24h波动大优先（插针多发于高波动币） */
  function pickCandidates(tickers, limit) {
    limit = limit || 60;
    var rows = (tickers || []).filter(function (t) {
      return t && t.symbol && num(t.price) > 0 && num(t.volume) > 0;
    });
    var byVol = rows.slice().sort(function (a, b) { return b.volume - a.volume; });
    var byMove = rows.slice().sort(function (a, b) {
      return Math.abs(num(b.change) || 0) - Math.abs(num(a.change) || 0);
    });
    var picked = {}, out = [];
    function take(list, quota) {
      var added = 0;
      for (var i = 0; i < list.length && added < quota && out.length < limit; i++)
        if (!picked[list[i].symbol]) { picked[list[i].symbol] = 1; out.push(list[i]); added++; }
    }
    take(byVol, Math.ceil(limit * 0.7));
    take(byMove, Math.ceil(limit * 0.3));
    take(byVol, limit);
    return out;
  }
  function defaultConfig() {
    return { enabled: true, vibrate: true, sound: true, systemNotify: true,
      dirs: { '做多': true, '做空': true }, cooldownMin: 60, minScore: 55 };
  }
  function mergeConfig(saved) {
    var c = defaultConfig();
    if (!saved || typeof saved !== 'object') return c;
    ['enabled', 'vibrate', 'sound', 'systemNotify'].forEach(function (k) {
      if (saved[k] != null) c[k] = !!saved[k];
    });
    if (saved.dirs) ['做多', '做空'].forEach(function (d) {
      if (saved.dirs[d] != null) c.dirs[d] = !!saved.dirs[d];
    });
    if (num(saved.cooldownMin) != null)
      c.cooldownMin = Math.max(15, Math.min(1440, num(saved.cooldownMin)));
    if (num(saved.minScore) != null)
      c.minScore = Math.max(0, Math.min(95, num(saved.minScore)));
    return c;
  }
  function shouldAlert(cfg, sig, lastAt, now) {
    cfg = mergeConfig(cfg);
    if (!cfg.enabled || !sig || sig.forming) return false;
    if (!volKnown(sig)) return false; /* 量未知/未确认不提醒 */
    if (cfg.dirs[sig.dir] === false) return false;
    if (sig.score < cfg.minScore) return false;
    if (sig.ageBars != null && sig.ageBars > 1) return false; /* 只提醒刚收盘的新针 */
    /* 墙钟新鲜度：ageBars 只数根数，数据冻结时旧针 ageBars 仍是0；
       有收盘时刻就必须核 now−(time+15m)<45分钟，旧针不冒充刚确认 */
    if (closeTimeOf(sig) != null && !isFresh(sig, now == null ? Date.now() : now))
      return false;
    if (lastAt && now - lastAt < cfg.cooldownMin * 60000) return false;
    return true;
  }
  function conclusionText(results) {
    var all = (results || []).filter(function (r) { return r && r.latest; });
    /* 只统计近端 ageBars≤4（约1小时内收盘确认）；更旧的不算近端，
       更不能说成刚确认。ageBars 缺失=年龄不可核实，同样不计入近端。 */
    var arr = all.filter(function (r) {
      return r.latest.ageBars != null && r.latest.ageBars <= 4 &&
        r.latest.confirmed !== false;
    });
    var stale = all.length - arr.length;
    if (!arr.length)
      return '现在结论：全市场暂无近端确认插针（只算最近4根15m内收盘确认的，' +
        'ATR通道刺穿收回+影线占比+量比三重达标才算，不硬凑）' +
        (stale ? '；另有' + stale + '个币的插针已超过4根15m或年龄不可核实，不算近端、不冒充刚确认' : '') +
        '。扫描持续进行，有新针侧边小卡提醒。';
    var dn = arr.filter(function (r) { return r.latest.dir === '做多'; }).length;
    var top = arr.slice().sort(function (a, b) { return b.latest.score - a.latest.score; })[0];
    var oldest = Math.max.apply(null, arr.map(function (r) { return r.latest.ageBars; }));
    return '现在结论：' + arr.length + ' 个币近端有插针（下插针' + dn + ' · 上插针' +
      (arr.length - dn) + '，只算 ageBars≤4），最强 ' + top.symbol + ' ' + top.latest.kind +
      ' 证据分' + top.latest.score + '；其中最旧一根是' + oldest + '根15m前收盘确认' +
      (oldest === 0 ? '（刚收盘）' : '（约' + oldest * 15 + '分钟前收盘，不是刚确认）') +
      (stale ? '；另有' + stale + '个更旧的未计入近端' : '') +
      '。证据分非胜率，只提醒不下单，山寨下插针只作风险提示（山寨只做空）。';
  }
  /* ── 账本：哈希链、证据冻结、1h/4h/24h判定（与启动雷达同口径） ── */
  function hashStr(s) {
    var h1 = 0x811c9dc5, h2 = 5381;
    for (var i = 0; i < s.length; i++) {
      h1 = Math.imul(h1 ^ s.charCodeAt(i), 0x01000193) >>> 0;
      h2 = ((h2 * 33) ^ s.charCodeAt(i)) >>> 0;
    }
    return ('0000000' + h1.toString(16)).slice(-8) + ('0000000' + h2.toString(16)).slice(-8);
  }
  function entryHash(e) {
    return hashStr([e.prevHash || '', e.at, e.symbol, e.kind, e.dir, e.score,
      e.price, (e.evidence || []).join('|'),
      JSON.stringify(e.metrics || {})].join('#'));
  }
  /* appendLedger(list, core, now?): core.at 必须是收盘时刻（信号 at=time+15m）；
     只给 core.time(开盘) 时自动 +15m。入账加墙钟新鲜度：收盘后≥45分钟的旧针
     不入账（数据冻结/迟扫到的针不能事后补记进成绩单）。 */
  function appendLedger(list, core, nowOpt) {
    var out = (list || []).slice();
    if (!core) return { list: out, added: false, reason: '无信号不入账' };
    if (core.injected || core.test)
      return { list: out, added: false, reason: '测试提醒不入账，不污染成绩单' };
    var metrics = core.metrics || {};
    if (core.confirmed === false || core.volRatio === null ||
        metrics.volRatio === null ||
        (core.volSamples != null && core.volSamples < MIN_VOL_SAMPLES) ||
        (metrics.volSamples != null && metrics.volSamples < MIN_VOL_SAMPLES))
      return { list: out, added: false,
        reason: '未确认（量未知）不入账：量比未知或量样本<' + MIN_VOL_SAMPLES + '根' };
    var at = num(core.at);
    if (at == null && num(core.time) != null) at = num(core.time) + BAR_MS;
    if (at == null)
      return { list: out, added: false, reason: '信号收盘时刻未知，不入账' };
    var now = num(nowOpt) != null ? num(nowOpt)
      : num(core.now) != null ? num(core.now) : Date.now();
    var age = now - at;
    if (age >= FRESH_MS)
      return { list: out, added: false,
        reason: '旧针不入账：收盘已过' + Math.round(age / 60000) +
          '分钟（≥45分钟），不事后补记成绩单' };
    if (age < -CLOCK_SKEW_MS)
      return { list: out, added: false, reason: '信号尚未收盘（收盘时刻在未来），未确认不入账' };
    var dup = out.some(function (e) {
      return e.symbol === core.symbol && e.kind === core.kind &&
        Math.abs(at - e.at) < 3600e3;
    });
    if (dup) return { list: out, added: false, reason: '同币同向插针1小时内已入账，不重复记' };
    var e = { at: at, symbol: core.symbol, kind: core.kind, dir: core.dir,
      score: core.score, price: core.price,
      evidence: (core.evidence || []).slice(), metrics: core.metrics || {},
      h1: null, h4: null, h24: null,
      prevHash: out.length ? out[out.length - 1].hash : 'GENESIS' };
    e.hash = entryHash(e);
    out.push(e);
    return { list: out, added: true, entry: e };
  }
  function verifyChain(list) {
    var prev = 'GENESIS';
    for (var i = 0; i < (list || []).length; i++) {
      var e = list[i];
      if (e.prevHash !== prev || e.hash !== entryHash(e)) return { ok: false, index: i };
      prev = e.hash;
    }
    return { ok: true, count: (list || []).length };
  }
  /* 判定宽限≤15分钟：到期15分钟内拿到的价才算到期价；再迟标错过，
     绝不用迟到现价冒充1h/4h/24h到期价（与界面文案一致） */
  var JUDGE_GRACE_MS = 15 * 60e3;
  function judgeLedger(list, priceOf, now) {
    var changed = 0;
    var out = (list || []).map(function (e) {
      var c = Object.assign({}, e);
      var px = priceOf ? num(priceOf(e.symbol)) : null;
      [['h1', 3600e3], ['h4', 4 * 3600e3], ['h24', 24 * 3600e3]].forEach(function (w) {
        if (c[w[0]] != null || c[w[0] + 'Missed']) return;
        var late = now - (e.at + w[1]);
        if (late < 0) return;
        if (late > JUDGE_GRACE_MS) { c[w[0] + 'Missed'] = true; changed++; }
        else if (px != null && e.price) {
          var r = (px - e.price) / e.price * 100;
          c[w[0]] = +(e.dir === '做空' ? -r : r).toFixed(2); changed++;
        }
      });
      return c;
    });
    return { list: out, changed: changed };
  }
  function scorecard(list) {
    function stat(rows, key) {
      var done = rows.filter(function (e) { return e[key] != null; });
      var wins = done.filter(function (e) { return e[key] > 0; }).length;
      var avg = done.length
        ? done.reduce(function (a, e) { return a + e[key]; }, 0) / done.length : null;
      return { n: done.length, wins: wins,
        missed: rows.filter(function (e) { return e[key + 'Missed']; }).length,
        winRate: done.length >= 20 ? Math.round(wins / done.length * 1000) / 10 : null,
        avgRet: avg == null ? null : +avg.toFixed(2),
        insufficient: done.length < 20, need: Math.max(0, 20 - done.length) };
    }
    var byKind = {};
    ['下插针', '上插针'].forEach(function (k) {
      var rows = (list || []).filter(function (e) { return e.kind === k; });
      byKind[k] = { total: rows.length, h1: stat(rows, 'h1'),
        h4: stat(rows, 'h4'), h24: stat(rows, 'h24') };
    });
    return { total: (list || []).length, byKind: byKind,
      h1: stat(list || [], 'h1'), h4: stat(list || [], 'h4'),
      h24: stat(list || [], 'h24'),
      note: '样本<20只报已判定笔数与平均方向收益，不报胜率；上插针以之后下跌为判定对；判定以收盘时刻起算，到期超15分钟标错过判定不计入、不用现价冒充到期价。' };
  }
  var api = { VERSION: VERSION, DEFAULTS: DEFAULTS, scan: scan,
    pickCandidates: pickCandidates, defaultConfig: defaultConfig,
    mergeConfig: mergeConfig, shouldAlert: shouldAlert,
    conclusionText: conclusionText, appendLedger: appendLedger,
    judgeLedger: judgeLedger, scorecard: scorecard, verifyChain: verifyChain,
    BAR_MS: BAR_MS, FRESH_MS: FRESH_MS, MIN_VOL_SAMPLES: MIN_VOL_SAMPLES,
    JUDGE_GRACE_MS: JUDGE_GRACE_MS, closeTimeOf: closeTimeOf, isFresh: isFresh,
    _baseAt: baseAt };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  g.CRWick = api;
})(typeof window !== 'undefined' ? window : globalThis);
