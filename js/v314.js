/* v3.14 四线：链上DEX数据源 / 数据新鲜度 / 信号共振置信门槛 / 导航精简计划
   纯函数可单测（Node require），浏览器侧挂 window.CR314。 */
(function (root) {
  'use strict';
  function num(x) { var n = parseFloat(x); return isFinite(n) ? n : null; }

  /* DexScreener search 响应 → 流动性最高的同名池（过滤小池子防价格失真） */
  function parseDexScreener(json, sym) {
    var pairs = (json && json.pairs) || [];
    var want = String(sym || '').toUpperCase();
    var rows = pairs.filter(function (p) {
      return p && p.baseToken && String(p.baseToken.symbol || '').toUpperCase() === want &&
        num(p.priceUsd) > 0 && ((p.liquidity && num(p.liquidity.usd)) || 0) >= 50000;
    }).map(function (p) {
      return { source: 'DexScreener', chain: p.chainId || '', dex: p.dexId || '',
        price: num(p.priceUsd), liquidity: num(p.liquidity && p.liquidity.usd),
        volume24h: num(p.volume && p.volume.h24),
        change24h: num(p.priceChange && p.priceChange.h24), url: p.url || '' };
    }).sort(function (a, b) { return (b.liquidity || 0) - (a.liquidity || 0); });
    return rows[0] || null;
  }
  /* GeckoTerminal search/pools 响应 → 同名池 */
  function parseGecko(json, sym) {
    var data = (json && json.data) || [];
    var want = String(sym || '').toUpperCase();
    var rows = data.filter(function (d) {
      var a = (d && d.attributes) || {};
      return String(a.name || '').toUpperCase().indexOf(want + ' /') === 0 &&
        num(a.base_token_price_usd) > 0 && (num(a.reserve_in_usd) || 0) >= 50000;
    }).map(function (d) {
      var a = d.attributes;
      return { source: 'GeckoTerminal', chain: String(d.id || '').split('_')[0] || '',
        dex: '', price: num(a.base_token_price_usd), liquidity: num(a.reserve_in_usd),
        volume24h: num(a.volume_usd && a.volume_usd.h24),
        change24h: num(a.price_change_percentage && a.price_change_percentage.h24), url: '' };
    }).sort(function (a, b) { return (b.liquidity || 0) - (a.liquidity || 0); });
    return rows[0] || null;
  }
  /* DEX 价与交易所价偏差判定：>5% 标不可信（小池子/包装币常见） */
  function dexVerdict(dexPrice, cexPrice) {
    if (!(dexPrice > 0) || !(cexPrice > 0)) return { ok: false, devPct: null, label: '无交易所价可对照，仅作参考' };
    var dev = (dexPrice - cexPrice) / cexPrice * 100;
    if (Math.abs(dev) <= 2) return { ok: true, devPct: dev, label: '与交易所价一致（偏差 ' + dev.toFixed(2) + '%）' };
    if (Math.abs(dev) <= 5) return { ok: true, devPct: dev, label: '与交易所价偏差 ' + dev.toFixed(2) + '%，谨慎参考' };
    return { ok: false, devPct: dev, label: '与交易所价偏差 ' + dev.toFixed(1) + '%，池子可能失真，不可信' };
  }
  /* 数据新鲜度标注 */
  function freshnessLabel(ts, now) {
    if (!ts) return { level: 'none', label: '暂无数据' };
    var age = Math.max(0, (now || Date.now()) - ts);
    if (age < 15000) return { level: 'live', label: '实时' };
    if (age < 90000) return { level: 'fresh', label: Math.round(age / 1000) + '秒前更新' };
    if (age < 600000) return { level: 'stale', label: Math.round(age / 60000) + '分钟前更新，偏旧' };
    return { level: 'expired', label: '数据已过期 ' + Math.round(age / 60000) + ' 分钟，勿据此下单' };
  }
  /* 多周期共振门槛：periodSignals=[{period,direction:'long'|'short'|'neutral',strength}]
     至少两个周期同向且均强度≥60 才 pass；反向周期存在则扣分。 */
  function resonanceGate(periodSignals) {
    var sig = (periodSignals || []).filter(function (s) { return s && s.direction && s.direction !== 'neutral'; });
    if (sig.length < 2) return { pass: false, score: 0, direction: null, label: '周期信号不足两个，不判共振' };
    var longs = sig.filter(function (s) { return s.direction === 'long' && (s.strength || 0) >= 60; });
    var shorts = sig.filter(function (s) { return s.direction === 'short' && (s.strength || 0) >= 60; });
    var dir = longs.length >= shorts.length ? 'long' : 'short';
    var same = dir === 'long' ? longs : shorts;
    var opp = sig.filter(function (s) { return s.direction !== dir; }).length;
    var score = same.length * 30 + Math.min(20, same.reduce(function (a, s) { return a + ((s.strength || 60) - 60); }, 0)) - opp * 25;
    var pass = same.length >= 2 && score >= 55;
    return { pass: pass, score: Math.max(0, Math.min(100, score)), direction: pass ? dir : null,
      label: pass ? ('多周期共振' + (dir === 'long' ? '做多' : '做空') + '（' + same.length + '周期同向' + (opp ? '，' + opp + '周期反向' : '') + '）')
                  : '未形成多周期共振（同向强信号 ' + same.length + ' 个）' };
  }
  /* 成绩单反馈调参：样本≥20 且胜率低 → 抬高置信门槛；胜率高且盈亏比好 → 小幅放宽（不低于70） */
  function confidenceGate(baseThreshold, scorecard) {
    var base = baseThreshold || 78, sc = scorecard || {};
    if (!sc.total || sc.total < 20) return { threshold: base, label: '成绩单样本 ' + (sc.total || 0) + ' 笔（<20），门槛维持 ' + base };
    if (sc.winRate < 40) return { threshold: Math.min(92, base + 6), label: '成绩单胜率 ' + sc.winRate + '% 偏低，门槛抬高到 ' + Math.min(92, base + 6) };
    if (sc.winRate >= 55 && (sc.profitFactor || 0) >= 1.3)
      return { threshold: Math.max(70, base - 3), label: '成绩单胜率 ' + sc.winRate + '% 且盈亏比 ' + sc.profitFactor + '，门槛小幅放宽到 ' + Math.max(70, base - 3) };
    return { threshold: base, label: '成绩单胜率 ' + sc.winRate + '%，门槛维持 ' + base };
  }
  /* 导航精简计划：底部只留高频 5 个，低频收进「我的/更多」 */
  var NAV_PLAN = { primary: ['market', 'chart', 'smart', 'advisor', 'mine'],
    more: ['klineopt', 'analysis', 'order', 'pro', 'alerts', 'paper', 'auto', 'flow', 'news', 'risk', 'review', 'logs'] };
  /* 功能百科推荐路径（新手先看这条线） */
  var RECOMMENDED_PATH = ['行情组合筛选找强币', 'K线看AI标注与成绩单', '聪明钱看共识', 'AI参谋看结论与剧本', '自动模拟先跑50笔再谈真实'];

  /* 一手消息方向标注：交易所公告事件类型 → 利多/利空/提示（公开信息，非内幕） */
  function directionTag(type) {
    var t = String(type || '').toLowerCase();
    if (/delist|removal|monitoring|caution(?!_released)|warning|halt|suspend/.test(t))
      return { side: 'sell', label: '利空' };
    if (/listing|listed|launch|caution_released|released|addition/.test(t))
      return { side: 'buy', label: '利多' };
    return { side: 'info', label: '提示' };
  }
  function parseListingEvents(json, limit) {
    var evs = (json && json.events) || [];
    return evs.slice(0, limit || 20).map(function (e) {
      var tag = directionTag(e.type);
      return { symbol: String(e.ticker || '').toUpperCase(), cex: e.cex || '',
        type: e.type || '', side: tag.side, label: tag.label,
        time: e.detected_at_us ? Math.floor(e.detected_at_us / 1000) : null,
        source: 'CryptoListing 公开公告流' };
    }).filter(function (e) { return e.symbol; });
  }
  /* 多渠道公开消息聚合：可信度分级 + 去重。只聚合公开渠道，不获取非公开内幕。 */
  var SOURCE_CRED = { '交易所公告': 95, 'CryptoListing 公开公告流': 85,
    'CoinDesk': 80, 'Cointelegraph': 75, '链上大额异动': 90, '公开社媒': 40 };
  function credibility(source) { return SOURCE_CRED[source] != null ? SOURCE_CRED[source] : 50; }
  function dedupeNews(items) {
    var seen = {}, out = [];
    (items || []).slice().sort(function (a, b) {
      return credibility(b.source) - credibility(a.source) || (b.time || 0) - (a.time || 0);
    }).forEach(function (n) {
      var key = String(n.symbol || '') + '|' + String(n.title || n.type || '')
        .toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, '').slice(0, 40);
      if (seen[key]) return; seen[key] = 1; out.push(n);
    });
    return out.sort(function (a, b) { return (b.time || 0) - (a.time || 0); });
  }
  function parseRss(xml, source, limit) {
    var items = [], re = /<item>([\s\S]*?)<\/item>/g, m;
    function tag(block, name) {
      var mm = block.match(new RegExp('<' + name + '>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?<\\/' + name + '>'));
      return mm ? mm[1].replace(/<[^>]+>/g, '').trim() : '';
    }
    while ((m = re.exec(String(xml || ''))) && items.length < (limit || 10)) {
      var title = tag(m[1], 'title'); if (!title) continue;
      var symM = title.match(/\b(BTC|ETH|SOL|XRP|DOGE|BNB|ADA|HYPE|PEPE)\b/);
      var bear = /hack|exploit|delist|ban|lawsuit|crash|liquidat|outflow/i.test(title);
      var bull = /etf|approval|listing|inflow|adoption|partnership|upgrade/i.test(title);
      items.push({ symbol: symM ? symM[1] : 'BTC', title: title, source: source,
        side: bear ? 'sell' : bull ? 'buy' : 'info',
        label: bear ? '利空' : bull ? '利多' : '提示',
        time: Date.parse(tag(m[1], 'pubDate')) || null, link: tag(m[1], 'link') });
    }
    return items;
  }
  /* 提醒分级：紧急强提醒重复直到确认；误报学习抬高同类门槛 */
  function alertGrade(level, cfg) {
    cfg = cfg || {};
    if (level >= 3) return { level: 3, label: '紧急', sound: 'urgent', vibrate: [300,100,300,100,300],
      banner: 'fullscreen', repeatMin: cfg.urgentRepeatMin || 5, untilAck: true };
    if (level === 2) return { level: 2, label: '重要', sound: 'important', vibrate: [180,80,180],
      banner: 'top', repeatMin: 0, untilAck: false };
    return { level: 1, label: '一般', sound: 'soft', vibrate: [60], banner: 'toast', repeatMin: 0, untilAck: false };
  }
  function falsePositiveAdjust(stats) {
    var st = stats || {}, total = (st.ack || 0) + (st.false || 0);
    if (total < 5) return { factor: 1, label: '反馈样本不足，门槛不变' };
    var rate = (st.false || 0) / total;
    if (rate >= 0.5) return { factor: 1.5, label: '误报率 ' + Math.round(rate*100) + '%，同类提醒门槛×1.5' };
    if (rate >= 0.3) return { factor: 1.25, label: '误报率 ' + Math.round(rate*100) + '%，同类提醒门槛×1.25' };
    return { factor: 1, label: '误报率低，门槛不变' };
  }
  /* v3.63 RSS/公告源退避（Issue #1）：成功间隔 15 分钟；429/403 按源退避
   * 30~60 分钟（读 Retry-After，夹在 30~60 分钟内），退避期零请求；
   * 单请求 8 秒 AbortController 超时 + inflight 合并（浏览器侧 refreshListings）。 */
  var NEWS_OK_INTERVAL_MS = 15 * 60000, NEWS_TIMEOUT_MS = 8000;
  var NEWS_BACKOFF_MIN_MS = 30 * 60000, NEWS_BACKOFF_MAX_MS = 60 * 60000;
  function parseRetryAfter(val, now) {
    if (val == null || val === '') return null;
    var sec = Number(val);
    if (isFinite(sec) && sec >= 0) return sec;
    var t = Date.parse(String(val));
    if (isFinite(t)) return Math.max(0, Math.round((t - (now || Date.now())) / 1000));
    return null;
  }
  /* status 429/403 → 退避毫秒：有 Retry-After 按其值夹 30~60 分钟；
   * 无则首犯 30 分钟、连犯（fails>=2）60 分钟。其他状态返回 0。 */
  function newsBackoffMs(status, retryAfterSec, fails) {
    if (status !== 429 && status !== 403) return 0;
    if (retryAfterSec != null && isFinite(retryAfterSec))
      return Math.min(NEWS_BACKOFF_MAX_MS, Math.max(NEWS_BACKOFF_MIN_MS, retryAfterSec * 1000));
    return (fails || 1) >= 2 ? NEWS_BACKOFF_MAX_MS : NEWS_BACKOFF_MIN_MS;
  }
  var api = { alertGrade: alertGrade, falsePositiveAdjust: falsePositiveAdjust, SOURCE_CRED: SOURCE_CRED, credibility: credibility, dedupeNews: dedupeNews,
    parseRetryAfter: parseRetryAfter, newsBackoffMs: newsBackoffMs,
    NEWS_OK_INTERVAL_MS: NEWS_OK_INTERVAL_MS, NEWS_TIMEOUT_MS: NEWS_TIMEOUT_MS,
    parseRss: parseRss, directionTag: directionTag, parseListingEvents: parseListingEvents, parseDexScreener: parseDexScreener, parseGecko: parseGecko, dexVerdict: dexVerdict,
    freshnessLabel: freshnessLabel, resonanceGate: resonanceGate, confidenceGate: confidenceGate,
    NAV_PLAN: NAV_PLAN, RECOMMENDED_PATH: RECOMMENDED_PATH };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.CR314 = api;

  /* ── 浏览器侧：链上 DEX 卡片（行情页底部）+ 新鲜度 ── */
  if (typeof document === 'undefined') return;
  var cache = {}, inflight = {};
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function fmtUsd(n) { if (n == null) return '--';
    if (Math.abs(n) >= 1e8) return '$' + (n / 1e8).toFixed(2) + '亿';
    if (Math.abs(n) >= 1e4) return '$' + (n / 1e4).toFixed(1) + '万';
    return '$' + n.toFixed(0); }
  function fetchDex(sym) {
    var now = Date.now();
    if (cache[sym] && now - cache[sym].ts < 60000) return Promise.resolve(cache[sym]);
    if (inflight[sym]) return inflight[sym];
    var ctrl = ('AbortController' in window) ? new AbortController() : null;
    var timer = ctrl && setTimeout(function () { ctrl.abort(); }, 8000);
    var opts = ctrl ? { signal: ctrl.signal } : {};
    var p1 = fetch('https://api.dexscreener.com/latest/dex/search?q=' + encodeURIComponent(sym), opts)
      .then(function (r) { return r.json(); }).then(function (j) { return parseDexScreener(j, sym); })
      .catch(function () { return null; });
    var p2 = fetch('https://api.geckoterminal.com/api/v2/search/pools?query=' + encodeURIComponent(sym), opts)
      .then(function (r) { return r.json(); }).then(function (j) { return parseGecko(j, sym); })
      .catch(function () { return null; });
    inflight[sym] = Promise.all([p1, p2]).then(function (rs) {
      if (timer) clearTimeout(timer);
      var best = rs.filter(Boolean).sort(function (a, b) { return (b.liquidity || 0) - (a.liquidity || 0); })[0] || null;
      var out = { ts: Date.now(), dex: best };
      cache[sym] = out; delete inflight[sym];
      return out;
    });
    return inflight[sym];
  }
  function renderDexCard() {
    var el = document.getElementById('dexCard');
    if (!el || typeof state === 'undefined') return;
    var sym = state.symbol || 'BTC';
    var cex = null;
    try { var t = (state.tickers || []).filter(function (x) { return x.symbol === sym; })[0];
      cex = t && t.price; } catch (e) {}
    fetchDex(sym).then(function (out) {
      if ((state.symbol || 'BTC') !== sym) return;
      var fresh = freshnessLabel(out.ts);
      if (!out.dex) {
        el.innerHTML = '<b>链上 DEX</b> <span class="muted small">' + esc(sym) +
          ' 暂无流动性≥$5万的链上池，或接口不可达（' + fresh.label + '）</span>';
        return;
      }
      var d = out.dex, v = dexVerdict(d.price, cex);
      el.innerHTML = '<b>链上 DEX</b> <span class="num">$' + esc(d.price) + '</span> ' +
        '<span class="muted small">' + esc(d.source) + ' · ' + esc(d.chain) + (d.dex ? '/' + esc(d.dex) : '') +
        ' · 流动性 ' + fmtUsd(d.liquidity) + ' · 24h量 ' + fmtUsd(d.volume24h) +
        (d.change24h != null ? ' · ' + (d.change24h >= 0 ? '+' : '') + d.change24h.toFixed(2) + '%' : '') +
        '<br>' + esc(v.label) + ' · ' + fresh.label + ' · 链上数据不经中心化平台，仅作补充备份</span>';
    });
  }
  api.renderDexCard = renderDexCard;
  var listingCache = { ts: 0, items: [] };
  /* v3.63 按源状态：until=退避到期时刻（期内零请求、返回该源缓存条目），
   * fails=连犯计数，inflight=在途 Promise（合并并发刷新）。 */
  var newsState = {}, listingInflight = null;
  function fetchNewsSource(key, url, parseFn) {
    var st = newsState[key] || (newsState[key] = { until: 0, fails: 0, items: [], inflight: null });
    if (Date.now() < st.until) return Promise.resolve(st.items); // 退避期不重复请求
    if (st.inflight) return st.inflight;
    var ctrl = ('AbortController' in window) ? new AbortController() : null;
    var timer = ctrl && setTimeout(function () { ctrl.abort(); }, NEWS_TIMEOUT_MS);
    st.inflight = fetch(url, ctrl ? { signal: ctrl.signal } : {}).then(function (r) {
      if (!r.ok) { /* v3.63 查 r.ok：429/403 按源退避 30~60 分钟，读 Retry-After */
        var ra = null;
        try { ra = parseRetryAfter(r.headers && r.headers.get && r.headers.get('retry-after')); } catch (e) {}
        st.fails++;
        var wait = newsBackoffMs(r.status, ra, st.fails);
        st.until = Date.now() + (wait || NEWS_OK_INTERVAL_MS); // 其他 HTTP 错误也歇 15 分钟防刷
        return st.items;
      }
      return r.text().then(function (txt) {
        st.fails = 0; st.until = 0;
        try { st.items = parseFn(txt) || []; } catch (e) { /* 解析失败保留旧条目 */ }
        return st.items;
      });
    }).catch(function () { /* 超时/网络失败：保留旧条目，歇一个成功间隔再试 */
      st.until = Date.now() + NEWS_OK_INTERVAL_MS;
      return st.items;
    }).then(function (items) {
      if (timer) clearTimeout(timer);
      st.inflight = null;
      return items;
    });
    return st.inflight;
  }
  api.listingHTML = function () {
    if (!listingCache.items.length) return '';
    return '<div class="pane-card"><h3>一手消息 · 多渠道公开聚合（公告/快讯/链上） <span class="ver-badge">v3.63</span></h3>' +
      listingCache.items.map(function (n) {
        var d = n.time ? new Date(n.time) : null;
        var ts = d ? (String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')) : '--';
        return '<button class="news-item" data-news-sym="' + esc(n.symbol) + '">' +
          '<span class="news-time num">' + ts + '</span><span class="news-body"><span class="news-title">' +
          '<span class="ns">' + esc(n.symbol) + '</span> ' + esc(n.title || ((n.cex || '') + ' ' + (n.type || ''))) + '</span>' +
           '<span class="news-sub" style="display:block">来源：' + esc(n.source) + ' · 可信度 ' + credibility(n.source) + ' · 公开渠道非内幕，点击看K线</span></span>' +
          '<span class="news-badge ' + n.side + '">' + n.label + '</span></button>';
      }).join('') + '</div>';
  };
  api.refreshListings = function () {
    /* v3.63 成功间隔放宽到 15 分钟；并发刷新合并为同一个在途 Promise */
    if (listingInflight) return listingInflight;
    if (Date.now() - listingCache.ts < NEWS_OK_INTERVAL_MS && listingCache.items.length)
      return Promise.resolve(listingCache.items);
    var jobs = [
      fetchNewsSource('cryptolisting', 'https://cryptolisting.ws/data/recent-announcements.json',
        function (txt) { return parseListingEvents(JSON.parse(txt), 20); }),
      fetchNewsSource('CoinDesk', 'https://www.coindesk.com/arc/outboundfeeds/rss/',
        function (txt) { return parseRss(txt, 'CoinDesk', 8); }),
      fetchNewsSource('Cointelegraph', 'https://cointelegraph.com/rss',
        function (txt) { return parseRss(txt, 'Cointelegraph', 8); })
    ];
    listingInflight = Promise.all(jobs)
      .then(function (parts) { listingCache = { ts: Date.now(),
        items: dedupeNews([].concat.apply([], parts)).slice(0, 30) };
        listingInflight = null;
        if (typeof renderNews === 'function') renderNews();
        return listingCache.items; })
      .catch(function () { listingInflight = null; return listingCache.items; });
    return listingInflight;
  };
  api._newsState = newsState; // 自查/测试可见退避状态
  document.addEventListener('DOMContentLoaded', function () {
    setTimeout(renderDexCard, 2500); setTimeout(function () { api.refreshListings(); }, 3500);
    setInterval(function () { api.refreshListings(); }, NEWS_OK_INTERVAL_MS); /* v3.63 15 分钟 */
    setInterval(function () {
      if (document.body.dataset.mtab === 'market' || window.innerWidth > 768) renderDexCard();
    }, 60000);
  });
})(typeof window !== 'undefined' ? window : globalThis);

