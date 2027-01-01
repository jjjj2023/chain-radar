/* 链上雷达 v3.3 —— AI 自动分析：App Bug 总结 + 加密货币优化总结
 * 纯本地规则引擎（无密钥也能用）；外部 AI 仅在用户主动点击时由 app.js 复用已有配置润色。
 * 本文件最先加载，尽早捕获运行时错误。Node 可 require 做单测。
 * 安全：所有记录/导出先脱敏——不存 API 密钥、私钥、完整地址、账号。
 */
(function (global) {
  'use strict';
  var VERSION = '3.63';
  var BUG_KEY = 'chainradar.bugs.v1';
  var MAX_GROUPS = 120; /* v3.51 */          // 去重后的问题组上限，防爆
  var MAX_MSG = 500, MAX_STACK = 1200;

  /* v3.51 日志保留档位上限：无限制=Infinity，大容量=×4，自动清理=原上限 */
  function logCap(base) {
    try {
      var G = global.CRStorageGuard;
      if (G && typeof localStorage !== 'undefined') return G.capFor(base, G.getMode(localStorage));
    } catch (e) {}
    return base;
  }
  function num(v) { if (v == null || v === '') return null; var n = Number(v); return isFinite(n) ? n : null; }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function fmtTime(t) { var d = new Date(t); if (isNaN(d)) return '--';
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
      p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()); }
  function fmtUsd(n) { n = num(n); if (n == null) return '--'; var a = Math.abs(n);
    var s = a >= 1e9 ? (a / 1e9).toFixed(2) + 'B' : a >= 1e6 ? (a / 1e6).toFixed(2) + 'M' : a >= 1e3 ? (a / 1e3).toFixed(1) + 'K' : a.toFixed(0);
    return (n < 0 ? '-$' : '$') + s; }

  /* ── 脱敏：密钥/私钥/完整地址/账号/URL 参数 ── */
  function sanitize(text) {
    var s = String(text == null ? '' : text);
    s = s.replace(/(api[_-]?key|api[_-]?secret|secret|password|passwd|private[_-]?key|access[_-]?token|authorization)\s*[:=]\s*\S+/gi, '$1=[已脱敏]');
    s = s.replace(/Bearer\s+[A-Za-z0-9._\-]+/g, 'Bearer [已脱敏]');
    s = s.replace(/\bsk-[A-Za-z0-9_\-]{8,}\b/g, '[已脱敏]');
    s = s.replace(/\b0x[0-9a-fA-F]{64}\b/g, '[私钥已脱敏]');
    s = s.replace(/\b0x[0-9a-fA-F]{40}\b/g, function (m) { return m.slice(0, 6) + '…' + m.slice(-4); });
    s = s.replace(/([?&](?:key|token|secret|sign|signature|password)=)[^&\s]+/gi, '$1[已脱敏]');
    s = s.replace(/\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b/g, '[邮箱已脱敏]');
    s = s.replace(/\b\d{11,}\b/g, '[长数字已脱敏]');
    return s;
  }

  /* ── Bug 分类 ── */
  var MODULES = ['数据', '图表', '聪明钱', '交易', '界面', '网络', '其他'];
  function classifyModule(msg, stack, hint) {
    if (hint && MODULES.indexOf(hint) >= 0) return hint;
    var t = (msg + ' ' + (stack || '')).toLowerCase();
    if (/websocket|ws\.js|socket|连接|断开|重连|reconnect|offline|network|fetch|http|超时|timeout|接口|451|429|50\d/.test(t)) return '网络';
    if (/chart\.js|canvas|k线|蜡烛|画线|指标|render.*chart/.test(t)) return '图表';
    if (/smart\.js|聪明钱|共识|地址|排行榜|标记|异动/.test(t)) return '聪明钱';
    if (/autocopy|ordertools|下单|跟单|模拟|止损|杠杆|订单|交易/.test(t)) return '交易';
    if (/data\.js|行情|ticker|kline|盘口|成交|数据/.test(t)) return '数据';
    if (/长任务|longtask|卡顿|jank|layout|界面|按钮|点击|显示|重叠|错版|输入法|组字|候选词|搜索框|拼音/.test(t)) return '界面';
    return '其他';
  }
  function classifySeverity(kind, msg, count) {
    var t = String(msg).toLowerCase();
    if (kind === 'js-error' || kind === 'unhandled-rejection') return '严重';
    if (/cannot read|is not a function|undefined is not|null is not|崩溃|白屏|无法打开/.test(t)) return '严重';
    if (kind === 'connection' && /断开|disconnect|degraded|地区限制/.test(t)) return '重要';
    if (kind === 'api' || kind === 'resource') return '重要';
    if (kind === 'longtask') return count >= 5 ? '重要' : '一般';
    if (kind === 'manual') return '重要';
    return '一般';
  }
  /* v3.63 日志层豁免预期补位失败（Issue #1）：MEXC klines / Gate candlesticks
   * 对无此交易对返回 HTTP 400，与 Binance -1121 同等——闸门已黑名单换源补位，
   * 不计 Bug。只豁免这两个端点的 400，其他 400 照常记录。 */
  function isExpectedPairMiss(url, status) {
    if (Number(status) !== 400) return false;
    var u = String(url || '');
    return (/mexc\.com/i.test(u) && /\/klines(\?|$|\/)/.test(u)) ||
      (/gateio\.ws|gate\.io/i.test(u) && /candlesticks/.test(u));
  }
  /* v3.63 外部 AI HTTP 402（余额/额度不足）：多服务商/多端点合并只记一组，
   * 不按主机刷屏。识别：已知 AI 服务商主机，或 OpenAI 兼容的
   * chat/completions、/models 路径；非 AI 的 402 照常记录。 */
  var AI_402_MSG = '接口失败 HTTP 402：外部AI服务余额/额度不足（合并只记一组）';
  function isExternalAi402(url, status) {
    if (Number(status) !== 402) return false;
    var u = String(url || '');
    if (/\/chat\/completions|\/v1\/models(\?|$|\/)/.test(u)) return true;
    if (/api\.deepseek\.com|api\.openai\.com|dashscope\.aliyuncs\.com|api\.moonshot\.cn|open\.bigmodel\.cn|api\.siliconflow\.cn/i.test(u)) return true;
    try { /* 自定义服务商：与预置地址同主机也算（AI_PROVIDERS 后文赋值，调用时已就绪） */
      if (typeof AI_PROVIDERS !== 'undefined' && AI_PROVIDERS)
        for (var i = 0; i < AI_PROVIDERS.length; i++) {
          var base = AI_PROVIDERS[i] && AI_PROVIDERS[i].url;
          if (base && u.indexOf(base.replace(/^https?:\/\//, '')) >= 0) return true;
        }
    } catch (e) {}
    return false;
  }
  var CAUSES = {
    '网络': '接口不可达、地区限制、网络抖动或 WebSocket 被断开后重连失败。',
    '数据': '行情接口返回字段变化、空数据或解析时未做空值保护。',
    '图表': 'K 线数据为空/不连续、指标计算边界或画布尺寸变化时重绘异常。',
    '聪明钱': '地址样本接口超时、共识字段缺失或标记数量过大导致计算/渲染压力。',
    '交易': '模拟/跟单状态不一致、参数超出范围或接口拒绝订单（真实下单未实盘验证）。',
    '界面': '长任务阻塞主线程、列表/标记渲染量过大、小屏布局溢出，或输入法组字期间触发搜索重渲染/回车误判。',
    '其他': '未分类运行时异常，需结合堆栈定位具体模块。'
  };
  var WORKAROUNDS = {
    '网络': '先看顶栏连接状态，切换网络/VPN 后点刷新；数据暂不可用时不要下单。',
    '数据': '切换币种或周期触发重新拉取；仍为空就等下一轮刷新，不要按旧价操作。',
    '图表': '切换周期或布局触发重绘；关掉部分指标/标记上限调小。',
    '聪明钱': '稍等缓存刷新；标记上限调小，只看大额/只关注。',
    '交易': '先一键全停，检查模拟参数；真实模式不要继续，回到模拟/测试网。',
    '界面': '减少多图布局、切到单图；搜索先等拼音候选上屏再回车；安卓关掉其他占内存应用后重开。',
    '其他': '重启应用后观察是否复现；复现时手动标记问题并导出报告。'
  };
  function fingerprint(kind, module, msg) {
    /* v3.56 网络错误去重:抹掉币种/交易对参数,同主机同类错误只记一组 */
    return kind + '|' + module + '|' + String(msg).toLowerCase()
      .replace(/([?&](?:symbol|currency_pair|coin)=)[a-z0-9_\-]+/g, '$1*')
      .replace(/\b[a-z]{2,12}usdt\b/g, '*usdt')
      .replace(/"coin"\s*:\s*"[^"]+"/g, '"coin":"*"')
      .replace(/0x[0-9a-f…]+/g, '0x').replace(/\d+(\.\d+)?/g, '#').replace(/\s+/g, ' ').slice(0, 180);
  }

  function memoryStorage() { var m = {}; return {
    getItem: function (k) { return k in m ? m[k] : null; },
    setItem: function (k, v) { m[k] = String(v); },
    removeItem: function (k) { delete m[k]; } }; }
  function defaultStorage() {
    try { if (typeof localStorage !== 'undefined') return localStorage; } catch (e) {}
    return memoryStorage();
  }


  /* v3.7 已修复清单：导出时已修复且修复后未复现的不再反馈；复现重新计入 */
  var FIXED_ISSUES = [
    { pattern: /Cannot set properties of null.*onclick|renderMine/i, fixedIn: '3.5', title: '「我的」页空绑定报错' },
    { pattern: /聪明钱.*(空白|纯黑|看不见)/, fixedIn: '3.5', title: '聪明钱版块纯黑空白' },
    { pattern: /K线.*(挤出|第一屏|看不见)/, fixedIn: '3.4', title: 'K线图被挤出第一屏' },
    { pattern: /(my|www)\.okx\.com.*(连接失败|请求失败|Failed to fetch)/i, fixedIn: '3.11', title: 'OKX 不可达高频重试（已熔断降级）' }
  ];
  function verCmp(a, b) { var x = String(a||'0').split('.').map(Number), y = String(b||'0').split('.').map(Number);
    for (var i = 0; i < 3; i++) { if ((x[i]||0) !== (y[i]||0)) return (x[i]||0) - (y[i]||0); } return 0; }
  function fixedMatch(g) { for (var i = 0; i < FIXED_ISSUES.length; i++)
    if (FIXED_ISSUES[i].pattern.test(g.message + ' ' + (g.stack || ''))) return FIXED_ISSUES[i]; return null; }
  function createBugStore(storage, opts) {
    opts = opts || {};
    var maxGroups = opts.maxGroups || logCap(MAX_GROUPS);
    var groups = [], archived = [];
    try { var raw = storage.getItem(BUG_KEY); if (raw) groups = JSON.parse(raw) || []; } catch (e) { groups = []; }
    if (!Array.isArray(groups)) groups = [];
    try { var rawA = storage.getItem(BUG_KEY + '.archive'); if (rawA) archived = JSON.parse(rawA) || []; } catch (e) { archived = []; }
    if (!Array.isArray(archived)) archived = [];
    /* v3.7 升级自动归档：旧版日志移入归档，本版从零计数，结论不被旧账误导 */
    var storedVer = null;
    try { storedVer = storage.getItem(BUG_KEY + '.version'); } catch (e) {}
    if (groups.length && storedVer !== VERSION) {
      groups.forEach(function (g) { g.archived = true; g.legacyVersion = g.lastVersion || storedVer || '旧版'; });
      archived = groups.concat(archived).slice(0, maxGroups);
      groups = [];
      try { storage.setItem(BUG_KEY + '.archive', JSON.stringify(archived));
        storage.setItem(BUG_KEY, '[]'); } catch (e) {}
    }
    try { storage.setItem(BUG_KEY + '.version', VERSION); } catch (e) {}
    var listeners = [], lastPersistAt = 0, persistTimer = null;
    function persist() { lastPersistAt = Date.now();
      try { storage.setItem(BUG_KEY, JSON.stringify(groups.slice(0, maxGroups))); } catch (e) {} }
    function persistThrottled() { /* v3.56 高频网络错误限频落盘:最多2秒一次,尾随补写不丢计数 */
      var now = Date.now();
      if (now - lastPersistAt >= 2000) { persist(); return; }
      if (!persistTimer && typeof setTimeout === 'function')
        persistTimer = setTimeout(function () { persistTimer = null; persist(); }, 2100);
    }
    function notify() { listeners.forEach(function (f) { try { f(); } catch (e) {} }); }
    function record(input) {
      input = input || {};
      var msg = sanitize(input.message || input.msg || '未知错误').slice(0, MAX_MSG);
      if (!msg) return null;
      /* v3.63 日志层豁免/合并（任何入口都生效）：MEXC klines、Gate
       * candlesticks 的 HTTP 400 是无此交易对预期补位，不记 Bug；
       * 外部 AI HTTP 402 归一成一条消息，多主机只记一组。 */
      var httpSt = (msg.match(/HTTP (\d{3})/) || [])[1];
      if (httpSt && isExpectedPairMiss(msg, httpSt)) return null;
      if (httpSt && isExternalAi402(msg, httpSt)) msg = AI_402_MSG;
      /* 忽略无信息量的跨域脚本错误，避免刷屏误报 */
      if (/^script error\.?$/i.test(msg)) msg = '跨域脚本错误（浏览器未提供详情）';
      var kind = input.kind || 'js-error';
      var stack = sanitize(input.stack || '').slice(0, MAX_STACK);
      var module = classifyModule(msg, stack, input.module);
      var at = num(input.at) || Date.now();
      var fp = fingerprint(kind, module, msg);
      var g = null;
      for (var i = 0; i < groups.length; i++) if (groups[i].fp === fp) { g = groups[i]; break; }
      if (g) {
        g.count++; g.lastAt = Math.max(g.lastAt, at); g.lastVersion = VERSION;
        g.countCurrent = (g.countCurrent || 0) + 1;
        if (stack && !g.stack) g.stack = stack;
        var sev = classifySeverity(kind, msg, g.count);
        if (sev === '严重' || (sev === '重要' && g.severity === '一般')) g.severity = sev;
      } else {
        g = { fp: fp, kind: kind, module: module, severity: input.severity || classifySeverity(kind, msg, 1),
          message: msg, stack: stack, count: 1, countCurrent: 1, firstVersion: VERSION, lastVersion: VERSION, firstAt: at, lastAt: at,
          source: sanitize(input.source || '').slice(0, 200) };
        groups.unshift(g);
      }
      groups.sort(function (a, b) { return b.lastAt - a.lastAt; });
      if (groups.length > maxGroups) groups = groups.slice(0, maxGroups);
      /* v3.56 同组高频重复(网络错误)限频:60秒内只计数,落盘/通知降频 */
      var hot = g.count > 1 && at - (g._notifyAt || 0) < 60000 && g.count % 50 !== 0;
      persistThrottled();
      if (!hot) { g._notifyAt = at; notify(); }
      return g;
    }
    /* v3.5 健康按最近 6 小时判定：旧错误不再让顶栏常红；
       严重错误 6 小时内无复现降为警告，24 小时无新问题恢复正常 */
    function health(now) {
      now = now || Date.now();
      var recent = groups.filter(function (g) { return now - g.lastAt < 6 * 3600e3; });
      var day = groups.filter(function (g) { return now - g.lastAt < 24 * 3600e3; });
      var severe = recent.filter(function (g) { return g.severity === '严重'; });
      var important = recent.filter(function (g) { return g.severity === '重要'; });
      var level = severe.length ? 'critical'
        : (important.length || day.some(function (g) { return g.severity === '严重'; })) ? 'warn' : 'ok';
      return { level: level,
        label: level === 'critical' ? '有严重错误' : level === 'warn' ? '有警告' : '正常',
        severe: severe.length, important: important.length,
        recentGroups: recent.length,
        recentCount: recent.reduce(function (a, g) { return a + g.count; }, 0),
        totalGroups: groups.length,
        totalCount: groups.reduce(function (a, g) { return a + g.count; }, 0),
        version: VERSION,
        archivedGroups: archived.length,
        archivedCount: archived.reduce(function (a, g) { return a + g.count; }, 0) };
    }
    function sorted() {
      var rank = { '严重': 3, '重要': 2, '一般': 1 };
      return groups.slice().sort(function (a, b) {
        return (rank[b.severity] - rank[a.severity]) || (b.count - a.count) || (b.lastAt - a.lastAt); });
    }
    /* v3.5 同源网络错误合并展示：按主机+状态类合并，避免清单被限流刷屏 */
    function mergedGroups(list) {
      var out = [], byKey = {};
      list.forEach(function (g) {
        var m = String(g.message).match(/https?:\/\/([^/\s]+)/);
        var st = String(g.message).match(/HTTP (\d{3})/);
        if (g.module !== '网络' || !m) { out.push(g); return; }
        var cls = st ? (st[1] === '429' || st[1] === '418' ? '限流' : 'HTTP ' + st[1]) : '连接失败';
        var key = m[1] + '|' + cls;
        if (!byKey[key]) {
          var copy = {}; for (var k in g) copy[k] = g[k];
          copy.message = '接口' + cls + '合并：' + m[1] + '（含 ' + g.message.replace(/^接口失败 HTTP \d{3}：/, '').replace(/^接口请求失败：/, '') + ' 等）';
          copy.mergedKinds = 1; byKey[key] = copy; out.push(copy);
        } else {
          var t = byKey[key];
          t.count += g.count; t.mergedKinds++;
          t.firstAt = Math.min(t.firstAt, g.firstAt); t.lastAt = Math.max(t.lastAt, g.lastAt);
          if (g.severity === '严重') t.severity = '严重';
        }
      });
      var rank = { '严重': 3, '重要': 2, '一般': 1 };
      return out.sort(function (a, b) {
        return (rank[b.severity] - rank[a.severity]) || (b.count - a.count) || (b.lastAt - a.lastAt); });
    }
    function summarize(now) {
      var allRaw = sorted(), h = health(now);
      /* 已修复且修复版本后未复现：剔除不反馈；本版复现的标注并保留 */
      var fixedExcluded = [];
      var rawList = allRaw.filter(function (g) {
        var fx = fixedMatch(g);
        if (!fx) return true;
        if (verCmp(g.lastVersion || VERSION, fx.fixedIn) >= 0 && g.countCurrent > 0 &&
            verCmp(VERSION, fx.fixedIn) >= 0 && g.firstVersion && verCmp(g.firstVersion, fx.fixedIn) >= 0) {
          g.recurred = true; g.fixedIn = fx.fixedIn; return true; }
        if (verCmp(g.lastVersion || '0', fx.fixedIn) < 0) { fixedExcluded.push(g); return false; }
        g.recurred = true; g.fixedIn = fx.fixedIn; return true;
      });
      var fixedArchived = archived.filter(function (g) { return fixedMatch(g); });
      var list = mergedGroups(rawList);
      var byModule = {};
      list.forEach(function (g) { byModule[g.module] = (byModule[g.module] || 0) + g.count; });
      var topModule = Object.keys(byModule).sort(function (a, b) { return byModule[b] - byModule[a]; })[0];
      var conclusion = !list.length
        ? 'v' + VERSION + ' 本版暂未记录到错误，健康状态正常' +
          (h.archivedCount ? '（旧版遗留 ' + h.archivedGroups + ' 类 ' + h.archivedCount + ' 次已自动归档，不计入本版）' : '') + '。'
        : 'v' + VERSION + ' 本版未修复 ' + rawList.length + ' 类问题（合并展示 ' + list.length + ' 项）、累计 ' + rawList.reduce(function(a,g){return a+g.count;},0) + ' 次，健康状态「' + h.label + '」' +
          (h.archivedCount ? '；旧版遗留 ' + h.archivedGroups + ' 类 ' + h.archivedCount + ' 次已归档不计入' : '') +
          (topModule ? '，最集中在「' + topModule + '」模块（' + byModule[topModule] + ' 次）' : '') +
          (list[0] ? '；最优先处理：[' + list[0].severity + '/' + list[0].module + '] ' + list[0].message : '') + '。';
      return { health: h, conclusion: conclusion, groups: list, rawGroups: rawList, archived: archived.filter(function(g){return !fixedMatch(g);}), fixedArchived: fixedArchived, fixedExcluded: fixedExcluded, byModule: byModule,
        fixOrder: list.map(function (g, i) { return { order: i + 1, severity: g.severity, module: g.module,
          message: g.message, count: g.count, cause: CAUSES[g.module], workaround: WORKAROUNDS[g.module] }; }) };
    }
    return {
      record: record,
      markManual: function (text, at) { return record({ kind: 'manual', module: '界面',
        message: '用户手动标记：' + String(text || '界面/操作有问题'), at: at }); },
      list: function () { return groups.slice(); },
      health: health, summarize: summarize,
      clear: function () { groups = []; archived = []; persist();
        try { storage.setItem(BUG_KEY + '.archive', '[]'); } catch (e) {} notify(); },
      archivedList: function () { return archived.slice(); },
      onChange: function (f) { listeners.push(f); }
    };
  }

  /* ── 加密货币优化总结（纯函数，数据不足明确标注，不编造） ── */
  function buildOptimization(input) {
    input = input || {};
    var symbol = input.symbol || 'BTC';
    var factors = (input.factors || []).filter(function (f) { return f && f.value != null; });
    var allFactors = input.factors || [];
    var consensus = input.consensus || null;
    var paper = input.paper || null;               // paper.getDashboard()
    var cfg = (paper && paper.config) || input.paperConfig || null;
    var largeUsd = num(input.largeUsd);
    var anomalies = input.anomalies || [];
    var missing = [];
    if (!factors.length) missing.push('信号因子（等行情/共识数据返回）');
    if (!consensus) missing.push('聪明钱共识（接口未返回或样本不足，参谋已降级并明示，不编造）');
    if (input.whaleFlow == null) missing.push('大额资金流（暂不可用时用大额成交流替代并标注）');
    if (input.funding == null && input.fundingPct8h == null && input.fundingAnnualizedPct == null) missing.push('资金费率（接口未返回，参谋已降级：不计费率因子、置信度扣分，不编造）');
    if (!paper || !paper.totalTrades) missing.push('模拟盘成交样本（先跑模拟跟单积累）');
    if (!cfg) missing.push('模拟盘参数');
    if (!(input.tickers || []).filter(function (t) { return t && t.change != null; }).length)
      missing.push('多币种行情（无法排行）');
    if (input.liquidation == null) missing.push('清算分布（接口未返回或样本不足）');

    var regime = input.regime || { label: '状态判定中', focus: '等数据返回' };
    var score = num(input.signalScore), risk = num(input.risk), cred = num(input.credibility);
    var dir = score == null ? '方向待判定' : score > 25 ? '偏多' : score < -25 ? '偏空' : '中性/弱信号';
    var headline = symbol + ' 当前「' + regime.label + '」，信号' + dir +
      (score == null ? '' : '（评分 ' + (score > 0 ? '+' : '') + score + '）') +
      (risk == null ? '' : '，风险 ' + risk + '/100') + '。' + (regime.focus || '') + '。';

    /* 强弱排行：强度以 24h 涨跌% 为主（跨币可比的归一化量），绝对成交额只作
       流动性确认且封顶 ±4、方向随涨跌（旧版恒 +12 使大币弱势也被抬高，已改） */
    var ranking = (input.tickers || []).filter(function (t) { return t && t.symbol && t.change != null; })
      .map(function (t) { var liq = t.volume ? clamp(Math.log10(t.volume) - 6, 0, 4) : 0;
        return { symbol: t.symbol, change: t.change, volume: t.volume || null,
          strength: Math.round(clamp(t.change * 4 + (t.change >= 0 ? liq : -liq), -100, 100)) }; })
      .sort(function (a, b) { return b.strength - a.strength; });
    var strong = ranking.slice(0, 5), weak = ranking.slice(-5).reverse();

    /* 一致性 / 冲突 */
    var pos = factors.filter(function (f) { return f.value > 10; });
    var neg = factors.filter(function (f) { return f.value < -10; });
    var consistency = [], conflicts = [];
    if (pos.length && !neg.length) consistency.push('因子同向偏多：' + pos.map(function (f) { return f.name; }).join('、'));
    if (neg.length && !pos.length) consistency.push('因子同向偏空：' + neg.map(function (f) { return f.name; }).join('、'));
    if (pos.length && neg.length) conflicts.push('因子冲突：偏多「' + pos.map(function (f) { return f.name + ' +' + f.value; }).join('、') +
      '」 vs 偏空「' + neg.map(function (f) { return f.name + ' ' + f.value; }).join('、') + '」，已降权：综合分向中性收缩、置信度扣分，方向未确认前仓位权重减半。');
    if (consensus && consensus.whaleLongPct != null && consensus.smartLongPct != null &&
        Math.abs(consensus.whaleLongPct - consensus.smartLongPct) >= 25)
      conflicts.push('巨鲸与聪明钱方向背离（多头占比差 ' +
        Math.abs(consensus.whaleLongPct - consensus.smartLongPct).toFixed(0) + ' 个百分点），共识可信度下调。');
    if (consensus && Math.abs(consensus.score) >= 60)
      consistency.push('聪明钱高度一致（共识 ' + Math.round(consensus.score) + '），一致性过高时防反转。');
    if (!consistency.length && !conflicts.length)
      consistency.push(factors.length ? '因子强度都偏弱，暂无明确一致或冲突。' : '因子数据不足，无法判断一致性。');

    var risks = [];
    if (risk != null && risk >= 65) risks.push('风险评分高（' + risk + '/100）：极端情绪区防反转与连环清算，杠杆降到最低（模拟默认已降至2x、单笔$50），先降杠杆和单笔金额。');
    /* input.funding = Hyperliquid 每小时小数费率；扣 11% 年化基准，
       |偏离年化| > 50 个百分点才提示（年化 >61% 或 <-39%） */
    var fundAnnual = fundingAnnualizedPct(input);
    if (fundAnnual != null && Math.abs(fundAnnual - FUNDING_BASELINE_ANNUAL_PCT) > 50)
      risks.push('资金费率偏离基准（年化约 ' + fundAnnual.toFixed(1) + '%，基准约 11%，8h 约 ' +
        (fundAnnual / (365 * 3)).toFixed(4) + '%）：' +
        (fundAnnual > FUNDING_BASELINE_ANNUAL_PCT ? '多头拥挤，追多成本高。' : '空头拥挤，轧空风险高。'));
    if (anomalies.length >= 4) risks.push('异常异动密集（' + anomalies.length + ' 条）：提醒可能刷屏，参数宜收紧过滤。');
    if (paper && paper.maxDrawdownPct >= 10)
      risks.push('模拟盘最大回撤 ' + paper.maxDrawdownPct.toFixed(1) + '%：先缩仓验证，不要放大。');
    if (paper && paper.totalTrades >= 10 && paper.winRate < 45)
      risks.push('模拟胜率 ' + paper.winRate.toFixed(1) + '%（' + paper.totalTrades + ' 笔）：信号过滤太松或方向判断弱。');
    if (!risks.length) risks.push('暂未触发高风险规则；仍须设止损与单日熔断，合约有爆仓风险。');

    /* 参数建议：只指向模拟盘 / 提醒阈值，绝不指向真实交易参数 */
    var suggestions = [];
    function suggest(id, title, basis, current, proposed, patch, expected, riskNote) {
      suggestions.push({ id: id, title: title, basis: basis, current: current, proposed: proposed,
        apply: patch, expected: expected, risk: riskNote || '模拟参数调整不保证收益，改后先观察样本再决定。' });
    }
    if (cfg) {
      var filters = cfg.filters || {};
      if ((risk != null && risk >= 65) || regime.key === 'volatile' || regime.key === 'extreme') {
        if (cfg.leverage > 2) suggest('paper-leverage', '模拟杠杆上限降到 2x',
          '风险评分/市场状态显示高波动（' + regime.label + (risk == null ? '' : '，风险 ' + risk) + '）',
          cfg.leverage + 'x', '2x', { type: 'paper', patch: { leverage: 2 } },
          '强平距离变远，单笔回撤更可控');
        if (cfg.orderUsd > 50) suggest('paper-size', '模拟单笔金额减半',
          '高波动下先缩仓验证方向', fmtUsd(cfg.orderUsd), fmtUsd(Math.max(10, Math.round(cfg.orderUsd / 2))),
          { type: 'paper', patch: { orderUsd: Math.max(10, Math.round(cfg.orderUsd / 2)) } },
          '同等胜率下回撤幅度约减半');
      }
      /* 胜率调参触发样本量 ≥50 笔（v3.6）：样本不足时胜率噪声大，不据此调参 */
      if (paper && paper.totalTrades >= 50 && paper.winRate < 45) {
        var newWin = Math.min(70, Math.max((filters.minWinRate || 0) + 10, 55));
        if (newWin > (filters.minWinRate || 0)) suggest('paper-minwin', '提高跟单地址胜率门槛',
          '模拟胜率 ' + paper.winRate.toFixed(1) + '%（' + paper.totalTrades + ' 笔）偏低',
          (filters.minWinRate || 0) + '%', newWin + '%',
          { type: 'paper', patch: { filters: Object.assign({}, filters, { minWinRate: newWin }) } },
          '过滤低胜率地址信号，样本质量提高（单量会减少）');
        var newMin = Math.max((filters.minSizeUsd || 0) * 2, 50000);
        if (newMin > (filters.minSizeUsd || 0)) suggest('paper-minsize', '提高信号金额门槛',
          '小额信号噪音多，模拟胜率偏低', fmtUsd(filters.minSizeUsd || 0), fmtUsd(newMin),
          { type: 'paper', patch: { filters: Object.assign({}, filters, { minSizeUsd: newMin }) } },
          '只跟大额信号，减少噪音单');
      }
      if (paper && paper.maxDrawdownPct >= 10 && cfg.stopLossPct >= 5)
        suggest('paper-stop', '模拟止损收紧到 3%',
          '模拟最大回撤 ' + paper.maxDrawdownPct.toFixed(1) + '%', cfg.stopLossPct + '%', '3%',
          { type: 'paper', patch: { stopLossPct: 3 } }, '单笔最大亏损收窄，回撤更可控',
          '止损太紧可能被正常波动扫出，胜率可能下降，需观察。');
      if (!cfg.dailyLossLimit) {
        var dl = paper && paper.equity ? Math.max(20, Math.round(paper.equity * 0.02)) : 100;
        suggest('paper-dailyloss', '给模拟盘设单日亏损熔断',
          '当前模拟单日熔断为 0（不熔断）', '不熔断', fmtUsd(dl) + '/日',
          { type: 'paper', patch: { dailyLossLimit: dl } }, '单日亏到线自动停，避免连亏放大');
      }
      if (paper && paper.totalTrades >= 50 && paper.winRate >= 60 && paper.maxDrawdownPct < 8 &&
          cfg.orderUsd < (cfg.maxOrderUsd || 1000)) {
        var up = Math.min(cfg.maxOrderUsd || 1000, Math.round(cfg.orderUsd * 1.25));
        suggest('paper-size-up', '模拟单笔金额小步上调 25%',
          '模拟胜率 ' + paper.winRate.toFixed(1) + '%（' + paper.totalTrades + ' 笔）、回撤 ' +
            paper.maxDrawdownPct.toFixed(1) + '%，样本初步稳定',
          fmtUsd(cfg.orderUsd), fmtUsd(up), { type: 'paper', patch: { orderUsd: up } },
          '验证放大后是否仍稳定；只动模拟，不动真实',
          '样本仍有限，放大后表现可能变差；不要据此直接上真实资金。');
      }
    }
    if (paper && paper.totalTrades > 0 && paper.totalTrades < 50 && paper.winRate != null &&
        (paper.winRate < 45 || paper.winRate >= 60))
      missing.push('模拟样本 ≥50 笔再据胜率调参（现 ' + paper.totalTrades + ' 笔，暂不调胜率/金额门槛）');
    if (largeUsd != null) {
      if (anomalies.length >= 4 && largeUsd < 800000)
        suggest('alert-large-up', '大额提醒门槛提高一档',
          '异常异动 ' + anomalies.length + ' 条，提醒偏密', fmtUsd(largeUsd), fmtUsd(largeUsd * 2),
          { type: 'reminder', patch: { largeUsd: largeUsd * 2 } }, '减少刷屏，只留更重要的异动');
      else if (!anomalies.length && largeUsd > 800000)
        suggest('alert-large-down', '大额提醒门槛降低一档',
          '当前无异常且门槛偏高，可能漏掉异动', fmtUsd(largeUsd), fmtUsd(Math.max(10000, largeUsd / 2)),
          { type: 'reminder', patch: { largeUsd: Math.max(10000, largeUsd / 2) } }, '更早发现大额资金动作');
    }
    return { symbol: symbol, headline: headline, regime: regime, signalScore: score,
      credibility: cred, risk: risk, factors: allFactors, strong: strong, weak: weak,
      rankingAvailable: ranking.length >= 3, consistency: consistency, conflicts: conflicts,
      risks: risks, suggestions: suggestions, missing: missing,
      paperSummary: paper ? { totalTrades: paper.totalTrades || 0,
        winRate: paper.totalTrades ? paper.winRate : null, totalPnl: paper.totalPnl,
        maxDrawdownPct: paper.maxDrawdownPct, equity: paper.equity,
        worstTrade: paper.totalTrades ? paper.worstTrade : null } : null,
      generatedAt: Date.now() };
  }

  /* ── 导出 Markdown（结构化 + 脱敏 + 给 Amani 的指令清单） ── */
  function metaLines(meta) {
    meta = meta || {};
    return ['- App：链上雷达 ChainRadar v' + (meta.version || VERSION),
      '- 设备/系统：' + sanitize(meta.device || '未知设备'),
      '- 导出时间：' + fmtTime(meta.exportedAt || Date.now()),
      '- 时间范围：' + sanitize(meta.range || '本地记录全部'),
      '- 分析方式：本地规则引擎自动总结（未配置外部 AI 时不联网）',
      '- 脱敏说明：已自动去除 API 密钥、私钥、账号与完整地址'];
  }
  var AMANI_TASKS = ['## 给 Amani 的指令清单',
    '请按以上总结优化下一版本：',
    '1. 先修严重 Bug，再处理重要/一般问题，按建议修复顺序逐项改；',
    '2. 优化参数只应用到模拟盘与提醒阈值，真实交易参数不要自动改，真实下单保持默认关闭、先模拟再测试网；',
    '3. 改完重新打包 Windows 单文件 exe + 安卓 APK，版本号递增；',
    '4. PC 1600x1000 与安卓 412x915 截图自查新页面无重叠、文字可读；',
    '5. 跑现有自测 + 新增模块测试，汇报测试数字、未验证项，不要承诺收益。'];
  function bugMarkdown(store, meta) {
    var s = store.summarize();
    var lines = ['# 链上雷达 App Bug 总结（发给 Amani 优化下一版）', ''].concat(metaLines(meta)).concat([
      '', '## 一句话结论', s.conclusion, '',
      '## 问题清单（按建议修复顺序）']);
    if (!s.groups.length) lines.push('暂无记录到的问题。');
    s.fixOrder.forEach(function (f) {
      var g = s.groups[f.order - 1];
      lines.push(f.order + '. [' + f.severity + ' / ' + f.module + ']' + (g.recurred ? '【修复后复现，v' + g.fixedIn + ' 曾修复】' : '') + ' ' + sanitize(f.message));
      lines.push('   - 次数：' + f.count + '；首次出现版本：v' + (g.firstVersion || '旧版') + '；首次：' + fmtTime(g.firstAt) + '；最近：' + fmtTime(g.lastAt));
      lines.push('   - 可能原因：' + f.cause);
      lines.push('   - 临时绕过：' + f.workaround);
      if (g.stack) lines.push('   - 堆栈摘要：' + sanitize(g.stack.split('\n').slice(0, 3).join(' / ')));
    });
    if (s.archived && s.archived.length) {
      lines.push('', '## 旧版遗留（已归档，不计入本版）',
        '共 ' + s.archived.length + ' 类、' + s.health.archivedCount + ' 次，为升级前旧版本记录；本版未复现的不再算本版问题。');
      s.archived.slice(0, 10).forEach(function (g) {
        lines.push('- [' + g.severity + '/' + g.module + '] ' + sanitize(g.message) +
          ' ×' + g.count + '，最近 ' + fmtTime(g.lastAt) + '（' + (g.legacyVersion || '旧版') + '）'); });
    }
    if (s.fixedArchived && s.fixedArchived.length)
      lines.push('', '## 已修复（不再反馈）', '以下 ' + s.fixedArchived.length +
        ' 类问题已在对应版本修复且修复后未复现，已从本总结剔除，不再反馈。');
    lines.push('', '## 模块分布');
    Object.keys(s.byModule).forEach(function (m) { lines.push('- ' + m + '：' + s.byModule[m] + ' 次'); });
    if (!Object.keys(s.byModule).length) lines.push('- 无');
    return sanitize(lines.concat(['']).concat(AMANI_TASKS).join('\n'));
  }
  function optimizationMarkdown(opt, meta) {
    var lines = ['# 链上雷达加密货币优化总结（发给 Amani 优化下一版）', ''].concat(metaLines(meta)).concat([
      '', '## 市场状态一句话', opt.headline, '',
      '## 信号因子']);
    (opt.factors || []).forEach(function (f) {
      lines.push('- ' + f.name + '：' + (f.value == null ? '暂不可用' : (f.value > 0 ? '+' : '') + f.value) +
        (f.note ? '（' + sanitize(f.note) + '）' : '')); });
    lines.push('', '## 强弱币种排行（24h 涨跌+成交额口径）');
    if (opt.rankingAvailable) {
      lines.push('- 强：' + opt.strong.map(function (t) { return t.symbol + ' ' + t.change.toFixed(2) + '%'; }).join('、'));
      lines.push('- 弱：' + opt.weak.map(function (t) { return t.symbol + ' ' + t.change.toFixed(2) + '%'; }).join('、'));
    } else lines.push('- 数据不足，暂不排行。');
    lines.push('', '## 一致性 / 冲突点');
    opt.consistency.concat(opt.conflicts).forEach(function (x) { lines.push('- ' + sanitize(x)); });
    lines.push('', '## 风险提示');
    opt.risks.forEach(function (x) { lines.push('- ' + sanitize(x)); });
    if (opt.paperSummary) lines.push('', '## 模拟盘表现',
      '- 成交样本：' + opt.paperSummary.totalTrades + ' 笔；胜率：' +
        (opt.paperSummary.winRate == null ? '暂无样本' : opt.paperSummary.winRate.toFixed(1) + '%') +
        '；累计盈亏：' + fmtUsd(opt.paperSummary.totalPnl) +
        '；最大回撤：' + (opt.paperSummary.maxDrawdownPct == null ? '--' : opt.paperSummary.maxDrawdownPct.toFixed(1) + '%'));
    lines.push('', '## 优化建议清单（只应用到模拟/提醒参数）');
    if (!opt.suggestions.length) lines.push('暂无需要调整的参数建议（数据不足或参数已在合理范围）。');
    opt.suggestions.forEach(function (sg, i) {
      lines.push((i + 1) + '. ' + sg.title + '：' + sg.current + ' → ' + sg.proposed);
      lines.push('   - 依据数据：' + sanitize(sg.basis));
      lines.push('   - 建议参数：' + JSON.stringify(sg.apply.patch));
      lines.push('   - 预期改善：' + sanitize(sg.expected));
      lines.push('   - 风险：' + sanitize(sg.risk));
    });
    if (opt.missing.length) { lines.push('', '## 数据不足（未编造）');
      opt.missing.forEach(function (m) { lines.push('- 缺：' + m); }); }
    lines.push('', '> 仅供分析参考，不承诺收益；默认模拟，不要靠交易还债。');
    return sanitize(lines.concat(['']).concat(AMANI_TASKS).join('\n'));
  }


  /* ── 搜索匹配 + 输入法组字守卫（纯函数，可单测） ── */
  var COIN_ALIASES = {
    BTC: ['比特币', 'bitebi', 'bitcoin'], ETH: ['以太坊', 'yitaifang', 'ethereum'],
    SOL: ['索拉纳', 'suolana', 'solana'], DOGE: ['狗狗币', 'gougou', 'dogecoin'],
    XRP: ['瑞波', 'ruibo', 'ripple'], BNB: ['币安币', 'bianbi', 'binance'],
    PEPE: ['佩佩', 'peipei'], HYPE: ['hyperliquid'], ADA: ['艾达', 'aida', 'cardano'],
    LINK: ['链克', 'chainlink'], AVAX: ['雪崩', 'xuebeng', 'avalanche'],
    DOT: ['波卡', 'boka', 'polkadot'], LTC: ['莱特币', 'laite', 'litecoin'],
    BCH: ['比特币现金', 'bitebijinxian', 'bitcoincash'],
    ETC: ['以太坊经典', 'yitaifangjingdian', 'ethereumclassic'],
    UNI: ['uniswap'], ATOM: ['cosmos'],
    NEAR: ['nearprotocol'], ARB: ['arbitrum'], OP: ['optimism'], SUI: ['sui'],
    TON: ['电报币', 'telegram'], TRX: ['波场', 'bochang', 'tron'],
    SHIB: ['柴犬', 'chaiquan', 'shibainu'], WIF: ['dogwifhat'], BONK: ['bonk'],
    FIL: ['文件币', 'filecoin'], XLM: ['恒星币', 'hengxing', 'stellar'],
    HBAR: ['hedera'], ICP: ['互联网计算机', 'internetcomputer']
  };
  function normalizeQuery(q) {
    return String(q == null ? '' : q).trim().toLowerCase().replace(/[\s\-_/]+/g, '');
  }
  function fuzzySubsequence(q, text) {
    var i = 0;
    for (var j = 0; j < text.length && i < q.length; j++) if (text[j] === q[i]) i++;
    return i === q.length;
  }
  /* list: [{symbol,name?}]；中英文/拼音/大小写不敏感，精确>前缀>包含>模糊 */
  function matchSymbols(query, list, limit) {
    var q = normalizeQuery(query);
    var seen = {}, universe = [];
    (list || []).forEach(function (t) {
      var sym = String((t && (t.symbol || t.coin)) || t || '').toUpperCase();
      if (sym && !seen[sym]) { seen[sym] = 1; universe.push({ symbol: sym, name: (t && t.name) || '' }); }
    });
    Object.keys(COIN_ALIASES).forEach(function (sym) {
      if (!seen[sym]) { seen[sym] = 1; universe.push({ symbol: sym, name: COIN_ALIASES[sym][0] }); }
    });
    if (!q) return [];
    var scored = [];
    universe.forEach(function (t) {
      var sym = t.symbol.toLowerCase();
      var aliases = (COIN_ALIASES[t.symbol] || []).map(normalizeQuery);
      var name = normalizeQuery(t.name);
      var score = null;
      if (sym === q || aliases.indexOf(q) >= 0) score = 0;
      else if (sym.indexOf(q) === 0 || aliases.some(function (a) { return a.indexOf(q) === 0; })) score = 1;
      else if (sym.indexOf(q) >= 0 || name.indexOf(q) >= 0 ||
               aliases.some(function (a) { return a.indexOf(q) >= 0; })) score = 2;
      else if (q.length >= 2 && fuzzySubsequence(q, sym)) score = 3;
      if (score != null) scored.push({ symbol: t.symbol, name: t.name, score: score });
    });
    return scored.sort(function (a, b) { return a.score - b.score || a.symbol.length - b.symbol.length; })
      .slice(0, limit || 12);
  }
  function resolveSymbolQuery(query, list) {
    var m = matchSymbols(query, list, 1);
    if (m.length && m[0].score <= 1) return m[0].symbol;
    var raw = String(query || '').trim().toUpperCase();
    return /^[A-Z0-9]{2,15}$/.test(raw) ? raw : (m.length ? m[0].symbol : null);
  }
  /* 组字守卫：compositionstart~end 期间不搜索、不确认；结束后才放行 */
  function createImeGuard() {
    var composing = false;
    return {
      start: function () { composing = true; },
      end: function () { composing = false; },
      isComposing: function (e) {
        return composing || !!(e && (e.isComposing || e.keyCode === 229)); },
      shouldHandleInput: function (e) { return !this.isComposing(e); },
      shouldConfirm: function (e) { return !this.isComposing(e); }
    };
  }


  /* ── 资金费率统一口径（v3.6，全站对齐，app.js 同类阈值须按此改）──
   * Hyperliquid 基准（利息）费率年化约 11%，是中性中心，不是 0：
   *   基准年化 = 11%（百分点）；基准 8h 费率 = 11/(365*3) ≈ 0.01005%；
   *   基准每小时小数费率 = 0.11/(24*365) ≈ 1.2557e-5。
   * 字段口径：funding = Hyperliquid 每小时小数费率（如 1.25e-5）；
   *   fundingPct8h = 8h 费率百分数（如 0.01 表示 0.01%）；
   *   fundingAnnualizedPct = 年化百分数（如 11 表示 11%）。
   * 一律先扣基准再判极端：偏离年化 = fundingAnnualizedPct - 11；
   *   |偏离| > 50 个百分点（年化 >61% 或 <-39%）才算拥挤/极端，
   *   换算每小时小数费率即 funding > 6.96e-5 或 funding < -4.45e-5，
   *   换算 8h 百分数即 fundingPct8h > 0.0557% 或 < -0.0356%。
   * 旧阈值 0.0005 若按每小时小数费率理解相当于年化 438%，恒不触发/口径错，废弃。 */
  var FUNDING_BASELINE_ANNUAL_PCT = 11;
  var FUNDING_BASELINE_8H_PCT = FUNDING_BASELINE_ANNUAL_PCT / (365 * 3); // ≈0.01005 (%/8h)
  var FUNDING_BASELINE_HOURLY = 0.11 / (24 * 365); // ≈1.2557e-5 (小数/小时)
  function fundingAnnualizedPct(t) {
    t = t || {};
    if (t.fundingAnnualizedPct != null && isFinite(t.fundingAnnualizedPct)) return t.fundingAnnualizedPct;
    if (t.fundingPct8h != null && isFinite(t.fundingPct8h)) return t.fundingPct8h * 3 * 365;
    if (t.funding != null && isFinite(t.funding)) return t.funding * 24 * 365 * 100; // funding=每小时小数
    return null;
  }
  /* 费率因子（反向拥挤）：扣基准后线性、封顶 ±16；基准附近 ≈0，不再恒偏空。
     入参为 8h 百分数：score = clamp(-(fund8 - 0.01005) * 160, -16, 16) */
  function fundingFactorScore(fund8Pct) {
    if (fund8Pct == null || !isFinite(fund8Pct)) return null;
    return clampN(-(fund8Pct - FUNDING_BASELINE_8H_PCT) * 160, -16, 16);
  }

  /* ── AI 做多/做空方向评分（行情列表；只用真实字段，缺失不编造） ── */
  function clampN(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  /* v3.7 强度校准：封顶 95，多因子共振才给高分，逆势降强度 */
  function calibrateStrength(score, agreeCount, counterTrend) {
    var raw0 = 50 + Math.abs(score || 0) / 2;
    /* v3.18 强度校准：实盘日志 75-84 区间无区分度（大量信号挤在该段、胜率不随强度升）。
       分段压缩中段：70-85 斜率 0.65（旧78→75、旧85→80），85 以上斜率 1.1 拉开真强信号；
       默认阈值同步 78→76（约等于旧81 的信号质量），中段信号不再冒充强信号。
       回测校验：斜率0.55+阈值78 时60天0笔（过紧），故取0.65+76。 */
    var raw = raw0 <= 70 ? raw0 : raw0 <= 85 ? 70 + (raw0 - 70) * 0.65
      : 79.75 + (raw0 - 85) * 1.1;
    var cap = 95;
    if (agreeCount != null && agreeCount < 3) cap = Math.min(cap, 88);
    if (agreeCount != null && agreeCount < 2) cap = Math.min(cap, 80);
    if (counterTrend) cap = Math.min(cap, 72);
    return Math.round(Math.min(raw, cap));
  }
  function maAt(cs, i, n) { if (i < 0) return null; var a = cs.slice(Math.max(0, i - n + 1), i + 1);
    return a.reduce(function (x, c) { return x + c.close; }, 0) / a.length; }
  /* 趋势状态：强趋势中逆势信号抑制，弱逆势扣分并标注 */
  function trendStateAt(cs, i) {
    var close = cs[i].close, ma5 = maAt(cs, i, 5), ma20 = maAt(cs, i, 20), ma50 = maAt(cs, i, 50);
    var base48 = cs[Math.max(0, i - 48)].close;
    var chg48 = base48 ? (close - base48) / base48 * 100 : 0;
    var strongDown = ma20 != null && ma50 != null && close < ma20 && ma20 < ma50 && chg48 < -15;
    var strongUp = ma20 != null && ma50 != null && close > ma20 && ma20 > ma50 && chg48 > 15;
    return { ma5: ma5, ma20: ma20, ma50: ma50, chg48: chg48, strongDown: strongDown, strongUp: strongUp,
      down: ma20 != null && close < ma20, up: ma20 != null && close > ma20 };
  }
  function adjustForTrend(score, tr, volRatio) {
    if (!tr || !score) return { score: score, counter: false, suppress: false };
    var long = score > 0;
    var counter = long ? tr.down : tr.up;
    if (!counter) return { score: score, counter: false, suppress: false };
    var strong = long ? tr.strongDown : tr.strongUp;
    /* 强趋势逆势：除非放量 1.8 倍且收复 MA5，否则不标（暴跌中反弹不给做多高分） */
    var reclaim = long ? (tr.ma5 != null && arguments[3] != null && arguments[3] > tr.ma5)
                       : (tr.ma5 != null && arguments[3] != null && arguments[3] < tr.ma5);
    if (strong && !(volRatio > 1.8 && reclaim)) return { score: 0, counter: true, suppress: true };
    return { score: score - (long ? 22 : -22), counter: true, suppress: false };
  }
  /* v3.27：旧追涨评分降为影子对照（shadow）——只作对照标注/记录，
     不再决定自动模拟下单（见 createAutoSim 的 legacySignalOrder，默认关）。
     新决策唯一出口是 decision-core.js 的 decide()，默认弃权。 */
  var SHADOW_LABEL = '影子对照（旧追涨评分，不决定下单）';
  function scoreDirection(t) {
    t = t || {};
    var change = t.change != null ? t.change : t.change24hPct;
    if (t.price == null || change == null || !isFinite(change))
      return { direction: '数据不足', strength: null, score: null, factors: [],
        shadow: true, shadowLabel: SHADOW_LABEL,
        note: '缺少最新价或 24h 涨跌数据，暂不判断方向。' };
    var factors = [];
    var mom = clampN(change * 4, -48, 48);
    factors.push({ label: '24h 动量', value: (change >= 0 ? '+' : '') + change.toFixed(2) + '%',
      contribution: Math.round(mom),
      basis: change >= 3 ? '涨幅明显，趋势偏多' : change <= -3 ? '跌幅明显，趋势偏空'
        : Math.abs(change) < 1 ? '涨跌很小，方向不明确' : '小幅' + (change > 0 ? '上涨' : '下跌') });
    /* 量能：优先相对量能（volumeRatio/relVolume=当前量÷自身均量，跨币可比）；
       只有绝对成交额时仅作流动性确认、封顶 ±6，且按动量幅度缩放
       （min(1,|change|/2)），大币微涨不再靠绝对量凑出做多分。 */
    var vol = t.volume != null ? t.volume : t.volume24hUsd;
    var relVol = t.volumeRatio != null ? t.volumeRatio
      : t.relVolume != null ? t.relVolume
      : (vol != null && t.volumeAvgUsd > 0 ? vol / t.volumeAvgUsd : null);
    if (relVol != null && isFinite(relVol) && relVol > 0) {
      var relScore = clampN((relVol - 1) * 5, -4, 8) * (change >= 0 ? 1 : -1);
      factors.push({ label: '相对量能', value: relVol.toFixed(2) + 'x 均量',
        contribution: Math.round(relScore),
        basis: relVol >= 1.5 ? '放量，动量有量能确认' : relVol < 0.7 ? '缩量，动量可信度打折' : '量能接近均量' });
    } else if (vol != null && vol > 0) {
      var liqScore = clampN((Math.log10(vol) - 6) * 1.5, 0, 6) *
        Math.min(1, Math.abs(change) / 2) * (change >= 0 ? 1 : -1);
      factors.push({ label: '成交额流动性（封顶）', value: fmtUsd(vol), contribution: Math.round(liqScore),
        basis: '绝对成交额只确认流动性、封顶±6，不作跨币强度比较' });
    }
    /* fundingPct8h=8h百分数；funding=Hyperliquid 每小时小数费率（×8×100 转 8h%）。
       扣基准 0.01005%/8h（年化11%）后再计分，基准附近贡献≈0。 */
    var fundAnnual2 = fundingAnnualizedPct(t);
    var fund8 = fundAnnual2 != null ? fundAnnual2 / (365 * 3) : null;
    if (fund8 != null && isFinite(fund8)) {
      var fScore = fundingFactorScore(fund8);
      var fundDev8 = fund8 - FUNDING_BASELINE_8H_PCT;
      factors.push({ label: '资金费率（8h，扣基准）', value: fund8.toFixed(4) + '%',
        contribution: Math.round(fScore),
        basis: fundDev8 > 0.04 ? '多头付费明显高于基准，拥挤时防回调'
          : fundDev8 < -0.04 ? '空头付费明显低于基准，空头拥挤防轧空' : '费率在基准附近，中性' });
    }
    if (t.premiumPct != null && isFinite(t.premiumPct)) {
      var pScore = clampN(t.premiumPct * 30, -10, 10);
      factors.push({ label: '合约溢价', value: t.premiumPct.toFixed(3) + '%', contribution: Math.round(pScore),
        basis: t.premiumPct > 0.05 ? '合约价高于现货，买盘积极' : t.premiumPct < -0.05 ? '合约折价，卖压偏重' : '溢价中性' });
    }
    if (t.high != null && t.low != null && t.high > t.low && t.price != null) {
      var pos = (t.price - t.low) / (t.high - t.low);
      var rScore = clampN((pos - 0.5) * 24, -12, 12);
      factors.push({ label: '日内区间位置', value: Math.round(pos * 100) + '%',
        contribution: Math.round(rScore),
        basis: pos > 0.8 ? '接近日内高点，强势但追高风险大' : pos < 0.2 ? '接近日内低点，弱势' : '区间中部' });
    }
    var score = clampN(factors.reduce(function (a, f) { return a + f.contribution; }, 0) + _publicBias, -100, 100);
    /* 动量最低幅度门槛：|24h涨跌| < 1.5% 不判方向（防大币微涨/微跌被量能、
       区间位置等凑成做多/做空）；评分阈值仍 ±18。 */
    var MIN_MOMENTUM_PCT = 1.5;
    var momentumOk = Math.abs(change) >= MIN_MOMENTUM_PCT;
    var direction = !momentumOk ? '中性' : score >= 18 ? '做多' : score <= -18 ? '做空' : '中性';
    return { direction: direction, score: Math.round(score),
      shadow: true, shadowLabel: SHADOW_LABEL,
      /* 强度归一化：score 各分量均为 %/相对量口径且封顶，strength=50+|score|/2
         （59~100），跨币可比；绝对成交额不进强度排序（仅封顶流动性分）。 */
      strength: direction === '中性' ? null : calibrateStrength(score, factors.filter(function(f){return Math.sign(f.contribution)===Math.sign(score)&&f.contribution!==0;}).length, false),
      momentumPct: change, minMomentumPct: MIN_MOMENTUM_PCT,
      note: !momentumOk ? '24h 涨跌幅度 ' + Math.abs(change).toFixed(2) + '% < ' + MIN_MOMENTUM_PCT +
        '% 最低动量门槛，判中性（评分仅供参考）。' : undefined,
      factors: factors,
      invalidation: direction === '做多' ? '跌回 24h 涨幅归零附近、或资金费率冲高后价格滞涨，偏多判断失效。'
        : direction === '做空' ? '反弹收复 24h 跌幅大半、或空头费率极端后放量拉升，偏空判断失效。'
        : '中性不展开分析，等涨跌与量能给出明确方向再看。' };
  }
  function sortByDirection(rows, mode) {
    /* v3.5 预计算每行评分一次，避免排序比较里重复算数千次（长任务卡顿） */
    var scored = rows.map(function (r) {
      var s = scoreDirection(r);
      return { r: r, v: s.score == null ? -999 : (mode === 'short' ? -s.score : s.score) };
    });
    /* 同分按 |24h涨跌%| 排（跨币可比），不用绝对成交额，避免大币恒靠前 */
    scored.sort(function (a, b) { return b.v - a.v ||
      Math.abs(b.r.change != null ? b.r.change : b.r.change24hPct || 0) -
      Math.abs(a.r.change != null ? a.r.change : a.r.change24hPct || 0); });
    return scored.map(function (x) { return x.r; });
  }

  /* ── v3.11 行情组合筛选（纯逻辑）：AI强度+成交量+涨跌幅+交易所+自选
     自由搭配，组间 AND、组内（交易所）OR；条件可保存（调用方持久化）。
     filter: {dir:'all|long|short|both', minStrength, minVolumeUsd,
              changeMin, changeMax, exchanges:[], watchOnly} */
  function normalizeComboFilter(f) {
    f = f || {};
    var numOr = function (v, d) { var n = Number(v); return isFinite(n) ? n : d; };
    return {
      dir: ['long', 'short', 'both'].indexOf(f.dir) >= 0 ? f.dir : 'all',
      minStrength: Math.max(0, Math.min(95, numOr(f.minStrength, 0))),
      minVolumeUsd: Math.max(0, numOr(f.minVolumeUsd, 0)),
      changeMin: f.changeMin == null || f.changeMin === '' ? null : numOr(f.changeMin, null),
      changeMax: f.changeMax == null || f.changeMax === '' ? null : numOr(f.changeMax, null),
      exchanges: Array.isArray(f.exchanges) ? f.exchanges.filter(Boolean) : [],
      watchOnly: !!f.watchOnly
    };
  }
  function comboFilterActiveCount(f) {
    f = normalizeComboFilter(f);
    var n = 0;
    if (f.dir !== 'all') n++;
    if (f.minStrength > 0) n++;
    if (f.minVolumeUsd > 0) n++;
    if (f.changeMin != null || f.changeMax != null) n++;
    if (f.exchanges.length) n++;
    if (f.watchOnly) n++;
    return n;
  }
  function applyComboFilter(rows, filter, watchlist) {
    var f = normalizeComboFilter(filter);
    if (!comboFilterActiveCount(f)) return (rows || []).slice();
    var watch = {};
    (watchlist || []).forEach(function (s) { watch[String(s).toUpperCase()] = 1; });
    return (rows || []).filter(function (r) {
      if (f.watchOnly && !watch[String(r.symbol || '').toUpperCase()]) return false;
      if (f.exchanges.length) {
        var src = String(r.source || '');
        var hit = f.exchanges.some(function (ex) { return src.indexOf(ex) === 0; });
        if (!hit) return false;
      }
      var vol = r.volume != null ? r.volume : r.volume24hUsd;
      if (f.minVolumeUsd > 0 && !(vol != null && vol >= f.minVolumeUsd)) return false;
      var chg = r.change != null ? r.change : r.change24hPct;
      if (f.changeMin != null && !(chg != null && chg >= f.changeMin)) return false;
      if (f.changeMax != null && !(chg != null && chg <= f.changeMax)) return false;
      if (f.dir !== 'all' || f.minStrength > 0) {
        var ai = scoreDirection(r);
        if (f.dir === 'long' && ai.direction !== '做多') return false;
        if (f.dir === 'short' && ai.direction !== '做空') return false;
        if (f.dir === 'both' && ai.direction !== '做多' && ai.direction !== '做空') return false;
        if (f.minStrength > 0 && !(ai.strength != null && ai.strength >= f.minStrength)) return false;
      }
      return true;
    });
  }
  function describeComboFilter(f) {
    f = normalizeComboFilter(f);
    var parts = [];
    if (f.dir === 'long') parts.push('做多');
    if (f.dir === 'short') parts.push('做空');
    if (f.dir === 'both') parts.push('多空明确');
    if (f.minStrength > 0) parts.push('强度≥' + f.minStrength);
    if (f.minVolumeUsd > 0) parts.push('24h量≥' + fmtUsd(f.minVolumeUsd));
    if (f.changeMin != null) parts.push('涨跌≥' + f.changeMin + '%');
    if (f.changeMax != null) parts.push('涨跌≤' + f.changeMax + '%');
    if (f.exchanges.length) parts.push(f.exchanges.join('/'));
    if (f.watchOnly) parts.push('仅自选');
    return parts.length ? parts.join(' · ') : '无筛选';
  }

  /* ── v3.11 试用 + 打赏解锁（纯逻辑）──
     试用 3 天，之后打赏 1U以上金额随意（至少1U）（Tron TRC20）解锁正常使用。
     打赏是自愿支持开发、非投资、不承诺收益。解锁为本机标记；
     链上校验查 TronGrid 公开接口该地址在试用开始前 1 小时之后的
     USDT 入账（防旧入账误解锁所有人；换设备需重新打赏/校验）。
     不锁数据导出与 Bug 反馈。 */
  var TIP_ADDRESS = 'TN26N48huM9Lmtsz5xscjYGPAADaAvAHsZ';
  var TIP_MIN_USDT = 1;
  var TIP_USDT_CONTRACT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
  var TRIAL_DAYS = 3;
  /* 测试解锁密码的 SHA-256（明文不进代码/开源包，作者另行保管） */
  var TIP_PASSWORD_SHA256 = '0b9170e244366beb02ce6ac76f8137456be717aee39f3a49c77bcdebaccf4d54';
  function trialStatus(now, firstSeenAt, unlockedAt) {
    now = now || Date.now();
    if (unlockedAt) return { phase: 'unlocked', msLeft: 0, daysLeft: 0 };
    var start = firstSeenAt || now;
    var end = start + TRIAL_DAYS * 86400000;
    if (now < end) return { phase: 'trial', msLeft: end - now,
      daysLeft: Math.ceil((end - now) / 86400000), trialEndAt: end };
    return { phase: 'expired', msLeft: 0, daysLeft: 0, trialEndAt: end };
  }
  /* 解析 TronGrid /v1/accounts/{addr}/transactions/trc20 返回，
     统计 sinceMs 之后入账本地址的 USDT 总额（最小单位 6 位小数）。 */
  function parseTronUsdtIncoming(json, address, sinceMs) {
    var list = json && Array.isArray(json.data) ? json.data : [];
    var total = 0, txs = [];
    list.forEach(function (t) {
      if (!t || t.to !== address) return;
      var info = t.token_info || {};
      if (info.contract_address && info.contract_address !== TIP_USDT_CONTRACT) return;
      if (info.symbol && info.symbol !== 'USDT') return;
      var ts = Number(t.block_timestamp) || 0;
      if (sinceMs && ts && ts < sinceMs) return;
      var dec = info.decimals != null ? Number(info.decimals) : 6;
      var amt = Number(t.value) / Math.pow(10, isFinite(dec) ? dec : 6);
      if (!isFinite(amt) || amt <= 0) return;
      total += amt;
      txs.push({ txid: t.transaction_id || null, amount: amt, at: ts || null, from: t.from || null });
    });
    return { totalUsdt: total, txs: txs, enough: total >= TIP_MIN_USDT };
  }

  /* ── 浏览器运行时收集 ── */
  var store = createBugStore(defaultStorage());
  function installCollectors() {
    if (typeof window === 'undefined' || installCollectors._done) return;
    installCollectors._done = true;
    window.addEventListener('error', function (e) {
      var target = e && e.target;
      if (target && target !== window && (target.tagName === 'SCRIPT' || target.tagName === 'LINK' || target.tagName === 'IMG')) {
        store.record({ kind: 'resource', module: '网络',
          message: '资源加载失败：' + (target.src || target.href || target.tagName) });
        return;
      }
      store.record({ kind: 'js-error', message: (e && e.message) || '未知 JS 错误',
        stack: e && e.error && e.error.stack, source: e && e.filename });
    }, true);
    window.addEventListener('unhandledrejection', function (e) {
      var r = e && e.reason;
      store.record({ kind: 'unhandled-rejection',
        message: '未处理 Promise 拒绝：' + ((r && r.message) || r || '未知原因'),
        stack: r && r.stack });
    });
    window.addEventListener('offline', function () {
      store.record({ kind: 'connection', module: '网络', message: '设备网络断开（offline）' }); });
    window.addEventListener('online', function () {
      store.record({ kind: 'connection', module: '网络', severity: '一般', message: '设备网络已恢复（online）' }); });
    /* 长任务卡顿（支持的浏览器/WebView 才有） */
    try {
      if (typeof PerformanceObserver !== 'undefined') {
        var po = new PerformanceObserver(function (list) {
          list.getEntries().forEach(function (en) {
            if (en.duration >= 350) store.record({ kind: 'longtask', module: '界面',
              message: '渲染长任务卡顿（' + (en.duration >= 800 ? '800ms以上' : '350-800ms') + '）' });
          });
        });
        po.observe({ entryTypes: ['longtask'] });
      }
    } catch (e) {}
    /* fetch 失败/超时：只记主机+路径+状态，绝不记请求头/密钥 */
    try {
      if (typeof window.fetch === 'function' && !window.fetch._crWrapped) {
        var origFetch = window.fetch;
        var wrapped = function (input, init) {
          var url = '';
          try { url = typeof input === 'string' ? input : (input && input.url) || ''; } catch (e) {}
          var safeUrl = sanitize(url).split('?')[0].slice(0, 160);
          var t0 = Date.now();
          return origFetch.apply(this, arguments).then(function (res) {
            var dt = Date.now() - t0;
            if (res && !res.ok) {
              /* v3.63：MEXC klines/Gate candlesticks 400 无此交易对预期补位，不记Bug */
              if (isExpectedPairMiss(url, res.status)) { /* 豁免，不记录 */ }
              /* v3.63：外部 AI 402 只记一次组（record 内归一合并） */
              else if (isExternalAi402(url, res.status)) store.record({ kind: 'api', module: '网络',
                message: AI_402_MSG });
              /* v3.51：Binance 400 -1121是无此交易对（已缓存降级），不记Bug */
              else if (res.status === 400 && /binance\.(com|vision)/.test(url) && res.clone) {
                res.clone().json().then(function (j) {
                  if (Number(j && j.code) !== -1121) store.record({ kind: 'api', module: '网络',
                    message: '接口失败 HTTP ' + res.status + '：' + safeUrl });
                }).catch(function () { store.record({ kind: 'api', module: '网络',
                  message: '接口失败 HTTP ' + res.status + '：' + safeUrl }); });
              } else store.record({ kind: 'api', module: '网络',
                message: '接口失败 HTTP ' + res.status + '：' + safeUrl });
            }
            else if (dt >= 15000) store.record({ kind: 'api', module: '网络', severity: '一般',
              message: '接口响应慢 ' + Math.round(dt / 1000) + 's：' + safeUrl });
            return res;
          }, function (err) {
            if (!err || err.name !== 'AbortError') store.record({ kind: 'api', module: '网络',
              message: '接口请求失败：' + safeUrl + '（' + ((err && err.message) || err) + '）' });
            throw err;
          });
        };
        wrapped._crWrapped = true;
        window.fetch = wrapped;
      }
    } catch (e) {}
    /* WebSocket 状态（CRWS 加载后绑定；本文件先加载故轮询等待） */
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      if (window.CRWS && window.CRWS.on) {
        clearInterval(timer);
        var lastState = {}, lastLogAt = {}; /* v3.51 WS抖动日志冷却：同源同状态10分钟最多记1条，防closed/degraded刷屏 */
        window.CRWS.on('status', function (ev) {
          if (!ev) return;
          var key = ev.source || 'ws';
          if (lastState[key] === ev.state) return;
          lastState[key] = ev.state;
          if ((ev.state === 'closed' || ev.state === 'degraded' || ev.state === 'error') &&
              Date.now() - (lastLogAt[key + ev.state] || 0) > 10 * 60 * 1000) {
            lastLogAt[key + ev.state] = Date.now();
            store.record({ kind: 'connection', module: '网络',
              message: '数据连接断开/降级：' + key + ' ' + ev.state + (ev.note ? '（' + ev.note + '）' : '') }); }
          else if (ev.state === 'open' && tries > 1)
            store.record({ kind: 'connection', module: '网络', severity: '一般',
              message: '数据连接已恢复：' + key });
        });
        window.CRWS.on('error', function (ev) {
          var _ek = 'err' + ((ev && ev.source) || '');
          if (Date.now() - (lastLogAt[_ek] || 0) < 10 * 60 * 1000) return;
          lastLogAt[_ek] = Date.now();
          store.record({ kind: 'connection', module: '网络',
            message: '数据连接错误：' + ((ev && (ev.source + ' ' + (ev.message || ''))) || '未知') });
        });
      } else if (tries > 50) clearInterval(timer);
    }, 500);
  }
  installCollectors();


  /* ── v3.2 外部 AI 服务商预置（OpenAI 兼容；地址以各官方文档为准） ── */
  var AI_PROVIDERS = [
    { id: 'deepseek', name: 'DeepSeek', url: 'https://api.deepseek.com', model: 'deepseek-chat', note: '官方地址 api.deepseek.com' },
    { id: 'openai', name: 'OpenAI', url: 'https://api.openai.com/v1', model: 'gpt-4o-mini', note: '官方地址 api.openai.com/v1' },
    { id: 'qwen', name: '通义千问（兼容模式）', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', note: '阿里云百炼兼容模式地址' },
    { id: 'moonshot', name: 'Kimi / Moonshot', url: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k', note: 'Moonshot 官方地址' },
    { id: 'zhipu', name: '智谱 GLM', url: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash', note: '智谱开放平台地址' },
    { id: 'siliconflow', name: '硅基流动', url: 'https://api.siliconflow.cn/v1', model: 'deepseek-ai/DeepSeek-V3', note: '硅基流动官方地址' },
    { id: 'custom', name: '自定义', url: '', model: '', note: '手动填任意 OpenAI 兼容地址' }
  ];
  function aiProviderById(id) {
    for (var i = 0; i < AI_PROVIDERS.length; i++) if (AI_PROVIDERS[i].id === id) return AI_PROVIDERS[i];
    return null;
  }
  function aiProviderByUrl(url) {
    var u = String(url || '').replace(/\/+$/, '');
    for (var i = 0; i < AI_PROVIDERS.length; i++)
      if (AI_PROVIDERS[i].url && AI_PROVIDERS[i].url === u) return AI_PROVIDERS[i];
    return null;
  }
  function modelsUrl(base) {
    var u = String(base || '').trim().replace(/\/+$/, '');
    if (!u) return '';
    if (/\/models$/.test(u)) return u;
    if (/\/chat\/completions$/.test(u)) return u.replace(/\/chat\/completions$/, '/models');
    return u + '/models';
  }
  function parseModelList(data) {
    var arr = Array.isArray(data) ? data : (data && (data.data || data.models)) || [];
    var seen = {}, out = [];
    arr.forEach(function (m) {
      var id = typeof m === 'string' ? m : (m && (m.id || m.name || m.model));
      if (id && !seen[id]) { seen[id] = 1; out.push(String(id)); }
    });
    return out.sort();
  }
  function modelListError(status, err) {
    if (status === 401 || status === 403) return '密钥不对或无权限（HTTP ' + status + '），检查密钥后重试，或手动填模型名。';
    if (status === 404) return '该服务不支持模型列表接口（HTTP 404），请手动填模型名。';
    if (status === 429) return '请求太频繁或额度不足（HTTP 429），稍后再试或手动填模型名。';
    if (status) return '获取失败（HTTP ' + status + '），检查 API 地址，或手动填模型名。';
    return '网络连不上该服务（' + ((err && err.message) || err || '未知错误') + '），检查网络/地址，或手动填模型名。';
  }
  /* 用本机密钥请求 /models；fetchFn 可注入做 mock 测试。密钥只进请求头，不落日志。 */
  function fetchModelList(opts) {
    opts = opts || {};
    var url = modelsUrl(opts.url);
    if (!url) return Promise.resolve({ ok: false, models: [], error: '先选服务商或填 API 地址。' });
    if (!opts.key) return Promise.resolve({ ok: false, models: [], error: '先填密钥再获取模型列表（密钥只存本机）。' });
    var f = opts.fetchFn || (typeof fetch !== 'undefined' ? fetch : null);
    if (!f) return Promise.resolve({ ok: false, models: [], error: '当前环境不支持联网请求，请手动填模型名。' });
    var ctrl = null, timer = null, init = { method: 'GET',
      headers: { 'Authorization': 'Bearer ' + opts.key } };
    try { ctrl = new AbortController(); init.signal = ctrl.signal;
      timer = setTimeout(function () { ctrl.abort(); }, opts.timeoutMs || 15000); } catch (e) {}
    return f(url, init).then(function (res) {
      if (timer) clearTimeout(timer);
      if (!res.ok) return { ok: false, models: [], error: modelListError(res.status) };
      return res.json().then(function (data) {
        var models = parseModelList(data);
        return models.length ? { ok: true, models: models }
          : { ok: false, models: [], error: '该服务没返回模型列表，请手动填模型名。' };
      }, function () { return { ok: false, models: [], error: '返回内容看不懂，请手动填模型名。' }; });
    }, function (err) {
      if (timer) clearTimeout(timer);
      return { ok: false, models: [], error: modelListError(0, err) };
    });
  }

  /* ── v3.2 自选增删（纯函数，撤销恢复原位置） ── */
  function removeWatchSymbol(list, sym) {
    var arr = Array.isArray(list) ? list.slice() : [];
    var i = arr.indexOf(sym);
    if (i < 0) return { list: arr, removed: null, index: -1 };
    arr.splice(i, 1);
    return { list: arr, removed: sym, index: i };
  }
  function undoRemoveWatch(list, removed, index) {
    var arr = Array.isArray(list) ? list.slice() : [];
    if (!removed || arr.indexOf(removed) >= 0) return arr;
    arr.splice(Math.max(0, Math.min(index == null ? arr.length : index, arr.length)), 0, removed);
    return arr;
  }

  /* ── v3.2 K线 AI 买卖/多空标记：滚动动量+量能确认，与行情 scoreDirection 同口径阈值 ──
   * candles: [{time,open,high,low,close,volume}]；中性不标；仅供参考不承诺收益。 */
  function chartSignalMarkers(candles, opts) {
    opts = opts || {};
    var cs = (Array.isArray(candles) ? candles : []).filter(function (c) {
      return c && c.close != null && isFinite(c.close); });
    if (cs.length < 30) return [];
    var look = opts.lookback || 12, spacing = opts.spacing || 10, maxN = opts.max || 10;
    var vols = cs.map(function (c) { return c.volume || 0; }).filter(function (v) { return v > 0; })
      .sort(function (a, b) { return a - b; });
    var medVol = vols.length ? vols[Math.floor(vols.length / 2)] : 0;
    var out = [], lastIdx = -999;
    for (var i = look; i < cs.length; i++) {
      var base = cs[i - look].close;
      if (!base) continue;
      var chg = (cs[i].close - base) / base * 100;
      var volRatio = medVol > 0 && cs[i].volume ? cs[i].volume / medVol : 1;
      var rawScore = clampN(chg * 6 + (volRatio > 1.4 ? (chg >= 0 ? 8 : -8) : 0), -100, 100);
      var adj = adjustForTrend(rawScore, trendStateAt(cs, i), volRatio, cs[i].close);
      if (adj.suppress) continue;
      var score = adj.score;
      var direction = score >= 30 ? '做多' : score <= -30 ? '做空' : '中性';
      if (direction === '中性') continue;
      if (i - lastIdx < spacing && out.length) {
        var prev = out[out.length - 1];
        if (prev.direction === direction && Math.abs(score) <= Math.abs(prev.score)) continue;
        if (prev.direction === direction) out.pop(); else continue;
      }
      lastIdx = i;
      var strength = calibrateStrength(score, volRatio > 1.4 ? 3 : 2, adj.counter);
      out.push({
        counterTrend: adj.counter,
        time: cs[i].time != null ? cs[i].time : cs[i].t,
        price: direction === '做多' ? cs[i].low : cs[i].high,
        side: direction === '做多' ? 'buy' : 'sell',
        kind: 'ai-signal', direction: direction, strength: strength, score: Math.round(score),
        label: (adj.counter ? '逆势·' : '') + (direction === '做多' ? '买入·做多 ' : '卖出·做空 ') + strength,
        detail: '近 ' + look + ' 根K线涨跌 ' + (chg >= 0 ? '+' : '') + chg.toFixed(2) + '%，量能为中位量 ' +
          volRatio.toFixed(2) + ' 倍，综合评分 ' + Math.round(score) + '（-100空~+100多），强度 ' + strength + '/100。' +
          (direction === '做多' ? '失效：跌破信号K线低点且放量，偏多判断作废。'
            : '失效：突破信号K线高点且放量，偏空判断作废。') +
          'AI 提示仅供参考、不承诺收益，默认模拟，先模拟再测试网。'
      });
    }
    return out.slice(-maxN);
  }

  /* ── v3.2 自动模拟下单（纯模拟，绝不连真实资金；默认关） ── */
  var AUTOSIM_KEY = 'chainradar.autosim.v1';
  function defaultAutoSimConfig() {
    /* v3.14：v3.12 优化总结模拟胜率 6.5%（31笔）。根因：24h动量追涨入场+
       信号消失即平仓来回摩擦（手续费+滑点每笔约$0.6）+止损3%保证金=1%价格太紧。
       新默认：阈值78、止损6%/止盈12%保证金、最多2仓、入场确认60秒、
       最小持仓30分钟（信号消失类）、同币平仓后冷却30分钟、24h涨跌>18%不追。 */
    /* v3.23：Chen 17:43 总结模拟33笔胜率12.1%累计+$6、PHB极端情绪风险67。
       信号过滤收紧：阈值76→80、单笔$100→$50、杠杆3x→2x、确认60→120秒
       （做空180秒）、追涨过滤18%→12%、同币每日2→1次。只动模拟/提醒，
       真实参数不自动改、真实默认关。 */
    /* v3.26：Chen 25笔胜率40%亏-$7.36；做空13笔30.8%亏-$10.57、做多12笔50%盈+$3.21；
       SKYAI1 9笔22.2%亏-$17（多为12-24/25旧参数重复进出+短持仓止损）；
       强度75-84占24笔、85+仅1笔（中段无区分度）。旧样本多旧参数，不可过度调参，
       只做有界收紧+结构性熔断（回测 tools/backtest-v326.js 多策略对照选参）：
       做空阈值+4→+6（76+6=82）、做空确认180→240秒、止损6→8%/止盈12→16%（保证金口径，2x下价格3%→4%，少被噪声扫损，盈亏比仍1:2；
       追涨保持15%——回测收至12%会杀掉强度窗口内的正常单）、
       强度分层仓位（<80半仓/80-84七成半/85+全仓，中段信号先降敞口不硬堵）、
       同币连亏2笔黑名单冷却48h、30分钟内快速止损同币冷却24h、
       同方向连亏3笔暂停该方向12h、流动性/24h振幅/资金费率拥挤硬过滤、
       浮盈达5%保证金后保本止损、信号强度跌破阈值-10早退（exitBand20→10）、持仓48h时间止损。真实默认关、默认模拟、不承诺收益。 */
    /* v3.27：legacySignalOrder 默认关——旧追涨评分只做影子对照记录，
       不再触发自动模拟开仓；已有持仓的止损/止盈/信号消失平仓照常。
       仅当用户显式开启（本字段或首页三屏开关 __CR_LEGACY_ORDER__）
       才恢复旧评分模拟下单（仍纯模拟，真实默认关不变）。 */
    return { enabled: false, legacySignalOrder: false, threshold: 76, amountUsd: 50, leverage: 2,
      stopLossPct: 8, takeProfitPct: 16, maxPositions: 2, direction: 'both', feeRate: 0.0005,
      dailyLossLimitUsd: 500, stopCooldownMs: 14400000, slippageBps: 5, fundingRate8h: 0.0001,
      confirmMs: 120000, minHoldMs: 3600000, reentryCooldownMs: 14400000,
      maxChasePct: 15, exitBand: 10, cfgVer: 326,
      shortThresholdBonus: 6, shortConfirmMs: 240000, maxPerSymbolPerDay: 1,
      lossCooldownMs: 0, /* v3.32 亏损冷却退役 */
      /* v3.26 结构性熔断/过滤（0=关对应项） */
      symbolLossStreakLimit: 0, symbolBlacklistMs: 0, /* v3.32 拉黑退役：禁止靠拉黑美化胜率 */
      fastStopMs: 1800000, fastStopCooldownMs: 0, /* v3.32 快速止损冷却退役 */
      dirLossStreakLimit: 0, dirPauseMs: 0, /* v3.32 连亏暂停退役 */
      minVolumeUsd: 2000000, maxRangePct: 25, maxFundingCrowdPct8h: 0.1,
      breakevenAtPct: 5, maxHoldMs: 172800000, tierSizing: true,
      stopLossBasis: 'margin-pct' }; /* 止损/止盈为保证金口径%（价格变动%×杠杆） */
  }

  /* 结果回馈校准（本地）：按最近成交胜率/方向/强度桶调有效阈值，
     有界偏移，不改用户设定值；样本不足不调。 */
  function learnedThresholdOffset(trades, at) {
    /* v3.26 只看最近14天成交：旧亏损永久抬阈值会让系统停摆（回测实测），过期自动解除 */
    var tr = (trades || []).filter(function (x) { return !at || !x.closeAt || at - x.closeAt <= 1209600000; }).slice(-50);
    if (tr.length < 10) return 0;
    var wins = tr.filter(function (x) { return x.pnl > 0; }).length;
    var wr = wins / tr.length * 100;
    if (wr < 25) return 6;
    if (wr < 35) return 4;
    if (wr < 45) return 2;
    if (wr > 65 && tr.length >= 30) return -2;
    return 0;
  }
  function directionOffset(trades, direction, at) {
    var tr = (trades || []).filter(function (x) { return x.direction === direction &&
      (!at || !x.closeAt || at - x.closeAt <= 1209600000); }).slice(-30);
    if (tr.length < 8) return 0;
    var wr = tr.filter(function (x) { return x.pnl > 0; }).length / tr.length * 100;
    var net = tr.reduce(function (a, x) { return a + (x.pnl || 0); }, 0);
    var off = wr < 25 ? 4 : wr < 35 ? 2 : 0;
    /* v3.26：胜率<40%且该方向净亏至少+2——做空样本30.8%/净亏即命中；
       只抬有效阈值不改用户设定，样本回升自动解除。回测发现叠加到+4会把
       有效阈值推到80（校准后几乎无信号、系统停摆），故不叠加、总偏移另封顶。 */
    if (wr < 40 && net < 0) off = Math.max(off, 2);
    return off;
  }
  /* v3.26 同币自适应：该币最近>=3笔胜率<34%且净亏，阈值+4（与连亏黑名单叠加但有界） */
  function symbolOffset(trades, symbol, at) {
    var tr = (trades || []).filter(function (x) { return x.symbol === symbol &&
      (!at || !x.closeAt || at - x.closeAt <= 1209600000); }).slice(-10);
    if (tr.length < 3) return 0;
    var wr = tr.filter(function (x) { return x.pnl > 0; }).length / tr.length * 100;
    var net = tr.reduce(function (a, x) { return a + (x.pnl || 0); }, 0);
    return (wr < 34 && net < 0) ? 4 : 0;
  }
  /* v3.26 强度分层仓位：中段信号(75-84占绝大多数且无区分度)先降敞口 */
  function tierScale(strength, enabled) {
    if (enabled === false || strength == null) return 1;
    return strength >= 85 ? 1 : strength >= 80 ? 0.75 : 0.5;
  }
  /* 公开信息聚合偏置：公告/快讯方向按可信度加权、时间衰减，封顶±5分，
     只作弱因子，不单独触发方向。 */
  var _publicBias = 0;
  function ingestPublicSignals(items, now) {
    now = now || Date.now();
    var sum = 0, wsum = 0;
    (items || []).forEach(function (it) {
      if (!it) return;
      var side = it.side === '利多' || it.side === 'long' || it.direction === '做多' ? 1
        : it.side === '利空' || it.side === 'short' || it.direction === '做空' ? -1 : 0;
      if (!side) return;
      var cred = Math.max(0, Math.min(100, it.credibility == null ? 60 : it.credibility)) / 100;
      var ageH = Math.max(0, (now - (it.time || it.ts || now)) / 3600000);
      var w = cred * Math.pow(0.5, ageH / 12);
      sum += side * w; wsum += w;
    });
    _publicBias = wsum ? Math.round(clampN(sum / wsum * 5, -5, 5)) : 0;
    return _publicBias;
  }
  function publicBias() { return _publicBias; }

  /* 市场状态自适应参数：趋势顺势、震荡收紧、极端降杠杆缩仓 */
  function regimeParams(key) {
    if (key === 'extreme') return { key: key, thresholdAdd: 6, amountScale: 0.5, leverageCap: 1, confirmScale: 2, label: '极端情绪：阈值+6、单笔减半、杠杆≤1x、确认翻倍' };
    if (key === 'volatile') return { key: key, thresholdAdd: 3, amountScale: 0.7, leverageCap: 2, confirmScale: 1.5, label: '高波动：阈值+3、单笔七成、杠杆≤2x' };
    if (key === 'range') return { key: key, thresholdAdd: 2, amountScale: 0.8, leverageCap: 2, confirmScale: 1.5, label: '震荡：阈值+2、高抛低吸小仓' };
    return { key: 'trend', thresholdAdd: 0, amountScale: 1, leverageCap: 3, confirmScale: 1, label: '趋势：顺势标准参数' };
  }
  function createAutoSim(storage, key) {
    storage = storage || defaultStorage(); key = key || AUTOSIM_KEY;
    var st;
    try { st = JSON.parse(storage.getItem(key) || 'null'); } catch (e) { st = null; }
    if (!st || !st.config) st = { config: defaultAutoSimConfig(), positions: [], trades: [], equity: 10000, peak: 10000, curve: [] };
    var rawCfgVer = st.config.cfgVer;
    st.config = Object.assign(defaultAutoSimConfig(), st.config);
    if (!st.cooldowns) st.cooldowns = {};
    if (!st.pending) st.pending = {};
    if (!Array.isArray(st.shadowLog)) st.shadowLog = []; /* v3.27 影子对照记录 */
    /* v3.14 一次性迁移：旧默认参数（阈值70/止损3/止盈6）升级为新默认，保留开关/金额/方向 */
    if (rawCfgVer === 323) { /* v3.26 迁移：只升级仍等于旧默认的值，用户改过的保留 */
      if (st.config.shortThresholdBonus === 4) st.config.shortThresholdBonus = 6;
      if (st.config.shortConfirmMs === 180000) st.config.shortConfirmMs = 240000;
      if (st.config.stopLossPct === 6 && st.config.takeProfitPct === 12) {
        st.config.stopLossPct = 8; st.config.takeProfitPct = 16; }
      if (st.config.exitBand === 20) st.config.exitBand = 10; /* 信号转弱早退（回测两半段转正） */
      st.config.cfgVer = 326;
    } else if (rawCfgVer === 316) { /* v3.23 迁移：旧默认才收紧，用户改过的保留 */
      if (st.config.amountUsd === 100) st.config.amountUsd = 50;
      if (st.config.leverage === 3) st.config.leverage = 2;
      if (st.config.confirmMs === 60000) st.config.confirmMs = 120000;
      if (st.config.shortConfirmMs === 120000) st.config.shortConfirmMs = 180000;
      if (st.config.maxChasePct === 18) st.config.maxChasePct = 15;
      if (st.config.maxPerSymbolPerDay === 2) st.config.maxPerSymbolPerDay = 1;
      st.config.cfgVer = 326;
    } else if (rawCfgVer !== 326) {
      var keep = { enabled: st.config.enabled, amountUsd: st.config.amountUsd,
        direction: st.config.direction, leverage: st.config.leverage };
      if (rawCfgVer === 313) { /* v3.18 迁移保留用户已调参数，只升级保护项 */
        keep.threshold = st.config.threshold === 78 ? 76 : st.config.threshold; /* 旧默认78随校准同步76 */ keep.stopLossPct = st.config.stopLossPct;
        keep.takeProfitPct = st.config.takeProfitPct; keep.maxPositions = st.config.maxPositions;
      }
      st.config = Object.assign(defaultAutoSimConfig(), keep);
    }
    function clampCfg(c) { /* v3.6 钳制：杠杆≤20、单笔≤$100000、止损≤50%保证金、止盈≤500% */
      c.threshold = clampN(c.threshold, 50, 99);
      c.maxPositions = Math.max(1, Math.min(20, c.maxPositions | 0));
      c.leverage = clampN(c.leverage, 1, 20);
      c.amountUsd = clampN(c.amountUsd, 1, 100000);
      c.stopLossPct = clampN(c.stopLossPct, 0, 50);
      c.takeProfitPct = clampN(c.takeProfitPct, 0, 500);
      c.dailyLossLimitUsd = clampN(c.dailyLossLimitUsd, 0, 100000);
      c.stopCooldownMs = clampN(c.stopCooldownMs, 0, 86400000);
      c.confirmMs = clampN(c.confirmMs == null ? 60000 : c.confirmMs, 0, 3600000);
      c.minHoldMs = clampN(c.minHoldMs == null ? 1800000 : c.minHoldMs, 0, 86400000);
      c.reentryCooldownMs = clampN(c.reentryCooldownMs == null ? 1800000 : c.reentryCooldownMs, 0, 86400000);
      c.maxChasePct = clampN(c.maxChasePct == null ? 18 : c.maxChasePct, 1, 1000);
      c.exitBand = clampN(c.exitBand == null ? 10 : c.exitBand, 0, 50);
      c.shortThresholdBonus = clampN(c.shortThresholdBonus == null ? 4 : c.shortThresholdBonus, 0, 20);
      c.shortConfirmMs = clampN(c.shortConfirmMs == null ? 120000 : c.shortConfirmMs, 0, 3600000);
      c.maxPerSymbolPerDay = Math.max(1, Math.min(20, (c.maxPerSymbolPerDay == null ? 2 : c.maxPerSymbolPerDay) | 0));
      c.lossCooldownMs = 0; /* v3.32 亏损冷却退役，旧配置强制清零 */
      c.symbolLossStreakLimit = 0; /* v3.32 拉黑退役，旧配置强制清零 */
      c.symbolBlacklistMs = 0;
      c.fastStopMs = clampN(c.fastStopMs == null ? 1800000 : c.fastStopMs, 0, 86400000);
      c.fastStopCooldownMs = 0;
      c.dirLossStreakLimit = 0; /* v3.32 连亏暂停退役 */
      c.dirPauseMs = 0;
      c.minVolumeUsd = clampN(c.minVolumeUsd == null ? 2000000 : c.minVolumeUsd, 0, 1e12);
      c.maxRangePct = clampN(c.maxRangePct == null ? 25 : c.maxRangePct, 0, 1000);
      c.maxFundingCrowdPct8h = clampN(c.maxFundingCrowdPct8h == null ? 0.1 : c.maxFundingCrowdPct8h, 0, 10);
      c.breakevenAtPct = clampN(c.breakevenAtPct == null ? 5 : c.breakevenAtPct, 0, 500);
      c.maxHoldMs = clampN(c.maxHoldMs == null ? 172800000 : c.maxHoldMs, 0, 2592000000);
      c.tierSizing = c.tierSizing !== false;
      c.legacySignalOrder = c.legacySignalOrder === true; /* v3.27 默认关，只认显式 true */
      c.cfgVer = 326;
      c.stopLossBasis = 'margin-pct';
      return c;
    }
    clampCfg(st.config);
    function saveSt() { try { storage.setItem(key, JSON.stringify(st)); } catch (e) {} }
    /* v3.26 平仓后统一记冷却截止时间：基础4h/亏损8h；30分钟内快速止损24h；
       同币连亏达限（默认2笔）黑名单48h。取最长者，until 前不进该币。 */
    function recordCooldown(pos, rec, at) {
      var ms = Math.max(st.config.stopCooldownMs || 0, st.config.reentryCooldownMs || 0,
        rec.pnl <= 0 ? (st.config.lossCooldownMs || 0) : 0);
      var why = rec.pnl <= 0 ? '亏损冷却' : '平仓冷却';
      if (rec.pnl <= 0 && /止损/.test(rec.reason || '') &&
          rec.holdMs != null && rec.holdMs <= (st.config.fastStopMs || 0) &&
          (st.config.fastStopCooldownMs || 0) > ms) {
        ms = st.config.fastStopCooldownMs; why = '快速止损冷却24h'; }
      var lim = st.config.symbolLossStreakLimit || 0;
      if (lim > 0 && rec.pnl <= 0) {
        var mine = st.trades.filter(function (x) { return x.symbol === pos.symbol; })
          .sort(function (a, b) { return b.closeAt - a.closeAt; });
        var streak = 0;
        for (var i = 0; i < mine.length && mine[i].pnl <= 0; i++) streak++;
        if (streak >= lim && (st.config.symbolBlacklistMs || 0) > ms) {
          ms = st.config.symbolBlacklistMs; why = '同币连亏' + streak + '笔黑名单冷却48h'; }
      }
      st.cooldowns[pos.symbol] = { at: at, loss: rec.pnl <= 0, until: at + ms, why: why };
      return st.cooldowns[pos.symbol];
    }
    function cooldownUntil(symbol, at) {
      var cd = st.cooldowns[symbol]; if (!cd) return 0;
      if (typeof cd === 'object' && cd.until) return cd.until;
      var cdAt = typeof cd === 'object' ? cd.at : cd;
      var ms = Math.max(st.config.stopCooldownMs || 0, st.config.reentryCooldownMs || 0,
        cd && cd.loss ? (st.config.lossCooldownMs || 0) : 0);
      return cdAt ? cdAt + ms : 0;
    }
    /* v3.26 方向熔断：该方向最近连亏达限（默认3笔）且最后一笔在暂停窗内 → 暂停该方向 */
    function directionPaused(direction, at) {
      var lim = st.config.dirLossStreakLimit || 0;
      if (lim <= 0 || !(st.config.dirPauseMs > 0)) return false;
      var mine = st.trades.filter(function (x) { return x.direction === direction; })
        .sort(function (a, b) { return b.closeAt - a.closeAt; });
      if (mine.length < lim) return false;
      for (var i = 0; i < lim; i++) if (mine[i].pnl > 0) return false;
      return at - mine[0].closeAt < st.config.dirPauseMs;
    }
    function pnlOf(pos, price, at) {
      var move = pos.direction === '做多' ? (price - pos.entry) / pos.entry : (pos.entry - price) / pos.entry;
      var notional = pos.amountUsd * pos.leverage;
      var slip = notional * (st.config.slippageBps || 0) / 10000 * 2; /* 入场+出场各 5bps */
      var holdMs = Math.max(0, (at || Date.now()) - (pos.openAt || at || Date.now()));
      var funding = notional * (st.config.fundingRate8h || 0) * (holdMs / (8 * 3600000));
      var pnl = notional * move - notional * (st.config.feeRate || 0) * 2 - slip - funding;
      return Math.max(pnl, -pos.amountUsd); /* v3.6 模拟强平封顶：亏损不超过保证金 */
    }
    function close(pos, price, reason, at) {
      var pnl = pnlOf(pos, price, at);
      var rec = { symbol: pos.symbol, direction: pos.direction, strength: pos.strength,
        entry: pos.entry, exit: price, amountUsd: pos.amountUsd, leverage: pos.leverage,
        openAt: pos.openAt, closeAt: at, holdMs: at - pos.openAt, pnl: Math.round(pnl * 100) / 100,
        reason: reason };
      st.trades.push(rec); if (st.trades.length > logCap(800)) st.trades = st.trades.slice(-logCap(800));
      st.equity = Math.round((st.equity + pnl) * 100) / 100;
      if (st.equity > st.peak) st.peak = st.equity;
      st.curve.push({ t: at, equity: st.equity }); if (st.curve.length > logCap(500)) st.curve = st.curve.slice(-logCap(500));
      st.positions = st.positions.filter(function (x) { return x !== pos; });
      return rec;
    }
    return {
      config: function () { return Object.assign({}, st.config); },
      setConfig: function (cfg) { st.config = clampCfg(Object.assign(defaultAutoSimConfig(), st.config, cfg || {}));
        saveSt(); return this.config(); },
      positions: function () { return st.positions.slice(); },
      trades: function () { return st.trades.slice(); },
      /* tickers: [{symbol,price,change,volume,...}]；返回本轮开平事件 */
      tick: function (tickers, at, opts) {
        at = at || Date.now();
        var events = [], bySym = {};
        (tickers || []).forEach(function (t) { if (t && t.symbol) bySym[t.symbol] = t; });
        if (!st.config.enabled) return events;
        st.positions.slice().forEach(function (pos) {
          var t = bySym[pos.symbol]; if (!t || !(t.price > 0)) return;
          var ai = scoreDirection(t);
          var movePct = (pos.direction === '做多' ? (t.price - pos.entry) : (pos.entry - t.price)) / pos.entry * 100 * pos.leverage;
          if (pos.peakMovePct == null || movePct > pos.peakMovePct) pos.peakMovePct = movePct;
          var reason = null;
          if (st.config.stopLossPct > 0 && movePct <= -st.config.stopLossPct) reason = '触发止损';
          else if (st.config.takeProfitPct > 0 && movePct >= st.config.takeProfitPct) reason = '触发止盈';
          /* v3.26 保本止损：浮盈曾达 breakevenAtPct（默认5%保证金）后
             回落到保本线（+0.3%覆盖费用滑点）即离场，赢单不拖成亏单。 */
          else if (st.config.breakevenAtPct > 0 && pos.peakMovePct >= st.config.breakevenAtPct &&
                   movePct <= 0.3) reason = '保本止损（浮盈回落）';
          else if (st.config.maxHoldMs > 0 && at - pos.openAt >= st.config.maxHoldMs) reason = '持仓超时离场（48h）';
          else if (ai.direction !== '中性' && ai.direction !== '数据不足' && ai.direction !== pos.direction &&
                   ai.strength >= st.config.threshold) reason = '信号反向';
          else if ((ai.direction === '中性' || ai.direction === '数据不足' ||
                   (ai.strength != null && ai.strength < st.config.threshold - (st.config.exitBand || 20))) &&
                   at - pos.openAt >= (st.config.minHoldMs || 0)) reason = '信号消失';
          if (reason) {
            /* v3.18 止损/止盈按触发价封顶结算（模拟止损单）：App 关闭/价格跳空/
               检查间隔导致现价远超止损时，亏损封顶在止损价，不再出现止损6%却亏71%保证金。
               真实交易跳空仍可能超止损，此封顶仅模拟口径。 */
            var exitPx = t.price;
            if (reason === '触发止损' && st.config.stopLossPct > 0) {
              var slMove = st.config.stopLossPct / 100 / pos.leverage;
              exitPx = pos.direction === '做多' ? pos.entry * (1 - slMove) : pos.entry * (1 + slMove);
              if (Math.abs(t.price - exitPx) / pos.entry > 0.001) reason = '触发止损（按止损价封顶结算）';
            } else if (reason === '触发止盈' && st.config.takeProfitPct > 0) {
              var tpMove = st.config.takeProfitPct / 100 / pos.leverage;
              exitPx = pos.direction === '做多' ? pos.entry * (1 + tpMove) : pos.entry * (1 - tpMove);
            } else if (reason === '保本止损（浮盈回落）') {
              var beMove = 0.3 / 100 / pos.leverage; /* 保本线止损单封顶结算（模拟口径） */
              exitPx = pos.direction === '做多' ? pos.entry * (1 + beMove) : pos.entry * (1 - beMove);
              if ((pos.direction === '做多' && t.price > exitPx) ||
                  (pos.direction === '做空' && t.price < exitPx)) exitPx = t.price;
            }
            var rec = close(pos, exitPx, reason, at);
            recordCooldown(pos, rec, at);
            events.push({ type: 'close', trade: rec }); }
        });
        var dayStart = new Date(at); dayStart.setHours(0, 0, 0, 0);
        var dayPnl = st.trades.filter(function (x) { return x.closeAt >= dayStart.getTime(); })
          .reduce(function (a, x) { return a + x.pnl; }, 0);
        var dailyHalted = st.config.dailyLossLimitUsd > 0 && dayPnl <= -st.config.dailyLossLimitUsd;
        if (dailyHalted) { if (events.length) saveSt(); return events; } /* v3.6 单日熔断停进单 */
        var cands = (tickers || []).map(function (t) { return { t: t, ai: scoreDirection(t) }; })
          .filter(function (x) { var rp = regimeParams(opts && opts.regime);
            var adapt = Math.min(4, learnedThresholdOffset(st.trades, at) +
              directionOffset(st.trades, x.ai.direction, at) + symbolOffset(st.trades, x.t.symbol, at));
            var th = st.config.threshold + rp.thresholdAdd + adapt +
              (x.ai.direction === '做空' ? (st.config.shortThresholdBonus || 0) : 0);
            return x.ai.strength != null && x.ai.strength >= th &&
            !directionPaused(x.ai.direction, at) &&
            (st.config.direction === 'both' || x.ai.direction === st.config.direction); })
          .filter(function (x) { /* v3.14 追涨杀跌过滤：24h已涨跌>18%不再追，日内极端位置不追 */
            var chg = x.t.change != null ? x.t.change : x.t.change24hPct;
            if (chg != null && Math.abs(chg) > (st.config.maxChasePct || 18)) return false;
            if (x.t.high > x.t.low && x.t.price > 0) {
              var rp = (x.t.price - x.t.low) / (x.t.high - x.t.low);
              if (x.ai.direction === '做多' && rp > 0.95 && chg > 10) return false;
              if (x.ai.direction === '做空' && rp < 0.05 && chg < -10) return false;
              /* v3.26 振幅过滤：24h振幅>25%为极端波动小币，噪声扫损重，不进 */
              if (st.config.maxRangePct > 0 &&
                  (x.t.high - x.t.low) / x.t.price * 100 > st.config.maxRangePct) return false;
            }
            /* v3.26 流动性过滤：24h成交额已知且<$2M不进（滑点/操纵风险）；缺数据不误杀 */
            var volUsd = x.t.volume != null ? x.t.volume : x.t.volume24hUsd;
            if (st.config.minVolumeUsd > 0 && volUsd != null && volUsd < st.config.minVolumeUsd) return false;
            /* v3.26 资金费率拥挤硬过滤：做多遇多头极端付费/做空遇空头极端付费不追 */
            var f8 = x.t.fundingPct8h != null ? x.t.fundingPct8h
              : (x.t.funding != null ? x.t.funding * 8 * 100 : null);
            if (st.config.maxFundingCrowdPct8h > 0 && f8 != null) {
              if (x.ai.direction === '做多' && f8 > st.config.maxFundingCrowdPct8h) return false;
              if (x.ai.direction === '做空' && f8 < -st.config.maxFundingCrowdPct8h) return false;
            }
            return true; })
          .sort(function (a, b) { return b.ai.strength - a.ai.strength; });
        cands = cands.filter(function (x) {
          if (cooldownUntil(x.t.symbol, at) > at) return false;
          var todayN = st.trades.filter(function (y) {
              return y.symbol === x.t.symbol && y.openAt >= dayStart.getTime(); }).length +
            st.positions.filter(function (y) {
              return y.symbol === x.t.symbol && y.openAt >= dayStart.getTime(); }).length;
          return todayN < (st.config.maxPerSymbolPerDay || 2);
        });
        /* v3.14 入场确认：信号须持续 confirmMs 才开仓，滤掉闪烁信号 */
        var candKeys = {};
        cands.forEach(function (x) { var k = x.t.symbol + '|' + x.ai.direction; candKeys[k] = 1;
          if (!st.pending[k]) st.pending[k] = at; });
        Object.keys(st.pending).forEach(function (k) { if (!candKeys[k]) delete st.pending[k]; });
        cands = cands.filter(function (x) {
          var need = x.ai.direction === '做空'
            ? Math.max(st.config.confirmMs || 0, st.config.shortConfirmMs || 0)
            : (st.config.confirmMs || 0);
          return at - (st.pending[x.t.symbol + '|' + x.ai.direction] || at) >= need * regimeParams(opts && opts.regime).confirmScale; });
        /* v3.27 影子对照拦截：旧信号下单开关默认关时，确认后的候选只记
           shadowLog（同币同向 30 分钟节流、上限 200 条）供与新决策对照，
           不开仓；平仓/止损逻辑在上方已照常执行，模拟日志保留。 */
        var legacyOn = st.config.legacySignalOrder === true ||
          (typeof global !== 'undefined' && global.__CR_LEGACY_ORDER__ === true);
        if (!legacyOn) {
          cands.forEach(function (x) {
            if (!(x.t.price > 0)) return;
            var last = null;
            for (var j = st.shadowLog.length - 1; j >= 0; j--) {
              if (st.shadowLog[j].symbol === x.t.symbol &&
                  st.shadowLog[j].direction === x.ai.direction) { last = st.shadowLog[j]; break; }
            }
            if (last && at - last.at < 1800000) return;
            var rec = { at: at, symbol: x.t.symbol, direction: x.ai.direction,
              strength: x.ai.strength, price: x.t.price,
              note: '影子对照（旧追涨评分，未下单）' };
            st.shadowLog.push(rec);
            if (st.shadowLog.length > logCap(200)) st.shadowLog = st.shadowLog.slice(-logCap(200));
            events.push({ type: 'shadow', shadow: rec });
          });
          if (events.length) saveSt();
          return events;
        }
        for (var i = 0; i < cands.length && st.positions.length < st.config.maxPositions; i++) {
          var c = cands[i];
          if (st.positions.some(function (x) { return x.symbol === c.t.symbol; })) continue;
          if (cooldownUntil(c.t.symbol, at) > at) continue; /* 冷却/快速止损/连亏黑名单未到期 */
          var todayEntries = st.trades.filter(function (x) {
              return x.symbol === c.t.symbol && x.openAt >= dayStart.getTime(); }).length +
            st.positions.filter(function (x) {
              return x.symbol === c.t.symbol && x.openAt >= dayStart.getTime(); }).length;
          if (todayEntries >= (st.config.maxPerSymbolPerDay || 2)) continue; /* 同币每日限次 */
          if (!(c.t.price > 0)) continue;
          var tier = tierScale(c.ai.strength, st.config.tierSizing);
          var pos = { symbol: c.t.symbol, direction: c.ai.direction, strength: c.ai.strength,
            entry: c.t.price, tierScale: tier, peakMovePct: 0,
            amountUsd: Math.max(1, Math.round(st.config.amountUsd * regimeParams(opts && opts.regime).amountScale * tier)), leverage: Math.min(st.config.leverage, regimeParams(opts && opts.regime).leverageCap), openAt: at };
          st.positions.push(pos);
          events.push({ type: 'open', position: Object.assign({}, pos) });
        }
        if (events.length) saveSt();
        return events;
      },
      /* v3.18 高频止损检查：只平仓不进单，App 每2秒用已有行情调用；
         开App/回前台先调用结算过期持仓（按止损价封顶）。 */
      checkStops: function (tickers, at) {
        at = at || Date.now();
        var events = [], bySym = {};
        (tickers || []).forEach(function (x) { if (x && x.symbol) bySym[x.symbol] = x; });
        st.positions.slice().forEach(function (pos) {
          var tk = bySym[pos.symbol]; if (!tk || !(tk.price > 0)) return;
          var movePct = (pos.direction === '做多' ? (tk.price - pos.entry) : (pos.entry - tk.price)) / pos.entry * 100 * pos.leverage;
          if (pos.peakMovePct == null || movePct > pos.peakMovePct) pos.peakMovePct = movePct;
          var reason = null, exitPx = tk.price;
          if (st.config.stopLossPct > 0 && movePct <= -st.config.stopLossPct) {
            reason = '触发止损（按止损价封顶结算）';
            var slM = st.config.stopLossPct / 100 / pos.leverage;
            exitPx = pos.direction === '做多' ? pos.entry * (1 - slM) : pos.entry * (1 + slM);
          } else if (st.config.takeProfitPct > 0 && movePct >= st.config.takeProfitPct) {
            reason = '触发止盈';
            var tpM = st.config.takeProfitPct / 100 / pos.leverage;
            exitPx = pos.direction === '做多' ? pos.entry * (1 + tpM) : pos.entry * (1 - tpM);
          } else if (st.config.breakevenAtPct > 0 && pos.peakMovePct >= st.config.breakevenAtPct &&
                     movePct <= 0.3) {
            reason = '保本止损（浮盈回落）';
            var beM = 0.3 / 100 / pos.leverage;
            exitPx = pos.direction === '做多' ? pos.entry * (1 + beM) : pos.entry * (1 - beM);
            if ((pos.direction === '做多' && tk.price > exitPx) ||
                (pos.direction === '做空' && tk.price < exitPx)) exitPx = tk.price;
          } else if (st.config.maxHoldMs > 0 && at - pos.openAt >= st.config.maxHoldMs) {
            reason = '持仓超时离场（48h）';
          }
          if (reason) { var rec = close(pos, exitPx, reason, at);
            recordCooldown(pos, rec, at);
            events.push({ type: 'close', trade: rec }); }
        });
        if (events.length) saveSt();
        return events;
      },
      closeAll: function (tickers, at) {
        var bySym = {}; (tickers || []).forEach(function (t) { bySym[t.symbol] = t; });
        var out = st.positions.slice().map(function (pos) {
          var t = bySym[pos.symbol];
          var r = close(pos, t && t.price > 0 ? t.price : pos.entry, '手动全平', at || Date.now());
          recordCooldown(pos, r, at || Date.now()); return r; });
        saveSt(); return out;
      },
      stats: function () {
        var tr = st.trades, wins = tr.filter(function (x) { return x.pnl > 0; });
        var losses = tr.filter(function (x) { return x.pnl <= 0; });
        var grossWin = wins.reduce(function (a, x) { return a + x.pnl; }, 0);
        var grossLoss = Math.abs(losses.reduce(function (a, x) { return a + x.pnl; }, 0));
        function group(fn) { var g = {};
          tr.forEach(function (x) { var k = fn(x); g[k] = g[k] || { n: 0, wins: 0, pnl: 0 };
            g[k].n++; if (x.pnl > 0) g[k].wins++; g[k].pnl += x.pnl; });
          Object.keys(g).forEach(function (k) { g[k].winRate = g[k].n ? Math.round(g[k].wins / g[k].n * 1000) / 10 : 0;
            g[k].pnl = Math.round(g[k].pnl * 100) / 100; });
          return g; }
        var peak = 10000, maxDD = 0, eq = 10000;
        tr.forEach(function (x) { eq += x.pnl; if (eq > peak) peak = eq;
          maxDD = Math.max(maxDD, peak > 0 ? (peak - eq) / peak * 100 : 0); });
        return { total: tr.length, wins: wins.length,
          winRate: tr.length ? Math.round(wins.length / tr.length * 1000) / 10 : 0,
          totalPnl: Math.round(tr.reduce(function (a, x) { return a + x.pnl; }, 0) * 100) / 100,
          profitFactor: grossLoss > 0 ? Math.round(grossWin / grossLoss * 100) / 100 : (grossWin > 0 ? null : 0),
          maxDrawdownPct: Math.round(maxDD * 100) / 100, equity: st.equity, curve: (st.curve || []).slice(),
          bySymbol: group(function (x) { return x.symbol; }),
          byDirection: group(function (x) { return x.direction; }),
          shadowCount: (st.shadowLog || []).length,
          legacySignalOrder: st.config.legacySignalOrder === true,
          byStrength: group(function (x) { return x.strength >= 85 ? '85+' : x.strength >= 75 ? '75-84' : x.strength >= 65 ? '65-74' : '<65'; }) };
      },
      clear: function () { st.positions = []; st.trades = []; st.equity = 10000; st.peak = 10000; st.curve = []; st.cooldowns = {}; st.pending = {}; st.shadowLog = []; saveSt(); },
      markdown: function (meta) {
        meta = meta || {}; var s = this.stats(), c = st.config;
        function grp(title, g) { var ks = Object.keys(g);
          return '### ' + title + '\n' + (ks.length ? ks.map(function (k) {
            return '- ' + k + '：' + g[k].n + ' 笔，胜率 ' + g[k].winRate + '%，盈亏 $' + g[k].pnl; }).join('\n') : '- 暂无') + '\n'; }
        return '# 链上雷达自动模拟下单 · 日志与胜率反馈\n\n' +
          '- App：链上雷达 ChainRadar v' + VERSION + '\n- 设备/系统：' + sanitize(meta.device || '未提供') +
          '\n- 导出时间：' + fmtTime(meta.exportedAt || Date.now()) +
          '\n- 说明：纯模拟，不连真实资金；自动模拟不等于真实收益，过去胜率不保证未来。\n\n' +
          '## 参数设置\n- 强度阈值：' + c.threshold + '\n- 单笔模拟金额：$' + c.amountUsd +
          '\n- 模拟杠杆：' + c.leverage + 'x\n- 止损/止盈：' + c.stopLossPct + '% / ' + c.takeProfitPct +
          '%\n- 最多持仓：' + c.maxPositions + '\n- 方向：' + c.direction +
          '\n- 保护（v3.26）：做空阈值+' + (c.shortThresholdBonus || 0) + '、同币每日最多' +
          (c.maxPerSymbolPerDay || 2) + '次、亏损冷却/快速止损冷却已退役、同币连亏' +
          (c.symbolLossStreakLimit || 0) + '笔黑名单48h（v3.32已退役=0）、同方向连亏暂停（已退役=0）、强度分层仓位(<80半仓/80-84七成半/85+全仓)、流动性/振幅/费率拥挤过滤、' +
          '保本止损、48h时间止损、止损按止损价封顶结算（模拟口径，真实跳空可能超止损）。' +
          '亏损全部计入成绩单，不美化；不承诺收益。\n' +
          '- v3.27 影子对照：旧追涨评分下单开关' + (c.legacySignalOrder ? '已开启（旧评分模拟下单）' : '默认关（只记录对照、不下单）') +
          '，影子记录 ' + (st.shadowLog || []).length + ' 条；新决策默认弃权、仅模拟。\n\n' +
          '## 胜率总结\n- 总笔数：' + s.total + '\n- 胜率：' + s.winRate + '%（' + s.wins + ' 胜）' +
          '\n- 总盈亏：$' + s.totalPnl + '\n- 盈亏比：' + (s.profitFactor == null ? '无亏损单' : s.profitFactor) +
          '\n- 最大回撤：' + s.maxDrawdownPct + '%\n- 模拟权益：$' + s.equity + '\n\n' +
          grp('按币种', s.bySymbol) + '\n' + grp('按方向', s.byDirection) + '\n' + grp('按强度区间', s.byStrength) +
          '\n## 最近交易日志\n' + (st.trades.slice(-50).map(function (x) {
            return '- ' + fmtTime(x.closeAt) + ' ' + x.symbol + ' ' + x.direction + ' 强度' + x.strength +
              ' 入' + x.entry + ' 出' + x.exit + ' 盈亏$' + x.pnl + ' 持仓' + Math.round(x.holdMs / 60000) + '分钟 ' + x.reason;
          }).join('\n') || '- 暂无') +
          '\n\n## 给 Amani 的指令清单\n请按以上模拟胜率反馈优化信号阈值与参数（阈值/止损止盈/方向过滤），' +
          '改完打包 Windows 单文件 exe + 安卓 APK 并截图自查；真实下单保持默认关闭、默认模拟。\n';
      }
    };
  }


  /* ── v3.3 K线优化版块：做多/做空时机标注（突破阈值那根K线才标，看得出「什么时候」） ──
   * 与行情 scoreDirection / 自动模拟同口径：强度=50+|score|/2，中性/数据不足不标。
   * 历史标注保留并回看之后走势（outcome），仅供复盘、非收益承诺。 */
  var INDICATOR_PRESETS = {
    trend: { label: '趋势跟随', indicators: ['MA', 'BOLL', 'VOL', 'VWAP'] },
    momentum: { label: '动量突破', indicators: ['EMA', 'VOL', 'RSI', 'VWAP'] },
    volume: { label: '量价确认', indicators: ['VWAP', 'VOL', 'BOLL'] },
    clean: { label: '极简看盘', indicators: ['VOL'] }
  };
  function timingScoreAt(cs, i, look, medVol) {
    var base = cs[i - look].close; if (!base) return null;
    var chg = (cs[i].close - base) / base * 100;
    var volRatio = medVol > 0 && cs[i].volume ? cs[i].volume / medVol : 1;
    var score = clampN(chg * 6 + (volRatio > 1.4 ? (chg >= 0 ? 8 : -8) : 0), -100, 100);
    /* 趋势确认：近5根均价 vs 近20根均价 */
    function ma(n) { var a = cs.slice(Math.max(0, i - n + 1), i + 1);
      return a.reduce(function (x, c) { return x + c.close; }, 0) / a.length; }
    var ma5 = ma(5), ma20 = ma(20);
    var trendOk = score > 0 ? ma5 >= ma20 : ma5 <= ma20;
    var tr = trendStateAt(cs, i);
    var adj = adjustForTrend(score, tr, volRatio, cs[i].close);
    return { chg: chg, volRatio: volRatio, score: adj.suppress ? 0 : adj.score, rawScore: score,
      counter: adj.counter, suppress: adj.suppress, trend: tr, ma5: ma5, ma20: ma20, trendOk: trendOk };
  }
  function chartTimingMarkers(candles, opts) {
    opts = opts || {};
    var cs = (Array.isArray(candles) ? candles : []).filter(function (c) {
      return c && c.close != null && isFinite(c.close); });
    if (cs.length < 30) return [];
    var look = opts.lookback || 12;
    var threshold = clampN(opts.threshold == null ? 70 : opts.threshold, 55, 95);
    var scoreThr = (threshold - 50) * 2;
    var density = opts.density || 'normal';
    var spacing = density === 'sparse' ? 16 : density === 'dense' ? 6 : 12;
    var maxN = density === 'sparse' ? 6 : density === 'dense' ? 16 : 10;
    var vols = cs.map(function (c) { return c.volume || 0; }).filter(function (v) { return v > 0; })
      .sort(function (a, b) { return a - b; });
    var medVol = vols.length ? vols[Math.floor(vols.length / 2)] : 0;
    var out = [], lastIdx = -999, prev = null;
    for (var i = look; i < cs.length; i++) {
      var cur = timingScoreAt(cs, i, look, medVol);
      if (!cur) { prev = null; continue; }
      var direction = cur.score >= scoreThr ? '做多' : cur.score <= -scoreThr ? '做空' : '中性';
      var crossed = direction !== '中性' && prev &&
        (direction === '做多' ? prev.score < scoreThr : prev.score > -scoreThr);
      var firstBeyond = direction !== '中性' && !prev;
      if ((crossed || firstBeyond) && i - lastIdx >= spacing) {
        lastIdx = i;
        var strength = calibrateStrength(cur.score, (cur.volRatio > 1.4 ? 1 : 0) + (cur.trendOk ? 1 : 0) + 1, cur.counter);
        var win = cs.slice(Math.max(0, i - look + 1), i + 1);
        var swingLo = Math.min.apply(null, win.map(function (c) { return c.low != null ? c.low : c.close; }));
        var swingHi = Math.max.apply(null, win.map(function (c) { return c.high != null ? c.high : c.close; }));
        var entry = cs[i].close;
        var watchZone = direction === '做多'
          ? [Math.min(entry, swingLo + (swingHi - swingLo) * 0.382), entry]
          : [entry, Math.max(entry, swingHi - (swingHi - swingLo) * 0.382)];
        var invalidationPrice = direction === '做多' ? swingLo : swingHi;
        var conditions = ['强度突破阈值 ' + threshold + '（现 ' + strength + '）',
          '近 ' + look + ' 根涨跌 ' + (cur.chg >= 0 ? '+' : '') + cur.chg.toFixed(2) + '%',
          cur.volRatio > 1.4 ? '量能放大 ' + cur.volRatio.toFixed(2) + ' 倍' : '量能 ' + cur.volRatio.toFixed(2) + ' 倍（未明显放大）',
          cur.trendOk ? '趋势确认：5根均价' + (direction === '做多' ? '在20根均价上方' : '在20根均价下方')
            : '趋势未完全确认：5/20根均价方向不一致，谨慎'];
        var t = cs[i].time != null ? cs[i].time : cs[i].t;
        var d = new Date(t < 1e12 ? t * 1000 : t);
        var timeLabel = isNaN(d) ? '' : (d.getMonth() + 1) + '-' + d.getDate() + ' ' +
          ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
        /* 历史回看：标注后 12 根（或到末尾）的走势结果 */
        var future = cs.slice(i + 1, i + 13);
        var outcome = null;
        if (future.length >= 3) {
          var lastC = future[future.length - 1].close;
          var move = (lastC - entry) / entry * 100 * (direction === '做多' ? 1 : -1);
          outcome = { afterCandles: future.length, changePct: Math.round(move * 100) / 100,
            verdict: move > 0.3 ? '方向走对' : move < -0.3 ? '方向走反' : '基本横盘' };
        }
        out.push({
          time: t, timeLabel: timeLabel, index: i,
          price: direction === '做多' ? (cs[i].low != null ? cs[i].low : entry) : (cs[i].high != null ? cs[i].high : entry),
          entryPrice: entry, watchZone: watchZone, invalidationPrice: invalidationPrice,
          side: direction === '做多' ? 'buy' : 'sell', counterTrend: !!cur.counter,
          kind: 'ai-signal', direction: direction, strength: strength, score: Math.round(cur.score),
          label: (cur.counter ? '逆势' : '') + (direction === '做多' ? '▲做多 ' : '▼做空 ') + strength + (timeLabel ? ' ' + timeLabel.slice(-5) : ''),
          trigger: { conditions: conditions, threshold: threshold,
            reason: direction + '时机：强度在 ' + timeLabel + ' 突破阈值 ' + threshold },
          outcome: outcome,
          detail: '时机标注 ' + timeLabel + '：' + conditions.join('；') +
            '。建议观察价位区 ' + watchZone[0] + ' ~ ' + watchZone[1] +
            '；失效价位 ' + invalidationPrice + '（' + (direction === '做多' ? '跌破' : '突破') +
            '且放量则判断作废）。' +
            (outcome ? '之后 ' + outcome.afterCandles + ' 根走势 ' + (outcome.changePct >= 0 ? '+' : '') +
              outcome.changePct + '%（' + outcome.verdict + '，历史复盘不代表未来）。' : '标注后数据不足，结果进行中。') +
            'AI 标注仅供参考、不承诺收益，默认模拟，先模拟再测试网。'
        });
      }
      prev = cur;
    }
    return out.slice(-maxN);
  }

  /* ═══ v3.11 实时信号引擎（纯逻辑）：不等 K 线重拉/收盘，盘中 tick 即重算 ═══
   * 背景：chartTimingMarkers 只在 K 线重拉（45s 轮询）时算，且标注的是已收盘
   * 突破，信号天然迟到。这里用最后一根形成中 K 线 + 实时价重算同一
   * timingScoreAt 口径：盘中先出 forming 预信号（明示未收盘可能消失/误报），
   * 收盘后同根升级 confirmed；tracker 负责去重/升级/过期/反转事件。 */
  var PERIOD_MS = { '1m': 60e3, '3m': 3 * 60e3, '5m': 5 * 60e3, '15m': 15 * 60e3,
    '30m': 30 * 60e3, '1h': 3600e3, '4h': 4 * 3600e3, '1d': 24 * 3600e3 };
  function periodMs(period) {
    return Object.prototype.hasOwnProperty.call(PERIOD_MS, period) ? PERIOD_MS[period] : null;
  }
  function candleTimeMs(c) {
    if (!c) return null;
    var t = c.time != null ? c.time : c.t;
    t = num(t); if (t == null) return null;
    return t < 1e12 ? t * 1000 : t;   /* 秒级时间戳归一到毫秒 */
  }
  function fmtClock(t) { var d = new Date(t); if (isNaN(d)) return '--:--';
    return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); }
  function fmtDateClock(t) { var d = new Date(t); if (isNaN(d)) return '';
    return (d.getMonth() + 1) + '-' + d.getDate() + ' ' + fmtClock(t); }

  /* 盘中实时信号：candles 最后一根视为形成中；livePrice 给定时克隆替换其
   * close 并扩 high/low（不改原数组）。数据 <30 根返回 null。 */
  function liveTimingSignal(candles, opts) {
    opts = opts || {};
    var cs0 = (Array.isArray(candles) ? candles : []).filter(function (c) {
      return c && c.close != null && isFinite(c.close); });
    if (cs0.length < 30) return null;
    var look = opts.lookback || 12;
    if (cs0.length <= look) return null;
    var threshold = clampN(opts.threshold == null ? 70 : opts.threshold, 55, 95);
    var scoreThr = (threshold - 50) * 2;
    var period = opts.period || '1h';
    var pMs = periodMs(period);
    var now = num(opts.now) != null ? num(opts.now) : Date.now();
    var livePrice = num(opts.livePrice);
    if (livePrice != null && !(livePrice > 0)) livePrice = null;
    var cs = cs0.slice();
    var lastIdx = cs.length - 1;
    if (livePrice != null) {
      var lc = {}, k;
      for (k in cs[lastIdx]) lc[k] = cs[lastIdx][k];
      lc.close = livePrice;
      lc.high = Math.max(lc.high != null ? lc.high : livePrice, livePrice);
      lc.low = Math.min(lc.low != null ? lc.low : livePrice, livePrice);
      cs[lastIdx] = lc;
    }
    var vols = cs.map(function (c) { return c.volume || 0; }).filter(function (v) { return v > 0; })
      .sort(function (a, b) { return a - b; });
    var medVol = vols.length ? vols[Math.floor(vols.length / 2)] : 0;
    var cur = timingScoreAt(cs, lastIdx, look, medVol);
    if (!cur) return null;
    var prev = lastIdx - 1 >= look ? timingScoreAt(cs, lastIdx - 1, look, medVol) : null;
    var direction = cur.score >= scoreThr ? '做多' : cur.score <= -scoreThr ? '做空' : '中性';
    var crossed = direction !== '中性' && !!prev &&
      (direction === '做多' ? prev.score < scoreThr : prev.score > -scoreThr);
    var strength = calibrateStrength(cur.score,
      (cur.volRatio > 1.4 ? 1 : 0) + (cur.trendOk ? 1 : 0) + 1, cur.counter);
    var candleTime = candleTimeMs(cs[lastIdx]);
    if (candleTime == null) candleTime = pMs ? Math.floor(now / pMs) * pMs : now;
    var forming = pMs != null && now < candleTime + pMs;
    var state = direction === '中性' ? 'none' : forming ? 'forming' : 'confirmed';
    var price = livePrice != null ? livePrice : cs[lastIdx].close;
    var conditions = [
      direction === '中性'
        ? '强度 ' + strength + ' 未突破阈值 ' + threshold + '，暂无方向信号'
        : '强度突破阈值 ' + threshold + '（现 ' + strength + '）',
      '近 ' + look + ' 根涨跌 ' + (cur.chg >= 0 ? '+' : '') + cur.chg.toFixed(2) + '%',
      cur.volRatio > 1.4 ? '量能放大 ' + cur.volRatio.toFixed(2) + ' 倍'
        : '量能 ' + cur.volRatio.toFixed(2) + ' 倍（未明显放大）',
      cur.trendOk ? '趋势确认：5根均价' + (cur.score >= 0 ? '在20根均价上方' : '在20根均价下方')
        : '趋势未完全确认：5/20根均价方向不一致，谨慎'];
    if (cur.counter) conditions.push('逆势信号：与大趋势反向，强度已封顶，谨慎');
    if (direction !== '中性' && prev)
      conditions.push(crossed ? '本根刚突破阈值（上一根分数 ' + Math.round(prev.score) + '）'
        : '上一根已在阈值外（分数 ' + Math.round(prev.score) + '），信号延续中');
    if (state === 'forming') conditions.push('本根K线未收盘，盘中预信号，收盘前可能消失');
    else if (state === 'confirmed') conditions.push('本根K线已收盘，信号已确认（仍可能反转）');

    var marker = null;
    if (direction !== '中性') {
      var win = cs.slice(Math.max(0, lastIdx - look + 1), lastIdx + 1);
      var swingLo = Math.min.apply(null, win.map(function (c) { return c.low != null ? c.low : c.close; }));
      var swingHi = Math.max.apply(null, win.map(function (c) { return c.high != null ? c.high : c.close; }));
      var entry = price;
      var watchZone = direction === '做多'
        ? [Math.min(entry, swingLo + (swingHi - swingLo) * 0.382), entry]
        : [entry, Math.max(entry, swingHi - (swingHi - swingLo) * 0.382)];
      var invalidationPrice = direction === '做多' ? swingLo : swingHi;
      var timeLabel = fmtDateClock(candleTime);
      marker = {
        time: cs[lastIdx].time != null ? cs[lastIdx].time : cs[lastIdx].t,
        timeLabel: timeLabel, index: lastIdx,
        price: direction === '做多'
          ? (cs[lastIdx].low != null ? cs[lastIdx].low : entry)
          : (cs[lastIdx].high != null ? cs[lastIdx].high : entry),
        entryPrice: entry, watchZone: watchZone, invalidationPrice: invalidationPrice,
        side: direction === '做多' ? 'buy' : 'sell', counterTrend: !!cur.counter,
        kind: 'ai-signal', direction: direction, strength: strength, score: Math.round(cur.score),
        label: (cur.counter ? '逆势' : '') + (direction === '做多' ? '▲做多 ' : '▼做空 ') +
          strength + ' ' + fmtClock(now) + (forming ? ' 形成中' : ''),
        trigger: { conditions: conditions, threshold: threshold,
          reason: direction + '时机：强度在 ' + fmtClock(now) + ' ' +
            (forming ? '盘中突破阈值 ' + threshold + '（预信号，未收盘）'
                     : '突破阈值 ' + threshold + ' 且已收盘确认') },
        outcome: null,
        detail: (forming
            ? '预信号（形成中）' + timeLabel + ' 这根K线未收盘：信号可能在收盘前消失，存在误报风险，不要当已确认信号下单。'
            : '已收盘确认信号 ' + timeLabel + '：本根K线已收盘，信号确认（之后仍可能反转）。') +
          conditions.join('；') +
          '。建议观察价位区 ' + watchZone[0] + ' ~ ' + watchZone[1] +
          '；失效价位 ' + invalidationPrice + '（' + (direction === '做多' ? '跌破' : '突破') +
          '且放量则判断作废）。AI 标注仅供参考、不承诺收益，默认模拟，先模拟再测试网。',
        /* v3.11 实时字段 */
        triggerTime: now, candleTime: candleTime, forming: forming, period: period,
        state: state, crossed: crossed, expired: false
      };
    }
    return { state: state, direction: direction, strength: strength,
      score: Math.round(cur.score), prevScore: prev ? Math.round(prev.score) : null,
      crossed: crossed, counterTrend: !!cur.counter, candleTime: candleTime,
      triggerTime: now, ageMs: 0, price: price, conditions: conditions, marker: marker };
  }

  /* 信号新鲜度：age 以 triggerTime（无则 candleTime/time）起算；
   * >6 根周期或 marker.expired 为过期，>2 根为变旧。 */
  function signalFreshness(marker, now, period) {
    if (!marker) return { ageMs: null, ageCandles: null, level: 'expired', label: '无信号' };
    now = num(now) != null ? num(now) : Date.now();
    var ref = num(marker.triggerTime);
    if (ref == null) ref = num(marker.candleTime);
    if (ref == null) ref = candleTimeMs(marker);
    var ageMs = ref == null ? null : Math.max(0, now - ref);
    var pMs = periodMs(period || marker.period || '1h');
    var ageCandles = ageMs != null && pMs ? ageMs / pMs : null;
    var level = (marker.expired || (ageCandles != null && ageCandles > 6)) ? 'expired'
      : (ageCandles != null && ageCandles > 2) ? 'aging' : 'fresh';
    var ageTx = ageMs == null ? '时间未知'
      : ageMs < 60e3 ? Math.max(1, Math.round(ageMs / 1000)) + '秒前'
      : ageMs < 3600e3 ? Math.round(ageMs / 60e3) + '分钟前'
      : ageMs < 24 * 3600e3 ? (Math.round(ageMs / 360e3) / 10) + '小时前'
      : (Math.round(ageMs / 8640e3) / 10) + '天前';
    return { ageMs: ageMs, ageCandles: ageCandles, level: level,
      label: level === 'expired' ? '已过期（' + ageTx + '）'
        : level === 'aging' ? ageTx + '·变旧' : ageTx };
  }

  /* 多周期共振：小周期触发（forming/confirmed）且大周期同向 → 加分 5~10；
   * 大周期反向 → conflict 警示；数据不足/小周期中性 → 不共振。 */
  function multiPeriodResonance(signals) {
    var list = (Array.isArray(signals) ? signals : []).filter(function (s) {
      return s && periodMs(s.period) != null; })
      .slice().sort(function (a, b) { return periodMs(a.period) - periodMs(b.period); });
    if (list.length < 2)
      return { resonant: false, conflict: false, direction: '中性', bonus: 0,
        label: '多周期数据不足（至少两个周期），不判共振' };
    var small = list[0], larger = list.slice(1);
    if (small.direction !== '做多' && small.direction !== '做空')
      return { resonant: false, conflict: false, direction: '中性', bonus: 0,
        label: '小周期（' + small.period + '）未触发方向信号，无共振' };
    var opposite = larger.filter(function (s) {
      return (s.direction === '做多' || s.direction === '做空') && s.direction !== small.direction; });
    if (opposite.length)
      return { resonant: false, conflict: true, direction: small.direction, bonus: 0,
        label: '多周期冲突：' + small.period + ' ' + small.direction + ' 与 ' +
          opposite.map(function (s) { return s.period + ' ' + s.direction; }).join('、') +
          ' 反向，谨慎，等大周期方向明确再看' };
    var same = larger.filter(function (s) { return s.direction === small.direction; });
    if (!same.length)
      return { resonant: false, conflict: false, direction: small.direction, bonus: 0,
        label: '仅 ' + small.period + ' ' + small.direction + '，大周期未同向确认，无共振' };
    var avgStrength = same.reduce(function (a, s) { return a + (num(s.strength) || 0); }, 0) / same.length;
    var bonus = clampN(5 + (same.length - 1) * 2 + (avgStrength >= 85 ? 2 : avgStrength >= 75 ? 1 : 0), 5, 10);
    return { resonant: true, conflict: false, direction: small.direction, bonus: bonus,
      label: '多周期共振：' + small.period + ' ' + small.direction +
        (small.state === 'forming' ? '（形成中）' : '（已确认）') + ' + ' +
        same.map(function (s) { return s.period; }).join('/') + ' 同向' + small.direction +
        '，强度 +' + bonus + (small.state === 'forming' ? '（小周期预信号未收盘，可能消失）' : '') };
  }

  /* 实时信号追踪器：同一 symbol+period+candleTime+direction 的 forming/confirmed
   * 各只发一次；forming→confirmed 升级发 confirmed；分数跌回阈值内、age 超
   * expireCandles 根周期或方向反转时先发 expired 清除旧信号。 */
  function createLiveSignalTracker(opts) {
    opts = opts || {};
    var threshold = opts.threshold == null ? 70 : opts.threshold;
    var expireCandles = opts.expireCandles == null ? 6 : opts.expireCandles;
    var active = {};   /* key(symbol|period) -> marker */
    var seen = {};     /* symbol|period|candleTime|direction|type -> 1 */
    var lastKey = null;
    function expireEvent(key, now, reason, events) {
      var m = active[key]; if (!m) return;
      var copy = {}, k; for (k in m) copy[k] = m[k];
      copy.expired = true; copy.expiredAt = now; copy.expireReason = reason;
      delete active[key];
      events.push({ type: 'expired', marker: copy, at: now });
    }
    return {
      update: function (input) {
        input = input || {};
        var now = num(input.now) != null ? num(input.now) : Date.now();
        var symbol = String(input.symbol || '').toUpperCase();
        var period = input.period || '1h';
        var key = symbol + '|' + period;
        var events = [];
        var signal = liveTimingSignal(input.candles, { threshold: threshold, period: period,
          now: now, livePrice: input.price, lookback: opts.lookback });
        /* age 过期（所有活跃信号）：超 expireCandles 根周期未更新即清除。
         * 若新信号与刚过期的同根同向，视为陈旧数据，不再补发 confirmed。 */
        var staleBase = null;
        Object.keys(active).forEach(function (k2) {
          var m = active[k2], pMs = periodMs(m.period) || periodMs('1h');
          var ref = num(m.triggerTime) != null ? m.triggerTime : m.candleTime;
          if (ref != null && now - ref > expireCandles * pMs) {
            if (k2 === key) staleBase = symbol + '|' + period + '|' + m.candleTime + '|' + m.direction;
            expireEvent(k2, now, '信号已超过 ' + expireCandles + ' 根周期未更新，过期清除', events);
          }
        });
        if (!signal) return { signal: null, events: events };
        if (signal.state === 'none') {
          if (active[key]) expireEvent(key, now, '分数跌回阈值内，信号失效', events);
          return { signal: signal, events: events };
        }
        var base = symbol + '|' + period + '|' + signal.candleTime + '|' + signal.direction;
        if (staleBase === base) {
          seen[base + '|forming'] = 1; seen[base + '|confirmed'] = 1;
          return { signal: signal, events: events };
        }
        var cur = active[key];
        if (cur && cur.direction !== signal.direction)
          expireEvent(key, now, '方向反转（' + cur.direction + '→' + signal.direction + '），旧信号失效', events);
        var type = signal.state;   /* forming | confirmed */
        if (!seen[base + '|' + type]) {
          seen[base + '|' + type] = 1;
          events.push({ type: type, marker: signal.marker, at: now });
        }
        active[key] = signal.marker;   /* 同信号重复 tick 只刷新 marker，不重复发事件 */
        lastKey = key;
        return { signal: signal, events: events };
      },
      current: function () {
        if (lastKey && active[lastKey]) return active[lastKey];
        var ks = Object.keys(active);
        return ks.length ? active[ks[ks.length - 1]] : null;
      },
      reset: function () { active = {}; seen = {}; lastKey = null; }
    };
  }

  /* 延迟量化（估算/上限口径，非实测承诺）：before=现状轮询+缓存+等收盘，
   * after=WS tick + 1.5s 节流重算出 forming 预信号。阶段间有重叠，总计为约数。 */
  function latencyBudget() {
    return [
      { stage: '行情到达', beforeMs: 60000, afterMs: 1000,
        note: '估算上限：现状 K线轮询 45s + 缓存 15s；改后 WS tick 推送约 1s 内（网络差时更高，断线回退轮询）' },
      { stage: '信号重算触发', beforeMs: 45000, afterMs: 1500,
        note: '估算上限：现状只在 K线重拉（45s 轮询）时重算；改后 tick 触发、1.5s 节流重算，防刷屏' },
      { stage: '收盘等待', beforeMs: 1800000, afterMs: 0,
        note: '估算均值：现状等收盘才标注，1h 周期均值约 30min（上限 60min）；改后 forming 预信号不等收盘，代价是未收盘可能消失/误报' },
      { stage: '总延迟（信号可见）', beforeMs: 1860000, afterMs: 2500,
        note: '约数估算：现状约 31min（轮询/缓存/收盘等待有重叠，非严格相加）；改后约 2.5s 出预信号，confirmed 仍在收盘时升级' }
    ];
  }

  /* ── v3.21 监控提醒：默认全行情扫描所有币种异动/信号（Chen 纠正：要全行情，
   * 不是只盯K线图里单一货币）。单币监控保留为可选模式（K线图内「监控此币」），
   * 自选监控为中间档。三种模式区别在UI标注清楚。 ── */
  var SIGNAL_ALERT_KEY = 'chainradar.signalAlert.v1';
  var ALERT_SCOPES = {
    all: { label: '全行情监控（默认）', desc: '扫描全部币种，异动/信号达标就提醒，不用打开某个币的K线图；币多提醒也多，靠阈值+冷却防刷屏' },
    watch: { label: '自选监控', desc: '只扫自选列表里的币，提醒比全行情少' },
    single: { label: '单币监控（可选）', desc: '只盯监控列表里单独添加的币（K线图内点「监控此币」添加），其他币再异动也不提醒' }
  };
  function defaultSignalAlertConfig() {
    return { enabled: true, scope: 'all', threshold: 75, cooldownMin: 60,
      banner: true, sound: true, vibrate: true, systemNotify: true,
      anomalyOn: true, anomalyMovePct: 3, anomalyRapidPct: 1.5, scopeV319: true, scopeV323: true };
  }
  function normMonitor(m) {
    if (!m || !m.symbol) return null;
    return { symbol: String(m.symbol).toUpperCase(), period: m.period || '1h',
      enabled: m.enabled !== false, priceOn: m.priceOn !== false,
      signalOn: m.signalOn !== false, anomalyOn: m.anomalyOn !== false,
      basePrice: num(m.basePrice), lastPrice: num(m.lastPrice), lastAt: m.lastAt || 0,
      addedAt: m.addedAt || Date.now() };
  }
  function createSignalAlerter(storage, key) {
    storage = storage || defaultStorage(); key = key || SIGNAL_ALERT_KEY;
    var st;
    try { st = JSON.parse(storage.getItem(key) || 'null'); } catch (e) { st = null; }
    if (!st || !st.config) st = { config: defaultSignalAlertConfig(), last: {}, history: [], monitors: [] };
    if (!Array.isArray(st.monitors)) st.monitors = [];
    st.monitors = st.monitors.map(normMonitor).filter(Boolean);
    /* v3.21 迁移：旧默认 watch 改为全行情 all（Chen 明确要全行情）；迁移后用户
     * 自己改的模式以 scopeV319 标记保留，不再被覆盖。 */
    if (!st.config.scopeV323) { st.config.scope = 'all'; st.config.enabled = true; st.config.scopeV319 = true; st.config.scopeV323 = true; } /* v3.23 全网默认：覆盖旧单币/自选，一次迁移 */
    st.config = Object.assign(defaultSignalAlertConfig(), st.config);
    function saveSt() { try { storage.setItem(key, JSON.stringify(st)); } catch (e) {} }
    saveSt();
    function findMonitor(sym) {
      sym = String(sym || '').toUpperCase();
      return st.monitors.filter(function (m) { return m.symbol === sym; })[0] || null;
    }
    return {
      config: function () { return Object.assign({}, st.config); },
      setConfig: function (cfg) {
        st.config = Object.assign(defaultSignalAlertConfig(), st.config, cfg || {});
        st.config.threshold = clampN(st.config.threshold, 55, 95);
        st.config.cooldownMin = clampN(st.config.cooldownMin, 1, 1440);
        st.config.anomalyMovePct = clampN(st.config.anomalyMovePct, 0.5, 30);
        st.config.anomalyRapidPct = clampN(st.config.anomalyRapidPct, 0.3, 20);
        if (!ALERT_SCOPES[st.config.scope]) st.config.scope = 'all';
        st.config.scopeV319 = true;
        saveSt(); return this.config(); },
      history: function () { return st.history.slice(); },
      clearHistory: function () { st.history = []; st.last = {}; saveSt(); },
      /* 单币监控列表（可选模式）：增删切换 */
      monitors: function () { return st.monitors.map(function (m) { return Object.assign({}, m); }); },
      isMonitored: function (sym) { var m = findMonitor(sym); return !!(m && m.enabled); },
      addMonitor: function (sym, period, price) {
        sym = String(sym || '').toUpperCase(); if (!sym) return null;
        var m = findMonitor(sym);
        if (m) { m.enabled = true; if (period) m.period = period; }
        else { m = normMonitor({ symbol: sym, period: period, basePrice: price,
          lastPrice: price, lastAt: Date.now() }); st.monitors.push(m); }
        if (price != null && m.basePrice == null) m.basePrice = price;
        saveSt(); return Object.assign({}, m); },
      removeMonitor: function (sym) {
        sym = String(sym || '').toUpperCase();
        var n = st.monitors.length;
        st.monitors = st.monitors.filter(function (m) { return m.symbol !== sym; });
        saveSt(); return st.monitors.length < n; },
      toggleMonitor: function (sym, period, price) {
        var m = findMonitor(sym);
        if (m && m.enabled) { m.enabled = false; saveSt(); return { monitored: false, monitor: Object.assign({}, m) }; }
        return { monitored: true, monitor: this.addMonitor(sym, period, price) }; },
      setMonitorOpts: function (sym, opts) {
        var m = findMonitor(sym); if (!m) return null;
        ['enabled', 'priceOn', 'signalOn', 'anomalyOn'].forEach(function (k) {
          if (opts && opts[k] != null) m[k] = !!opts[k]; });
        if (opts && opts.period) m.period = opts.period;
        saveSt(); return Object.assign({}, m); },
      /* 全行情/自选/单币统一信号扫描；tickers 为全部行情列表 */
      check: function (tickers, watchlist, at) {
        at = at || Date.now();
        if (!st.config.enabled) return [];
        var watch = {};
        (watchlist || []).forEach(function (s) { watch[String(s).toUpperCase()] = 1; });
        var single = {};
        st.monitors.forEach(function (m) { if (m.enabled && m.signalOn) single[m.symbol] = 1; });
        var out = [];
        (tickers || []).forEach(function (t) {
          if (!t || !t.symbol) return;
          var sym = String(t.symbol).toUpperCase();
          if (st.config.scope === 'watch' && !watch[sym]) return;
          if (st.config.scope === 'single' && !single[sym]) return;
          var ai = scoreDirection(t);
          if (ai.strength == null || ai.strength < st.config.threshold) return;
          var k = sym + ':' + ai.direction;
          if (st.last[k] && at - st.last[k] < st.config.cooldownMin * 60000) return;
          st.last[k] = at;
          var top = ai.factors.slice().sort(function (a, b) {
            return Math.abs(b.contribution) - Math.abs(a.contribution); })[0];
          var rec = { symbol: sym, direction: ai.direction, strength: ai.strength,
            score: ai.score, price: t.price, time: at, scope: st.config.scope,
            basis: top ? top.label + ' ' + top.value + '，' + top.basis : ai.direction + '强度达标' };
          out.push(rec); st.history.unshift(rec);
        });
        if (out.length) { st.history = st.history.slice(0, 100); saveSt(); }
        return out.sort(function (a, b) { return b.strength - a.strength; });
      },
      /* 全行情异动扫描：所有币 24h 涨跌/短时急动达标提醒（默认全行情模式）；
       * 单币模式只查监控列表且 anomalyOn 的币。冷却防刷屏。 */
      checkAnomalies: function (tickers, watchlist, at) {
        at = at || Date.now();
        if (!st.config.enabled || st.config.anomalyOn === false) return [];
        var watch = {};
        (watchlist || []).forEach(function (s) { watch[String(s).toUpperCase()] = 1; });
        var single = {};
        st.monitors.forEach(function (m) { if (m.enabled && m.anomalyOn) single[m.symbol] = m; });
        var out = [], dirty = false;
        (tickers || []).forEach(function (t) {
          if (!t || !t.symbol || !(t.price > 0)) return;
          var sym = String(t.symbol).toUpperCase();
          if (st.config.scope === 'watch' && !watch[sym]) return;
          if (st.config.scope === 'single' && !single[sym]) return;
          var chg = num(t.changePct); if (chg == null) chg = num(t.change24hPct); if (chg == null) chg = num(t.change); /* v3.23 修：行情列表字段是 change，旧版读错字段导致全行情异动提醒几乎不触发、只剩单币监控价提醒 */
          var reasons = [];
          if (chg != null && Math.abs(chg) >= st.config.anomalyMovePct * 2)
            reasons.push('24h' + (chg >= 0 ? '涨' : '跌') + Math.abs(chg).toFixed(1) + '%');
          var m = single[sym];
          if (m && m.basePrice > 0) {
            var mv = (t.price - m.basePrice) / m.basePrice * 100;
            if (Math.abs(mv) >= st.config.anomalyMovePct) {
              reasons.push('自监控价' + (mv >= 0 ? '涨' : '跌') + Math.abs(mv).toFixed(1) + '%');
              m.basePrice = t.price; dirty = true;
            }
          }
          if (m) { m.lastPrice = t.price; m.lastAt = at; dirty = true; }
          if (!reasons.length) return;
          var k = 'anom:' + sym;
          if (st.last[k] && at - st.last[k] < st.config.cooldownMin * 60000) return;
          st.last[k] = at;
          var rec = { symbol: sym, direction: chg != null && chg < 0 ? '做空' : '做多',
            strength: Math.min(99, 60 + Math.round(Math.abs(chg || 0))), price: t.price,
            time: at, scope: st.config.scope, type: 'anomaly',
            basis: '异动：' + reasons.join(' · ') + ' · 现价 ' + t.price };
          out.push(rec); st.history.unshift(rec);
        });
        if (out.length || dirty) { st.history = st.history.slice(0, 100); saveSt(); }
        return out;
      }
    };
  }


  /* v3.4 Amani 浮标：位置钳制（不丢出屏外、避开底部导航）与松手吸附最近边缘 */
  function clampFabPos(x, y, w, h, vw, vh, bottomInset) {
    var m = 6, maxX = Math.max(m, vw - w - m);
    var maxY = Math.max(m, vh - h - m - (bottomInset || 0));
    return { x: Math.min(Math.max(m, x), maxX), y: Math.min(Math.max(m, y), maxY) };
  }
  function snapFabEdge(x, y, w, h, vw, vh, bottomInset) {
    var c = clampFabPos(x, y, w, h, vw, vh, bottomInset);
    var left = c.x, right = vw - w - c.x;
    c.x = left <= right ? 6 : Math.max(6, vw - w - 6);
    return c;
  }
  /* ═══ v3.7 AI 上下文感知：借鉴主流加密 AI（结论先行/证据链/关键位/失效条件/
   * 聪明钱与资金面同图解读/追问指代），本地引擎与外部模型共用同一结构化上下文 ═══ */
  function r2(v, d) { return v == null || !isFinite(v) ? null : Math.round(v * Math.pow(10, d == null ? 4 : d)) / Math.pow(10, d == null ? 4 : d); }
  function emaSeries(vals, n) { var k = 2 / (n + 1), out = [], e = null;
    vals.forEach(function (v) { e = e == null ? v : v * k + e * (1 - k); out.push(e); }); return out; }
  function rsi14(closes) { if (closes.length < 15) return null; var g = 0, l = 0;
    for (var i = closes.length - 14; i < closes.length; i++) { var d = closes[i] - closes[i - 1];
      if (d > 0) g += d; else l -= d; }
    if (!l && !g) return 50; if (!l) return 100;
    return Math.max(0, Math.min(100, Math.round(100 - 100 / (1 + (g / 14) / (l / 14))))); }
  function buildChartContext(input) {
    input = input || {};
    var cs = (input.candles || []).filter(function (c) { return c && isFinite(c.close) && c.close > 0; });
    var t = input.ticker || {}, last = cs[cs.length - 1] || {};
    var price = num(t.price) != null ? num(t.price) : num(last.close);
    var closes = cs.map(function (c) { return c.close; });
    function ma(n) { return cs.length ? maAt(cs, cs.length - 1, n) : null; }
    var ma7 = ma(7), ma25 = ma(25), ma99 = ma(99);
    var ema12 = emaSeries(closes, 12), ema26 = emaSeries(closes, 26);
    var difArr = closes.map(function (_, i) { return ema12[i] - ema26[i]; });
    var deaArr = emaSeries(difArr, 9);
    var dif = difArr[difArr.length - 1], dea = deaArr[deaArr.length - 1];
    var difPrev = difArr[difArr.length - 6], deaPrev = deaArr[deaArr.length - 6];
    var mid = ma(20), sd = null;
    if (cs.length >= 20) { var w = closes.slice(-20);
      sd = Math.sqrt(w.reduce(function (a, v) { return a + (v - mid) * (v - mid); }, 0) / 20); }
    var atr = null;
    if (cs.length > 14) { var trs = [];
      for (var i = cs.length - 14; i < cs.length; i++) { var c = cs[i], pc = cs[i - 1].close;
        trs.push(Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc))); }
      atr = trs.reduce(function (a, v) { return a + v; }, 0) / trs.length; }
    function ret(n) { var b = cs[cs.length - 1 - n];
      if (!b || !(b.close > 0) || !(price > 0)) return null;
      /* v3.56 涨跌幅钳制:基数极小/脏数据不许报出天文数字 */
      return Math.max(-99.9, Math.min(5000, (price - b.close) / b.close * 100)); }
    function clampPct(v, lo, hi) { return v == null || !isFinite(v) ? null : Math.max(lo, Math.min(hi, v)); }
    var vols = cs.map(function (c) { return c.volume || 0; }).filter(function (v) { return v > 0; })
      .sort(function (a, b) { return a - b; });
    var medVol = vols.length ? vols[Math.floor(vols.length / 2)] : 0;
    var volRatio = medVol && last.volume ? last.volume / medVol : null;
    /* 支撑阻力：近 80 根摆动高低点聚类，取离现价最近的上下各 2 个 */
    var win = cs.slice(-80), pivLo = [], pivHi = [];
    for (var j = 2; j < win.length - 2; j++) {
      if (win[j].low <= win[j-1].low && win[j].low <= win[j+1].low && win[j].low <= win[j-2].low && win[j].low <= win[j+2].low) pivLo.push(win[j].low);
      if (win[j].high >= win[j-1].high && win[j].high >= win[j+1].high && win[j].high >= win[j-2].high && win[j].high >= win[j+2].high) pivHi.push(win[j].high);
    }
    function nearest(arr, below) { var seen = [], out = [];
      arr.slice().sort(function (a, b) { return below ? b - a : a - b; }).forEach(function (v) {
        if (price == null) return;
        if (below ? v >= price * 0.999 : v <= price * 1.001) return;
        if (seen.some(function (x) { return Math.abs(x - v) / price < 0.008; })) return;
        seen.push(v); if (out.length < 2) out.push(r2(v, 6)); });
      return out; }
    var supports = nearest(pivLo, true), resistances = nearest(pivHi, false);
    if (!supports.length && win.length) supports = [r2(Math.min.apply(null, win.map(function(c){return c.low;})), 6)];
    if (!resistances.length && win.length) resistances = [r2(Math.max.apply(null, win.map(function(c){return c.high;})), 6)];
    var trend = cs.length ? trendStateAt(cs, cs.length - 1) : null;
    var dir = scoreDirection(Object.assign({}, t, { price: price }));
    var markers = (input.markers || []).slice(-6).map(function (m) {
      return { direction: m.direction, strength: m.strength, timeLabel: m.timeLabel || '',
        counterTrend: !!m.counterTrend, entryPrice: r2(m.entryPrice, 6),
        invalidationPrice: r2(m.invalidationPrice, 6),
        outcome: m.outcome ? m.outcome.verdict + ' ' + m.outcome.changePct + '%' : '进行中' }; });
    return {
      version: VERSION, symbol: input.symbol || t.symbol || '--', period: input.period || '1h',
      at: input.at || Date.now(), source: input.source || '',
      price: r2(price, 6), change24hPct: r2(clampPct(num(t.change), -100, 5000), 2),
      returnsPct: { last12: r2(ret(12), 2), last24: r2(ret(24), 2), last48: r2(ret(48), 2) },
      candlesCount: cs.length,
      recentCandles: cs.slice(-12).map(function (c) { return [r2(c.open,6), r2(c.high,6), r2(c.low,6), r2(c.close,6), Math.round(c.volume || 0)]; }),
      indicators: { ma7: r2(ma7,6), ma25: r2(ma25,6), ma99: r2(ma99,6),
        macdDif: r2(dif,6), macdDea: r2(dea,6), macdHist: r2((dif - dea) * 2, 6),
        macdCross: difPrev != null && deaPrev != null ? (difPrev <= deaPrev && dif > dea ? '刚金叉' : difPrev >= deaPrev && dif < dea ? '刚死叉' : dif > dea ? 'DIF在DEA上方' : 'DIF在DEA下方') : null,
        rsi14: rsi14(closes),
        boll: sd == null ? null : { upper: r2(mid + 2 * sd, 6), mid: r2(mid, 6), lower: r2(mid - 2 * sd, 6),
          pctB: sd && price > 0 ? r2(clampPct((price - (mid - 2 * sd)) / (4 * sd) * 100, -100, 200), 1) : null },
        atr14: r2(atr, 6), atrPct: atr && price ? r2(clampPct(atr / price * 100, 0, 200), 2) : null,
        volRatio: r2(clampPct(volRatio, 0, 999), 2) },
      trend: trend ? { strongDown: trend.strongDown, strongUp: trend.strongUp,
        aboveMa20: trend.up, chg48Pct: r2(clampPct(trend.chg48, -99.9, 5000), 2) } : null,
      supports: supports, resistances: resistances,
      aiDirection: { direction: dir.direction, strength: dir.strength, score: dir.score,
        factors: dir.factors, invalidation: dir.invalidation },
      signalScore: input.signalScore != null ? input.signalScore : null,
      credibility: input.credibility != null ? input.credibility : null,
      risk: input.risk != null ? input.risk : null,
      consensus: input.consensus ? { score: Math.round(input.consensus.score),
        longPct: input.consensus.longPct == null ? null : Math.max(0, Math.min(100, Math.round(input.consensus.longPct))),
        stale: !!input.consensus.stale } : null,
      funding: input.funding || null,
      markers: markers,
      positions: (input.positions || []).slice(0, 8),
      autoSim: input.autoSim || null
    };
  }
  function fp(v) { if (v == null || !isFinite(v)) return '--'; var a = Math.abs(v);
    return a >= 1000 ? v.toFixed(1) : a >= 10 ? v.toFixed(2) : a >= 1 ? v.toFixed(3) : a >= 0.01 ? v.toFixed(4) : v.toFixed(6); }
  function sp(v) { return v == null ? '--' : (v > 0 ? '+' : '') + v + '%'; }
  function explainChartContext(ctx, question) {
    var q = String(question || ''), ind = ctx.indicators, tr = ctx.trend || {};
    var head = ctx.symbol + ' ' + ctx.period + ' 现价 ' + fp(ctx.price) + '（24h ' + sp(ctx.change24hPct) + '）';
    if (!ctx.candlesCount) return head + '。K线还没加载出来，等数据返回我再按图解读；先别按旧图下单。';
    var bias = tr.strongDown ? '强下跌趋势，反弹先按逆势处理'
      : tr.strongUp ? '强上涨趋势，回踩先按顺势处理'
      : tr.aboveMa20 ? '价格在 MA20 上方，短线偏多但没走出强趋势'
      : '价格在 MA20 下方，短线偏空';
    var resonance = [];
    if (ind.ma7 != null && ind.ma25 != null) resonance.push(ind.ma7 > ind.ma25 ? 'MA7>MA25' : 'MA7<MA25');
    if (ind.rsi14 != null) resonance.push('RSI ' + ind.rsi14 + (ind.rsi14 >= 70 ? '（超买区）' : ind.rsi14 <= 30 ? '（超卖区）' : ''));
    if (ind.boll && ind.boll.pctB != null) resonance.push('布林 %B ' + ind.boll.pctB + '%');
    var volTx = ind.volRatio == null ? '量能数据不足'
      : ind.volRatio >= 1.5 ? '当前量是中位量 ' + ind.volRatio + ' 倍，放量' + ((ctx.returnsPct.last12 || 0) >= 0 ? '上涨有量确认' : '下跌有量确认，抛压真实')
      : ind.volRatio < 0.7 ? '当前量只有中位量 ' + ind.volRatio + ' 倍，缩量，方向可信度打折'
      : '量能 ' + ind.volRatio + ' 倍中位量，接近常态';
    var consTx = ctx.consensus ? '聪明钱共识 ' + (ctx.consensus.score > 0 ? '+' : '') + ctx.consensus.score +
        '（多头 ' + (ctx.consensus.longPct == null ? '--' : ctx.consensus.longPct + '%') + '）' +
        (ctx.consensus.stale ? '，这是缓存数据' : '')
      : '聪明钱共识暂不可用';
    var fundTx = ctx.funding ? '；资金费率 ' + ctx.funding : '';
    var sup = ctx.supports.map(fp).join(' / ') || '--', res = ctx.resistances.map(fp).join(' / ') || '--';
    var lastMk = ctx.markers[ctx.markers.length - 1];
    if (/标注|标记|刚才|箭头/.test(q)) {
      if (!lastMk) return head + '。当前图上没有时机标注，说明强度还没突破阈值或逆势信号被过滤了。' + bias + '，等顺势放量再看。';
      return head + '。最近标注是 ' + lastMk.timeLabel + ' 的' + (lastMk.counterTrend ? '逆势' : '') +
        lastMk.direction + ' ' + lastMk.strength + '，入场参考 ' + fp(lastMk.entryPrice) +
        '，失效位 ' + fp(lastMk.invalidationPrice) + '，之后走势：' + lastMk.outcome + '。' +
        (lastMk.counterTrend ? '逆势标注强度已封顶，别当顺势信号用。' : '顺势标注，可信度高于逆势。');
    }
    if (/支撑|阻力|关键位|压力/.test(q))
      return head + '。下方支撑 ' + sup + '，上方阻力 ' + res + '。' + bias +
        '；跌破第一支撑且放量，下看第二支撑；放量站上第一阻力，短线结构才转强。ATR 约 ' +
        (ind.atrPct == null ? '--' : ind.atrPct + '%') + '，止损别贴得比一根正常波动还近。';
    if (/为什么|为啥|怎么跌|怎么涨|异动/.test(q))
      return head + '。近12根 ' + sp(ctx.returnsPct.last12) + '、近48根 ' + sp(ctx.returnsPct.last48) +
        '，' + volTx + '；' + consTx + fundTx + '。' + bias + '，' + resonance.join('、') +
        '。这几项同向就是趋势延续，分歧就是震荡洗盘，别只看一根K线追单。';
    var longCond = '做多要等：放量站上 ' + fp(ctx.resistances[0]) + '，或回踩 ' + fp(ctx.supports[0]) + ' 不破且 RSI 转强/插针确认';
    var shortCond = '做空要等：反弹到 ' + fp(ctx.resistances[0]) + ' 受阻，或跌破 ' + fp(ctx.supports[0]) + ' 且放量';
    if (tr.strongDown) { longCond = '现在逆势抄底胜率低；真要做多，先等价格收复 MA20 并放量，或在 ' + fp(ctx.supports[0]) + ' 出现止跌结构再小仓试'; }
    if (tr.strongUp) { shortCond = '现在逆势做空胜率低；真要做空，先等跌破 MA20 并放量，或冲高到 ' + fp(ctx.resistances[0]) + ' 放量滞涨再考虑'; }
    var posTx = ctx.positions && ctx.positions.length
      ? '你当前有 ' + ctx.positions.length + ' 个持仓（' + ctx.positions.map(function (p) {
          return p.symbol + ' ' + p.direction; }).join('、') + '），先看失效位再谈加仓。' : '';
    return '【' + head + '】\n结论：' + bias + '。AI方向 ' + ctx.aiDirection.direction +
      (ctx.aiDirection.strength ? ' ' + ctx.aiDirection.strength : '') +
      (ctx.signalScore != null ? '，信号方向分 ' + ctx.signalScore : '') + '。\n' +
      '依据：近12根 ' + sp(ctx.returnsPct.last12) + '、近48根 ' + sp(ctx.returnsPct.last48) + '；' +
      resonance.join('、') + '；' + volTx + '；' + consTx + fundTx + '。\n' +
      '关键位：支撑 ' + sup + '，阻力 ' + res + '。\n' +
      longCond + '。\n' + shortCond + '。\n' +
      (lastMk ? '最近标注：' + lastMk.timeLabel + ' ' + (lastMk.counterTrend ? '逆势' : '') + lastMk.direction +
        ' ' + lastMk.strength + '（' + lastMk.outcome + '），失效位 ' + fp(lastMk.invalidationPrice) + '。\n' : '') +
      posTx + '风险一句话：' + (ind.atrPct != null && ind.atrPct > 3 ? '单根波动约 ' + ind.atrPct + '%，杠杆和仓位都要降一档。' : '按失效位控制仓位，别扛单。');
  }
  function chartContextPrompt(ctx, question) {
    return '你是链上雷达 v' + VERSION + ' 的 Amani，正在看用户当前图表。只基于下面结构化数据回答，' +
      '结论先行、给数字和依据、指出支撑阻力与做多/做空触发条件和失效位；逆势信号明确标注；' +
      '不要套话免责声明，最多最后一句风险提示；不承诺收益。\n当前上下文（已脱敏）：\n' +
      sanitize(JSON.stringify(ctx)) + '\n用户问题：' + sanitize(question || '解读当前K线图和币种');
  }

  var api = { version: VERSION, clampFabPos: clampFabPos, snapFabEdge: snapFabEdge, sanitize: sanitize, classifyModule: classifyModule,
    classifySeverity: classifySeverity, createBugStore: createBugStore,
    isExpectedPairMiss: isExpectedPairMiss, isExternalAi402: isExternalAi402, AI_402_MSG: AI_402_MSG,
    buildOptimization: buildOptimization, bugMarkdown: bugMarkdown,
    optimizationMarkdown: optimizationMarkdown, store: store, esc: esc,
    fmtTime: fmtTime, fmtUsd: fmtUsd, MODULES: MODULES, COIN_ALIASES: COIN_ALIASES,
    normalizeQuery: normalizeQuery, matchSymbols: matchSymbols,
    resolveSymbolQuery: resolveSymbolQuery, createImeGuard: createImeGuard,
    scoreDirection: scoreDirection, sortByDirection: sortByDirection,
    normalizeComboFilter: normalizeComboFilter, applyComboFilter: applyComboFilter,
    comboFilterActiveCount: comboFilterActiveCount, describeComboFilter: describeComboFilter,
    TIP_ADDRESS: TIP_ADDRESS, TIP_MIN_USDT: TIP_MIN_USDT, TRIAL_DAYS: TRIAL_DAYS,
    TIP_PASSWORD_SHA256: TIP_PASSWORD_SHA256,
    trialStatus: trialStatus, parseTronUsdtIncoming: parseTronUsdtIncoming,
    FUNDING_BASELINE_ANNUAL_PCT: FUNDING_BASELINE_ANNUAL_PCT,
    FUNDING_BASELINE_8H_PCT: FUNDING_BASELINE_8H_PCT,
    FUNDING_BASELINE_HOURLY: FUNDING_BASELINE_HOURLY,
    fundingAnnualizedPct: fundingAnnualizedPct, fundingFactorScore: fundingFactorScore,
    AI_PROVIDERS: AI_PROVIDERS, aiProviderById: aiProviderById, aiProviderByUrl: aiProviderByUrl,
    modelsUrl: modelsUrl, parseModelList: parseModelList, modelListError: modelListError,
    fetchModelList: fetchModelList, createAutoSim: createAutoSim,
    defaultAutoSimConfig: defaultAutoSimConfig, learnedThresholdOffset: learnedThresholdOffset, directionOffset: directionOffset, symbolOffset: symbolOffset, tierScale: tierScale, ingestPublicSignals: ingestPublicSignals, publicBias: publicBias, regimeParams: regimeParams, removeWatchSymbol: removeWatchSymbol,
    undoRemoveWatch: undoRemoveWatch, chartSignalMarkers: chartSignalMarkers,
    chartTimingMarkers: chartTimingMarkers, createSignalAlerter: createSignalAlerter,
    periodMs: periodMs, liveTimingSignal: liveTimingSignal,
    signalFreshness: signalFreshness, multiPeriodResonance: multiPeriodResonance,
    createLiveSignalTracker: createLiveSignalTracker, latencyBudget: latencyBudget,
    FIXED_ISSUES: FIXED_ISSUES, calibrateStrength: calibrateStrength, trendStateAt: trendStateAt,
    buildChartContext: buildChartContext, explainChartContext: explainChartContext,
    chartContextPrompt: chartContextPrompt,
    defaultSignalAlertConfig: defaultSignalAlertConfig, ALERT_SCOPES: ALERT_SCOPES, INDICATOR_PRESETS: INDICATOR_PRESETS };
  global.CRAnalysis = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
