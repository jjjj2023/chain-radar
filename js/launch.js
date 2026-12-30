/* 链上雷达 v3.54 —— 🚀启动雷达（MAGMA 类启动货币监控）纯判定模块。
 * 四阶段生命周期：启动 → 堆空 → 挤空 → 危险顶。
 * 阈值按 2026-12-31 全币种研究校准（74事件/36币，触发后1h/4h/24h中位数
 * -1.0%/-2.2%/-0.8%，假启动52.7%；样本为大币幸存者池，不含MAGMA极薄小币，
 * 小币阈值为外推推测，界面标注）：
 *   启动   = 15m涨≥8%量≥10倍预警观察 / 1h涨≥15%量≥8倍确认 / ≥25%强启动
 *            量比只作门槛不线性加分（量比≥30倍组历史反而更差）
 *   堆空   = 多空比降≥30%或<1.5 且 持仓币数+20%（极薄+100%推测）
 *   挤空   = 多空比破1.0 / 持仓达1.3倍 / 空头爆仓1h≥持仓1%（实验性推测）
 *   危险顶 = 资金费分层（大币≥0.20%/8h危险、小币≥0.60%直达）/累计涨≥100%
 *            （极薄≥300%）/峰值回撤≥20%（极薄35%）/持仓塌陷≥25%/末段单小时≥50%
 * 按24h成交额三层套阈值：大币≥5000万 / 薄1000-5000万 / 极薄<1000万美元。
 * 证据分 0-100 是证据强弱，不是胜率、不承诺收益；只提醒不自动下单。
 * 数据拿不到的证据项标未知+中文原因，绝不编造。账本只追加、哈希链防改，
 * 提醒时证据快照冻结，1h/4h/24h 到期判定，样本<20 标不足不编胜率。 */
