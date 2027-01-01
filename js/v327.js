/* 链上雷达 v3.53 —— 今日决策三屏（结论先行版）
 * v3.53 焦点币日线不足200根强制弃权、冲突弃权账本记最终动作、校准样本接成绩单。
 * v3.52 修复灰字恒未知：接通日线数据管道（成交额前40候选池日线，
 * 只用已收盘日线，point-in-time=只用当时已知数据防未来函数），
 * 趋势分/覆盖率/概率先验/期望给真实数值；样本真不足写清还差多少。
 * 风控说明/R口径/账本/策略说明默认折叠，第一屏只留结论+理由+下一步。
 *
 * 铁律不变：默认弃权、默认模拟、真实默认关；门槛不降低、不编造；
 * 账本 append-only 哈希链；旧追涨评分只是影子对照（默认关）。
 * Node 可 require 纯函数（evaluateDaily/buildModel/cardsHTML）做单测。 */
(function (root) {
  'use strict';
  var VERSION = '3.63';
  var DAY_MS = 86400000;
  var LEDGER_KEY = 'chainradar.decision.ledger.v1';
  var LEDGER_BACKUP_KEY = 'chainradar.decision.ledger.v1.corrupt-backup';
  var AUTOSIM_KEY = 'chainradar.autosim.v1';
  var UI_KEY = 'chainradar.ui.v2';
  var LEGACY_KEY = 'chainradar.v327.legacyOrder';
  var POOL_SIZE = 40;          /* 候选池：成交额前40（含当前币） */
  var DAILY_LIMIT = 260;       /* 日线根数（趋势分需200根算EMA200） */
  var MIN_BARS = 200;          /* 足够历史门槛：>=200根已收盘日线 */
  var CACHE_MS = 30 * 60000;   /* 日线评估缓存30分钟，请求合并防风暴 */
  var FAIL_CACHE_MS = 5 * 60000;

  function num(x) {
    if (x === null || x === undefined || x === '' || typeof x === 'boolean') return null;
    var n = Number(x); return isFinite(n) ? n : null;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function todayKey(now) {
    var d = new Date(now == null ? Date.now() : now);
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function fmtDate(ts) {
    if (!ts) return '未知';
    var d = new Date(ts);
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }
  function fmtPct(x, digits) {
    var n = num(x); if (n === null) return '未知';
    return (n > 0 ? '+' : '') + n.toFixed(digits == null ? 2 : digits) + '%';
  }
  function fmtUsd(x) {
    var n = num(x); if (n === null) return '未知';
    return (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
  }
  function core() {
    if (root && root.CRDecisionCore) return root.CRDecisionCore;
    if (typeof require === 'function') { try { return require('./decision-core.js'); } catch (e) {} }
    return null;
  }
  function hunting() {
    if (root && root.CRHunting) return root.CRHunting;
    if (typeof require === 'function') { try { return require('./hunting.js'); } catch (e) {} }
    return null;
  }

  /* ── 日线管道纯函数 ──
   * 只保留已收盘日线：开盘时间 t + 1天 <= now 才算收盘。
   * 未收盘（今天这根）和未来时间戳一律拦截不用，并计数明示。 */
  function normBar(r) {
    if (Array.isArray(r)) {
      var at = num(r[0]);
      if (at !== null && at < 1e12) at = at * 1000; /* v3.53 数组行秒级时间戳转毫秒 */
      return { t: at, open: num(r[1]), high: num(r[2]), low: num(r[3]),
        close: num(r[4]), volume: num(r[5]) };
    }
    if (!r || typeof r !== 'object') return null;
    var t = num(r.t !== undefined ? r.t : (r.time !== undefined ? r.time : r.timestamp));
    if (t !== null && t < 1e12) t = t * 1000;
    return { t: t,
      open: num(r.open !== undefined ? r.open : r.o),
      high: num(r.high !== undefined ? r.high : r.h),
      low: num(r.low !== undefined ? r.low : r.l),
      close: num(r.close !== undefined ? r.close : r.c),
      volume: num(r.volume !== undefined ? r.volume : r.v) };
  }
  function closedDailyBars(rows, now) {
    now = num(now) || Date.now();
    var byT = {}, droppedUnclosed = 0, droppedFuture = 0, invalid = 0;
    (Array.isArray(rows) ? rows : []).forEach(function (r) {
      var b = normBar(r);
      if (!b || b.t === null || b.close === null || b.close <= 0) { invalid++; return; }
      if (b.t > now) { droppedFuture++; return; }              /* 未来数据拦截 */
      if (b.t + DAY_MS > now) { droppedUnclosed++; return; }    /* 未收盘不用 */
      if (b.open === null) b.open = b.close;
      if (b.high === null) b.high = Math.max(b.open, b.close);
      if (b.low === null) b.low = Math.min(b.open, b.close);
      b.closeTime = b.t + DAY_MS;
      byT[b.t] = b;
    });
    var bars = Object.keys(byT).map(function (k) { return byT[k]; })
      .sort(function (a, b) { return a.t - b.t; });
    return { bars: bars, droppedUnclosed: droppedUnclosed,
      droppedFuture: droppedFuture, invalid: invalid,
      cutoff: bars.length ? bars[bars.length - 1].closeTime : null,
      lastBarDate: bars.length ? bars[bars.length - 1].t : null };
  }
  function atrDaily(bars, n) {
    n = n || 14;
    if (!bars || bars.length < 3) return null;
    var s = 0, c = 0;
    for (var i = Math.max(1, bars.length - n); i < bars.length; i++) {
      var tr = Math.max(bars[i].high - bars[i].low,
        Math.abs(bars[i].high - bars[i - 1].close),
        Math.abs(bars[i].low - bars[i - 1].close));
      s += tr; c++;
    }
    return c ? s / c : null;
  }

  /* 评估候选池日线 -> 真实趋势分/覆盖率/概率/期望 + decide() 结论。
   * input: {now, symbol, candidates:[{symbol, rows|bars, funding, error}],
   *         risk:{equity, dayPnlPct, requestedRiskPct, openRiskPct},
   *         calibration:{sampleSize}}
   * 覆盖率 = 有足够日线历史（>=200根已收盘且趋势分可算）的币数 / 候选总数。
   * 门槛不降：覆盖<90% 或 |趋势分|<40 或概率/期望/风控不过 -> 弃权，
   * 理由带实际数值。概率先验未校准时收缩封顶，明示还差多少校准样本。 */
  function evaluateDaily(input) {
    input = input || {};
    var dc = core(), now = num(input.now) || Date.now();
    var symbol = input.symbol ? String(input.symbol).toUpperCase() : null;
    var cands = Array.isArray(input.candidates) ? input.candidates : [];
    var rows = cands.map(function (c) {
      var sym = String((c && c.symbol) || '').toUpperCase();
      var closed = closedDailyBars(c && (c.rows || c.bars), now);
      var trend = dc ? dc.trendScore(closed.bars, { asOf: now }) : null;
      var sufficient = !!(trend && trend.score !== null && trend.coverage >= 0.9 &&
        closed.bars.length >= MIN_BARS);
      return { symbol: sym, bars: closed.bars, barCount: closed.bars.length,
        cutoff: closed.cutoff, droppedUnclosed: closed.droppedUnclosed,
        droppedFuture: closed.droppedFuture, trend: trend,
        score: trend ? trend.score : null, sufficient: sufficient,
        funding: num(c && c.funding), error: (c && c.error) || null };
    });
    var total = rows.length;
    var sufficientCount = rows.filter(function (r) { return r.sufficient; }).length;
    var poolCoverage = total ? sufficientCount / total : null;
    var focus = null;
    rows.forEach(function (r) { if (symbol && r.symbol === symbol) focus = r; });
    if (!focus && rows.length) {
      /* 当前币不在池里：选趋势分绝对值最大的足够历史币作今日决策对象并明示 */
      var sorted = rows.filter(function (r) { return r.sufficient; })
        .sort(function (a, b) { return Math.abs(b.score) - Math.abs(a.score); });
      focus = sorted[0] || rows[0];
    }
    var pit = null, pitOk = false;
    if (dc && focus && focus.bars.length) {
      pit = dc.validatePointInTime(focus.bars, now, { maxAgeMs: 3 * DAY_MS });
      /* 过期按最后一根收盘时间算（日线开盘时间天然早1天，不能误判过期） */
      pitOk = pit.ok && focus.cutoff !== null && (now - focus.cutoff) <= 2 * DAY_MS;
    }
    /* 模拟计划价位：入场=最后收盘，止损1.5倍日ATR，止盈3倍（盈亏比2），仅模拟 */
    var entry = focus && focus.bars.length ? focus.bars[focus.bars.length - 1].close : null;
    var atr = focus ? atrDaily(focus.bars) : null;
    var dirSign = focus && focus.score !== null ? (focus.score > 0 ? 1 : -1) : 0;
    var stop = (entry !== null && atr && dirSign) ? entry - dirSign * 1.5 * atr : null;
    var target = (entry !== null && atr && dirSign) ? entry + dirSign * 3 * atr : null;

    var decision = null;
    if (dc && focus) {
      var trendForDecide = focus.trend ? {
        score: focus.trend.score,
        /* v3.53 池覆盖率不能冒充焦点覆盖：门槛取池覆盖与焦点分量覆盖较小者，
         * 两者都过 90% 才算过；各自数值分开保留供说明。 */
        coverage: (poolCoverage === null || focus.trend.coverage === null ||
            focus.trend.coverage === undefined)
          ? null : Math.min(poolCoverage, focus.trend.coverage),
        poolCoverage: poolCoverage,
        focusCoverage: focus.trend.coverage,
        componentCoverage: focus.trend.coverage,
        bars: focus.barCount, pit: pit
      } : null;
      decision = dc.decide({
        hypothesisId: 'H-TREND',
        symbol: focus.symbol,
        asOf: now,
        trend: trendForDecide,
        pitOk: pitOk,
        entry: entry, stop: stop, target: target,
        calibration: input.calibration || { sampleSize: 0 },
        risk: input.risk || {}
      });
    }
    /* 与 v3.50 综合强度一致口径：同公式算日线综合强度（证据分非胜率），
       方向与趋势决策相反时降为弃权并写清冲突，不双头喊单。 */
    var composite = null, compositeConflict = false;
    var hunt = hunting();
    if (hunt && focus && focus.bars.length >= 30) {
      try {
        composite = hunt.composite(focus.bars, {
          funding: focus.funding, trendScore: focus.score });
      } catch (e) { composite = null; }
    }
    var action = decision ? decision.action : 'ABSTAIN';
    if (composite && (action === 'LONG' || action === 'SHORT')) {
      var compDir = composite.dir === '做多' ? 'LONG' : composite.dir === '做空' ? 'SHORT' : null;
      if (compDir && compDir !== action) compositeConflict = true;
      /* v3.56 综合弃权但原始证据明显反向（点差≥15）同样冲突弃权，
         不因单族封顶把反向证据藏掉。 */
      var rawDir = composite.rawDir === '做多' ? 'LONG' : composite.rawDir === '做空' ? 'SHORT' : null;
      var ptDiff = Math.abs((composite.longPts || 0) - (composite.shortPts || 0));
      if (rawDir && rawDir !== action && ptDiff >= 15) compositeConflict = true;
    }
    /* v3.53 焦点币日线不足（sufficient=false，如不足200根）不得给 LONG/SHORT：
     * 池里别的币够不算数，强制弃权并写清根数。 */
    var focusSufficient = !!(focus && focus.sufficient);
    var insufficientReason = null;
    if (focus && !focusSufficient) {
      insufficientReason = focus.symbol + ' 日线只有 ' + focus.barCount + ' 根' +
        (focus.barCount < MIN_BARS
          ? '，不足 ' + MIN_BARS + ' 根（还差 ' + (MIN_BARS - focus.barCount) + ' 根）'
          : '，但趋势分量覆盖不足') + '，强制弃权不给方向';
      if (action === 'LONG' || action === 'SHORT') action = 'ABSTAIN';
    }
    if (compositeConflict) action = 'ABSTAIN';
    /* v3.53 最终动作回写 decision（副本，原始冻结对象不动）：账本入账的是
     * 最终 ABSTAIN，不是冲突前的 LONG/SHORT。rawAction 保留原判供对照。 */
    var rawDecision = decision;
    if (decision && decision.action !== action) {
      decision = Object.assign({}, decision, { action: action,
        rawAction: rawDecision.action, compositeConflict: compositeConflict,
        focusSufficient: focusSufficient, insufficientReason: insufficientReason });
    }
    var calibN = input.calibration && num(input.calibration.sampleSize) !== null
      ? num(input.calibration.sampleSize) : 0;
    return {
      ready: true, now: now, symbol: symbol,
      focusSymbol: focus ? focus.symbol : null,
      focusInPool: !!(symbol && focus && focus.symbol === symbol),
      rows: rows.map(function (r) {
        return { symbol: r.symbol, barCount: r.barCount, score: r.score,
          sufficient: r.sufficient, error: r.error };
      }),
      total: total, sufficientCount: sufficientCount,
      poolCoverage: poolCoverage,
      trendScore: focus ? focus.score : null,
      componentCoverage: focus && focus.trend ? focus.trend.coverage : null,
      barCount: focus ? focus.barCount : 0,
      cutoff: focus ? focus.cutoff : null,
      lastBarDate: focus && focus.bars.length ? focus.bars[focus.bars.length - 1].t : null,
      droppedUnclosed: focus ? focus.droppedUnclosed : 0,
      droppedFuture: focus ? focus.droppedFuture : 0,
      pitOk: pitOk, pit: pit,
      entry: entry, stop: stop, target: target, atr: atr,
      composite: composite, compositeConflict: compositeConflict,
      focusSufficient: focusSufficient, insufficientReason: insufficientReason,
      focusCoverage: focus && focus.trend ? focus.trend.coverage : null,
      calibrationSample: calibN,
      calibrationNeed: Math.max(0, 30 - calibN),
      decision: decision, rawDecision: rawDecision,
      action: action,
      failedCount: rows.filter(function (r) { return r.error; }).length
    };
  }

  /* 一句话结论（第一屏）：结论 + 最关键理由 + 下一步 */
  function plainConclusion(m) {
    var d = m && m.decision, daily = m && m.daily;
    if (m && m.dailyLoading) return '正在拉日线数据算趋势，先弃权不交易，几秒后自动出结论。';
    if (m && m.dailyError) return '日线数据没拉到（' + m.dailyError + '），先弃权，网络恢复后自动重试。';
    if (!daily || !daily.ready) return '日线数据还没加载完，先弃权不交易。';
    var covTx = daily.poolCoverage === null ? '未知'
      : Math.round(daily.poolCoverage * 100) + '%';
    var scoreTx = daily.trendScore === null ? '算不出（历史不足）'
      : (daily.trendScore > 0 ? '+' : '') + daily.trendScore;
    var sym = daily.focusSymbol || '未知币';
    if (daily.action === 'LONG' || daily.action === 'SHORT') {
      var compWarn = daily.composite && daily.composite.score < 55
        ? '但综合强度只有 ' + daily.composite.score + ' 分（' +
          (daily.composite.conflicts && daily.composite.conflicts.length
            ? daily.composite.conflicts.join('、') : '证据偏弱') +
          '），位置不好，等回踩或猎杀区扫完再动手，别追。'
        : '下一步看模拟持仓与失效位。';
      return sym + ' 今日' + (daily.action === 'LONG' ? '做多' : '做空') +
        '（仅模拟）：趋势分 ' + scoreTx + '，日线覆盖率 ' + covTx +
        '，趋势门槛全过。' + compWarn;
    }
    var reasons = [];
    if (daily.poolCoverage !== null && daily.poolCoverage < 0.9) {
      reasons.push('日线覆盖率 ' + covTx + ' 没到 90%（' + daily.sufficientCount + '/' +
        daily.total + ' 个币有足够历史）');
    }
    if (daily.focusSufficient === false) {
      reasons.push(daily.insufficientReason ||
        (sym + ' 日线只有 ' + daily.barCount + ' 根，不足 ' + MIN_BARS + ' 根'));
    } else if (daily.trendScore === null) {
      reasons.push(sym + ' 日线只有 ' + daily.barCount + ' 根，不足 ' + MIN_BARS + ' 根算不出趋势分');
    } else if (Math.abs(daily.trendScore) < 40) {
      reasons.push(sym + ' 趋势分 ' + scoreTx + '，绝对值没到 40，趋势不够强');
    }
    if (daily.compositeConflict) reasons.push('综合强度方向与趋势相反，冲突时不做');
    if (d && d.gates) {
      d.gates.filter(function (g) { return !g.pass; }).forEach(function (g) {
        if (g.key === 'portfolioRisk') reasons.push('风控拦截（见详情）');
        if (g.key === 'probability') reasons.push('概率先验没到 55%');
        if (g.key === 'expectedValue' && daily.trendScore !== null &&
            Math.abs(daily.trendScore) >= 40) reasons.push('期望收益没过门槛');
        if (g.key === 'pointInTime') reasons.push('日线时间校验没过（数据太旧或异常）');
      });
    }
    if (!reasons.length) reasons.push('门槛未全过（见详情逐项）');
    return '今天弃权不交易：' + reasons.join('；') + '。下一步：等明天新日线收盘后自动重算，或换趋势更强的币看。';
  }

  /* ── 账本 ── */
  function loadLedger(storage, dc) {
    dc = dc || core();
    if (!dc) return { ledger: null, error: '决策核心未加载，账本未知' };
    var raw = null;
    try { raw = storage && storage.getItem(LEDGER_KEY); } catch (e) {}
    if (!raw) return { ledger: dc.createLedger(), error: null, fresh: true };
    try {
      return { ledger: dc.ledgerFromJSON(raw), error: null, fresh: false };
    } catch (e) {
      try {
        if (storage && !storage.getItem(LEDGER_BACKUP_KEY)) storage.setItem(LEDGER_BACKUP_KEY, raw);
      } catch (e2) {}
      return { ledger: null, error: '账本校验失败，已保留原数据未覆盖：' + (e && e.message || e) };
    }
  }
  function saveLedger(storage, ledger) {
    if (!storage || !ledger) return false;
    try { if (ledger.length() > 1500 && ledger.rotate) ledger.rotate(1000); } catch (e) {}
    try { storage.setItem(LEDGER_KEY, ledger.toJSON()); return true; } catch (e) { return false; }
  }
  /* 每日决策入账：日线就绪的结论记一次；加载中的弃权不入账，
     免得真结论被同日去重挡住。旧版恒弃权记录已在账本的不改（哈希链）。 */
  function ensureTodayRecorded(storage, dc, decision, now, dailyReady) {
    var loaded = loadLedger(storage, dc);
    if (!loaded.ledger) return { ok: false, error: loaded.error, count: null, head: null, appended: false };
    var key = todayKey(now), entries = loaded.ledger.entries();
    var existsReady = false;
    for (var i = 0; i < entries.length; i++) {
      var p = entries[i].payload || {};
      if (entries[i].type === 'DECISION' && p.dateKey === key && p.dailyReady) existsReady = true;
    }
    var appended = false;
    if (decision && dailyReady && !existsReady) {
      loaded.ledger.append('DECISION',
        { dateKey: key, version: VERSION, dailyReady: true, decision: decision },
        decision.asOf || now);
      appended = saveLedger(storage, loaded.ledger);
    }
    var v = loaded.ledger.verify();
    return { ok: v.ok, error: v.ok ? null : ('账本校验未通过：' + v.reason),
      count: loaded.ledger.length(), head: loaded.ledger.head(), appended: appended };
  }

  /* ── 模型 ── */
  function buildModel(input) {
    input = input || {};
    var dc = core(), now = num(input.now) || Date.now();
    var autosim = input.autosim || null;
    var positions = autosim && Array.isArray(autosim.positions) ? autosim.positions : null;
    var trades = autosim && Array.isArray(autosim.trades) ? autosim.trades : null;
    var equity = autosim ? num(autosim.equity) : null;
    var dayStart = new Date(now); dayStart.setHours(0, 0, 0, 0);
    var dayPnl = trades ? trades.filter(function (t) { return t && num(t.closeAt) >= dayStart.getTime(); })
      .reduce(function (a, t) { return a + (num(t.pnl) || 0); }, 0) : null;
    var startEquity = (equity !== null && dayPnl !== null) ? equity - dayPnl : null;
    var dayPnlPct = (dayPnl !== null && startEquity !== null && startEquity > 0)
      ? dayPnl / startEquity * 100 : null;

    var daily = input.daily || null;
    var decision = null, decisionError = null;
    if (daily && daily.ready && daily.decision) {
      decision = daily.decision;
    } else if (dc) {
      try {
        decision = dc.decide({
          hypothesisId: 'H-TREND', symbol: input.symbol || null, asOf: now,
          risk: { equity: equity, dayPnlPct: dayPnlPct, requestedRiskPct: 1 }
        });
      } catch (e) { decisionError = '决策引擎异常：' + (e && e.message || e); }
    } else decisionError = '决策核心未加载，今日决策未知，按弃权处理';

    var risk = dc ? dc.assessRisk({ equity: equity, dayPnlPct: dayPnlPct, requestedRiskPct: 1 }) : null;
    var openMargin = positions ? positions.reduce(function (a, p) { return a + (num(p.amountUsd) || 0); }, 0) : null;
    var openRiskPct = (openMargin !== null && equity !== null && equity > 0)
      ? openMargin / equity * 100 : null;

    var stopPct = autosim && autosim.config ? num(autosim.config.stopLossPct) : null;
    var cardTrades = [], skipped = 0;
    (trades || []).forEach(function (t) {
      var pnl = num(t && t.pnl), amt = num(t && t.amountUsd);
      var oneR = (amt !== null && amt > 0 && stopPct !== null && stopPct > 0) ? amt * stopPct / 100 : null;
      if (pnl === null || oneR === null) { skipped++; return; }
      cardTrades.push({ pnlR: pnl / oneR, status: 'closed', closedAt: num(t.closeAt),
        hypothesisId: 'LEGACY-SHADOW' });
    });
    (positions || []).forEach(function () {
      cardTrades.push({ status: 'open', hypothesisId: 'LEGACY-SHADOW' });
    });
    var card = dc ? dc.scorecard(cardTrades) : null;

    return {
      version: VERSION, now: now, dateKey: todayKey(now),
      symbol: input.symbol || null,
      decision: decision, decisionError: decisionError,
      daily: daily, dailyLoading: !!input.dailyLoading, dailyError: input.dailyError || null,
      hypotheses: dc ? dc.listHypotheses() : [],
      equity: equity, dayPnl: dayPnl, dayPnlPct: dayPnlPct,
      positions: positions, openMargin: openMargin, openRiskPct: openRiskPct, risk: risk,
      card: card, cardSkipped: skipped, stopPct: stopPct,
      shadowCount: autosim && Array.isArray(autosim.shadowLog) ? autosim.shadowLog.length : null,
      legacyOrderOn: input.legacyOrderOn === true,
      autosimKnown: !!autosim
    };
  }

  var ACTION_ZH = { ABSTAIN: '弃权', LONG: '做多', SHORT: '做空',
    FUNDING_HARVEST: '资金费率收割' };
  var TIER_ZH = { normal: '正常', reduce: '减半（当日亏≥2%）', pause: '暂停新开仓（当日亏≥3%）',
    halt: '熔断全停（当日亏≥5%）', unknown: '未知（缺当日盈亏，按暂停处理）' };
  var HYP_ZH = {
    'H-TREND': '趋势跟随：日线趋势分够强才顺势做',
    'H-MOM': '横截面动量：买强卖弱（相对排名）',
    'H-FUND': '资金费率收割：空永续+多现货对冲吃费率'
  };

  function cardsHTML(m, ledgerInfo) {
    m = m || buildModel({});
    ledgerInfo = ledgerInfo || {};
    var d = m.decision, daily = m.daily;
    var actionKey = daily && daily.ready ? daily.action : (d ? d.action : 'ABSTAIN');
    var abstain = actionKey === 'ABSTAIN';
    var conclusion = plainConclusion(m);

    /* A类数值：真实数值优先；真不足写清还差多少，不恒未知 */
    var probTx, evTx;
    if (d && d.probability !== null && d.probability !== undefined) {
      probTx = (d.probability * 100).toFixed(1) + '%（概率先验，' +
        (d.probabilityCalibrated ? '已用成绩单校准'
          : '还没校准、已向50%收缩；还差 ' + (daily ? daily.calibrationNeed : 30) +
            ' 笔已决样本满30笔才算校准）') + '，不是胜率保证';
    } else if (daily && daily.ready && daily.trendScore !== null &&
               Math.abs(daily.trendScore) < 40) {
      probTx = '不算（趋势分 ' + daily.trendScore + ' 没到40门槛，方向都不成立，算概率是编造）';
    } else if (daily && daily.ready) {
      probTx = '不算（' + (daily.focusSymbol || '该币') + ' 日线 ' + daily.barCount +
        ' 根，还差 ' + Math.max(0, MIN_BARS - daily.barCount) + ' 根满' + MIN_BARS + '根才能算）';
    } else probTx = '日线加载完自动算';
    if (d && d.expectedValue !== null && d.expectedValue !== undefined) {
      evTx = d.expectedValue + (d.expectedUnit === 'pct' ? '%' : 'R') +
        '（期望：概率×盈亏比−败率−成本，>0.05R才过门槛）';
    } else if (daily && daily.ready && daily.trendScore !== null &&
               Math.abs(daily.trendScore) >= 40) {
      evTx = '算不出（缺模拟入场/止损/止盈价位）';
    } else if (daily && daily.ready) {
      evTx = '不算（趋势没过门槛，不硬凑期望）';
    } else evTx = '日线加载完自动算';

    var dailyTx = '';
    if (daily && daily.ready) {
      dailyTx = '<p class="small">数据：候选池 ' + daily.total + ' 个币（成交额前' + POOL_SIZE +
        '），' + daily.sufficientCount + ' 个有足够日线历史，覆盖率 <b>' +
        (daily.poolCoverage === null ? '未知' : Math.round(daily.poolCoverage * 100) + '%') +
        '</b>（门槛90%）<br>' + esc(daily.focusSymbol || '未知') + ' 趋势分 <b>' +
        (daily.trendScore === null ? '算不出（日线' + daily.barCount + '根，还差' +
          Math.max(0, MIN_BARS - daily.barCount) + '根）' : daily.trendScore) +
        '</b>（-100最空…+100最多，绝对值≥40才考虑）' +
        (daily.composite ? '<br>综合强度（日线口径，猎杀区+费率+插针+趋势）<b>' +
          daily.composite.score + '分 · ' + esc(daily.composite.dir) +
          '</b>（证据分0-100，不是胜率；与盘中综合强度同一公式' +
          (daily.composite.conflicts && daily.composite.conflicts.length
            ? '；' + esc(daily.composite.conflicts.join('、')) : '') + '）' : '') +
        '<br>只用已收盘日线，数据截止 ' + fmtDate(daily.lastBarDate) + ' 那根收盘' +
        '（point-in-time＝只用当时已知数据，防未来函数' +
        (daily.droppedUnclosed ? '；今天未收盘那根已拦截不用' : '') +
        (daily.droppedFuture ? '；拦截未来数据 ' + daily.droppedFuture + ' 根' : '') + '）' +
        (daily.failedCount ? '<br>' + daily.failedCount + ' 个币日线没拉到，已计入覆盖率分母，不假装有数据' : '') +
        '</p>';
    } else if (m.dailyLoading) {
      dailyTx = '<p class="small">正在拉候选池日线（成交额前' + POOL_SIZE + '个币，只用已收盘日线）…</p>';
    } else if (m.dailyError) {
      dailyTx = '<p class="small v327-warn">日线没拉到：' + esc(m.dailyError) + '，稍后自动重试。</p>';
    }

    var gates = d ? (d.gates || []) : [];
    var gatesTx = gates.length
      ? gates.map(function (g) { return (g.pass ? '✓ ' : '✗ ') + esc(g.detail); }).join('<br>')
      : '暂无';
    var hypTx = m.hypotheses.length ? m.hypotheses.map(function (h) {
      return esc(HYP_ZH[h.id] || (h.id + ' ' + h.name)) + '（paper＝只模拟验证，还没证明能赚钱）';
    }).join('<br>') : '未知';
    var ledgerTx = ledgerInfo.error ? esc(ledgerInfo.error)
      : ledgerInfo.count == null ? '未知'
      : '已入账 ' + ledgerInfo.count + ' 条，哈希链校验' + (ledgerInfo.ok ? '通过' : '未通过') +
        '（每条记录带指纹，改了就对不上，防马后炮）' +
        (ledgerInfo.head ? '，链头 ' + esc(String(ledgerInfo.head).slice(0, 12)) + '…' : '');

    var posTx;
    if (!m.autosimKnown || m.positions === null) posTx = '尚无本机自动模拟记录';
    else if (!m.positions.length) posTx = '无模拟持仓';
    else posTx = m.positions.map(function (p) {
      return esc(p.symbol || '未知币种') + ' ' + esc(p.direction || '') +
        ' 保证金 ' + fmtUsd(p.amountUsd) + ' · ' + (num(p.leverage) === null ? '杠杆未知' : num(p.leverage) + 'x') +
        ' · 入场 ' + (num(p.entry) === null ? '未知' : num(p.entry));
    }).join('<br>');

    var c = m.card, cardTx, cardNeedTx = '';
    if (!c) cardTx = '决策核心未加载，成绩单未知';
    else if (!c.trades) {
      cardTx = '样本不足：还没有已决交易，不给胜率（不编造）';
      cardNeedTx = '还差 30 笔已决样本才能校准概率先验；样本靠自动模拟和影子记录慢慢攒，攒够前只看单笔对错。' +
        (c.open ? '持仓中 ' + c.open + ' 笔未决，不进分母。' : '');
    } else {
      cardTx = '已决 <b>' + c.trades + '</b> 笔 · 胜率 <b>' +
        (c.winRate === null ? '未知' : (c.winRate * 100).toFixed(1) + '%') + '</b>（失效亏损也算进去）' +
        ' · 期望 <b>' + (c.expectancyR === null ? '未知' : c.expectancyR + 'R') + '</b>' +
        ' · 盈亏比 <b>' + (c.profitFactor === null ? '未知'
          : c.profitFactor === Infinity ? '无亏损单' : c.profitFactor) + '</b>' +
        ' · 最大回撤 <b>' + c.maxDrawdownPct + '%</b> · 失效 <b>' + c.invalidated + '</b> 笔' +
        (c.open ? ' · 持仓中 ' + c.open + ' 笔' : '');
      if (c.trades < 30) cardNeedTx = '还差 ' + (30 - c.trades) + ' 笔已决样本满30笔，概率先验才算校准；样本少时胜率看看就好。';
    }

    return '<div class="v327-head"><h2>今日决策 <span class="ver-badge v327-badge">v' + VERSION + '</span></h2>' +
      '<span class="muted small">默认模拟 · 真实默认关 · 门槛不过就弃权，不编分</span></div>' +
      '<div class="v327-grid">' +
      '<section class="home-card v327-card"><h3>① 今日决策 <span class="ver-badge">v' + VERSION + '</span></h3>' +
      '<p class="v327-action ' + (abstain ? 'v327-abstain' : 'v327-act') + '">' +
      esc(ACTION_ZH[actionKey] || actionKey) + (abstain ? '' : '（仅模拟）') + '</p>' +
      '<p class="small"><b>' + esc(conclusion) + '</b></p>' +
      dailyTx +
      '<p class="small">概率先验：' + esc(probTx) + '<br>期望：' + esc(evTx) + '</p>' +
      (m.decisionError ? '<p class="small v327-warn">' + esc(m.decisionError) + '</p>' : '') +
      '<details class="v327-details"><summary>门槛逐项 / 策略说明 / 账本（点开看）</summary>' +
      '<p class="small muted">' + gatesTx + '</p>' +
      '<p class="small muted">三条策略（都在模拟验证阶段）：<br>' + hypTx + '</p>' +
      '<p class="small muted">账本：' + ledgerTx + '</p></details>' +
      '<label class="small v327-legacy"><input type="checkbox" id="v327LegacyToggle"' +
      (m.legacyOrderOn ? ' checked' : '') + '> 旧追涨评分下单（影子对照，默认关）</label>' +
      '<p class="small muted">影子对照已记录 ' + (m.shadowCount === null ? '未知' : m.shadowCount) +
      ' 条。' + (m.shadowCount === 0
        ? '现在是0条，因为旧评分还没出现过确认信号；出现后（开关关着时）只记录不下单，同币同向30分钟记一条，攒样本和新决策对照。打开上面开关，旧评分就恢复模拟下单、不再只记影子。'
        : '旧评分信号只记录不下单，攒样本和新决策对照谁更准。') + '</p></section>' +

      '<section class="home-card v327-card"><h3>② 持仓风险 <span class="ver-badge">v' + VERSION + '</span></h3>' +
      '<p class="small"><b>模拟权益 ' + fmtUsd(m.equity) + ' · 当日盈亏 ' +
      (m.dayPnl === null ? '未知' : fmtUsd(m.dayPnl) + '（' + fmtPct(m.dayPnlPct) + '）') +
      ' · ' + esc(posTx === '无模拟持仓' ? '无模拟持仓' : '有模拟持仓') + '</b></p>' +
      (posTx !== '无模拟持仓' ? '<p class="small">' + posTx + '</p>' : '') +
      '<details class="v327-details"><summary>风控规则（点开看）</summary>' +
      '<p class="small muted">风控档位：' + esc(m.risk ? (TIER_ZH[m.risk.tier] || m.risk.tier) : '未知') +
      '，单笔风险上限 ' + (m.risk ? m.risk.maxRiskPct + '%' : '未知') +
      '（一笔最多亏权益的这个比例，硬顶1%，总开放风险顶3%）<br>' +
      '开放保证金 ' + fmtUsd(m.openMargin) + '，占权益 ' +
      (m.openRiskPct === null ? '未知' : m.openRiskPct.toFixed(2) + '%') + '<br>' +
      '熔断规则：当日亏≥2%仓位减半、≥3%暂停新开仓、≥5%当日全停。这是保护本金的正常风控，不是故障。' +
      (m.risk && m.risk.reasons && m.risk.reasons.length
        ? '<br>' + m.risk.reasons.map(esc).join('；') : '') + '</p></details></section>' +

      '<section class="home-card v327-card"><h3>③ 成绩单 <span class="ver-badge">v' + VERSION + '</span></h3>' +
      '<p class="small num"><b>' + cardTx + '</b></p>' +
      (cardNeedTx ? '<p class="small">' + esc(cardNeedTx) + '</p>' : '') +
      '<details class="v327-details"><summary>口径说明 / 账本（点开看）</summary>' +
      '<p class="small muted">R口径：1R＝单笔保证金×止损' +
      (m.stopPct === null ? '未知%' : m.stopPct + '%') +
      '，赚2R就是赚两倍止损额，方便不同仓位横向比。失效单的亏损全计入，不排除不美化；' +
      (m.cardSkipped ? '另有 ' + m.cardSkipped + ' 笔缺金额/盈亏无法换算，未计入并在此明示；' : '') +
      '新决策没攒够样本前不给胜率。过去成绩不保证未来，不承诺收益。<br>账本：' + ledgerTx +
      '</p></details></section>' +
      '</div>';
  }

  /* ── 浏览器层：拉日线（缓存+请求合并+限并发）+ 注入首页 ── */
  function readJSON(storage, key) {
    try { var v = storage && storage.getItem(key); return v ? JSON.parse(v) : null; }
    catch (e) { return null; }
  }
  function legacyOrderOn(storage) {
    try { return !!storage && storage.getItem(LEGACY_KEY) === '1'; } catch (e) { return false; }
  }
  function applyLegacyFlag(storage) {
    if (root) root.__CR_LEGACY_ORDER__ = legacyOrderOn(storage);
    return root ? root.__CR_LEGACY_ORDER__ : false;
  }

  /* v3.53 成绩单已决样本数（与 buildModel 成绩单同口径：有盈亏/金额/止损
   * 能换算 R 的已平仓笔数）作概率校准样本，不再恒 0。入参 autosim 对象。 */
  function calibrationSampleSize(autosim) {
    if (!autosim || !Array.isArray(autosim.trades)) return 0;
    var stopPct = autosim.config ? num(autosim.config.stopLossPct) : null;
    if (stopPct === null || stopPct <= 0) return 0;
    return autosim.trades.filter(function (t) {
      return t && num(t.pnl) !== null && num(t.amountUsd) !== null && num(t.amountUsd) > 0;
    }).length;
  }
  /* v3.53 入账用最终动作：daily 已就绪时以 daily.action 为准（综合冲突/
   * 焦点不足时为 ABSTAIN），不把冲突前的 LONG/SHORT 写进账本。 */
  function finalDecisionForLedger(m) {
    if (!m || !m.decision) return m ? m.decision : null;
    if (m.daily && m.daily.ready && m.daily.action &&
        m.daily.action !== m.decision.action) {
      return Object.assign({}, m.decision, { action: m.daily.action,
        rawAction: m.decision.action,
        compositeConflict: !!m.daily.compositeConflict,
        focusSufficient: m.daily.focusSufficient,
        insufficientReason: m.daily.insufficientReason || null });
    }
    return m.decision;
  }

  var dailyCache = { at: 0, symbol: null, result: null, inflight: null, error: null, errorAt: 0 };
  /* api 可注入便于单测：{getTickers, getKlines}，默认 window.DataAPI。
   * 候选池=成交额前40+当前币；并发4；单币失败计入分母中文降级。 */
  function fetchDailyPool(api, symbol, risk, now, calibration) {
    now = num(now) || Date.now();
    symbol = symbol ? String(symbol).toUpperCase() : null;
    if (dailyCache.result && dailyCache.symbol === symbol && now - dailyCache.at < CACHE_MS) {
      return Promise.resolve(dailyCache.result);
    }
    if (dailyCache.inflight && dailyCache.symbol === symbol) return dailyCache.inflight;
    if (!api || !api.getTickers || !api.getKlines) {
      return Promise.reject(new Error('行情接口未加载'));
    }
    var p = Promise.resolve()
      .then(function () { return api.getTickers({ sortBy: 'volume24hUsd' }); })
      .then(function (tickers) {
        var list = (Array.isArray(tickers) ? tickers : [])
          .filter(function (t) { return t && t.symbol && !t.isDelisted; });
        var pool = list.slice(0, POOL_SIZE).map(function (t) {
          return { symbol: String(t.symbol).toUpperCase(),
            funding: num(t.fundingPct8h) !== null ? num(t.fundingPct8h) / 100 : (num(t.funding) !== null ? num(t.funding) * 8 : null) }; /* HL每小时小数→8h小数 */
        });
        if (symbol && !pool.some(function (x) { return x.symbol === symbol; })) {
          var found = list.filter(function (t) {
            return String(t.symbol).toUpperCase() === symbol; })[0];
          pool[pool.length - 1] = { symbol: symbol,
            funding: found && num(found.fundingPct8h) !== null
              ? num(found.fundingPct8h) / 100 : null };
        }
        if (!pool.length && symbol) pool = [{ symbol: symbol, funding: null }];
        var idx = 0;
        function worker() {
          if (idx >= pool.length) return Promise.resolve();
          var item = pool[idx++];
          return Promise.resolve()
            .then(function () { return api.getKlines(item.symbol, '1d', DAILY_LIMIT, {}); })
            .then(function (rows) {
              item.rows = Array.isArray(rows) ? rows : [];
              if (!item.rows.length) item.error = '日线无数据';
            })
            .catch(function (e) {
              item.rows = [];
              item.error = '日线拉取失败：' + ((e && e.message) || e);
            })
            .then(worker);
        }
        var workers = [];
        for (var w = 0; w < Math.min(4, pool.length); w++) workers.push(worker());
        return Promise.all(workers).then(function () { return pool; });
      })
      .then(function (pool) {
        var calib = (calibration && typeof calibration === 'object')
          ? calibration
          : { sampleSize: num(calibration) !== null ? num(calibration) : 0 };
        var result = evaluateDaily({ now: Date.now(), symbol: symbol,
          candidates: pool, risk: risk || {}, calibration: calib });
        dailyCache = { at: Date.now(), symbol: symbol, result: result,
          inflight: null, error: null, errorAt: 0 };
        return result;
      })
      .catch(function (e) {
        dailyCache.inflight = null;
        dailyCache.error = (e && e.message) || String(e);
        dailyCache.errorAt = Date.now();
        throw e;
      });
    dailyCache.inflight = p;
    dailyCache.symbol = symbol;
    return p;
  }

  function currentRisk(storage, now) {
    var autosim = readJSON(storage, AUTOSIM_KEY);
    var trades = autosim && Array.isArray(autosim.trades) ? autosim.trades : null;
    var equity = autosim ? num(autosim.equity) : null;
    var dayStart = new Date(now); dayStart.setHours(0, 0, 0, 0);
    var dayPnl = trades ? trades.filter(function (t) { return t && num(t.closeAt) >= dayStart.getTime(); })
      .reduce(function (a, t) { return a + (num(t.pnl) || 0); }, 0) : null;
    var startEquity = (equity !== null && dayPnl !== null) ? equity - dayPnl : null;
    return { equity: equity,
      dayPnlPct: (dayPnl !== null && startEquity > 0) ? dayPnl / startEquity * 100 : null,
      requestedRiskPct: 1 };
  }
  function currentModel(storage) {
    var ui = readJSON(storage, UI_KEY) || {};
    var symbol = ui.symbol ? String(ui.symbol).toUpperCase() : null;
    var fresh = dailyCache.result && dailyCache.symbol === symbol &&
      Date.now() - dailyCache.at < CACHE_MS;
    return buildModel({
      now: Date.now(), symbol: symbol,
      autosim: readJSON(storage, AUTOSIM_KEY),
      legacyOrderOn: legacyOrderOn(storage),
      daily: fresh ? dailyCache.result : null,
      dailyLoading: !fresh && !dailyCache.error,
      dailyError: !fresh && dailyCache.error &&
        Date.now() - dailyCache.errorAt < FAIL_CACHE_MS ? dailyCache.error : null
    });
  }
  var STYLE = '.v327-wrap{display:grid;gap:12px;margin-bottom:12px}' +
    '.v327-head{display:flex;flex-wrap:wrap;gap:8px;align-items:center}' +
    '.v327-head h2{font-size:22px;margin:0}.v327-badge{font-size:14px;padding:3px 12px}' +
    '.v327-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}' +
    '.v327-card{min-width:0}.v327-action{font-size:19px;font-weight:800;margin:6px 0}' +
    '.v327-abstain{color:#f59e0b}.v327-act{color:#22c55e}.v327-warn{color:#f59e0b;font-weight:700}' +
    '.v327-legacy{display:flex;gap:7px;align-items:flex-start;margin-top:8px;cursor:pointer}' +
    '.v327-details{margin-top:8px}.v327-details summary{cursor:pointer;color:#f59e0b;font-size:13px}' +
    '@media(max-width:768px){.v327-grid{grid-template-columns:1fr}}';

  function renderInto(section, storage) {
    var m = currentModel(storage);
    var info = m.decision
      ? ensureTodayRecorded(storage, core(), finalDecisionForLedger(m), m.now,
          !!(m.daily && m.daily.ready))
      : { ok: false, count: null, error: m.decisionError };
    section.innerHTML = cardsHTML(m, info);
    var toggle = section.querySelector('#v327LegacyToggle');
    if (toggle) toggle.onchange = function () {
      try { storage.setItem(LEGACY_KEY, toggle.checked ? '1' : '0'); } catch (e) {}
      applyLegacyFlag(storage);
      renderInto(section, storage);
    };
    /* 日线没就绪就去拉（缓存/合并在 fetchDailyPool 内），拉完重绘 */
    if (!m.daily && root && root.DataAPI) {
      var ui = readJSON(storage, UI_KEY) || {};
      var symbol = ui.symbol ? String(ui.symbol).toUpperCase() : null;
      fetchDailyPool(root.DataAPI, symbol, currentRisk(storage, Date.now()), null,
        { sampleSize: calibrationSampleSize(readJSON(storage, AUTOSIM_KEY)) })
        .then(function () {
          var s = typeof document !== 'undefined' && document.getElementById('v327Cards');
          if (s) renderInto(s, storage);
        })
        .catch(function () {
          var s = typeof document !== 'undefined' && document.getElementById('v327Cards');
          if (s) renderInto(s, storage);
        });
    }
    return m;
  }
  function ensureMounted(doc, storage) {
    var home = doc.getElementById('decisionV327') || doc.getElementById('decisionBody');
    if (!home) return null;
    var existing = doc.getElementById('v327Cards');
    if (existing) return existing;
    if (!doc.getElementById('v327Style')) {
      var st = doc.createElement('style'); st.id = 'v327Style'; st.textContent = STYLE;
      (doc.head || doc.documentElement).appendChild(st);
    }
    var section = doc.createElement('section');
    section.id = 'v327Cards'; section.className = 'v327-wrap';
    section.setAttribute('aria-label', '今日决策三屏 v' + VERSION);
    home.appendChild(section); /* v3.56 今日决策独立版块容器 */
    renderInto(section, storage);
    return section;
  }
  function init() {
    if (typeof document === 'undefined') return;
    var storage = null;
    try { storage = root.localStorage; } catch (e) {}
    applyLegacyFlag(storage);
    var mounting = false;
    function mount() {
      if (mounting) return; mounting = true;
      try { ensureMounted(document, storage); } catch (e) {}
      mounting = false;
    }
    mount();
    var home = document.getElementById('decisionBody');
    if (home && typeof MutationObserver !== 'undefined') {
      new MutationObserver(function () {
        if (!document.getElementById('v327Cards')) mount();
      }).observe(home, { childList: true, subtree: true });
    }
    setInterval(function () {
      var s = document.getElementById('v327Cards');
      if (!s) { mount(); return; }
      var hv = document.getElementById('decisionView');
      if (hv && hv.hidden) return;
      if (s.contains(document.activeElement)) return;
      try { renderInto(s, storage); } catch (e) {}
    }, 30000);
  }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
  }

  var api = { version: VERSION, VERSION: VERSION, LEDGER_KEY: LEDGER_KEY,
    AUTOSIM_KEY: AUTOSIM_KEY, LEGACY_KEY: LEGACY_KEY,
    buildModel: buildModel, cardsHTML: cardsHTML, todayKey: todayKey,
    closedDailyBars: closedDailyBars, evaluateDaily: evaluateDaily,
    plainConclusion: plainConclusion, fetchDailyPool: fetchDailyPool,
    loadLedger: loadLedger, saveLedger: saveLedger,
    ensureTodayRecorded: ensureTodayRecorded, ensureMounted: ensureMounted,
    calibrationSampleSize: calibrationSampleSize,
    finalDecisionForLedger: finalDecisionForLedger, normBar: normBar,
    legacyOrderOn: legacyOrderOn,
    _resetDailyCache: function () {
      dailyCache = { at: 0, symbol: null, result: null, inflight: null, error: null, errorAt: 0 };
    },
    _injectDaily: function (result, symbol) {
      dailyCache = { at: Date.now(), symbol: symbol || (result && result.symbol) || null,
        result: result, inflight: null, error: null, errorAt: 0 };
    } };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.CRV327 = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
