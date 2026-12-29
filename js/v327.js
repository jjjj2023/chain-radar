/* 链上雷达 v3.27 —— 今日决策三屏卡片（今日决策 / 持仓风险 / 成绩单）
 * 渲染到首页顶部（#homeBody 内 .home-wrap 首位），app.js 重绘首页后由
 * MutationObserver 自动补回，不改 app.js 的 renderHome。
 *
 * 铁律（与 decision-core.js 一致）：
 *  - 默认弃权（ABSTAIN）明示：没有 point-in-time 日线/趋势分等真实输入时，
 *    decide() 必然弃权，卡片如实展示弃权理由，绝不编造概率/期望/分数。
 *  - 数据不足一律标「未知 / 样本不足」，不拿 0 或估算值冒充。
 *  - 账本 append-only 哈希链（CRDecisionCore.createLedger），持久化到
 *    localStorage「chainradar.decision.ledger.v1」；每日决策自动入账一次
 *    （同日只记一次），校验失败时保留原数据不覆盖。
 *  - 旧追涨评分（scoreDirection）只是影子对照：开关默认关，不决定下单；
 *    本卡片只展示其状态，用户显式开启才恢复旧模拟下单（仍纯模拟）。
 *  - 本文件不下单、不连交易所；持仓/成绩只读本机自动模拟记录
 *    （localStorage「chainradar.autosim.v1」），真实交易默认关不变。
 * Node 可 require 纯函数（buildModel/cardsHTML）做单测，无 DOM 时不报错。 */
