/* v3.63 网络噪声修复断言（GitHub Issue #1）：静态 + 纯逻辑 + mock，
 * 不发任何真实外部请求（fetch/WebSocket 全部桩替换）。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
let passed = 0;
function check(name, fn) { fn(); passed++; console.log('ok - ' + name); }
async function acheck(name, fn) { await fn(); passed++; console.log('ok - ' + name); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const src = f => fs.readFileSync(path.join(__dirname, '..', 'js', f), 'utf8');

/* ── fetch 桩：fill.test 挂起可控，其余立即成功；记录全部调用 ── */
const fetchCalls = [];
let fillResolvers = [];
global.fetch = function (url) {
  fetchCalls.push(String(url));
  if (String(url).includes('fill.test'))
    return new Promise(res => fillResolvers.push(() =>
      res({ ok: true, status: 200, json: async () => ({}), text: async () => '{}',
        headers: { get: () => null } })));
  return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: 1 }),
    text: async () => '{"ok":1}', headers: { get: () => null } });
};
function releaseFillers() { const rs = fillResolvers; fillResolvers = []; rs.forEach(f => f()); }

const Data = require('../js/data.js');
const T = Data._test;
const Analysis = require('../js/analysis.js');
const CR314 = require('../js/v314.js');
const CRWS = require('../js/ws.js');

