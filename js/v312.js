/* 链上雷达 v3.12 —— 收费级能力层（纯逻辑，Node 可单测）
 * 1) 信号可信度：同类信号本地回测（胜率/样本/盈亏比/期望/回撤，亏损如实计入）
 *    + 置信度分级 A/B/C/D + 失效条件。
 * 2) AI 参谋：多周期 + 聪明钱共识 + 资金费率 + 清算密集区 + 持仓综合，
 *    一句话结论 + 证据链 + 突破/跌破剧本 + 模拟仓位区间。
 * 3) 聪明钱 2.0：地址分级 S/A/B/C/D、多地址组合跟单模拟回测、
 *    异动分级（一般/重要/紧急）、共识变化时间线。
 * 4) 风险雷达：清算密集区、费率极端、波动率预警、OI 异动、
 *    大额转账/交易所流入（无公开数据时诚实标注降级，绝不编造）。
 * 边界：不承诺收益/胜率；回测为本地历史模拟，含手续费滑点估算，
 * 过去表现不代表未来；默认模拟，真实下单默认关。
 */
(function (global) {
  'use strict';
  var VERSION = '3.63';

  function num(v) { if (v == null || v === '') return null; var n = Number(v); return isFinite(n) ? n : null; }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function r2(v) { return v == null ? null : Math.round(v * 100) / 100; }
  function cleanCandles(candles) {
    return (Array.isArray(candles) ? candles : []).filter(function (c) {
      return c && num(c.close) != null && num(c.close) > 0;
    }).map(function (c) {
      return { time: num(c.time != null ? c.time : c.t), open: num(c.open) || num(c.close),
        high: num(c.high) || num(c.close), low: num(c.low) || num(c.close),
        close: num(c.close), volume: num(c.volume) || 0 };
    });
  }

  /* ── 基础指标 ── */
  function smaAt(cs, i, n) {
    if (i < n - 1) return null;
    var s = 0; for (var k = i - n + 1; k <= i; k++) s += cs[k].close;
    return s / n;
  }
  function atr(cs, n) {
    cs = cleanCandles(cs); n = n || 14;
    if (cs.length < 2) return null;
    var vals = [];
    for (var i = 1; i < cs.length; i++) {
      var tr = Math.max(cs[i].high - cs[i].low,
        Math.abs(cs[i].high - cs[i - 1].close), Math.abs(cs[i].low - cs[i - 1].close));
      vals.push(tr);
    }
    var use = vals.slice(-n);
    return use.reduce(function (a, b) { return a + b; }, 0) / use.length;
  }
  /* 单周期趋势分 -100~+100：动量(12根) + 均线排列 + 价格相对 MA20 */
  function periodTrend(candles) {
    var cs = cleanCandles(candles);
    if (cs.length < 25) return { score: null, label: '数据不足', samples: cs.length };
    var i = cs.length - 1, last = cs[i].close;
    var mom = (last - cs[i - 12].close) / cs[i - 12].close * 100;
    var ma7 = smaAt(cs, i, 7), ma20 = smaAt(cs, i, 20);
    var maGap = ma7 != null && ma20 ? (ma7 - ma20) / ma20 * 100 : 0;
    var dev = ma20 ? (last - ma20) / ma20 * 100 : 0;
    var score = clamp(mom * 7 + maGap * 10 + dev * 5, -100, 100);
    var a = atr(cs, 14);
    return { score: Math.round(score), momentumPct: r2(mom), maGapPct: r2(maGap),
      devPct: r2(dev), atrPct: a && last ? r2(a / last * 100) : null,
      label: score > 25 ? '偏多' : score < -25 ? '偏空' : score > 8 ? '弱多' : score < -8 ? '弱空' : '中性',
      samples: cs.length, lastClose: last };
  }
  /* 波动率：近 20 根收益标准差年化无关口径（每根%）+ ATR% + 历史分位 */
  function volatilityStats(candles) {
    var cs = cleanCandles(candles);
    if (cs.length < 30) return { available: false, reason: 'K线样本不足（需≥30根）' };
    var rets = [];
    for (var i = 1; i < cs.length; i++) rets.push((cs[i].close - cs[i - 1].close) / cs[i - 1].close * 100);
    function stdev(arr) {
      if (!arr.length) return 0;
      var m = arr.reduce(function (a, b) { return a + b; }, 0) / arr.length;
      return Math.sqrt(arr.reduce(function (a, b) { return a + (b - m) * (b - m); }, 0) / arr.length);
    }
    var recent = stdev(rets.slice(-20));
    var windows = [];
    for (var j = 20; j <= rets.length; j += 5) windows.push(stdev(rets.slice(j - 20, j)));
    var below = windows.filter(function (w) { return w <= recent; }).length;
    var pct = windows.length ? Math.round(below / windows.length * 100) : null;
    var a = atr(cs, 14), last = cs[cs.length - 1].close;
    var level = pct == null ? '未知' : pct >= 90 ? '极端高' : pct >= 75 ? '偏高' : pct <= 15 ? '极低（蓄势）' : '正常';
    return { available: true, realizedVolPct: r2(recent), atrPct: a && last ? r2(a / last * 100) : null,
      percentile: pct, level: level, samples: cs.length };
  }
  function supportResistance(candles, lookback) {
    var cs = cleanCandles(candles);
    if (cs.length < 10) return { support: null, resistance: null };
    var use = cs.slice(-(lookback || 60));
    var hi = -Infinity, lo = Infinity;
    use.forEach(function (c) { hi = Math.max(hi, c.high); lo = Math.min(lo, c.low); });
    /* 次级：最近 20 根高低 */
    var use2 = cs.slice(-20), hi2 = -Infinity, lo2 = Infinity;
    use2.forEach(function (c) { hi2 = Math.max(hi2, c.high); lo2 = Math.min(lo2, c.low); });
    return { support: lo, resistance: hi, supportNear: lo2, resistanceNear: hi2 };
  }

  /* ── 1) 信号历史验证回测 ──
   * markers: [{time,direction:'做多'|'做空',strength,price?}]（与 K线图 AI 标注同源）
   * 口径：信号根收盘价入场，持有 horizon 根后收盘离场；途中先触失效价
   * （做多跌破信号根低点×(1-buffer)、做空突破高点×(1+buffer)）按失效价离场；
   * 扣双边手续费+滑点。亏损样本全部保留，成绩单如实展示。 */
  function signalBacktest(candles, markers, opts) {
    opts = opts || {};
    var cs = cleanCandles(candles);
    var horizon = opts.horizon || 12;
    var feeBps = opts.feeBps == null ? 5 : opts.feeBps;
    var slipBps = opts.slippageBps == null ? 5 : opts.slippageBps;
    var costPct = (feeBps + slipBps) * 2 / 100;
    var buffer = opts.invalidBufferPct == null ? 0.1 : opts.invalidBufferPct;
    var idxByTime = {};
    cs.forEach(function (c, i) { if (c.time != null) idxByTime[c.time] = i; });
    var trades = [], pending = 0, skipped = 0;
    (Array.isArray(markers) ? markers : []).forEach(function (m) {
      if (!m || (m.direction !== '做多' && m.direction !== '做空')) { skipped++; return; }
      var idx = m.index != null ? m.index : idxByTime[m.time];
      if (idx == null || idx < 0 || idx >= cs.length) { skipped++; return; }
      var entry = cs[idx].close;
      var long = m.direction === '做多';
      var invalid = long ? cs[idx].low * (1 - buffer / 100) : cs[idx].high * (1 + buffer / 100);
      var exit = null, exitIdx = null, reason = '到期离场', mfe = 0, mae = 0;
      var end = Math.min(cs.length - 1, idx + horizon);
      for (var j = idx + 1; j <= end; j++) {
        var fav = long ? (cs[j].high - entry) / entry * 100 : (entry - cs[j].low) / entry * 100;
        var adv = long ? (cs[j].low - entry) / entry * 100 : (entry - cs[j].high) / entry * 100;
        mfe = Math.max(mfe, fav); mae = Math.min(mae, adv);
        if (long && cs[j].low <= invalid) { exit = invalid; exitIdx = j; reason = '触失效价'; break; }
        if (!long && cs[j].high >= invalid) { exit = invalid; exitIdx = j; reason = '触失效价'; break; }
      }
      if (exit == null) {
        if (idx + horizon >= cs.length) { pending++; return; } /* 未走完持有期，不计入胜率 */
        exit = cs[idx + horizon].close; exitIdx = idx + horizon;
      }
      var gross = (long ? (exit - entry) / entry : (entry - exit) / entry) * 100;
      var net = gross - costPct;
      trades.push({ time: cs[idx].time, index: idx, direction: m.direction,
        strength: num(m.strength), entry: entry, exit: exit, exitIndex: exitIdx,
        invalidPrice: invalid, reason: reason, grossPct: r2(gross), pnlPct: r2(net),
        mfePct: r2(mfe), maePct: r2(mae), win: net > 0 });
    });
    return summarizeTrades(trades, { pending: pending, skipped: skipped, horizon: horizon, costPct: r2(costPct) });
  }
  function summarizeTrades(trades, extra) {
    trades = Array.isArray(trades) ? trades : [];
    var wins = trades.filter(function (t) { return t.pnlPct > 0; });
    var losses = trades.filter(function (t) { return t.pnlPct <= 0; });
    var avgWin = wins.length ? wins.reduce(function (a, t) { return a + t.pnlPct; }, 0) / wins.length : null;
    var avgLoss = losses.length ? losses.reduce(function (a, t) { return a + t.pnlPct; }, 0) / losses.length : null;
    var total = trades.reduce(function (a, t) { return a + t.pnlPct; }, 0);
    var equity = 100, peak = 100, maxDD = 0, curve = [100];
    trades.forEach(function (t) {
      equity *= (1 + t.pnlPct / 100); curve.push(r2(equity));
      peak = Math.max(peak, equity);
      maxDD = Math.min(maxDD, (equity - peak) / peak * 100);
    });
    function bucket(list) {
      if (!list.length) return { samples: 0, winRate: null, totalPct: 0 };
      var w = list.filter(function (t) { return t.pnlPct > 0; }).length;
      return { samples: list.length, wins: w, losses: list.length - w,
        winRate: r2(w / list.length * 100),
        totalPct: r2(list.reduce(function (a, t) { return a + t.pnlPct; }, 0)) };
    }
    var out = {
      samples: trades.length, wins: wins.length, losses: losses.length,
      winRate: trades.length ? r2(wins.length / trades.length * 100) : null,
      avgWinPct: r2(avgWin), avgLossPct: r2(avgLoss),
      payoffRatio: (avgWin != null && avgLoss != null && avgLoss !== 0)
        ? r2(avgWin / Math.abs(avgLoss)) : null,
      expectancyPct: trades.length ? r2(total / trades.length) : null,
      totalPct: r2(total), maxDrawdownPct: r2(maxDD), equityCurve: curve,
      bestPct: trades.length ? r2(Math.max.apply(null, trades.map(function (t) { return t.pnlPct; }))) : null,
      worstPct: trades.length ? r2(Math.min.apply(null, trades.map(function (t) { return t.pnlPct; }))) : null,
      invalidExits: trades.filter(function (t) { return t.reason === '触失效价'; }).length,
      byDirection: { long: bucket(trades.filter(function (t) { return t.direction === '做多'; })),
        short: bucket(trades.filter(function (t) { return t.direction === '做空'; })) },
      byStrength: {
        strong: bucket(trades.filter(function (t) { return (t.strength || 0) >= 75; })),
        mid: bucket(trades.filter(function (t) { return (t.strength || 0) >= 60 && (t.strength || 0) < 75; })),
        weak: bucket(trades.filter(function (t) { return (t.strength || 0) < 60; })) },
      trades: trades,
      note: '本地历史回测：信号根收盘入场、持有期/失效价离场，扣手续费与滑点估算；' +
        '亏损样本全部计入。过去表现不代表未来，不承诺收益。'
    };
    if (extra) for (var k in extra) out[k] = extra[k];
    return out;
  }
  /* 成绩单：多币种/多周期回测合并（亏损不隐藏） */
  function scorecard(backtests) {
    var all = [], rows = [];
    (Array.isArray(backtests) ? backtests : []).forEach(function (b) {
      if (!b) return;
      rows.push({ symbol: b.symbol || '--', period: b.period || '--',
        samples: b.samples || 0, winRate: b.winRate, totalPct: b.totalPct,
        expectancyPct: b.expectancyPct, maxDrawdownPct: b.maxDrawdownPct,
        payoffRatio: b.payoffRatio, losses: b.losses || 0, worstPct: b.worstPct });
      (b.trades || []).forEach(function (t) { all.push(t); });
    });
    var merged = summarizeTrades(all.slice().sort(function (a, b2) { return (a.time || 0) - (b2.time || 0); }));
    merged.rows = rows;
    merged.symbols = rows.length;
    return merged;
  }
  /* 置信度分级：强度 + 历史验证 + 共识一致性 + 多周期共振 - 风险扣分 */
  function confidenceGrade(input) {
    input = input || {};
    var reasons = [], score = 35;
    var strength = num(input.strength);
    if (strength != null) { score += (strength - 50) * 0.5; reasons.push('信号强度 ' + Math.round(strength) + '/100'); }
    var bt = input.backtest;
    if (bt && bt.samples >= 5) {
      var wrAdj = clamp((bt.winRate - 50) * 0.5, -15, 15);
      var expAdj = clamp((bt.expectancyPct || 0) * 3, -10, 10);
      score += wrAdj + expAdj;
      reasons.push('同类信号历史 ' + bt.samples + ' 次，胜率 ' + bt.winRate + '%、单笔期望 ' +
        (bt.expectancyPct > 0 ? '+' : '') + bt.expectancyPct + '%（含 ' + bt.losses + ' 次亏损）');
    } else reasons.push('同类信号历史样本不足（' + ((bt && bt.samples) || 0) + ' 次），置信度封顶');
    var dir = input.direction;
    var cons = num(input.consensusScore);
    if (cons != null && dir) {
      var agree = (dir === '做多' && cons > 15) || (dir === '做空' && cons < -15);
      var oppose = (dir === '做多' && cons < -15) || (dir === '做空' && cons > 15);
      if (agree) { score += 10; reasons.push('聪明钱共识同向（' + (cons > 0 ? '+' : '') + Math.round(cons) + '）'); }
      else if (oppose) { score -= 12; reasons.push('聪明钱共识反向（' + (cons > 0 ? '+' : '') + Math.round(cons) + '），降级'); }
      else reasons.push('聪明钱共识中性（' + Math.round(cons) + '）');
    }
    var res = num(input.resonance); /* -2..+2 同向周期数差 */
    if (res != null && res !== 0) {
      score += clamp(res * 5, -12, 12);
      reasons.push(res > 0 ? '多周期同向共振' : '多周期方向冲突');
    }
    var risk = num(input.riskScore);
    if (risk != null && risk >= 65) { score -= 10; reasons.push('当前风险分偏高（' + Math.round(risk) + '），扣分'); }
    if (!bt || bt.samples < 5) score = Math.min(score, 62);
    score = Math.round(clamp(score, 5, 95));
    var grade = score >= 78 ? 'A' : score >= 65 ? 'B' : score >= 50 ? 'C' : 'D';
    var label = { A: 'A · 较高置信', B: 'B · 中等置信', C: 'C · 低置信', D: 'D · 仅观察' }[grade];
    return { score: score, grade: grade, label: label, reasons: reasons,
      invalidation: input.invalidation || (dir === '做多'
        ? '跌破信号K线低点且放量，偏多判断作废'
        : dir === '做空' ? '突破信号K线高点且放量，偏空判断作废'
        : '方向未定，等强度突破阈值再评估'),
      note: '置信度是规则合成的参考分级，不是胜率承诺。' };
  }

  /* ── 2) AI 参谋 ── */
  function fmtPx(v) {
    v = num(v); if (v == null) return '--';
    var a = Math.abs(v);
    return a >= 1000 ? v.toLocaleString('en-US', { maximumFractionDigits: 0 })
      : a >= 1 ? v.toFixed(2) : v.toPrecision(4);
  }
  function positionRange(confidence, atrPct, riskScore) {
    var base = confidence >= 78 ? [15, 25] : confidence >= 65 ? [10, 18]
      : confidence >= 50 ? [5, 10] : [0, 5];
    var notes = [];
    if (atrPct != null && atrPct >= 2.5) { base = [Math.round(base[0] * 0.6), Math.round(base[1] * 0.6)]; notes.push('波动大（ATR ' + atrPct + '%），仓位区间已下调'); }
    if (riskScore != null && riskScore >= 70) { base = [Math.round(base[0] * 0.7), Math.round(base[1] * 0.7)]; notes.push('风险分高，仓位区间已下调'); }
    return { minPct: base[0], maxPct: base[1],
      text: '模拟仓位建议区间 ' + base[0] + '%~' + base[1] + '%（占模拟总资金）',
      notes: notes, note: '仅模拟参考区间，不是下单指令；真实下单默认关。' };
  }
  function advisor(input) {
    input = input || {};
    var symbol = input.symbol || '--';
    var price = num(input.price);
    var periods = input.periods || {}; /* {'15m':candles,'1h':candles,'4h':candles,'1d':candles} */
    var weights = { '15m': 1, '30m': 1.2, '1h': 1.5, '4h': 2, '1d': 2.5 };
    var evidence = [], missing = [];
    var wSum = 0, wScore = 0, periodRows = [];
    ['15m', '30m', '1h', '4h', '1d'].concat(Object.keys(periods)).filter(function (p, i, arr) {
      return periods[p] && arr.indexOf(p) === i;
    }).forEach(function (p) {
      var t = periodTrend(periods[p]);
      periodRows.push({ period: p, score: t.score, label: t.label, atrPct: t.atrPct });
      if (t.score == null) { missing.push(p + ' K线不足'); return; }
      var w = weights[p] || 1;
      wSum += w; wScore += t.score * w;
      evidence.push({ name: p + ' 趋势', value: t.score, dir: t.score > 8 ? '多' : t.score < -8 ? '空' : '中性',
        text: p + ' 趋势分 ' + (t.score > 0 ? '+' : '') + t.score + '（' + t.label + '，12根动量 ' +
          (t.momentumPct > 0 ? '+' : '') + t.momentumPct + '%）' });
    });
    var trendScore = wSum ? Math.round(wScore / wSum) : null;
    var cons = num(input.consensusScore);
    if (cons != null) evidence.push({ name: '聪明钱共识', value: Math.round(cons),
      dir: cons > 15 ? '多' : cons < -15 ? '空' : '中性',
      text: '聪明钱共识 ' + (cons > 0 ? '+' : '') + Math.round(cons) +
        (input.consensusLongPct != null ? '（多头 ' + Math.round(input.consensusLongPct) + '%）' : '') });
    else missing.push('聪明钱共识');
    var fund = num(input.fundingAnnualPct);
    var fundAdj = 0;
    if (fund != null) {
      fundAdj = clamp(-(fund - 11) * 0.25, -18, 18); /* 费率越极端越反向拥挤 */
      evidence.push({ name: '资金费率', value: r2(fund), dir: fund > 55 ? '多头拥挤' : fund < -22 ? '空头拥挤' : '中性',
        text: '资金费率年化 ' + (fund > 0 ? '+' : '') + fund.toFixed(1) + '%（中性约 +11%）' +
          (fund > 55 ? '，多头拥挤，追多成本高' : fund < -22 ? '，空头拥挤，轧空风险' : '，接近中性') });
    } else missing.push('资金费率');
    var liq = input.liquidation || null;
    if (liq && (liq.nearestLongDistPct != null || liq.nearestShortDistPct != null)) {
      var parts = [];
      if (liq.nearestLongDistPct != null) parts.push('下方多头清算密集区距现价 ' + Math.abs(liq.nearestLongDistPct).toFixed(1) + '%');
      if (liq.nearestShortDistPct != null) parts.push('上方空头清算密集区距现价 ' + Math.abs(liq.nearestShortDistPct).toFixed(1) + '%');
      evidence.push({ name: '清算密集区', value: null, dir: '风险',
        text: parts.join('；') + '（聪明钱样本强平价估算，非全市场）' });
    } else missing.push('清算密集区（样本无强平价或接口未返回）');
    var oiChg = num(input.oiChangePct);
    if (oiChg != null) evidence.push({ name: '持仓量OI', value: r2(oiChg),
      dir: oiChg > 3 ? '增仓' : oiChg < -3 ? '减仓' : '平稳',
      text: 'OI 变化 ' + (oiChg > 0 ? '+' : '') + oiChg.toFixed(1) + '%' +
        (oiChg > 3 ? '，新资金进场' : oiChg < -3 ? '，资金撤出' : '，变化不大') });
    var pos = Array.isArray(input.positions) ? input.positions : [];
    var myPos = pos.filter(function (p) { return !p.symbol || p.symbol === symbol; });
    if (myPos.length) {
      var pnl = myPos.reduce(function (a, p) { return a + (num(p.unrealizedPnl) || 0); }, 0);
      evidence.push({ name: '我的持仓', value: r2(pnl), dir: '持仓',
        text: '当前 ' + myPos.length + ' 笔持仓，浮动盈亏 ' + (pnl >= 0 ? '+' : '') + pnl.toFixed(2) + ' USDT（模拟/只读同步口径）' });
    }
    /* v3.23 因子冲突降权 + 数据缺失降级：趋势与聪明钱反向、或多周期
       互相冲突时综合分向中性收缩；聪明钱/资金费率缺失扣置信并标注。 */
    var conflict = false;
    if (trendScore != null && cons != null && Math.abs(trendScore) > 10 && Math.abs(cons) > 15 &&
        Math.sign(trendScore) !== Math.sign(cons)) conflict = true;
    var posPeriods = periodRows.filter(function(r){return r.score>8;}).length;
    var negPeriods = periodRows.filter(function(r){return r.score<-8;}).length;
    if (posPeriods && negPeriods) conflict = true;
    var degraded = [];
    if (cons == null) degraded.push('聪明钱共识暂不可用（已降级：不计该因子、置信度扣分）');
    if (fund == null) degraded.push('资金费率暂不可用（已降级：不计费率因子、置信度扣分）');
    var composite = null;
    if (trendScore != null || cons != null) {
      /* v3.56 缺失项重归一：只有趋势或只有共识时不再被缺失项按0稀释 */
      var wPresent = (trendScore != null ? 0.55 : 0) + (cons != null ? 0.35 : 0);
      composite = Math.round(clamp(
        ((trendScore || 0) * 0.55 + (cons || 0) * 0.35) / wPresent * 0.9 + fundAdj, -100, 100));
      if (conflict) composite = Math.round(composite * 0.6); /* 冲突降权40% */
    }
    var stance = composite == null ? '数据不足，先观察'
      : composite > 30 ? '偏多' : composite < -30 ? '偏空'
      : composite > 10 ? '弱多' : composite < -10 ? '弱空' : '中性观望';
    var sr = supportResistance(periods['4h'] || periods['1h'] || periods['15m'] || [], 60);
    var conf = confidenceGrade({ strength: composite == null ? null : 50 + Math.abs(composite) / 2,
      direction: composite > 10 ? '做多' : composite < -10 ? '做空' : null,
      backtest: input.backtest, consensusScore: cons,
      resonance: periodRows.filter(function (r) {
        return r.score != null && composite != null &&
          Math.sign(r.score) === Math.sign(composite) && Math.abs(r.score) > 8;
      }).length - periodRows.filter(function (r) {
        return r.score != null && composite != null &&
          Math.sign(r.score) === -Math.sign(composite) && Math.abs(r.score) > 8;
      }).length,
      riskScore: input.riskScore });
    if (conflict) { conf.score = Math.max(5, conf.score - 12);
      conf.reasons.push('因子冲突，已降权：综合分收缩40%、置信度扣12分，仓位权重减半');
      conf.grade = conf.score >= 78 ? 'A' : conf.score >= 65 ? 'B' : conf.score >= 50 ? 'C' : 'D';
      conf.label = { A: 'A · 较高置信', B: 'B · 中等置信', C: 'C · 低置信', D: 'D · 仅观察' }[conf.grade]; }
    if (degraded.length) { conf.score = Math.max(5, conf.score - degraded.length * 6);
      degraded.forEach(function(d){ conf.reasons.push(d); });
      conf.grade = conf.score >= 78 ? 'A' : conf.score >= 65 ? 'B' : conf.score >= 50 ? 'C' : 'D';
      conf.label = { A: 'A · 较高置信', B: 'B · 中等置信', C: 'C · 低置信', D: 'D · 仅观察' }[conf.grade]; }
    var atrPct = null;
    periodRows.forEach(function (r) { if (r.period === '1h' && r.atrPct != null) atrPct = r.atrPct; });
    if (atrPct == null && periodRows.length) atrPct = periodRows[0].atrPct;
    var conclusion = composite == null
      ? symbol + ' 数据不足，参谋暂不下结论（缺：' + missing.join('、') + '）。'
      : symbol + ' 综合分 ' + (composite > 0 ? '+' : '') + composite + '，' + stance +
        '；置信度 ' + conf.label + '（' + conf.score + ' 分）。' +
        (Math.abs(composite) <= 10 ? '方向未定，等突破关键位再动手。'
          : '顺势也别打满，失效位先定好。');
    return {
      symbol: symbol, price: price, composite: composite, stance: stance,
      conclusion: conclusion, evidence: evidence, periodRows: periodRows,
      trendScore: trendScore, confidence: conf, missing: missing, conflict: conflict, degraded: degraded,
      scenarios: {
        breakout: { trigger: sr.resistanceNear,
          text: sr.resistanceNear ? '突破近端阻力 ' + fmtPx(sr.resistanceNear) + ' 且放量站稳，偏多剧本打开' +
            (sr.resistance && sr.resistance > sr.resistanceNear * 1.001
              ? '，下一目标看 ' + fmtPx(sr.resistance) : '（已接近区间高点，追高性价比低）') +
            '；假突破回落到阻力下方则剧本作废。'
            : '阻力位数据不足，无法给突破剧本。' },
        breakdown: { trigger: sr.supportNear,
          text: sr.supportNear ? '跌破近端支撑 ' + fmtPx(sr.supportNear) + ' 且放量，偏空剧本打开' +
            (sr.support && sr.support < sr.supportNear * 0.999
              ? '，下一支撑看 ' + fmtPx(sr.support) : '（已接近区间低点，追空性价比低）') +
            '；快速收回支撑上方则剧本作废。'
            : '支撑位数据不足，无法给跌破剧本。' }
      },
      support: sr.support, resistance: sr.resistance,
      supportNear: sr.supportNear, resistanceNear: sr.resistanceNear,
      simPosition: positionRange(conf.score, atrPct, input.riskScore),
      plain: composite == null ? '一句话：数据不够，先别动手，等数据回来。' : Math.abs(composite) <= 10 ? '一句话：方向不明，观望为主，别硬做。' : composite > 10 ? '一句话：偏多但别追高，等回调确认、定好失效位再小仓模拟。' : '一句话：偏空但别追空，等反抽确认、定好失效位再小仓模拟。',
      arbitration: conflict ? '冲突仲裁：多因子反向，已降权收缩综合分、置信扣分，仓位权重减半，等一方胜出再加仓'
        : degraded.length ? '降级仲裁：' + degraded.join('；') + '，结论可信度已下调'
        : '因子同向/中性，无冲突仲裁，顺综合分方向观察',
      strategy: input.regime === 'extreme' ? '极端情绪策略：防反转、杠杆最低、单笔减半'
        : input.regime === 'volatile' ? '高波动策略：放宽止损距离、减小仓位、避追单'
        : input.regime === 'range' ? '震荡策略：区间高抛低吸，突破放量再跟'
        : '趋势策略：顺势回调确认，逆势只小仓试探',
      invalidation: conf.invalidation + (sr.supportNear && composite > 10 ? '（参考失效位：跌破 ' + fmtPx(sr.supportNear) + '）' : sr.resistanceNear && composite < -10 ? '（参考失效位：突破 ' + fmtPx(sr.resistanceNear) + '）' : ''),
      note: 'AI 参谋为本地规则综合（多周期/共识/费率/清算/持仓），不承诺收益；默认模拟。'
    };
  }

  /* ── 3) 聪明钱 2.0 ── */
  function gradeAddress(l) {
    l = l || {};
    var score = 40, reasons = [], tags = [];
    var win = num(l.winRate), sample = num(l.sample != null ? l.sample : l.trades);
    var pnl = num(l.pnl != null ? l.pnl : l.pnlMonth), roi = num(l.roi);
    var acct = num(l.accountValue), trades = num(l.trades);
    if (win != null && sample != null && sample >= 10) {
      score += clamp((win - 50) * 0.8, -20, 24);
      reasons.push('胜率 ' + win.toFixed(0) + '%（样本 ' + sample + ' 笔）');
    } else if (win != null) { score += clamp((win - 50) * 0.3, -8, 8); reasons.push('胜率 ' + win.toFixed(0) + '% 但样本少'); }
    else reasons.push('胜率数据缺失');
    if (pnl != null) {
      score += pnl > 1000000 ? 16 : pnl > 100000 ? 11 : pnl > 0 ? 6 : pnl < -100000 ? -14 : -7;
      reasons.push('30天盈亏 ' + (pnl >= 0 ? '+' : '-') + '$' + Math.abs(Math.round(pnl)).toLocaleString('en-US'));
    }
    if (roi != null) score += clamp(roi * 0.15, -10, 12);
    if (acct != null && acct >= 1000000) { tags.push('巨鲸'); score += 4; }
    if (trades != null && trades >= 2000 && (roi == null || Math.abs(roi) < 15)) {
      tags.push('疑似做市'); score -= 18; reasons.push('交易极高频且收益平，疑似做市，跟单参考价值低');
    } else if (trades != null && trades >= 600) { tags.push('高频'); score -= 6; }
    if (win == null && pnl != null && pnl > 100000 && roi != null && roi > 30) {
      score += 6; reasons.push('盈利能力强（胜率数据缺失，谨慎参考）');
    }
    if (win != null && win >= 60 && sample >= 30) tags.push('高胜率');
    if (pnl != null && pnl > 0 && roi != null && roi > 30) tags.push('高收益');
    score = Math.round(clamp(score, 2, 98));
    var grade = score >= 82 ? 'S' : score >= 70 ? 'A' : score >= 56 ? 'B' : score >= 42 ? 'C' : 'D';
    return { grade: grade, score: score, tags: tags, reasons: reasons,
      followAdvice: grade === 'S' || grade === 'A' ? '可纳入组合跟单模拟观察'
        : grade === 'B' ? '小权重观察' : '不建议跟单，仅围观' };
  }
  /* 多地址组合跟单模拟回测：events 为开平配对或带 pnlPct 的动作
   * event: {address,symbol,direction:'做多'|'做空',entryPrice,exitPrice,time,pnlPct?}
   * 等权、单笔模拟保证金固定；未平仓（无 exitPrice 且无 pnlPct）计 pending 不进胜率。 */
  function comboBacktest(addresses, events, opts) {
    opts = opts || {};
    var sel = {};
    (Array.isArray(addresses) ? addresses : []).forEach(function (a) { sel[String(a).toLowerCase()] = true; });
    var margin = opts.marginUsd || 100, lev = clamp(opts.leverage || 3, 1, 20);
    var costPct = ((opts.feeBps == null ? 5 : opts.feeBps) + (opts.slippageBps == null ? 5 : opts.slippageBps)) * 2 / 100;
    var trades = [], pending = 0, perAddr = {};
    (Array.isArray(events) ? events : []).forEach(function (e) {
      if (!e || !e.address || !sel[String(e.address).toLowerCase()]) return;
      var pnlPct = num(e.pnlPct);
      if (pnlPct == null) {
        var en = num(e.entryPrice), ex = num(e.exitPrice);
        if (en == null || ex == null || en <= 0) { pending++; return; }
        pnlPct = (e.direction === '做空' ? (en - ex) / en : (ex - en) / en) * 100;
      }
      var net = pnlPct - costPct;
      var pnlUsd = margin * lev * net / 100;
      trades.push({ address: e.address, symbol: e.symbol || '--', direction: e.direction || '做多',
        time: num(e.time), pnlPct: r2(net), pnlUsd: r2(pnlUsd), win: net > 0 });
      var k = String(e.address).toLowerCase();
      perAddr[k] = perAddr[k] || { address: e.address, samples: 0, wins: 0, pnlUsd: 0 };
      perAddr[k].samples++; if (net > 0) perAddr[k].wins++;
      perAddr[k].pnlUsd = r2(perAddr[k].pnlUsd + pnlUsd);
    });
    trades.sort(function (a, b) { return (a.time || 0) - (b.time || 0); });
    var equity = opts.startEquity || 10000, peak = equity, maxDD = 0, curve = [equity];
    trades.forEach(function (t) {
      equity += t.pnlUsd; curve.push(r2(equity));
      peak = Math.max(peak, equity);
      maxDD = Math.min(maxDD, peak ? (equity - peak) / peak * 100 : 0);
    });
    var wins = trades.filter(function (t) { return t.win; }).length;
    return { addresses: Object.keys(sel).length, samples: trades.length, wins: wins,
      losses: trades.length - wins,
      winRate: trades.length ? r2(wins / trades.length * 100) : null,
      totalPnlUsd: r2(trades.reduce(function (a, t) { return a + t.pnlUsd; }, 0)),
      startEquity: opts.startEquity || 10000, endEquity: r2(equity),
      maxDrawdownPct: r2(maxDD), equityCurve: curve, pending: pending,
      perAddress: Object.keys(perAddr).map(function (k) { return perAddr[k]; })
        .sort(function (a, b) { return b.pnlUsd - a.pnlUsd; }),
      trades: trades.slice(-50),
      note: '组合跟单模拟回测：等权跟随所选地址已配对开平动作，扣费滑估算；' +
        '未平仓不计胜率。模拟不等于实盘，不承诺收益。' };
  }
  /* 开平配对：markers [{address,symbol,side:'buy'|'sell',kind:'open'|'close',price,time,sizeUsd}] */
  function pairOpenClose(markers) {
    var open = {}, events = [], unpaired = 0;
    var list = (Array.isArray(markers) ? markers : []).slice()
      .sort(function (a, b) { return (num(a.time) || 0) - (num(b.time) || 0); });
    list.forEach(function (m) {
      if (!m || !m.address || num(m.price) == null) return;
      var sym = String(m.symbol || m.coin || '--').toUpperCase();
      var key = String(m.address).toLowerCase() + '|' + sym;
      var isOpen = m.kind === 'open' || /open|开/.test(String(m.action || ''));
      var isClose = m.kind === 'close' || /close|平/.test(String(m.action || ''));
      if (isOpen && !open[key]) {
        open[key] = { address: m.address, symbol: sym,
          direction: m.side === 'sell' ? '做空' : '做多',
          entryPrice: num(m.price), time: num(m.time), sizeUsd: num(m.sizeUsd) };
      } else if (isClose && open[key]) {
        var o = open[key]; delete open[key];
        events.push({ address: o.address, symbol: sym, direction: o.direction,
          entryPrice: o.entryPrice, exitPrice: num(m.price), time: o.time, closeTime: num(m.time) });
      } else if (isClose) unpaired++;
    });
    return { events: events, openCount: Object.keys(open).length, unpairedClose: unpaired,
      openPositions: Object.keys(open).map(function (k) { return open[k]; }) };
  }
  /* 异动分级：金额相对门槛 + 共识翻转 + 关注地址 */
  function anomalyGrade(ev, ctx) {
    ev = ev || {}; ctx = ctx || {};
    var usd = Math.abs(num(ev.usd != null ? ev.usd : ev.sizeUsd) || 0);
    var base = ctx.largeUsd || 50000;
    var score = 0, reasons = [];
    if (usd >= base * 20) { score += 50; reasons.push('金额达大额门槛 ' + Math.round(usd / base) + ' 倍'); }
    else if (usd >= base * 5) { score += 32; reasons.push('金额达大额门槛 ' + (usd / base).toFixed(1) + ' 倍'); }
    else if (usd >= base) { score += 16; reasons.push('达到大额门槛'); }
    if (ev.consensusFlip) { score += 35; reasons.push('共识方向翻转'); }
    if (ev.watched) { score += 20; reasons.push('关注地址动作'); }
    if (ev.priceMovePct != null && Math.abs(ev.priceMovePct) >= 5) { score += 20; reasons.push('价格异动 ' + ev.priceMovePct + '%'); }
    var level = score >= 55 ? 3 : score >= 28 ? 2 : 1;
    return { level: level, label: level === 3 ? '紧急' : level === 2 ? '重要' : '一般',
      score: score, reasons: reasons,
      push: level === 3 ? '横幅+声音/震动+系统通知' : level === 2 ? '提醒中心+角标' : '仅异动流列表' };
  }
  /* 共识变化时间线：snapshots [{time,score,longPct}] -> 变化点与翻转 */
  function consensusTimeline(snapshots) {
    var list = (Array.isArray(snapshots) ? snapshots : [])
      .filter(function (s) { return s && num(s.score) != null && num(s.time) != null; })
      .sort(function (a, b) { return a.time - b.time; });
    var points = [], flips = 0;
    list.forEach(function (s, i) {
      var prev = list[i - 1];
      var delta = prev ? Math.round(s.score - prev.score) : 0;
      var flip = !!(prev && Math.sign(prev.score) !== 0 && Math.sign(s.score) !== 0 &&
        Math.sign(prev.score) !== Math.sign(s.score) && Math.abs(s.score) >= 15);
      if (flip) flips++;
      if (i === 0 || Math.abs(delta) >= 8 || flip || i === list.length - 1) {
        points.push({ time: s.time, score: Math.round(s.score),
          longPct: s.longPct == null ? null : Math.round(s.longPct),
          delta: delta, flip: flip,
          text: (flip ? '方向翻转 ' : '') + '共识 ' + (s.score > 0 ? '+' : '') + Math.round(s.score) +
            (prev ? '（较上次 ' + (delta > 0 ? '+' : '') + delta + '）' : '（首次记录）') });
      }
    });
    var velocity = null;
    if (list.length >= 2) {
      var hours = (list[list.length - 1].time - list[0].time) / 3600000;
      if (hours > 0) velocity = r2((list[list.length - 1].score - list[0].score) / hours);
    }
    return { points: points.slice(-30), flips: flips, samples: list.length,
      velocityPerHour: velocity,
      current: list.length ? Math.round(list[list.length - 1].score) : null,
      note: list.length < 2 ? '共识快照不足：打开聪明钱/参谋页后会按时间积累（本机保存）。' : '' };
  }

  /* ── 4) 风险雷达 ── */
  function liquidationClusters(buckets, price) {
    var list = (Array.isArray(buckets) ? buckets : []).filter(function (b) {
      return b && num(b.totalUsd) > 0;
    }).sort(function (a, b) { return b.totalUsd - a.totalUsd; });
    return list.slice(0, 5).map(function (b) {
      return { distancePct: num(b.distancePct), priceApprox: num(b.priceApprox),
        totalUsd: num(b.totalUsd), longLiqUsd: num(b.longLiqUsd) || 0,
        shortLiqUsd: num(b.shortLiqUsd) || 0, count: num(b.count) || 0,
        side: (num(b.longLiqUsd) || 0) >= (num(b.shortLiqUsd) || 0) ? '多头清算' : '空头清算' };
    });
  }
  function riskRadar(input) {
    input = input || {};
    var items = [], degraded = [];
    var fund = num(input.fundingAnnualPct);
    if (fund != null) {
      var fLevel = fund >= 110 || fund <= -55 ? 3 : fund >= 55 || fund <= -22 ? 2 : 1;
      items.push({ key: 'funding', name: '资金费率', level: fLevel,
        value: (fund > 0 ? '+' : '') + fund.toFixed(1) + '% 年化',
        text: fLevel === 3 ? '费率极端，拥挤方向随时可能被反向收割，降低杠杆/仓位。'
          : fLevel === 2 ? '费率偏离中性（约 +11%），拥挤方向成本上升。'
          : '费率接近中性，无拥挤信号。' });
    } else degraded.push('资金费率暂不可用');
    var vol = input.volatility;
    if (vol && vol.available) {
      var vLevel = vol.percentile >= 90 ? 3 : vol.percentile >= 75 ? 2 : vol.percentile <= 10 ? 2 : 1;
      items.push({ key: 'volatility', name: '波动率', level: vLevel,
        value: '分位 ' + vol.percentile + '% · ATR ' + (vol.atrPct == null ? '--' : vol.atrPct + '%'),
        text: vol.percentile >= 90 ? '波动率处历史极端高位，止损要放宽、仓位要减小，防插针。'
          : vol.percentile >= 75 ? '波动偏高，单笔风险放大。'
          : vol.percentile <= 10 ? '波动极低，常见于大行情前蓄势，防突破假动作。'
          : '波动正常区间。' });
    } else degraded.push('波动率需≥30根K线，当前样本不足');
    var clusters = liquidationClusters(input.liqBuckets, input.price);
    if (clusters.length) {
      var near = clusters.slice().sort(function (a, b) {
        return Math.abs(a.distancePct || 99) - Math.abs(b.distancePct || 99);
      })[0];
      var lLevel = Math.abs(near.distancePct || 99) <= 3 ? 3 : Math.abs(near.distancePct || 99) <= 7 ? 2 : 1;
      items.push({ key: 'liquidation', name: '清算密集区', level: lLevel,
        value: near.side + ' 距现价 ' + Math.abs(near.distancePct).toFixed(1) + '%',
        text: '最近密集区约 $' + Math.round(near.totalUsd).toLocaleString('en-US') +
          '（聪明钱样本强平价估算，非全市场）；价格逼近时可能连环清算加速。',
        clusters: clusters });
    } else degraded.push('清算密集区：样本持仓无强平价或接口未返回，已降级不编造');
    var oi = num(input.oiChangePct);
    if (oi != null) {
      var oLevel = Math.abs(oi) >= 10 ? 3 : Math.abs(oi) >= 5 ? 2 : 1;
      items.push({ key: 'oi', name: '持仓量异动', level: oLevel,
        value: (oi > 0 ? '+' : '') + oi.toFixed(1) + '%',
        text: oi >= 5 ? 'OI 快速上升，新杠杆进场，波动可能放大。'
          : oi <= -5 ? 'OI 快速下降，去杠杆中，防连环平仓。' : 'OI 变化平稳。' });
    } else degraded.push('OI 变化暂不可用（需积累基线）');
    var tr = input.transfer;
    if (tr && tr.available && num(tr.netInflowUsd) != null) {
      var inflow = num(tr.netInflowUsd);
      var tLevel = Math.abs(inflow) >= 50000000 ? 3 : Math.abs(inflow) >= 10000000 ? 2 : 1;
      items.push({ key: 'transfer', name: '交易所净流入', level: tLevel,
        value: (inflow >= 0 ? '+' : '-') + '$' + Math.abs(Math.round(inflow)).toLocaleString('en-US'),
        text: (inflow > 0 ? '净流入交易所，潜在抛压上升。' : '净流出交易所，筹码离场。') +
          (tr.source ? '（来源：' + tr.source + '）' : '') });
    } else {
      degraded.push('大额转账/交易所流入：无免费公开全量数据源，已诚实降级——' +
        '当前用大额成交与聪明钱异动替代，不编造链上转账数据');
      var big = num(input.largeTradeNetUsd);
      if (big != null) items.push({ key: 'large-trades', name: '大额成交净流（替代指标）',
        level: Math.abs(big) >= 5000000 ? 2 : 1,
        value: (big >= 0 ? '+' : '-') + '$' + Math.abs(Math.round(big)).toLocaleString('en-US'),
        text: big >= 0 ? '大额主动买入占优。' : '大额主动卖出占优。' });
    }
    var chg = num(input.change24hPct);
    if (chg != null && Math.abs(chg) >= 8) items.push({ key: 'move', name: '24h 大幅波动',
      level: Math.abs(chg) >= 15 ? 3 : 2, value: (chg > 0 ? '+' : '') + chg.toFixed(1) + '%',
      text: '单日大幅波动后追单风险高，等回踩/反抽确认。' });
    items.sort(function (a, b) { return b.level - a.level; });
    var maxLevel = items.length ? items[0].level : 1;
    var score = items.length
      ? Math.round(clamp(items.reduce(function (a, x) { return a + x.level * 22; }, 0) / items.length + (maxLevel - 1) * 12, 5, 97))
      : null;
    return { items: items, degraded: degraded, level: maxLevel,
      levelLabel: maxLevel === 3 ? '高风险' : maxLevel === 2 ? '需警惕' : '相对平稳',
      score: score, clusters: clusters,
      note: '风险雷达只提示风险，不预测涨跌；降级项已如实标注。' };
  }

  /* ── 5) 配套：引导/百科/日志/反馈/性能 ── */
  var ONBOARD_STEPS = [
    { title: '先看结论，再看图', text: '打开任意币种，顶部有信号方向分与一句话解读；「🤖AI分析」版块参谋子页有 AI 参谋结论、证据链和突破/跌破剧本。' },
    { title: '信号先查成绩单', text: '每个 AI 标注都带置信度分级（A/B/C/D）和同类信号历史回测胜率、样本与亏损次数，成绩单页如实展示，不藏亏损。' },
    { title: '聪明钱看分级', text: '聪明钱页地址有 S/A/B/C/D 分级，可勾选多个地址做组合跟单模拟回测；异动按一般/重要/紧急分级推送。' },
    { title: '风险雷达保命', text: '参谋页下半部是风险雷达：清算密集区、费率极端、波动率、OI 异动。没数据源的项会写明降级，不编造。' },
    { title: '默认模拟，真实默认关', text: '自动跟单与下单默认模拟，真实下单需手动开启并二次确认；密钥只存本机。先模拟跑出样本再考虑其他。' }
  ];
  var CHANGELOG = [
{ version: '3.56', date: '2026-12-31', items: ['AI分析全链路修复：切币/多图切换清旧币共识衍生成交并重拉，异步旧币晚回不覆盖新币不污染缓存；Amani读活动图K线，问别的币带该币费率+猎杀区综合强度，聪明钱未知不串币；分析问题不再被切币/切周期指令吞掉','多套方向冲突仲裁：简报共识与因子反向标冲突弃权，影子旧追涨评分明示不决定下单，信号可信度/风险无数据标未知不再基线冒充，参谋缺失项重归一，调度同族证据去重不重复计票，外部/本地模型与内置共用猎杀区综合强度上下文','猎杀区剩余问题修复：分桶按根数归一+时间衰减+量对数归一，横盘无信息强度77降到低分且跨币可比；确认只认已收盘深入带内收回，碰边/盘中不确认，确认后回带内清除，分随强度年龄衰减；单族证据封顶54不判方向；带宽封顶报带边/中心距离，图外边缘指示+估算周期标识','榜单/缓存/日志/自动模拟：榜单明示成交额前60·1h·估算+扫描年龄过期重扫，失败行标未知并失效旧缓存，点行按1h加入多图；缓存TTL按周期缩放；日志迟到判定标错过不拿现价冒充，成绩单加平均收益扣成本；自动模拟方向感知拦截，已确认豁免太近，未知计数明示。证据分非胜率，默认模拟真实关'] },

{ version: '3.55', date: '2026-12-31', items: ['猎杀区修复：带整段在现价外侧不重叠误报、资金费不对称阈值全站一致、未确认不给方向分、上下同时确认取最近同龄冲突弃权、插针与确认同源只计增量、聪明钱/OI缺失明示未知不给分、缓存分周期','Amani答非所问修复：问题写明的币种优先于当前币（如当前MAGMA问ETH就按ETH的K线答），空答自动兜底；布林%B/RSI/涨跌幅指标钳制合理范围','独立版块顶部黑带修复：非终端版块分隔条全藏内容不再下沉；移动侧边胶囊不遮宫格、顶栏状态不截断','请求量治理：全局并发上限6、K线单源优先失败再补位不再六源齐发、同币同周期缓存合并、Bug日志网络错误去重限频','启动雷达测试提醒按现价比例构造（远离1的币也有效）；过期底部页签文案改新版块入口；REST通WS断不再误报重连中；聪明钱地址查询有可见反馈；添加币种/交易所计数/快讯刷新/模型按钮状态修复。证据分非胜率，默认模拟真实关'] },
{ version: '3.54', date: '2026-12-31', items: ['🚀启动雷达独立版块：顶部入口直达，全市场扫描MAGMA类启动货币，结论卡+阶段筛选+提醒设置+模拟账本同页；点卡加入多图K线标启动点与猎杀区，侧边小卡不挡图，只提醒不自动下单','阈值按全币种研究校准（74事件/36币）：15m预警/1h确认/强启动两级触发，量比只作门槛；堆空多空比+持仓，挤空破1/1.3倍，危险顶资金费分层；界面展示真实口径（触发后中位数为负、假启动52.7%），极薄小币推测标注','版块拆分：底部14页签退役，新开🎯今日决策/👥跟单中心/💹交易/🤖AI分析/🔔消息/🧠模型中心/👤我的，首页8格宫格，聪明钱子页签；只搬入口不动引擎账本','本地模型中心：自动识别显卡/显存/驱动/架构（1080Ti=Pascal sm_61，CUDA12或Vulkan）与手机型号芯片内存，全部模型目录分组+五档速度标签（极速/稳定/可跑/不建议/跑不了），无审核低限制优先可关、官方备选一键切换，下载多地址测速选最快慢了自动切换续传，白名单+SHA256校验，删除可撤销','模拟账本不可变哈希链1h/4h/24h判定，样本<20不编胜率；证据分非胜率，默认模拟真实关'] },
{ version: '3.53', date: '2026-12-30', items: ['每日自查审计修复：本地存储守卫只拦截 localStorage 不再劫持 sessionStorage（启动看门狗防重载恢复）；删旧日志/瘦身按新在前留最新，跟单日志/反馈/下单日志不再留最旧','分片写入代次原子切换：写失败旧日志完整可读；紧凑不再去重删条目；监控配置清空日志不删、猎杀日志纳入统计清理；已分片日志瘦身不再跳过','今日决策：焦点币日线不足200根强制弃权并写清根数，池覆盖率不冒充焦点覆盖；综合强度冲突弃权账本记最终动作；概率校准接成绩单样本不再恒0','猎杀区资金费率统一8h口径、趋势分钳制±100、缓存15分钟过期不拦模拟不报旧距离；OI无趋势不给方向分；多图删除/清空同步放大状态与当前版块'] },
{ version: '3.52', date: '2026-12-29', items: ['今日决策灰字修复：接通日线管道（成交额前40候选池、只用已收盘日线防未来函数），趋势分/覆盖率/概率先验/期望给真实数值，不再恒未知','覆盖率或趋势分没过门槛就弃权并写清实际数值（如覆盖73%、趋势分+30）；样本不足写清还差多少笔/多少根，不编胜率','风控规则/R口径/账本/策略说明改人话默认折叠，第一屏只留结论+理由+下一步；综合强度日线口径同公式，冲突降弃权','数据可信度标清样本是什么（如1345个币种行情）、未评级什么意思，Hyperliquid官方接口已评级'] },
{ version: '3.51', date: '2026-12-29', items: ['点击做多/做空提醒直接加入多图K线：系统通知与软件内横幅点开后，提醒币作为新版块并排添加（等同点币名旁+选币），原图保留、新版块高亮闪烁，做多/做空标记在图上可见','提醒币已在多图里不重复添加，直接定位高亮已有版块；版块满了弹窗选替换最久未看/替换当前/取消，不静默失败','通知文案改「点开加入多图K线」；App通知带币种深链回软件同样加入多图'] },
{ version: '3.46', date: '2026-12-29', items: ['网络降噪正式并入源码（自动更新不再丢）：OKX跨所扫描熔断2→4→8→16→30分钟、期间零请求用缓存并标降级','Binance无此币-1121缓存6小时不重复请求不记Bug，502等真错误照常报错','Hyperliquid成交缓存240秒+140ms匀速槽，降429限流；信号阈值不变，真实下单默认关'] },
{ version: '3.45', date: '2026-12-29', items: ['AI回答单独大板块：Amani页置顶橙色「AI回答」板块，输入后先显示正在回答，最新回答固定钉在板块顶部并闪烁定位，不用翻聊天记录','历史问答保留在回答板块下方，快捷问题横向滑动，AI调度中心改为折叠区不挡回答，点巡检自动展开','回答板块标明问题、时间、币种周期与模型来源；本地模型快且隐私，API通常更聪明'] },
{ version: '3.41', date: '2026-12-28', items: ['修复App模型SHA256哈希对不上：无固定哈希的模型不再把空值当哈希校验，改为下载前向官方仓库取登记哈希（大文件SHA256/小文件Git校验）与文件大小逐个比对','断点续传校验Content-Range起点，换地址续传不串文件；已下载完整文件复检通过直接自动加载，不用重下'] },
{ version: '3.40', date: '2026-12-28', items: ['App版下载模型自动加载：安卓原生下载到手机存储，进度/断点续传/候选地址自动换/域名白名单/SHA256校验，下完自动启用，打开App自动扫描加载，更新不丢','手机按内存推荐小模型（Kronos-small/Chronos-Bolt-small），Qwen不推荐手机下，无审核魔改版仍电脑版自动搜索','AI调度中心：LightGBM/Kronos/Chronos/CryptoBERT/Qwen解释与行情/聪明钱/风险/跟单/数据/快讯/模型管理13车道并行，单车道超时不阻塞','证据融合冲突仲裁：覆盖不足/多空冲突过大/风险过高自动弃权，Amani页逐条显示状态耗时结论','AI智能管理各功能：辅助模式自动并行刷新过期数据更新简报异动首页高风险进提醒；观察只报告；不自动真实下单','下载大模型未接运行时明示并用低权重规则代理，不冒充推理；Qwen只解释不打分'] },
{ version: '3.38', date: '2026-12-28', items: ['修运行一段时间界面崩坏：电脑版/安卓版改单文件内联，css与全部脚本打进一个页面，渲染崩溃重载或临时文件被清理也不再丢样式变巨大白按钮','关键样式兜底+启动看门狗自愈：检测到未启动或主样式丢失自动重载一次（10分钟内最多一次防死循环），长运行每60秒巡检样式','桌面版渲染崩溃整体重启重新解压并记录原因（10分钟内最多3次），不再原地重载坏页面'] },
{ version: '3.37', date: '2026-12-28', items: ['Amani 点击进入整页单独版块：电脑/手机都隐藏底部面板，不再被K线和底部区挤压','Amani 单独输入框固定在对话下方并自动聚焦，外部AI配置移到输入框下面，问答只在本版块内','随时自动调用模型解释（默认开）：进入/切币/异动/定时自动解释，优先本地Qwen，其次外部AI，内置模型兜底并标明来源'] },
{ version: '3.37', date: '2026-12-28', items: ['每日自查修复v3.29四处真Bug：影子记录后4h内真达标信号被去重吞掉永远报不出，已改影子只挡影子、达标照常报告排队','KAVA/KMNO等正常K开头币被误剥成AVA/MNO已修（只剥真千倍币），KBTC包装币补入排除','现货取数误用合约对1000PEPEUSDT必失败已改现货对PEPEUSDT，千倍币基差/冲突先除1000倍率，OKX备源现货永续同窗口比较','证据覆盖率按子输入齐全比例计、只有资金费不算OI核心证据；KPEPE价格键判定不丢。80分门槛不变（55/60待拍板），默认模拟真实默认关'] },
{ version: '3.29', date: '2026-12-28', items: ['山寨只做空80分才报：排除BTC/ETH/SOL/稳定/包装币，80分是证据门槛不是80%胜率保证，<80只记影子不报不开仓','实时合约+现货辅助：现货-永续CVD背离/OI×价格×资金费拥挤/爆仓衰竭/跨所费率基差/盘口失衡价差，数据陈旧冲突极端拥挤低流动性强趋势逼空默认弃权','多币并行模拟：上限5仓/单币风险/组合熔断/一键全停，入场下一根1m开盘或60s VWAP扣手续费滑点资金费，哈希链账本1h/4h/24h判定','成绩单报样本/胜率/平均盈亏/扣成本期望/PF/回撤，拉黑与连亏暂停退役，默认模拟真实默认关'] },
{ version: '3.28', date: '2026-12-28', items: ['K线图聪明钱开多/开空文字标签：时间+方向+金额+地址，自动避让不遮挡（窄屏只标金额最大的几笔），点标签看完整详情与地址画像','当前币聪明钱新开多/开空提醒：横幅+声音+震动，工具栏「开仓提醒」与K线优化里可分别关，去重不重报、首次打开不拿历史刷屏','标注日志防马后炮：实时标注只追加哈希链入账（方向/时间改不了、历史不回填），1h/4h/24h到期自动判定对错，成绩对错全计入','Kronos+LightGBM影子模型：LightGBM离线训练手机本地推理(走步对率53.5%)，Kronos-mini手机跑不动不内置、预留自备接口，A/B/C增量验证，影子不下单'] },
{ version: '3.27', date: '2026-12-27', items: ['决策系统重构（借鉴200+开源工具去弊留优）：唯一决策出口默认弃权，输出概率/扣成本期望/理由/失效','三条假设线：日线趋势/横截面动量/资金费率收割，假设注册表冻结，point-in-time数据校验','不可变账本哈希链+成绩单（胜率含失效亏损/期望/PF/回撤/校准），北极星换掉胜率','旧24h追涨评分降影子对照默认不下单，黑名单连亏逻辑退役，组合风控单笔<=1%'] },
{ version: '3.26', date: '2026-12-27', items: ['按25笔模拟日志调参（胜率40%亏-$7.36；做空30.8%亏-$10.57、SKYAI1 9笔亏-$17）：做空阈值+6、做空确认240秒、止损8%/止盈16%保证金口径','结构性熔断：同币连亏2笔黑名单48h、30分钟内快速止损冷却24h、同方向连亏3笔暂停12h、自适应偏移只看最近14天且总封顶+4','强度分层仓位（<80半仓/80-84七成半/85+全仓）、流动性/振幅/资金费率拥挤过滤、浮盈5%保本止损、信号转弱早退、48h时间止损','全币种60天回测：旧默认20.6%/-$34.95 → 新默认36%/+$13.45（样本50笔、模拟口径，不承诺收益，亏损全计入）'] },
{ version: '3.25', date: '2026-12-27', items: ['Amani 单独一个版块：顶部/底部页签进入，问答在本版块内回答，不用浮标弹窗','进入 Amani 自动带当前币种与K线周期上下文解读'] },
{ version: '3.24', date: '2026-12-27', items: ['减法可信版：首页只留机会/自选异动/风险三块，打开先看结论','数据可信度条：来源/更新时间/样本/延迟/缺失明示，无数据标未知不编造','信号成绩单前置到首页：样本/胜率/盈亏比/失效先看再信信号','全市场费率/OI/爆仓表、聪明钱证据卡、代币安全分、叙事热度、K线回放训练','打赏文案：1U以上金额随意（至少1U）'] },
{ version: '3.23', date: '2026-12-26', items: ['按17:43优化总结收紧信号过滤：模拟单笔$100→$50、杠杆3x→2x、入场确认60→120秒（做空180秒）、追涨过滤18%→15%（回测阈值78+为0单故阈值保持76）、同币每日最多1次，旧默认自动迁移','极端情绪降杠杆提醒：风险≥65时明示防反转连环清算、杠杆降到最低','因子冲突降权：趋势与聪明钱/多周期反向时综合分收缩40%、置信扣12分、仓位权重减半','聪明钱/资金费率缺失降级标注：不计因子、置信扣分、不编造'] },
{ version: '3.22', date: '2026-12-26', items: ['K线周期不再冒充：Bybit 无 3d、Gate/MEXC 无 3m 时跳过该补位源，不再拿日线当 3 日线、5 分钟当 3 分钟算指标信号','界面过期版本号清理（智能体页脚/当前图解读等统一 v3.23）'] },
{ version: '3.21', date: '2026-12-26', items: ['MEXC K线周期格式修复：1h 改传 60m、3m 改传 5m、1w 改传 1W，MEXC 补位源不再因周期格式被拒（400），K线多一路可用数据源'] },
{ version: '3.20', date: '2026-12-26', items: ['启动修复：启动页最长3秒强制进入界面，数据后台加载不再卡启动','请求超时兜底+缓存先行，失败中文原因与重试，不再一直打转'] },
{ version: '3.19', date: '2026-12-25', items: ['监控提醒默认全行情监控：扫描所有币种做多/做空信号与异动，提醒带币种/方向/强度/价格，点击跳K线，震动按强度分级可关','单币监控保留为可选：K线图内「监控此币」，监控列表可增删/暂停/切换；自选监控为中间档，三种模式区别已标注'] },
{ version: '3.18', date: '2026-12-25', items: ['带单员支持中文名输入：搜索框中文模糊匹配+拼音首字母匹配，输入法组词不误触发，中文名直接添加保存显示'] },
{ version: '3.17', date: '2026-12-25', items: ['聪明钱成交拉取修复：并发降至2+退避重试+限流排队等待+上次成功缓存降级，不再整屏失败','跟单员列表可上下滚动、聪明钱整页可滚','自选带单员搜索框（昵称/UID/0x地址）+手动添加显眼入口','新增说明：币安/欧易/Bybit 如何找带单员、看胜率回撤跟单人数、复制UID/地址添加'] },
{ version: '3.16', date: '2026-12-25', items: ['出错直接反馈修复：自动捕获生成脱敏反馈包，一键三通道提交（GitHub Issue预填/复制发飞机群/分享），Amani每日自查查Issues修复更新'] },
{ version: '3.15', date: '2026-12-25', items: ['新增飞机群组入口：「我的」页纸飞机按钮点我加入，官网同步'] },
    { version: '3.14', date: '2026-12-25', items: ['链上DEX数据源（DexScreener/GeckoTerminal）补充备份+偏差校验+新鲜度标注','信号多周期共振门槛与成绩单反馈调参（回测驱动，不承诺收益）','底部导航精简为5个高频入口，低频收进我的/更多，推荐路径','机构级质感：Ctrl+K命令面板、工作区保存恢复、表格排序密度、状态栏新鲜度、骨架屏与数字等宽'] },

    { version: '3.13', date: '2026-12-25', items: ['自动模拟收紧：阈值78、入场确认60秒、追涨过滤、最小持仓与冷却（回测旧362笔36.2%/-$252 → 新42笔40.5%/+$8，样本有限不承诺）','大额提醒门槛默认$800K','数据缺失明示降级'] },
    { version: '3.12', date: '2026-12-25', items: [
      '信号可信度：标注带同类信号本地回测（胜率/样本/盈亏比/期望/回撤）、置信度 A/B/C/D 分级与失效条件；新增信号成绩单（含亏损如实展示）',
      'AI 参谋：多周期+聪明钱+资金费率+清算密集区+持仓综合，一句话结论+证据链+突破/跌破剧本+模拟仓位区间',
      '聪明钱 2.0：地址 S/A/B/C/D 分级、多地址组合跟单模拟回测、异动分级推送、共识变化时间线',
      '风险雷达：清算密集区/费率极端/波动率分位/OI 异动；大额转账无免费全量源诚实降级，用大额成交净流替代',
      '收费配套：新手引导、功能百科扩充、打赏解锁页专业化、意见反馈入口、更新日志页、首屏与渲染性能优化（可测）'] },
    { version: '3.11', date: '2026-12-25', items: ['盘中实时信号、行情组合筛选、试用+打赏解锁、源级熔断治限流'] },
    { version: '3.10', date: '2026-12-24', items: ['聪明钱价值第一屏、样本分层扩充'] },
    { version: '3.8', date: '2026-12-24', items: ['专业页（地址画像/资金预警）、图表画线/警报/多图/回测'] }
  ];
  var HELP_ENTRIES = {
    advisor: { title: 'AI 参谋', cat: '智能',
      what: '把多周期趋势（15m/1h/4h/1d）、聪明钱共识、资金费率、清算密集区、OI 与你的持仓合成一句话结论、证据链、突破/跌破两套剧本和模拟仓位区间。',
      how: '「🤖AI分析」版块参谋子页打开，切换币种自动重算；证据链每条都标数值与方向，缺数据会写明缺什么。',
      params: '综合分 -100~+100；置信度 A/B/C/D 由强度、历史回测、共识一致性、共振与风险合成。',
      scene: '举例：参谋说偏多但置信度 C、费率多头拥挤，意思是方向偏多但追高性价比低，等回踩。',
      risk: '本地规则综合，不预测涨跌、不承诺收益；仓位区间仅模拟参考。' },
    scorecard: { title: '信号成绩单 / 历史验证', cat: '智能',
      what: '用当前币种历史 K 线重演同类 AI 信号：信号根收盘入场、持有 12 根或触失效价离场，扣手续费滑点，统计胜率、样本、盈亏比、期望、最大回撤，亏损样本全部展示。',
      how: '参谋页「信号成绩单」查看；点 K 线上任意 AI 标注也能看到该方向/强度的历史验证。',
      params: '样本少于 5 次时置信度封顶；未走完持有期的信号不计入胜率。',
      scene: '举例：做多信号 14 次胜率 43%、期望为负，说明这类信号在该币该周期不值得跟。',
      risk: '历史回测不代表未来；不同币种/周期结果差异大，不要只看胜率不看盈亏比与样本。' },
    smart2: { title: '聪明钱 2.0（分级/组合回测/时间线）', cat: '聪明钱',
      what: '地址按胜率样本、盈亏、收益、规模与高频/疑似做市打 S/A/B/C/D 分级；可勾选多地址用其已配对开平动作做组合跟单模拟回测；共识快照积累成变化时间线，异动按一般/重要/紧急分级。',
      how: '聪明钱页下半部：看分级、勾选地址点「组合回测」、看共识时间线与异动分级说明。',
      params: '组合回测等权、单笔模拟保证金与杠杆可调；未平仓动作不计胜率。',
      scene: '举例：勾 3 个 A 级地址回测，若回撤大、胜率低，先别跟，换组合再测。',
      risk: '地址历史好不代表未来；样本为头部地址非全市场；模拟不等于实盘。' },
    'risk-radar': { title: '风险雷达', cat: '风控',
      what: '集中提示清算密集区距离、资金费率极端、波动率历史分位、OI 异动与大额成交净流，按一般/需警惕/高风险分级。',
      how: '参谋页下半部查看；红色高风险项先处理（减仓/降杠杆/等波动回落）。',
      params: '清算密集区为聪明钱样本强平价估算；大额转账/交易所流入无免费全量公开源，明确降级不编造。',
      scene: '举例：下方 2% 有多头清算密集区+费率极端，跌破可能连环清算，追多要谨慎。',
      risk: '只提示风险不预测方向；估算数据与全市场真实分布有差距。' },
    'feedback-changelog': { title: '意见反馈与更新日志', cat: '新手必读',
      what: '「我的」页可提交意见反馈（分类+内容，本机保存，可一键分享/复制/导出给 Amani），也可查看每版更新日志与重看新手引导。',
      how: '我的 → 意见反馈 / 更新日志 / 新手引导。Bug 类问题也可用 AI分析的 Bug 总结一键分享。',
      params: '反馈不含密钥与完整地址，导出前自动脱敏。',
      scene: '举例：觉得参谋结论太保守，写清币种与期望，发给 Amani 下一版调权重。',
      risk: '无资金风险；不要在反馈里写 API 密钥或密码。' }
  };
  function feedbackMarkdown(fb, meta) {
    fb = fb || {}; meta = meta || {};
    return '# 链上雷达意见反馈\n\n- 版本：v' + VERSION +
      '\n- 分类：' + (fb.category || '其他') +
      '\n- 币种/页面：' + (fb.context || meta.context || '未填') +
      '\n- 时间：' + (meta.time || '') +
      '\n\n## 内容\n' + String(fb.text || '').slice(0, 2000) +
      '\n\n（不含密钥/密码/完整地址）';
  }
  /* 性能计量：记录渲染耗时，p95 与长任务计数（首屏/卡顿可测） */
  function createPerfMeter(nowFn) {
    var now = nowFn || function () { return Date.now(); };
    var samples = {}, longTasks = 0, bootAt = now(), firstPaintMs = null;
    return {
      markFirstPaint: function () { if (firstPaintMs == null) firstPaintMs = now() - bootAt; return firstPaintMs; },
      record: function (name, ms) {
        if (ms == null || !isFinite(ms)) return;
        (samples[name] = samples[name] || []).push(ms);
        if (samples[name].length > 200) samples[name].shift();
        if (ms > 50) longTasks++;
      },
      time: function (name, fn) {
        var t0 = now(); var r = fn(); this.record(name, now() - t0); return r;
      },
      summary: function () {
        var out = { firstPaintMs: firstPaintMs, longTasks: longTasks, renders: {} };
        Object.keys(samples).forEach(function (k) {
          var arr = samples[k].slice().sort(function (a, b) { return a - b; });
          out.renders[k] = { count: arr.length,
            avgMs: r2(arr.reduce(function (a, b) { return a + b; }, 0) / arr.length),
            p95Ms: r2(arr[Math.min(arr.length - 1, Math.floor(arr.length * 0.95))]),
            maxMs: r2(arr[arr.length - 1]) };
        });
        return out;
      }
    };
  }
  /* 渲染节流判定：同名渲染最小间隔内跳过（防 tick 风暴卡顿） */
  function createRenderGate(minMs) {
    var last = {};
    return { should: function (name, now) {
      now = now == null ? Date.now() : now;
      if (last[name] != null && now - last[name] < (minMs || 250)) return false;
      last[name] = now; return true;
    }, reset: function () { last = {}; } };
  }

  var api = { version: VERSION, periodTrend: periodTrend, volatilityStats: volatilityStats,
    supportResistance: supportResistance, atr: atr,
    signalBacktest: signalBacktest, summarizeTrades: summarizeTrades, scorecard: scorecard,
    confidenceGrade: confidenceGrade, advisor: advisor, positionRange: positionRange,
    gradeAddress: gradeAddress, comboBacktest: comboBacktest, pairOpenClose: pairOpenClose,
    anomalyGrade: anomalyGrade, consensusTimeline: consensusTimeline,
    liquidationClusters: liquidationClusters, riskRadar: riskRadar,
    ONBOARD_STEPS: ONBOARD_STEPS, CHANGELOG: CHANGELOG, HELP_ENTRIES: HELP_ENTRIES,
    feedbackMarkdown: feedbackMarkdown, createPerfMeter: createPerfMeter,
    createRenderGate: createRenderGate };
  global.CRV312 = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
