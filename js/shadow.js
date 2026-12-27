/* 链上雷达 v3.28 —— Kronos-mini + LightGBM 影子模型（只对照、不下单）
 *
 * 现实分工（明说，不装）：
 * - LightGBM：离线训练（Hyperliquid 12币 1h 90天）导出 60 棵浅树，
 *   手机本地纯 JS 推理，毫秒级，真跑。预测未来 4 根 K 线涨跌概率。
 *   3 折走步样本外：对率 53.5%、AUC 0.527（动量基线 48.8%），
 *   只是弱信号，样本有限，不承诺收益，所以只做影子对照。
 * - Kronos-mini：4.1M 参数 K 线基础模型 + 专用分词器，官方 PyTorch
 *   自回归采样。安卓 WebView 无 PyTorch、权重+分词器体积与采样延迟
 *   手机端跑不动/不划算，本版不内置、不假装在跑。预留接口：
 *   用户自备服务器跑 Kronos-mini 后填接口地址，App 按约定请求预测，
 *   作为 C 组与 A 基线/B LightGBM 做 A/B 增量验证。
 *   接口约定 POST {symbol,period,candles:[{time,open,high,low,close,volume}]}
 *   返回 {probUp:0~1, forecastClose:[...], model:'Kronos-mini'} 任一即可。
 *
 * A/B 增量验证：每根已收盘 K 线记一条影子预测入标注日志哈希链
 * （A 现有AI方向 / B LightGBM / C 融合含Kronos），到期判定对错，
 * 成绩分臂对比、增量 = B-A、C-B。影子预测不触发任何下单/跟单。 */