(function (g) {
  'use strict';
  var VERSION = '3.54';
  var STAGES = ['启动', '堆空', '挤空', '危险顶'];
  var STAGE_ICON = { '启动': '🚀', '堆空': '🧲', '挤空': '🔥', '危险顶': '⚠️' };
  var STAGE_DESC = {
    '启动': '薄盘突然放量拉升，启动初期：只观察确认，不追第一根。',
    '堆空': '价格不跌但空头越堆越多，挤空燃料在积累。',
    '挤空': '空头被迫平仓推价，涨势自我强化，也最容易冲高回落。',
    '危险顶': '资金费极端+长上影+持仓结构背离，追高风险最高，先保命。'
  };
  function num(v) { var n = Number(v); return isFinite(n) ? n : null; }
  function median(a) {
    if (!a.length) return null;
    var s = a.slice().sort(function (x, y) { return x - y; });
    return s[Math.floor(s.length / 2)];
  }
  function pct(a, b) { return (a == null || b == null || !b) ? null : (a - b) / Math.abs(b) * 100; }
  function fmtPct(v, d) { return v == null ? '未知' : (v >= 0 ? '+' : '') + v.toFixed(d == null ? 1 : d) + '%'; }

  /* ── 证据计算 ── */
  function volSpike1m(cs) {
    /* 最近1根1m成交额 / 此前60根中位成交额；量为币数时用 量×收盘 近似成交额 */
    if (!cs || cs.length < 12) return null;
    function qv(c) { return (num(c.volume) || 0) * (num(c.close) || 0); }
    var last = qv(cs[cs.length - 1]);
    var prev = cs.slice(Math.max(0, cs.length - 61), cs.length - 1).map(qv).filter(function (v) { return v > 0; });
    var med = median(prev);
    if (!med || med <= 0) return null;
    return { ratio: last / med, lastUsd: last, medianUsd: med, samples: prev.length };
  }
  function changeOver(cs, bars) {
    if (!cs || cs.length < 2) return null;
    var i = Math.max(0, cs.length - 1 - bars);
    return pct(cs[cs.length - 1].close, cs[i].close);
  }
  function oiWindow(series, ms) {
    /* series: [{time, oiCoins, oiUsd, price}] 时间正序；取窗口首尾 */
    if (!series || series.length < 2) return null;
    var last = series[series.length - 1];
    var base = null;
    for (var i = 0; i < series.length; i++) {
      if (series[i].time <= last.time - ms) base = series[i]; else break;
    }
    if (!base) base = series[0];
    if (base === last || last.time - base.time < 10 * 60000) return null;
    return { base: base, last: last, spanMs: last.time - base.time,
      oiCoinsPct: pct(num(last.oiCoins), num(base.oiCoins)),
      oiUsdPct: pct(num(last.oiUsd), num(base.oiUsd)),
      pricePct: pct(num(last.price), num(base.price)) };
  }
  function oiExtremes(series) {
    if (!series || series.length < 8) return null;
    var last = series[series.length - 1];
    var usd = series.map(function (x) { return num(x.oiUsd); }).filter(function (v) { return v != null; });
    var coins = series.map(function (x) { return num(x.oiCoins); }).filter(function (v) { return v != null; });
    if (usd.length < 8 || coins.length < 8 || num(last.oiUsd) == null || num(last.oiCoins) == null) return null;
    return { usdNewHigh: num(last.oiUsd) >= Math.max.apply(null, usd) * 0.999,
      coinsNewLow: num(last.oiCoins) <= Math.min.apply(null, coins) * 1.001,
      samples: Math.min(usd.length, coins.length) };
  }
  function upperWick(cs) {
    if (!cs || !cs.length) return null;
    var best = null, recent = cs.slice(-4);
    var priorHigh = cs.length > 4 ? Math.max.apply(null, cs.slice(-16, -4).map(function (c) { return c.high; })) : 0;
    recent.forEach(function (c) {
      var range = c.high - c.low; if (!(range > 0)) return;
      if (priorHigh && c.high < priorHigh * 1.01) return; /* 须冲高后留上影，平盘小K线不算 */
      var ratio = (c.high - Math.max(c.open, c.close)) / range;
      var bodyPct = Math.abs(c.close - c.open) / c.open * 100;
      if (!best || ratio > best.ratio) best = { ratio: ratio, bodyPct: bodyPct,
        rangePct: range / c.open * 100, time: c.time };
    });
    return best;
  }
  function roundBreak(price, cs1h) {
    /* 破整数关口：现价站上最近整数关口且此前1h收盘在其下方 */
    if (!price || price <= 0) return null;
    var mag = Math.pow(10, Math.floor(Math.log10(price)));
    var levels = [mag / 10, mag / 5, mag / 2, mag, mag * 2].filter(function (s) { return s > 0; });
    var best = null;
    levels.forEach(function (step) {
      var lv = Math.floor(price / step) * step;
      if (lv <= 0) return;
      var abovePct = (price - lv) / lv * 100;
      if (abovePct > 0 && abovePct < 6 && (!best || abovePct < best.abovePct))
        best = { level: lv, abovePct: abovePct };
    });
    if (!best) return { broke: false };
    var wasBelow = null;
    if (cs1h && cs1h.length >= 3) {
      var prev = cs1h.slice(-4, -1);
      wasBelow = prev.some(function (c) { return c.close < best.level; });
    }
    return { broke: wasBelow === true, level: best.level, abovePct: best.abovePct, wasBelow: wasBelow };
  }

  var RESEARCH = { events: 74, coins: 36, median1h: -1.0, median4h: -2.2, median24h: -0.8,
    falseRate: 52.7, note: '历史口径（大币样本74事件/36币）：启动确认后1h/4h/24h中位数收益 -1.0%/-2.2%/-0.8%，假启动52.7%。样本不含MAGMA类极薄小币，极薄层阈值为推测外推，未校准。启动雷达价值在早发现+分阶段跟踪，不在触发价追多。' };
  function tierOf(vol24) {
    if (vol24 == null) return { key: 'unknown', label: '流动性层未知' };
    if (vol24 >= 50000000) return { key: 'large', label: '大币层' };
    if (vol24 >= 10000000) return { key: 'thin', label: '薄层' };
    return { key: 'micro', label: '极薄层(MAGMA类·推测阈值)' };
  }
  function volRatio(cs, baseN) {
    if (!cs || cs.length < 8) return null;
    function qv(c) { return (num(c.volume) || 0) * (num(c.close) || 0); }
    var last = qv(cs[cs.length - 1]);
    var prev = cs.slice(Math.max(0, cs.length - 1 - baseN), cs.length - 1).map(qv).filter(function (v) { return v > 0; });
    var med = median(prev);
    if (!med || med <= 0) return null;
    return { ratio: last / med, samples: prev.length };
  }
  function oiPeakDrop(series) {
    if (!series || series.length < 8) return null;
    var coins = series.map(function (x) { return num(x.oiCoins); }).filter(function (v) { return v != null && v > 0; });
    if (coins.length < 8) return null;
    var peak = Math.max.apply(null, coins), last = coins[coins.length - 1];
    return { dropPct: (last - peak) / peak * 100, samples: coins.length };
  }

  /* classify(input) -> {stage, level, tier, score, stages, evidence, unknowns, metrics} */
  function classify(inp) {
    inp = inp || {};
    var reasons = inp.reasons || {};
    var price = num(inp.price);
    var spike = volSpike1m(inp.candles1m);
    var chg15 = changeOver(inp.candles15m, 1);
    var vr15 = volRatio(inp.candles15m, 96);
    var chg1h = changeOver(inp.candles1h, 1);
    if (chg1h == null) chg1h = changeOver(inp.candles15m, 4);
    var vr1h = volRatio(inp.candles1h, 168);
    var chg24 = num(inp.change24hPct);
    if (chg24 == null) chg24 = changeOver(inp.candles1h, 24);
    var prior24 = changeOver(inp.candles1h, 25); /* 约启动前24h涨跌（蛰伏口径近似） */
    var cum72 = changeOver(inp.candles1h, 72);
    var cum = Math.max(chg24 == null ? -Infinity : chg24, cum72 == null ? -Infinity : cum72);
    if (!isFinite(cum)) cum = null;
    var peak = null, drawdown = null;
    if (inp.candles1h && inp.candles1h.length >= 8 && price) {
      peak = Math.max.apply(null, inp.candles1h.slice(-72).map(function (c) { return c.high; }));
      if (peak > 0) drawdown = (price - peak) / peak * 100;
    }
    var vol24 = num(inp.volume24hUsd), oiUsd = num(inp.oiUsd);
    var tier = tierOf(vol24), micro = tier.key === 'micro';
    var oi24 = oiWindow(inp.oiSeries, 24 * 3600e3);
    var oiWin = oi24 || oiWindow(inp.oiSeries, 4 * 3600e3) || oiWindow(inp.oiSeries, 3600e3);
    var oiDrop = oiPeakDrop(inp.oiSeries);
    var extremes = oiExtremes(inp.oiSeries);
    var shortPct = num(inp.shortAccountPct);
    var ls = num(inp.lsRatio);
    if (ls == null && shortPct != null && shortPct > 0 && shortPct < 100) ls = (100 - shortPct) / shortPct;
    var lsBase = num(inp.lsRatioBase);
    var lsDropPct = (ls != null && lsBase) ? (ls - lsBase) / lsBase * 100 : null;
    var funding8h = num(inp.fundingPct8h);
    var liq = inp.liquidations || null;
    var wick = upperWick(inp.candles1h) || upperWick(inp.candles15m);
    var rb = roundBreak(price, inp.candles1h);
    var huntUpper = inp.hunt && inp.hunt.upper ? inp.hunt.upper : null;
    var inHunt = !!(huntUpper && price && price >= huntUpper.lo);
    /* 启动语境门：没启动过的币不报堆空/挤空（多空比<1全市场太常见），危险顶资金费直达除外 */
    var context = (chg24 != null && chg24 >= 15) || (chg1h != null && chg1h >= 8) || (cum != null && cum >= 30);

    var items = { '启动': [], '堆空': [], '挤空': [], '危险顶': [] };
    function add(stage, name, hit, pts, text) {
      items[stage].push({ name: name, hit: hit, pts: hit ? pts : 0, maxPts: pts, text: text });
    }
    /* ── 启动：两级触发，量比只作门槛 ── */
    var warn = null, confirm = null, strong = null;
    if (chg15 != null && vr15) { warn = chg15 >= 8 && vr15.ratio >= 10;
      add('启动', '15m预警', warn, 30, '15m涨 ' + fmtPct(chg15) + '、量比 ' + vr15.ratio.toFixed(1) + ' 倍（预警阈值涨≥8%且量≥10倍，进观察名单非买入信号）');
    } else add('启动', '15m预警', null, 30, '未知：' + (reasons.candles15m || '15m K线样本不足'));
    var confirmChg = micro ? 25 : 15;
    if (chg1h != null && vr1h) { confirm = chg1h >= confirmChg && vr1h.ratio >= 8;
      add('启动', '1h确认', confirm, 50, '1h涨 ' + fmtPct(chg1h) + '、量比 ' + vr1h.ratio.toFixed(1) + ' 倍（确认阈值涨≥' + confirmChg + '%且量≥8倍' + (micro ? '，极薄层放宽为推测' : '') + '；量比只作门槛不加分）');
    } else add('启动', '1h确认', null, 50, '未知：' + (reasons.candles1h || '1h K线/量比基线不足'));
    if (chg1h != null) { strong = chg1h >= 25 || (vr1h && vr1h.ratio >= 50 && chg1h >= 20);
      add('启动', '强启动', strong, 20, '1h涨 ' + fmtPct(chg1h) + (strong ? '，达强启动（≥25%，历史假启动38.5% n=13）' : '，未达强启动≥25%'));
    } else add('启动', '强启动', null, 20, '未知：1h涨幅拿不到');
    if (prior24 != null) add('启动', '启动前蛰伏', Math.abs(prior24) <= 15, 0,
      '此前约24h涨跌 ' + fmtPct(prior24) + '（蛰伏=±15%内；已大涨后的加速不算新启动）');
    else add('启动', '启动前蛰伏', null, 0, '未知：历史K线不足24h');
    if (spike) add('启动', '1分钟量放大(参考)', spike.ratio >= 50, 0,
      '1分钟成交额放大 ' + spike.ratio.toFixed(1) + ' 倍（参考项，未校准，不单独触发）');
    /* ── 堆空：多空比降 + 持仓堆积，两条都要 ── */
    var lsStack = null;
    if (ls != null) { lsStack = (lsDropPct != null && lsDropPct <= -30) || ls < 1.5;
      add('堆空', '多空比下降', lsStack, 50, '多空人数比 ' + ls.toFixed(2) +
        (lsDropPct != null ? '（较基线 ' + fmtPct(lsDropPct) + '，阈值降≥30%）' : '（无基线，阈值<1.5）') +
        (shortPct != null ? '，做空账户 ' + shortPct.toFixed(1) + '%' : ''));
    } else add('堆空', '多空比下降', null, 50, '未知：' + (reasons.longShort || '多空账户比拿不到（Binance合约接口可能地区受限）'));
    var oiStackNeed = micro ? 100 : 20, oiStack = null;
    if (oiWin && oiWin.oiCoinsPct != null) { oiStack = oiWin.oiCoinsPct >= oiStackNeed;
      add('堆空', '持仓币数堆积', oiStack, 50, '持仓币数 ' + fmtPct(oiWin.oiCoinsPct) + '（' + tier.label +
        '阈值+' + oiStackNeed + '%' + (micro ? '，推测' : '') + (oiWin.oiCoinsPct >= 300 ? '，已达MAGMA级堆仓' : '') + '）');
    } else add('堆空', '持仓币数堆积', null, 50, '未知：' + (reasons.oi || '持仓币数历史不足（本地累积中或接口受限）'));
    /* ── 挤空：多空破1 / 持仓1.3倍 / 爆仓加速(实验性) ── */
    var lsBreak = null, oi13 = null, liqAccel = null, liqClimax = false;
    if (ls != null) { lsBreak = ls < 1.0;
      add('挤空', '多空比破1.0', lsBreak, 40, '多空人数比 ' + ls.toFixed(2) + '（破1.0=空头人数反超，真启动历史最低中位0.89）');
    } else add('挤空', '多空比破1.0', null, 40, '未知：' + (reasons.longShort || '多空账户比拿不到'));
    if (oiWin && oiWin.oiCoinsPct != null) { oi13 = oiWin.oiCoinsPct >= 30;
      add('挤空', '持仓达1.3倍', oi13, 35, '持仓币数 ' + fmtPct(oiWin.oiCoinsPct) + '（阈值+30%=1.3倍，真启动峰值中位1.47倍）');
    } else add('挤空', '持仓达1.3倍', null, 35, '未知：' + (reasons.oi || '持仓币数历史不足'));
    if (liq && liq.available && oiUsd) {
      var liqPct = (num(liq.shortUsd) || 0) / oiUsd * 100;
      liqAccel = liqPct >= 1; liqClimax = liqPct >= 3;
      add('挤空', '空头爆仓加速(实验性)', liqAccel, 25, '空头爆仓 $' + Math.round((liq.shortUsd || 0) / 1e4) +
        '万 = 持仓价值 ' + liqPct.toFixed(2) + '%（≥1%加速/≥3%高潮，推测未校准' + (liqClimax ? '，已达高潮' : '') + '）');
    } else add('挤空', '空头爆仓加速(实验性)', null, 25, '未知：' + ((liq && liq.reason) || reasons.liquidations || '爆仓数据源暂不可用'));
    if (rb && (rb.broke || inHunt)) add('挤空', '破关口猎杀区(参考)', true, 0,
      (rb.broke ? '已破整数关口 ' + rb.level : '') + (inHunt ? (rb.broke ? '，' : '') + '已进入上方空头猎杀区（估算带）' : ''));
    /* ── 危险顶：任一核心触发；资金费分拥挤/危险两档 ── */
    var fundCrowd = { large: 0.10, thin: 0.20, micro: 0.30, unknown: 0.20 }[tier.key];
    var fundDanger = { large: 0.20, thin: 0.40, micro: 0.60, unknown: 0.40 }[tier.key];
    var fundHit = null, fundCrowded = false;
    if (funding8h != null) { fundHit = funding8h >= fundDanger; fundCrowded = funding8h >= fundCrowd;
      add('危险顶', '资金费极端', fundHit, 40, '资金费 ' + funding8h.toFixed(4) + '%/8h等值（' + tier.label +
        '：≥' + fundCrowd.toFixed(2) + '%拥挤、≥' + fundDanger.toFixed(2) + '%危险' +
        (fundHit ? '，已达危险' : fundCrowded ? '，已拥挤未达危险' : '') + (micro ? '，推测' : '') + '）');
    } else add('危险顶', '资金费极端', null, 40, '未知：' + (reasons.funding || '资金费率拿不到'));
    var cumNeed = micro ? 300 : 100, cumHit = null;
    if (cum != null) { cumHit = cum >= cumNeed;
      add('危险顶', '累计涨幅透支', cumHit, 25, '累计涨幅约 ' + fmtPct(cum) + '（阈值≥' + cumNeed + '%' + (micro ? '，极薄推测' : '') + '）');
    } else add('危险顶', '累计涨幅透支', null, 25, '未知：历史涨幅拿不到');
    var ddNeed = micro ? 35 : 20, ddHit = null;
    if (drawdown != null && cum != null && cum >= 50) { ddHit = drawdown <= -ddNeed;
      add('危险顶', '峰值回撤', ddHit, 20, '自72h峰值回撤 ' + fmtPct(drawdown) + '（阈值-' + ddNeed + '%' + (micro ? '，极薄推测' : '') + '；回撤中禁止新开追多）');
    } else add('危险顶', '峰值回撤', null, 20, '未知：' + (cum != null && cum < 50 ? '累计涨幅未达50%，回撤口径不适用' : 'K线不足'));
    var collapseHit = null;
    if (oiDrop) { collapseHit = oiDrop.dropPct <= -25 && (chg1h == null || chg1h < 0);
      add('危险顶', '持仓塌陷', collapseHit, 15, '持仓币数自峰值 ' + fmtPct(oiDrop.dropPct) + '（阈值-25%且价格同步回落，挤空逻辑结束）');
    } else add('危险顶', '持仓塌陷', null, 15, '未知：' + (reasons.oi || '持仓历史样本不足8点'));
    var tailHit = null;
    if (chg1h != null) { tailHit = (chg1h >= 50 && cum != null && cum >= 50) || (chg1h >= 30 && chg24 != null && chg24 > 50);
      add('危险顶', '末段单小时加速', tailHit, 15, '单小时 ' + fmtPct(chg1h) + '、24h ' + fmtPct(chg24) + '（已大涨后单小时≥50%历史事后中位-29.7%）');
    } else add('危险顶', '末段单小时加速', null, 15, '未知：1h涨幅拿不到');
    if (wick) add('危险顶', '长上影(参考)', wick.ratio >= 0.4 && wick.rangePct >= 3, 0,
      '近4根最大上影占比 ' + Math.round(wick.ratio * 100) + '%、振幅 ' + wick.rangePct.toFixed(1) + '%（参考项，不单独触发）');
    if (extremes) add('危险顶', '持仓美元新高币数新低(参考)', extremes.usdNewHigh && extremes.coinsNewLow, 0,
      '持仓美元' + (extremes.usdNewHigh ? '新高' : '未新高') + '、币数' + (extremes.coinsNewLow ? '新低' : '未新低') + '（参考项）');

    var stages = {}, unknowns = [];
    STAGES.forEach(function (s) {
      var hits = items[s].filter(function (x) { return x.hit === true && x.maxPts > 0; }).length;
      var score = Math.min(100, items[s].reduce(function (a, x) { return a + x.pts; }, 0));
      stages[s] = { score: score, hits: hits, items: items[s] };
      items[s].forEach(function (x) { if (x.hit === null) unknowns.push(s + '·' + x.name + ' ' + x.text); });
    });
    /* 阶段判定（状态机，靠后优先）：危险顶任一核心 / 挤空核心+语境 / 堆空两条+语境 / 启动确认或预警 */
    var stage = null, level = '';
    var dangerCore = fundHit || cumHit || ddHit || collapseHit || tailHit;
    if (dangerCore && (context || fundHit)) { stage = '危险顶'; level = fundHit && !context ? '资金费直达' : '危险'; }
    else if (context && (lsBreak || oi13 || liqAccel) && (chg1h == null || chg1h >= -2 || liqAccel)) {
      stage = '挤空'; level = liqClimax ? '爆仓高潮(实验性)' : '进行中';
    } else if (context && lsStack && oiStack) { stage = '堆空'; level = '燃料积累'; }
    else if (confirm) { stage = '启动'; level = strong ? '强启动' : '确认'; }
    else if (warn) { stage = '启动'; level = '预警观察'; }
    else if (fundCrowded && context) { stage = '危险顶'; level = '拥挤观察'; }
    var score = stage ? stages[stage].score : Math.max.apply(null, STAGES.map(function (s) { return stages[s].score; }));
    return { symbol: inp.symbol || '', stage: stage, level: level, tier: tier, score: score,
      stages: stages, evidence: stage ? items[stage].map(function (x) { return x.text; }) : [],
      unknowns: unknowns,
      metrics: { price: price, tier: tier.key, chg15Pct: chg15 == null ? null : +chg15.toFixed(2),
        volRatio15: vr15 ? +vr15.ratio.toFixed(2) : null,
        chg1hPct: chg1h == null ? null : +chg1h.toFixed(2),
        volRatio1h: vr1h ? +vr1h.ratio.toFixed(2) : null,
        spikeRatio: spike ? +spike.ratio.toFixed(2) : null,
        change24hPct: chg24 == null ? null : +chg24.toFixed(2),
        cumPct: cum == null ? null : +cum.toFixed(2),
        drawdownPct: drawdown == null ? null : +drawdown.toFixed(2),
        volume24hUsd: vol24, oiUsd: oiUsd,
        oiCoinsPct: oiWin && oiWin.oiCoinsPct != null ? +oiWin.oiCoinsPct.toFixed(2) : null,
        lsRatio: ls == null ? null : +ls.toFixed(3), shortAccountPct: shortPct,
        fundingPct8h: funding8h, thin: vol24 != null ? vol24 < 10000000 : null },
      hunt: inp.hunt || null, at: inp.now || Date.now() };
  }

  /* ── 全市场候选预筛（只用行情快照，深度扫描再拉K线/OI，防限流） ── */
  function candidateScore(t) {
    if (!t || t.price == null) return -1;
    var chg = num(t.change) || 0, vol = num(t.volume) || 0;
    var f8 = Math.abs(num(t.fundingPct8h) || 0);
    var oiRatio = vol > 0 && num(t.oiUsd) ? num(t.oiUsd) / vol : 0;
    var s = 0;
    if (chg >= 20) s += 50; else if (chg >= 10) s += 35; else if (chg >= 5) s += 20; else if (chg >= 3) s += 8;
    if (f8 >= 0.6) s += 30; else if (f8 >= 0.2) s += 18; else if (f8 >= 0.1) s += 10;
    if (oiRatio >= 1) s += 12; else if (oiRatio >= 0.5) s += 6;
    if (vol > 0 && vol < 10000000 && chg >= 5) s += 12; /* 薄盘大涨优先 */
    return s;
  }
  function pickCandidates(tickers, limit) {
    limit = limit || 40;
    var rows = (tickers || []).filter(function (t) { return t && t.symbol && t.price != null; });
    var picked = {}, out = [];
    function take(list, n) {
      list.slice(0, n).forEach(function (t) {
        if (!picked[t.symbol] && out.length < limit) { picked[t.symbol] = 1; out.push(t); }
      });
    }
    take(rows.slice().sort(function (a, b) { return candidateScore(b) - candidateScore(a); })
      .filter(function (t) { return candidateScore(t) >= 18; }), limit);
    take(rows.slice().sort(function (a, b) { return (num(b.change) || 0) - (num(a.change) || 0); }), 15);
    take(rows.filter(function (t) { return Math.abs(num(t.fundingPct8h) || 0) >= 0.1; })
      .sort(function (a, b) { return Math.abs(num(b.fundingPct8h) || 0) - Math.abs(num(a.fundingPct8h) || 0); }), 10);
    return out;
  }

  /* ── 提醒设置（分级可关带震动） ── */
  function defaultConfig() {
    return { enabled: true, vibrate: true, sound: true, systemNotify: true,
      stages: { '启动': true, '堆空': true, '挤空': true, '危险顶': true },
      cooldownMin: 120 };
  }
  function mergeConfig(saved) {
    var c = defaultConfig();
    if (!saved || typeof saved !== 'object') return c;
    ['enabled', 'vibrate', 'sound', 'systemNotify'].forEach(function (k) {
      if (saved[k] != null) c[k] = !!saved[k];
    });
    if (saved.stages) STAGES.forEach(function (s) {
      if (saved.stages[s] != null) c.stages[s] = !!saved.stages[s];
    });
    if (num(saved.cooldownMin) != null) c.cooldownMin = Math.max(15, Math.min(1440, num(saved.cooldownMin)));
    return c;
  }
  var VIBRATE = { '启动': [180, 80, 180], '堆空': [80, 60, 80], '挤空': [300, 100, 300, 100, 300], '危险顶': [500, 120, 500] };
  function shouldAlert(cfg, stage, lastAt, now) {
    cfg = mergeConfig(cfg);
    if (!cfg.enabled || !stage || cfg.stages[stage] === false) return false;
    if (lastAt && now - lastAt < cfg.cooldownMin * 60000) return false;
    return true;
  }

  /* ── 不可变账本：只追加+哈希链，证据冻结，1h/4h/24h判定 ── */
  function hashStr(s) {
    var h1 = 0x811c9dc5, h2 = 5381;
    for (var i = 0; i < s.length; i++) {
      h1 = Math.imul(h1 ^ s.charCodeAt(i), 0x01000193) >>> 0;
      h2 = ((h2 * 33) ^ s.charCodeAt(i)) >>> 0;
    }
    return ('0000000' + h1.toString(16)).slice(-8) + ('0000000' + h2.toString(16)).slice(-8);
  }
  function entryHash(e) {
    return hashStr([e.prevHash || '', e.at, e.symbol, e.stage, e.score, e.price,
      (e.evidence || []).join('|')].join('#'));
  }
  function appendLedger(list, core) {
    var out = (list || []).slice();
    var dup = out.some(function (e) {
      return e.symbol === core.symbol && e.stage === core.stage && core.at - e.at < 4 * 3600e3 && core.at >= e.at;
    });
    if (dup) return { list: out, added: false, reason: '同币同阶段4小时内已入账，不重复记' };
    var e = { at: core.at, symbol: core.symbol, stage: core.stage, score: core.score,
      price: core.price, evidence: (core.evidence || []).slice(),
      unknowns: (core.unknowns || []).slice(0, 6),
      metrics: core.metrics || {}, h1: null, h4: null, h24: null,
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
  function directionReturn(stage, from, to) {
    var r = pct(to, from);
    if (r == null) return null;
    return +(stage === '危险顶' ? -r : r).toFixed(2); /* 危险顶判定=之后跌了才算提醒对 */
  }
  function judgeLedger(list, priceOf, now) {
    var changed = 0;
    var out = (list || []).map(function (e) {
      var c = Object.assign({}, e);
      var px = priceOf ? num(priceOf(e.symbol)) : null;
      if (px != null && e.price) {
        [['h1', 3600e3], ['h4', 4 * 3600e3], ['h24', 24 * 3600e3]].forEach(function (w) {
          if (c[w[0]] == null && now - e.at >= w[1]) {
            c[w[0]] = directionReturn(e.stage, e.price, px); changed++;
          }
        });
      }
      return c;
    });
    return { list: out, changed: changed };
  }
  function scorecard(list) {
    function stat(rows, key) {
      var done = rows.filter(function (e) { return e[key] != null; });
      var wins = done.filter(function (e) { return e[key] > 0; }).length;
      var avg = done.length ? done.reduce(function (a, e) { return a + e[key]; }, 0) / done.length : null;
      return { n: done.length, wins: wins,
        winRate: done.length >= 20 ? Math.round(wins / done.length * 1000) / 10 : null,
        avgRet: avg == null ? null : +avg.toFixed(2),
        insufficient: done.length < 20, need: Math.max(0, 20 - done.length) };
    }
    var byStage = {};
    STAGES.forEach(function (s) {
      var rows = (list || []).filter(function (e) { return e.stage === s; });
      byStage[s] = { total: rows.length, h1: stat(rows, 'h1'), h4: stat(rows, 'h4'), h24: stat(rows, 'h24') };
    });
    return { total: (list || []).length, byStage: byStage,
      h1: stat(list || [], 'h1'), h4: stat(list || [], 'h4'), h24: stat(list || [], 'h24'),
      note: '样本<20只报已判定笔数与平均方向收益，不报胜率；危险顶以之后下跌为判定对。' };
  }

  var api = { VERSION: VERSION, STAGES: STAGES, STAGE_ICON: STAGE_ICON, STAGE_DESC: STAGE_DESC,
    classify: classify, candidateScore: candidateScore, pickCandidates: pickCandidates,
    defaultConfig: defaultConfig, mergeConfig: mergeConfig, shouldAlert: shouldAlert,
    VIBRATE: VIBRATE, appendLedger: appendLedger, RESEARCH: RESEARCH, tierOf: tierOf, judgeLedger: judgeLedger,
    scorecard: scorecard, verifyChain: verifyChain, _volSpike1m: volSpike1m,
    _oiWindow: oiWindow, _roundBreak: roundBreak };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  g.CRLaunch = api;
})(typeof window !== 'undefined' ? window : globalThis);
