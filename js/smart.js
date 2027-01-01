/*
* 链上雷达 ChainRadar v3 —— 聪明钱 / 巨鲸 / 智能层 (js/smart.js)
* v3 新增：实时异动流引擎（关注+头部开/加/减/平/反手事件、去噪分级、提醒队列）、
* 共识/分歧纯计算与跟踪、地址画像模型、排行榜多维排序筛选（复合分）、资金流净流入
* 序列、清算分布估算、异常/评分/状态/简报/复盘纯函数拆解（可 Node 单测）。
* 原生 JS、无依赖、无 CDN、无 API key（外部 AI 为用户自愿配置，见 agent）。
*
* window.SmartMoney = { getLeaderboard, getAddressProfile, getWhaleMarkers,
* getConsensus, watchlist:{list,add,remove}, checkAlerts,
* exportWatchlist, importWatchlist,
* getLiquidationHeatmap, classifyAddress, intelligence, agent}
* window.Intelligence = { scoreSignal, detectAnomalies, marketRegime, briefing,
* answerQuery, reviewSignals, exportSignalHistory, agent, classifyAddress}
* 兼容 v1：window.CRSmart（getWatchlist/addWatch/checkWatchedMovements 等）。
*
* 数据源（2026-12-16 实测）：Hyperliquid stats-data 排行榜（约38MB/4.8万行，
* 缓存+去重）、api.hyperliquid.xyz/info（clearinghouseState/userFills/portfolio/
* metaAndAssetCtxs）。行情类指标经 window.DataAPI（data.js）获取。
* 原则：真实数据或明确标注「暂不可用/估算/疑似」；智能层为规则/统计模型，
* 界面应明示原理，不夸大预测；所有信号非投资建议。
* DataAPI/SmartMoney 新接口永不抛未捕获异常：失败返回 {error:'暂不可用',...}
* 或空数组（附.error/.source/.updatedAt/.message）。
*/
(function (global) {
'use strict';

var LEADERBOARD_URL = 'https://stats-data.hyperliquid.xyz/Mainnet/leaderboard';
var INFO_URL = 'https://api.hyperliquid.xyz/info';
var WATCH_KEY = 'chainradar.watchlist.v2';
var WATCH_KEY_V1 = 'chainradar.watchlist.v1';
var SEEN_KEY = 'chainradar.watchSeen.v2';
var SIGNAL_KEY = 'chainradar.signalHistory.v2';
var AI_KEY = 'chainradar.aiConfig.v1';
var PROACTIVE_KEY = 'chainradar.proactiveSeen.v1';
var LEADERBOARD_CACHE_MS = 5 * 60e3;
  var LEADERBOARD_STORE_KEY = 'chainradar.leaderboardPool.v2';
var FILLS_CACHE_MS = 240e3; /* v3.51 成交缓存240秒（原120秒）降HL 429；界面标缓存年龄 */
var STATE_CACHE_MS = 60e3;
var ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
var DISCLAIMER = '规则/统计模型基于公开真实数据计算，仅供参考，非投资建议，不保证预测准确。';
/* v3.6 信号口径常量（与 analysis.js 统一）：
   资金费率基准年化约 11% 为中性中心（8h≈0.01005%，每小时小数≈1.2557e-5）；
   费率因子 = -tanh((年化% - 11)/60)*100，基准附近≈0，不再恒偏空；
   |年化-11| > 50 个百分点（>61% 或 <-39%）才算极端，>150 为 critical。 */
var FUNDING_BASELINE_ANNUAL_PCT = 11;
function fundingFactorScore(annualizedPct) {
var a = num(annualizedPct);
return a === null? null: -Math.tanh((a - FUNDING_BASELINE_ANNUAL_PCT) / 60) * 100;
}
var CONSENSUS_MIN_HOLDERS = 3;      /* 共识满额最少持仓人数，少于此按 holders/3 打折并标低样本 */
var WINRATE_MIN_SAMPLE = 20;        /* 排行榜胜率排序最少已平仓样本，少于此排在达标者之后并标低样本 */
var SCORE_MIN_COVERAGE = 0.4;       /* 七因子覆盖率下限（可用权重占比，权重和按 1 计） */
var SCORE_MIN_FACTORS = 3;          /* 七因子最少可用因子数 */
/* 巨鲸方向净流口径：只有开多（Open Long）计入方向买入、开空（Open Short）
   计入方向卖出；平空买入/平多卖出是离场、反手含平+开，均不计入方向净流
   （单独统计 close/flip 金额供展示）。必须在 slice/topN 截断前对全样本计算。 */
function whaleFlowStats(markers) {
var st = { buyUsd: 0, sellUsd: 0, netUsd: 0, openLongUsd: 0, openShortUsd: 0,
closeBuyUsd: 0, closeSellUsd: 0, flipUsd: 0, totalBuyUsd: 0, totalSellUsd: 0,
directionalCount: 0, closeCount: 0, flipCount: 0, totalCount: 0, buySellRatio: null };
(markers || []).forEach(function (m) {
if (!m || typeof m !== 'object') return;
var usd = Math.abs(num0(m.sizeUsd !== undefined && m.sizeUsd !== null? m.sizeUsd: m.usd));
if (!usd) return;
st.totalCount++;
if (m.side === 'buy') st.totalBuyUsd += usd; else if (m.side === 'sell') st.totalSellUsd += usd;
var dir = m.dir || '', kind = m.kind || '';
if (dir === 'Open Long' || kind === 'open_long') { st.openLongUsd += usd; st.directionalCount++; }
else if (dir === 'Open Short' || kind === 'open_short') { st.openShortUsd += usd; st.directionalCount++; }
else if (dir === 'Close Short' || kind === 'close_short') { st.closeBuyUsd += usd; st.closeCount++; }
else if (dir === 'Close Long' || kind === 'close_long') { st.closeSellUsd += usd; st.closeCount++; }
else if (dir === 'Long > Short' || dir === 'Short > Long' ||
kind === 'flip_to_long' || kind === 'flip_to_short') { st.flipUsd += usd; st.flipCount++; }
});
st.buyUsd = st.openLongUsd; st.sellUsd = st.openShortUsd;
st.netUsd = st.buyUsd - st.sellUsd;
st.buySellRatio = st.sellUsd > 0? st.buyUsd / st.sellUsd: null;
return st;
}
/* 共识打折：raw = 金额方向70%+人数方向30%（权重不变），再乘三项折扣：
   holderFactor = min(1, holders/3)              —— 1 人做多 raw+100 只剩 +33；
   flatFactor   = 1 - 0.5*空仓比例               —— 空仓占 90% 时 ×0.55；
   concFactor   = holders>=5 且 Top3 占比>80% 时 1-0.3*(Top3占比-0.8)/0.2（最低×0.7），
                  holders<5 时 Top3 占比无意义（恒近100%），不重复打折（已由 holderFactor 覆盖）。
   例：1 人做多、9 人空仓：100×(1/3)×0.55 ≈ +18。 */
function consensusDiscount(holders, flatCount, top3Pct) {
var holderFactor = Math.min(1, (holders || 0) / CONSENSUS_MIN_HOLDERS);
var denom = (holders || 0) + (flatCount || 0);
var flatRatio = denom > 0? (flatCount || 0) / denom: 0;
var flatFactor = 1 - 0.5 * flatRatio;
var concFactor = 1;
if (holders >= 5 && top3Pct !== null && top3Pct !== undefined && top3Pct > 80) {
concFactor = 1 - 0.3 * Math.min(1, (top3Pct - 80) / 20);
}
return { holderFactor: holderFactor, flatFactor: flatFactor, concFactor: concFactor,
flatRatio: flatRatio, factor: holderFactor * flatFactor * concFactor,
lowSample: (holders || 0) < CONSENSUS_MIN_HOLDERS };
}
function winRateSampleOf(r) {
if (!r || typeof r !== 'object') return null;
var v = r.winRateSample !== undefined && r.winRateSample !== null? r.winRateSample
: r.sample !== undefined && r.sample !== null? r.sample
: r.closedTrades !== undefined && r.closedTrades !== null? r.closedTrades
: r.trades !== undefined && r.trades !== null? r.trades: null;
var n = num(v);
return n === null? null: Math.max(0, Math.floor(n));
}

/* ---------------- 基础工具 ---------------- */
function num(v) {
if (v === null || v === undefined || v === '') return null;
var n = Number(v);
return isFinite(n)? n: null;
}
function num0(v) { var n = num(v); return n === null? 0: n;}
function clampInt(v, dflt, lo, hi) {
var n = Math.floor(Number(v));
if (!isFinite(n)) n = dflt;
return Math.max(lo, Math.min(hi, n));
}
function isValidAddress(a) { return typeof a === 'string' && ADDRESS_RE.test(a.trim());}
function normalizeAddress(a) { return isValidAddress(a)? a.trim().toLowerCase(): null;}
function shortAddress(a) {
if (!a || a.length < 12) return String(a || '');
return a.slice(0, 6) + '…' + a.slice(-4);
}
function fmtUSD(v) {
var n = num(v);
if (n === null) return '--';
var sign = n < 0? '-': '', a = Math.abs(n);
function tz(x, d) { var s = x.toFixed(d); return s.replace(/\.?0+$/, '');}
if (a >= 1e8) return sign + '$' + tz(a / 1e8, 2) + '亿';
if (a >= 1e4) return sign + '$' + tz(a / 1e4, 1) + '万';
if (a >= 1) return sign + '$' + a.toFixed(2);
if (a === 0) return '$0';
return sign + '$' + a.toPrecision(2);
}
function fmtPctPoints(v, d) {
var n = num(v);
if (n === null) return '--';
return (n > 0? '+': '') + n.toFixed(d == null? 2: d) + '%';
}
function unavailable(message, source, extra) {
var o = { error: '暂不可用', message: message || '数据暂不可用', source: source || null, updatedAt: Date.now()};
if (extra) for (var k in extra) o[k] = extra[k];
return o;
}
function tagArray(arr, source, extra) {
arr.source = source; arr.updatedAt = Date.now();
if (extra) for (var k in extra) arr[k] = extra[k];
return arr;
}
function emptyUnavailable(source, message) {
return tagArray([], source, { error: '暂不可用', message: message || '数据暂不可用'});
}
function median(arr) {
if (!arr.length) return null;
var s = arr.slice().sort(function (a, b) { return a - b;});
var m = Math.floor(s.length / 2);
return s.length % 2? s[m]: (s[m - 1] + s[m]) / 2;
}

var memoryStore = {};
var storage = {
get: function (key) {
try {
var v = global.localStorage && global.localStorage.getItem(key);
return v == null? (key in memoryStore? memoryStore[key]: null): v;
} catch (e) { return key in memoryStore? memoryStore[key]: null;}
},
set: function (key, value) {
memoryStore[key] = value;
try { if (global.localStorage) global.localStorage.setItem(key, value);} catch (e) { /* 内存降级 */}
},
remove: function (key) {
delete memoryStore[key];
try { if (global.localStorage) global.localStorage.removeItem(key);} catch (e) { /* ignore */}
}
};
function readJSON(key, fallback) {
var raw = storage.get(key);
if (!raw) return fallback;
try { var v = JSON.parse(raw); return v == null? fallback: v;} catch (e) { return fallback;}
}

/* ---------------- 网络层 ---------------- */
function fetchWithTimeout(url, options, timeoutMs) {
options = options || {};
timeoutMs = timeoutMs || 20000;
var controller = null, timer = null;
var opts = {};
for (var k in options) opts[k] = options[k];
if (typeof AbortController!== 'undefined') {
controller = new AbortController();
opts.signal = controller.signal;
timer = setTimeout(function () { try { controller.abort();} catch (e) { /* ignore */}}, timeoutMs);
}
function done() { if (timer) clearTimeout(timer);}
return fetch(url, opts).then(function (res) { done(); return res;}, function (err) {
done();
if (err && err.name === 'AbortError') throw new Error('请求超时，请检查网络后重试');
throw new Error('网络请求失败，请检查网络后重试');
});
}
/* v3.5 请求闸门（聪明钱层）：同请求去重、20s 缓存、429 指数退避暂停，
   避免多地址轮询把 Hyperliquid /info 打到限流（真机 429×722 主因之一）。
   v3.9：本地参数校验（type/user/coin/时间范围，非法不发网络，code=LOCAL_INVALID）；
   500/502/503 按 key（去时间范围）失败缓存 120 秒快速拒绝，不重复打网络。 */
var _piCache = {}, _piInflight = {}, _piPauseUntil = 0, _piStrikes = 0;
var _piFailCache = {}; // failKey -> {until, status}
var PI_TYPES = {
userFills: 1, userFillsByTime: 1, clearinghouseState: 1, spotClearinghouseState: 1,
metaAndAssetCtxs: 1, meta: 1, portfolio: 1, openOrders: 1, frontendOpenOrders: 1,
l2Book: 1, recentTrades: 1, fundingHistory: 1, candleSnapshot: 1, allMids: 1,
predictedFundings: 1, historicalOrders: 1, userFunding: 1
};
var PI_USER_TYPES = {
userFills: 1, userFillsByTime: 1, clearinghouseState: 1, spotClearinghouseState: 1,
portfolio: 1, openOrders: 1, frontendOpenOrders: 1, historicalOrders: 1, userFunding: 1
};
function validatePostInfoBody(body) {
if (!body || typeof body !== 'object' || Array.isArray(body)) return '请求体不是对象';
if (typeof body.type !== 'string' || !PI_TYPES[body.type]) {
return '不支持的请求类型：' + String(body.type || '(空)');
}
if (PI_USER_TYPES[body.type] || body.user !== undefined) {
if (!isValidAddress(body.user)) return '用户地址无效（需 0x 开头 40 位十六进制）';
}
var coin = body.coin !== undefined ? body.coin
: (body.req && typeof body.req === 'object' ? body.req.coin : undefined);
if (coin !== undefined &&
!(typeof coin === 'string' && coin.length >= 1 && coin.length <= 32 &&
(/^[A-Za-z0-9][A-Za-z0-9:_-]*$/.test(coin) || /^@\d+$/.test(coin)))) {
return '币种格式无效：' + String(coin || '(空)');
}
var start = body.startTime, end = body.endTime;
if (start !== undefined && !(isFinite(Number(start)) && Number(start) > 0)) return 'startTime 无效';
if (end !== undefined && !(isFinite(Number(end)) && Number(end) > 0)) return 'endTime 无效';
if (start !== undefined && end !== undefined && !(Number(start) < Number(end))) {
return '时间范围无效（startTime 须小于 endTime）';
}
return null;
}
function piFailKey(key) {
return String(key).replace(/"(startTime|endTime)":\d+/g, '"$1":*');
}
function postInfo(body, timeoutMs) {
var _invalid = validatePostInfoBody(body);
if (_invalid) {
var _ie = new Error('Hyperliquid 参数本地校验未通过（' + _invalid + '），未发网络请求');
_ie.code = 'LOCAL_INVALID'; _ie.localInvalid = true;
return Promise.reject(_ie);
}
var _key = JSON.stringify(body || {});
var _now = Date.now();
var _c = _piCache[_key];
var _ttl = /clearinghouseState|leaderboard/.test(_key) ? 45000 : /userFills/.test(_key) ? 30000 : /meta/.test(_key) ? 60000 : 20000;
if (_c && _now - _c.at < _ttl) return Promise.resolve(_c.data);
if (_piInflight[_key]) return _piInflight[_key];
var _fk = piFailKey(_key), _fc = _piFailCache[_fk];
if (_fc && _now < _fc.until) {
var _fe = new Error('Hyperliquid 服务器错误（HTTP ' + _fc.status + '），已暂停该请求约 ' +
Math.max(1, Math.round((_fc.until - _now) / 1000)) + ' 秒后重试（期间用缓存/其他数据补位）');
_fe.code = 'HTTP_' + _fc.status + '_CACHED'; _fe.status = _fc.status; _fe.cached = true;
return Promise.reject(_fe);
}
/* v3.21 限流暂停改为排队等待而非全员拒绝：旧版一遇429暂停最长10分钟，
   期间60~100个地址全部瞬间失败=「全部地址成交拉取失败」整屏不可用。 */
if (_now < _piPauseUntil) {
var _wait = Math.min(_piPauseUntil - _now, 20000);
return new Promise(function (res) { setTimeout(res, _wait); }).then(function () {
return postInfo(body, timeoutMs); });
}
var _p = postInfoRaw(body, timeoutMs).then(function (d) {
_piStrikes = 0; delete _piFailCache[_fk];
_piCache[_key] = { at: Date.now(), data: d };
var _ks = Object.keys(_piCache);
if (_ks.length > 200) _ks.slice(0, _ks.length - 200).forEach(function (k) { delete _piCache[k]; });
return d;
}, function (e) {
if (e && (e.status === 429 || /限流|429/.test(e.message || ''))) {
_piStrikes++;
_piPauseUntil = Date.now() + Math.min(60000, 5000 * Math.pow(2, _piStrikes - 1)) + Math.random() * 2000; /* v3.21 暂停5秒起、上限60秒 */
} else if (e && (e.status === 500 || e.status === 502 || e.status === 503)) {
_piFailCache[_fk] = { until: Date.now() + 120000, status: e.status };
var _fks = Object.keys(_piFailCache);
if (_fks.length > 200) _fks.slice(0, _fks.length - 200).forEach(function (k) { delete _piFailCache[k]; });
}
throw e;
}).then(function (v) { delete _piInflight[_key]; return v; },
function (e) { delete _piInflight[_key]; throw e; });
_piInflight[_key] = _p;
return _p;
}
var _fillsSlotAt = 0, _fillsSlotChain = Promise.resolve();
function fillsSlot() { /* v3.51 HL fills 140ms匀速槽：多地址排队匀速发，防429突发 */
return _fillsSlotChain = _fillsSlotChain.then(function () {
var wait = Math.max(0, _fillsSlotAt + 140 - Date.now());
return new Promise(function (res) { setTimeout(res, wait); }).then(function () { _fillsSlotAt = Date.now(); });
}); }
var _stateSlotAt = 0, _stateSlotChain = Promise.resolve();
function stateSlot() { /* 阶段1 HL真实仓位扫描匀速槽：clearinghouseState 启动间隔200ms防限流 */
return _stateSlotChain = _stateSlotChain.then(function () {
var wait = Math.max(0, _stateSlotAt + 200 - Date.now());
return new Promise(function (res) { setTimeout(res, wait); }).then(function () { _stateSlotAt = Date.now(); });
}); }
function postInfoRaw(body, timeoutMs) {
var _gate = (body && /^userFills/.test(body.type || '')) ? fillsSlot()
: (body && body.type === 'clearinghouseState') ? stateSlot() : Promise.resolve();
return _gate.then(function () { return fetchWithTimeout(INFO_URL, {
method: 'POST', headers: { 'Content-Type': 'application/json'}, body: JSON.stringify(body)
}, timeoutMs || 20000).then(function (res) {
if (!res.ok) {
var _he;
if (res.status === 429) _he = new Error('请求过于频繁，已被限流，请稍后再试');
else if (res.status === 422) _he = new Error('请求参数不合法（地址或币种可能不正确）');
else _he = new Error('Hyperliquid 接口返回错误（HTTP ' + res.status + '）');
_he.status = res.status; _he.code = 'HTTP_' + res.status;
throw _he;
}
return res.json();
}).catch(function (err) {
if (err && err.message && /[\u4e00-\u9fff]/.test(err.message)) throw err;
throw new Error('数据解析失败，请稍后重试');
}); });
}
function attempt(p) {
return p.then(function (d) { return { ok: true, data: d};},
function (e) { return { ok: false, error: e};});
}
function mapLimit(list, limit, fn) {
var results = new Array(list.length), next = 0;
function worker() {
if (next >= list.length) return Promise.resolve();
var i = next++;
return Promise.resolve().then(function () { return fn(list[i], i);})
.then(function (r) { results[i] = { ok: true, value: r};})
.catch(function (e) { results[i] = { ok: false, error: e};})
.then(worker);
}
var workers = [];
for (var k = 0; k < Math.min(limit, list.length); k++) workers.push(worker());
return Promise.all(workers).then(function () { return results;});
}

/* ---------------- 成交映射与动作分类 ---------------- */
var DIR_ZH = {
'Open Long': '开多', 'Close Long': '平多', 'Open Short': '开空',
'Close Short': '平空', 'Long > Short': '多转空', 'Short > Long': '空转多'
};
var KIND = {
'Open Long': 'open_long', 'Close Long': 'close_long', 'Open Short': 'open_short',
'Close Short': 'close_short', 'Long > Short': 'flip_to_short', 'Short > Long': 'flip_to_long'
};
function dirToZh(dir) { return DIR_ZH[dir] || String(dir || '成交');}
function classifyAction(f) {
var start = num0(f.startPosition), sz = num0(f.sz), eps = 1e-9;
switch (f.dir) {
case 'Open Long': return start > eps? '加仓': (Math.abs(start) <= eps? '开仓': '开多');
case 'Open Short': return start < -eps? '加仓': (Math.abs(start) <= eps? '开仓': '开空');
case 'Close Long': {
var rl = start - sz;
if (Math.abs(rl) <= Math.max(eps, sz * 1e-6)) return '平仓';
return rl > 0? '减仓': '平多';
}
case 'Close Short': {
var rs = start + sz;
if (Math.abs(rs) <= Math.max(eps, sz * 1e-6)) return '平仓';
return rs < 0? '减仓': '平空';
}
case 'Long > Short': case 'Short > Long': return '反手';
default: return dirToZh(f.dir);
}
}
function mapFill(f) {
var px = num0(f.px), sz = num0(f.sz);
return {
time: num0(f.time), coin: f.coin || '',
side: f.side === 'B'? 'buy': 'sell', rawSide: f.side || '',
px: px, price: px, sz: sz, size: sz, usd: px * sz, sizeUsd: px * sz,
dir: f.dir || '', dirZh: dirToZh(f.dir), kind: KIND[f.dir] || 'trade',
actionZh: classifyAction(f),
startPosition: num0(f.startPosition), closedPnl: num0(f.closedPnl),
fee: num0(f.fee), hash: f.hash || '', oid: f.oid, tid: f.tid,
crossed:!!f.crossed
};
}

var fillsCache = {}; // addr -> {at, fills, inflight}
function fetchFills(address, timeoutMs, force) {
var c = fillsCache[address];
if (!force && c && c.fills && Date.now() - c.at < FILLS_CACHE_MS) { c.fills.cacheAgeMs = Date.now() - c.at; c.fills.stale = c.fills.cacheAgeMs > 30000; return Promise.resolve(c.fills); } /* v3.51 缓存年龄标注，不冒充实时 */
if (c && c.inflight) return c.inflight;
var p = postInfo({ type: 'userFills', user: address}, timeoutMs || 20000).then(function (data) {
if (!Array.isArray(data)) throw new Error('成交数据格式异常');
var fills = data.map(mapFill);
fillsCache[address] = { at: Date.now(), fills: fills, inflight: null};
return fills;
}).catch(function (e) {
if (c && c.fills) { fillsCache[address] = { at: c.at, fills: c.fills, inflight: null}; return c.fills;}
delete fillsCache[address];
throw e;
});
fillsCache[address] = { at: c? c.at: 0, fills: c? c.fills: null, inflight: p};
return p;
}

/* v3.21 成交拉取退避重试：网络/限流/5xx 重试2次（0.8s/2s+抖动），参数错不重试 */
function fetchFillsRetry(address, timeoutMs, attemptN) {
attemptN = attemptN || 0;
return fetchFills(address, timeoutMs).catch(function (e) {
/* v3.51 重试风暴治理：429已由排队暂停处理不再重试叠加，5xx/网络最多重试1次 */
var retryable = e && !e.localInvalid && e.status !== 429 && (e.status >= 500 ||
/网络|超时/.test(e.message || ''));
if (!retryable || attemptN >= 1) throw e;
var delay = (attemptN === 0 ? 800 : 2000) + Math.random() * 600;
return new Promise(function (res) { setTimeout(res, delay); })
.then(function () { return fetchFillsRetry(address, timeoutMs, attemptN + 1); });
});
}
var ACTIVITY_CACHE_KEY = 'chainradar.smartActivityCache.v318';
function saveActivityCache(out) {
try { storage.set(ACTIVITY_CACHE_KEY, JSON.stringify({
actions: (out.actions || []).slice(0, 200) /* v3.51 */, leaders: (out.leaders || []).slice(0, 100),
addressCount: out.addressCount, totalFound: out.totalFound,
sampleInfo: out.sampleInfo, source: out.source, note: out.note,
updatedAt: out.updatedAt })); } catch (e) {}
}
function loadActivityCache() {
var c = readJSON(ACTIVITY_CACHE_KEY, null);
if (!c || !Array.isArray(c.actions) || !c.actions.length) return null;
c.stale = true; c.degraded = true; c.errors = [];
c.message = '实时拉取失败，已显示上次成功数据（缓存降级），稍后自动重试';
return c;
}
var stateCache = {};
function fetchState(address, force) {
var c = stateCache[address];
if (!force && c && c.state && Date.now() - c.at < STATE_CACHE_MS) return Promise.resolve(c.state);
if (c && c.inflight) return c.inflight;
var p = postInfo({ type: 'clearinghouseState', user: address}).then(function (state) {
stateCache[address] = { at: Date.now(), state: state, inflight: null};
return state;
}).catch(function (e) {
if (c && c.state) { stateCache[address] = { at: c.at, state: c.state, inflight: null}; return c.state;}
delete stateCache[address];
throw e;
});
stateCache[address] = { at: c? c.at: 0, state: c? c.state: null, inflight: p};
return p;
}

/* 标记价（算强平距离用）：优先 DataAPI，否则自查 metaAndAssetCtxs 并缓存 */
var markCache = { at: 0, map: null, inflight: null};
function fetchMarkPrices() {
if (global.DataAPI && global.DataAPI.getTickers) {
return global.DataAPI.getTickers().then(function (rows) {
var map = {};
(rows || []).forEach(function (r) { map[r.symbol] = r.markPx!= null? r.markPx: r.price;});
return map;
}).catch(function () { return {};});
}
if (markCache.map && Date.now() - markCache.at < 10000) return Promise.resolve(markCache.map);
if (markCache.inflight) return markCache.inflight;
markCache.inflight = postInfo({ type: 'metaAndAssetCtxs'}).then(function (data) {
var map = {}, universe = (data[0] && data[0].universe) || [], ctxs = data[1] || [];
universe.forEach(function (u, i) { if (u && u.name && ctxs[i]) map[u.name] = num(ctxs[i].markPx);});
markCache = { at: Date.now(), map: map, inflight: null};
return map;
}).catch(function () { markCache.inflight = null; return markCache.map || {};});
return markCache.inflight;
}

function parsePositions(state, markMap) {
var positions = ((state && state.assetPositions) || []).map(function (ap) {
var p = (ap && ap.position) || {};
var szi = num0(p.szi), lev = p.leverage || {};
var markPx = markMap? num(markMap[p.coin]): null;
var liqPx = p.liquidationPx == null? null: num(p.liquidationPx);
var distPct = (liqPx!== null && markPx)? Math.abs(markPx - liqPx) / markPx * 100: null;
return {
coin: p.coin || '', side: szi >= 0? 'long': 'short',
sideZh: szi >= 0? '多': '空',
size: Math.abs(szi), signedSize: szi,
entryPx: num(p.entryPx), markPx: markPx,
positionValue: num(p.positionValue),
unrealizedPnl: num(p.unrealizedPnl),
returnOnEquity: num(p.returnOnEquity),
returnOnEquityPct: num(p.returnOnEquity)!== null? num(p.returnOnEquity) * 100: null,
leverage: num(lev.value), leverageType: lev.type || '',
liquidationPx: liqPx,
liquidationDistancePct: distPct,
liquidationRisk: liqPx === null? '无强平价（全仓/低杠杆）'
: distPct === null? '未知（无标记价）'
: distPct < 5? '高': distPct < 15? '中': '低',
marginUsed: num(p.marginUsed), maxLeverage: num(p.maxLeverage),
cumFundingAllTime: p.cumFunding? num(p.cumFunding.allTime): null,
cumFundingSinceOpen: p.cumFunding? num(p.cumFunding.sinceOpen): null
};
}).filter(function (p) { return p.coin && p.size > 0;});
positions.sort(function (a, b) { return Math.abs(num0(b.positionValue)) - Math.abs(num0(a.positionValue));});
return positions;
}

/* ---------------- 排行榜 ----------------
* 原始约 4.8 万行/38MB：60s 超时、5 分钟缓存、并发去重、失败降级旧缓存。
* 缓存池 = 按月盈亏/账户规模/月ROI 各前 2000 的并集（去重），支撑多维排序。 */
var leaderboardCache = null; // {ts, rows, byAddress}
var leaderboardInflight = null;

function parseLeaderboardRow(row) {
if (!row || typeof row !== 'object') return null; /* 逐行容错：坏行跳过不整榜崩 */
var perf = {};
(Array.isArray(row.windowPerformances)? row.windowPerformances: []).forEach(function (wp) {
if (Array.isArray(wp) && wp[1] && typeof wp[1] === 'object') perf[wp[0]] = wp[1];
});
function p(period, field) { return perf[period]? num0(perf[period][field]): 0;}
var r = {
address: String(row.ethAddress || '').toLowerCase(),
displayName: row.displayName || null,
accountValue: num0(row.accountValue),
pnlDay: p('day', 'pnl'), pnlWeek: p('week', 'pnl'),
pnlMonth: p('month', 'pnl'), pnlAllTime: p('allTime', 'pnl'),
roiDay: p('day', 'roi'), roiWeek: p('week', 'roi'),
roiMonth: p('month', 'roi'), roiAllTime: p('allTime', 'roi'),
vlmDay: p('day', 'vlm'), vlmWeek: p('week', 'vlm'),
vlmMonth: p('month', 'vlm'), vlmAllTime: p('allTime', 'vlm'),
winRate: null, // 排行榜无胜率字段；sortBy=winRate 时对候选池实测计算
source: 'Hyperliquid排行榜'
};
r.tier = basicTier(r);
return r;
}
function basicTier(r) {
var labels = [];
if (r.accountValue >= 1e6) labels.push('巨鲸');
if (r.accountValue >= 100000 && r.pnlMonth >= 10000 && r.roiMonth >= 0.03) labels.push('聪明钱');
return {
labels: labels,
tier: labels.indexOf('聪明钱')!== -1? 'smartMoney': labels.indexOf('巨鲸')!== -1? 'whale': 'regular',
tierZh: labels.length? labels.join('·'): '普通账户',
note: '基于排行榜账户规模/月盈亏/月ROI 的初步分层；高频/疑似做市需 classifyAddress 用成交记录判定'
};
}

function loadLeaderboard(force) {
var now = Date.now();
if (!force && !leaderboardCache) {
var stored = readJSON(LEADERBOARD_STORE_KEY, null);
if (stored && stored.ts && Array.isArray(stored.rows) && stored.rows.length) { /* v3.5 旧缓存也保留兜底，过期标 stale 不整版空白 */
var byAddr = {};
var storedRows = [];
stored.rows.forEach(function (r) { try {
if (!r || typeof r !== 'object' || !isValidAddress(r.address)) return;
r.tier = basicTier(r); r.winRate = null; r.source = 'Hyperliquid排行榜';
byAddr[r.address] = r; storedRows.push(r);
} catch (e) { /* 单行坏数据跳过 */ } });
if (storedRows.length) leaderboardCache = { ts: stored.ts, rows: storedRows, byAddress: byAddr, totalRaw: stored.totalRaw || storedRows.length, stale: now - stored.ts >= 15 * 60e3 };
}
}
if (!force && leaderboardCache && now - leaderboardCache.ts < LEADERBOARD_CACHE_MS) {
return Promise.resolve(leaderboardCache);
}
if (leaderboardInflight) return leaderboardInflight;
leaderboardInflight = fetchWithTimeout(LEADERBOARD_URL, { method: 'GET'}, 60000)
.then(function (res) {
if (!res.ok) throw new Error('聪明钱排行榜加载失败（HTTP ' + res.status + '），请稍后重试');
return res.json();
})
.then(function (data) {
var raw = data && Array.isArray(data.leaderboardRows)? data.leaderboardRows: null;
if (!raw) throw new Error('聪明钱排行榜数据格式异常，请稍后重试');
var all = [];
for (var i = 0; i < raw.length; i++) {
try { var r = parseLeaderboardRow(raw[i]);
if (r && isValidAddress(r.address)) all.push(r);
} catch (e) { /* 单行坏数据跳过，不整榜崩 */ }
}
var pool = {}, rows = [];
function takeTop(key, n, filter) {
var sorted = all.filter(filter || function () { return true;})
.sort(function (a, b) { return b[key] - a[key];}).slice(0, n);
sorted.forEach(function (r) {
if (!pool[r.address]) { pool[r.address] = true; rows.push(r);}
});
}
takeTop('pnlMonth', 2000);
takeTop('accountValue', 2000);
takeTop('roiMonth', 2000, function (r) { return r.accountValue >= 100000;});
takeTop('pnlAllTime', 1000);
var byAddress = {};
rows.forEach(function (r) { byAddress[r.address] = r;});
leaderboardCache = { ts: Date.now(), rows: rows, byAddress: byAddress, totalRaw: all.length};
try {
storage.set(LEADERBOARD_STORE_KEY, JSON.stringify({
ts: leaderboardCache.ts, totalRaw: all.length,
rows: rows.map(function (r) {
var slim = {};
['address','displayName','accountValue','pnlDay','pnlWeek','pnlMonth','pnlAllTime','roiDay','roiWeek','roiMonth','roiAllTime','vlmDay','vlmWeek','vlmMonth','vlmAllTime'].forEach(function (k) { slim[k] = r[k]; });
return slim;
})
}));
} catch (e) { /* 存储空间不足时仅用内存缓存 */ }
return leaderboardCache;
})
.catch(function (err) {
if (leaderboardCache && leaderboardCache.rows.length) return leaderboardCache;
throw err;
})
.then(function (v) { leaderboardInflight = null; return v;},
function (e) { leaderboardInflight = null; throw e;});
return leaderboardInflight;
}

var SORT_KEYS = {
pnl: { day: 'pnlDay', week: 'pnlWeek', month: 'pnlMonth', allTime: 'pnlAllTime'},
roi: { day: 'roiDay', week: 'roiWeek', month: 'roiMonth', allTime: 'roiAllTime'},
vlm: { day: 'vlmDay', week: 'vlmWeek', month: 'vlmMonth', allTime: 'vlmAllTime'},
accountValue: null, winRate: null
};

/**
* getLeaderboard(opts?) / getLeaderboard(limit, opts?)
* opts:{limit=50(上限1000), sortBy:'pnl'|'roi'|'accountValue'|'winRate'|'vlm',
* period:'day'|'week'|'month'|'allTime'='month', smartOnly=false,
* minAccountValue, minPnl, force}
* smartOnly=true 时按聪明钱定义过滤（账户≥10万、月盈亏≥1万、月ROI≥3%）。
* sortBy=winRate 时对盈亏候选池前 60 名拉成交实测胜率后排序（标注样本）。
* 返回数组附.source/.updatedAt/.total/.sortBy；失败空数组附.error。
*/
function getLeaderboard(a, b) {
var opts = {};
if (typeof a === 'number') { opts.limit = a; if (b) for (var k in b) opts[k] = b[k];}
else if (a && typeof a === 'object') opts = a;
var limit = clampInt(opts.limit, 50, 1, 1000);
var sortBy = (SORT_KEYS.hasOwnProperty(opts.sortBy) || opts.sortBy === 'composite')? opts.sortBy: 'pnl';
var period = ['day', 'week', 'month', 'allTime'].indexOf(opts.period)!== -1? opts.period: 'month';
return loadLeaderboard(!!opts.force).then(function (cache) {
var rows = cache.rows.slice();
if (opts.smartOnly) {
rows = rows.filter(function (r) {
return r.accountValue >= 100000 && r.pnlMonth >= 10000 && r.roiMonth >= 0.03;
});
}
if (num(opts.minAccountValue)!== null) {
rows = rows.filter(function (r) { return r.accountValue >= num(opts.minAccountValue);});
}
if (num(opts.minPnl)!== null) {
var pk = SORT_KEYS.pnl[period];
rows = rows.filter(function (r) { return r[pk] >= num(opts.minPnl);});
}
function sortRows(list) {
var key = sortBy === 'accountValue'? 'accountValue'
: sortBy === 'winRate'? 'winRate': SORT_KEYS[sortBy][period];
list.sort(function (x, y) {
if (sortBy === 'winRate') {
/* 胜率排序样本门槛：已平仓样本 ≥20 才参与胜率排名，低样本排在达标者之后
   （组内按样本数、再胜率），避免 2 笔全胜排第一误导跟单 */
var xs = winRateSampleOf(x), ys = winRateSampleOf(y);
var xOk = xs !== null && xs >= WINRATE_MIN_SAMPLE, yOk = ys !== null && ys >= WINRATE_MIN_SAMPLE;
if (xOk !== yOk) return xOk? -1: 1;
if (!xOk && (ys || 0) !== (xs || 0)) return (ys || 0) - (xs || 0);
}
var xv = x[key] === null || x[key] === undefined? -Infinity: x[key];
var yv = y[key] === null || y[key] === undefined? -Infinity: y[key];
return yv - xv;
});
return list;
}
var finish = function (list, extra) {
var out = list.slice(0, limit).map(function (r, i) {
var copy = {};
for (var kk in r) copy[kk] = r[kk];
copy.rank = i + 1;
copy.updatedAt = cache.ts;
var smp = winRateSampleOf(copy);
copy.sample = smp; copy.trades = smp; copy.winRateSample = smp;
copy.lowSample = copy.winRate !== null && copy.winRate !== undefined &&
(smp === null || smp < WINRATE_MIN_SAMPLE);
return copy;
});
return tagArray(out, 'Hyperliquid排行榜', Object.assign({
total: list.length, totalRaw: cache.totalRaw, sortBy: sortBy, period: period,
updatedAt: cache.ts
}, extra || {}));
};
if (sortBy === 'composite' || opts.minRoi !== undefined || opts.maxAccountValue !== undefined ||
opts.tier || opts.search || opts.order || opts.offset) {
var ranked = rankLeaderboard(rows, Object.assign({}, opts, { sortBy: sortBy, period: period, limit: limit }));
ranked.forEach(function (r) { r.updatedAt = cache.ts; });
return tagArray(ranked, 'Hyperliquid排行榜', {
total: ranked.total, totalRaw: cache.totalRaw, sortBy: sortBy, period: period, updatedAt: cache.ts,
note: sortBy === 'composite' ? '复合分=盈亏百分位40%+ROI百分位30%+账户规模20%+成交量10%（候选池内）' : undefined
});
}
if (sortBy!== 'winRate') return finish(sortRows(rows));
// 胜率排序：候选池 = 月盈亏前 60，逐个拉最近成交实测（并发 4，缓存 60s）
var candidates = rows.slice().sort(function (x, y) { return y.pnlMonth - x.pnlMonth;}).slice(0, 60);
return mapLimit(candidates, 4, function (r) {
return fetchFills(r.address).then(function (fills) {
var closed = 0, wins = 0;
fills.forEach(function (f) {
if (f.closedPnl > 0) { closed++; wins++;}
else if (f.closedPnl < 0) closed++;
});
var copy = {};
for (var kk in r) copy[kk] = r[kk];
copy.winRate = closed > 0? wins / closed: null;
copy.winRateSample = closed; copy.sample = closed; copy.trades = closed;
copy.lowSample = closed < WINRATE_MIN_SAMPLE;
return copy;
});
}).then(function (results) {
var enriched = [], errors = 0;
results.forEach(function (r) { if (r.ok) enriched.push(r.value); else errors++;});
sortRows(enriched);
return finish(enriched, {
note: '胜率基于各地址最近≤2000笔成交的已实现盈亏实测，已平仓样本≥' + WINRATE_MIN_SAMPLE +
'笔才参与胜率排名（低样本排后并标 lowSample，sample/trades 为样本数；候选池为月盈亏前60名' +
(errors? '，' + errors + '个地址拉取失败已剔除': '') + '）'
});
});
}).catch(function (e) {
return emptyUnavailable('Hyperliquid排行榜', e.message || '排行榜暂不可用');
});
}

/* 聪明钱地址池分层挑选（v3.11 纯函数，可 Node 单测）：
* 真机样本只有 3 个的根源是严格门槛（账户≥10万 && 月盈亏≥1万 && 月ROI≥3%）
* 在当前排行榜缓存里只剩个位数。改为逐级放宽补足目标数，不降低严格档优先级：
*   strict   账户≥10万 && 月盈亏≥1万 && 月ROI≥3%（原聪明钱定义）
*   relaxed  账户≥10万 && 月盈亏≥1万 && 月ROI≥1%
*   positive 账户≥10万 && 月盈亏>0
*   fallback 其余地址按月盈亏排序取前列兜底（含小账户/月盈亏为负，如实标注）
* 每档内按月盈亏降序（并列看账户规模、再地址，保证结果确定）；地址去重、
* 无效地址跳过、不改入参 rows。返回 {addresses, rows, requested, poolSize,
* strictCount, smartTotal(=strictCount，兼容旧字段), tier(用到的最宽一档),
* tierCounts:{strict,relaxed,positive,fallback}, tierByAddress, tierNote}。 */
function pickSmartPool(rows, count) {
var requested = clampInt(count, 20, 1, 1000);
var list = (Array.isArray(rows)? rows: []).filter(function (r) {
return r && typeof r === 'object' && normalizeAddress(r.address);
});
function byPnl(a, b) {
return num0(b.pnlMonth) - num0(a.pnlMonth) ||
num0(b.accountValue) - num0(a.accountValue) ||
(String(a.address) < String(b.address)? -1: String(a.address) > String(b.address)? 1: 0);
}
var tiers = [
{ key: 'strict', test: function (r) {
return num0(r.accountValue) >= 100000 && num0(r.pnlMonth) >= 10000 && num0(r.roiMonth) >= 0.03;} },
{ key: 'relaxed', test: function (r) {
return num0(r.accountValue) >= 100000 && num0(r.pnlMonth) >= 10000 && num0(r.roiMonth) >= 0.01;} },
{ key: 'positive', test: function (r) {
return num0(r.accountValue) >= 100000 && num0(r.pnlMonth) > 0;} },
{ key: 'week', sortKey: 'pnlWeek', test: function (r) { /* v3.16 多来源扩池：近7天盈利 */
return num0(r.accountValue) >= 50000 && num0(r.pnlWeek) > 0;} },
{ key: 'active', sortKey: 'vlmMonth', test: function (r) { /* 活跃巨鲸：大账户+月成交活跃 */
return num0(r.accountValue) >= 500000 && num0(r.vlmMonth) > 0;} },
{ key: 'fallback', test: function () { return true;} }
];
var strictCount = list.filter(tiers[0].test).length;
var picked = [], seen = {}, tierCounts = { strict: 0, relaxed: 0, positive: 0, week: 0, active: 0, fallback: 0 };
var tierByAddress = {}, widestTier = null;
for (var ti = 0; ti < tiers.length && picked.length < requested; ti++) {
var sk = tiers[ti].sortKey;
var cands = list.filter(tiers[ti].test).sort(sk ? function (a, b) {
return num0(b[sk]) - num0(a[sk]) || byPnl(a, b);} : byPnl);
for (var ci = 0; ci < cands.length && picked.length < requested; ci++) {
var addr = normalizeAddress(cands[ci].address);
if (!addr || seen[addr]) continue;
seen[addr] = true;
picked.push(cands[ci]);
tierCounts[tiers[ti].key]++;
tierByAddress[addr] = tiers[ti].key;
widestTier = tiers[ti].key;
}
}
var poolSize = picked.length;
var tierNote;
if (!poolSize) {
tierNote = '排行榜无可用地址，聪明钱样本为空';
} else if (tierCounts.strict === poolSize && poolSize >= requested) {
tierNote = '严格聪明钱' + strictCount + '个，取月盈亏前' + poolSize + '个';
} else if (tierCounts.strict === poolSize) {
tierNote = '严格聪明钱' + poolSize + '个（排行榜可用地址不足目标' + requested + '个）';
} else {
tierNote = '严格聪明钱' + tierCounts.strict + '个+放宽补足至' + poolSize + '个' +
(tierCounts.fallback? '（含月盈亏前列兜底' + tierCounts.fallback + '个）': '') +
(poolSize < requested? '（排行榜可用地址不足目标' + requested + '个）': '');
}
return {
addresses: picked.map(function (r) { return normalizeAddress(r.address);}),
rows: picked, requested: requested, poolSize: poolSize,
strictCount: strictCount, smartTotal: strictCount,
tier: widestTier, tierCounts: tierCounts, tierByAddress: tierByAddress,
tierNote: tierNote
};
}

/* 聪明钱地址池：分层挑选（见 pickSmartPool）+ 关注列表在调用方合并 */
function smartAddressPool(count) {
return loadLeaderboard(false).then(function (cache) {
var pool = pickSmartPool(cache.rows, count);
pool.cache = cache;
return pool;
});
}

/**
* getSmartActivity(opts?) 聪明钱近 24 小时全部币种动作（v3.9）。
* opts:{addressCount=20(上限100), includeWatchlist=true, limit=2000(上限2000),
*       sinceMs=now-24h}
* 复用 smartAddressPool + fetchFills 缓存（并发 4，不新增请求量级）；
* 地址池分层扩充见 pickSmartPool（严格档不足时逐级放宽补足 addressCount）。
* 返回 {actions:[{time,coin,side,kind,dir,dirZh,actionZh,usd,price,address,
* closedPnl}] 按时间降序, leaders:[地址池对应排行榜行], addressCount,
* totalFound, errors, source, updatedAt,
* sampleInfo:{requested, poolSize(地址池个数,不含关注列表), strictCount,
*   activeAddresses(近24h有动作的地址数,截断前统计), tier, tierCounts,
*   tierNote(中文,如「严格聪明钱3个+放宽补足至20个」)}}；
* 失败带 error 字段返回（sampleInfo 仍在，activeAddresses=0），不抛。
*/
function getSmartActivity(opts) {
opts = opts || {};
var count = clampInt(opts.addressCount, 60, 1, 300); /* 阶段1 池目标300+，默认仍60匀速拉取防限流 */
var limit = clampInt(opts.limit, 2000, 1, 2000);
var since = num(opts.sinceMs) !== null ? num(opts.sinceMs) : Date.now() - 24 * 3600e3;
var source = 'Hyperliquid聪明钱成交（地址池+关注列表）';
return smartAddressPool(count).then(function (pool) {
return { addresses: pool.addresses, cache: pool.cache, poolError: null, poolInfo: pool };
}, function (e) {
return { addresses: [], cache: null, poolError: e, poolInfo: null };
}).then(function (pool) {
var pi = pool.poolInfo || {};
var sampleInfo = {
requested: count,
poolSize: pi.poolSize !== undefined? pi.poolSize: pool.addresses.length,
strictCount: pi.strictCount !== undefined? pi.strictCount: 0,
activeAddresses: 0,
tier: pi.tier || null,
tierCounts: pi.tierCounts || { strict: 0, relaxed: 0, positive: 0, week: 0, active: 0, fallback: 0 },
tierNote: pi.tierNote || '聪明钱地址池拉取失败，样本为空'
};
var addrs = pool.addresses.slice();
if (opts.includeWatchlist !== false) {
watchlistList().forEach(function (e) {
if (addrs.indexOf(e.address) === -1) addrs.push(e.address);
});
}
var seen = {}, uniq = [];
addrs.forEach(function (x) {
var a = normalizeAddress(x);
if (a && !seen[a]) { seen[a] = true; uniq.push(a); }
});
var leaders = [];
if (pool.cache && pool.cache.byAddress) {
uniq.forEach(function (a) {
var row = pool.cache.byAddress[a];
if (row) leaders.push(row);
});
}
if (!uniq.length) {
return { actions: [], leaders: leaders, addressCount: 0, totalFound: 0,
sampleInfo: sampleInfo,
errors: pool.poolError ? [{ message: pool.poolError.message || '地址池拉取失败' }] : [],
error: '暂不可用',
message: '聪明钱动作暂不可用：地址池为空（排行榜拉取失败且无关注地址）',
source: source, updatedAt: Date.now() };
}
/* v3.21 并发4→2+退避重试：60~100地址并发4打爆限流是全失败主因 */
return mapLimit(uniq, 2, function (addr) {
return fetchFillsRetry(addr).then(function (fills) {
return fills.filter(function (f) { return f.time >= since; }).map(function (f) {
return { time: f.time, coin: f.coin, side: f.side, kind: f.kind,
dir: f.dir, dirZh: f.dirZh, actionZh: f.actionZh, usd: f.usd,
price: f.px, address: addr, closedPnl: f.closedPnl };
});
});
}).then(function (results) {
var actions = [], errors = [];
results.forEach(function (r, i) {
if (r.ok) actions = actions.concat(r.value);
else errors.push({ address: uniq[i],
message: (r.error && r.error.message) || '请求失败' });
});
actions.sort(function (a, b) { return b.time - a.time; });
var totalFound = actions.length;
/* 活跃地址数在 limit 截断前统计，含关注列表地址 */
var activeSeen = {};
actions.forEach(function (a) { if (a.address) activeSeen[a.address] = true; });
sampleInfo.activeAddresses = Object.keys(activeSeen).length;
/* v3.16 样本不足自动扩池补位：活跃<15 且池<100 时扩到100个地址再拉一轮合并 */
if (count >= 20 && sampleInfo.activeAddresses < 15 && uniq.length < 100 && !opts._expanded && errors.length < uniq.length * 0.3) { /* v3.21 失败率高不扩池，越扩越限流 */
return getSmartActivity(Object.assign({}, opts, { addressCount: 100, _expanded: true }))
.then(function (big) {
if (big && !big.error && big.addressCount > uniq.length) {
big.sampleInfo = big.sampleInfo || sampleInfo;
big.sampleInfo.expandedFrom = uniq.length;
big.sampleInfo.tierNote = (big.sampleInfo.tierNote || '') + '（活跃样本不足，已自动扩池至' + big.addressCount + '个地址）';
return big;
}
return finishActivity();
}, function () { return finishActivity(); });
}
return finishActivity();
function finishActivity() {
var out = { actions: actions.slice(0, limit), leaders: leaders,
addressCount: uniq.length, totalFound: totalFound, errors: errors,
sampleInfo: sampleInfo,
source: source, updatedAt: Date.now(),
degraded: errors.length > 0, note: '样本为聪明钱地址池 ' + uniq.length + ' 个地址近24小时全部币种成交（' + (errors.length ? errors.length + '个地址拉取失败已跳过，其余正常；' : '') +
sampleInfo.tierNote + '，近24h有动作 ' + sampleInfo.activeAddresses + ' 个）' +
(totalFound > limit ? '，共 ' + totalFound + ' 笔，列表保留最新 ' + limit + ' 笔' : '') };
if (totalFound) { saveActivityCache(out); return out; }
if (errors.length === uniq.length) {
var cached = loadActivityCache();
if (cached) return cached; /* v3.21 缓存降级不整屏失败 */
out.error = '暂不可用';
out.message = '聪明钱动作暂不可用：全部地址成交拉取失败（多为网络/限流，已自动降并发重试，稍后点立即重试）';
}
return out;
}
});
}).catch(function (e) {
return { actions: [], leaders: [], addressCount: 0, totalFound: 0,
sampleInfo: { requested: count, poolSize: 0, strictCount: 0, activeAddresses: 0,
tier: null, tierCounts: { strict: 0, relaxed: 0, positive: 0, fallback: 0 },
tierNote: '聪明钱地址池拉取失败，样本为空' },
errors: [{ message: (e && e.message) || '请求失败' }],
error: '暂不可用', message: '聪明钱动作暂不可用：' + ((e && e.message) || '请求失败'),
source: source, updatedAt: Date.now() };
});
}

/* ---------------- 地址智能分层 ----------------
* 启发式规则（标注疑似/估算）：巨鲸=账户≥100万；聪明钱=月盈亏/ROI达标或
* 胜率≥55%且已实现为正；高频=成交频率高；疑似做市=高频+双边均衡+小额密集+
* 单笔盈亏极小+频繁反手 的综合分。噪声过滤：疑似做市/高频小额标记 isNoise。 */
function classifyFromData(input) {
var accountValue = num(input.accountValue);
var pnlMonth = num(input.pnlMonth), roiMonth = num(input.roiMonth);
var fills = (Array.isArray(input.fills)? input.fills: []).filter(function (f) { return f && typeof f === 'object'; });
var stats = input.stats || null;
var reasons = [], labels = [];

var isWhale = accountValue!== null && accountValue >= 1e6;
if (isWhale) { labels.push('巨鲸'); reasons.push('账户规模 ' + fmtUSD(accountValue) + ' ≥ $100万');}
var smartByBoard = accountValue!== null && accountValue >= 100000 &&
pnlMonth!== null && pnlMonth >= 10000 && roiMonth!== null && roiMonth >= 0.03;
var smartByWin = stats && stats.winRate!== null && stats.winRate >= 0.55 &&
stats.realizedPnlSum > 0 && stats.closedTrades >= 20;
var isSmart =!!(smartByBoard || smartByWin);
if (isSmart) {
labels.push('聪明钱');
reasons.push(smartByBoard
? '月盈亏 ' + fmtUSD(pnlMonth) + '、月ROI ' + fmtPctPoints(roiMonth * 100, 1)
: '胜率 ' + fmtPctPoints(stats.winRate * 100, 0) + '（' + stats.closedTrades + '笔平仓）、已实现 ' + fmtUSD(stats.realizedPnlSum));
}

var metrics = {
fillCount: fills.length, tradesPerDay: null, medianIntervalSec: null,
medianUsd: null, buyRatio: null, flipRatio: null, avgClosedPnlAbs: null
};
var isHighFreq = false, mmScore = 0;
if (fills.length >= 10) {
var times = fills.map(function (f) { return f.time;}).sort(function (a, b) { return a - b;});
var spanDays = Math.max((times[times.length - 1] - times[0]) / 86400e3, 1 / 24);
metrics.tradesPerDay = fills.length / spanDays;
var intervals = [];
for (var i = 1; i < times.length; i++) intervals.push((times[i] - times[i - 1]) / 1000);
metrics.medianIntervalSec = median(intervals);
metrics.medianUsd = median(fills.map(function (f) { return f.usd;}));
var buys = fills.filter(function (f) { return f.side === 'buy';}).length;
metrics.buyRatio = buys / fills.length;
var flips = fills.filter(function (f) {
return f.dir === 'Long > Short' || f.dir === 'Short > Long';
}).length;
metrics.flipRatio = flips / fills.length;
var closedAbs = fills.filter(function (f) { return f.closedPnl!== 0;})
.map(function (f) { return Math.abs(f.closedPnl);});
metrics.avgClosedPnlAbs = closedAbs.length
? closedAbs.reduce(function (s, x) { return s + x;}, 0) / closedAbs.length: null;

isHighFreq = metrics.tradesPerDay >= 100 ||
(metrics.medianIntervalSec!== null && metrics.medianIntervalSec < 120 && fills.length >= 100 && metrics.tradesPerDay >= 20);
if (isHighFreq) {
labels.push('高频');
reasons.push('成交约 ' + Math.round(metrics.tradesPerDay) + ' 笔/天，中位间隔 ' +
(metrics.medianIntervalSec!== null? Math.round(metrics.medianIntervalSec) + '秒': '--'));
}
// 疑似做市评分（0-100，启发式）
if (metrics.tradesPerDay >= 200) mmScore += 30;
else if (metrics.tradesPerDay >= 100) mmScore += 20;
else if (metrics.tradesPerDay >= 50) mmScore += 10;
if (metrics.buyRatio >= 0.42 && metrics.buyRatio <= 0.58) mmScore += 25;
else if (metrics.buyRatio >= 0.35 && metrics.buyRatio <= 0.65) mmScore += 12;
if (metrics.medianUsd!== null && metrics.medianUsd < 1000) mmScore += 20;
else if (metrics.medianUsd!== null && metrics.medianUsd < 5000) mmScore += 10;
if (metrics.avgClosedPnlAbs!== null && metrics.medianUsd &&
metrics.avgClosedPnlAbs < metrics.medianUsd * 0.01) mmScore += 15;
if (metrics.flipRatio > 0.1) mmScore += 10;
if (metrics.medianIntervalSec!== null && metrics.medianIntervalSec < 60) mmScore += 10;
mmScore = Math.min(100, mmScore);
}
var mmSuspect = mmScore >= 60;
if (mmSuspect) {
labels.push('疑似做市');
reasons.push('疑似做市评分 ' + mmScore + '/100（高频、双边均衡、小额密集等启发式，疑似非确认）');
}
var isNoise = mmSuspect || (isHighFreq && metrics.medianUsd!== null && metrics.medianUsd < 1000 &&!isSmart);
var tier = mmSuspect? 'marketMakerSuspect'
: isSmart? 'smartMoney': isWhale? 'whale': isHighFreq? 'highFrequency': 'regular';
var tierZh = { marketMakerSuspect: '疑似做市', smartMoney: '聪明钱', whale: '巨鲸', highFrequency: '高频', regular: '普通账户'}[tier];
return {
address: input.address || null,
tier: tier, tierZh: tierZh, labels: labels.length? labels: ['普通账户'],
isWhale: isWhale, isSmartMoney: isSmart, isHighFrequency: isHighFreq,
marketMakerSuspect: mmSuspect, mmScore: mmScore,
isNoise: isNoise,
noiseLevel: isNoise? 'high': isHighFreq? 'medium': 'low',
reasons: reasons, metrics: metrics,
estimate: true,
note: '分层为规则/启发式判定（疑似做市非确认），基于排行榜与最近≤2000笔成交',
source: 'Hyperliquid排行榜+成交记录', updatedAt: Date.now()
};
}

/**
* classifyAddress(addressOrData) -> Promise<分层结果>
* 传地址字符串时自动拉账户/成交/排行榜数据；传对象 {accountValue,pnlMonth,
* roiMonth,fills,stats} 直接判定。失败返回 {error:'暂不可用',...}。
*/
function classifyAddress(input) {
if (input && typeof input === 'object') {
return Promise.resolve(classifyFromData(input));
}
var addr = normalizeAddress(input);
if (!addr) return Promise.resolve(unavailable('地址格式不正确，应为 0x 开头的 42 位十六进制地址', null));
return Promise.all([
attempt(fetchState(addr)),
attempt(fetchFills(addr)),
attempt(loadLeaderboard(false))
]).then(function (res) {
var state = res[0].ok? res[0].data: null;
var fills = res[1].ok? res[1].data: [];
var board = res[2].ok && res[2].data.byAddress[addr]? res[2].data.byAddress[addr]: null;
if (!state &&!fills.length &&!board) {
return unavailable('地址数据暂不可用：' + ((res[0].error && res[0].error.message) || '无数据'),
'Hyperliquid', { address: addr});
}
var margin = (state && state.marginSummary) || {};
return classifyFromData({
address: addr,
accountValue: board? board.accountValue: num(margin.accountValue),
pnlMonth: board? board.pnlMonth: null,
roiMonth: board? board.roiMonth: null,
fills: fills, stats: fillStats(fills)
});
}).catch(function (e) { return unavailable(e.message || '分层判定暂不可用', 'Hyperliquid', { address: addr});});
}

function fillStats(fills) {
fills = (Array.isArray(fills)? fills: []).filter(function (f) { return f && typeof f === 'object'; });
var closed = 0, wins = 0, losses = 0, realized = 0;
var longCount = 0, shortCount = 0, buyCount = 0, sellCount = 0;
var volume = 0, fees = 0, winSum = 0, lossSum = 0, best = null, worst = null;
fills.forEach(function (f) {
realized += f.closedPnl; volume += f.usd; fees += f.fee;
if (f.closedPnl > 0) { closed++; wins++; winSum += f.closedPnl;}
else if (f.closedPnl < 0) { closed++; losses++; lossSum += f.closedPnl;}
if (f.closedPnl!== 0) {
if (best === null || f.closedPnl > best) best = f.closedPnl;
if (worst === null || f.closedPnl < worst) worst = f.closedPnl;
}
if (f.side === 'buy') buyCount++; else sellCount++;
if (f.dir === 'Open Long' || f.dir === 'Close Long') longCount++;
else if (f.dir === 'Open Short' || f.dir === 'Close Short') shortCount++;
});
return {
trades: fills.length, closedTrades: closed, wins: wins, losses: losses,
winRate: closed > 0? wins / closed: null,
realizedPnlSum: realized,
avgWin: wins? winSum / wins: null, avgLoss: losses? lossSum / losses: null,
profitFactor: lossSum < 0? winSum / Math.abs(lossSum): null,
bestTradePnl: best, worstTradePnl: worst,
longCount: longCount, shortCount: shortCount,
buyCount: buyCount, sellCount: sellCount,
totalVolumeUsd: volume, totalFees: fees,
firstFillTime: fills.length? fills[fills.length - 1].time: null,
lastFillTime: fills.length? fills[0].time: null,
sampleNote: '基于最近≤2000笔成交统计（Hyperliquid userFills 上限）'
};
}

/* ---------------- 地址画像 ---------------- */

/**
* getAddressProfile(address) -> {address,accountValue,withdrawable,totalMarginUsed,
* totalNtlPos,positions:[{coin,side,size,entryPx,markPx,positionValue,unrealizedPnl,
* returnOnEquityPct,leverage,leverageType,liquidationPx,liquidationDistancePct,
* liquidationRisk,marginUsed}],fills,closedTrades,stats,portfolio,
* pnlCurve:[{time,value}],accountValueCurve:[{time,value}],realizedCurve,
* tier,leaderboard,source,updatedAt}
* 失败 {error:'暂不可用',message,...}。
*/
function getAddressProfile(address) {
var addr = normalizeAddress(address);
if (!addr) {
return Promise.resolve(unavailable('地址格式不正确，应为 0x 开头的 42 位十六进制地址', null));
}
var portfolioP = attempt(postInfo({ type: 'portfolio', user: addr}))
.then(function (r) { return r.ok? parsePortfolio(r.data): null;});
return Promise.all([
attempt(fetchState(addr, true)),
attempt(fetchFills(addr, 20000, true)),
portfolioP,
fetchMarkPrices(),
attempt(loadLeaderboard(false))
]).then(function (res) {
if (!res[0].ok &&!res[1].ok) {
return unavailable('地址画像暂不可用：' + ((res[0].error && res[0].error.message) || '请求失败'),
'Hyperliquid', { address: addr});
}
var state = res[0].ok? res[0].data: {};
var fills = res[1].ok? res[1].data: [];
var portfolio = res[2];
var markMap = res[3] || {};
var board = res[4].ok && res[4].data.byAddress[addr]? res[4].data.byAddress[addr]: null;
var margin = state.marginSummary || {};
var positions = parsePositions(state, markMap);
var stats = fillStats(fills);
// 已实现盈亏累计曲线（由成交 closedPnl 累加，时间升序）
var cum = 0;
var realizedCurve = fills.slice().reverse().map(function (f) {
cum += f.closedPnl;
return { time: f.time, value: cum};
});
var accountValue = num(margin.accountValue);
var tier = classifyFromData({
address: addr,
accountValue: board? board.accountValue: accountValue,
pnlMonth: board? board.pnlMonth: null,
roiMonth: board? board.roiMonth: null,
fills: fills, stats: stats
});
var profileOut = {
address: addr,
accountValue: accountValue,
withdrawable: num(state.withdrawable),
totalMarginUsed: num(margin.totalMarginUsed),
totalNtlPos: num(margin.totalNtlPos),
totalRawUsd: num(margin.totalRawUsd),
crossMaintenanceMarginUsed: num(state.crossMaintenanceMarginUsed),
positions: positions,
fills: fills,
closedTrades: fills.filter(function (f) { return f.closedPnl!== 0;}),
stats: stats,
portfolio: portfolio? portfolio.summary: null,
pnlCurve: portfolio? portfolio.pnlCurve: realizedCurve,
accountValueCurve: portfolio? portfolio.accountValueCurve: [],
realizedCurve: realizedCurve,
pnlCurveSource: portfolio? 'Hyperliquid portfolio（allTime）': '由最近成交已实现盈亏累计',
tier: tier,
leaderboard: board,
source: 'Hyperliquid', updatedAt: Date.now()
};
profileOut.model = buildAddressProfileModel(profileOut);
return profileOut;
}).catch(function (e) { return unavailable(e.message || '地址画像暂不可用', 'Hyperliquid', { address: addr});});
}
function downsample(points, max) {
if (points.length <= max) return points;
var step = Math.ceil(points.length / max), out = [];
for (var i = 0; i < points.length; i += step) out.push(points[i]);
if (out[out.length - 1]!== points[points.length - 1]) out.push(points[points.length - 1]);
return out;
}
function parsePortfolio(data) {
if (!Array.isArray(data)) return null;
var summary = {}, pnlCurve = [], accountValueCurve = [];
data.forEach(function (entry) {
if (!Array.isArray(entry) ||!entry[1]) return;
var period = entry[0];
if (['day', 'week', 'month', 'allTime'].indexOf(period) === -1) return;
var pnlHist = entry[1].pnlHistory || [];
var avHist = entry[1].accountValueHistory || [];
summary[period] = {
vlm: num(entry[1].vlm),
pnl: pnlHist.length? num(pnlHist[pnlHist.length - 1][1]): null
};
if (period === 'allTime') {
pnlCurve = downsample(pnlHist.map(function (x) { return { time: num(x[0]), value: num(x[1])};})
.filter(function (x) { return x.time!== null && x.value!== null;}), 500);
accountValueCurve = downsample(avHist.map(function (x) { return { time: num(x[0]), value: num(x[1])};})
.filter(function (x) { return x.time!== null && x.value!== null;}), 500);
}
});
return Object.keys(summary).length? { summary: summary, pnlCurve: pnlCurve, accountValueCurve: accountValueCurve}: null;
}

/* ---------------- 巨鲸标记 ----------------
* 新签名 getWhaleMarkers(symbol, limit?, opts?)：自动取聪明钱地址池
* （limit 越大池越大：≤300→20、≤1000→40、≤5000→80 个地址）+ 关注列表，
* 分批并发 4、成交缓存 60s。limit 上限 10000。
* 旧签名 getWhaleMarkers(symbol, addresses[], sinceMs?, options?) 兼容。
* opts:{addresses,sinceMs,minUsd,addressCount,includeWatchlist=true}
* 标记字段：time/t,price,side,kind,sizeUsd/usd,address,coin,sz,dir,dirZh,
* actionZh,closedPnl,label,detail。超限保留金额最大者，最终时间升序。 */
function normalizeCoin(symbol) {
if (global.DataAPI && global.DataAPI.canonicalSymbol) return global.DataAPI.canonicalSymbol(symbol);
var s = String(symbol || '').trim().split(/[-/_]/)[0].toUpperCase().replace(/(USDT|USDC|PERP)$/, '');
return s;
}
function getWhaleMarkers(symbol, a, b, c) {
var limit = 300, opts = {};
if (Array.isArray(a)) { // v1 签名
opts.addresses = a;
if (typeof b === 'number') opts.sinceMs = b;
if (c && typeof c === 'object') { for (var k in c) opts[k] = c[k];}
if (opts.limit) limit = opts.limit;
} else {
if (typeof a === 'number') limit = a;
else if (a && typeof a === 'object') opts = a;
if (b && typeof b === 'object') { for (var k2 in b) opts[k2] = b[k2];}
if (opts.limit) limit = opts.limit;
}
limit = clampInt(limit, 300, 1, 10000);
var coin = normalizeCoin(symbol);
if (!coin) return Promise.resolve(emptyUnavailable(null, '币种不能为空'));
var since = num(opts.sinceMs) || 0;
var minUsd = num(opts.minUsd) || 0;

var poolP;
if (Array.isArray(opts.addresses) && opts.addresses.length) {
poolP = Promise.resolve(opts.addresses.map(normalizeAddress).filter(Boolean));
} else {
var count = clampInt(opts.addressCount, limit <= 300? 20: limit <= 1000? 40: 80, 1, 200);
poolP = smartAddressPool(count).then(function (p) { return p.addresses;})
.catch(function () { return [];});
}
return poolP.then(function (addrs) {
if (opts.includeWatchlist!== false) {
watchlistList().forEach(function (e) {
if (addrs.indexOf(e.address) === -1) addrs.push(e.address);
});
}
var seen = {}, uniq = [];
addrs.forEach(function (x) { if (x &&!seen[x]) { seen[x] = true; uniq.push(x);}});
if (!uniq.length) {
return emptyUnavailable('Hyperliquid排行榜', '巨鲸标记暂不可用：聪明钱地址池为空（排行榜拉取失败且无关注地址）');
}
return mapLimit(uniq, 4, function (addr) {
return fetchFills(addr, 15000).then(function (fills) {
var markers = [];
fills.forEach(function (f) {
if (f.coin!== coin || f.time < since || f.usd < minUsd) return;
markers.push({
time: f.time, t: f.time, price: f.px, side: f.side, kind: f.kind,
sizeUsd: f.usd, usd: f.usd, address: addr, coin: f.coin, sz: f.sz,
dir: f.dir, dirZh: f.dirZh, actionZh: f.actionZh, closedPnl: f.closedPnl,
label: '巨鲸' + f.actionZh + '·' + f.dirZh + ' ' + fmtUSD(f.usd),
detail: shortAddress(addr) + ' · ' + f.actionZh + '（' + f.dirZh + '）' + f.coin +
' ' + f.sz + ' @ $' + f.px + '（' + fmtUSD(f.usd) + '）'
});
});
return markers;
});
}).then(function (results) {
var all = [], errors = [];
results.forEach(function (r, i) {
if (r.ok) all = all.concat(r.value);
else errors.push({ address: uniq[i], message: (r.error && r.error.message) || '请求失败'});
});
var totalFound = all.length;
if (!totalFound && errors.length === uniq.length) {
return emptyUnavailable('Hyperliquid', '巨鲸标记暂不可用：全部地址成交拉取失败');
}
/* 买卖比/净流必须在截断（slice/topN）前对全样本算，且只计开多/开空方向流：
   平空买入、平多卖出、反手不算方向流（见 whaleFlowStats）。列表本身才截断展示。 */
var flow = whaleFlowStats(all);
all.sort(function (x, y) { return y.sizeUsd - x.sizeUsd;});
all = all.slice(0, limit);
all.sort(function (x, y) { return x.time - y.time;});
return tagArray(all, 'Hyperliquid聪明钱成交', {
symbol: coin, totalFound: totalFound, addressCount: uniq.length,
buyUsd: flow.buyUsd, sellUsd: flow.sellUsd, netUsd: flow.netUsd,
openLongUsd: flow.openLongUsd, openShortUsd: flow.openShortUsd,
closeBuyUsd: flow.closeBuyUsd, closeSellUsd: flow.closeSellUsd, flipUsd: flow.flipUsd,
totalBuyUsd: flow.totalBuyUsd, totalSellUsd: flow.totalSellUsd,
buySellRatio: flow.buySellRatio, directionalCount: flow.directionalCount,
flowNote: 'buyUsd/sellUsd/netUsd/buySellRatio 为截断前全样本的方向流（仅开多/开空，平仓与反手不计）',
errors: errors,
note: '样本为聪明钱地址池 ' + uniq.length + ' 个地址的 ' + coin + ' 成交' +
(totalFound > limit? '，共找到 ' + totalFound + ' 笔，列表保留金额最大的 ' + limit +
' 笔（净流/买卖比按截断前全样本的方向流计算）': '')
});
});
}).catch(function (e) { return emptyUnavailable('Hyperliquid', e.message || '巨鲸标记暂不可用');});
}

/* ---------------- 聪明钱共识与分歧 ---------------- */

/**
* getConsensus(symbol, opts?) -> {symbol,sampleSize,holders,longCount,shortCount,
* flatCount,longUsd,shortUsd,netUsd,netDirection:'long'|'short'|'neutral',
* netDirectionZh,longCountPct,longUsdPct,avgEntryLong,avgEntryShort,
* consensusScore(-100~100),divergenceIndex(0~100),concentrationTop3Pct,
* positions:[{address,side,positionValue,entryPx,liquidationPx,leverage}],
* errors,source,updatedAt,note}
* opts:{sample=30(上限100),includeWatchlist=true,filterNoise=false}
* 共识分=金额加权方向与人数方向的合成；分歧指数=人数与金额方向不一致程度
* + 入场价离散度。filterNoise 时对持仓地址做分层判定并剔除疑似做市。
*/
/* v3.5 共识缓存：5 分钟内复用，失败回退上次成功（标 stale），限流不打空版块 */
var _consCache = {};
function getConsensus(symbol, opts) {
opts = opts || {};
var _coin = normalizeCoin(symbol);
/* 缓存键带 sample/includeWatchlist/filterNoise：不同样本量不得互相串缓存 */
var _ck = _coin? _coin + '|sample=' + clampInt(opts.sample, 60, 1, 300) +
'|watch=' + (opts.includeWatchlist !== false? 1: 0) + '|noise=' + (opts.filterNoise? 1: 0): '';
if (!_ck || opts.positions || opts.addresses) return getConsensusRaw(symbol, opts);
var _c = _consCache[_ck];
if (_c && Date.now() - _c.at < 5 * 60e3 && !opts.force) return Promise.resolve(_c.data);
if (_c && _c.inflight) return _c.inflight;
var _p = getConsensusRaw(symbol, opts).then(function (d) {
if (d && !d.error && d.holders !== undefined) _consCache[_ck] = { at: Date.now(), data: d };
else if (_c && _c.data) { var stale = {}; for (var k in _c.data) stale[k] = _c.data[k];
stale.stale = true; stale.note = '接口限流/失败，显示上次成功数据（' + new Date(_c.at).toLocaleTimeString('zh-CN', { hour12: false }) + '），稍后自动重试。'; return stale; }
return d;
}, function (e) {
if (_c && _c.data) { var stale2 = {}; for (var k2 in _c.data) stale2[k2] = _c.data[k2];
stale2.stale = true; stale2.note = '接口限流/失败，显示上次成功数据，稍后自动重试。'; return stale2; }
throw e;
}).then(function (v) { if (_consCache[_ck]) delete _consCache[_ck].inflight; return v; },
function (e) { if (_consCache[_ck]) delete _consCache[_ck].inflight; throw e; });
_consCache[_ck] = _c && _c.data ? { at: _c.at, data: _c.data, inflight: _p } : { at: 0, data: null, inflight: _p };
return _p;
}
function getConsensusRaw(symbol, opts) {
opts = opts || {};
var coin = normalizeCoin(symbol);
if (!coin) return Promise.resolve(unavailable('币种不能为空', null));
var sample = clampInt(opts.sample, 60, 1, 300); /* v3.5 样本降频保核心 */
if (Array.isArray(opts.positions)) {
var injected = computeConsensus(opts.positions, { symbol: coin, flatCount: opts.flatCount });
injected.sampleSize = num(opts.sampleSize) !== null ? num(opts.sampleSize) : injected.holders;
injected.source = opts.source || '调用方注入持仓样本';
injected.note = '样本为注入持仓（非全市场）；' + injected.principle;
return Promise.resolve(injected);
}
var poolP = Array.isArray(opts.addresses) && opts.addresses.length
? Promise.resolve({ addresses: opts.addresses.map(normalizeAddress).filter(Boolean) })
: smartAddressPool(sample);
return poolP.then(function (pool) {
var addrs = pool.addresses.slice();
if (opts.includeWatchlist!== false) {
watchlistList().forEach(function (e) {
if (addrs.indexOf(e.address) === -1) addrs.push(e.address);
});
}
if (!addrs.length) throw new Error('聪明钱地址池为空');
return Promise.all([mapLimit(addrs, 4, function (addr) {
return fetchState(addr).then(function (state) { return { address: addr, state: state};});
}), fetchMarkPrices()]).then(function (res) {
var results = res[0], markMap = res[1] || {};
var errors = [], positions = [], flatCount = 0, okCount = 0;
results.forEach(function (r, i) {
if (!r.ok) { errors.push({ address: addrs[i], message: (r.error && r.error.message) || '请求失败'}); return;}
okCount++;
var ps = parsePositions(r.value.state, markMap)
.filter(function (p) { return p.coin === coin;});
if (!ps.length) { flatCount++; return;}
ps.forEach(function (p) {
positions.push({
address: r.value.address, side: p.side, size: p.size,
positionValue: Math.abs(num0(p.positionValue)),
entryPx: p.entryPx, markPx: p.markPx, leverage: p.leverage,
liquidationPx: p.liquidationPx, unrealizedPnl: p.unrealizedPnl
});
});
});
var holderCount = {}; positions.forEach(function (x) { holderCount[x.address] = 1; });
if (!opts._expanded && !opts.addresses && Object.keys(holderCount).length < 5 && sample < 100) {
return getConsensusRaw(symbol, Object.assign({}, opts, { sample: 100, _expanded: true }))
.then(function (big) { if (big && !big.error) big.expandedFrom = sample; return big; });
}
var finish = function (posList, excluded) {
/* 与 computeConsensus 同一口径（含人数/空仓/集中度打折），不再另算一份未打折分 */
var base = computeConsensus(posList, { symbol: coin, flatCount: flatCount });
base.sampleSize = okCount; base.requestedSample = addrs.length;
base.markPx = num(markMap[coin]);
base.excludedNoise = excluded || [];
base.errors = errors; base.source = 'Hyperliquid聪明钱持仓样本';
base.note = '样本为月盈亏前列聪明钱 ' + okCount + ' 个地址的实时持仓（非全市场）；' +
'共识分=(金额方向70%+人数方向30%)×人数/空仓/集中度折扣' +
(base.lowSample? '；持仓人数不足' + CONSENSUS_MIN_HOLDERS + '人，低样本打折' : '') +
'，分歧指数越高代表人数与金额方向越不一致';
return base;
};
if (!opts.filterNoise ||!positions.length) return finish(positions, []);
var holderAddrs = [];
positions.forEach(function (p) { if (holderAddrs.indexOf(p.address) === -1) holderAddrs.push(p.address);});
return mapLimit(holderAddrs, 4, function (addr) {
return classifyAddress(addr).then(function (t) { return { address: addr, tier: t};});
}).then(function (cls) {
var noise = {};
cls.forEach(function (r) {
if (r.ok && r.value.tier && r.value.tier.isNoise) noise[r.value.address] = r.value.tier;
});
var kept = positions.filter(function (p) { return!noise[p.address];});
return finish(kept, Object.keys(noise).map(function (a) {
return { address: a, tierZh: noise[a].tierZh, mmScore: noise[a].mmScore};
}));
});
});
}).catch(function (e) {
return unavailable(e.message || '聪明钱共识暂不可用', 'Hyperliquid', { symbol: coin});
});
}

/* ---------------- 清算热力（估算） ---------------- */

/**
* getLiquidationHeatmap(symbol, opts?) -> {symbol,markPx,estimate:true,
* buckets:[{distancePct,priceApprox,longLiqUsd,shortLiqUsd,totalUsd,count}],
* nearestLongLiq,nearestShortLiq,sampleSize,holders,coverageNote,source,updatedAt}
* 基于聪明钱样本持仓的强平价聚合（多头强平在现价下方、空头在上方），
* 非全市场真实强平分布，明确标注估算。opts:{sample=50,bucketPct=1,rangePct=30}
*/
function getLiquidationHeatmap(symbol, opts) {
opts = opts || {};
var coin = normalizeCoin(symbol);
var bucketPct = Math.max(0.1, num(opts.bucketPct) || 1);
var rangePct = Math.max(bucketPct, num(opts.rangePct) || 30);
return getConsensus(coin, { sample: clampInt(opts.sample, 50, 1, 300)}).then(function (cons) {
if (cons.error) {
return unavailable(cons.message || '清算热力暂不可用', 'Hyperliquid',
{ symbol: coin, estimate: true, buckets: []});
}
var markPx = cons.markPx;
if (!markPx) {
return unavailable('无标记价，清算热力暂不可用', 'Hyperliquid',
{ symbol: coin, estimate: true, buckets: []});
}
var bucketMap = {}, withLiq = 0, nearestLong = null, nearestShort = null;
cons.positions.forEach(function (p) {
if (p.liquidationPx === null) return;
withLiq++;
var distPct = (p.liquidationPx - markPx) / markPx * 100;
if (Math.abs(distPct) > rangePct) return;
var key = Math.round(distPct / bucketPct) * bucketPct;
var b = bucketMap[key] || (bucketMap[key] = {
distancePct: Math.round(key * 100) / 100,
priceApprox: markPx * (1 + key / 100),
longLiqUsd: 0, shortLiqUsd: 0, totalUsd: 0, count: 0
});
if (p.side === 'long') {
b.longLiqUsd += p.positionValue;
if (nearestLong === null || Math.abs(distPct) < Math.abs(nearestLong.distancePct)) {
nearestLong = { price: p.liquidationPx, distancePct: distPct, positionValue: p.positionValue, address: p.address};
}
} else {
b.shortLiqUsd += p.positionValue;
if (nearestShort === null || Math.abs(distPct) < Math.abs(nearestShort.distancePct)) {
nearestShort = { price: p.liquidationPx, distancePct: distPct, positionValue: p.positionValue, address: p.address};
}
}
b.totalUsd += p.positionValue;
b.count++;
});
var buckets = Object.keys(bucketMap).map(function (k) { return bucketMap[k];})
.sort(function (a, b) { return a.distancePct - b.distancePct;});
return {
symbol: coin, markPx: markPx, estimate: true, buckets: buckets,
bucketPct: bucketPct, rangePct: rangePct,
nearestLongLiq: nearestLong, nearestShortLiq: nearestShort,
sampleSize: cons.sampleSize, holders: cons.holders, positionsWithLiqPx: withLiq,
withinPct: liquidationDistribution(cons.positions, markPx, opts).withinPct,
maxCluster: liquidationDistribution(cons.positions, markPx, opts).maxCluster,
coverageNote: '估算：基于聪明钱样本 ' + cons.sampleSize + ' 个地址中 ' + cons.holders +
' 个 ' + coin + ' 持仓的强平价聚合，非全市场真实强平分布；全仓/低杠杆持仓无强平价未计入',
source: 'Hyperliquid聪明钱持仓（估算）', updatedAt: Date.now()
};
}).catch(function (e) {
return unavailable(e.message || '清算热力暂不可用', 'Hyperliquid',
{ symbol: coin, estimate: true, buckets: []});
});
}

/* ---------------- 阶段1 数据真实化：300+分级池 + HL真实清算 ----------------
* 池机制：排行榜真实字段分级 S/A/B/C（data-truth.js），有效=S/A/B，
* 目标300+；无真实源时池为空如实标，关注地址只作种子C级不编造盈亏。
* 真实清算：对池内地址轮转分批匀速拉 clearinghouseState（200ms槽），
* 一次扫描覆盖全部币种，按币聚合真实清算价带；缓存5分钟，失败降级
* 旧缓存（标stale）或估算（estimateOnly），覆盖只HL一所样本。 */
function dataTruth() {
if (global.CRDataTruth) return global.CRDataTruth;
if (typeof require === 'function') {
try { return require('./data-truth.js'); } catch (e) { return null; }
}
return null;
}
var _hlRealCache = null, _hlRealInflight = null, _hlScanCursor = 0;
var HL_REAL_CACHE_MS = 5 * 60e3;
function poolFromRows(rows, opts) {
var DT = dataTruth();
if (!DT) return null;
var list = (Array.isArray(rows) ? rows : []).slice();
if (opts.includeWatchlist !== false) {
var seen = {};
list.forEach(function (r) { var a = r && normalizeAddress(r.address); if (a) seen[a] = 1; });
watchlistList().forEach(function (e) {
if (!seen[e.address]) list.push({ address: e.address, seed: true });
});
}
return DT.gradePool(list, { target: clampInt(opts.target, 300, 1, 1000),
updatedAt: opts.updatedAt, source: opts.source || 'Hyperliquid排行榜' });
}
function getSmartPoolReport(opts) {
opts = opts || {};
var DT = dataTruth();
if (!DT) return Promise.resolve(unavailable('数据真实化模块未加载，池报表未知', null));
var rowsP = Array.isArray(opts.rows)
? Promise.resolve({ rows: opts.rows, ts: opts.updatedAt || Date.now() })
: loadLeaderboard(!!opts.force);
return rowsP.then(function (cache) {
var pool = poolFromRows(cache.rows, Object.assign({}, opts, { updatedAt: cache.ts }));
var triggers = (_hlRealCache && _hlRealCache.data && _hlRealCache.data.triggers) || [];
var report = DT.poolReport(pool, { triggers: triggers, now: Date.now() });
report.pool = pool;
report.scan = _hlRealCache ? { at: _hlRealCache.at,
scannedAddresses: _hlRealCache.data.scannedAddresses,
coveredCoins: _hlRealCache.data.coveredCoins,
stale: Date.now() - _hlRealCache.at >= HL_REAL_CACHE_MS } : null;
return report;
}).catch(function (e) {
return unavailable(e.message || '聪明钱池报表暂不可用', 'Hyperliquid排行榜',
{ effective: 0, target: clampInt(opts.target, 300, 1, 1000) });
});
}
function getHLRealCached() {
if (!_hlRealCache) return null;
var d = _hlRealCache.data;
return { data: d, at: _hlRealCache.at,
stale: Date.now() - _hlRealCache.at >= HL_REAL_CACHE_MS };
}
function getHLRealLiquidation(opts) {
opts = opts || {};
var DT = dataTruth();
if (!DT) return Promise.resolve(unavailable('数据真实化模块未加载，真实清算未知', 'Hyperliquid',
{ estimateOnly: true, degraded: true }));
if (!opts.force && !opts.rows && !opts.addresses && _hlRealCache &&
Date.now() - _hlRealCache.at < HL_REAL_CACHE_MS) {
return Promise.resolve(_hlRealCache.data);
}
if (_hlRealInflight && !opts.rows && !opts.addresses) return _hlRealInflight;
var scanBatch = clampInt(opts.scanBatch, 72, 1, 300);
var work = (Array.isArray(opts.rows) || Array.isArray(opts.addresses)
? Promise.resolve({ rows: opts.rows || [], ts: opts.updatedAt || Date.now() })
: loadLeaderboard(false)).then(function (cache) {
var pool = Array.isArray(opts.addresses) && opts.addresses.length
? null : poolFromRows(cache.rows, Object.assign({}, opts, { updatedAt: cache.ts }));
var selected = pool ? pool.rows : [];
var addrs, gradesByAddress = {};
if (Array.isArray(opts.addresses) && opts.addresses.length) {
addrs = opts.addresses.map(normalizeAddress).filter(Boolean).slice(0, scanBatch);
} else {
selected.forEach(function (r) { gradesByAddress[r.address] = r.grade; });
/* 分层抽样：跨S/A/B均匀取样（只扫头部S大户全仓清算极远、覆盖失真），
   偏移轮转使连续扫描覆盖全池 */
var batch = [], seenIdx = {};
var start = selected.length ? _hlScanCursor % selected.length : 0;
for (var i = 0; i < Math.min(scanBatch, selected.length); i++) {
var idx = (start + Math.floor(i * selected.length / Math.min(scanBatch, selected.length))) % selected.length;
if (seenIdx[idx]) continue;
seenIdx[idx] = 1; batch.push(selected[idx]);
}
_hlScanCursor = selected.length ? (start + batch.length) % selected.length : 0;
addrs = batch.map(function (r) { return r.address; });
}
if (!addrs.length) throw new Error('聪明钱有效池为空，真实清算无样本（不编造地址）');
return Promise.all([
mapLimit(addrs, 4, function (addr) {
return fetchState(addr).then(function (state) { return { address: addr, state: state }; });
}),
opts.markMap ? Promise.resolve(opts.markMap) : fetchMarkPrices()
]).then(function (res) {
var results = res[0], markMap = res[1] || {};
var positions = [], errors = [], okCount = 0;
results.forEach(function (r, i) {
if (!r.ok) { errors.push({ address: addrs[i],
message: (r.error && r.error.message) || '请求失败' }); return; }
okCount++;
parsePositions(r.value.state, markMap).forEach(function (p) {
positions.push(Object.assign({}, p, { address: r.value.address,
grade: gradesByAddress[r.value.address] || null }));
});
});
if (!okCount) throw new Error('HL真实仓位全部拉取失败（' + errors.length + '个地址）');
var byCoin = {}, coinsSeen = {};
positions.forEach(function (p) { coinsSeen[p.coin] = 1; });
Object.keys(coinsSeen).forEach(function (coin) {
byCoin[coin] = DT.aggregateRealLiquidation(positions, num(markMap[coin]), {
coin: coin, sampledAddresses: addrs.length, okAddresses: okCount,
updatedAt: Date.now() });
});
var covered = Object.keys(byCoin).filter(function (c) { return byCoin[c].available; });
var nearCovered = covered.filter(function (c) { return byCoin[c].nearPositions > 0; });
var triggers = DT.consensusTriggers(positions, { minHolders: 5,
gradesByAddress: gradesByAddress });
var out = {
kind: 'real-hl', label: '真实(HL)', estimateOnly: false,
byCoin: byCoin, positions: positions, triggers: triggers,
coveredCoins: covered.length, coveredCoinList: covered.sort(),
nearCoveredCoins: nearCovered.length,
coinsWithLiqPx: Object.keys(byCoin).filter(function (c) { return byCoin[c].withLiqPx > 0; }).length,
coinsWithPositions: Object.keys(coinsSeen).length,
scannedAddresses: addrs.length, okAddresses: okCount, errors: errors,
poolEffective: pool ? pool.effective : null,
poolTarget: pool ? pool.target : null,
poolSelected: pool ? pool.selected : null,
scanCoveragePct: addrs.length ? okCount / addrs.length : null,
poolScanCoveragePct: pool && pool.selected ? okCount / pool.selected : null,
source: 'Hyperliquid真实仓位（clearinghouseState样本）',
scope: '仅Hyperliquid一所·样本地址真实仓位清算价，非全市场',
updatedAt: Date.now(), stale: false,
note: '真实(HL)覆盖' + covered.length + '个币（30%内近距' + nearCovered.length + '个，样本' + okCount + '/' +
addrs.length + '地址拉取成功，有效池' + (pool ? pool.effective : '未知') +
'个轮转分批扫描）；估算带与真实带分开标注'
};
_hlRealCache = { at: Date.now(), data: out };
return out;
});
}).catch(function (e) {
if (_hlRealCache) {
var stale = Object.assign({}, _hlRealCache.data);
stale.stale = true; stale.degraded = true;
stale.note = 'HL真实仓位刷新失败，显示上次成功数据（缓存降级）：' +
(e.message || '未知错误') + '；覆盖只HL一所样本';
return stale;
}
return unavailable(e.message || 'HL真实清算暂不可用', 'Hyperliquid',
{ estimateOnly: true, degraded: true, coveredCoins: 0,
scope: '仅Hyperliquid一所·样本地址真实仓位清算价，非全市场',
note: '真实(HL)拉取失败，降级估算带（估算非真实爆仓）' });
});
if (!opts.rows && !opts.addresses) {
_hlRealInflight = work.then(function (v) { _hlRealInflight = null; return v; },
function (e) { _hlRealInflight = null; throw e; });
return _hlRealInflight;
}
return work;
}

/* ---------------- 关注列表（不限数量，持久化+导入导出） ---------------- */
function watchlistList() {
var list = readJSON(WATCH_KEY, null);
if (!Array.isArray(list)) {
var v1 = readJSON(WATCH_KEY_V1, []); // v1 迁移
list = Array.isArray(v1)? v1: [];
if (list.length) storage.set(WATCH_KEY, JSON.stringify(list));
}
return list.filter(function (e) { return e && isValidAddress(e.address);})
.map(function (e) {
return {
address: e.address.toLowerCase(),
label: e.label || e.note || '',
note: e.label || e.note || '',
addedAt: num0(e.addedAt)
};
});
}
function saveWatchlist(list) { storage.set(WATCH_KEY, JSON.stringify(list));}
function watchlistAdd(address, label) {
var addr = normalizeAddress(address);
if (!addr) return unavailable('地址格式不正确，应为 0x 开头的 42 位十六进制地址', null);
var list = watchlistList();
for (var i = 0; i < list.length; i++) {
if (list[i].address === addr) {
if (label!= null) { list[i].label = String(label); list[i].note = list[i].label;}
saveWatchlist(list);
return list[i];
}
}
var entry = { address: addr, label: label? String(label): '', note: label? String(label): '', addedAt: Date.now()};
list.push(entry);
saveWatchlist(list);
return entry;
}
function watchlistRemove(address) {
var addr = normalizeAddress(address);
if (!addr) return false;
var list = watchlistList();
var next = list.filter(function (e) { return e.address!== addr;});
if (next.length === list.length) return false;
saveWatchlist(next);
return true;
}
function exportWatchlist() {
return JSON.stringify({
app: 'ChainRadar', type: 'watchlist', version: 2,
exportedAt: new Date().toISOString(), items: watchlistList()
}, null, 2);
}
/**
* importWatchlist(json, opts?) -> {ok,added,updated,total,invalid,error?}
* opts:{mode:'merge'(默认)|'replace'}。接受导出格式或纯数组 [{address,label}]。
*/
function importWatchlist(json, opts) {
opts = opts || {};
var data;
try { data = typeof json === 'string'? JSON.parse(json): json;}
catch (e) { return { ok: false, error: '暂不可用', message: 'JSON 解析失败，请检查导入内容'};}
var items = Array.isArray(data)? data: (data && Array.isArray(data.items)? data.items: null);
if (!items) return { ok: false, error: '暂不可用', message: '导入格式不正确，应为关注列表 JSON'};
/* replace 全无效（或为空）时拒绝导入，不清空原列表 */
var validCount = items.filter(function (it) {
return !!normalizeAddress(it && (it.address || it.addr)); }).length;
if (opts.mode === 'replace' && validCount === 0) {
return { ok: false, error: '暂不可用', added: 0, updated: 0,
invalid: items.length, total: watchlistList().length,
message: '导入内容没有有效地址，已拒绝替换，原关注列表保留不变'};
}
var list = opts.mode === 'replace'? []: watchlistList();
var byAddr = {};
list.forEach(function (e) { byAddr[e.address] = e;});
var added = 0, updated = 0, invalid = 0;
items.forEach(function (it) {
var addr = normalizeAddress(it && (it.address || it.addr));
if (!addr) { invalid++; return;}
var label = it.label || it.note || '';
if (byAddr[addr]) {
if (label && byAddr[addr].label!== label) {
byAddr[addr].label = String(label); byAddr[addr].note = String(label); updated++;
}
} else {
var entry = { address: addr, label: String(label), note: String(label), addedAt: num0(it.addedAt) || Date.now()};
list.push(entry); byAddr[addr] = entry; added++;
}
});
saveWatchlist(list);
return { ok: true, added: added, updated: updated, invalid: invalid, total: list.length, updatedAt: Date.now()};
}

/* ---------------- 关注异动提醒（去噪） ----------------
* 首次/新地址只播种不报警；新成交中金额≥minUsd（默认1万）为提醒，
* 小额只记录在.recorded 不打扰。level: ≥10万 high，否则 normal。
* opts:{minUsd=10000, highUsd=100000, maxPerAddress=50}（提醒数量不限总量，
* 单地址单次上限防刷屏，seen 仍推进）。 */
function checkAlerts(opts) {
opts = opts || {};
var minUsd = num(opts.minUsd)!== null? num(opts.minUsd): 10000;
var highUsd = num(opts.highUsd)!== null? num(opts.highUsd): 100000;
var maxPer = clampInt(opts.maxPerAddress, 50, 1, 500);
var watchlist = watchlistList();
if (!watchlist.length) {
return Promise.resolve(tagArray([], 'Hyperliquid关注地址成交',
{ recorded: [], errors: [], checkedCount: 0, note: '关注列表为空'}));
}
var seenRaw = storage.get(SEEN_KEY);
var seen = readJSON(SEEN_KEY, {});
if (!seen || typeof seen!== 'object' || Array.isArray(seen)) seen = {};
var firstRun =!seenRaw;
return mapLimit(watchlist, 4, function (entry) {
return fetchFills(entry.address, 15000, true).then(function (fills) {
return { entry: entry, fills: fills};
});
}).then(function (results) {
var alerts = [], recorded = [], errors = [];
results.forEach(function (r, i) {
var entry = watchlist[i];
if (!r.ok) {
errors.push({ address: entry.address, message: (r.error && r.error.message) || '请求失败'});
return;
}
var fills = r.value.fills;
var latest = fills.length? fills[0].time: 0;
var lastSeen = num0(seen[entry.address]);
if (firstRun ||!(entry.address in seen)) {
seen[entry.address] = latest || Date.now();
return;
}
var fresh = fills.filter(function (f) { return f.time > lastSeen;})
.sort(function (a, b) { return a.time - b.time;});
var freshAlerts = fresh.filter(function (f) { return f.usd >= minUsd;});
var freshSmall = fresh.filter(function (f) { return f.usd < minUsd;});
if (freshAlerts.length > maxPer) freshAlerts = freshAlerts.slice(freshAlerts.length - maxPer);
freshAlerts.forEach(function (f) {
var who = entry.label? entry.label + '（' + shortAddress(entry.address) + '）': shortAddress(entry.address);
alerts.push({
address: entry.address, label: entry.label || '', note: entry.label || '',
time: f.time, coin: f.coin, side: f.side, kind: f.kind,
actionZh: f.actionZh, dirZh: f.dirZh, sizeUsd: f.usd, price: f.px,
level: f.usd >= highUsd? 'high': 'normal',
textZh: '关注地址 ' + who + ' ' + f.actionZh + '（' + f.dirZh + '）' + f.coin +
' ' + fmtUSD(f.usd) + ' @ $' + f.px,
fill: f
});
});
freshSmall.forEach(function (f) {
recorded.push({
address: entry.address, label: entry.label || '', time: f.time,
coin: f.coin, side: f.side, kind: f.kind, sizeUsd: f.usd, price: f.px,
textZh: shortAddress(entry.address) + ' ' + f.actionZh + '（' + f.dirZh + '）' +
f.coin + ' ' + fmtUSD(f.usd) + '（小额，仅记录）'
});
});
if (latest > lastSeen) seen[entry.address] = latest;
});
storage.set(SEEN_KEY, JSON.stringify(seen));
alerts.sort(function (a, b) { return a.time - b.time;});
recorded.sort(function (a, b) { return a.time - b.time;});
return tagArray(alerts, 'Hyperliquid关注地址成交', {
recorded: recorded, errors: errors, checkedCount: watchlist.length,
minUsd: minUsd,
note: '金额≥' + fmtUSD(minUsd) + ' 才提醒，小额 ' + recorded.length + ' 笔仅记录（去噪）'
});
}).catch(function (e) {
return tagArray([], 'Hyperliquid关注地址成交',
{ error: '暂不可用', message: e.message || '异动检查暂不可用', recorded: [], errors: []});
});
}

/* =====================================================================
* 智能层 Intelligence（规则/统计模型，明示原理，非投资建议）
* ===================================================================== */
function dataAPI() { return global.DataAPI || null;}
function noDataAPI() {
return unavailable('智能层需要 DataAPI（data.js 未加载）', null, { disclaimer: DISCLAIMER});
}
function ema(values, period) {
if (!values.length) return null;
var k = 2 / (period + 1), e = values[0];
for (var i = 1; i < values.length; i++) e = values[i] * k + e * (1 - k);
return e;
}
function rsi(closes, period) {
period = period || 14;
closes = (closes || []).filter(function (c) { return num(c) !== null; });
if (closes.length <= period) return null;
var gains = 0, losses = 0;
for (var i = closes.length - period; i < closes.length; i++) {
var d = closes[i] - closes[i - 1];
if (d > 0) gains += d; else losses -= d;
}
if (losses === 0 && gains === 0) return 50; /* 全平盘 RSI 中性 50，不假超买 100 */
if (losses === 0) return 100;
var rs = (gains / period) / (losses / period);
return 100 - 100 / (1 + rs);
}
function atrPct(klines, period) {
period = period || 14;
if (klines.length <= period) return null;
var trs = [];
for (var i = 1; i < klines.length; i++) {
var h = klines[i].h, l = klines[i].l, pc = klines[i - 1].c;
trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
}
var recent = trs.slice(-period);
var atr = recent.reduce(function (s, x) { return s + x;}, 0) / recent.length;
var price = klines[klines.length - 1].c;
return price? atr / price * 100: null;
}
function swingLevels(klines) {
/* 支撑=现价下方最近的低点（低于现价0.1%以上的最大值），阻力=现价上方最近的
   高点（高于现价0.1%以上的最小值）；旧版取全局最低/最高（最远极值），已改。 */
var valid = (klines || []).filter(function (k) {
return k && typeof k === 'object' && num(k.c) !== null; });
if (!valid.length) return { support: null, resistance: null};
var recent = valid.slice(-100);
var price = num(recent[recent.length - 1].c);
var support = null, resistance = null;
recent.forEach(function (k) {
var l = num(k.l), h = num(k.h);
if (l !== null && l < price * 0.999 && (support === null || l > support)) support = l;
if (h !== null && h > price * 1.001 && (resistance === null || h < resistance)) resistance = h;
});
return { support: support, resistance: resistance};
}

function recordSignal(sig) {
var history = readJSON(SIGNAL_KEY, []);
if (!Array.isArray(history)) history = [];
var last = history[history.length - 1];
if (last && last.symbol === sig.symbol && sig.time - last.time < 15 * 60e3 &&
last.direction === sig.direction) {
return last.id;
}
history.push(sig);
if (history.length > 500) history = history.slice(-500);
storage.set(SIGNAL_KEY, JSON.stringify(history));
return sig.id;
}

/**
* scoreSignal(symbol, opts?) -> {symbol,price,direction:'偏多'|'偏空'|'中性',
* score(-100~100),confidence(0~100),riskLevel:'低'|'中'|'高',reason,
* factors:[{name,score,weight,value,available,note}],coverage,principle,
* disclaimer,source,updatedAt,signalId}
* 因子：聪明钱共识、巨鲸净流(24h)、CVD主动买卖、资金费率极端度(反向)、
* 持仓量变化、价格结构(EMA/RSI)、盘口失衡。波动率决定风险等级与置信度折扣。
*/
function scoreSignal(symbol, opts) {
opts = opts || {};
var api = dataAPI();
if (!api) return Promise.resolve(noDataAPI());
var coin = normalizeCoin(symbol) || 'BTC';
var since24h = Date.now() - 86400e3;
return Promise.all([
attempt(getConsensus(coin, { sample: clampInt(opts.sample, 60, 1, 300)})),
attempt(getWhaleMarkers(coin, 500, { sinceMs: since24h, addressCount: 20})),
attempt(api.getSignalInputs(coin, {})),
attempt(api.getKlines(coin, '1h', 120))
]).then(function (res) {
var cons = res[0].ok? res[0].data: null;
var markers = res[1].ok? res[1].data: null;
var inputs = res[2].ok? res[2].data: null;
var klines = res[3].ok && Array.isArray(res[3].data)? res[3].data: [];
var f = inputs && inputs.fields? inputs.fields: {};
var closes = klines.map(function (k) { return k.c;});
var price = f.price!= null? f.price: (closes.length? closes[closes.length - 1]: null);
var vol = atrPct(klines, 14);
var ema20 = closes.length >= 20? ema(closes.slice(-60), 20): null;
var ema50 = closes.length >= 50? ema(closes, 50): null;
var rsiVal = rsi(closes, 14);
var structureScore = null, structureNote = null;
if (ema20!== null && ema50!== null && price) {
var trendPart = Math.tanh(((ema20 - ema50) / price * 100) / 1.5) * 70;
var rsiPart = rsiVal!== null? Math.max(-30, Math.min(30, (rsiVal - 50) * 0.8)): 0;
structureScore = Math.round(trendPart + rsiPart);
structureNote = 'EMA20' + (ema20 > ema50? '>EMA50（多头排列）': '<EMA50（空头排列）') +
(rsiVal!== null? '，RSI ' + rsiVal.toFixed(0): '');
}
var whaleRatio = null;
if (markers &&!markers.error && (markers.buyUsd + markers.sellUsd) > 0) {
whaleRatio = markers.netUsd / (markers.buyUsd + markers.sellUsd);
}
/* 扣 11% 年化基准：fundingExtreme=-tanh((年化-11)/60)*100，基准附近≈0 */
var fundingExtreme = fundingFactorScore(f.fundingAnnualizedPct);
var oiScore = null;
var oiChange = f.oiChange24hPct!= null? f.oiChange24hPct: f.oiChange1hPct;
if (oiChange!== null && oiChange!== undefined && f.change24hPct!= null) {
// OI 增+价涨=新多进场偏多；OI 增+价跌=新空进场偏空；OI 减=离场，信号弱
oiScore = Math.round(Math.tanh(oiChange / 5) * 60 * (f.change24hPct >= 0? 1: -1) *
(oiChange >= 0? 1: 0.4));
}
function factor(name, score, weight, value, note) {
return {
name: name, score: score === null || score === undefined? null: Math.round(score),
weight: weight, value: value === undefined? null: value,
available: score!== null && score!== undefined, note: note || null
};
}
var factors = [
factor('聪明钱共识', cons &&!cons.error? cons.consensusScore: null, 0.25,
cons &&!cons.error? { longCount: cons.longCount, shortCount: cons.shortCount, netUsd: cons.netUsd, divergenceIndex: cons.divergenceIndex}: null,
cons &&!cons.error? '样本' + cons.sampleSize + '个聪明钱地址，' + cons.netDirectionZh: '暂不可用'),
factor('巨鲸净流24h', whaleRatio!== null? whaleRatio * 100: null, 0.20,
markers &&!markers.error? { buyUsd: markers.buyUsd, sellUsd: markers.sellUsd, netUsd: markers.netUsd, trades: markers.length}: null,
'聪明钱地址池24h方向净额比（截断前全样本，仅开多/开空，平仓/反手不计）'),
factor('CVD主动买卖', f.cvdDeltaRatio6h!= null? Math.tanh(f.cvdDeltaRatio6h / 0.15) * 100: null, 0.15,
f.cvdDeltaRatio6h!= null? { deltaRatio6h: f.cvdDeltaRatio6h, cvdUsd24h: f.cvdUsd24h}: null,
'Binance现货主动买卖聚合'),
factor('资金费率极端度', fundingExtreme, 0.10,
f.fundingAnnualizedPct!= null? { fundingAnnualizedPct: f.fundingAnnualizedPct}: null,
'扣11%年化基准后极高=多头拥挤反向扣分，极低反之，基准附近≈0'),
factor('持仓量变化', oiScore, 0.10,
oiChange!= null? { oiChangePct: oiChange, openInterestUsd: f.openInterestUsd}: null,
'OI与价格同向增仓确认趋势'),
factor('价格结构', structureScore, 0.15,
structureScore!== null? { ema20: ema20, ema50: ema50, rsi: rsiVal, atrPct: vol}: null,
structureNote),
factor('盘口失衡', f.orderBookImbalance!= null? f.orderBookImbalance * 100: null, 0.05,
f.orderBookImbalance!= null? { imbalance: f.orderBookImbalance, spreadPct: f.spreadPct}: null,
'Hyperliquid盘口买卖深度差')
];
var decomposed = scoreFromFactors(factors, { atrPct: vol });
factors = decomposed.factors;
var score = decomposed.score;
var coverage = decomposed.coverage;
var confidence = decomposed.confidence;
var availCount = decomposed.availableCount;
var direction = decomposed.direction;
var riskLevel = (vol!== null && vol > 2.5) ||
(f.fundingAnnualizedPct!= null &&
Math.abs(f.fundingAnnualizedPct - FUNDING_BASELINE_ANNUAL_PCT) > 100)? '高'
: (vol!== null && vol > 1.2) || (cons && cons.divergenceIndex > 60)? '中': '低';
var top = factors.filter(function (x) { return x.available;})
.sort(function (a, b) { return Math.abs(b.contribution || 0) - Math.abs(a.contribution || 0);})
.slice(0, 2);
var reason = score === null
? coin + ' 数据不足/覆盖不足（可用因子' + availCount + '个、覆盖率' +
Math.round(coverage * 100) + '%，需≥' + SCORE_MIN_FACTORS + '个因子且覆盖率≥' +
Math.round(SCORE_MIN_COVERAGE * 100) + '%），信号暂不评分'
: coin + ' ' + direction + '（评分' + score + '）：主要依据' +
top.map(function (x) { return x.name + (x.score >= 0? '偏多': '偏空') + x.score;}).join('、') +
'，波动率' + (vol!== null? vol.toFixed(2) + '%/h': '未知') + '，风险' + riskLevel;
var out = {
symbol: coin, price: price, direction: direction, score: score,
confidence: confidence, riskLevel: riskLevel, reason: reason, lowCoverage: !!decomposed.lowCoverage, availableCount: availCount,
factors: factors, coverage: coverage, drivers: decomposed.drivers, counterDrivers: decomposed.counterDrivers,
agreement: decomposed.agreement, atrPct: vol, rsi: rsiVal,
levels: swingLevels(klines),
principle: '七因子规则加权：聪明钱共识25%+巨鲸净流20%+CVD15%+价格结构15%+资金费率极端度10%+持仓量变化10%+盘口5%；置信度由评分强度、因子一致性与数据覆盖率合成，高波动时打折',
disclaimer: DISCLAIMER,
source: 'Hyperliquid+Binance现货真实数据', updatedAt: Date.now()
};
if (score!== null && price!== null && opts.record!== false) {
out.signalId = recordSignal({
id: coin + '-' + Date.now(), time: Date.now(), symbol: coin,
direction: direction, score: score, confidence: confidence, price: price
});
}
if (score === null) { out.error = '暂不可用'; out.message = decomposed.lowCoverage?
'因子覆盖不足（可用' + availCount + '个/覆盖率' + Math.round(coverage * 100) + '%），暂不评分': '各因子数据均暂不可用';}
return out;
}).catch(function (e) {
return unavailable(e.message || '信号评分暂不可用', null, { symbol: coin, disclaimer: DISCLAIMER});
});
}

/**
* detectAnomalies(symbol, opts?) -> [{type,level:'info'|'warning'|'critical',
* title,detail,value,threshold,time,source}]（数组附.source/.updatedAt）
* 检测：大额异动、持仓突变、资金费率极端、价格-资金背离、盘口极端失衡、
* 聪明钱高分歧、波动率突增、恐慌贪婪极端。
*/
function detectAnomalies(symbol, opts) {
opts = opts || {};
var api = dataAPI();
if (!api) return Promise.resolve(emptyUnavailable(null, '智能层需要 DataAPI（data.js 未加载）'));
var coin = normalizeCoin(symbol) || 'BTC';
return Promise.all([
attempt(api.getSignalInputs(coin, {})),
attempt(api.getLargeTrades(coin, 100000, { limit: 50})),
attempt(api.getKlines(coin, '1h', 72)),
attempt(getConsensus(coin, { sample: 20}))
]).then(function (res) {
var inputs = res[0].ok? res[0].data: null;
var list = detectAnomaliesFromInputs({
symbol: coin,
fields: inputs && inputs.fields? inputs.fields: {},
largeTrades: res[1].ok? res[1].data: [],
klines: res[2].ok && Array.isArray(res[2].data)? res[2].data: [],
consensus: res[3].ok? res[3].data: null,
positionChanges: opts.positionChanges || [],
hasData: !!((inputs && inputs.fields && Object.keys(inputs.fields).length) ||
(res[1].ok && res[1].data && res[1].data.length) ||
(res[2].ok && Array.isArray(res[2].data) && res[2].data.length) ||
(res[3].ok && res[3].data && !res[3].data.error))
});
return tagArray(list, '真实数据规则检测', {
symbol: coin, disclaimer: DISCLAIMER,
status: list.status, hasData: list.hasData,
note: list.length? undefined: list.status === 'no_data'?
'无数据：行情/大单/K线/共识均未返回，无法判断有无异动（不是无异动）':
'有数据但未检测到超过阈值的异动（阈值见各规则）'
});
}).catch(function (e) { return emptyUnavailable(null, e.message || '异动检测暂不可用');});
}

/**
* marketRegime(symbol?) -> {symbol,regime,regimeZh,tags,price,change24hPct,
* atrPct,trendStrength,rsi,fearGreed,watchPoints:[],principle,disclaimer,
* source,updatedAt}
* 判定：趋势（EMA排列+斜率）/震荡/高波动/极端恐惧/极端贪婪，可多标签。
*/
function marketRegime(symbol) {
var api = dataAPI();
if (!api) return Promise.resolve(noDataAPI());
var coin = normalizeCoin(symbol) || 'BTC';
return Promise.all([
attempt(api.getKlines(coin, '4h', 120)),
attempt(api.getTickers()),
attempt(api.getFearGreed(1))
]).then(function (res) {
var tickers = res[1].ok && Array.isArray(res[1].data)? res[1].data: [];
return marketRegimeFromData({
symbol: coin,
klines: res[0].ok && Array.isArray(res[0].data)? res[0].data: [],
ticker: tickers.filter(function (t) { return t.symbol === coin;})[0] || null,
fearGreed: res[2].ok? res[2].data: null
});
}).catch(function (e) { return unavailable(e.message || '市场状态暂不可用', null, { symbol: coin, disclaimer: DISCLAIMER});});
}

/**
* briefing(opts?) -> {title,generatedAt,text,sections:{what,who,risk,levels},
* items:[{symbol,signal,regime}],source,disclaimer,updatedAt}
* 中文盘面简报：发生了什么/谁在动/风险在哪/盯什么价位，基于真实数据生成。
* opts:{symbols=['BTC','ETH','SOL']}
*/
function briefing(opts) {
opts = opts || {};
var api = dataAPI();
if (!api) return Promise.resolve(noDataAPI());
var symbols = (opts.symbols && opts.symbols.length? opts.symbols: ['BTC', 'ETH', 'SOL'])
.map(normalizeCoin).filter(Boolean).slice(0, 5);
return Promise.all([
attempt(api.getTickers()),
attempt(api.getFearGreed(1)),
mapLimit(symbols, 2, function (sym) {
return Promise.all([
attempt(scoreSignal(sym, { sample: 15})),
attempt(detectAnomalies(sym))
]).then(function (r) {
return { symbol: sym, signal: r[0].ok? r[0].data: null, anomalies: r[1].ok? r[1].data: []};
});
})
]).then(function (res) {
return briefingFromData({
symbols: symbols,
tickers: res[0].ok && Array.isArray(res[0].data)? res[0].data: [],
fearGreed: res[1].ok? res[1].data: null,
items: res[2].filter(function (r) { return r.ok;}).map(function (r) { return r.value;}),
events: opts.events || defaultStream.getEvents({ limit: 50 })
});
}).catch(function (e) { return unavailable(e.message || '简报暂不可用', null, { disclaimer: DISCLAIMER});});
}

/* ---------------- 信号复盘 ----------------
* 历史信号存本机（scoreSignal 自动记录，15分钟同币同向去重）。
* reviewSignals 按 horizon 回看价格判定命中，字段可对接 CopyTrade.backtest。 */
function exportSignalHistory() {
var history = readJSON(SIGNAL_KEY, []);
return JSON.stringify({
app: 'ChainRadar', type: 'signalHistory', version: 2,
exportedAt: new Date().toISOString(), items: Array.isArray(history)? history: []
}, null, 2);
}
function reviewSignals(opts) {
opts = opts || {};
var api = dataAPI();
if (!api) return Promise.resolve(noDataAPI());
var horizonHours = Math.max(0.25, num(opts.horizonHours) || 4);
var history = readJSON(SIGNAL_KEY, []);
if (!Array.isArray(history) ||!history.length) {
return Promise.resolve({
total: 0, matured: 0, pending: 0, hits: 0, hitRate: null,
avgReturnPct: null, byDirection: {}, samples: [],
note: '本机暂无历史信号记录（scoreSignal 调用后自动记录），复盘统计暂不可用',
disclaimer: DISCLAIMER, source: '本机信号记录+Hyperliquid K线', updatedAt: Date.now()
});
}
var bySymbol = {};
history.forEach(function (s) {
(bySymbol[s.symbol] = bySymbol[s.symbol] || []).push(s);
});
var symbols = Object.keys(bySymbol);
return mapLimit(symbols, 3, function (sym) {
var oldest = Math.min.apply(null, bySymbol[sym].map(function (s) { return s.time;}));
var hours = Math.ceil((Date.now() - oldest) / 3600e3) + 2;
var interval = hours <= 500? '1h': '4h';
var limit = Math.min(5000, Math.ceil(hours / (interval === '1h'? 1: 4)) + 2);
return api.getKlines(sym, interval, Math.max(10, limit)).then(function (klines) {
return { symbol: sym, klines: Array.isArray(klines)? klines: []};
});
}).then(function (results) {
var klineBySym = {};
results.forEach(function (r) { if (r.ok) klineBySym[r.value.symbol] = r.value.klines;});
return reviewFromHistory(history, klineBySym, { horizonHours: horizonHours });
}).catch(function (e) { return unavailable(e.message || '信号复盘暂不可用', null, { disclaimer: DISCLAIMER});});
}

/* ---------------- 中文自然语言查询 ---------------- */
var KNOWN_SYMBOLS = ['BTC', 'ETH', 'SOL', 'HYPE', 'DOGE', 'XRP', 'BNB', 'SUI', 'PEPE',
'WIF', 'ARB', 'OP', 'INJ', 'LINK', 'AVAX', 'NEAR', 'APT', 'TON', 'ADA', 'LTC', 'BCH',
'DOT', 'UNI', 'ATOM', 'FIL', 'ENA', 'TAO', 'BONK', 'SHIB', 'FLOKI', 'TRX', 'ETC'];
var SYMBOL_ZH = { '比特币': 'BTC', '以太坊': 'ETH', '狗狗币': 'DOGE', '索拉纳': 'SOL', '瑞波': 'XRP'};
/* v3.59 别名表（中英全称）：长别名优先防「比特币现金」被「比特币」截胡、
   「以太坊经典」被「以太坊」截胡；英文全称防 bitcoin 被当代码 BITCOIN。 */
var SYMBOL_ALIASES = [
['比特币现金', 'BCH'], ['以太坊经典', 'ETC'], ['比特币', 'BTC'], ['以太坊', 'ETH'],
['狗狗币', 'DOGE'], ['索拉纳', 'SOL'], ['瑞波币', 'XRP'], ['瑞波', 'XRP'],
['币安币', 'BNB'], ['莱特币', 'LTC'], ['柴犬币', 'SHIB'], ['艾达币', 'ADA'],
['波卡', 'DOT'], ['波场', 'TRX'], ['雪崩', 'AVAX'], ['链克', 'LINK'],
['电报币', 'TON'], ['佩佩', 'PEPE'],
['bitcoin cash', 'BCH'], ['bitcoincash', 'BCH'], ['ethereum classic', 'ETC'],
['bitcoin', 'BTC'], ['ethereum', 'ETH'], ['dogecoin', 'DOGE'], ['solana', 'SOL'],
['ripple', 'XRP'], ['binance coin', 'BNB'], ['binance', 'BNB'], ['litecoin', 'LTC'],
['cardano', 'ADA'], ['polkadot', 'DOT'], ['avalanche', 'AVAX'], ['chainlink', 'LINK'],
['uniswap', 'UNI'], ['cosmos', 'ATOM'], ['arbitrum', 'ARB'], ['optimism', 'OP'],
['tron', 'TRX'], ['telegram', 'TON'], ['hyperliquid', 'HYPE'],
['shiba inu', 'SHIB'], ['shibainu', 'SHIB'], ['dogwifhat', 'WIF'],
['near protocol', 'NEAR']
];
function parseSymbol(text, context) {
var t = String(text || '');
var lower = t.toLowerCase(), upper = t.toUpperCase();
/* 位置优先：多币取出现最早者（不按表顺序）；同位置长别名/长代码优先 */
var best = null;
function consider(index, len, symbol) {
if (index < 0) return;
if (!best || index < best.index || (index === best.index && len > best.len))
best = { index: index, len: len, symbol: symbol };
}
SYMBOL_ALIASES.forEach(function (pair) {
var alias = pair[0], from = 0, idx;
while ((idx = lower.indexOf(alias, from)) !== -1) {
var before = idx > 0 ? lower[idx - 1] : '', after = lower[idx + alias.length] || '';
var isAscii = /^[\x00-\x7f]+$/.test(alias);
if (!isAscii || (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after))) {
consider(idx, alias.length, pair[1]); break;
}
from = idx + 1;
}
});
KNOWN_SYMBOLS.forEach(function (sym) {
var re = new RegExp('(^|[^A-Z])(' + sym + ')(?:USDT|USDC|PERP)?([^A-Z]|$)');
var m = re.exec(upper);
if (!m) return;
var start = m.index + m[1].length;
/* 保留数字前缀：1000PEPE 不剥成 PEPE（千倍币报价口径不同） */
var digitPrefix = (upper.slice(0, start).match(/(\d+)$/) || [])[1] || '';
consider(start - digitPrefix.length, digitPrefix.length + sym.length, digitPrefix + sym);
});
if (best) return best.symbol;
var gm = upper.match(/\b(\d*[A-Z]{2,15})\b/);
if (gm) {
var code = gm[1].replace(/(USDT|USDC|PERP)$/, '');
if (code.length >= 2 && ['AI', 'API', 'OK'].indexOf(code) === -1) return code;
}
return (context && context.symbol)? normalizeCoin(context.symbol): 'BTC';
}
function parseInterval(text) {
var t = String(text || '');
var map = [
[/15\s*分钟|15m/i, '15m'], [/30\s*分钟|30m/i, '30m'], [/12\s*小时|12h/i, '12h'],
[/1\s*分钟|1m/i, '1m'], [/3\s*分钟|3m/i, '3m'], [/5\s*分钟|5m/i, '5m'],
[/1\s*小时|1h/i, '1h'], [/2\s*小时|2h/i, '2h'], [/4\s*小时|4h/i, '4h'],
[/8\s*小时|8h/i, '8h'],
[/日线|1\s*天|1d/i, '1d'], [/周线|1w/i, '1w'], [/月线|1M/, '1M']
];
for (var i = 0; i < map.length; i++) if (map[i][0].test(t)) return map[i][1];
return null;
}

/**
* answerQuery(text, context?) -> {reply,basis:[],symbol,intent,source,updatedAt,disclaimer}
* 解析币种+意图（巨鲸买卖/共识/信号/异动/费率/基差/CVD/资金流/持仓量/强平/
* 恐慌贪婪/简报/行情状态/价格/排行榜/复盘），用真实数据回答；答不了明说。
*/
function answerQuery(text, context) {
var api = dataAPI();
var q = String(text || '').trim();
if (!q) {
return Promise.resolve({
reply: '请告诉我想查什么，例如：“BTC 现在巨鲸在买还是卖”“ETH 聪明钱共识如何”“现在市场什么状态”“给我一份盘面简报”。',
basis: [], intent: 'help', source: '内置规则引擎', updatedAt: Date.now(), disclaimer: DISCLAIMER
});
}
var coin = parseSymbol(q, context);
function done(reply, basis, intent) {
return { reply: reply, basis: basis || [], symbol: coin, intent: intent, source: '真实数据（Hyperliquid/Binance现货）', updatedAt: Date.now(), disclaimer: DISCLAIMER};
}
if (!api) return Promise.resolve(done('数据层未加载（data.js），暂时答不了。', [], 'error'));

if (/简报|盘面|总结|汇报/.test(q)) {
return briefing({ symbols: [coin, 'ETH', 'SOL'].filter(function (v, i, a) { return a.indexOf(v) === i;})})
.then(function (b) {
if (b.error) return done('简报暂不可用：' + b.message, [], 'briefing');
return done(b.text, [{ name: '简报数据', value: b.sections}], 'briefing');
});
}
if (/复盘|命中率|信号准不准|历史信号/.test(q)) {
return reviewSignals({}).then(function (r) {
if (r.error) return done('信号复盘暂不可用：' + r.message, [], 'review');
if (!r.matured) return done('本机已记录 ' + r.total + ' 个信号，其中已到期可复盘 ' + r.matured +
' 个，暂无足够样本算命中率。信号会在每次评分时自动记录，过几小时再来复盘。', [r], 'review');
return done('历史信号复盘（' + r.horizonHours + '小时周期）：已到期 ' + r.matured + ' 个，命中 ' +
r.hits + ' 个，命中率 ' + (r.hitRate * 100).toFixed(0) + '%，平均方向收益 ' +
fmtPctPoints(r.avgReturnPct) + '。样本少时仅供参考。', [r], 'review');
});
}
if (/巨鲸|大户|大单/.test(q) && /买|卖|流入|流出|动向|在干/.test(q)) {
return getWhaleMarkers(coin, 500, { sinceMs: Date.now() - 86400e3, addressCount: 20})
.then(function (m) {
if (m.error) return done(coin + ' 巨鲸动向暂不可用：' + m.message, [], 'whale_flow');
var net = m.netUsd;
return done(coin + ' 过去24h聪明钱/巨鲸样本（' + m.addressCount + '个地址、方向流' +
(m.directionalCount !== undefined? m.directionalCount: m.length) +
'笔开仓成交）开多 ' + fmtUSD(m.buyUsd) + '、开空 ' + fmtUSD(m.sellUsd) + '，净' +
(net >= 0? '买入 ': '卖出 ') + fmtUSD(Math.abs(net)) + '，整体' +
(Math.abs(net) < (m.buyUsd + m.sellUsd) * 0.1? '开多开空接近平衡': net > 0? '偏开多': '偏开空') +
'（平仓/反手不计入方向净流，净流按截断前全样本算）。',
[{ name: '巨鲸净流24h', buyUsd: m.buyUsd, sellUsd: m.sellUsd, netUsd: net,
buySellRatio: m.buySellRatio, trades: m.directionalCount }], 'whale_flow');
});
}
if (/共识|多空|聪明钱.*(看|持仓|方向)|持仓.*聪明/.test(q)) {
return getConsensus(coin, { sample: 30}).then(function (c) {
if (c.error) return done(coin + ' 聪明钱共识暂不可用：' + c.message, [], 'consensus');
return done(coin + ' 聪明钱样本 ' + c.sampleSize + ' 个地址：' + c.longCount + ' 个做多（' +
fmtUSD(c.longUsd) + '）、' + c.shortCount + ' 个做空（' + fmtUSD(c.shortUsd) + '）、' +
c.flatCount + ' 个空仓；净仓位 ' + fmtUSD(c.netUsd) + '，共识分 ' + c.consensusScore +
'（' + c.netDirectionZh + '），分歧指数 ' + c.divergenceIndex + '。',
[{ name: '聪明钱共识', value: c}], 'consensus');
});
}
if (/信号|该买|该卖|做多还是做空|方向|评分/.test(q)) {
return scoreSignal(coin, {}).then(function (s) {
if (s.error) return done(coin + ' 信号暂不可用：' + s.message, [], 'signal');
return done(s.reason + '。置信度 ' + s.confidence + '/100。' + s.disclaimer,
[{ name: '信号因子', value: s.factors}], 'signal');
});
}
if (/异动|异常|警报|风险/.test(q)) {
return detectAnomalies(coin).then(function (list) {
if (list.error) return done(coin + ' 异动检测暂不可用：' + list.message, [], 'anomalies');
if (!list.length) return done(list.status === 'no_data'?
coin + ' 异动检测暂无数据（行情/大单/K线未返回），无法判断有无异动，不是无异动。':
coin + ' 目前有数据但未检测到超过阈值的异动（大额/持仓突变/费率极端/背离/波动突增均正常）。',
[{ name: '异动状态', status: list.status || 'no_anomaly' }], 'anomalies');
return done(coin + ' 检测到 ' + list.length + ' 项异动：\n' + list.map(function (a) {
return '· [' + a.level + '] ' + a.title + '——' + a.detail;
}).join('\n'), [{ name: '异动列表', value: list}], 'anomalies');
});
}
if (/资金费率|费率/.test(q)) {
return api.getBasis(coin).then(function (b) {
if (b.fundingAnnualizedPct == null) return done(coin + ' 资金费率暂不可用。', [], 'funding');
return done(coin + ' Hyperliquid 资金费率每小时 ' + fmtPctPoints(b.fundingPctHourly, 4) +
'（8h约 ' + fmtPctPoints(b.fundingPct8h, 3) + '，年化约 ' + fmtPctPoints(b.fundingAnnualizedPct, 1) + '）' +
(Math.abs(b.fundingAnnualizedPct - FUNDING_BASELINE_ANNUAL_PCT) > 50? '，偏离11%年化基准处于极端区，注意拥挤风险。': '，在11%年化基准附近正常区。'),
[{ name: '资金费率', value: b}], 'funding');
});
}
if (/基差|价差|溢价/.test(q)) {
return api.getBasis(coin).then(function (b) {
if (b.basisPct == null) return done(coin + ' 基差暂不可用：' + (b.message || '现货或合约数据缺失'), [b], 'basis');
return done(coin + ' 合约标记价 $' + b.perpMarkPx + '，Binance现货 $' +
(b.spotPrice? b.spotPrice.toFixed(2): '--') + '，基差 ' + fmtUSD(b.basisUsd) +
'（' + fmtPctPoints(b.basisPct, 3) + '）。', [{ name: '基差', value: b}], 'basis');
});
}
if (/cvd|主动买卖|资金流|净流入|净流出/i.test(q)) {
return getFundFlowSeries(coin, {}).then(function (fl) {
if (fl.error || !fl.summary) return done(coin + ' 资金流暂不可用：' + (fl.message || ''), [fl], 'fund_flow');
var w = fl.summary.windowNet;
return done(coin + ' 资金流（' + fl.source + '）：24h净' + ((w['24h'] || 0) >= 0? '流入 ': '流出 ') +
fmtUSD(Math.abs(w['24h'] || 0)) + '，6h净额 ' + fmtUSD(w['6h']) + '，1h净额 ' + fmtUSD(w['1h']) +
'，大单净额 ' + fmtUSD(fl.summary.largeNetUsd) + '，方向' + fl.summary.directionZh + '。',
[{ name: '资金流序列', value: fl.summary}], 'fund_flow');
});
}
if (/持仓量|oi\b/i.test(q)) {
return api.getOpenInterestHistory(coin, {}).then(function (oi) {
var cur = oi.current? fmtUSD(oi.current.openInterestUsd): '暂不可用';
return done(coin + ' 当前持仓量 ' + cur +
(oi.change1hPct!= null? '，1h变化 ' + fmtPctPoints(oi.change1hPct): '') +
(oi.change24hPct!= null? '，24h变化 ' + fmtPctPoints(oi.change24hPct): '') +
'。序列来源：' + oi.source + (oi.error? '（' + oi.message + '）': ''), [oi], 'open_interest');
});
}
if (/强平|爆仓|清算/.test(q)) {
return getLiquidationHeatmap(coin, {}).then(function (h) {
if (h.error) return done(coin + ' 清算热力暂不可用：' + h.message, [h], 'liquidation');
var parts = [coin + ' 清算热力（估算，基于聪明钱样本持仓强平价）：现价 $' + h.markPx];
if (h.nearestLongLiq) parts.push('最近多头强平约 $' + h.nearestLongLiq.price +
'（' + fmtPctPoints(h.nearestLongLiq.distancePct, 1) + '，仓位 ' + fmtUSD(h.nearestLongLiq.positionValue) + '）');
if (h.nearestShortLiq) parts.push('最近空头强平约 $' + h.nearestShortLiq.price +
'（' + fmtPctPoints(h.nearestShortLiq.distancePct, 1) + '，仓位 ' + fmtUSD(h.nearestShortLiq.positionValue) + '）');
if (!h.nearestLongLiq &&!h.nearestShortLiq) parts.push('样本持仓暂无强平价（全仓/低杠杆为主）');
return done(parts.join('；') + '。' + h.coverageNote, [{ name: '清算热力(估算)', value: h.buckets}], 'liquidation');
});
}
if (/恐慌|贪婪|情绪/.test(q)) {
return api.getFearGreed(7).then(function (g) {
if (g.error) return done('恐慌贪婪指数暂不可用：' + g.message, [], 'fear_greed');
return done('恐慌贪婪指数 ' + g.value + '（' + g.labelZh + '），近7天：' +
g.history.map(function (h) { return h.value;}).join(' → ') + '。',
[{ name: '恐慌贪婪', value: g}], 'fear_greed');
});
}
if (/状态|趋势|震荡|行情怎么样|市场/.test(q)) {
return marketRegime(coin).then(function (r) {
if (r.error) return done(coin + ' 市场状态暂不可用：' + r.message, [], 'regime');
return done(coin + ' 当前状态：' + r.regimeZh + '（标签：' + r.tags.join('、') +
'），价格 $' + r.price + '，24h ' + fmtPctPoints(r.change24hPct) +
'，ATR波动 ' + (r.atrPct!== null? r.atrPct.toFixed(2) + '%': '--') +
'。观察重点：' + r.watchPoints.join('；'), [{ name: '市场状态', value: r}], 'regime');
});
}
if (/排行榜|聪明钱.*(谁|地址|排名)|大户.*谁/.test(q)) {
return getLeaderboard({ limit: 5, sortBy: 'pnl', period: 'month', smartOnly: true}).then(function (rows) {
if (rows.error) return done('排行榜暂不可用：' + rows.message, [], 'leaderboard');
return done('聪明钱月盈亏前5：\n' + rows.map(function (r) {
return r.rank + '. ' + shortAddress(r.address) + ' 账户 ' + fmtUSD(r.accountValue) +
' 月盈亏 ' + fmtUSD(r.pnlMonth) + '（ROI ' + fmtPctPoints(r.roiMonth * 100, 1) + '）';
}).join('\n'), [{ name: '排行榜', value: rows}], 'leaderboard');
});
}
if (/价格|多少钱|涨跌|行情/.test(q)) {
return api.getTickers().then(function (rows) {
var t = (rows || []).filter(function (x) { return x.symbol === coin;})[0];
if (!t) return done('Hyperliquid 无 ' + coin + ' 合约行情，暂不可用（可换主流币试试）。', [], 'price');
return done(coin + ' 现价 $' + t.price + '，24h ' + fmtPctPoints(t.change24hPct) +
'，24h成交额 ' + fmtUSD(t.volume24hUsd) + '，持仓量 ' + fmtUSD(t.openInterestUsd) +
'，资金费率年化约 ' + fmtPctPoints(t.fundingAnnualizedPct, 1) + '。',
[{ name: '行情', value: t}], 'price');
});
}
var addrInQuery = q.match(/0x[0-9a-fA-F]{40}/);
if (addrInQuery && /画像|持仓|胜率|是谁|分析|查/.test(q)) {
return getAddressProfile(addrInQuery[0]).then(function (pr) {
if (pr.error) return done('地址画像暂不可用：' + pr.message, [], 'profile');
var m = pr.model;
return done(shortAddress(pr.address) + ' 画像：账户 ' + fmtUSD(pr.accountValue) + '，标签 ' +
m.labels.join('、') + '，敞口' + m.exposure.netDirectionZh + '（多 ' + fmtUSD(m.exposure.longUsd) +
' / 空 ' + fmtUSD(m.exposure.shortUsd) + '，' + m.exposure.positionCount + ' 个持仓），胜率 ' +
(m.winRate !== null? (m.winRate * 100).toFixed(0) + '%': '暂不可用') +
(m.riskFlags.length? '。风险：' + m.riskFlags.join('；'): '。'),
[{ name: '地址画像', value: m}], 'profile');
});
}
if (/异动流|谁在(开|平|加|减)仓|大户动向|最近.*异动/.test(q)) {
return pollMovementStream({ coin: coin }).then(function (r) {
if (r.error) return done('异动流暂不可用：' + r.message, [], 'movement_stream');
if (!r.alerts.length) return done(coin + ' 异动流已检查关注+头部共 ' + r.sampleSize +
' 个地址，本轮无新的警告级开/平/加/减仓事件' + (r.seeded? '（首次检查只播种不报警）': '') + '。',
[{ name: '异动流', value: r.streamStats}], 'movement_stream');
return done('最新大户异动：\n' + r.alerts.slice(0, 8).map(function (e) {
return '· [' + e.level + '] ' + e.textZh;
}).join('\n'), [{ name: '异动事件', value: r.alerts}], 'movement_stream');
});
}
if (/我的关注|关注列表/.test(q)) {
var wl = watchlistList();
return Promise.resolve(done(wl.length? '你关注了 ' + wl.length + ' 个地址：\n' + wl.map(function (e) {
return '· ' + shortAddress(e.address) + (e.label? '（' + e.label + '）': '');
}).join('\n') : '关注列表为空，可以说“关注 0x…”添加。', [{ name: '关注列表', value: wl}], 'watchlist'));
}
return Promise.resolve(done(
'这个问题我暂时答不了（内置规则引擎只解析行情/巨鲸/共识/信号/异动/费率/基差/资金流/持仓量/强平/情绪/简报/复盘类问题）。' +
'可以试试：“BTC 现在巨鲸在买还是卖”“ETH 聪明钱共识如何”“SOL 有什么异动”“给我一份盘面简报”。',
[], 'unknown'));
}

/* ---------------- Amani agent ----------------
* chat(text, context{ symbol, interval}) -> {reply,basis,updatedAt,mode,
* action?:{type,params},disclaimer}
* 指令解析：关注地址/切换币种/切换周期/设置提醒/简报/解释信号/复盘跟单；
* action 由 UI 执行并回执，本层不直接改 UI 状态（关注指令同样交 UI 执行）。
* 外部 AI：用户配置 OpenAI 兼容接口后，chat 附真实数据上下文调用，
* 失败回退规则引擎并标注 mode；未配置标注内置规则引擎，不冒充云端大模型。
* 密钥只存本机、只发往用户配置的地址、日志不打印。 */
function getAiConfig() {
var cfg = readJSON(AI_KEY, null);
if (!cfg ||!cfg.apiUrl) return { configured: false, apiUrl: null, model: null, hasApiKey: false};
return {
configured: true, apiUrl: cfg.apiUrl, model: cfg.model || null,
hasApiKey:!!cfg.apiKey,
apiKeyMasked: cfg.apiKey? cfg.apiKey.slice(0, 3) + '***' + cfg.apiKey.slice(-2): null,
note: '密钥仅存本机，只发送到你配置的地址'
};
}
function setAiConfig(cfg) {
if (!cfg || (!cfg.apiUrl &&!cfg.apiKey &&!cfg.model)) {
storage.remove(AI_KEY);
return { ok: true, configured: false, message: '已清除外部 AI 配置，恢复内置规则引擎'};
}
var prev = readJSON(AI_KEY, {}) || {};
var next = {
apiUrl: cfg.apiUrl!= null? String(cfg.apiUrl).replace(/\/+$/, ''): prev.apiUrl,
apiKey: cfg.apiKey!= null? String(cfg.apiKey): prev.apiKey,
model: cfg.model!= null? String(cfg.model): prev.model
};
if (!next.apiUrl ||!/^https?:\/\//.test(next.apiUrl)) {
return { ok: false, error: '暂不可用', message: 'apiUrl 需为 http(s) 地址（OpenAI 兼容接口，如 https://api.openai.com/v1）'};
}
storage.set(AI_KEY, JSON.stringify(next));
return { ok: true, configured: true, apiUrl: next.apiUrl, model: next.model, hasApiKey:!!next.apiKey};
}

function parseCommand(text, context) {
var q = String(text || '');
var coin = parseSymbol(q, context);
var addrMatch = q.match(/0x[0-9a-fA-F]{40}/);
if (/(取消关注|取关|移除关注)/.test(q) && addrMatch) {
return {
action: { type: 'unwatch', params: { address: addrMatch[0].toLowerCase()}},
reply: '已生成取消关注指令：' + shortAddress(addrMatch[0]) + '，界面执行后回执。'
};
}
if (/关注|盯住|跟踪/.test(q) && addrMatch) {
var labelMatch = q.match(/(?:备注|叫|命名为?)\s*([^\s，。]+)/);
return {
action: { type: 'watch', params: { address: addrMatch[0].toLowerCase(), label: labelMatch? labelMatch[1]: ''}},
reply: '好的，已生成关注指令：' + shortAddress(addrMatch[0]) +
(labelMatch? '（备注：' + labelMatch[1] + '）': '') + '，界面执行后会回执。'
};
}
if (/提醒|警报|通知我/.test(q)) {
var priceMatch = q.match(/(\d+(?:\.\d+)?)\s*(万|k|K)?/);
var cond = /跌破|低于|下破/.test(q)? 'below': /涨破|高于|上破|突破/.test(q)? 'above': null;
if (cond && priceMatch) {
var price = parseFloat(priceMatch[1]) * (priceMatch[2] === '万'? 10000: priceMatch[2]? 1000: 1);
return {
action: { type: 'alert', params: { symbol: coin, condition: cond, price: price}},
reply: '已生成价格提醒指令：' + coin + ' ' + (cond === 'below'? '跌破': '涨破') + ' $' + price + ' 时提醒，界面执行后回执。'
};
}
return { reply: '提醒指令没解析完整，示例：“提醒我 BTC 跌破 90000”或“ETH 涨破 4000 提醒我”。'};
}
var interval = parseInterval(q);
if (interval && /周期|切换|换成|看|图/.test(q)) {
return {
action: { type: 'switchInterval', params: { interval: interval}},
reply: '已生成切换周期指令：' + interval + '，界面执行后回执。'
};
}
var explicitCoin = parseSymbol(q, null) && (KNOWN_SYMBOLS.some(function (sym) {
return new RegExp('(^|[^A-Z])' + sym + '([^A-Z]|$)').test(q.toUpperCase());
}) || Object.keys(SYMBOL_ZH).some(function (zh) { return q.indexOf(zh)!== -1;}));
if (/切换|换到|看一下|打开/.test(q) && explicitCoin && coin &&
coin!== (context && normalizeCoin(context.symbol)) &&!/排行榜|画像|关注/.test(q)) {
return {
action: { type: 'switchSymbol', params: { symbol: coin}},
reply: '已生成切换币种指令：' + coin + '，界面执行后回执。'
};
}
if (/解释信号|信号.*(为什么|依据|原理)/.test(q)) {
return { action: { type: 'explainSignal', params: { symbol: coin}}, explain: true};
}
if (/复盘跟单|跟单.*复盘|copy/i.test(q)) {
return {
action: { type: 'reviewCopy', params: { symbol: coin}},
reply: '已生成跟单复盘指令，界面将打开跟单复盘（CopyTrade.backtest）；我也可以先口头汇报信号命中率，问我“信号命中率”即可。'
};
}
if (/(取消关注|取关|移除关注)/.test(q) && addrMatch) {
return {
action: { type: 'unwatch', params: { address: addrMatch[0].toLowerCase()}},
reply: '已生成取消关注指令：' + shortAddress(addrMatch[0]) + '，界面执行后回执。'
};
}
if (/我的关注|关注列表/.test(q)) {
return { action: { type: 'showWatchlist', params: {}}, reply: '已生成查看关注列表指令，界面执行后回执。'};
}
if (/(开始|开启).*(监控|异动流)|监控异动/.test(q)) {
return { action: { type: 'startMovementStream', params: { symbol: coin}},
reply: '已生成开启异动监控指令（关注+头部地址开/平/加/减仓，去噪分级提醒），界面执行后回执。'};
}
if (/(停止|关闭).*(监控|异动流)/.test(q)) {
return { action: { type: 'stopMovementStream', params: {}},
reply: '已生成停止异动监控指令，界面执行后回执。'};
}
if (/排行榜|聪明钱榜|巨鲸榜/.test(q)) {
var sortByCmd = /胜率/.test(q)? 'winRate': /巨鲸|规模|账户/.test(q)? 'accountValue'
: /roi|收益率/i.test(q)? 'roi': /复合|综合/.test(q)? 'composite': 'pnl';
return { action: { type: 'showLeaderboard', params: { sortBy: sortByCmd, smartOnly: /聪明钱/.test(q)}},
reply: '已生成打开排行榜指令（按' + sortByCmd + '排序），界面执行后回执。'};
}
if (addrMatch && /画像|分析这个地址|查这个地址/.test(q)) {
return { action: { type: 'showProfile', params: { address: addrMatch[0].toLowerCase()}},
reply: '已生成打开地址画像指令：' + shortAddress(addrMatch[0]) + '，界面执行后回执。'};
}
if (/简报/.test(q)) {
return { action: { type: 'briefing', params: { symbol: coin}}, briefing: true};
}
return null;
}

function callExternalAi(cfg, text, contextSummary) {
var url = cfg.apiUrl.replace(/\/+$/, '') + '/chat/completions';
var headers = { 'Content-Type': 'application/json'};
if (cfg.apiKey) headers.Authorization = 'Bearer ' + cfg.apiKey;
return fetchWithTimeout(url, {
method: 'POST', headers: headers,
body: JSON.stringify({
model: cfg.model || 'gpt-4o-mini',
messages: [
{
role: 'system',
content: '你是链上雷达 Amani 智能体。用中文简洁回答，只能依据下面提供的真实数据上下文，' +
'数据没有的就明说暂不可用，绝不编造数字；涉及信号时注明非投资建议。'
},
{ role: 'user', content: '真实数据上下文：\n' + contextSummary + '\n\n用户问题：' + text}
],
temperature: 0.3
})
}, 30000).then(function (res) {
if (!res.ok) throw new Error('外部 AI 返回错误 HTTP ' + res.status);
return res.json();
}).then(function (data) {
var content = data && data.choices && data.choices[0] && data.choices[0].message &&
data.choices[0].message.content;
if (!content) throw new Error('外部 AI 响应格式异常');
return String(content);
});
}

function agentChat(text, context) {
context = context || {};
var q = String(text || '').trim();
if (!q) {
return Promise.resolve({
reply: '我在。可以问我行情、巨鲸动向、聪明钱共识、异动、简报，或下指令如“切换到 ETH”“提醒我 BTC 跌破 90000”“关注 0x…”。',
basis: [], mode: 'rule-engine', updatedAt: Date.now(), disclaimer: DISCLAIMER
});
}
var cmd = parseCommand(q, context);
var rulePromise;
if (cmd && cmd.explain) {
rulePromise = scoreSignal(cmd.action.params.symbol, {}).then(function (s) {
var reply = s.error? '信号暂不可用：' + s.message
: s.reason + '\n因子明细：' + s.factors.map(function (f) {
return f.name + ' ' + (f.available? f.score + '分（权重' + Math.round(f.weight * 100) + '%）': '暂不可用');
}).join('；') + '\n原理：' + s.principle + '\n' + s.disclaimer;
return { reply: reply, basis: [{ name: '信号因子', value: s.factors}], action: cmd.action};
});
} else if (cmd && cmd.briefing) {
rulePromise = briefing({}).then(function (b) {
return {
reply: b.error? '简报暂不可用：' + b.message: b.text,
basis: [{ name: '简报数据', value: b.sections}], action: cmd.action
};
});
} else if (cmd && cmd.reply) {
rulePromise = Promise.resolve({ reply: cmd.reply, basis: [], action: cmd.action || undefined});
} else {
rulePromise = answerQuery(q, context).then(function (r) {
return { reply: r.reply, basis: r.basis, intent: r.intent, symbol: r.symbol};
});
}
return rulePromise.then(function (rule) {
var cfg = readJSON(AI_KEY, null);
var isCommand =!!(cmd && cmd.action &&!cmd.explain &&!cmd.briefing);
if (!cfg ||!cfg.apiUrl || isCommand) {
var out = {
reply: rule.reply, basis: rule.basis || [], mode: 'rule-engine',
modeZh: '内置规则引擎（未配置外部 AI，不冒充云端大模型）',
updatedAt: Date.now(), disclaimer: DISCLAIMER
};
if (rule.action) out.action = rule.action;
if (rule.intent) out.intent = rule.intent;
if (rule.symbol) out.symbol = rule.symbol;
return out;
}
var summary = rule.reply + '\n依据：' + JSON.stringify(rule.basis || []).slice(0, 3000);
return callExternalAi(cfg, q, summary).then(function (aiReply) {
var out = {
reply: aiReply, basis: rule.basis || [], mode: 'external-ai',
modeZh: '外部 AI（用户配置：' + cfg.apiUrl + '，模型 ' + (cfg.model || '默认') + '）+ 真实数据上下文',
ruleReply: rule.reply, updatedAt: Date.now(), disclaimer: DISCLAIMER
};
if (rule.action) out.action = rule.action;
return out;
}).catch(function (e) {
var out = {
reply: rule.reply, basis: rule.basis || [], mode: 'rule-engine-fallback',
modeZh: '外部 AI 调用失败（' + (e.message || '请求失败') + '），已回退内置规则引擎',
updatedAt: Date.now(), disclaimer: DISCLAIMER
};
if (rule.action) out.action = rule.action;
return out;
});
}).catch(function (e) {
return {
reply: '暂时答不了：' + (e.message || '数据暂不可用') + '。可以稍后重试，或换个问法如“BTC 巨鲸在买还是卖”。',
basis: [], mode: 'rule-engine', updatedAt: Date.now(), disclaimer: DISCLAIMER
};
});
}

/**
* proactiveCheck(symbol) -> [{level,text,type,time,symbol}]（数组附 source/updatedAt）
* 重要异动一句话解读，分级 + 1 小时内同类去重（本机记录）。
*/
function proactiveCheck(symbol) {
var coin = normalizeCoin(symbol) || 'BTC';
return detectAnomalies(coin).then(function (list) {
if (list.error) return list;
var seen = readJSON(PROACTIVE_KEY, {});
if (!seen || typeof seen!== 'object') seen = {};
var now = Date.now(), out = [];
list.forEach(function (a) {
var key = coin + ':' + a.type + ':' + a.level;
if (seen[key] && now - seen[key] < 3600e3 && a.level!== 'critical') return;
seen[key] = now;
out.push({
level: a.level, type: a.type, symbol: coin, time: now,
text: (a.level === 'critical' ? '\u3010重要\u3011' : a.level === 'warning' ? '\u3010注意\u3011' : '\u3010提示\u3011') +
a.title + '——' + a.detail
});
});
// 清理过期去重记录
Object.keys(seen).forEach(function (k) { if (now - seen[k] > 86400e3) delete seen[k];});
storage.set(PROACTIVE_KEY, JSON.stringify(seen));
return tagArray(out, '真实数据规则检测', { symbol: coin, disclaimer: DISCLAIMER});
}).catch(function (e) { return emptyUnavailable(null, e.message || '主动检查暂不可用');});
}

var agent = {
chat: agentChat,
proactiveCheck: proactiveCheck,
getAiConfig: getAiConfig,
setAiConfig: setAiConfig
};

var Intelligence = {
scoreSignal: scoreSignal,
detectAnomalies: detectAnomalies,
marketRegime: marketRegime,
briefing: briefing,
answerQuery: answerQuery,
reviewSignals: reviewSignals,
exportSignalHistory: exportSignalHistory,
classifyAddress: classifyAddress,
scoreFromFactors: scoreFromFactors,
detectAnomaliesFromInputs: detectAnomaliesFromInputs,
marketRegimeFromData: marketRegimeFromData,
briefingFromData: briefingFromData,
reviewFromHistory: reviewFromHistory,
computeConsensus: computeConsensus,
createConsensusTracker: createConsensusTracker,
whaleFlowStats: whaleFlowStats, swingLevels: swingLevels,
fundingFactorScore: fundingFactorScore,
FUNDING_BASELINE_ANNUAL_PCT: FUNDING_BASELINE_ANNUAL_PCT,
CONSENSUS_MIN_HOLDERS: CONSENSUS_MIN_HOLDERS,
WINRATE_MIN_SAMPLE: WINRATE_MIN_SAMPLE,
SCORE_MIN_COVERAGE: SCORE_MIN_COVERAGE, SCORE_MIN_FACTORS: SCORE_MIN_FACTORS,
fundFlowSeries: fundFlowSeries,
getFundFlowSeries: getFundFlowSeries,
liquidationDistribution: liquidationDistribution,
parseCommand: parseCommand,
parseSymbol: parseSymbol,
parseInterval: parseInterval,
agent: agent,
disclaimer: DISCLAIMER,
principle: '规则/统计模型：多因子加权评分、阈值异动检测、EMA/ATR/RSI 结构判定，全部基于公开真实数据；界面应明示原理，不夸大预测保证'
};


/* =====================================================================
* v3 智能层扩展（规则/统计模型，非预测保证）
* 纯函数（computeConsensus/rankLeaderboard/fundFlowSeries/
* liquidationDistribution/scoreFromFactors/detectAnomaliesFromInputs/
* marketRegimeFromData/briefingFromData/reviewFromHistory/
* buildAddressProfileModel/createEventStream）不发网络请求，可 Node 单测；
* 异步包装只对接已有 Hyperliquid 接口与 DataAPI 现有函数，拉不到标暂不可用。
* ===================================================================== */

/* ---------- 异动事件：生成 / 去噪分级 ---------- */
var EVENT_ACTION = { '开仓': 'open', '加仓': 'add', '减仓': 'reduce', '平仓': 'close', '反手': 'flip'};
function eventDirection(kind) {
if (kind === 'open_long' || kind === 'close_short' || kind === 'flip_to_long') return 'long';
if (kind === 'open_short' || kind === 'close_long' || kind === 'flip_to_short') return 'short';
return null;
}
/* 多头敞口变化符号：开多/平空为 +，开空/平多为 -（反手按新方向计） */
function exposureSign(kind) {
if (kind === 'open_long' || kind === 'close_short' || kind === 'flip_to_long') return 1;
if (kind === 'open_short' || kind === 'close_long' || kind === 'flip_to_short') return -1;
return 0;
}
function makeMovementEvent(address, fill, meta) {
meta = meta || {};
var f = fill || {};
var kind = f.kind || KIND[f.dir] || 'trade';
var actionZh = f.actionZh || classifyAction(f);
var usd = num(f.usd)!== null? num(f.usd): num0(f.sizeUsd) || num0(f.px) * num0(f.sz);
var ev = {
id: (address || '') + ':' + (f.tid!= null? f.tid: (f.hash || '') + ':' + f.time + ':' + f.coin + ':' + usd),
address: address? String(address).toLowerCase(): null,
label: meta.label || '', sourceType: meta.sourceType || 'head', // watch|head
tierZh: meta.tierZh || null, isNoiseAddress:!!meta.isNoise,
time: num0(f.time), coin: f.coin || '', symbol: f.coin || '',
side: f.side || null, kind: kind, dir: f.dir || '', dirZh: f.dirZh || dirToZh(f.dir),
action: EVENT_ACTION[actionZh] || 'trade', actionZh: actionZh,
direction: eventDirection(kind),
price: num(f.px)!== null? num(f.px): num(f.price),
size: num0(f.sz) || num0(f.size), sizeUsd: usd, usd: usd,
signedUsd: exposureSign(kind) * usd,
directionalUsd: kind === 'open_long'? usd: kind === 'open_short'? -usd: 0,
closedPnl: num0(f.closedPnl), startPosition: num(f.startPosition),
hash: f.hash || '', tid: f.tid!= null? f.tid: null
};
var graded = gradeMovementEvent(ev, meta.gradeOpts);
ev.level = graded.level; ev.severityScore = graded.score;
ev.gradeReasons = graded.reasons; ev.suppressed = graded.suppressed;
ev.textZh = (ev.sourceType === 'watch'? '关注地址 ': '头部地址 ') +
(ev.label? ev.label + '（' + shortAddress(ev.address) + '）': shortAddress(ev.address)) +
' ' + ev.actionZh + '（' + ev.dirZh + '）' + ev.coin + ' ' + fmtUSD(usd) +
(ev.price? ' @ $' + ev.price: '') +
(ev.closedPnl? '，已实现 ' + fmtUSD(ev.closedPnl): '');
return ev;
}
/**
* gradeMovementEvent(ev, opts?) -> {level:'critical'|'warning'|'info'|'noise',score,reasons,suppressed}
* 去噪：金额分档为基分；关注地址/开仓反手/大额平仓加权；疑似做市地址降噪；
* opts:{minUsd=10000, warningUsd=100000, criticalUsd=1000000}
*/
function gradeMovementEvent(ev, opts) {
opts = opts || {};
var minUsd = num(opts.minUsd)!== null? num(opts.minUsd): 10000;
var warnUsd = num(opts.warningUsd)!== null? num(opts.warningUsd): 100000;
var critUsd = num(opts.criticalUsd)!== null? num(opts.criticalUsd): 1000000;
var usd = Math.abs(num0(ev.sizeUsd || ev.usd));
var reasons = [], score = 0;
if (usd >= critUsd) { score += 70; reasons.push('金额≥' + fmtUSD(critUsd));}
else if (usd >= warnUsd) { score += 50; reasons.push('金额≥' + fmtUSD(warnUsd));}
else if (usd >= minUsd) { score += 30; reasons.push('金额≥' + fmtUSD(minUsd));}
else { score += Math.round(usd / Math.max(1, minUsd) * 20); reasons.push('小额');}
if (ev.sourceType === 'watch') { score += 15; reasons.push('关注地址');}
if (ev.action === 'open' || ev.action === 'flip') { score += 10; reasons.push(ev.actionZh + '（新方向）');}
else if (ev.action === 'close' && usd >= warnUsd) { score += 8; reasons.push('大额平仓');}
if (Math.abs(num0(ev.closedPnl)) >= 50000) { score += 8; reasons.push('已实现盈亏大');}
if (ev.isNoiseAddress) { score -= 35; reasons.push('疑似做市/高频噪声地址降权');}
score = Math.max(0, Math.min(100, score));
var level = score >= 75? 'critical': score >= 50? 'warning': score >= 30? 'info': 'noise';
return { level: level, score: score, reasons: reasons, suppressed: level === 'noise'};
}

/**
* createEventStream(opts?) 实时异动流引擎（内存，秒级提醒队列）
* opts:{minUsd,warningUsd,criticalUsd,maxEvents=2000,maxQueue=200,
* cooldownMs=60000(同地址+币种+动作冷却，critical 不受限),
* aggregateWindowMs=0(>0 时窗口内同地址币种动作合并金额)}
* 方法：ingestFills(address,fills,meta)/ingestEvents(events) -> {accepted,alerts,suppressed,duplicates}
* onAlert(cb)->退订函数；drainAlerts(limit)/peekAlerts() 优先级队列（critical>warning>info，同级时间升序）
* getEvents({coin,level,sinceMs,limit})；stats()；reset()
*/
function createEventStream(opts) {
opts = opts || {};
var maxEvents = clampInt(opts.maxEvents, 2000, 10, 20000);
var maxQueue = clampInt(opts.maxQueue, 200, 1, 5000);
var cooldownMs = num(opts.cooldownMs)!== null? Math.max(0, num(opts.cooldownMs)): 60000;
var aggMs = num(opts.aggregateWindowMs)!== null? Math.max(0, num(opts.aggregateWindowMs)): 0;
var seenIds = {}, events = [], queue = [], listeners = [], lastAlertAt = {};
var counters = { ingested: 0, accepted: 0, duplicates: 0, suppressed: 0, alerts: 0, aggregated: 0};
var LEVEL_RANK = { critical: 0, warning: 1, info: 2, noise: 3};
function sortQueue() {
queue.sort(function (a, b) {
return LEVEL_RANK[a.level] - LEVEL_RANK[b.level] || a.time - b.time;
});
}
function ingestEvents(list) {
var accepted = [], alerts = [], suppressed = 0, dups = 0;
(list || []).forEach(function (raw) {
counters.ingested++;
var ev = raw && raw.actionZh && raw.level? raw
: makeMovementEvent(raw && raw.address, raw, { sourceType: raw && raw.sourceType, label: raw && raw.label, gradeOpts: opts});
if (seenIds[ev.id]) { dups++; counters.duplicates++; return;}
seenIds[ev.id] = true;
if (aggMs > 0) {
var prev = null;
for (var i = events.length - 1; i >= 0; i--) {
var e = events[i];
if (e.address === ev.address && e.coin === ev.coin && e.action === ev.action &&
Math.abs(ev.time - e.time) <= aggMs) { prev = e; break;}
if (ev.time - e.time > aggMs) break;
}
if (prev) {
prev.sizeUsd += ev.sizeUsd; prev.usd = prev.sizeUsd;
prev.signedUsd += ev.signedUsd; prev.closedPnl += ev.closedPnl;
prev.mergedCount = (prev.mergedCount || 1) + 1; prev.time = Math.max(prev.time, ev.time);
var g = gradeMovementEvent(prev, opts);
prev.level = g.level; prev.severityScore = g.score; prev.suppressed = g.suppressed;
counters.aggregated++; accepted.push(prev); return;
}
}
events.push(ev); accepted.push(ev); counters.accepted++;
if (ev.suppressed) { suppressed++; counters.suppressed++; return;}
var key = ev.address + ':' + ev.coin + ':' + ev.action;
if (cooldownMs > 0 && ev.level!== 'critical' && lastAlertAt[key] &&
ev.time - lastAlertAt[key] < cooldownMs && ev.time >= lastAlertAt[key]) {
suppressed++; counters.suppressed++; ev.cooldownSuppressed = true; return;
}
lastAlertAt[key] = ev.time;
queue.push(ev); alerts.push(ev); counters.alerts++;
listeners.slice().forEach(function (cb) { try { cb(ev);} catch (e) { /* 监听器错误不影响引擎 */}});
});
events.sort(function (a, b) { return a.time - b.time;});
if (events.length > maxEvents) events = events.slice(-maxEvents);
sortQueue();
if (queue.length > maxQueue) queue = queue.slice(0, maxQueue);
return { accepted: accepted, alerts: alerts, suppressed: suppressed, duplicates: dups};
}
return {
ingestEvents: ingestEvents,
ingestFills: function (address, fills, meta) {
meta = meta || {};
return ingestEvents((fills || []).map(function (f) {
return makeMovementEvent(address, f, {
sourceType: meta.sourceType, label: meta.label, tierZh: meta.tierZh,
isNoise: meta.isNoise, gradeOpts: opts
});
}));
},
onAlert: function (cb) {
if (typeof cb === 'function') listeners.push(cb);
return function () { listeners = listeners.filter(function (x) { return x!== cb;});};
},
peekAlerts: function (limit) { return queue.slice(0, clampInt(limit, 50, 1, 5000));},
drainAlerts: function (limit) {
var n = clampInt(limit, 50, 1, 5000), out = queue.slice(0, n);
queue = queue.slice(n); return out;
},
getEvents: function (filter) {
filter = filter || {};
var out = events.filter(function (e) {
if (filter.coin && e.coin!== normalizeCoin(filter.coin)) return false;
if (filter.level && e.level!== filter.level) return false;
if (filter.sinceMs && e.time < filter.sinceMs) return false;
if (filter.address && e.address!== String(filter.address).toLowerCase()) return false;
return true;
});
return filter.limit? out.slice(-clampInt(filter.limit, 100, 1, 5000)): out.slice();
},
stats: function () {
var byLevel = { critical: 0, warning: 0, info: 0, noise: 0};
events.forEach(function (e) { byLevel[e.level] = (byLevel[e.level] || 0) + 1;});
return { counters: counters, eventCount: events.length, queueLength: queue.length, byLevel: byLevel};
},
reset: function () {
seenIds = {}; events = []; queue = []; lastAlertAt = {};
counters = { ingested: 0, accepted: 0, duplicates: 0, suppressed: 0, alerts: 0, aggregated: 0};
}
};
}
var defaultStream = createEventStream({});
var streamSeenAt = {}; // address -> last fill time（轮询增量）
/**
* pollMovementStream(opts?) 单次轮询：关注 + 头部聪明钱地址成交 -> 事件流
* opts:{headCount=20,includeWatchlist=true,includeHead=true,sinceMs,coin,stream,minUsd,...}
* 首次轮询（无 sinceMs 且地址未播种）只播种不报警，避免历史刷屏。
* 返回 {events,alerts,errors,sampleSize,seeded,source,updatedAt,note}
*/
function pollMovementStream(opts) {
opts = opts || {};
var stream = opts.stream || defaultStream;
var watch = opts.includeWatchlist === false? []: watchlistList();
var headP = opts.includeHead === false? Promise.resolve([])
: smartAddressPool(clampInt(opts.headCount, 20, 1, 100)).then(function (p) { return p.addresses;})
.catch(function () { return [];});
return headP.then(function (head) {
var meta = {};
head.forEach(function (a) { meta[a] = { sourceType: 'head', label: ''};});
watch.forEach(function (e) { meta[e.address] = { sourceType: 'watch', label: e.label};});
var addrs = Object.keys(meta);
if (!addrs.length) {
return { events: [], alerts: [], errors: [], sampleSize: 0, seeded: 0,
error: '暂不可用', message: '异动流暂不可用：关注列表为空且头部地址池拉取失败',
source: 'Hyperliquid成交', updatedAt: Date.now()};
}
return mapLimit(addrs, 4, function (addr) {
return fetchFills(addr, 15000, true).then(function (fills) { return { addr: addr, fills: fills};});
}).then(function (results) {
var errors = [], seeded = 0, allAlerts = [], allAccepted = [];
results.forEach(function (r, i) {
var addr = addrs[i];
if (!r.ok) { errors.push({ address: addr, message: (r.error && r.error.message) || '请求失败'}); return;}
var fills = r.value.fills;
var latest = fills.length? fills[0].time: 0;
var since = num(opts.sinceMs)!== null? num(opts.sinceMs): streamSeenAt[addr];
if (since === undefined || since === null) { streamSeenAt[addr] = latest || Date.now(); seeded++; return;}
var fresh = fills.filter(function (f) {
return f.time > since && (!opts.coin || f.coin === normalizeCoin(opts.coin));
}).sort(function (a, b) { return a.time - b.time;});
var res = stream.ingestFills(addr, fresh, meta[addr]);
allAccepted = allAccepted.concat(res.accepted);
allAlerts = allAlerts.concat(res.alerts);
if (latest > (streamSeenAt[addr] || 0)) streamSeenAt[addr] = latest;
});
return {
events: allAccepted, alerts: allAlerts, errors: errors,
sampleSize: addrs.length, seeded: seeded, streamStats: stream.stats(),
source: 'Hyperliquid关注+头部聪明钱成交（轮询）', updatedAt: Date.now(),
note: '轮询 userFills 生成开/加/减/平/反手事件；非 WebSocket 逐笔推送，延迟取决于轮询间隔与接口限流'
};
});
}).catch(function (e) {
return { events: [], alerts: [], errors: [], sampleSize: 0, error: '暂不可用',
message: e.message || '异动流暂不可用', source: 'Hyperliquid成交', updatedAt: Date.now()};
});
}
/**
* startMovementStream(opts?, onAlert?) -> {stop,pollNow,stream}
* opts.intervalMs 默认 15000、下限 5000（接口限流）；提醒经 onAlert 秒级回调 + 队列 drainAlerts。
*/
function startMovementStream(opts, onAlert) {
opts = opts || {};
var stream = opts.stream || defaultStream;
var unsub = onAlert? stream.onAlert(onAlert): null;
var stopped = false, timer = null, polling = false;
function pollNow() {
if (polling) return Promise.resolve(null);
polling = true;
return pollMovementStream(Object.assign({}, opts, { stream: stream}))
.then(function (r) { polling = false; return r;}, function (e) { polling = false; throw e;});
}
pollNow();
timer = setInterval(function () { if (!stopped &&!(typeof document!== 'undefined' && document.hidden)) pollNow();},
Math.max(20000, num(opts.intervalMs) || 30000));
return {
stream: stream, pollNow: pollNow,
stop: function () { stopped = true; if (timer) clearInterval(timer); if (unsub) unsub();}
};
}

/* ---------- 共识/分歧：纯计算 + 实时跟踪 ---------- */
/**
* computeConsensus(positions, opts?) positions:[{address,side,positionValue,entryPx,liquidationPx,leverage}]
* 共识分=金额方向70%+人数方向30%（-100~100）；分歧=人数/金额方向差 + 入场价离散。
*/
function computeConsensus(positions, opts) {
opts = opts || {};
var pos = (positions || []).filter(function (p) { return p && (p.side === 'long' || p.side === 'short');})
.map(function (p) {
var copy = {}; for (var k in p) copy[k] = p[k];
copy.positionValue = Math.abs(num0(p.positionValue));
return copy;
});
var longs = pos.filter(function (p) { return p.side === 'long';});
var shorts = pos.filter(function (p) { return p.side === 'short';});
function sum(list) { return list.reduce(function (s, p) { return s + p.positionValue;}, 0);}
var longUsd = sum(longs), shortUsd = sum(shorts), totalUsd = longUsd + shortUsd;
var holders = longs.length + shorts.length;
var longCountPct = holders? longs.length / holders * 100: null;
var longUsdPct = totalUsd > 0? longUsd / totalUsd * 100: null;
function wAvg(list) {
var w = 0, s = 0;
list.forEach(function (p) { if (num(p.entryPx)!== null) { w += p.positionValue; s += p.entryPx * p.positionValue;}});
return w > 0? s / w: null;
}
var usdScore = totalUsd > 0? (longUsd - shortUsd) / totalUsd * 100: 0;
var countScore = holders? (longs.length - shorts.length) / holders * 100: 0;
var rawConsensusScore = holders? usdScore * 0.7 + countScore * 0.3: 0;
var gap = (longCountPct!== null && longUsdPct!== null)? Math.abs(longCountPct - longUsdPct): 0;
var entries = pos.map(function (p) { return num(p.entryPx);}).filter(function (x) { return x!== null;});
var dispersion = 0;
if (entries.length >= 3) {
var mean = entries.reduce(function (s, x) { return s + x;}, 0) / entries.length;
var sd = Math.sqrt(entries.reduce(function (s, x) { return s + (x - mean) * (x - mean);}, 0) / entries.length);
dispersion = mean? Math.min(100, sd / mean * 100 * 5): 0;
}
var sorted = pos.slice().sort(function (a, b) { return b.positionValue - a.positionValue;});
var top3 = sum(sorted.slice(0, 3));
var top3Pct = totalUsd > 0? top3 / totalUsd * 100: null;
var top1Pct = totalUsd > 0 && sorted.length? sorted[0].positionValue / totalUsd * 100: null;
var disc = consensusDiscount(holders, num(opts.flatCount) || 0, top3Pct);
var consensusScore = holders? Math.round(rawConsensusScore * disc.factor): 0;
return {
symbol: opts.symbol || null, holders: holders,
longCount: longs.length, shortCount: shorts.length,
flatCount: num(opts.flatCount) || 0,
longUsd: longUsd, shortUsd: shortUsd, netUsd: longUsd - shortUsd, totalUsd: totalUsd,
netDirection:!holders || disc.lowSample || Math.abs(consensusScore) < 10? 'neutral'
: consensusScore > 0? 'long': 'short',
netDirectionZh:!holders? '无人持仓': disc.lowSample? '低样本（持仓<3人，方向待确认）'
: Math.abs(consensusScore) < 10? '中性/分歧': consensusScore > 0? '净多': '净空',
longCountPct: longCountPct, longUsdPct: longUsdPct,
avgEntryLong: wAvg(longs), avgEntryShort: wAvg(shorts),
consensusScore: consensusScore, rawConsensusScore: Math.round(rawConsensusScore),
usdScore: Math.round(usdScore), countScore: Math.round(countScore),
discount: disc, lowSample: disc.lowSample, flatRatio: disc.flatRatio,
divergenceIndex: holders? Math.round(Math.min(100, gap * 1.2 + dispersion * 0.4)): 0,
entryDispersion: Math.round(dispersion),
concentrationTop3Pct: top3Pct, concentrationTop1Pct: top1Pct,
positions: sorted,
principle: '共识分=(金额方向70%+人数方向30%)×折扣[人数min(1,holders/3)×(1-0.5×空仓比例)×集中度(holders≥5且Top3>80%时最低×0.7)]；持仓<3人标低样本；分歧指数=人数与金额方向差×1.2+入场价离散×0.4（封顶100）',
disclaimer: DISCLAIMER, updatedAt: Date.now()
};
}
/* 共识跟踪器：每次 update 给出与上一快照的 delta 与历史序列 */
function createConsensusTracker(opts) {
opts = opts || {};
var history = [], prev = null;
var maxHistory = clampInt(opts.maxHistory, 200, 2, 2000);
return {
update: function (positions, meta) {
var snap = computeConsensus(positions, meta || {});
snap.delta = prev? {
consensusScore: snap.consensusScore - prev.consensusScore,
netUsd: snap.netUsd - prev.netUsd,
holders: snap.holders - prev.holders,
longCount: snap.longCount - prev.longCount,
shortCount: snap.shortCount - prev.shortCount,
divergenceIndex: snap.divergenceIndex - prev.divergenceIndex
}: null;
history.push({ time: snap.updatedAt, consensusScore: snap.consensusScore,
divergenceIndex: snap.divergenceIndex, netUsd: snap.netUsd, holders: snap.holders});
if (history.length > maxHistory) history = history.slice(-maxHistory);
prev = snap;
return snap;
},
history: function () { return history.slice();},
latest: function () { return prev;},
reset: function () { history = []; prev = null;}
};
}

/* ---------- 地址画像数据模型（纯） ---------- */
/**
* buildAddressProfileModel(input) input 同 getAddressProfile 返回或其子集
* 输出统一模型：exposure（多空敞口/净敞口/集中度）、riskFlags、curves（降采样）、
* stats、tier/labels、historySummary。缺失字段为 null，不编造。
*/
function buildAddressProfileModel(input) {
input = input || {};
/* 逐行容错：坏持仓/坏成交行跳过，不整页画像崩 */
var positions = (Array.isArray(input.positions)? input.positions: [])
.filter(function (x) { return x && typeof x === 'object'; });
var fills = (Array.isArray(input.fills)? input.fills: [])
.filter(function (x) { return x && typeof x === 'object'; });
var stats = input.stats || (fills.length? fillStats(fills): null);
var longUsd = 0, shortUsd = 0, unrealized = 0, maxLev = null;
positions.forEach(function (p) {
var v = Math.abs(num0(p.positionValue));
if (p.side === 'long') longUsd += v; else if (p.side === 'short') shortUsd += v;
unrealized += num0(p.unrealizedPnl);
if (num(p.leverage)!== null) maxLev = maxLev === null? p.leverage: Math.max(maxLev, p.leverage);
});
var gross = longUsd + shortUsd;
var sortedPos = positions.slice().sort(function (a, b) {
return Math.abs(num0(b.positionValue)) - Math.abs(num0(a.positionValue));
});
var riskFlags = [];
positions.forEach(function (p) {
try {
if (num(p.liquidationDistancePct)!== null && p.liquidationDistancePct < 5) {
riskFlags.push(p.coin + ' 强平距离仅 ' + p.liquidationDistancePct.toFixed(1) + '%（高风险）');
}
if (num(p.leverage)!== null && p.leverage >= 20) riskFlags.push(p.coin + ' 杠杆 ' + p.leverage + 'x 偏高');
} catch (e) { /* 单行坏数据跳过 */ }
});
if (gross > 0 && sortedPos.length && Math.abs(num0(sortedPos[0].positionValue)) / gross > 0.7) {
riskFlags.push('单币集中度 ' + Math.round(Math.abs(num0(sortedPos[0].positionValue)) / gross * 100) + '%');
}
var tier = input.tier || classifyFromData({
address: input.address, accountValue: input.accountValue,
pnlMonth: input.leaderboard? input.leaderboard.pnlMonth: null,
roiMonth: input.leaderboard? input.leaderboard.roiMonth: null,
fills: fills, stats: stats
});
var coins = {};
fills.forEach(function (f) { if (f.coin) coins[f.coin] = (coins[f.coin] || 0) + num0(f.usd);});
var topCoins = Object.keys(coins).map(function (c) { return { coin: c, volumeUsd: coins[c]};})
.sort(function (a, b) { return b.volumeUsd - a.volumeUsd;}).slice(0, 5);
return {
address: input.address || null,
accountValue: num(input.accountValue), withdrawable: num(input.withdrawable),
exposure: {
longUsd: longUsd, shortUsd: shortUsd, grossUsd: gross, netUsd: longUsd - shortUsd,
netDirectionZh: gross === 0? '空仓': Math.abs(longUsd - shortUsd) / gross < 0.1? '多空接近平衡'
: longUsd > shortUsd? '净多': '净空',
positionCount: positions.length, unrealizedPnl: positions.length? unrealized: null,
maxLeverage: maxLev,
topPosition: sortedPos.length? { coin: sortedPos[0].coin, side: sortedPos[0].side,
positionValue: Math.abs(num0(sortedPos[0].positionValue))}: null,
concentrationTop1Pct: gross > 0 && sortedPos.length
? Math.abs(num0(sortedPos[0].positionValue)) / gross * 100: null
},
positions: positions, stats: stats,
winRate: stats? stats.winRate: null,
sample: stats? stats.closedTrades: null, trades: stats? stats.closedTrades: null,
winRateSample: stats? stats.closedTrades: null,
lowSample: !!(stats && stats.winRate !== null && stats.closedTrades < WINRATE_MIN_SAMPLE),
curves: {
pnl: downsample((input.pnlCurve || []).slice(), 500),
accountValue: downsample((input.accountValueCurve || []).slice(), 500),
realized: downsample((input.realizedCurve || []).slice(), 500),
source: input.pnlCurveSource || null
},
tier: tier, labels: tier.labels,
historySummary: {
fillCount: fills.length, topCoins: topCoins,
firstFillTime: stats? stats.firstFillTime: null,
lastFillTime: stats? stats.lastFillTime: null,
sampleNote: stats? stats.sampleNote: '无成交样本，历史统计暂不可用'
},
riskFlags: riskFlags,
source: input.source || 'Hyperliquid', updatedAt: input.updatedAt || Date.now(),
disclaimer: DISCLAIMER
};
}

/* ---------- 排行榜多维排序筛选（纯） ---------- */
function compositeScores(rows, period) {
var keys = [SORT_KEYS.pnl[period], SORT_KEYS.roi[period], 'accountValue', SORT_KEYS.vlm[period]];
var weights = [0.4, 0.3, 0.2, 0.1];
var sortedByKey = keys.map(function (k) {
return rows.map(function (r) { return num0(r[k]);}).sort(function (a, b) { return a - b;});
});
function percentile(sorted, v) {
if (!sorted.length) return 0;
var lo = 0, hi = sorted.length;
while (lo < hi) { var mid = (lo + hi) >> 1; if (sorted[mid] <= v) lo = mid + 1; else hi = mid;}
return lo / sorted.length * 100;
}
var map = {};
rows.forEach(function (r) {
if (!r || typeof r !== 'object') return;
var s = 0;
keys.forEach(function (k, i) { s += percentile(sortedByKey[i], num0(r[k])) * weights[i];});
map[r.address] = Math.round(s * 10) / 10;
});
return map;
}
/**
* rankLeaderboard(rows, opts?) 纯排序筛选
* opts:{sortBy:'pnl'|'roi'|'vlm'|'accountValue'|'winRate'|'composite',period,order:'desc'|'asc',
* smartOnly,minAccountValue,maxAccountValue,minPnl,minRoi,minWinRate,tier:'whale'|'smartMoney'|...,
* search(地址/昵称子串),limit,offset}
* 返回新数组（行含 rank/compositeScore），附.total（筛选后总数）。
*/
function rankLeaderboard(rows, opts) {
opts = opts || {};
var period = ['day', 'week', 'month', 'allTime'].indexOf(opts.period)!== -1? opts.period: 'month';
var sortBy = ['pnl', 'roi', 'vlm', 'accountValue', 'winRate', 'composite'].indexOf(opts.sortBy)!== -1
? opts.sortBy: 'pnl';
var list = (Array.isArray(rows)? rows: []).filter(function (r) {
/* 逐行容错：null/非对象坏行跳过，不整榜崩 */
return r && typeof r === 'object';
});
if (opts.smartOnly) list = list.filter(function (r) {
return r.accountValue >= 100000 && r.pnlMonth >= 10000 && r.roiMonth >= 0.03;
});
if (num(opts.minAccountValue)!== null) list = list.filter(function (r) { return r.accountValue >= num(opts.minAccountValue);});
if (num(opts.maxAccountValue)!== null) list = list.filter(function (r) { return r.accountValue <= num(opts.maxAccountValue);});
if (num(opts.minPnl)!== null) list = list.filter(function (r) { return r[SORT_KEYS.pnl[period]] >= num(opts.minPnl);});
if (num(opts.minRoi)!== null) list = list.filter(function (r) { return r[SORT_KEYS.roi[period]] >= num(opts.minRoi);});
if (num(opts.minWinRate)!== null) list = list.filter(function (r) {
return r.winRate!== null && r.winRate!== undefined && r.winRate >= num(opts.minWinRate);
});
if (opts.tier) list = list.filter(function (r) {
var t = r.tier || basicTier(r);
return t.tier === opts.tier || (t.labels || []).indexOf(opts.tier)!== -1;
});
if (opts.search) {
var q = String(opts.search).toLowerCase();
list = list.filter(function (r) {
return (r.address || '').indexOf(q)!== -1 ||
(r.displayName && r.displayName.toLowerCase().indexOf(q)!== -1);
});
}
var comp = compositeScores(list, period);
list = list.map(function (r) {
var copy = {}; for (var k in r) copy[k] = r[k];
copy.compositeScore = comp[r.address];
if (!copy.tier) { try { copy.tier = basicTier(r); } catch (e) { copy.tier = null; } }
var smp = winRateSampleOf(copy);
copy.sample = smp; copy.trades = smp; copy.winRateSample = smp;
copy.lowSample = copy.winRate !== null && copy.winRate !== undefined &&
(smp === null || smp < WINRATE_MIN_SAMPLE);
return copy;
});
var key = sortBy === 'accountValue'? 'accountValue': sortBy === 'winRate'? 'winRate'
: sortBy === 'composite'? 'compositeScore': SORT_KEYS[sortBy][period];
var dir = opts.order === 'asc'? 1: -1;
list.sort(function (a, b) {
if (sortBy === 'winRate' && dir === -1) {
/* 胜率样本门槛：样本≥20 先按胜率排，低样本/无样本排后（组内样本数优先） */
var aOk = a.sample !== null && a.sample >= WINRATE_MIN_SAMPLE;
var bOk = b.sample !== null && b.sample >= WINRATE_MIN_SAMPLE;
if (aOk !== bOk) return aOk? -1: 1;
if (!aOk && (b.sample || 0) !== (a.sample || 0)) return (b.sample || 0) - (a.sample || 0);
}
var av = a[key] === null || a[key] === undefined? -Infinity: a[key];
var bv = b[key] === null || b[key] === undefined? -Infinity: b[key];
return (av - bv) * dir;
});
var total = list.length;
var offset = clampInt(opts.offset, 0, 0, 100000);
if (opts.limit!== undefined || offset) list = list.slice(offset, offset + clampInt(opts.limit, 50, 1, 1000));
list.forEach(function (r, i) { r.rank = offset + i + 1;});
list.total = total; list.sortBy = sortBy; list.period = period;
return list;
}

/* ---------- 资金流净流入序列（纯 + DataAPI 包装） ---------- */
/**
* fundFlowSeries(trades, opts?) trades:[{time,side:'buy'|'sell',sizeUsd|usd,coin?}]
* opts:{bucketMs=3600e3,coin,largeUsd=100000}
* -> {series:[{time,buyUsd,sellUsd,netUsd,totalUsd,largeNetUsd,count,cvdUsd,buySellRatio}],
* summary:{netUsd,buyUsd,sellUsd,largeNetUsd,windowNet:{'1h','6h','24h'},acceleration}}
*/
function fundFlowSeries(trades, opts) {
opts = opts || {};
var bucketMs = Math.max(1000, num(opts.bucketMs) || 3600e3);
var largeUsd = num(opts.largeUsd)!== null? num(opts.largeUsd): 100000;
var buckets = {}, rawSigned = [], excludedCloseUsd = 0, excludedCount = 0;
(trades || []).forEach(function (t) {
if (!t || typeof t !== 'object' ||!num0(t.time)) return;
if (opts.coin && t.coin && t.coin!== normalizeCoin(opts.coin)) return;
var usd = Math.abs(num(t.sizeUsd)!== null? num(t.sizeUsd): num0(t.usd));
if (!usd) return;
/* 带 dir/kind 的聪明钱成交只计开多/开空方向流，平仓/反手不计入净流；
   无 dir 的现货主动买卖按 side 计（CVD 口径不变）。 */
var dirKind = t.dir || t.kind || '';
var signed;
if (dirKind) {
if (dirKind === 'Open Long' || dirKind === 'open_long') signed = usd;
else if (dirKind === 'Open Short' || dirKind === 'open_short') signed = -usd;
else { excludedCloseUsd += usd; excludedCount++; return; }
} else {
signed = t.signedUsd!== undefined && t.signedUsd!== null? num0(t.signedUsd)
: (t.side === 'sell'? -usd: usd);
}
rawSigned.push({ time: t.time, signed: signed});
var key = Math.floor(t.time / bucketMs) * bucketMs;
var b = buckets[key] || (buckets[key] = { time: key, buyUsd: 0, sellUsd: 0, netUsd: 0,
totalUsd: 0, largeNetUsd: 0, count: 0});
if (signed >= 0) b.buyUsd += usd; else b.sellUsd += usd;
b.netUsd += signed; b.totalUsd += usd; b.count++;
if (usd >= largeUsd) b.largeNetUsd += signed;
});
var series = Object.keys(buckets).map(function (k) { return buckets[k];})
.sort(function (a, b) { return a.time - b.time;});
var cvd = 0;
series.forEach(function (b) {
cvd += b.netUsd; b.cvdUsd = cvd;
b.buySellRatio = b.sellUsd > 0? b.buyUsd / b.sellUsd: null;
});
var lastTime = rawSigned.length? Math.max.apply(null, rawSigned.map(function (x) { return x.time;})): 0;
function windowNet(hours) {
if (!rawSigned.length) return null;
return rawSigned.filter(function (x) { return x.time > lastTime - hours * 3600e3;})
.reduce(function (s, x) { return s + x.signed;}, 0);
}
var recent = windowNet(6), prior = null;
if (rawSigned.length) {
prior = rawSigned.filter(function (x) {
return x.time > lastTime - 12 * 3600e3 && x.time <= lastTime - 6 * 3600e3;
}).reduce(function (s, x) { return s + x.signed;}, 0);
}
return {
series: series, bucketMs: bucketMs,
summary: {
netUsd: cvd,
buyUsd: series.reduce(function (s, b) { return s + b.buyUsd;}, 0),
sellUsd: series.reduce(function (s, b) { return s + b.sellUsd;}, 0),
buySellRatio: (function () { var bb = series.reduce(function (s, b) { return s + b.buyUsd;}, 0);
var ss = series.reduce(function (s, b) { return s + b.sellUsd;}, 0);
return ss > 0? bb / ss: null; })(),
excludedCloseUsd: excludedCloseUsd, excludedCount: excludedCount,
largeNetUsd: series.reduce(function (s, b) { return s + b.largeNetUsd;}, 0),
windowNet: { '1h': windowNet(1), '6h': recent, '24h': windowNet(24)},
acceleration: (recent!== null && prior!== null)? recent - prior: null,
directionZh:!series.length? '暂不可用': cvd > 0? '净流入': cvd < 0? '净流出': '平衡'
},
note: '净流入=主动买入-主动卖出；带dir/kind的聪明钱成交仅开多/开空计入方向流，平仓/反手不计（excludedCloseUsd单独统计）',
disclaimer: DISCLAIMER, updatedAt: Date.now()
};
}
/**
* getFundFlowSeries(symbol, opts?) 优先 DataAPI.getFundFlow 真实序列；
* 拉不到时回退聪明钱成交敞口序列并标注；都拉不到标暂不可用不编造。
*/
function getFundFlowSeries(symbol, opts) {
opts = opts || {};
var coin = normalizeCoin(symbol) || 'BTC';
var api = dataAPI();
var primary = api && api.getFundFlow
? attempt(api.getFundFlow(coin, { interval: opts.interval || '1h', limit: clampInt(opts.limit, 48, 1, 1000)}))
: Promise.resolve({ ok: false, error: new Error('DataAPI 未加载')});
return primary.then(function (r) {
var fl = r.ok? r.data: null;
if (fl && fl.series && fl.series.length) {
var trades = [];
fl.series.forEach(function (b) {
if (b.buyUsd) trades.push({ time: b.time, side: 'buy', sizeUsd: b.buyUsd, coin: coin});
if (b.sellUsd) trades.push({ time: b.time, side: 'sell', sizeUsd: b.sellUsd, coin: coin});
});
var out = fundFlowSeries(trades, { bucketMs: opts.bucketMs || 3600e3, coin: coin});
out.symbol = coin; out.source = fl.source || 'Binance现货主动买卖';
out.largeNetUsd = fl.largeNetUsd!== undefined? fl.largeNetUsd: null;
return out;
}
return getWhaleMarkers(coin, 1000, { sinceMs: Date.now() - 86400e3, addressCount: 20})
.then(function (markers) {
if (markers.error ||!markers.length) {
return unavailable('资金流序列暂不可用' + (fl && fl.message? '：' + fl.message: ''),
'Binance现货/Hyperliquid', { symbol: coin, series: [], summary: null});
}
var out = fundFlowSeries(markers.map(function (m) {
return { time: m.time, side: m.side, sizeUsd: m.sizeUsd, coin: coin,
dir: m.dir, kind: m.kind };
}), { bucketMs: opts.bucketMs || 3600e3, coin: coin});
out.symbol = coin;
out.source = 'Hyperliquid聪明钱开仓方向流（回退口径）';
out.note = '现货主动买卖序列暂不可用，回退为聪明钱样本仅开多/开空的方向流序列（平仓/反手不计），非全市场资金流';
return out;
});
}).catch(function (e) {
return unavailable(e.message || '资金流序列暂不可用', null, { symbol: coin, series: [], summary: null});
});
}

/* ---------- 清算分布（纯，样本估算） ---------- */
/**
* liquidationDistribution(positions, markPx, opts?) opts:{bucketPct=1,rangePct=30}
* 基于样本持仓强平价聚合；含 5%/10%/20% 内多空强平额、最近强平、最大聚集桶。
*/
function liquidationDistribution(positions, markPx, opts) {
opts = opts || {};
var bucketPct = Math.max(0.1, num(opts.bucketPct) || 1);
var rangePct = Math.max(bucketPct, num(opts.rangePct) || 30);
if (!num(markPx)) {
return unavailable('无标记价，清算分布暂不可用', null, { estimate: true, buckets: []});
}
var bucketMap = {}, withLiq = 0, nearestLong = null, nearestShort = null;
var within = { '5': { longUsd: 0, shortUsd: 0}, '10': { longUsd: 0, shortUsd: 0}, '20': { longUsd: 0, shortUsd: 0}};
(positions || []).forEach(function (p) {
if (!p || num(p.liquidationPx) === null) return;
withLiq++;
var distPct = (p.liquidationPx - markPx) / markPx * 100;
var value = Math.abs(num0(p.positionValue));
['5', '10', '20'].forEach(function (w) {
if (Math.abs(distPct) <= Number(w)) {
if (p.side === 'long') within[w].longUsd += value; else within[w].shortUsd += value;
}
});
if (p.side === 'long' && (!nearestLong || Math.abs(distPct) < Math.abs(nearestLong.distancePct))) {
nearestLong = { price: p.liquidationPx, distancePct: distPct, positionValue: value, address: p.address || null};
}
if (p.side === 'short' && (!nearestShort || Math.abs(distPct) < Math.abs(nearestShort.distancePct))) {
nearestShort = { price: p.liquidationPx, distancePct: distPct, positionValue: value, address: p.address || null};
}
if (Math.abs(distPct) > rangePct) return;
var key = Math.round(distPct / bucketPct) * bucketPct;
var b = bucketMap[key] || (bucketMap[key] = {
distancePct: Math.round(key * 100) / 100, priceApprox: markPx * (1 + key / 100),
longLiqUsd: 0, shortLiqUsd: 0, totalUsd: 0, count: 0
});
if (p.side === 'long') b.longLiqUsd += value; else b.shortLiqUsd += value;
b.totalUsd += value; b.count++;
});
var buckets = Object.keys(bucketMap).map(function (k) { return bucketMap[k];})
.sort(function (a, b) { return a.distancePct - b.distancePct;});
var maxBucket = buckets.slice().sort(function (a, b) { return b.totalUsd - a.totalUsd;})[0] || null;
buckets.forEach(function (b) { b.intensity = maxBucket && maxBucket.totalUsd > 0? b.totalUsd / maxBucket.totalUsd: 0;});
return {
markPx: markPx, estimate: true, buckets: buckets, bucketPct: bucketPct, rangePct: rangePct,
nearestLongLiq: nearestLong, nearestShortLiq: nearestShort, maxCluster: maxBucket,
withinPct: within, positionsWithLiqPx: withLiq,
sampleSize: (positions || []).length,
coverageNote: '估算：基于样本 ' + (positions || []).length + ' 个持仓中 ' + withLiq +
' 个有强平价者聚合，非全市场真实强平分布；全仓/低杠杆无强平价未计入',
disclaimer: DISCLAIMER, updatedAt: Date.now()
};
}

/* ---------- 信号评分因子拆解（纯） ---------- */
/**
* scoreFromFactors(factors, opts?) factors:[{name,score(-100~100|null),weight,value,note}]
* -> {score,direction,confidence,coverage,factors:[+contribution/stance],drivers,counterDrivers,agreement}
* contribution = score×weight/覆盖权重（各因子对总分的实际贡献，合计≈score）。
*/
function scoreFromFactors(factors, opts) {
opts = opts || {};
var list = (factors || []).map(function (f) {
var available = f.score!== null && f.score!== undefined && isFinite(Number(f.score));
return {
name: f.name, score: available? Math.round(Math.max(-100, Math.min(100, Number(f.score)))): null,
weight: num0(f.weight), value: f.value === undefined? null: f.value,
available: available, note: f.note || null, contribution: null,
stance:!available? '暂不可用': f.score >= 15? '偏多': f.score <= -15? '偏空': '中性'
};
});
var wSum = 0, sSum = 0;
list.forEach(function (f) { if (f.available) { wSum += f.weight; sSum += f.score * f.weight;}});
var avail = list.filter(function (f) { return f.available;});
/* 覆盖门槛+收缩（权重数值本身不变）：coverage=wSum（七因子权重和=1）；
   可用因子<3 或 coverage<0.4 时不出分（score=null、lowCoverage=true）；
   达标时 score = 原加权分 × min(1,coverage)，向 0 收缩，覆盖越低分越保守。
   例：覆盖0.5、原分80 → 40；覆盖1.0 → 不收缩。contribution 同步收缩，合计≈score。 */
var coverageRaw = wSum;
var lowCoverage = avail.length < SCORE_MIN_FACTORS || coverageRaw < SCORE_MIN_COVERAGE;
var shrink = Math.min(1, coverageRaw);
var score = (!lowCoverage && wSum > 0)? Math.round(sSum / wSum * shrink): null;
list.forEach(function (f) {
if (f.available && wSum > 0) f.contribution = score === null? null
: Math.round(f.score * f.weight / wSum * shrink * 10) / 10;
});
var agree = score === null? 0: avail.filter(function (f) {
return Math.abs(f.score) >= 10 && Math.sign(f.score) === Math.sign(score);
}).length;
var coverage = Math.round(coverageRaw * 100) / 100;
var vol = num(opts.atrPct);
var confidence = score === null? 0: Math.round(Math.min(95,
(Math.abs(score) * 0.6 + (avail.length? agree / avail.length * 40: 0)) *
(0.5 + Math.min(1, coverage) * 0.5) * (vol!== null && vol > 3? 0.75: 1)));
var byContribution = avail.slice().sort(function (a, b) {
return Math.abs(b.contribution) - Math.abs(a.contribution);
});
return {
score: score,
direction: score === null? '中性': score >= 15? '偏多': score <= -15? '偏空': '中性',
confidence: confidence, coverage: coverage, factors: list,
drivers: byContribution.slice(0, 3),
counterDrivers: score === null? []: avail.filter(function (f) {
return Math.abs(f.score) >= 15 && Math.sign(f.score)!== Math.sign(score);
}).sort(function (a, b) { return Math.abs(b.contribution) - Math.abs(a.contribution);}).slice(0, 3),
agreement: avail.length? agree / avail.length: null,
availableCount: avail.length, lowCoverage: lowCoverage,
minCoverage: SCORE_MIN_COVERAGE, minFactors: SCORE_MIN_FACTORS, shrink: shrink,
principle: '规则加权：可用因子≥3且覆盖率≥0.4才出分，score=Σ(因子分×权重)/Σ可用权重×min(1,覆盖率)向0收缩；contribution 同步收缩为单因子实际贡献；覆盖不足 score=null 并标 lowCoverage',
disclaimer: DISCLAIMER
};
}

/* ---------- 异常检测（纯，含持仓突变） ---------- */
/**
* detectAnomaliesFromInputs(input)
* input:{symbol,fields(DataAPI getSignalInputs.fields),largeTrades,klines,consensus,
* positionChanges:[{address,coin,beforeUsd,afterUsd}],events}
* -> [{type,category,level,severityScore,title,detail,value,threshold,time,symbol}]
*/
function detectAnomaliesFromInputs(input) {
input = input || {};
var coin = normalizeCoin(input.symbol) || 'BTC';
var f = input.fields || {};
var large = input.largeTrades || [];
var klines = input.klines || [];
var cons = input.consensus || null;
var list = [], now = num(input.now) || Date.now();
function push(type, category, level, severity, title, detail, value, threshold) {
list.push({ type: type, category: category, level: level,
severityScore: Math.max(0, Math.min(100, Math.round(severity))),
title: title, detail: detail, value: value, threshold: threshold,
time: now, symbol: coin, source: '真实数据规则检测'});
}
if (large.length) {
var biggest = large.slice().sort(function (a, b) { return num0(b.sizeUsd) - num0(a.sizeUsd);})[0];
var relVol = f.volume24hUsd? biggest.sizeUsd / f.volume24hUsd: null;
if (biggest.sizeUsd >= 1000000 || (relVol!== null && relVol > 0.005)) {
push('large_trade', '大额', biggest.sizeUsd >= 5000000? 'critical': 'warning',
biggest.sizeUsd >= 5000000? 90: 65,
coin + ' 大额' + (biggest.side === 'buy'? '买入': '卖出') + ' ' + fmtUSD(biggest.sizeUsd),
'来源 ' + (biggest.source || '成交') + '，价格 $' + biggest.price +
(relVol!== null? '，占24h成交额 ' + (relVol * 100).toFixed(2) + '%': ''),
biggest.sizeUsd, 1000000);
}
var lb = num(large.largeBuyUsd), ls = num(large.largeSellUsd);
if (lb!== null && ls!== null && lb + ls > 0) {
var ratio = (lb - ls) / (lb + ls);
if (Math.abs(ratio) > 0.6 && Math.abs(lb - ls) > 500000) {
push('large_net_flow', '大额', 'warning', 60,
coin + ' 大单净' + (ratio > 0? '流入': '流出') + ' ' + fmtUSD(Math.abs(lb - ls)),
'大单买卖比显著失衡（净额占比 ' + Math.abs(ratio * 100).toFixed(0) + '%）', lb - ls, 500000);
}
}
}
(input.positionChanges || []).forEach(function (pc) {
var before = num0(pc.beforeUsd), after = num0(pc.afterUsd);
var delta = after - before;
var pct = before!== 0? Math.abs(delta) / Math.abs(before) * 100: (after!== 0? 100: 0);
if (Math.abs(delta) >= 500000 && pct >= 50) {
push('position_mutation', '持仓突变', Math.abs(delta) >= 5000000? 'critical': 'warning',
Math.abs(delta) >= 5000000? 88: 68,
(pc.coin || coin) + ' 大户持仓突变 ' + fmtUSD(delta),
shortAddress(pc.address || '') + ' 敞口 ' + fmtUSD(before) + ' → ' + fmtUSD(after) +
'（变化 ' + pct.toFixed(0) + '%）', delta, 500000);
}
});
var oiChange = num(f.oiChange1hPct);
if (oiChange!== null && Math.abs(oiChange) > 3) {
push('oi_surge', '持仓突变', Math.abs(oiChange) > 8? 'critical': 'warning',
Math.abs(oiChange) > 8? 85: 62,
coin + ' 持仓量1h' + (oiChange > 0? '激增': '骤降') + ' ' + fmtPctPoints(oiChange),
oiChange > 0? '新资金进场，趋势可能加速或反转蓄势': '资金快速离场/被动平仓，波动可能放大',
oiChange, 3);
}
/* 扣 11% 年化基准：|年化-11|>50 个百分点（>61% 或 <-39%）才极端，>150 为 critical */
var fundDev = num(f.fundingAnnualizedPct) !== null?
f.fundingAnnualizedPct - FUNDING_BASELINE_ANNUAL_PCT: null;
if (fundDev !== null && Math.abs(fundDev) > 50) {
push('funding_extreme', '费率极端', Math.abs(fundDev) > 150? 'critical': 'warning',
Math.abs(fundDev) > 150? 86: 64,
coin + ' 资金费率极端（年化 ' + fmtPctPoints(f.fundingAnnualizedPct, 0) +
'，偏离11%基准 ' + fmtPctPoints(fundDev, 0) + '）',
fundDev > 0? '多头拥挤、持仓成本高，警惕多杀多': '空头拥挤，警惕逼空',
f.fundingAnnualizedPct, FUNDING_BASELINE_ANNUAL_PCT + (fundDev > 0? 50: -50));
}
if (klines.length >= 7 && num(f.cvdDeltaRatio6h)!== null) {
var base = klines[klines.length - 7].c;
var p6 = base? (klines[klines.length - 1].c - base) / base * 100: 0;
if (Math.abs(p6) > 1 && Math.sign(p6)!== Math.sign(f.cvdDeltaRatio6h) && Math.abs(f.cvdDeltaRatio6h) > 0.05) {
push('price_flow_divergence', '价格资金背离', 'warning', 66,
coin + ' 价格与资金背离',
'6h价格' + fmtPctPoints(p6) + '，但主动买卖净额方向相反（CVD比 ' +
fmtPctPoints(f.cvdDeltaRatio6h * 100, 1) + '），' + (p6 > 0? '上涨缺乏买盘支撑': '下跌中有人接盘'),
p6, 1);
}
}
if (num(f.orderBookImbalance)!== null && Math.abs(f.orderBookImbalance) > 0.6) {
push('book_imbalance', '盘口', 'info', 40,
coin + ' 盘口' + (f.orderBookImbalance > 0? '买盘': '卖盘') + '显著占优',
'盘口失衡度 ' + f.orderBookImbalance.toFixed(2) + '（-1~1），注意挂单可撤销',
f.orderBookImbalance, 0.6);
}
if (cons &&!cons.error && cons.divergenceIndex > 60 && cons.holders >= 5) {
push('smart_divergence', '共识分歧', 'info', 45,
coin + ' 聪明钱分歧高（分歧指数 ' + cons.divergenceIndex + '）',
'人数方向与金额方向不一致：' + cons.longCount + '多/' + cons.shortCount +
'空，净仓位 ' + fmtUSD(cons.netUsd) + '，跟随需谨慎', cons.divergenceIndex, 60);
}
var volNow = atrPct(klines, 6), volBase = klines.length > 6? atrPct(klines.slice(0, -6), 24): null;
if (volNow!== null && volBase && volNow > volBase * 2 && volNow > 0.8) {
push('volatility_spike', '波动', 'warning', 63,
coin + ' 波动率突增',
'近6h ATR ' + volNow.toFixed(2) + '%，为此前均值 ' + (volNow / volBase).toFixed(1) + ' 倍',
volNow, volBase * 2);
}
if (num(f.fearGreed)!== null && (f.fearGreed <= 15 || f.fearGreed >= 85)) {
push('sentiment_extreme', '情绪', 'info', 42,
'市场情绪极端（恐慌贪婪 ' + f.fearGreed + '）',
f.fearGreed <= 15? '极度恐慌区，历史上常对应阶段底部区域但可继续超跌': '极度贪婪区，追高风险大',
f.fearGreed, f.fearGreed <= 15? 15: 85);
}
var order = { critical: 0, warning: 1, info: 2};
list.sort(function (a, b) { return order[a.level] - order[b.level] || b.severityScore - a.severityScore;});
/* 空结果区分无数据 vs 无异动：status='no_data'|'no_anomaly'|'anomalies' */
var hasData = input.hasData !== undefined? !!input.hasData
: !!((f && Object.keys(f).some(function (k) { return f[k] !== null && f[k] !== undefined; })) ||
large.length || klines.length || (cons && !cons.error) ||
(input.positionChanges && input.positionChanges.length) ||
(input.events && input.events.length));
list.hasData = hasData;
list.status = list.length? 'anomalies': hasData? 'no_anomaly': 'no_data';
list.dataStatus = list.status;
list.note = list.length? '检测到 ' + list.length + ' 项异动'
: hasData? '有数据但未检测到超过阈值的异动'
: '无数据：输入均未返回，无法判断有无异动（不是无异动）';
return list;
}

/* ---------- 市场状态（纯） ---------- */
function marketRegimeFromData(input) {
input = input || {};
var coin = normalizeCoin(input.symbol) || 'BTC';
var klines = input.klines || [];
var ticker = input.ticker || null;
var fng = input.fearGreed || null;
if (!klines.length &&!ticker) {
return unavailable(coin + ' 行情暂不可用，无法判定市场状态', 'Hyperliquid',
{ symbol: coin, disclaimer: DISCLAIMER});
}
var closes = klines.map(function (k) { return k.c;});
var price = ticker? ticker.price: (closes.length? closes[closes.length - 1]: null);
var ema20 = closes.length >= 20? ema(closes.slice(-60), 20): null;
var ema50 = closes.length >= 50? ema(closes, 50): null;
var slopePct = (ema20!== null && ema50!== null && price)? (ema20 - ema50) / price * 100: null;
var vol = atrPct(klines, 14);
var rsiVal = rsi(closes, 14);
var tags = [], regime, regimeZh;
var highVol = vol!== null && vol > 2.5;
if (highVol) tags.push('高波动');
if (slopePct!== null && slopePct > 1) { regime = 'trend_up'; regimeZh = '趋势上行'; tags.push('趋势上行');}
else if (slopePct!== null && slopePct < -1) { regime = 'trend_down'; regimeZh = '趋势下行'; tags.push('趋势下行');}
else { regime = 'range'; regimeZh = '震荡整理'; tags.push('震荡');}
if (highVol && Math.abs(slopePct || 0) <= 1) { regime = 'high_volatility'; regimeZh = '高波动震荡';}
var fngValue = fng? num(fng.value): null;
if (fngValue!== null && fngValue <= 20) tags.push('极端恐惧');
if (fngValue!== null && fngValue >= 80) tags.push('极端贪婪');
if (rsiVal!== null && rsiVal >= 70) tags.push('RSI超买');
if (rsiVal!== null && rsiVal <= 30) tags.push('RSI超卖');
var levels = swingLevels(klines);
var watch = [];
if (levels.support) watch.push('下方最近支撑约 $' + levels.support + '（近100根K线现价下方最近低点）');
if (levels.resistance) watch.push('上方最近阻力约 $' + levels.resistance + '（近100根K线现价上方最近高点）');
if (regime === 'trend_up') watch.push('趋势上行中关注回调是否守住 EMA20 与资金费率是否过热');
if (regime === 'trend_down') watch.push('趋势下行中关注反弹至 EMA20 的抛压与恐慌盘是否出清');
if (regime === 'range') watch.push('震荡中关注区间上下沿突破与量能变化，区间内追涨杀跌性价比低');
if (highVol) watch.push('高波动：缩小仓位、放宽止损距离或等待波动收敛');
if (fngValue!== null && fngValue <= 20) watch.push('极端恐惧：关注聪明钱是否开始逆势建仓');
if (fngValue!== null && fngValue >= 80) watch.push('极端贪婪：关注资金费率与大单出货信号');
return {
symbol: coin, regime: regime, regimeZh: regimeZh, tags: tags,
price: price, change24hPct: ticker? ticker.change24hPct: null,
atrPct: vol, trendStrength: slopePct, ema20: ema20, ema50: ema50, rsi: rsiVal,
fearGreed: fngValue, fearGreedZh: fng? fng.labelZh: null,
levels: levels, watchPoints: watch,
principle: '4h K线 EMA20/EMA50 排列与间距判趋势，ATR% 判波动，RSI/恐慌贪婪判极端；规则判定非预测',
disclaimer: DISCLAIMER, source: 'Hyperliquid+alternative.me', updatedAt: Date.now()
};
}

/* ---------- 中文简报（纯） ---------- */
function briefingFromData(input) {
input = input || {};
var symbols = (input.symbols && input.symbols.length? input.symbols: ['BTC', 'ETH', 'SOL'])
.map(normalizeCoin).filter(Boolean).slice(0, 5);
var tickers = input.tickers || [];
var fng = input.fearGreed || null;
var items = input.items || [];
var events = input.events || [];
var bySym = {};
tickers.forEach(function (t) { bySym[t.symbol] = t;});
var movers = tickers.filter(function (t) { return!t.isDelisted && t.volume24hUsd > 1e7;})
.sort(function (a, b) { return Math.abs(b.change24hPct || 0) - Math.abs(a.change24hPct || 0);}).slice(0, 3);
var what = [];
symbols.forEach(function (sym) {
var t = bySym[sym];
if (t) what.push(sym + ' $' + t.price + '（24h ' + fmtPctPoints(t.change24hPct) +
'，成交额 ' + fmtUSD(t.volume24hUsd) + '，OI ' + fmtUSD(t.openInterestUsd) + '）');
});
if (movers.length) what.push('异动币种：' + movers.map(function (t) {
return t.symbol + ' ' + fmtPctPoints(t.change24hPct);
}).join('、'));
if (fng && num(fng.value)!== null) what.push('恐慌贪婪指数 ' + fng.value + '（' + fng.labelZh + '）');
var who = [], risk = [], levels = [];
items.forEach(function (it) {
var s = it.signal;
if (s &&!s.error) {
who.push(it.symbol + ' 信号' + s.direction + '（评分' + s.score + '，置信度' + s.confidence + '）：' + s.reason);
if (s.levels && (s.levels.support || s.levels.resistance)) {
levels.push(it.symbol + ' 支撑 ' + (s.levels.support? '$' + s.levels.support: '--') +
' / 阻力 ' + (s.levels.resistance? '$' + s.levels.resistance: '--'));
}
if (s.riskLevel === '高') risk.push(it.symbol + ' 风险等级高（波动/费率极端）');
} else who.push(it.symbol + ' 信号暂不可用');
(it.anomalies || []).forEach(function (a) {
if (a.level!== 'info') risk.push(a.title + '：' + a.detail);
});
});
var notable = events.filter(function (e) { return e.level === 'critical' || e.level === 'warning';}).slice(0, 5);
if (notable.length) who.push('大户异动：' + notable.map(function (e) { return e.textZh;}).join('；'));
if (!risk.length) risk.push('未检测到警告级异动；仍需注意杠杆与强平风险');
var sections = {
what: what.join('；') || '行情数据暂不可用',
who: who.join('；') || '聪明钱/信号数据暂不可用',
risk: risk.join('；'),
levels: levels.join('；') || '关键价位暂不可用'
};
var headline = symbols.map(function (sym) {
var it = items.filter(function (x) { return x.symbol === sym;})[0];
return it && it.signal &&!it.signal.error? sym + it.signal.direction: sym + '暂不可用';
}).join('，');
var text = '' + headline + '\n发生了什么：' + sections.what +
'\n谁在动：' + sections.who + '\n风险在哪：' + sections.risk +
'\n盯什么价位：' + sections.levels + '\n（' + DISCLAIMER + '）';
return {
title: '盘面简报', headline: headline, generatedAt: Date.now(), text: text,
sections: sections,
items: items.map(function (it) { return { symbol: it.symbol, signal: it.signal, anomalies: it.anomalies};}),
fearGreed: fng && num(fng.value)!== null? { value: fng.value, labelZh: fng.labelZh}: null,
source: 'Hyperliquid+Binance现货+alternative.me 真实数据',
disclaimer: DISCLAIMER, updatedAt: Date.now()
};
}

/* ---------- 信号复盘（纯） ---------- */
/**
* reviewFromHistory(history, klinesBySymbol, opts?) opts:{horizonHours=4,now}
* 命中：偏多/偏空 horizon 后同向>0.1%，中性 |变动|<0.5%。
* 含 byDirection/bySymbol/byScoreBucket 与平均方向收益。
*/
function reviewFromHistory(history, klinesBySymbol, opts) {
opts = opts || {};
var horizonHours = Math.max(0.25, num(opts.horizonHours) || 4);
var now = num(opts.now) || Date.now();
history = Array.isArray(history)? history: [];
klinesBySymbol = klinesBySymbol || {};
var samples = history.map(function (s) {
var target = s.time + horizonHours * 3600e3;
var klines = klinesBySymbol[s.symbol] || [];
var exit = null;
for (var i = 0; i < klines.length; i++) if (klines[i].t >= target) { exit = klines[i].c; break;}
var matured = exit!== null && target <= now;
var rawReturn = matured && s.price? (exit - s.price) / s.price * 100: null;
var signed = rawReturn === null? null
: s.direction === '偏空'? -rawReturn: s.direction === '偏多'? rawReturn: -Math.abs(rawReturn);
var hit = rawReturn === null? null
: s.direction === '中性'? Math.abs(rawReturn) < 0.5: signed > 0.1;
return {
signalId: s.id, time: s.time, symbol: s.symbol, direction: s.direction,
score: s.score, confidence: s.confidence, entryPrice: s.price,
exitPrice: matured? exit: null, horizonHours: horizonHours,
returnPct: rawReturn, signedReturnPct: signed, hit: hit,
status: matured? 'matured': 'pending'
};
});
var maturedSamples = samples.filter(function (s) { return s.status === 'matured';});
function bucketStats(sub) {
var hits = sub.filter(function (s) { return s.hit;}).length;
return {
total: sub.length, hits: hits,
hitRate: sub.length? hits / sub.length: null,
avgSignedReturnPct: sub.length
? sub.reduce(function (sum, x) { return sum + (x.signedReturnPct || 0);}, 0) / sub.length: null
};
}
var byDirection = {}, bySymbol = {}, byScoreBucket = {};
['偏多', '偏空', '中性'].forEach(function (d) {
byDirection[d] = bucketStats(maturedSamples.filter(function (s) { return s.direction === d;}));
});
maturedSamples.forEach(function (s) { (bySymbol[s.symbol] = bySymbol[s.symbol] || []).push(s);});
Object.keys(bySymbol).forEach(function (sym) { bySymbol[sym] = bucketStats(bySymbol[sym]);});
[['强信号|score|≥40', function (s) { return Math.abs(num0(s.score)) >= 40;}],
['中信号15≤|score|<40', function (s) { return Math.abs(num0(s.score)) >= 15 && Math.abs(num0(s.score)) < 40;}],
['弱信号|score|<15', function (s) { return Math.abs(num0(s.score)) < 15;}]].forEach(function (pair) {
byScoreBucket[pair[0]] = bucketStats(maturedSamples.filter(pair[1]));
});
var overall = bucketStats(maturedSamples);
return {
total: samples.length, matured: maturedSamples.length,
pending: samples.length - maturedSamples.length,
hits: overall.hits, hitRate: overall.hitRate,
avgReturnPct: overall.avgSignedReturnPct,
horizonHours: horizonHours, byDirection: byDirection,
bySymbol: bySymbol, byScoreBucket: byScoreBucket, samples: samples,
backtestFields: 'samples 含 signalId/time/symbol/direction/score/entryPrice/exitPrice/returnPct/hit，可对接 CopyTrade.backtest',
note: '命中定义：偏多/偏空为 horizon 后价格同向变动>0.1%，中性为变动<0.5%；样本来自本机记录，样本少时命中率无统计意义',
disclaimer: DISCLAIMER, source: '本机信号记录+Hyperliquid K线', updatedAt: now
};
}


/* ---------------- 导出 ---------------- */
var SmartMoney = {
getLeaderboard: getLeaderboard,
getSmartActivity: getSmartActivity,
pickSmartPool: pickSmartPool,
getAddressProfile: getAddressProfile,
getWhaleMarkers: getWhaleMarkers,
getConsensus: getConsensus,
getLiquidationHeatmap: getLiquidationHeatmap,
getSmartPoolReport: getSmartPoolReport,
getHLRealLiquidation: getHLRealLiquidation,
getHLRealCached: getHLRealCached,
classifyAddress: classifyAddress,
watchlist: { list: watchlistList, add: watchlistAdd, remove: watchlistRemove},
checkAlerts: checkAlerts,
exportWatchlist: exportWatchlist,
importWatchlist: importWatchlist,
intelligence: Intelligence,
agent: agent,
// v3 异动流 / 共识 / 画像模型 / 排行榜 / 资金流
createEventStream: createEventStream,
makeMovementEvent: makeMovementEvent,
gradeMovementEvent: gradeMovementEvent,
pollMovementStream: pollMovementStream,
startMovementStream: startMovementStream,
movementStream: defaultStream,
computeConsensus: computeConsensus,
createConsensusTracker: createConsensusTracker,
whaleFlowStats: whaleFlowStats, swingLevels: swingLevels,
fundingFactorScore: fundingFactorScore,
FUNDING_BASELINE_ANNUAL_PCT: FUNDING_BASELINE_ANNUAL_PCT,
buildAddressProfileModel: buildAddressProfileModel,
rankLeaderboard: rankLeaderboard,
fundFlowSeries: fundFlowSeries,
getFundFlowSeries: getFundFlowSeries,
liquidationDistribution: liquidationDistribution,
version: '3.14',
_test: { postInfo: postInfo, validatePostInfoBody: validatePostInfoBody },
// 工具
isValidAddress: isValidAddress,
shortAddress: shortAddress,
fmtUSD: fmtUSD,
dirToZh: dirToZh
};

var CRSmart = {
getLeaderboard: function (limit, opts) {
return getLeaderboard(limit, opts).then(function (rows) {
if (rows.error) throw new Error(rows.message || '排行榜暂不可用');
return rows;
});
},
getAddressProfile: function (address) {
return getAddressProfile(address).then(function (p) {
if (p.error) throw new Error(p.message || '地址画像暂不可用');
return p;
});
},
getWhaleMarkers: getWhaleMarkers,
getSmartActivity: getSmartActivity,
getWatchlist: watchlistList,
addWatch: function (address, note) {
var r = watchlistAdd(address, note);
if (r && r.error) throw new Error(r.message);
return r;
},
removeWatch: watchlistRemove,
isWatched: function (address) {
var addr = normalizeAddress(address);
return!!addr && watchlistList().some(function (e) { return e.address === addr;});
},
checkWatchedMovements: function () {
return checkAlerts({ minUsd: 0}).then(function (alerts) {
alerts.forEach(function (a) { a.note = a.label;});
return alerts;
});
},
isValidAddress: isValidAddress,
shortAddress: shortAddress,
fmtUSD: fmtUSD,
fmtPct: function (roi) { return fmtPctPoints(num0(roi) * 100, 1);},
fmtPrice: function (v) {
var n = num0(v);
if (n === 0) return '0';
return Math.abs(n) >= 1? n.toLocaleString('en-US', { maximumFractionDigits: 2}): n.toPrecision(4);
},
dirToZh: dirToZh
};

global.SmartMoney = SmartMoney;
global.Intelligence = Intelligence;
global.CRSmart = CRSmart;
if (typeof module!== 'undefined' && module.exports) module.exports = SmartMoney;
})(typeof window!== 'undefined'? window: globalThis);
