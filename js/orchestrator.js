/* v3.47 AI 调度中心：多模型并行 + 各功能车道并行 + 证据融合/冲突仲裁。
 * 诚实边界：LightGBM 本地真推理；Kronos/Chronos/CryptoBERT 下载文件本身
 * 需要对应运行时，未接入运行时只标状态并用确定性规则代理给低权重证据，
 * 绝不冒充大模型已推理。Qwen/外部AI 只解释不打分。调度动作只做安全动作
 * （刷新/渲染/提醒/模拟风控提示），不自动真实下单、不改真实交易参数。 */
(function (root) {
  'use strict';
  var VERSION = '3.47';
  function num(x) { var n = Number(x); return isFinite(n) ? n : null; }
  function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
  function withTimeout(promise, ms, label) {
    return new Promise(function (resolve) {
      var done = false;
      var timer = setTimeout(function () {
        if (!done) { done = true; resolve({ ok: false, timeout: true,
          error: (label || '车道') + '超时' + Math.round(ms / 1000) + '秒，已跳过不阻塞其他车道' }); }
      }, ms);
      Promise.resolve().then(function () { return promise; }).then(function (v) {
        if (!done) { done = true; clearTimeout(timer); resolve({ ok: true, value: v }); }
      }, function (e) {
        if (!done) { done = true; clearTimeout(timer);
          resolve({ ok: false, error: String((e && e.message) || e || '失败') }); }
      });
    });
  }
  /* tasks: [{id,label,timeoutMs,run}] 全部同时启动，单车道失败/超时不拖垮全局 */
  function runParallel(tasks) {
    var started = Date.now();
    return Promise.all((tasks || []).map(function (t) {
      var t0 = Date.now();
      return withTimeout(t.run(), t.timeoutMs || 15000, t.label).then(function (r) {
        var base = { id: t.id, label: t.label, ms: Date.now() - t0,
          ok: !!(r.ok && r.value && r.value.ok !== false) };
        if (r.ok && r.value) Object.assign(base, r.value);
        if (!r.ok) { base.status = r.timeout ? 'timeout' : 'error'; base.summary = r.error; }
        if (!base.status) base.status = base.ok ? 'done' : 'unavailable';
        if (!base.summary) base.summary = base.ok ? '完成' : '暂不可用';
        return base;
      });
    })).then(function (lanes) {
      return { lanes: lanes, totalMs: Date.now() - started,
        okCount: lanes.filter(function (x) { return x.ok; }).length };
    });
  }
  /* 证据融合：vote -1空..+1多，weight 权重，risk 0..100。
   * 冲突大/覆盖低/风险过高 -> 弃权，不粉饰。 */
  function fuseEvidence(lanes) {
    var votes = (lanes || []).filter(function (x) {
      return x && x.ok && num(x.vote) != null && num(x.weight) > 0; });
    var totalW = votes.reduce(function (s, x) { return s + x.weight; }, 0);
    var score = totalW ? votes.reduce(function (s, x) {
      return s + clamp(x.vote, -1, 1) * x.weight; }, 0) / totalW : 0;
    var posW = votes.filter(function (x) { return x.vote > 0.08; })
      .reduce(function (s, x) { return s + x.weight; }, 0);
    var negW = votes.filter(function (x) { return x.vote < -0.08; })
      .reduce(function (s, x) { return s + x.weight; }, 0);
    var conflict = (posW && negW) ? Math.min(posW, negW) / Math.max(posW, negW) : 0;
    var risks = (lanes || []).map(function (x) { return num(x && x.risk); })
      .filter(function (x) { return x != null; });
    var risk = risks.length ? Math.max.apply(null, risks) : null;
    var coverage = clamp(totalW / 10, 0, 1);
    score = score * (0.3 + 0.7 * coverage); /* 覆盖低时证据分收缩，单车道不冒充强结论 */
    var decision = '弃权', why = [];
    if (!votes.length) why.push('无可用方向证据');
    else if (coverage < 0.35) why.push('证据覆盖不足');
    else if (conflict >= 0.55) why.push('多空证据冲突过大');
    else if (risk != null && risk >= 85) why.push('风险过高，风控否决');
    else if (score >= 0.18) { decision = '偏多'; why.push('多头证据占优'); }
    else if (score <= -0.18) { decision = '偏空'; why.push('空头证据占优'); }
    else why.push('方向证据接近中性');
    if (conflict >= 0.35 && decision !== '弃权') why.push('仍有反向证据，降置信');
    var confidence = Math.round(clamp(Math.abs(score) * 70 + coverage * 25 -
      conflict * 25 - (risk != null && risk >= 65 ? 12 : 0), 0, 82));
    return { decision: decision, score: Math.round(score * 100) / 100,
      confidence: decision === '弃权' ? Math.min(confidence, 45) : confidence,
      conflict: Math.round(conflict * 100) / 100, coverage: Math.round(coverage * 100),
      risk: risk, votes: votes.length, why: why };
  }
  function closes(candles) {
    return (candles || []).map(function (c) {
      return num(c && (c.close != null ? c.close : c.c)); })
      .filter(function (x) { return x != null && x > 0; });
  }
  /* 形态规则代理（Kronos 未接入运行时时）：均线结构+动量，低权重 */
  function trendProxy(candles) {
    var c = closes(candles); if (c.length < 30) return null;
    function ma(n) { var s = c.slice(-n); return s.reduce(function (a, b) { return a + b; }, 0) / s.length; }
    var last = c[c.length - 1], ma10 = ma(10), ma30 = ma(30);
    var mom = (last / c[c.length - 11] - 1) * 100;
    var vote = clamp((ma10 / ma30 - 1) * 18 + mom * 0.05, -1, 1);
    return { vote: Math.round(vote * 100) / 100, mom10Pct: Math.round(mom * 100) / 100,
      structure: ma10 > ma30 ? '短均线在长均线之上' : '短均线在长均线之下' };
  }
  /* 波动规则代理（Chronos 未接入运行时时）：近20根波动+区间位置 -> 风险 */
  function volatilityProxy(candles) {
    var c = closes(candles); if (c.length < 22) return null;
    var rets = [];
    for (var i = c.length - 20; i < c.length; i++) rets.push((c[i] / c[i - 1] - 1) * 100);
    var mean = rets.reduce(function (a, b) { return a + b; }, 0) / rets.length;
    var sd = Math.sqrt(rets.reduce(function (s, r) { return s + (r - mean) * (r - mean); }, 0) / rets.length);
    var risk = Math.round(clamp(18 + sd * 34, 5, 97));
    return { volPct: Math.round(sd * 100) / 100, risk: risk,
      level: risk >= 75 ? '高波动' : risk >= 50 ? '中波动' : '低波动' };
  }
  /* 情绪规则代理（CryptoBERT 未接入运行时时）：恐贪反向+快讯关键词 */
  function sentimentProxy(fngValue, texts) {
    var vote = null, parts = [];
    if (num(fngValue) != null) { vote = clamp((50 - fngValue) / 60, -1, 1);
      parts.push('恐贪' + Math.round(fngValue) + '（极端反向）'); }
    var pos = 0, neg = 0;
    (texts || []).slice(0, 30).forEach(function (t) {
      var s = String(t || '');
      if (/买入|看多|突破|净流入|增持|利好/.test(s)) pos++;
      if (/卖出|看空|跌破|净流出|减持|利空|爆仓/.test(s)) neg++;
    });
    if (pos + neg >= 3) {
      var nv = clamp((pos - neg) / (pos + neg), -1, 1);
      vote = vote == null ? nv : vote * 0.55 + nv * 0.45;
      parts.push('快讯多空词' + pos + '/' + neg);
    }
    if (vote == null) return null;
    return { vote: Math.round(vote * 100) / 100, note: parts.join(' · ') };
  }
  /* 安全动作规划：只规划刷新/渲染/提醒/打开页面，真实下单永远不在清单内 */
  function planActions(snap) {
    snap = snap || {}; var acts = [];
    if (snap.dataStale) acts.push({ id: 'refresh-data', label: '并行刷新行情/盘口/共识/情绪', safe: true });
    if (snap.smartStale) acts.push({ id: 'refresh-smart', label: '刷新聪明钱排行榜与活动', safe: true });
    if (snap.anomalyLevel >= 3) acts.push({ id: 'alert-emergency', label: '紧急异动进提醒中心', safe: true });
    if (snap.risk != null && snap.risk >= 85) acts.push({ id: 'risk-warn', label: '高风险警告：建议降杠杆/缩仓/一键全停由你决定', safe: true });
    if (snap.modelsMissing && snap.modelsMissing.length) acts.push({ id: 'models-missing',
      label: '提示未启用模型：' + snap.modelsMissing.join('、'), safe: true });
    if (!acts.length) acts.push({ id: 'watch', label: '各功能正常，继续常驻巡检', safe: true });
    return acts;
  }
  var api = { VERSION: VERSION, runParallel: runParallel, fuseEvidence: fuseEvidence,
    trendProxy: trendProxy, volatilityProxy: volatilityProxy,
    sentimentProxy: sentimentProxy, planActions: planActions };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.CROrchestrator = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
