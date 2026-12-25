/* 链上雷达 v3.16 —— 跟单员模式（纯逻辑，Node 可单测）
 * 跟单员列表：按评级分（胜率样本加权+30天盈亏+ROI+账户规模）排序；
 * 一键跟单默认模拟，真实默认关、手动开启需确认且带风控上限。 */
(function (global) {
  'use strict';
  var VERSION = '3.16';
  var KEY = 'chainradar.copyTrader.v1';
  function num(v, d) { if (v == null || v === '') return d; var n = Number(v); return isFinite(n) ? n : d; }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function normAddr(a) { a = String(a || '').toLowerCase(); return /^0x[0-9a-f]{40}$/.test(a) ? a : null; }

  function traderScore(l) {
    l = l || {};
    var win = num(l.winRate, null); if (win != null && win <= 1) win *= 100;
    var sample = num(l.sample != null ? l.sample : l.trades, 0);
    var pnl = num(l.pnl != null ? l.pnl : l.pnlMonth, 0);
    var roi = num(l.roi != null ? l.roi : l.roiMonth, 0); if (Math.abs(roi) <= 2) roi *= 100;
    var acct = num(l.accountValue, 0);
    /* 胜率样本加权：样本<20 向 50% 收缩，防 2 笔全胜排第一 */
    var winAdj = win == null ? 50 : 50 + (win - 50) * Math.min(1, sample / 20);
    var score = clamp((winAdj - 50) * 1.2, -30, 30)
      + clamp(Math.sign(pnl) * Math.log10(1 + Math.abs(pnl)) * 6, -30, 30)
      + clamp(roi * 0.5, -15, 20)
      + clamp((Math.log10(Math.max(1, acct)) - 5) * 5, -5, 15);
    score = Math.round(clamp(50 + score, 0, 100));
    var grade = score >= 80 ? 'S' : score >= 68 ? 'A' : score >= 55 ? 'B' : score >= 42 ? 'C' : 'D';
    return { score: score, grade: grade, winAdj: Math.round(winAdj * 10) / 10, sample: sample };
  }
  function rankTraders(leaders) {
    return (Array.isArray(leaders) ? leaders : []).filter(function (l) { return l && normAddr(l.address); })
      .map(function (l) { var s = traderScore(l);
        return Object.assign({}, l, { address: normAddr(l.address), traderScore: s.score,
          traderGrade: s.grade, winAdj: s.winAdj }); })
      .sort(function (a, b) { return b.traderScore - a.traderScore ||
        num(b.pnl, num(b.pnlMonth, 0)) - num(a.pnl, num(a.pnlMonth, 0)); });
  }
  function defaultRisk() {
    return { capUsd: 100, levCap: 3, dailyLossUsd: 50, maxPositions: 3, sizing: 'fixed', sizeRatio: 0.01 };
  }
  function clampRisk(r) {
    r = Object.assign(defaultRisk(), r || {});
    r.capUsd = clamp(num(r.capUsd, 100), 1, 100000);
    r.levCap = clamp(num(r.levCap, 3), 1, 20);
    r.dailyLossUsd = clamp(num(r.dailyLossUsd, 50), 0, 100000);
    r.maxPositions = Math.max(1, Math.min(20, num(r.maxPositions, 3) | 0));
    r.sizing = r.sizing === 'proportional' ? 'proportional' : 'fixed';
    r.sizeRatio = clamp(num(r.sizeRatio, 0.01), 0.0001, 1);
    return r;
  }
  function createFollowStore(storage) {
    storage = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    var mem = {};
    function read() {
      try { var raw = storage ? storage.getItem(KEY) : mem[KEY];
        var v = raw ? JSON.parse(raw) : null;
        if (v && v.follows) return v; } catch (e) {}
      return { follows: {}, risk: defaultRisk(), realEnabled: false, manual: [], followLog: [] };
    }
    function write(st) { try { var s = JSON.stringify(st);
      if (storage) storage.setItem(KEY, s); else mem[KEY] = s; } catch (e) {} }
    var st = read(); st.risk = clampRisk(st.risk); if (!Array.isArray(st.manual)) st.manual = []; if (!Array.isArray(st.followLog)) st.followLog = [];
    return {
      state: function () { return JSON.parse(JSON.stringify(st)); },
      follows: function () { return Object.keys(st.follows).map(function (a) {
        return Object.assign({ address: a }, st.follows[a]); }); },
      isFollowing: function (a) { return !!st.follows[normAddr(a)]; },
      follow: function (a, mode) { a = normAddr(a); if (!a) return { ok: false, reason: '地址无效' };
        st.follows[a] = { mode: mode === 'real' ? 'real' : 'sim', since: Date.now() };
        write(st); return { ok: true, address: a, mode: st.follows[a].mode }; },
      unfollow: function (a) { a = normAddr(a); if (a) delete st.follows[a]; write(st);
        return { ok: true }; },
      setRisk: function (r) { st.risk = clampRisk(Object.assign({}, st.risk, r || {}));
        write(st); return Object.assign({}, st.risk); },
      risk: function () { return Object.assign({}, st.risk); },
      /* 真实跟单默认关：开启必须显式确认，关闭随时 */
      setRealEnabled: function (on, confirmed) {
        if (on && !confirmed) return { ok: false, reason: '真实跟单需手动确认风险后开启' };
        st.realEnabled = !!on; write(st); return { ok: true, realEnabled: st.realEnabled }; },
      realEnabled: function () { return !!st.realEnabled; },
      /* 手动添加跟单员：地址/UID/昵称，本地保存，可编辑删除 */
      manualList: function () { return JSON.parse(JSON.stringify(st.manual)); },
      addManual: function (m) {
        m = m || {};
        var name = String(m.name || '').trim().slice(0, 40);
        var uid = String(m.uid || '').trim().slice(0, 64);
        var addr = m.address ? normAddr(m.address) : null;
        if (m.address && !addr) return { ok: false, reason: '地址格式不对（应为 0x 开头 42 位）' };
        if (!name && !uid && !addr) return { ok: false, reason: '至少填昵称、UID 或地址一项' };
        var rec = { id: 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
          name: name || uid || addr, uid: uid, address: addr,
          source: String(m.source || '手动添加').slice(0, 20),
          note: String(m.note || '').slice(0, 100), addedAt: Date.now() };
        st.manual.push(rec); write(st); return { ok: true, record: rec };
      },
      updateManual: function (id, m) {
        var rec = st.manual.filter(function (x) { return x.id === id; })[0];
        if (!rec) return { ok: false, reason: '记录不存在' };
        m = m || {};
        if (m.address !== undefined) {
          var addr = m.address ? normAddr(m.address) : null;
          if (m.address && !addr) return { ok: false, reason: '地址格式不对' };
          rec.address = addr;
        }
        if (m.name !== undefined) rec.name = String(m.name).trim().slice(0, 40) || rec.name;
        if (m.uid !== undefined) rec.uid = String(m.uid).trim().slice(0, 64);
        if (m.source !== undefined) rec.source = String(m.source).trim().slice(0, 20);
        if (m.note !== undefined) rec.note = String(m.note).trim().slice(0, 100);
        write(st); return { ok: true, record: rec };
      },
      removeManual: function (id) {
        st.manual = st.manual.filter(function (x) { return x.id !== id; });
        write(st); return { ok: true };
      },
      /* 按地址汇总跟单盈亏日志：history 已平仓 + positions 持仓 */
      /* 每笔跟单日志：信号时间/执行延迟/滑点标注 */
      logFollow: function (rec) {
        rec = rec || {};
        var entry = { at: Date.now(), address: normAddr(rec.address), coin: rec.coin || '',
          side: rec.side || '', kind: rec.kind || 'open', mode: rec.mode || 'sim',
          signalAt: rec.signalAt || null,
          delayMs: rec.signalAt ? Math.max(0, Date.now() - rec.signalAt) : null,
          slippageBps: rec.slippageBps != null ? rec.slippageBps : 5,
          amountUsd: rec.amountUsd != null ? rec.amountUsd : null,
          sizing: rec.sizing || st.risk.sizing, note: String(rec.note || '').slice(0, 120) };
        st.followLog.push(entry);
        if (st.followLog.length > 500) st.followLog = st.followLog.slice(-500);
        write(st); return entry;
      },
      followLog: function (limit) { return st.followLog.slice(-(limit || 50)).reverse(); },
      statsByAddress: function (history, positions) {
        var out = {};
        function slot(a) { a = normAddr(a); if (!a) return null;
          return out[a] || (out[a] = { address: a, trades: 0, wins: 0, pnl: 0, open: 0, log: [] }); }
        (history || []).forEach(function (x) { var s = slot(x.address); if (!s) return;
          s.trades++; if (num(x.pnl, 0) > 0) s.wins++; s.pnl += num(x.pnl, 0);
          s.log.push({ coin: x.coin, side: x.side, pnl: Math.round(num(x.pnl, 0) * 100) / 100,
            closeTime: x.closeTime || x.closeAt || null, reason: x.closeReason || x.reason || '' }); });
        (positions || []).forEach(function (x) { var s = slot(x.address); if (s) s.open++; });
        Object.keys(out).forEach(function (a) { var s = out[a];
          s.pnl = Math.round(s.pnl * 100) / 100;
          s.winRate = s.trades ? Math.round(s.wins / s.trades * 1000) / 10 : null;
          s.log = s.log.slice(-10).reverse(); });
        return out;
      }
    };
  }
  /* 综合信用分：胜率/盈亏/回撤/跟单人数/带单天数/AUM，缺失项不编造、权重归一 */
  function creditScore(tr) {
    tr = tr || {};
    var parts = [];
    var win = num(tr.winRate, null); if (win != null && win <= 1) win *= 100;
    if (win != null) { var sample = num(tr.sample != null ? tr.sample : tr.trades, 0);
      var winAdj = 50 + (win - 50) * Math.min(1, sample / 20);
      parts.push({ w: 30, v: clamp(winAdj, 0, 100), label: '胜率' }); }
    var pnl = num(tr.pnl != null ? tr.pnl : tr.pnlMonth, null);
    if (pnl != null) parts.push({ w: 25, v: clamp(50 + Math.sign(pnl) *
      Math.log10(1 + Math.abs(pnl)) * 10, 0, 100), label: '盈亏' });
    var roi = num(tr.roi != null ? tr.roi : (tr.pnlRatio != null ? tr.pnlRatio : tr.roiMonth), null);
    if (roi != null) { if (Math.abs(roi) <= 2) roi *= 100;
      parts.push({ w: 15, v: clamp(50 + roi, 0, 100), label: '收益率' }); }
    var dd = num(tr.maxDrawdownPct != null ? tr.maxDrawdownPct : tr.drawdownPct, null);
    if (dd != null) parts.push({ w: 15, v: clamp(100 - Math.abs(dd) * 2, 0, 100), label: '回撤' });
    var copiers = num(tr.copiers != null ? tr.copiers : tr.copyTraderNum, null);
    if (copiers != null) parts.push({ w: 10, v: clamp(Math.log10(1 + copiers) * 40, 0, 100), label: '跟单人数' });
    var days = num(tr.leadDays, null);
    if (days != null) parts.push({ w: 5, v: clamp(days / 3, 0, 100), label: '带单天数' });
    if (!parts.length) return { score: null, grade: '--', parts: [] };
    var tw = parts.reduce(function (a, x) { return a + x.w; }, 0);
    var score = Math.round(parts.reduce(function (a, x) { return a + x.v * x.w; }, 0) / tw);
    return { score: score, grade: score >= 80 ? 'S' : score >= 68 ? 'A' :
      score >= 55 ? 'B' : score >= 42 ? 'C' : 'D',
      parts: parts.map(function (x) { return x.label; }) };
  }
  /* 欧易公开带单排行解析（官方公开接口 public-lead-traders，无需密钥）；
     字段无胜率/回撤：回撤由 pnlRatios 收益率曲线峰谷差估算并标注估算。 */
  function parseOkxRanks(json) {
    var ranks = json && Array.isArray(json.data) && json.data[0] &&
      Array.isArray(json.data[0].ranks) ? json.data[0].ranks : [];
    return ranks.map(function (r) {
      var curve = (Array.isArray(r.pnlRatios) ? r.pnlRatios : [])
        .map(function (x) { return num(x.pnlRatio, null); }).filter(function (x) { return x != null; })
        .reverse(); /* 接口为倒序，翻成时间正序 */
      var peak = -Infinity, maxDD = 0;
      curve.forEach(function (v) { if (v > peak) peak = v;
        if (peak > 0) maxDD = Math.max(maxDD, peak - v); });
      var tr = { source: '欧易OKX带单（公开接口）', name: r.nickName || '欧易带单员',
        uid: r.uniqueCode || '', pnl: num(r.pnl, null), pnlRatio: num(r.pnlRatio, null),
        aum: num(r.aum, null), copiers: num(r.copyTraderNum, null),
        accCopiers: num(r.accCopyTraderNum, null), leadDays: num(r.leadDays, null),
        maxDrawdownPct: curve.length > 2 ? Math.round(maxDD * 10) / 10 : null,
        drawdownEstimated: true, winRate: null, address: null,
        insts: Array.isArray(r.traderInsts) ? r.traderInsts.slice(0, 5) : [] };
      var c = creditScore(tr); tr.creditScore = c.score; tr.creditGrade = c.grade;
      return tr;
    }).sort(function (a, b) { return (b.creditScore || 0) - (a.creditScore || 0); });
  }
  var OKX_CACHE_KEY = 'chainradar.okxTraders.v1';
  function okxCacheRead() {
    try { var raw = typeof localStorage !== 'undefined' && localStorage.getItem(OKX_CACHE_KEY);
      var v = raw ? JSON.parse(raw) : null;
      if (v && Array.isArray(v.traders) && v.traders.length) return v; } catch (e) {}
    return null;
  }
  function okxCacheWrite(traders) {
    try { if (typeof localStorage !== 'undefined')
      localStorage.setItem(OKX_CACHE_KEY, JSON.stringify({ ts: Date.now(), traders: traders })); } catch (e) {}
  }
  /* 多端点竞速：任一成功即用；全失败回退上次成功缓存（标 stale+更新时间），不空白 */
  function fetchOkxLeadTraders(fetchFn, limit) {
    var f = fetchFn || (typeof fetch !== 'undefined' ? fetch : null);
    var n = clamp(num(limit, 20), 1, 50);
    var urls = [
      'https://www.okx.com/api/v5/copytrading/public-lead-traders?instType=SWAP&sortType=overview&limit=' + n,
      'https://www.okx.com/api/v5/copytrading/public-lead-traders?instType=SWAP&sortType=pnl&limit=' + n,
      'https://okx.com/api/v5/copytrading/public-lead-traders?instType=SWAP&sortType=overview&limit=' + n,
      'https://my.okx.com/api/v5/copytrading/public-lead-traders?instType=SWAP&sortType=overview&limit=' + n
    ];
    function fallback(err) {
      var c = okxCacheRead();
      if (c) return { ok: true, stale: true, traders: c.traders, updatedAt: c.ts,
        source: '欧易OKX带单（公开接口·缓存）',
        error: '实时接口暂不可达，显示上次成功列表' };
      return { ok: false, traders: [], error: '欧易带单公开接口暂不可达：' + err };
    }
    if (!f) return Promise.resolve(fallback('无网络'));
    var attempts = urls.map(function (url) {
      return Promise.resolve().then(function () { return f(url); })
        .then(function (r) { return r.json(); })
        .then(function (j) {
          if (!j || String(j.code) !== '0') throw new Error('欧易接口返回 ' + (j && j.code));
          var traders = parseOkxRanks(j);
          if (!traders.length) throw new Error('欧易榜单为空');
          return traders;
        });
    });
    var race = typeof Promise.any === 'function' ? Promise.any(attempts)
      : attempts.reduce(function (acc, pr) {
          return acc.catch(function () { return pr; }); }, Promise.reject(new Error('init')));
    return race.then(function (traders) {
      okxCacheWrite(traders);
      return { ok: true, traders: traders, updatedAt: Date.now(),
        source: '欧易OKX带单（公开接口）' };
    }).catch(function (e) { return fallback(e && e.message || e); });
  }
  /* 链上大额地址挖掘候选：从聪明钱动作聚合大额开仓地址（来源标注，不编造胜率） */
  function mineCandidates(actions, minUsd) {
    var by = {};
    (Array.isArray(actions) ? actions : []).forEach(function (a) {
      var addr = normAddr(a && a.address); if (!addr) return;
      var usd = Math.abs(num(a.usd, 0));
      if (usd < num(minUsd, 100000)) return;
      var s = by[addr] || (by[addr] = { address: addr, source: '链上大额地址挖掘',
        name: '链上大额 ' + addr.slice(0, 6) + '…' + addr.slice(-4),
        totalUsd: 0, trades: 0, coins: {}, lastAt: 0, winRate: null, pnl: null });
      s.totalUsd += usd; s.trades++;
      if (a.coin) s.coins[a.coin] = 1;
      s.lastAt = Math.max(s.lastAt, num(a.time, 0));
    });
    return Object.keys(by).map(function (a) { var s = by[a];
      s.coins = Object.keys(s.coins).slice(0, 5);
      s.creditScore = clamp(Math.round(Math.log10(1 + s.totalUsd) * 12 + s.trades * 2), 0, 100);
      s.creditGrade = s.creditScore >= 80 ? 'S' : s.creditScore >= 68 ? 'A' :
        s.creditScore >= 55 ? 'B' : s.creditScore >= 42 ? 'C' : 'D';
      return s; }).sort(function (a, b) { return b.totalUsd - a.totalUsd; });
  }
  var SOURCE_NOTES = [
    '欧易OKX：官方公开接口可抓带单排行（盈亏/收益率/跟单人数/带单天数/AUM），无胜率字段，回撤由收益率曲线估算。',
    '币安：带单排行无公开 API（需登录/非公开接口），不编造数据；以欧易公开带单 + Hyperliquid 高胜率地址替代。',
    'Hyperliquid：公开排行榜地址，可一键模拟跟单。'
  ];
  var api = { version: VERSION, traderScore: traderScore, rankTraders: rankTraders,
    creditScore: creditScore, parseOkxRanks: parseOkxRanks,
    fetchOkxLeadTraders: fetchOkxLeadTraders, mineCandidates: mineCandidates, SOURCE_NOTES: SOURCE_NOTES,
    createFollowStore: createFollowStore, clampRisk: clampRisk, defaultRisk: defaultRisk };
  global.CopyTrader = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
