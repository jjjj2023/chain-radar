/* 链上雷达 性能计量埋点（阶段0门禁地基，v3.62 预备）
 * 目的：把「卡/慢/闪/空白」从感觉变成数字——冷启动见图、切币出图、
 * 全市场扫描耗时、请求计数与失败、长运行内存采样、长任务。
 * 原则：只记数字与指标名，不记密钥/地址/完整URL（请求只记域名）；
 * 本地保存最近一轮摘要，可一键复制分享文本给 Amani 定位问题；
 * 埋点自身绝不能拖慢或弄崩主程序——所有入口 try/catch、采样有上限、
 * 落盘节流。纯核心 createPerf 可在 node 单测，浏览器自动安装为 CRPerf。 */
(function (global) {
  'use strict';
  var STORAGE_KEY = 'chainradar.perf.v1';
  var MAX_SAMPLES = 120;      /* 每指标最多留最近120个样本 */
  var MAX_EVENTS = 200;       /* 事件环上限 */
  var MAX_HOSTS = 24;         /* 请求域名桶上限，防无限膨胀 */
  var SAVE_MIN_MS = 15000;    /* 落盘最小间隔，防写放大 */

  var LABELS = {
    coldChart: '冷启动见图', firstPaint: '首屏绘制', domReady: 'DOM就绪',
    switchSymbol: '切币出图', scanHunt: '猎杀区扫描', scanLaunch: '启动雷达扫描',
    req: '网络请求', longtask: '长任务(>50ms卡顿)', memMB: '内存MB',
    render: '渲染', viewSwitch: '版块切换'
  };

  function r1(x) { return Math.round(x * 10) / 10; }
  function pct(sorted, q) {
    if (!sorted.length) return null;
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
  }
  /* meta 只收短的安全值（币种/周期这类），长串/含特殊字符一律丢弃，
     分享文本里绝不出现密钥、地址、带参数的URL。 */
  function safeMeta(meta) {
    var out = {};
    if (!meta || typeof meta !== 'object') return out;
    Object.keys(meta).slice(0, 4).forEach(function (k) {
      var v = meta[k];
      if (typeof v === 'number' && isFinite(v)) out[k] = v;
      else if (typeof v === 'string' && /^[A-Za-z0-9._-]{1,24}$/.test(v)) out[k] = v;
    });
    return out;
  }
  function hostOf(url) {
    try {
      var m = String(url || '').match(/^https?:\/\/([^/?#]+)/i);
      return m ? m[1].toLowerCase().slice(0, 64) : 'local';
    } catch (e) { return 'local'; }
  }

  function createPerf(opts) {
    opts = opts || {};
    var now = opts.now || function () {
      return (typeof performance !== 'undefined' && performance.now)
        ? performance.now() : Date.now();
    };
    var wall = opts.wall || function () { return Date.now(); };
    var storage = opts.storage || null;
    /* 浏览器里 bootAt=0：performance.now() 本身就是距页面导航开始的毫秒，
       冷启动见图从导航算起才真实；node 单测注入假时钟时从创建时间算。 */
    var bootAt = opts.bootAt != null ? opts.bootAt : now();
    var bootWall = wall();
    var samples = {};       /* name -> [ms,...] */
    var counters = {};      /* name -> n */
    var hosts = {};         /* host -> {n, fail} */
    var marks = {};         /* name -> t */
    var events = [];        /* {t, name, ms, meta} */
    var pendingChart = null;/* {sym, t0, kind} 等出图 */
    var coldChartMs = null;
    var lastSaveAt = 0, memTimer = null, prevSession = null;

    if (storage) {
      try {
        var raw = storage.getItem(STORAGE_KEY);
        if (raw) prevSession = JSON.parse(raw);
      } catch (e) { prevSession = null; }
    }

    function pushEvent(name, ms, meta) {
      events.push({ t: Math.round(now() - bootAt), name: name,
        ms: ms == null ? null : r1(ms), meta: safeMeta(meta) });
      if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS);
    }
    function record(name, ms, meta) {
      if (typeof ms !== 'number' || !isFinite(ms) || ms < 0) return null;
      var arr = samples[name] || (samples[name] = []);
      arr.push(ms);
      if (arr.length > MAX_SAMPLES) arr.splice(0, arr.length - MAX_SAMPLES);
      pushEvent(name, ms, meta);
      maybeSave();
      return ms;
    }
    function count(name, n) {
      counters[name] = (counters[name] || 0) + (n == null ? 1 : n);
      return counters[name];
    }
    function mark(name) { marks[name] = now(); return marks[name]; }
    function measure(name, sinceMark, meta) {
      var t0 = typeof sinceMark === 'number' ? sinceMark : marks[sinceMark];
      if (t0 == null) return null;
      return record(name, now() - t0, meta);
    }
    /* 切币/冷启动：先登记期望，K线真画出来时 chartShown 结算。
       旧币晚回不结算新币（sym 不符直接忽略），与 loadChart 防串图同口径。 */
    function expectChart(sym, kind) {
      pendingChart = { sym: String(sym || '').toUpperCase(), t0: now(), kind: kind || 'switch' };
    }
    function chartShown(sym) {
      sym = String(sym || '').toUpperCase();
      if (coldChartMs == null) {
        coldChartMs = now() - bootAt;
        record('coldChart', coldChartMs, { sym: sym });
        if (pendingChart && pendingChart.kind === 'cold') pendingChart = null;
        return coldChartMs;
      }
      if (pendingChart && pendingChart.sym === sym) {
        var ms = now() - pendingChart.t0;
        pendingChart = null;
        return record('switchSymbol', ms, { sym: sym });
      }
      return null;
    }
    function noteRequest(url, ms, ok) {
      count('reqTotal'); if (!ok) count('reqFail');
      var h = hostOf(url);
      if (!hosts[h] && Object.keys(hosts).length >= MAX_HOSTS) h = 'other';
      var b = hosts[h] || (hosts[h] = { n: 0, fail: 0 });
      b.n++; if (!ok) b.fail++;
      if (typeof ms === 'number') record('req', ms, { host: h });
    }
    /* 包一层 fetch 只计数计时，不改参数不改结果；重复包直接返回原函数。 */
    function wrapFetch(fn) {
      if (typeof fn !== 'function' || fn._crPerfWrapped) return fn;
      var wrapped = function () {
        var url = arguments[0] && arguments[0].url ? arguments[0].url : arguments[0];
        var t0 = now(), self = this, args = arguments;
        var p;
        try { p = fn.apply(self, args); } catch (e) {
          noteRequest(url, now() - t0, false); throw e;
        }
        if (p && typeof p.then === 'function') {
          return p.then(function (r) {
            noteRequest(url, now() - t0, !r || r.ok !== false); return r;
          }, function (e) { noteRequest(url, now() - t0, false); throw e; });
        }
        noteRequest(url, now() - t0, true);
        return p;
      };
      wrapped._crPerfWrapped = true;
      return wrapped;
    }
    function sampleMemory(mem) {
      var m = mem;
      if (!m && typeof performance !== 'undefined') m = performance.memory;
      if (!m || !m.usedJSHeapSize) return null;
      var mb = m.usedJSHeapSize / 1048576;
      record('memMB', mb);
      return r1(mb);
    }
    function startMemorySampler(intervalMs, timers) {
      timers = timers || {};
      var setI = timers.setInterval || (typeof setInterval !== 'undefined' ? setInterval : null);
      if (!setI || memTimer) return null;
      sampleMemory();
      memTimer = setI(function () { sampleMemory(); },
        Math.max(10000, intervalMs || 60000));
      if (memTimer && typeof memTimer.unref === 'function') memTimer.unref();
      return memTimer;
    }
    function stopMemorySampler(timers) {
      var clearI = (timers && timers.clearInterval) ||
        (typeof clearInterval !== 'undefined' ? clearInterval : null);
      if (memTimer && clearI) clearI(memTimer);
      memTimer = null;
    }
    function statOf(arr) {
      var s = arr.slice().sort(function (a, b) { return a - b; });
      var sum = s.reduce(function (a, b) { return a + b; }, 0);
      return { n: s.length, avg: r1(sum / s.length), p50: r1(pct(s, 0.5)),
        p95: r1(pct(s, 0.95)), max: r1(s[s.length - 1]),
        last: r1(arr[arr.length - 1]) };
    }
    function summary() {
      var out = { bootWall: bootWall, uptimeMs: Math.round(now() - bootAt),
        coldChartMs: coldChartMs == null ? null : r1(coldChartMs),
        metrics: {}, counters: {}, hosts: {}, events: events.length };
      Object.keys(samples).forEach(function (k) { out.metrics[k] = statOf(samples[k]); });
      Object.keys(counters).forEach(function (k) { out.counters[k] = counters[k]; });
      Object.keys(hosts).forEach(function (k) {
        out.hosts[k] = { n: hosts[k].n, fail: hosts[k].fail }; });
      return out;
    }
    function maybeSave(force) {
      if (!storage) return false;
      var t = wall();
      if (!force && t - lastSaveAt < SAVE_MIN_MS) return false;
      lastSaveAt = t;
      try {
        storage.setItem(STORAGE_KEY, JSON.stringify(
          { savedAt: t, summary: summary() }));
        return true;
      } catch (e) { return false; }
    }
    function fmtMs(ms) {
      if (ms == null) return '未知';
      return ms >= 1000 ? (ms / 1000).toFixed(2) + '秒' : Math.round(ms) + 'ms';
    }
    /* 一键分享文本：只含指标数字与域名计数，无密钥/地址/完整URL。 */
    function shareText(version) {
      var s = summary();
      var lines = ['【链上雷达性能报告】' + (version ? ' v' + version : '') +
        ' · 已运行' + fmtMs(s.uptimeMs)];
      lines.push('冷启动见图：' + fmtMs(s.coldChartMs));
      Object.keys(s.metrics).sort().forEach(function (k) {
        if (k === 'coldChart') return;
        var m = s.metrics[k], label = LABELS[k] || k;
        lines.push(label + '：' + m.n + '次 平均' +
          (k === 'memMB' ? m.avg + 'MB' : fmtMs(m.avg)) +
          ' p95 ' + (k === 'memMB' ? m.p95 + 'MB' : fmtMs(m.p95)) +
          ' 最大' + (k === 'memMB' ? m.max + 'MB' : fmtMs(m.max)));
      });
      var req = s.counters.reqTotal || 0, fail = s.counters.reqFail || 0;
      lines.push('网络请求：共' + req + '次 失败' + fail + '次' +
        (req ? '（失败率' + (fail / req * 100).toFixed(1) + '%）' : ''));
      var hs = Object.keys(s.hosts).sort(function (a, b) {
        return s.hosts[b].n - s.hosts[a].n; }).slice(0, 6);
      if (hs.length) lines.push('请求域名：' + hs.map(function (h) {
        return h + '×' + s.hosts[h].n +
          (s.hosts[h].fail ? '(失败' + s.hosts[h].fail + ')' : '');
      }).join('、'));
      if (prevSession && prevSession.summary &&
          prevSession.summary.coldChartMs != null)
        lines.push('上次冷启动见图：' + fmtMs(prevSession.summary.coldChartMs));
      return lines.join('\n');
    }
    function reset() {
      samples = {}; counters = {}; hosts = {}; events = [];
      pendingChart = null; /* coldChartMs 保留：冷启动只测一次 */
      maybeSave(true);
    }
    return { record: record, count: count, mark: mark, measure: measure,
      expectChart: expectChart, chartShown: chartShown,
      noteRequest: noteRequest, wrapFetch: wrapFetch,
      sampleMemory: sampleMemory, startMemorySampler: startMemorySampler,
      stopMemorySampler: stopMemorySampler, summary: summary,
      shareText: shareText, flush: function () { return maybeSave(true); },
      reset: reset, now: now,
      prevSession: function () { return prevSession; },
      _events: function () { return events.slice(); } };
  }

  var api = { createPerf: createPerf, hostOf: hostOf, safeMeta: safeMeta,
    LABELS: LABELS, STORAGE_KEY: STORAGE_KEY };

  /* ── 浏览器自动安装：小入口不挡内容（左下角小胶囊，点开才出面板）── */
  function installBrowser() {
    var storage = null;
    try { storage = global.localStorage; } catch (e) {}
    var perf = createPerf({ storage: storage, bootAt: 0 });
    api.instance = perf;
    /* 透传常用方法到 CRPerf 本体，app.js 一行调用 */
    ['record', 'count', 'mark', 'measure', 'expectChart', 'chartShown',
     'noteRequest', 'sampleMemory', 'summary', 'shareText', 'flush', 'reset',
     'now'].forEach(function (k) { api[k] = perf[k]; });
    try {
      if (typeof global.fetch === 'function')
        global.fetch = perf.wrapFetch(global.fetch.bind(global));
    } catch (e) {}
    try {
      if (global.PerformanceObserver) {
        new global.PerformanceObserver(function (list) {
          list.getEntries().forEach(function (en) {
            perf.record('longtask', en.duration); });
        }).observe({ entryTypes: ['longtask'] });
      }
    } catch (e) {}
    perf.startMemorySampler(60000);
    try {
      global.addEventListener('visibilitychange', function () {
        if (global.document && global.document.hidden) perf.flush();
      });
      global.addEventListener('pagehide', function () { perf.flush(); });
    } catch (e) {}

    function esc(s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;',
          "'": '&#39;' }[c];
      });
    }
    function versionText() {
      var b = global.document && global.document.querySelector('.ver-badge');
      return b ? b.textContent.replace(/^v/i, '').trim() : '';
    }
    function copyShare(btn) {
      var text = perf.shareText(versionText());
      function done() { if (btn) { btn.textContent = '已复制，发给Amani即可';
        setTimeout(function () { btn.textContent = '复制性能报告'; }, 2000); } }
      try {
        if (global.navigator && global.navigator.clipboard &&
            global.navigator.clipboard.writeText) {
          global.navigator.clipboard.writeText(text).then(done, function () {});
          return;
        }
      } catch (e) {}
      try {
        var ta = global.document.createElement('textarea');
        ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
        global.document.body.appendChild(ta); ta.select();
        global.document.execCommand('copy'); ta.remove(); done();
      } catch (e) {}
    }
    api.copyShare = copyShare;
    /* 「我的」页性能卡（app.js renderMine 插入），与小胶囊共用同一份数据 */
    api.cardHTML = function () {
      var s = perf.summary();
      return '<div class="mine-card cr-perf-card"><h3>性能计量</h3>' +
        '<p class="muted small">冷启动见图 ' +
        (s.coldChartMs == null ? '测量中…' : Math.round(s.coldChartMs) + 'ms') +
        ' · 请求 ' + (s.counters.reqTotal || 0) + ' 次（失败 ' +
        (s.counters.reqFail || 0) + '）· 已运行 ' +
        Math.round(s.uptimeMs / 1000) + ' 秒。卡/慢/闪时复制报告发给 Amani，按数字修。</p>' +
        '<div class="btn-row"><button class="btn sm" id="minePerfCopy">复制性能报告</button>' +
        '<button class="btn ghost sm" id="minePerfReset">清零重测</button></div></div>';
    };
    api.bindCard = function (root) {
      var doc = root || global.document;
      var c = doc.getElementById && doc.getElementById('minePerfCopy');
      if (c) c.onclick = function () { copyShare(c); };
      var r = doc.getElementById && doc.getElementById('minePerfReset');
      if (r) r.onclick = function () { perf.reset();
        r.textContent = '已清零'; };
    };
    function mountPill() {
      var doc = global.document;
      if (!doc || !doc.body || doc.getElementById('crPerfPill')) return;
      var pill = doc.createElement('button');
      pill.id = 'crPerfPill'; pill.className = 'cr-perf-pill';
      pill.type = 'button'; pill.textContent = '⏱性能';
      pill.title = '性能计量：冷启动/切币/扫描/请求/内存，点开看数字';
      var panel = doc.createElement('div');
      panel.id = 'crPerfPanel'; panel.className = 'cr-perf-panel'; panel.hidden = true;
      pill.onclick = function () {
        if (!panel.hidden) { panel.hidden = true; return; }
        panel.innerHTML = '<div class="cr-perf-head"><b>性能计量</b>' +
          '<button type="button" class="cr-perf-x" id="crPerfClose">×</button></div>' +
          '<pre class="cr-perf-pre">' + esc(perf.shareText(versionText())) + '</pre>' +
          '<div class="btn-row"><button type="button" class="btn sm" id="crPerfCopy">复制性能报告</button>' +
          '<button type="button" class="btn ghost sm" id="crPerfReset">清零重测</button></div>';
        panel.hidden = false;
        var x = doc.getElementById('crPerfClose');
        if (x) x.onclick = function () { panel.hidden = true; };
        var cp = doc.getElementById('crPerfCopy');
        if (cp) cp.onclick = function () { copyShare(cp); };
        var rs = doc.getElementById('crPerfReset');
        if (rs) rs.onclick = function () { perf.reset(); panel.hidden = true; };
      };
      doc.body.appendChild(pill); doc.body.appendChild(panel);
      perf.record('domReady', perf.summary().uptimeMs);
      if (global.requestAnimationFrame)
        global.requestAnimationFrame(function () {
          global.requestAnimationFrame(function () {
            perf.record('firstPaint', perf.summary().uptimeMs);
          });
        });
    }
    if (global.document) {
      if (global.document.readyState === 'loading')
        global.document.addEventListener('DOMContentLoaded', mountPill);
      else mountPill();
    }
    return perf;
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    try { installBrowser(); } catch (e) { /* 埋点失败绝不影响主程序 */ }
  }
  global.CRPerf = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
