'use strict';
/* v3.63 app.js 修复验证：熔断状态机抽纯逻辑 mock 时间跑，其余静态断言。
   不发真实请求、不碰密钥。 */
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'app.js'), 'utf8');
let pass = 0, fail = 0;
function ok(name, cond) {
  if (cond) { pass++; } else { fail++; console.log('FAIL', name); }
}
function has(name, needle) { ok(name, src.indexOf(needle) >= 0); }

/* ── 1 外部AI熔断状态机（抽取纯逻辑） ── */
const m = src.match(/\/\*EXTAI_BREAKER_START\*\/([\s\S]*?)\/\*EXTAI_BREAKER_END\*\//);
ok('熔断纯逻辑标记存在', !!m);
const B = new Function(m[1] +
  '; return { extAiBreakerNew, extAiBreakerDecision, extAiBreakerFail,' +
  ' extAiBreakerSuccess, extAiBreakerReset };')();
const T0 = 1700000000000, MIN = 60000;
let st = B.extAiBreakerNew();
ok('初始自动放行', B.extAiBreakerDecision(st, T0, false).allow === true);
/* 402 硬封禁6h + toast写明余额不足且只一次 */
let f = B.extAiBreakerFail(st, 402, T0, false);
ok('402封禁6小时', f.mins === 360 && st.blockedUntil === T0 + 360 * MIN);
ok('402 toast写明余额不足', !!f.toast && f.toast.indexOf('余额不足') >= 0);
ok('封禁期自动拒绝', B.extAiBreakerDecision(st, T0 + MIN, false).allow === false);
ok('封禁期手动可试一次', (() => {
  const d = B.extAiBreakerDecision(st, T0 + MIN, true);
  return d.allow === true && d.trial === true;
})());
ok('6小时后自动恢复', B.extAiBreakerDecision(st, T0 + 361 * MIN, false).allow === true);
/* 手动试失败重新封禁并再提示；成功清封禁 */
f = B.extAiBreakerFail(st, 402, T0 + 2 * MIN, true);
ok('手动试失败重新封禁6h', st.blockedUntil === T0 + 362 * MIN);
ok('手动试失败再提示一次', !!f.toast);
B.extAiBreakerSuccess(st);
ok('成功清封禁', st.blockedUntil === 0 &&
  B.extAiBreakerDecision(st, T0, false).allow === true);
/* 401/403 文案 */
st = B.extAiBreakerNew();
f = B.extAiBreakerFail(st, 401, T0, false);
ok('401封禁6h文案密钥无效或无权限', f.mins === 360 &&
  f.toast.indexOf('密钥无效或无权限') >= 0 && f.toast.indexOf('401') >= 0);
st = B.extAiBreakerNew();
f = B.extAiBreakerFail(st, 403, T0, false);
ok('403封禁6h', f.mins === 360 && f.toast.indexOf('403') >= 0);
/* 429 退避 5→10→20→40→60→60，自动不弹toast、手动弹 */
st = B.extAiBreakerNew();
const seq429 = [5, 10, 20, 40, 60, 60].map((_, i) =>
  B.extAiBreakerFail(st, 429, T0 + i * 100 * MIN, false).mins);
ok('429退避5/10/20/40/60封顶', JSON.stringify(seq429) === '[5,10,20,40,60,60]');
st = B.extAiBreakerNew();
ok('429自动失败不弹toast', B.extAiBreakerFail(st, 429, T0, false).toast === null);
ok('429手动失败弹toast', !!B.extAiBreakerFail(st, 429, T0, true).toast);
/* 5xx/网络退避 1→2→4→8→16→30→30 */
st = B.extAiBreakerNew();
const seqNet = [500, 502, 0, 503, 0, 500, 0].map((code, i) =>
  B.extAiBreakerFail(st, code, T0 + i * 100 * MIN, false).mins);
ok('5xx/网络退避1..30封顶', JSON.stringify(seqNet) === '[1,2,4,8,16,30,30]');
/* 改配置清封禁（reset） */
B.extAiBreakerFail(st, 402, T0, false);
B.extAiBreakerReset(st);
ok('reset清封禁与计数', st.blockedUntil === 0 && st.fails429 === 0 &&
  st.failsNet === 0 && st.cfgSig === '');
/* externalAI 接线：手动/自动区分、inflight合并、保存配置清封禁 */
has('手动提问 manual:true', "externalAI(q, { manual: true })");
has('润色按钮 manual:true', "bugReportText(), { manual: true })");
has('modelExplain默认自动', 'externalAI(q, { manual: !!manual })');
has('自动封禁直接返回不发请求', 'if (!dec.allow) return null;');
has('inflight同问题合并', 'if (extAiBreaker.inflightQ === q) return extAiBreaker.inflight;');
has('配置变更清封禁', 'extAiBreaker.cfgSig !== sig');
ok('保存+清除配置都清封禁', (src.match(/resetExtAiBreaker\(\);/g) || []).length >= 2);
ok('熔断代码不输出密钥', !/toast\([^)]*c\.key/.test(src) &&
  src.indexOf("console.log(c.key") < 0);

/* ── 2 extremeScanOne 排除形成中 + oiChangePct透传 + 山寨做多向 ── */
has('extreme排除形成中末根', 'var cs = csAll.length > 1 ? csAll.slice(0, -1) : csAll;');
has('normTicker透传oiChangePct',
  "oiChangePct: num(pick(raw, ['oiChangePct', 'openInterestChangePct', 'oiChangePercent']))");
has('共振山寨做多向👀风险提示', "altLongE ? '👀风险提示'");
has('插针山寨做多向👀风险提示', "altLongW ? '👀风险提示'");
ok('共振▲做多只在山寨守卫之后',
  src.indexOf("altLongE ? '👀风险提示'") >= 0 &&
  src.indexOf("altLongE ? '👀风险提示'") <
    src.indexOf(": ai.dir === '做多' ? '▲做多'"));
ok('插针▲做多只在山寨守卫之后',
  src.indexOf("(altLongW ? '👀风险提示' : sig.dir === '做多' ? '▲做多'") >= 0);
has('主流白名单沿用MAINSTREAM_WICK', 'var MAINSTREAM_WICK = { BTC: 1, ETH: 1, SOL: 1 };');

/* ── 3 wick/extreme ok/fail 统计 ── */
has('wick scanOk/scanFail', 'wickState.scanOk = okN; wickState.scanFail = failN;');
has('extreme scanOk/scanFail', 'extremeState.scanOk = okN; extremeState.scanFail = failN;');
has('wick scanNote含成功失败数', "' 个、失败 ' + failN + ' 个'");
ok('失败结论不完整明示x2（wick+extreme scanNote）',
  (src.match(/数据失败，本轮结论不完整/g) || []).length >= 2);
ok('结论区失败明示x2', (src.match(/结论不完整，失败的币不能当作/g) || []).length >= 2);
has('wick行情未就绪重渲染', "if (state.view === 'wick') renderWick(); return;");
has('extreme行情未就绪重渲染', "if (state.view === 'extreme') renderExtreme(); return;");
has('wick K线不足算失败', 'if (resW.bars >= 30) okN++; else failN++;');
has('extreme K线不足算失败', 'if (resE.bars >= 30) okN++; else failN++;');

/* ── 4 cycleFetch 超时+finally+核心缺失不锁 ── */
has('cycle AbortController 10秒', 'ctrlC.abort(); }, 10000)');
has('cycle finally复位loading', '} finally { cycleState.loading = false; }');
has('cycle核心指标判定', "['mvrv', 'puell', 'mayer', 'fng'].every");
has('cycle缓存须核心齐全才用6h', 'cycleCoreOk(cached.items)');
has('cycle核心缺失明示不锁缓存', '核心指标有缺失，不锁6小时缓存');
has('恐惧贪婪10秒超时', "rej(new Error('恐惧贪婪请求超时10秒'))");
ok('cycle旧版some有值就锁缓存已删',
  src.indexOf('cached.items.some(function (x) { return x.value != null; })') < 0);

/* ── 5 chartCache 存最长/按limit命中 ── */
has('chartCacheHit按limit判定', 'cc.n >= limit || (cc.reqLimit || 0) >= limit');
has('chartCachePut保留更长', 'old.reqLimit = Math.max(old.reqLimit || 0, reqLimit || 0); return;');
has('launchFetchCandles走chartFetch', 'return chartFetch(sym, period, limit, ttlMs);');
has('loadChart按500根取', 'chartFetch(sym, per, 500, 30000, hint)');
has('hunt按200根取', "chartFetch(sym, '1h', 200, 300000)");
has('在途根数不够等后补拉', 'if (inf && (inf.limit || 0) >= limit) return inf.promise;');
ok('旧版只按币|周期命中已删',
  src.indexOf('if (cc && cc.raw && Date.now() - cc.at < ttlMs)') < 0 &&
  src.indexOf('if (cc && Date.now() - cc.at < 30000) raw = cc.raw;') < 0);
/* chartCacheHit/Put 纯逻辑抽取验证（mock normCandles） */
const cm = src.match(/function chartRawCount[\s\S]*?\n}\nfunction chartFetch/);
ok('chartCache函数可抽取', !!cm);
const chartCache = {};
const C = new Function('chartCache', 'normCandles',
  cm[0].replace(/\nfunction chartFetch$/, '') +
  '; return { chartCachePut, chartCacheHit };')(
  chartCache, raw => raw);
chartCache['AKE|15m'] = { at: Date.now(), raw: new Array(120), n: 120, reqLimit: 120 };
ok('120根缓存不喂160根需求', C.chartCacheHit('AKE|15m', 160, 300000) === null);
ok('120根缓存可喂120根需求', !!C.chartCacheHit('AKE|15m', 120, 300000));
C.chartCachePut('AKE|15m', new Array(160), 160);
ok('写入160根后可喂160', !!C.chartCacheHit('AKE|15m', 160, 300000));
C.chartCachePut('AKE|15m', new Array(120), 120);
ok('短写入不覆盖长缓存', chartCache['AKE|15m'].n === 160);
C.chartCachePut('NEW|1h', new Array(40), 200);
ok('请求200只拿到40=就这么多，不反复重拉',
  !!C.chartCacheHit('NEW|1h', 200, 300000));
chartCache['OLD|1h'] = { at: Date.now() - 400000, raw: new Array(200), n: 200, reqLimit: 200 };
ok('过期缓存不命中', C.chartCacheHit('OLD|1h', 200, 300000) === null);

console.log('test-v363-app: ' + pass + ' pass, ' + fail + ' fail');
process.exit(fail ? 1 : 0);