(function (root) {
  'use strict';
  var VERSION = '3.49';
  var LEDGER_KEY = 'chainradar.decision.ledger.v1';
  var LEDGER_BACKUP_KEY = 'chainradar.decision.ledger.v1.corrupt-backup';
  var AUTOSIM_KEY = 'chainradar.autosim.v1';
  var UI_KEY = 'chainradar.ui.v2';
  var LEGACY_KEY = 'chainradar.v327.legacyOrder';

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

  /* ── 账本：localStorage 持久化（storage 可注入，便于单测） ── */
  function loadLedger(storage, dc) {
    dc = dc || core();
    if (!dc) return { ledger: null, error: '决策核心未加载（decision-core.js），账本未知' };
    var raw = null;
    try { raw = storage && storage.getItem(LEDGER_KEY); } catch (e) {}
    if (!raw) return { ledger: dc.createLedger(), error: null, fresh: true };
    try {
      return { ledger: dc.ledgerFromJSON(raw), error: null, fresh: false };
    } catch (e) {
      /* 校验失败：原样备份、绝不静默覆盖/清空，卡片明示 */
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
  /* 每日决策入账一次：同日已有 DECISION 不重复追加（decisionId 含 asOf
     时间戳、每次渲染都变，不能拿它去重，否则账本会被定时刷新刷爆） */
  function ensureTodayRecorded(storage, dc, decision, now) {
    var loaded = loadLedger(storage, dc);
    if (!loaded.ledger) return { ok: false, error: loaded.error, count: null, head: null, appended: false };
    var key = todayKey(now), entries = loaded.ledger.entries(), exists = false;
    for (var i = 0; i < entries.length; i++) {
      var p = entries[i].payload || {};
      if (entries[i].type === 'DECISION' && p.dateKey === key) { exists = true; break; }
    }
    var appended = false;
    if (!exists && decision) {
      loaded.ledger.append('DECISION', { dateKey: key, version: VERSION, decision: decision },
        decision.asOf || now);
      appended = saveLedger(storage, loaded.ledger);
    }
    var v = loaded.ledger.verify();
    return { ok: v.ok, error: v.ok ? null : ('账本校验未通过：' + v.reason),
      count: loaded.ledger.length(), head: loaded.ledger.head(), appended: appended, exists: exists };
  }

  /* ── 模型：只用真实已有数据；缺什么标未知，不补位 ──
   * input: {now, symbol, autosim:{config,positions,trades,equity,shadowLog}|null,
   *         legacyOrderOn:boolean} */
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

    /* 今日决策：UI 层尚无 point-in-time 日线管道，故只传真实风控状态，
       trend/momentum/funding 一律不传——decide() 据此默认弃权并列明理由。
       接入真实日线后在此传 trend/momentum/funding 即可，出口不变。 */
    var decision = null, decisionError = null;
    if (dc) {
      try {
        decision = dc.decide({
          hypothesisId: 'H-TREND',
          symbol: input.symbol || null,
          asOf: now,
          risk: { equity: equity, dayPnlPct: dayPnlPct, requestedRiskPct: 1 }
        });
      } catch (e) { decisionError = '决策引擎异常：' + (e && e.message || e); }
    } else decisionError = '决策核心未加载（decision-core.js），今日决策未知，按弃权处理';

    var risk = dc ? dc.assessRisk({ equity: equity, dayPnlPct: dayPnlPct, requestedRiskPct: 1 }) : null;
    var openMargin = positions ? positions.reduce(function (a, p) { return a + (num(p.amountUsd) || 0); }, 0) : null;
    var openRiskPct = (openMargin !== null && equity !== null && equity > 0)
      ? openMargin / equity * 100 : null;

    /* 成绩单：旧模拟成交按 R 口径换算（1R = 单笔保证金 × 止损%），
       换算不了的笔不进成绩单并计数明示；失效单全计入（核心口径）。 */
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
      hypotheses: dc ? dc.listHypotheses() : [],
      equity: equity, dayPnl: dayPnl, dayPnlPct: dayPnlPct,
      positions: positions, openMargin: openMargin, openRiskPct: openRiskPct, risk: risk,
      card: card, cardSkipped: skipped, stopPct: stopPct,
      shadowCount: autosim && Array.isArray(autosim.shadowLog) ? autosim.shadowLog.length : null,
      legacyOrderOn: input.legacyOrderOn === true,
      autosimKnown: !!autosim
    };
  }

  var ACTION_ZH = { ABSTAIN: '弃权（ABSTAIN）', LONG: '做多（LONG）',
    SHORT: '做空（SHORT）', FUNDING_HARVEST: '资金费率收割（FUNDING_HARVEST）' };
  var TIER_ZH = { normal: '正常', reduce: '减半（当日亏≥2%）', pause: '暂停新开仓（当日亏≥3%）',
    halt: '熔断全停（当日亏≥5%）', unknown: '未知（缺当日盈亏，按暂停处理）' };

  function cardsHTML(m, ledgerInfo) {
    m = m || buildModel({});
    ledgerInfo = ledgerInfo || {};
    var d = m.decision;
    var action = d ? (ACTION_ZH[d.action] || d.action) : '弃权（ABSTAIN）';
    var abstain = !d || d.action === 'ABSTAIN';
    var failed = d ? (d.gates || []).filter(function (g) { return !g.pass; }) : [];
    var probTx = d && d.probability !== null && d.probability !== undefined
      ? (d.probability * 100).toFixed(1) + '%（先验' + (d.probabilityCalibrated ? '，已校准' : '，未校准已收缩') + '）'
      : '未知（数据不足，不编造）';
    var evTx = d && d.expectedValue !== null && d.expectedValue !== undefined
      ? d.expectedValue + (d.expectedUnit === 'pct' ? '%' : 'R') : '未知（数据不足，不编造）';
    var hypTx = m.hypotheses.length ? m.hypotheses.map(function (h) {
      return esc(h.id) + ' ' + esc(h.name) + '（' + esc(h.status) + '，仅模拟）';
    }).join(' · ') : '未知';
    var ledgerTx = ledgerInfo.error ? esc(ledgerInfo.error)
      : ledgerInfo.count == null ? '未知'
      : '已入账 ' + ledgerInfo.count + ' 条 · 哈希链校验' + (ledgerInfo.ok ? '通过' : '未通过') +
        (ledgerInfo.head ? ' · 链头 ' + esc(String(ledgerInfo.head).slice(0, 12)) + '…' : '');

    var posTx;
    if (!m.autosimKnown || m.positions === null) posTx = '未知（尚无本机自动模拟记录）';
    else if (!m.positions.length) posTx = '无模拟持仓';
    else posTx = m.positions.map(function (p) {
      return esc(p.symbol || '未知币种') + ' ' + esc(p.direction || '') +
        ' 保证金 ' + fmtUsd(p.amountUsd) + ' · ' + (num(p.leverage) === null ? '杠杆未知' : num(p.leverage) + 'x') +
        ' · 入场 ' + (num(p.entry) === null ? '未知' : num(p.entry));
    }).join('<br>');

    var c = m.card;
    var cardTx;
    if (!c) cardTx = '未知（决策核心未加载）';
    else if (!c.trades) cardTx = '样本不足：无已决交易，胜率未知（不编造）。' +
      (c.open ? '持仓中 ' + c.open + ' 笔未决，不进分母。' : '');
    else cardTx = '已决 <b>' + c.trades + '</b> 笔 · 胜率 <b>' +
      (c.winRate === null ? '未知' : (c.winRate * 100).toFixed(1) + '%') + '</b>（含失效亏损）' +
      ' · 期望 <b>' + (c.expectancyR === null ? '未知' : c.expectancyR + 'R') + '</b>' +
      ' · 盈亏比 <b>' + (c.profitFactor === null ? '未知'
        : c.profitFactor === Infinity ? '无亏损单' : c.profitFactor) + '</b>' +
      ' · 最大回撤 <b>' + c.maxDrawdownPct + '%</b>' +
      ' · 失效 <b>' + c.invalidated + '</b> 笔' +
      (c.open ? ' · 持仓中 ' + c.open + ' 笔' : '');

    return '<div class="v327-head"><h2>今日决策 <span class="ver-badge v327-badge">v' + VERSION + '</span></h2>' +
      '<span class="muted small">默认弃权 · 默认模拟 · 真实默认关 · 数据不足标未知不编分</span></div>' +
      '<div class="v327-grid">' +
      '<section class="home-card v327-card"><h3>① 今日决策 <span class="ver-badge">v' + VERSION + '</span></h3>' +
      '<p class="v327-action ' + (abstain ? 'v327-abstain' : 'v327-act') + '">' + esc(action) +
      (abstain ? ' — 今天默认不交易' : ' — 仅模拟（paperOnly）') + '</p>' +
      '<p class="small">币种：' + esc(m.symbol || '未知') + ' · 日期：' + esc(m.dateKey) +
      '<br>概率先验：' + esc(probTx) + '<br>期望：' + esc(evTx) + '</p>' +
      (m.decisionError ? '<p class="small v327-warn">' + esc(m.decisionError) + '</p>' : '') +
      (failed.length ? '<p class="small muted">未通过的门槛（弃权理由）：<br>' +
        failed.slice(0, 5).map(function (g) { return '✗ ' + esc(g.detail); }).join('<br>') + '</p>' : '') +
      '<p class="small muted">已注册假设：' + hypTx + '</p>' +
      '<p class="small muted">账本（localStorage 持久化）：' + ledgerTx + '</p>' +
      '<label class="small v327-legacy"><input type="checkbox" id="v327LegacyToggle"' +
      (m.legacyOrderOn ? ' checked' : '') + '> 旧追涨评分下单（影子对照，默认关；' +
      '开启才恢复旧评分模拟下单，仍纯模拟不碰真实资金）</label>' +
      '<p class="small muted">影子对照已记录 ' + (m.shadowCount === null ? '未知' : m.shadowCount) +
      ' 条（只记录、不下单，供与新决策对照）。</p></section>' +

      '<section class="home-card v327-card"><h3>② 持仓风险 <span class="ver-badge">v' + VERSION + '</span></h3>' +
      '<p class="small">模拟权益：<b>' + fmtUsd(m.equity) + '</b> · 当日盈亏：<b>' +
      (m.dayPnl === null ? '未知' : fmtUsd(m.dayPnl) + '（' + fmtPct(m.dayPnlPct) + '）') + '</b></p>' +
      '<p class="small">风控档位：<b>' + esc(m.risk ? (TIER_ZH[m.risk.tier] || m.risk.tier) : '未知') + '</b>' +
      ' · 单笔风险上限：' + (m.risk ? m.risk.maxRiskPct + '%' : '未知') +
      '（硬顶 1%，总开放风险顶 3%）</p>' +
      '<p class="small">开放保证金：' + fmtUsd(m.openMargin) + ' · 占权益：' +
      (m.openRiskPct === null ? '未知' : m.openRiskPct.toFixed(2) + '%') + '</p>' +
      '<p class="small">' + posTx + '</p>' +
      (m.risk && m.risk.reasons && m.risk.reasons.length
        ? '<p class="small muted">' + m.risk.reasons.map(esc).join('；') + '</p>' : '') +
      '<p class="small muted">当日亏≥2% 减半、≥3% 暂停新开仓、≥5% 熔断全停。仅模拟口径。</p></section>' +

      '<section class="home-card v327-card"><h3>③ 成绩单 <span class="ver-badge">v' + VERSION + '</span></h3>' +
      '<p class="small num">' + cardTx + '</p>' +
      '<p class="small muted">口径：旧模拟成交换算为 R（1R = 单笔保证金 × 止损' +
      (m.stopPct === null ? '未知%' : m.stopPct + '%') + '），失效亏损全计入不美化；' +
      (m.cardSkipped ? '另有 ' + m.cardSkipped + ' 笔缺金额/盈亏无法换算，未计入并在此明示；' : '') +
      '新决策假设尚无已决样本前不给胜率。过去成绩不保证未来，不承诺收益。</p>' +
      '<p class="small muted">账本：' + ledgerTx + '</p></section>' +
      '</div>';
  }

  /* ── 浏览器层：注入首页顶部 + 观察重绘 + 定时刷新 ── */
  function readJSON(storage, key) {
    try { var v = storage && storage.getItem(key); return v ? JSON.parse(v) : null; }
    catch (e) { return null; }
  }
  function legacyOrderOn(storage) {
    try { return !!storage && storage.getItem(LEGACY_KEY) === '1'; } catch (e) { return false; }
  }
  function applyLegacyFlag(storage) {
    /* analysis.js 自动模拟入口读此标记（默认关）；与 config.legacySignalOrder 任一开启才下单 */
    if (root) root.__CR_LEGACY_ORDER__ = legacyOrderOn(storage);
    return root ? root.__CR_LEGACY_ORDER__ : false;
  }
  function currentModel(storage) {
    var ui = readJSON(storage, UI_KEY) || {};
    return buildModel({
      now: Date.now(),
      symbol: ui.symbol ? String(ui.symbol).toUpperCase() : null,
      autosim: readJSON(storage, AUTOSIM_KEY),
      legacyOrderOn: legacyOrderOn(storage)
    });
  }
  var STYLE = '.v327-wrap{display:grid;gap:12px;margin-bottom:12px}' +
    '.v327-head{display:flex;flex-wrap:wrap;gap:8px;align-items:center}' +
    '.v327-head h2{font-size:22px;margin:0}.v327-badge{font-size:14px;padding:3px 12px}' +
    '.v327-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}' +
    '.v327-card{min-width:0}.v327-action{font-size:19px;font-weight:800;margin:6px 0}' +
    '.v327-abstain{color:#f59e0b}.v327-warn{color:#f59e0b;font-weight:700}' +
    '.v327-legacy{display:flex;gap:7px;align-items:flex-start;margin-top:8px;cursor:pointer}' +
    '@media(max-width:768px){.v327-grid{grid-template-columns:1fr}}';

  function renderInto(section, storage) {
    var m = currentModel(storage);
    var info = m.decision ? ensureTodayRecorded(storage, core(), m.decision, m.now)
      : { ok: false, count: null, error: m.decisionError };
    section.innerHTML = cardsHTML(m, info);
    var toggle = section.querySelector('#v327LegacyToggle');
    if (toggle) toggle.onchange = function () {
      try { storage.setItem(LEGACY_KEY, toggle.checked ? '1' : '0'); } catch (e) {}
      applyLegacyFlag(storage);
      renderInto(section, storage);
    };
    return m;
  }
  function ensureMounted(doc, storage) {
    var home = doc.getElementById('homeBody');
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
    var wrap = home.querySelector('.home-wrap');
    /* v3.32：80分山寨做空卡占第一屏，三屏插到它之后 */
    var v329card = wrap && wrap.querySelector('.v329-card');
    if (v329card && v329card.nextSibling) wrap.insertBefore(section, v329card.nextSibling);
    else if (v329card) wrap.appendChild(section);
    else if (wrap) wrap.insertBefore(section, wrap.firstChild);
    else home.insertBefore(section, home.firstChild);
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
    var home = document.getElementById('homeBody');
    if (home && typeof MutationObserver !== 'undefined') {
      /* app.js renderHome() 整体重绘 #homeBody 后，把三屏补回顶部 */
      new MutationObserver(function () {
        if (!document.getElementById('v327Cards')) mount();
      }).observe(home, { childList: true, subtree: true });
    }
    setInterval(function () {
      var s = document.getElementById('v327Cards');
      if (!s) { mount(); return; }
      var hv = document.getElementById('homeView');
      if (hv && hv.hidden) return;
      if (s.contains(document.activeElement)) return; /* 正在操作开关时不重绘 */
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
    loadLedger: loadLedger, saveLedger: saveLedger,
    ensureTodayRecorded: ensureTodayRecorded, ensureMounted: ensureMounted,
    legacyOrderOn: legacyOrderOn };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.CRV327 = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
