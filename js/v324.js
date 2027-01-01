/* v3.24 核心逻辑（纯函数，Node 可 require 单测，浏览器挂 window.CRV324，无 DOM 依赖）
   1 数据可信度条 2 信号成绩单 3 全市场费率/OI/爆仓表 4 聪明钱证据卡
   5 代币安全分 6 叙事热度 7 K线回放状态机 8 首页三块（机会/自选异动/风险）
   铁律：无数据一律标「未知/样本不足」并返回 null，绝不编造数字补位。 */
(function (root) {
  'use strict';

  /* ---------- 通用 ---------- */
  function num(x) {
    if (x === null || x === undefined || x === '' || typeof x === 'boolean') return null;
    var n = parseFloat(x); return isFinite(n) ? n : null;
  }
  function firstNum(obj, keys) {
    for (var i = 0; i < keys.length; i++) { var v = num(obj && obj[keys[i]]); if (v !== null) return v; }
    return null;
  }
  function arr(x) { return Array.isArray(x) ? x : []; }
  function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)); }
  function r2(x) { return x === null || x === undefined ? null : Math.round(x * 100) / 100; }
  function sym(x) { return String(x || '').toUpperCase().replace(/USDT$|USD$|PERP$/i, ''); }
  function median(xs) {
    if (!xs.length) return null;
    var s = xs.slice().sort(function (a, b) { return a - b; }), m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  function tsOf(o) { // 秒/毫秒时间戳统一成毫秒；无则 null
    var t = firstNum(o, ['updatedAt', 'ts', 'time', 'timestamp', 'closedAt', 'lastActiveAt', 'publishedAt']);
    if (t === null || t <= 0) return null;
    return t < 1e12 ? t * 1000 : t;
  }
  function fmtUsd(v) {
    if (v === null) return '未知';
    var a = Math.abs(v);
    if (a >= 1e8) return '$' + (v / 1e8).toFixed(2) + '亿';
    if (a >= 1e4) return '$' + (v / 1e4).toFixed(1) + '万';
    return '$' + Math.round(v);
  }

  /* ---------- 1) 数据可信度条 ----------
     input: {source|sources:[], updatedAt|ts|time, sampleSize|sample|count,
             latencyMs|latency, degraded:bool|'partial'|'cache'|'fallback', now}
     opts:  {staleMs} 新鲜度满分窗口（默认 90s 内满分，10min 归零） */
  var SOURCE_SCORE = [
    [/binance|okx|bybit|coinbase|kraken|hyperliquid|交易所公告/i, 92],
    [/链上|onchain|etherscan|solscan/i, 90],
    [/coingecko|coinmarketcap|dexscreener|geckoterminal/i, 82],
    [/coindesk|cointelegraph|公开快讯|新闻/i, 72],
    [/公开社媒|twitter|telegram|social/i, 40],
    [/缓存|cache|模拟|mock|demo/i, 30]
  ];
  function sourceScore(source) {
    if (!source) return null;
    for (var i = 0; i < SOURCE_SCORE.length; i++) if (SOURCE_SCORE[i][0].test(source)) return SOURCE_SCORE[i][1];
    return 55; // 有来源但未评级：中性分，detail 里明说
  }
  function credibilityBar(input, opts) {
    var o = input || {}, op = opts || {}, now = num(o.now) || num(op.now) || Date.now();
    var sources = arr(o.sources).filter(Boolean);
    if (o.source) sources.unshift(String(o.source));
    var ts = tsOf(o), ageMs = ts === null ? null : Math.max(0, now - ts);
    var sample = firstNum(o, ['sampleSize', 'sample', 'count', 'n']);
    var latency = firstNum(o, ['latencyMs', 'latency']);
    var staleMs = num(op.staleMs) || 600000;
    var degraded = o.degraded === true ? 'partial' : (typeof o.degraded === 'string' && o.degraded ? o.degraded : null);

    var seg = [];
    var sScore = sources.length ? Math.max.apply(null, sources.map(sourceScore)) : null;
    if (sources.length > 1) sScore = clamp(sScore + Math.min(6, (sources.length - 1) * 3), 0, 100); // 多源互证加分
    seg.push({ key: 'source', label: '来源', weight: 30, score: sScore,
      detail: sources.length ? sources.join(' + ') + (sScore === 55 ? '（未评级：不在已评级来源名单，按中性55分算）' : '（官方接口，已评级）') : '来源未知' });
    var fScore = ageMs === null ? null
      : ageMs <= 90000 ? 100 : clamp(Math.round(100 * (1 - (ageMs - 90000) / Math.max(1, staleMs - 90000))), 0, 100);
    seg.push({ key: 'freshness', label: '新鲜度', weight: 30, score: fScore,
      detail: ageMs === null ? '更新时间未知' : ageMs < 15000 ? '实时' : ageMs < 90000
        ? Math.round(ageMs / 1000) + '秒前更新' : Math.round(ageMs / 60000) + '分钟前更新' });
    var nScore = sample === null ? null : sample >= 100 ? 100 : sample >= 30 ? 82 : sample >= 10 ? 62 : sample >= 3 ? 42 : sample > 0 ? 22 : 0;
    seg.push({ key: 'sample', label: '样本', weight: 20, score: nScore,
      detail: sample === null ? '样本量未知' : '样本 ' + sample + (o.sampleLabel || '') + (sample < 10 ? '（偏少）' : '') });
    var lScore = latency === null ? null : latency <= 300 ? 100 : latency <= 1000 ? 82 : latency <= 3000 ? 60 : latency <= 10000 ? 35 : 15;
    seg.push({ key: 'latency', label: '延迟', weight: 20, score: lScore,
      detail: latency === null ? '延迟未知' : Math.round(latency) + 'ms' });

    var known = seg.filter(function (s) { return s.score !== null; });
    var missing = seg.filter(function (s) { return s.score === null; }).map(function (s) { return s.label; });
    if (!known.length) return { score: null, level: 'unknown', label: '可信度未知（无来源/时间/样本/延迟数据）',
      segments: seg, missing: missing, degraded: degraded, ageMs: ageMs, sampleSize: sample, latencyMs: latency, sources: sources };
    var wSum = known.reduce(function (a, s) { return a + s.weight; }, 0);
    var score = known.reduce(function (a, s) { return a + s.score * s.weight; }, 0) / wSum;
    // 缺项本身降低可信：每缺一项扣 5（已按已知项归一，避免缺项反而满分）
    score -= missing.length * 5;
    if (degraded) score -= degraded === 'cache' || degraded === 'fallback' ? 22 : 14;
    score = clamp(Math.round(score), 0, 100);
    if (degraded) score = Math.min(score, 69); // 降级数据不许标「高可信」
    var level = score >= 80 ? 'high' : score >= 60 ? 'medium' : score >= 40 ? 'low' : 'poor';
    var levelLabel = { high: '高可信', medium: '中等可信', low: '低可信', poor: '不可靠' }[level];
    var degLabel = degraded === 'cache' ? '缓存数据' : degraded === 'fallback' ? '备用源降级' : degraded ? '部分降级' : null;
    return { score: score, level: level, degraded: degraded, degradedLabel: degLabel,
      label: levelLabel + ' ' + score + (degLabel ? ' · ' + degLabel : '') + (missing.length ? ' · 缺' + missing.join('/') : ''),
      segments: seg, missing: missing, ageMs: ageMs, sampleSize: sample, latencyMs: latency, sources: sources };
  }

  /* ---------- 2) 信号成绩单聚合 ----------
     trades: [{pnl|pnlPct|returnPct, status:'win|loss|open|invalidated|expired|失效|…',
               direction|side:'long|short|做多|做空', symbol, closedAt}]
     胜率只算已平仓胜/负；失效单列不进胜率分母；无亏损样本时盈亏比=null 不写无穷大。 */
  function tradeState(t) {
    var s = String((t && (t.status || t.outcome || t.state)) || '').toLowerCase();
    var pnl0 = firstNum(t, ['pnl', 'pnlPct', 'returnPct', 'profit']);
    if (/invalid|失效|作废/.test(s)) return pnl0 === null ? 'invalidated' : pnl0 > 0 ? 'win' : pnl0 < 0 ? 'loss' : 'breakeven';
    if (/expir|超时|过期/.test(s)) return 'expired';
    if (/open|pending|holding|持仓|未平|进行/.test(s)) return 'open';
    if (/win|profit|盈利|胜/.test(s)) return 'win';
    if (/(^|[^a-z])loss([^a-z]|$)|(^|[^a-z])lose([^a-z]|$)|亏损/.test(s)) return 'loss';
    var pnl = firstNum(t, ['pnl', 'pnlPct', 'returnPct', 'profit']);
    if (pnl === null) return 'unknown';
    return pnl > 0 ? 'win' : pnl < 0 ? 'loss' : 'breakeven';
  }
  function dirOf(t) {
    var d = String((t && (t.direction || t.side)) || '').toLowerCase().trim();
    if (d === '多' || /long|buy|做多|买入|买进/.test(d)) return 'long';
    if (d === '空' || /short|sell|做空|卖出|卖掉/.test(d)) return 'short';
    return 'unknown';
  }
  function aggregateGroup(list) {
    var wins = 0, losses = 0, gp = 0, gl = 0, pnlSum = 0, pnlN = 0;
    list.forEach(function (t) {
      var st = tradeState(t), pnl = firstNum(t, ['pnl', 'pnlPct', 'returnPct', 'profit']);
      if (st === 'win') wins++; else if (st === 'loss') losses++;
      if ((st === 'win' || st === 'loss' || st === 'breakeven') && pnl !== null) {
        pnlSum += pnl; pnlN++; if (pnl > 0) gp += pnl; else gl += -pnl;
      }
    });
    var decided = wins + losses;
    return { total: list.length, wins: wins, losses: losses, decided: decided,
      winRate: decided ? r2(wins / decided * 100) : null,
      profitFactor: gl > 0 ? r2(gp / gl) : null,
      avgWin: wins && gp ? r2(gp / wins) : null,
      avgLoss: losses && gl ? r2(-gl / losses) : null,
      expectancy: pnlN ? r2(pnlSum / pnlN) : null, totalPnl: pnlN ? r2(pnlSum) : null };
  }
  function signalScorecard(trades, opts) {
    var list = arr(trades), op = opts || {};
    var counts = { win: 0, loss: 0, breakeven: 0, open: 0, invalidated: 0, expired: 0, unknown: 0 };
    list.forEach(function (t) { counts[tradeState(t)]++; });
    var base = aggregateGroup(list);
    var resolved = counts.win + counts.loss + counts.breakeven + counts.invalidated + counts.expired;
    // 最大回撤：按输入顺序（调用方应按平仓时间排序）累计 pnl 曲线
    var cum = 0, peak = 0, maxDD = 0, hasPnl = false;
    list.forEach(function (t) {
      var st = tradeState(t), pnl = firstNum(t, ['pnl', 'pnlPct', 'returnPct', 'profit']);
      if ((st === 'win' || st === 'loss' || st === 'breakeven') && pnl !== null) {
        hasPnl = true; cum += pnl; if (cum > peak) peak = cum; if (peak - cum > maxDD) maxDD = peak - cum;
      }
    });
    var byDirection = {}, bySymbol = {};
    ['long', 'short'].forEach(function (d) {
      var g = list.filter(function (t) { return dirOf(t) === d; });
      if (g.length) byDirection[d] = aggregateGroup(g);
    });
    list.forEach(function (t) { var s = sym(t && t.symbol); if (s) (bySymbol[s] = bySymbol[s] || []).push(t); });
    Object.keys(bySymbol).forEach(function (s) { bySymbol[s] = aggregateGroup(bySymbol[s]); });
    var minSample = num(op.minSample) || 20;
    var sampleEnough = base.decided >= minSample;
    return { total: list.length, closed: counts.win + counts.loss + counts.breakeven,
      wins: counts.win, losses: counts.loss, breakeven: counts.breakeven, open: counts.open,
      invalidated: counts.invalidated, expired: counts.expired, unknown: counts.unknown,
      winRate: base.winRate, profitFactor: base.profitFactor,
      profitFactorLabel: base.profitFactor !== null ? String(base.profitFactor)
        : counts.loss === 0 && counts.win > 0 ? '无亏损样本，暂不计算' : '未知',
      avgWin: base.avgWin, avgLoss: base.avgLoss, expectancy: base.expectancy, totalPnl: base.totalPnl,
      maxDrawdown: hasPnl ? r2(maxDD) : null,
      invalidationRate: resolved ? r2(counts.invalidated / resolved * 100) : null,
      byDirection: byDirection, bySymbol: bySymbol,
      sampleEnough: sampleEnough,
      label: !list.length ? '暂无信号记录'
        : base.winRate === null ? '尚无已平仓胜负样本（共 ' + list.length + ' 笔，失效 ' + counts.invalidated + ' 笔）'
        : '胜率 ' + base.winRate + '%（' + counts.win + '胜/' + counts.loss + '负）' +
          (sampleEnough ? '' : ' · 样本不足 ' + minSample + ' 笔，仅供参考') +
          (counts.invalidated ? ' · 失效 ' + counts.invalidated + ' 笔' : '') };
  }

  /* ---------- 3) 全市场费率 / OI / 爆仓表 ----------
     rows: [{symbol, price, change24h|change, volume24h|volume,
             fundingRate（8h小数，如 0.0001）|funding（每小时小数，全站口径）|
             fundingRatePct（%/8h百分数）,
             openInterestUsd|oiUsd|openInterest（按美元计）, oiChangePct|oiChange24h,
             liquidation24hUsd|liquidationUsd, longLiquidationUsd, shortLiquidationUsd}]
     opts: {sortBy:'fundingAbs|funding|oi|oiChange|liquidation|volume|changeAbs|crowding',
            dir:'desc|asc', limit, minVolumeUsd}
     缺失字段保持 null 且排序永远沉底，不用 0 冒充。 */
  function normalizeMarketRow(r) {
    r = r || {};
    var fundingPct = firstNum(r, ['fundingRatePct', 'fundingPct']);
    if (fundingPct === null) {
      /* v3.59 口径分开：fundingRate=8h 小数（Binance/Bybit，×100 得 %/8h）；
         funding=每小时小数（Hyperliquid 全站口径，×800 得 %/8h）。
         旧版 funding-only 兜底把 funding 当 8h 小数，小 8 倍。 */
      var fr8 = firstNum(r, ['fundingRate']);
      if (fr8 !== null) fundingPct = fr8 * 100;
      else { var frH = firstNum(r, ['funding']); if (frH !== null) fundingPct = frH * 800; }
    }
    var longLiq = firstNum(r, ['longLiquidationUsd', 'longLiquidation', 'liqLongUsd']);
    var shortLiq = firstNum(r, ['shortLiquidationUsd', 'shortLiquidation', 'liqShortUsd']);
    var liq = firstNum(r, ['liquidation24hUsd', 'liquidationUsd', 'liquidation24h', 'liquidation']);
    if (liq === null && (longLiq !== null || shortLiq !== null)) liq = (longLiq || 0) + (shortLiq || 0);
    var oiChange = firstNum(r, ['oiChangePct', 'oiChange24h', 'openInterestChangePct']);
    // 拥挤度：费率极端 + OI 快速增长 = 杠杆拥挤（任一缺失则不算，标 null）
    var crowding = (fundingPct === null || oiChange === null) ? null
      : clamp(Math.round(Math.abs(fundingPct) / 0.1 * 60 + Math.max(0, oiChange) / 20 * 40), 0, 100);
    return { symbol: sym(r.symbol), price: firstNum(r, ['price', 'lastPrice']),
      change24h: firstNum(r, ['change24h', 'change', 'priceChangePercent']),
      volume24h: firstNum(r, ['volume24h', 'volume', 'quoteVolume']),
      fundingRatePct: fundingPct === null ? null : r2(fundingPct * 100) / 100,
      openInterestUsd: firstNum(r, ['openInterestUsd', 'oiUsd', 'openInterest']),
      oiChangePct: oiChange, liquidationUsd: liq,
      longLiquidationUsd: longLiq, shortLiquidationUsd: shortLiq,
      liqLongSharePct: liq && longLiq !== null ? r2(longLiq / liq * 100) : null,
      crowdingScore: crowding,
      fundingLabel: fundingPct === null ? '费率未知'
        : Math.abs(fundingPct) >= 0.1 ? (fundingPct > 0 ? '多头极度拥挤' : '空头极度拥挤')
        : Math.abs(fundingPct) >= 0.03 ? (fundingPct > 0 ? '多头偏拥挤' : '空头偏拥挤') : '费率正常' };
  }
  var MARKET_SORT = {
    fundingAbs: function (r) { return r.fundingRatePct === null ? null : Math.abs(r.fundingRatePct); },
    funding: function (r) { return r.fundingRatePct; },
    oi: function (r) { return r.openInterestUsd; },
    oiChange: function (r) { return r.oiChangePct; },
    liquidation: function (r) { return r.liquidationUsd; },
    volume: function (r) { return r.volume24h; },
    changeAbs: function (r) { return r.change24h === null ? null : Math.abs(r.change24h); },
    crowding: function (r) { return r.crowdingScore; }
  };
  function marketTable(rows, opts) {
    var op = opts || {}, sortBy = MARKET_SORT[op.sortBy] ? op.sortBy : 'liquidation';
    var dir = op.dir === 'asc' ? 1 : -1, minVol = num(op.minVolumeUsd);
    var seen = {}, norm = [];
    arr(rows).forEach(function (r) {
      var n = normalizeMarketRow(r);
      if (!n.symbol || seen[n.symbol]) return;
      if (minVol !== null && (n.volume24h === null || n.volume24h < minVol)) return;
      seen[n.symbol] = 1; norm.push(n);
    });
    var key = MARKET_SORT[sortBy];
    var sorted = norm.slice().sort(function (a, b) {
      var ka = key(a), kb = key(b);
      if (ka === null && kb === null) return (b.volume24h || 0) - (a.volume24h || 0);
      if (ka === null) return 1; if (kb === null) return -1; // null 永远沉底
      return (ka - kb) * dir;
    });
    function coverage(field) {
      var knownN = norm.filter(function (r) { return r[field] !== null; }).length;
      return { known: knownN, total: norm.length, pct: norm.length ? r2(knownN / norm.length * 100) : null };
    }
    function sumKnown(field) {
      var xs = norm.map(function (r) { return r[field]; }).filter(function (v) { return v !== null; });
      return xs.length ? xs.reduce(function (a, b) { return a + b; }, 0) : null;
    }
    var fundings = norm.map(function (r) { return r.fundingRatePct; }).filter(function (v) { return v !== null; });
    var summary = { count: norm.length,
      medianFundingPct: fundings.length ? r2(median(fundings) * 100) / 100 : null,
      positiveFunding: fundings.filter(function (v) { return v > 0; }).length,
      negativeFunding: fundings.filter(function (v) { return v < 0; }).length,
      totalOpenInterestUsd: sumKnown('openInterestUsd'),
      totalLiquidationUsd: sumKnown('liquidationUsd'),
      coverage: { funding: coverage('fundingRatePct'), oi: coverage('openInterestUsd'),
        oiChange: coverage('oiChangePct'), liquidation: coverage('liquidationUsd') },
      topCrowded: norm.filter(function (r) { return r.crowdingScore !== null; })
        .sort(function (a, b) { return b.crowdingScore - a.crowdingScore; }).slice(0, 5)
        .map(function (r) { return r.symbol; }) };
    summary.label = '全市场 ' + summary.count + ' 个合约 · 费率中位数 ' +
      (summary.medianFundingPct === null ? '未知' : summary.medianFundingPct + '%') +
      ' · 24h爆仓 ' + (summary.totalLiquidationUsd === null ? '未知' : fmtUsd(summary.totalLiquidationUsd)) +
      '（覆盖 ' + summary.coverage.liquidation.known + '/' + summary.count + '）';
    return { rows: num(op.limit) ? sorted.slice(0, num(op.limit)) : sorted, summary: summary, sortBy: sortBy };
  }

  /* ---------- 4) 聪明钱证据卡 ----------
     input: {symbol, wallets:[{address,label,side|action:'buy|sell|long|short|买入|卖出',
              amountUsd|amount, winRate, pnlUsd, lastActiveAt}], source, updatedAt, now}
            或直接传 wallets 数组。
     结论只由实际样本推出；钱包 <3 个标样本不足，不下强结论。 */
  function smartMoneyEvidence(input, opts) {
    var o = Array.isArray(input) ? { wallets: input } : (input || {}), op = opts || {};
    var wallets = arr(o.wallets), now = num(o.now) || num(op.now) || Date.now();
    var buyers = [], sellers = [], unknownSide = 0, amountKnown = 0;
    wallets.forEach(function (w) {
      var d = dirOf({ direction: w && (w.side || w.action || w.direction) });
      var amt = firstNum(w, ['amountUsd', 'amount', 'valueUsd']);
      if (amt !== null) amountKnown++;
      var rec = { address: (w && w.address) || null, label: (w && w.label) || null,
        amountUsd: amt, winRate: firstNum(w, ['winRate']), pnlUsd: firstNum(w, ['pnlUsd', 'pnl']),
        lastActiveAt: tsOf(w || {}) };
      if (d === 'long') buyers.push(rec); else if (d === 'short') sellers.push(rec); else unknownSide++;
    });
    function sumAmt(list) {
      var xs = list.map(function (w) { return w.amountUsd; }).filter(function (v) { return v !== null; });
      return xs.length ? xs.reduce(function (a, b) { return a + b; }, 0) : null;
    }
    var buyUsd = sumAmt(buyers), sellUsd = sumAmt(sellers);
    var decided = buyers.length + sellers.length;
    var score = null; // -100..100，金额加权优先，金额全缺时退回人数比并在证据里明说
    if (buyUsd !== null || sellUsd !== null) {
      var tot = (buyUsd || 0) + (sellUsd || 0);
      if (tot > 0) score = Math.round(((buyUsd || 0) - (sellUsd || 0)) / tot * 100);
    } else if (decided) score = Math.round((buyers.length - sellers.length) / decided * 100);
    var sampleEnough = decided >= 3;
    var direction = score === null ? null : score >= 20 ? 'long' : score <= -20 ? 'short' : 'mixed';
    var verdict = !decided ? '暂无聪明钱样本'
      : !sampleEnough ? '样本不足（仅 ' + decided + ' 个钱包），不下结论'
      : direction === 'long' ? '聪明钱偏多' : direction === 'short' ? '聪明钱偏空' : '聪明钱分歧';
    var evidence = [], counter = [], missing = [];
    if (decided) evidence.push(buyers.length + ' 个钱包买入 / ' + sellers.length + ' 个卖出');
    if (buyUsd !== null || sellUsd !== null)
      evidence.push('买入 ' + fmtUsd(buyUsd) + ' · 卖出 ' + fmtUsd(sellUsd) +
        ' · 净额 ' + fmtUsd((buyUsd || 0) - (sellUsd || 0)));
    else if (decided) { evidence.push('金额数据缺失，方向按钱包人数估算'); missing.push('金额'); }
    var top = buyers.concat(sellers).filter(function (w) { return w.amountUsd !== null; })
      .sort(function (a, b) { return b.amountUsd - a.amountUsd; })[0];
    if (top) evidence.push('最大单笔 ' + fmtUsd(top.amountUsd) + (top.label ? '（' + top.label + '）' : ''));
    var wr = wallets.map(function (w) { return firstNum(w, ['winRate']); }).filter(function (v) { return v !== null; });
    if (wr.length) evidence.push('样本钱包历史胜率中位数 ' + r2(median(wr)) + '%（' + wr.length + ' 个有数据）');
    else missing.push('钱包胜率');
    if (direction === 'long' && sellers.length) counter.push('仍有 ' + sellers.length + ' 个钱包在卖出');
    if (direction === 'short' && buyers.length) counter.push('仍有 ' + buyers.length + ' 个钱包在买入');
    if (unknownSide) missing.push(unknownSide + ' 个钱包方向未知');
    var cred = credibilityBar({ source: o.source, sources: o.sources, updatedAt: o.updatedAt || o.ts,
      sampleSize: decided || null, latencyMs: o.latencyMs, degraded: o.degraded, now: now });
    return { symbol: sym(o.symbol) || null, verdict: verdict, direction: sampleEnough ? direction : null,
      score: score, sampleEnough: sampleEnough,
      confidence: !sampleEnough ? 'low' : cred.score !== null && cred.score >= 70 && Math.abs(score || 0) >= 40 ? 'high' : 'medium',
      stats: { wallets: wallets.length, buyers: buyers.length, sellers: sellers.length,
        unknownSide: unknownSide, buyUsd: buyUsd, sellUsd: sellUsd,
        netUsd: (buyUsd === null && sellUsd === null) ? null : (buyUsd || 0) - (sellUsd || 0),
        amountCoverage: wallets.length ? r2(amountKnown / wallets.length * 100) : null },
      evidence: evidence, counterEvidence: counter, missing: missing, credibility: cred };
  }

  /* ---------- 5) 代币安全分 ----------
     input 字段（缺哪个哪个标未知，绝不默认安全）：
       isHoneypot/honeypot:bool, buyTaxPct/sellTaxPct（百分数）或 buyTax/sellTax（<=1 按小数）,
       canMint/mintable:bool, canFreeze/freezable/blacklist:bool,
       lpLockedPct, lpBurnedPct, topHolderPct, top10HolderPct,
       ownerRenounced:bool, contractVerified:bool, liquidityUsd
     分数只按已知项加权；覆盖率 <40% 时 score=null、等级「未知」。 */
  function boolOf(o, keys) {
    for (var i = 0; i < keys.length; i++) if (typeof (o && o[keys[i]]) === 'boolean') return o[keys[i]];
    return null;
  }
  function taxPct(o, pctKey, fracKey) {
    var p = num(o && o[pctKey]); if (p !== null) return p;
    var f = num(o && o[fracKey]); if (f === null) return null;
    return f <= 1 ? f * 100 : f;
  }
  function tokenSafety(input) {
    var o = input || {}, checks = [];
    function add(key, label, weight, status, score, detail) {
      checks.push({ key: key, label: label, weight: weight, status: status, score: score, detail: detail });
    }
    var honey = boolOf(o, ['isHoneypot', 'honeypot']);
    add('honeypot', '蜜罐检测', 25, honey === null ? 'unknown' : honey ? 'fail' : 'pass',
      honey === null ? null : honey ? 0 : 100,
      honey === null ? '未知（未检测）' : honey ? '疑似蜜罐：可能买得进卖不出' : '未检出蜜罐');
    var buyTax = taxPct(o, 'buyTaxPct', 'buyTax'), sellTax = taxPct(o, 'sellTaxPct', 'sellTax');
    var maxTax = (buyTax === null && sellTax === null) ? null : Math.max(buyTax || 0, sellTax || 0);
    add('tax', '买卖税', 15, maxTax === null ? 'unknown' : maxTax <= 5 ? 'pass' : maxTax <= 10 ? 'warn' : 'fail',
      maxTax === null ? null : clamp(Math.round(100 - maxTax * 6), 0, 100),
      maxTax === null ? '未知' : '买税 ' + (buyTax === null ? '未知' : r2(buyTax) + '%') +
        ' / 卖税 ' + (sellTax === null ? '未知' : r2(sellTax) + '%'));
    var mint = boolOf(o, ['canMint', 'mintable', 'isMintable']);
    add('mint', '增发权限', 15, mint === null ? 'unknown' : mint ? 'warn' : 'pass',
      mint === null ? null : mint ? 25 : 100, mint === null ? '未知' : mint ? '合约可增发，有稀释风险' : '不可增发');
    var freeze = boolOf(o, ['canFreeze', 'freezable', 'hasBlacklist', 'blacklist']);
    add('freeze', '冻结/黑名单', 15, freeze === null ? 'unknown' : freeze ? 'fail' : 'pass',
      freeze === null ? null : freeze ? 10 : 100, freeze === null ? '未知' : freeze ? '可冻结地址/拉黑，慎入' : '无冻结权限');
    var lpLocked = firstNum(o, ['lpLockedPct']), lpBurned = firstNum(o, ['lpBurnedPct']);
    var lpSafe = (lpLocked === null && lpBurned === null) ? null : clamp((lpLocked || 0) + (lpBurned || 0), 0, 100);
    add('lp', 'LP 锁定/销毁', 15, lpSafe === null ? 'unknown' : lpSafe >= 80 ? 'pass' : lpSafe >= 50 ? 'warn' : 'fail',
      lpSafe === null ? null : Math.round(lpSafe),
      lpSafe === null ? '未知' : '锁定+销毁 ' + r2(lpSafe) + '%' + (lpSafe < 50 ? '，跑路风险高' : ''));
    var top1 = firstNum(o, ['topHolderPct', 'top1HolderPct']), top10 = firstNum(o, ['top10HolderPct']);
    var conc = top10 !== null ? top10 : top1, concLabel = top10 !== null ? '前10地址' : '第一大地址';
    var concLim = top10 !== null ? [30, 50] : [10, 25];
    add('concentration', '持仓集中度', 15, conc === null ? 'unknown' : conc <= concLim[0] ? 'pass' : conc <= concLim[1] ? 'warn' : 'fail',
      conc === null ? null : clamp(Math.round(100 - conc * 1.6), 0, 100),
      conc === null ? '未知' : concLabel + '合计 ' + r2(conc) + '%');
    var knownW = checks.filter(function (c) { return c.score !== null; })
      .reduce(function (a, c) { return a + c.weight; }, 0);
    var totalW = checks.reduce(function (a, c) { return a + c.weight; }, 0);
    var coverage = Math.round(knownW / totalW * 100);
    var raw = knownW ? checks.reduce(function (a, c) { return a + (c.score || 0) * c.weight; }, 0) / knownW : null;
    var score = coverage < 40 ? null : Math.round(raw);
    var grade = score === null ? '未知' : score >= 85 ? 'A' : score >= 70 ? 'B' : score >= 55 ? 'C' : score >= 40 ? 'D' : 'F';
    if (score !== null && coverage < 70 && (grade === 'A' || grade === 'B')) grade = 'C';
    if (honey === true && score !== null) { score = Math.min(score, 20); grade = 'F'; }
    var redFlags = checks.filter(function (c) { return c.status === 'fail'; })
      .map(function (c) { return c.label + '：' + c.detail; });
    var unknowns = checks.filter(function (c) { return c.status === 'unknown'; }).map(function (c) { return c.label; });
    return { symbol: sym(o.symbol) || null, score: score, grade: grade, coveragePct: coverage,
      checks: checks, redFlags: redFlags, unknowns: unknowns,
      label: score === null ? '安全分未知（数据覆盖 ' + coverage + '%，未知项：' + unknowns.join('/') + '）'
        : '安全分 ' + score + '（' + grade + '级，覆盖 ' + coverage + '%' +
          (redFlags.length ? '，红旗 ' + redFlags.length + ' 项' : '') + '）' };
  }

  /* ---------- 6) 叙事热度（公开快讯关键词计数） ----------
     items: [{title|text, source, time|ts}]；opts:{now, windowMs（默认24h）, narratives:{名:[关键词]}}
     只反映传入样本，label 必带样本量；无时间戳的条目只进总计数、不进动量。 */
  var NARRATIVES = {
    'AI': ['ai ', 'artificial intelligence', '人工智能', '大模型', 'agent', '智能体'],
    'Meme': ['meme', '迷因', '土狗', 'pump.fun', 'doge', 'pepe'],
    'RWA': ['rwa', 'real world asset', '现实世界资产', '代币化国债', 'tokenized'],
    'DePIN': ['depin', '去中心化物理'],
    'L2/扩容': ['layer2', 'layer 2', 'l2', 'rollup', '扩容', 'arbitrum', 'optimism', 'base chain'],
    'DeFi': ['defi', '去中心化金融', '借贷协议', 'dex ', '流动性挖矿'],
    'GameFi/游戏': ['gamefi', '链游', 'web3 game', 'play to earn'],
    'ETF/机构': ['etf', '贝莱德', 'blackrock', '机构买入', 'treasury', '战略储备'],
    '稳定币': ['stablecoin', '稳定币', 'usdt', 'usdc'],
    '比特币生态': ['比特币生态', 'btc生态', '铭文', 'inscription', 'runes', 'ordinals'],
    '监管': ['sec ', '监管', '法案', '合规', '牌照', '诉讼'],
    '质押/再质押': ['质押', 'staking', 'restaking', '再质押', 'eigenlayer']
  };
  function narrativeHeat(items, opts) {
    var op = opts || {}, now = num(op.now) || Date.now(), windowMs = num(op.windowMs) || 86400000;
    var defs = op.narratives || NARRATIVES, list = arr(items);
    var rows = Object.keys(defs).map(function (name) {
      var kws = defs[name].map(function (k) { return String(k).toLowerCase(); });
      var count = 0, recent = 0, prev = 0, sources = {}, examples = [], timed = 0;
      list.forEach(function (it) {
        var text = String((it && (it.title || it.text || it.headline)) || '').toLowerCase();
        if (!text || !kws.some(function (k) { return text.indexOf(k) >= 0; })) return;
        count++;
        if (it.source) sources[it.source] = 1;
        if (examples.length < 2 && it.title) examples.push(String(it.title));
        var t = tsOf(it || {});
        if (t !== null) { timed++; if (now - t <= windowMs) recent++; else if (now - t <= windowMs * 2) prev++; }
      });
      return { name: name, count: count, recentCount: timed ? recent : null, prevCount: timed ? prev : null,
        momentumPct: timed && prev > 0 ? r2((recent - prev) / prev * 100) : null,
        sharePct: list.length ? r2(count / list.length * 100) : null,
        sourceCount: Object.keys(sources).length, examples: examples };
    }).filter(function (r) { return r.count > 0; })
      .sort(function (a, b) { return b.count - a.count; });
    var max = rows.length ? rows[0].count : 0;
    var sampleEnough = list.length >= 10;
    rows.forEach(function (r) { r.heat = sampleEnough && max ? Math.round(r.count / max * 100) : null; });
    return { rows: rows, sampleSize: list.length, sampleEnough: sampleEnough, windowMs: windowMs,
      label: !list.length ? '暂无公开快讯样本，叙事热度未知'
        : '基于公开快讯样本 ' + list.length + ' 条' + (sampleEnough ? '' : '（样本偏少，仅供参考）') +
          (rows.length ? ' · 最热：' + rows[0].name + '（' + rows[0].count + ' 条）' : ' · 未命中已知叙事') };
  }

  /* ---------- 7) K线回放状态机 ----------
     createReplay(candles, {startIndex})；candles:[{time,open,high,low,close,volume}]
     纯状态机不含定时器：play()/pause() 只改状态，UI 用自己的 interval 调 tick()。
     visible() 只给到当前根为止，杜绝未来函数。decide('long|short|skip|close', note) 记录决策。 */
  function createReplay(candles, opts) {
    var op = opts || {};
    var bars = arr(candles).filter(function (c) {
      return c && num(c.close) !== null && num(c.open) !== null;
    }).map(function (c) {
      return { time: tsOf(c), open: num(c.open), high: num(c.high), low: num(c.low),
        close: num(c.close), volume: num(c.volume) };
    }).sort(function (a, b) { return (a.time || 0) - (b.time || 0); });
    var idx = bars.length ? clamp(Math.floor(num(op.startIndex) || 0), 0, bars.length - 1) : -1;
    var playing = false, speed = 1, decisions = [];
    function state() {
      return { index: idx, total: bars.length, playing: playing, speed: speed,
        atStart: idx <= 0, atEnd: idx >= bars.length - 1,
        progressPct: bars.length > 1 ? r2(idx / (bars.length - 1) * 100) : bars.length ? 100 : null,
        current: idx >= 0 ? bars[idx] : null, decisionCount: decisions.length };
    }
    return {
      state: state,
      current: function () { return idx >= 0 ? bars[idx] : null; },
      visible: function () { return bars.slice(0, idx + 1); },
      next: function () { if (idx < bars.length - 1) idx++; if (idx >= bars.length - 1) playing = false; return state(); },
      prev: function () { if (idx > 0) idx--; return state(); },
      seek: function (i) { if (bars.length) idx = clamp(Math.floor(num(i) || 0), 0, bars.length - 1); return state(); },
      play: function () { if (bars.length && idx < bars.length - 1) playing = true; return state(); },
      pause: function () { playing = false; return state(); },
      toggle: function () { return playing ? this.pause() : this.play(); },
      setSpeed: function (x) { var s = num(x); if (s !== null && s > 0) speed = clamp(s, 0.25, 16); return state(); },
      tick: function () { return playing ? this.next() : state(); },
      decide: function (action, note) {
        if (idx < 0) return null;
        var a = String(action || '').toLowerCase();
        if (['long', 'short', 'skip', 'close'].indexOf(a) < 0) return null;
        var dup = decisions.filter(function (d) { return d.index === idx; })[0];
        if (dup) { dup.action = a; dup.note = note || dup.note; return dup; }
        var rec = { index: idx, time: bars[idx].time, price: bars[idx].close, action: a, note: note || '' };
        decisions.push(rec); return rec;
      },
      decisions: function () { return decisions.slice(); },
      /* 决策复盘：long/short 与下一根收盘比方向收益；无下一根标 pending，不编造 */
      decisionSummary: function () {
        var judged = decisions.map(function (d) {
          var nxt = bars[d.index + 1];
          if ((d.action !== 'long' && d.action !== 'short') || !nxt)
            return { index: d.index, action: d.action, resultPct: null, status: d.action === 'skip' || d.action === 'close' ? 'skipped' : 'pending' };
          var pct = (nxt.close - d.price) / d.price * 100 * (d.action === 'short' ? -1 : 1);
          return { index: d.index, action: d.action, resultPct: r2(pct), status: pct > 0 ? 'win' : pct < 0 ? 'loss' : 'flat' };
        });
        var decided = judged.filter(function (j) { return j.status === 'win' || j.status === 'loss'; });
        return { decisions: judged, total: decisions.length,
          winRate: decided.length ? r2(decided.filter(function (j) { return j.status === 'win'; }).length / decided.length * 100) : null,
          label: decided.length ? '回放决策胜率（下一根口径）样本 ' + decided.length + ' 次' : '尚无可判定决策' };
      },
      reset: function () { idx = bars.length ? 0 : -1; playing = false; decisions = []; return state(); }
    };
  }

  /* ---------- 8) 首页三块：机会 / 自选异动 / 风险 ----------
     input:{tickers|rows:[{symbol,price,change24h|change,volume24h|volume,
             aiScore|score|strength(0-100), direction, fundingRatePct|fundingRate|funding(每小时小数),
             riskScore(0-100), volumeRatio, liquidationUsd}],
            watchlist:[symbol|{symbol}]}
     opts:{limit=5, minAiScore=65}
     机会分只用真实存在的字段；无 aiScore 时 score=null、按异动强度排序并明说口径。 */
  function homeSections(input, opts) {
    var o = input || {}, op = opts || {}, limit = num(op.limit) || 5;
    var minAi = num(op.minAiScore) !== null ? num(op.minAiScore) : 65;
    var seen = {}, rows = [];
    arr(o.tickers || o.rows).forEach(function (r) {
      var n = normalizeMarketRow(r);
      if (!n.symbol || seen[n.symbol]) return; seen[n.symbol] = 1;
      n.aiScore = firstNum(r, ['strength', 'aiScore']);
      var signed = firstNum(r, ['score']);
      if (n.aiScore === null && signed !== null) n.aiScore = Math.abs(signed);
      if (n.aiScore !== null && n.aiScore < 0) n.aiScore = Math.abs(n.aiScore);
      n.direction = dirOf(r);
      n.riskScore = firstNum(r, ['riskScore', 'risk']);
      n.volumeRatio = firstNum(r, ['volumeRatio', 'volRatio']);
      rows.push(n);
    });
    function anomaly(r) { // 异动强度：涨跌幅 + 量比，只用已知字段
      var parts = [];
      if (r.change24h !== null) parts.push(Math.min(60, Math.abs(r.change24h) * 4));
      if (r.volumeRatio !== null) parts.push(Math.min(40, Math.max(0, r.volumeRatio - 1) * 20));
      return parts.length ? Math.round(parts.reduce(function (a, b) { return a + b; }, 0)) : null;
    }
    var opportunities = rows.filter(function (r) {
      return (r.aiScore !== null && r.aiScore >= minAi) ||
        (r.aiScore === null && anomaly(r) !== null && anomaly(r) >= 40);
    }).map(function (r) {
      var reasons = [];
      if (r.aiScore !== null) reasons.push('AI强度 ' + Math.round(r.aiScore) +
        (r.direction !== 'unknown' ? '（' + (r.direction === 'long' ? '偏多' : '偏空') + '）' : ''));
      if (r.change24h !== null) reasons.push('24h ' + (r.change24h >= 0 ? '+' : '') + r2(r.change24h) + '%');
      if (r.volumeRatio !== null) reasons.push('量比 ' + r2(r.volumeRatio));
      if (r.fundingLabel && r.fundingRatePct !== null && Math.abs(r.fundingRatePct) >= 0.03) reasons.push(r.fundingLabel);
      return { symbol: r.symbol, price: r.price, change24h: r.change24h,
        score: r.aiScore, strength: r.aiScore, directionZh: r.direction === 'long' ? '做多' : r.direction === 'short' ? '做空' : '中性', anomalyScore: anomaly(r),
        rankBasis: r.aiScore !== null ? 'aiScore' : 'anomaly', direction: r.direction, reasons: reasons };
    }).sort(function (a, b) {
      var ka = a.score !== null ? a.score : (a.anomalyScore || 0) * 0.8;
      var kb = b.score !== null ? b.score : (b.anomalyScore || 0) * 0.8;
      return kb - ka;
    }).slice(0, limit);

    var bySym = {}; rows.forEach(function (r) { bySym[r.symbol] = r; });
    var watchSyms = arr(o.watchlist).map(function (w) { return sym(typeof w === 'string' ? w : w && w.symbol); })
      .filter(Boolean);
    var missingWatch = [], watchMoves = [];
    watchSyms.forEach(function (s) {
      var r = bySym[s];
      if (!r) { missingWatch.push(s); return; }
      var a = anomaly(r);
      watchMoves.push({ symbol: s, price: r.price, change24h: r.change24h, volumeRatio: r.volumeRatio,
        anomalyScore: a, isAnomaly: (r.change24h !== null && Math.abs(r.change24h) >= 5) ||
          (r.volumeRatio !== null && r.volumeRatio >= 2),
        label: r.change24h === null ? s + ' 涨跌未知'
          : s + ' 24h ' + (r.change24h >= 0 ? '+' : '') + r2(r.change24h) + '%' });
    });
    watchMoves.sort(function (a, b) { return (b.anomalyScore || 0) - (a.anomalyScore || 0); });

    var risks = rows.map(function (r) {
      var reasons = [], severity = 0;
      if (r.riskScore !== null && r.riskScore >= 60) { reasons.push('风险分 ' + Math.round(r.riskScore)); severity = Math.max(severity, r.riskScore); }
      if (r.fundingRatePct !== null && Math.abs(r.fundingRatePct) >= 0.1) {
        reasons.push(r.fundingLabel + '（费率 ' + r.fundingRatePct + '%）');
        severity = Math.max(severity, 70);
      }
      if (r.change24h !== null && r.change24h <= -10) { reasons.push('24h大跌 ' + r2(r.change24h) + '%'); severity = Math.max(severity, 65); }
      if (r.crowdingScore !== null && r.crowdingScore >= 75) { reasons.push('杠杆拥挤度 ' + r.crowdingScore); severity = Math.max(severity, r.crowdingScore); }
      if (r.liquidationUsd !== null && r.liquidationUsd >= 1e7) { reasons.push('24h爆仓 ' + fmtUsd(r.liquidationUsd)); severity = Math.max(severity, 60); }
      return reasons.length ? { symbol: r.symbol, severity: Math.round(severity), reasons: reasons,
        change24h: r.change24h, fundingRatePct: r.fundingRatePct } : null;
    }).filter(Boolean).sort(function (a, b) { return b.severity - a.severity; }).slice(0, limit);

    return { opportunities: opportunities, watchlistMoves: watchMoves.slice(0, limit), risks: risks,
      meta: { total: rows.length, watchlistTotal: watchSyms.length, missingWatchlist: missingWatch,
        label: rows.length ? '基于 ' + rows.length + ' 个合约行情' : '暂无行情数据' } };
  }

  var api = { version: '3.56', credibilityBar: credibilityBar, signalScorecard: signalScorecard,
    marketTable: marketTable, normalizeMarketRow: normalizeMarketRow,
    smartMoneyEvidence: smartMoneyEvidence, tokenSafety: tokenSafety,
    narrativeHeat: narrativeHeat, NARRATIVES: NARRATIVES,
    createReplay: createReplay, homeSections: homeSections, fmtUsd: fmtUsd };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.CRV324 = api;
})(typeof window !== 'undefined' ? window : null);