/* v3.14 机构级质感：命令面板/快捷键/工作区/表格密度排序/状态栏新鲜度 */
(function () {
  if (typeof document === 'undefined') return;
  var COMMANDS = [
    { name: '去行情', run: function () { setMobileTab('market'); } },
    { name: '去K线', run: function () { setMobileTab('chart'); } },
    { name: '去聪明钱', run: function () { setMobileTab('smart'); } },
    { name: '去AI参谋', run: function () { setMobileTab('advisor'); } },
    { name: '去AI分析（Bug/优化总结）', run: function () { setMobileTab('analysis'); } },
    { name: '去K线优化', run: function () { openKlineOpt(); } },
    { name: '去下单工具', run: function () { setMobileTab('order'); setBottomTab('order'); } },
    { name: '去专业页', run: function () { setMobileTab('order'); setBottomTab('pro'); } },
    { name: '去提醒中心', run: function () { setMobileTab('order'); setBottomTab('alerts'); } },
    { name: '打开 Amani 智能体', run: function () { openAgent(); } },
    { name: '功能百科', run: function () { openHelp(null); } },
    { name: '保存工作区（币种/周期/页签）', run: saveWorkspace },
    { name: '恢复工作区', run: restoreWorkspace },
    { name: '表格密度切换（紧凑/舒适）', run: toggleDensity },
    { name: '刷新链上DEX数据', run: function () { if (window.CR314) CR314.renderDexCard(); } }
  ];
  function saveWorkspace() {
    try { localStorage.setItem('cr314-workspace', JSON.stringify({
      symbol: state.symbol, period: state.period, mtab: document.body.dataset.mtab,
      btab: state.bottomTab, layout: state.layout, ts: Date.now() })); } catch (e) {}
  }
  function restoreWorkspace() {
    try { var w = JSON.parse(localStorage.getItem('cr314-workspace') || 'null'); if (!w) return;
      if (w.symbol) selectSymbol(w.symbol);
      if (w.period && typeof setPeriod === 'function') setPeriod(w.period);
      if (w.mtab) setMobileTab(w.mtab);
      if (w.btab) setBottomTab(w.btab);
    } catch (e) {}
  }
  function toggleDensity() {
    document.body.classList.toggle('density-compact');
    try { localStorage.setItem('cr314-density', document.body.classList.contains('density-compact') ? 'compact' : 'cozy'); } catch (e) {}
  }
  function openPalette() {
    var old = document.getElementById('cmdPalette'); if (old) old.remove();
    var wrap = document.createElement('div'); wrap.id = 'cmdPalette'; wrap.className = 'cmd-palette';
    wrap.innerHTML = '<div class="cmd-box"><input id="cmdInput" type="search" placeholder="输入命令或币种，如 BTC / 参谋 / 工作区（Esc 关闭）" autocomplete="off">' +
      '<div id="cmdList" class="cmd-list"></div>' +
      '<div class="muted small">快捷键：Ctrl+K 命令面板 · / 搜币 · J/K 切自选 · 1-8 周期 · S 聪明钱 · T 终端 · A 智能体 · D 主题</div></div>';
    document.body.appendChild(wrap);
    var input = wrap.querySelector('#cmdInput'), list = wrap.querySelector('#cmdList');
    function render(q) {
      q = (q || '').trim();
      var items = COMMANDS.filter(function (c) { return !q || c.name.indexOf(q) >= 0; });
      var coin = /^[A-Za-z0-9]{2,12}$/.test(q) ? [{ name: '打开币种 ' + q.toUpperCase(), run: function () {
        selectSymbol(q.toUpperCase()); setMobileTab('chart'); } }] : [];
      var all = coin.concat(items);
      list.innerHTML = all.map(function (c, i) {
        return '<button class="cmd-item' + (i === 0 ? ' on' : '') + '" data-i="' + i + '">' + c.name + '</button>';
      }).join('') || '<div class="muted small" style="padding:10px">无匹配命令</div>';
      list.querySelectorAll('.cmd-item').forEach(function (b) {
        b.onclick = function () { wrap.remove(); try { all[+b.dataset.i].run(); } catch (e) {} };
      });
      input.onkeydown = function (e) {
        if (e.key === 'Enter' && all[0]) { wrap.remove(); try { all[0].run(); } catch (err) {} }
        if (e.key === 'Escape') wrap.remove();
      };
    }
    input.oninput = function () { render(input.value); };
    wrap.onclick = function (e) { if (e.target === wrap) wrap.remove(); };
    render(''); setTimeout(function () { input.focus(); }, 30);
  }
  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 'k') {
      e.preventDefault(); openPalette();
    }
  });
  /* 表格：点表头排序（数值优先） */
  document.addEventListener('click', function (e) {
    var th = e.target.closest && e.target.closest('th');
    if (!th || !th.parentElement) return;
    var table = th.closest('table'); if (!table || !table.tBodies[0]) return;
    var idx = Array.prototype.indexOf.call(th.parentElement.children, th);
    var rows = Array.prototype.slice.call(table.tBodies[0].rows);
    var dir = th.dataset.sortDir === 'asc' ? -1 : 1; th.dataset.sortDir = dir === 1 ? 'asc' : 'desc';
    rows.sort(function (a, b) {
      var x = (a.cells[idx] || {}).textContent || '', y = (b.cells[idx] || {}).textContent || '';
      var nx = parseFloat(String(x).replace(/[^0-9.\-]/g, '')), ny = parseFloat(String(y).replace(/[^0-9.\-]/g, ''));
      if (isFinite(nx) && isFinite(ny)) return (nx - ny) * dir;
      return String(x).localeCompare(String(y)) * dir;
    });
    rows.forEach(function (r) { table.tBodies[0].appendChild(r); });
  });
  document.addEventListener('DOMContentLoaded', function () {
    try { if (localStorage.getItem('cr314-density') === 'compact')
      document.body.classList.add('density-compact'); } catch (e) {}
    /* 状态栏新鲜度：每 5 秒按 sbUpdated 文本年龄标注（无则显示 --） */
    var sb = document.getElementById('statusbar');
    if (sb && !document.getElementById('sbFresh')) {
      var span = document.createElement('span');
      span.className = 'sb-item hide-m'; span.id = 'sbFresh'; span.textContent = '新鲜度 --';
      sb.insertBefore(span, sb.querySelector('.spacer'));
    }
    setInterval(function () {
      var el = document.getElementById('sbFresh'); if (!el) return;
      var up = document.getElementById('sbUpdated');
      el.textContent = '更新 ' + ((up && up.textContent) || '--');
    }, 5000);
  });
  window.CR314.openPalette = openPalette;
  window.CR314.vibrateOn = function (level) {
    try { if (localStorage.getItem('cr314-vibrate') === 'off') return false;
      if (level && localStorage.getItem('cr314-vibrate-' + level) === 'off') return false;
      return true; } catch (e) { return true; } };
  window.CR314.testVibrate = function (level) {
    if (!window.CR314.vibrateOn(level) || !navigator.vibrate) return false;
    try { navigator.vibrate(alertGrade(level).vibrate); return true; } catch (e) { return false; } };
  window.CR314.showUrgent = function (text) {
    var old = document.getElementById('urgentBanner'); if (old) old.remove();
    if (window.CR314._urgentRep) { clearInterval(window.CR314._urgentRep); window.CR314._urgentRep = null; } /* v3.32 防震动定时器叠加 */
    var el = document.createElement('div'); el.id = 'urgentBanner'; el.className = 'urgent-banner';
    el.innerHTML = '<b>紧急提醒</b><div>' + text + '</div>' +
      '<div class="btn-row"><button class="btn sm" id="urgentAck">知道了</button>' +
      '<button class="btn ghost sm" id="urgentFalse">这是误报</button></div>' +
      '<div class="muted small">未确认每5分钟重复提醒 · 请先打开通知权限（设置→应用→链上雷达→通知）</div>';
    document.body.appendChild(el);
    if (window.CR314.vibrateOn(3) && navigator.vibrate) { try { navigator.vibrate([300,100,300,100,300]); } catch (e) {} }
    var rep = window.CR314._urgentRep = setInterval(function () {
      if (!document.getElementById('urgentBanner')) { clearInterval(rep); return; }
      if (window.CR314.vibrateOn(3) && navigator.vibrate) { try { navigator.vibrate([300,100,300]); } catch (e) {} }
    }, 300000);
    el.querySelector('#urgentAck').onclick = function () { bumpStat('ack'); clearInterval(rep); el.remove(); };
    el.querySelector('#urgentFalse').onclick = function () { bumpStat('false'); clearInterval(rep); el.remove(); };
    function bumpStat(k) { try { var st = JSON.parse(localStorage.getItem('cr314-alert-stats') || '{}');
      st[k] = (st[k] || 0) + 1; localStorage.setItem('cr314-alert-stats', JSON.stringify(st)); } catch (e) {} }
  };
  window.CR314.saveWorkspace = saveWorkspace;
  window.CR314.restoreWorkspace = restoreWorkspace;
})();