(async function main() {
  /* ── 1. data.js：429 strikes 成功只减 1 + 按时间衰减 ── */
  check('429 strikes 成功只减1不清零，退避不回第一档', () => {
    const url = 'https://strikes.test/api', key = T.gateKey(url, {}), t0 = Date.now();
    assert.strictEqual(T.gateOnError(key, url, 429, null, t0).strikes, 1);
    assert.strictEqual(T.gateOnError(key, url, 429, null, t0 + 1000).strikes, 2);
    assert.strictEqual(T.gateOnError(key, url, 429, null, t0 + 2000).strikes, 3);
    T.gateOnSuccess(key, url, {}, 0, t0 + 3000); // 成功：3 -> 2（不清零）
    const r = T.gateOnError(key, url, 429, null, t0 + 4000);
    assert.strictEqual(r.strikes, 3, '成功后 strikes 应为2，再限流=3，不是清零后的1');
    assert.ok(r.pausedMs >= 120000, '第三档退避>=120s，实际 ' + r.pausedMs);
  });
  check('429 strikes 按时间衰减（每10分钟减1档）', () => {
    const url = 'https://timedecay.test/api', key = T.gateKey(url, {}), t0 = Date.now();
    T.gateOnError(key, url, 429, null, t0);
    assert.strictEqual(T.gateOnError(key, url, 429, null, t0 + 1000).strikes, 2);
    const r = T.gateOnError(key, url, 429, null, t0 + 21 * 60000); // 衰减2档后重新计
    assert.strictEqual(r.strikes, 1);
  });

  /* ── 1b. data.js：gateRun 出队重检，排队期间被暂停/黑名单本地拒绝 ── */
  await acheck('排队期间主机被429暂停：出队本地拒绝，不发出', async () => {
    fetchCalls.length = 0;
    const fillers = [];
    for (let i = 0; i < 6; i++) fillers.push(T.fetchJson('https://fill.test/a?i=' + i, {}, 5000, 'Fill'));
    await sleep(20); // 6 个槽位占满
    const queued = T.fetchJson('https://queued.test/api', {}, 5000, 'Queued');
    const queuedOk = T.fetchJson('https://ok.test/api', {}, 5000, 'Ok');
    await sleep(20);
    T.gateOnError(T.gateKey('https://queued.test/api', {}), 'https://queued.test/api', 429, null, Date.now());
    releaseFillers();
    await Promise.all(fillers);
    await assert.rejects(queued, e => e.code === 'RATE_LIMITED' && e.blocked === 'paused' &&
      e.queuedBlocked === true && e.until > Date.now());
    assert.strictEqual(fetchCalls.filter(u => u.includes('queued.test')).length, 0,
      '被暂停主机的排队请求不得发出');
    assert.deepStrictEqual(await queuedOk, { ok: 1 }); // 未被暂停的排队请求照常执行
    assert.strictEqual(fetchCalls.filter(u => u.includes('ok.test')).length, 1);
  });
  await acheck('排队期间参数被400黑名单：出队本地拒绝，不发出', async () => {
    fetchCalls.length = 0;
    const fillers = [];
    for (let i = 0; i < 6; i++) fillers.push(T.fetchJson('https://fill.test/b?i=' + i, {}, 5000, 'Fill'));
    await sleep(20);
    const blUrl = 'https://bl.test/api/v3/klines?symbol=FOOUSDT';
    const queued = T.fetchJson(blUrl, {}, 5000, 'BL');
    await sleep(20);
    T.gateOnError(T.gateKey(blUrl, {}), blUrl, 400, null, Date.now());
    releaseFillers();
    await Promise.all(fillers);
    await assert.rejects(queued, e => e.code === 'BLACKLISTED' && e.blocked === 'blacklist' &&
      e.queuedBlocked === true);
    assert.strictEqual(fetchCalls.filter(u => u.includes('bl.test')).length, 0);
  });
  check('data.js 静态：出队重检与本地拦截不喂 gateOnError', () => {
    const s = src('data.js');
    assert.ok(s.includes("queuedOnly: true") && s.includes('queuedBlocked'));
    assert.ok(s.includes('err.status && !err.blocked'));
    assert.ok(s.includes('(gatePause[host].strikes || 0) - 1'));
  });

  /* ── 2. analysis.js：MEXC/Gate 400 豁免 + 外部 AI 402 只记一组 ── */
  check('isExpectedPairMiss 只豁免 MEXC klines/Gate candlesticks 的400', () => {
    assert.strictEqual(Analysis.isExpectedPairMiss('https://api.mexc.com/api/v3/klines?symbol=FOOUSDT', 400), true);
    assert.strictEqual(Analysis.isExpectedPairMiss('https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=FOO_USDT', 400), true);
    assert.strictEqual(Analysis.isExpectedPairMiss('https://api.mexc.com/api/v3/klines?symbol=FOOUSDT', 500), false);
    assert.strictEqual(Analysis.isExpectedPairMiss('https://api.mexc.com/api/v3/ticker/24hr', 400), false);
    assert.strictEqual(Analysis.isExpectedPairMiss('https://api.binance.com/api/v3/klines?symbol=FOOUSDT', 400), false);
    assert.strictEqual(Analysis.isExpectedPairMiss('https://api.gateio.ws/api/v4/spot/tickers', 400), false);
  });
  check('isExternalAi402 识别外部AI、放过非AI的402', () => {
    assert.strictEqual(Analysis.isExternalAi402('https://api.deepseek.com/chat/completions', 402), true);
    assert.strictEqual(Analysis.isExternalAi402('https://custom.example.com/v1/chat/completions', 402), true);
    assert.strictEqual(Analysis.isExternalAi402('https://api.moonshot.cn/v1/models', 402), true);
    assert.strictEqual(Analysis.isExternalAi402('https://example.com/pay', 402), false);
    assert.strictEqual(Analysis.isExternalAi402('https://api.deepseek.com/chat/completions', 401), false);
  });
  check('BugStore：豁免400不记、402多主机只记一组、其他400照记', () => {
    const mem = {}; const storage = { getItem: k => (k in mem ? mem[k] : null),
      setItem: (k, v) => { mem[k] = String(v); }, removeItem: k => { delete mem[k]; } };
    const store = Analysis.createBugStore(storage);
    assert.strictEqual(store.record({ kind: 'api', module: '网络',
      message: '接口失败 HTTP 400：https://api.mexc.com/api/v3/klines' }), null);
    assert.strictEqual(store.record({ kind: 'api', module: '网络',
      message: '接口失败 HTTP 400：https://api.gateio.ws/api/v4/spot/candlesticks' }), null);
    assert.strictEqual(store.list().length, 0);
    store.record({ kind: 'api', module: '网络',
      message: '接口失败 HTTP 400：https://api.binance.com/api/v3/klines' });
    assert.strictEqual(store.list().length, 1, '非豁免400照常记录');
    ['https://api.deepseek.com/chat/completions', 'https://api.openai.com/v1/chat/completions',
     'https://api.moonshot.cn/v1/chat/completions'].forEach(u =>
      store.record({ kind: 'api', module: '网络', message: '接口失败 HTTP 402：' + u }));
    const groups = store.list();
    assert.strictEqual(groups.length, 2, '402 三个主机只新增一组');
    const g402 = groups.find(g => g.message === Analysis.AI_402_MSG);
    assert.ok(g402 && g402.count === 3, '402 组计数=3');
  });

  /* ── 3. v314.js：RSS 退避纯函数 + 静态接线 ── */
  check('newsBackoffMs：429/403退避30~60分钟，Retry-After夹取', () => {
    assert.strictEqual(CR314.newsBackoffMs(429, null, 1), 30 * 60000);
    assert.strictEqual(CR314.newsBackoffMs(403, null, 2), 60 * 60000);
    assert.strictEqual(CR314.newsBackoffMs(429, CR314.parseRetryAfter('120'), 1), 30 * 60000);
    assert.strictEqual(CR314.newsBackoffMs(429, CR314.parseRetryAfter('2700'), 1), 45 * 60000);
    assert.strictEqual(CR314.newsBackoffMs(403, CR314.parseRetryAfter('7200'), 1), 60 * 60000);
    assert.strictEqual(CR314.newsBackoffMs(500, null, 3), 0);
    const now = Date.now();
    const ra = CR314.parseRetryAfter(new Date(now + 90000).toUTCString(), now);
    assert.ok(ra >= 88 && ra <= 90, 'HTTP-date Retry-After 解析，实际 ' + ra);
    assert.strictEqual(CR314.parseRetryAfter('garbage'), null);
    assert.strictEqual(CR314.NEWS_OK_INTERVAL_MS, 15 * 60000);
    assert.strictEqual(CR314.NEWS_TIMEOUT_MS, 8000);
  });
  check('v314 静态：r.ok/Retry-After/8秒超时/inflight/退避期零请求/15分钟间隔', () => {
    const s = src('v314.js');
    assert.ok(s.includes('if (!r.ok)'));
    assert.ok(s.includes("headers.get('retry-after')"));
    assert.ok(s.includes('AbortController') && s.includes('NEWS_TIMEOUT_MS'));
    assert.ok(s.includes('listingInflight') && s.includes('st.inflight'));
    assert.ok(s.includes('Date.now() < st.until'));
    assert.ok(/setInterval\(function \(\) \{ api\.refreshListings\(\); \}, NEWS_OK_INTERVAL_MS\)/.test(s));
  });

  /* ── 4. ws.js：稳定存活>=60秒才清零 ── */
  check('isStableConnection 纯判定', () => {
    const now = Date.now();
    assert.strictEqual(CRWS.STABLE_MS, 60000);
    assert.strictEqual(CRWS.isStableConnection(null, now), false);
    assert.strictEqual(CRWS.isStableConnection(now - 59999, now), false);
    assert.strictEqual(CRWS.isStableConnection(now - 60000, now), true);
  });
  function mockWsClass() {
    class MockWS {
      constructor(url) { this.url = url; this.readyState = 0; MockWS.instances.push(this);
        setTimeout(() => { this.readyState = 1; this.onopen && this.onopen(); }, 1); }
      send() {}
      close() { this.readyState = 3; if (this.onclose) this.onclose({ code: 1006 }); }
    }
    MockWS.instances = [];
    return MockWS;
  }
  const mids = JSON.stringify({ channel: 'allMids', data: { mids: { BTC: '97000' } } });
  await acheck('WS 短命连接：收到数据不清零，断开保留计数继续退避', async () => {
    const MockWS = mockWsClass();
    const client = CRWS.createClient({ WebSocketImpl: MockWS, flushMs: 10, noRaf: true,
      sources: { hyperliquid: true, binance: false }, watchdogMs: 60000,
      reconnect: { baseMs: 60000 } });
    client.subscribeAllMids(); client.start();
    await sleep(30);
    const st = client._sources.hyperliquid;
    st.consecutiveFails = 5; st.attempt = 3;
    const ws = MockWS.instances.find(w => w.url.includes('hyperliquid'));
    ws.onmessage({ data: mids }); // 连上推一帧：存活<<60秒
    assert.strictEqual(st.consecutiveFails, 5, '短命连接收到数据不得清零');
    assert.strictEqual(st.attempt, 3);
    ws.close(); // 抖动断开
    assert.strictEqual(st.consecutiveFails, 6, '断开保留计数并继续累加');
    assert.ok(st.attempt >= 3, 'attempt 保留并继续退避，实际 ' + st.attempt);
    assert.strictEqual(st.connectedAt, null);
    client.stop();
  });
  await acheck('WS 稳定存活后：收到数据清零，断开只记第1次', async () => {
    const MockWS = mockWsClass();
    const client = CRWS.createClient({ WebSocketImpl: MockWS, flushMs: 10, noRaf: true,
      sources: { hyperliquid: true, binance: false }, watchdogMs: 60000,
      reconnect: { baseMs: 60000, stableMs: 1 } }); // 测试压小稳定门槛
    client.subscribeAllMids(); client.start();
    await sleep(30);
    const st = client._sources.hyperliquid;
    st.consecutiveFails = 5; st.attempt = 3;
    const ws = MockWS.instances.find(w => w.url.includes('hyperliquid'));
    ws.onmessage({ data: mids });
    assert.strictEqual(st.consecutiveFails, 0, '稳定后收到数据清零');
    assert.strictEqual(st.attempt, 0);
    st.consecutiveFails = 5; st.attempt = 3;
    ws.close();
    assert.strictEqual(st.consecutiveFails, 1, '稳定连接断开先清零再记第1次');
    client.stop();
  });

  console.log('\n全部通过：' + passed + ' 项');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