(function (root) {
  'use strict';
  var HORIZON_CANDLES = 4;

  function num(x) {
    if (x === null || x === undefined || x === '' || typeof x === 'boolean') return null;
    var n = Number(x); return isFinite(n) ? n : null;
  }
  function model() {
    if (root && root.CRShadowModel) return root.CRShadowModel;
    if (typeof require === 'function') { try { return require('./shadow-model.js'); } catch (e) {} }
    return null;
  }
  /* 特征与离线训练完全同口径（tools 训练脚本同名函数），改一处必须改两处 */
  function features(candles, idx) {
    var cs = candles || [], i = idx == null ? cs.length - 1 : idx;
    if (i < 60 || !cs[i]) return null;
    var c = [], h = [], l = [], v = [], o = [];
    for (var j = 0; j <= i; j++) {
      var x = cs[j];
      c.push(num(x.close != null ? x.close : x.c)); h.push(num(x.high != null ? x.high : x.h));
      l.push(num(x.low != null ? x.low : x.l)); v.push(num(x.volume != null ? x.volume : x.v) || 0);
      o.push(num(x.open != null ? x.open : x.o));
    }
    if (c.some(function (x) { return x == null || x <= 0; })) return null;
    function ret(n) { return (c[i] / c[i - n] - 1) * 100; }
    var ag = 0, al = 0;
    for (var j2 = i - 13; j2 <= i; j2++) {
      var d = c[j2] - c[j2 - 1]; ag += Math.max(d, 0); al += Math.max(-d, 0);
    }
    ag /= 14; al /= 14;
    var rsi = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
    function emaSeries(vals, n) {
      var k = 2 / (n + 1), e = vals[0], out = [];
      vals.forEach(function (val) { e = val * k + e * (1 - k); out.push(e); });
      return out;
    }
    var e12 = emaSeries(c, 12), e26 = emaSeries(c, 26);
    var macd = e12.map(function (val, k2) { return val - e26[k2]; });
    var sig = emaSeries(macd, 9);
    var hist = (macd[i] - sig[i]) / c[i] * 100;
    function mean(arr, a, b) { var s = 0; for (var k3 = a; k3 <= b; k3++) s += arr[k3]; return s / (b - a + 1); }
    var ma24 = mean(c, i - 23, i), ma48 = mean(c, i - 47, i);
    var trSum = 0;
    for (var j3 = i - 13; j3 <= i; j3++) {
      trSum += Math.max(h[j3] - l[j3], Math.abs(h[j3] - c[j3 - 1]), Math.abs(l[j3] - c[j3 - 1]));
    }
    var atrPct = trSum / 14 / c[i] * 100;
    var volMean = mean(v, i - 23, i);
    var volRatio = volMean > 0 ? v[i] / volMean : 1;
    var hi = Math.max.apply(null, h.slice(i - 23, i + 1));
    var lo = Math.min.apply(null, l.slice(i - 23, i + 1));
    var rangePos = hi > lo ? (c[i] - lo) / (hi - lo) : 0.5;
    var rets = [];
    for (var j4 = i - 23; j4 <= i; j4++) rets.push((c[j4] / c[j4 - 1] - 1) * 100);
    var rm = mean(rets, 0, rets.length - 1);
    var vol24 = Math.sqrt(rets.reduce(function (s, r) { return s + (r - rm) * (r - rm); }, 0) / rets.length);
    var rng = (h[i] - l[i]) || 1e-12;
    return [ret(1), ret(3), ret(6), ret(12), ret(24), rsi / 100, hist,
      c[i] / ma24 - 1, c[i] / ma48 - 1, atrPct, volRatio, rangePos, vol24,
      (c[i] - o[i]) / rng, (h[i] - Math.max(o[i], c[i])) / rng,
      (Math.min(o[i], c[i]) - l[i]) / rng];
  }
  function treeLeaf(node, feat) {
    while (node && node.v === undefined) {
      var val = feat[node.f];
      if (val == null || !isFinite(val)) node = node.d ? node.l : node.r;
      else node = val <= node.t ? node.l : node.r;
    }
    return node ? node.v : 0;
  }
  /* LightGBM 本地推理：probUp = sigmoid(Σ leaf) */
  function predictLgbm(candles, idx) {
    var m = model(), feat = features(candles, idx);
    if (!m || !feat) return null;
    var sum = 0;
    m.trees.forEach(function (t) { sum += treeLeaf(t, feat); });
    var probUp = 1 / (1 + Math.exp(-sum));
    return { probUp: probUp, direction: probUp >= 0.5 ? '做多' : '做空',
      confidence: Math.abs(probUp - 0.5) * 2, features: feat,
      model: 'LightGBM影子(本地)', horizonCandles: HORIZON_CANDLES };
  }
  /* Kronos 接口预留：无地址直接返回未配置，不发请求、不编造 */
  function kronosStatus(endpoint) {
    return endpoint
      ? { configured: true, text: 'Kronos-mini 接口已配置（自备服务器推理，影子对照）' }
      : { configured: false,
          text: 'Kronos-mini 未内置：官方 PyTorch+分词器手机 WebView 跑不动，本版本地 LightGBM 影子先行；自备服务器跑 Kronos-mini 后在K线优化填接口地址即可接入对照' };
  }
  function fetchKronos(endpoint, symbol, period, candles, fetchFn) {
    if (!endpoint) return Promise.resolve(null);
    var f = fetchFn || (typeof fetch !== 'undefined' ? fetch : null);
    if (!f) return Promise.resolve(null);
    var body = { symbol: symbol, period: period,
      candles: (candles || []).slice(-512).map(function (x) {
        return { time: x.time, open: x.open, high: x.high, low: x.low,
          close: x.close, volume: x.volume || 0 };
      }) };
    return f(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body) }).then(function (r) {
        if (!r.ok) throw new Error('Kronos接口 HTTP ' + r.status);
        return r.json();
      }).then(function (d) {
        var probUp = num(d && d.probUp);
        if (probUp == null && d && Array.isArray(d.forecastClose) && d.forecastClose.length &&
            candles && candles.length) {
          var last = num(candles[candles.length - 1].close);
          var fc = num(d.forecastClose[d.forecastClose.length - 1]);
          if (last && fc) probUp = fc > last ? 0.65 : fc < last ? 0.35 : 0.5;
        }
        if (probUp == null) return null;
        probUp = Math.max(0.01, Math.min(0.99, probUp));
        return { probUp: probUp, direction: probUp >= 0.5 ? '做多' : '做空',
          model: (d && d.model) || 'Kronos-mini(接口)' };
      }).catch(function () { return null; });
  }
  /* 融合：有 Kronos 时 0.6 LightGBM + 0.4 Kronos；没有就等于 B（C组不单独计） */
  function blend(lgbmProb, kronosProb) {
    if (lgbmProb == null) return kronosProb;
    if (kronosProb == null) return lgbmProb;
    return 0.6 * lgbmProb + 0.4 * kronosProb;
  }
  /* A/B/C 成绩：entries 为标注日志账本条目，SHADOW_VERDICT 含各臂对错 */
  function abScorecard(entries) {
    var verdicts = (entries || []).filter(function (e) { return e.type === 'SHADOW_VERDICT'; })
      .map(function (e) { return e.payload; });
    var preds = (entries || []).filter(function (e) { return e.type === 'SHADOW_PREDICTION'; }).length;
    function arm(key) {
      var list = verdicts.filter(function (v) { return v[key] && v[key] !== '弃权'; });
      var correct = list.filter(function (v) { return v[key] === '对'; }).length;
      var wrong = list.filter(function (v) { return v[key] === '错'; }).length;
      return { total: list.length, correct: correct, wrong: wrong,
        winRate: list.length ? correct / list.length * 100 : null,
        abstain: verdicts.length - list.length };
    }
    var A = arm('aVerdict'), B = arm('bVerdict'), C = arm('cVerdict');
    return { predictions: preds, judged: verdicts.length, A: A, B: B, C: C,
      deltaBA: (A.winRate != null && B.winRate != null) ? B.winRate - A.winRate : null,
      deltaCB: (B.winRate != null && C.winRate != null) ? C.winRate - B.winRate : null };
  }
  function verdictOf(probUp, changePct) {
    if (probUp == null) return '弃权';
    var dirPct = probUp >= 0.5 ? changePct : -changePct;
    return dirPct > 0 ? '对' : dirPct < 0 ? '错' : '平';
  }

  var api = { HORIZON_CANDLES: HORIZON_CANDLES, features: features,
    predictLgbm: predictLgbm, kronosStatus: kronosStatus,
    fetchKronos: fetchKronos, blend: blend, abScorecard: abScorecard,
    verdictOf: verdictOf, modelMeta: function () { var m = model();
      return m ? { trainedOn: m.trainedOn, samples: m.samples,
        validation: m.validation, trees: m.trees.length } : null; } };
  if (root) root.CRShadow = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
