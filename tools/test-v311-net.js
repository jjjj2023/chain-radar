#!/usr/bin/env node
/* 链上雷达 v3.11 网络层自测：node tools/test-v311-net.js
 * 覆盖真机 v3.11 Bug（OKX 双域名连接失败各 49 次、aggTrades 400×12）：
 * 源级熔断打开/长暂停零网络/单探针恢复/失败重开递增/双域名不双刷、
 * 400 参数错不计熔断、aggTrades 400 跨主机同币黑名单、行情池失败退避、
 * 健康分与面板数据。全部离线 mock fetch。 */
'use strict';
const assert = require('assert');
const path = require('path');
const CRWS = require(path.join(__dirname, '..', 'js', 'ws.js'));
global.CRWS = CRWS;
const DataAPI = require(path.join(__dirname, '..', 'js', 'data.js'));
const T = DataAPI._test;

let passed = 0, failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('  ok -', name); }
  catch (e) { failed++; console.log('  FAIL -', name, '::', e.message); }
}
async function acheck(name, fn) {
  try { await fn(); passed++; console.log('  ok -', name); }
  catch (e) { failed++; console.log('  FAIL -', name, '::', e.message); }
}
const netErr = () => { const e = new Error('network down'); e.code = 'NETWORK'; return e; };

(async () => {
  check('version 3.11', () => assert.strictEqual(DataAPI.version, '3.14'));

  await acheck('OKX 连续失败 3 次熔断打开，之后零网络本地拒绝', async () => {
    T.resetPoolCaches();
    let calls = 0;
    const failFn = () => { calls++; return Promise.reject(netErr()); };
    for (let i = 0; i < 3; i++) {
      await assert.rejects(T.fetchWithFailover('okx', '/api/v5/market/tickers?instType=SWAP', null, failFn, 'OKX'));
    }
    const afterOpen = calls; // 每轮双域名各试一次 = 6
    assert.strictEqual(afterOpen, 6, 'calls=' + afterOpen);
    assert.ok(T.circuitIsOpen('okx'), 'circuit should open');
    for (let i = 0; i < 10; i++) {
      await assert.rejects(
        T.fetchWithFailover('okx', '/api/v5/market/tickers?instType=SPOT', null, failFn, 'OKX'),
        e => e.code === 'SOURCE_CIRCUIT_OPEN');
    }
    assert.strictEqual(calls, afterOpen, '熔断期间不许发网络请求');
    const snap = T.circuitSnapshot('okx');
    assert.strictEqual(snap.score, 0);
    assert.ok(snap.retryInMs > 120000 && snap.retryInMs <= 180000, '首开暂停约3分钟 ' + snap.retryInMs);
  });

  await acheck('熔断到期只放一个探针、只试单端点，成功闭合', async () => {
    const t0 = Date.now();
    // 把熔断到期拨到过去：用 recordCircuitResult 的 now 参数重开再拨
    // 直接测 circuitAllow 语义（独立 key）
    T.recordCircuitResult('bybit', false, netErr(), t0);
    T.recordCircuitResult('bybit', false, netErr(), t0);
    T.recordCircuitResult('bybit', false, netErr(), t0);
    assert.ok(T.circuitIsOpen('bybit', t0 + 1000));
    assert.strictEqual(T.circuitAllow('bybit', t0 + 1000).allow, false);
    const probe = T.circuitAllow('bybit', t0 + 181000);
    assert.ok(probe.allow && probe.probe, '到期放探针');
    assert.strictEqual(T.circuitAllow('bybit', t0 + 181000).allow, false, '探针期间第二个不放（双刷防护）');
    T.recordCircuitResult('bybit', true, null, t0 + 182000);
    assert.strictEqual(T.circuitSnapshot('bybit', t0 + 182000).state, 'closed');
    assert.strictEqual(T.circuitAllow('bybit', t0 + 182000).allow, true);
  });

  await acheck('探针失败重开且暂停递增（3→5分钟）', async () => {
    const t0 = Date.now() + 10000000;
    for (let i = 0; i < 3; i++) T.recordCircuitResult('binance', false, netErr(), t0);
    assert.ok(T.circuitAllow('binance', t0 + 181000).probe);
    T.recordCircuitResult('binance', false, netErr(), t0 + 182000);
    const snap = T.circuitSnapshot('binance', t0 + 182000);
    assert.ok(snap.open && snap.retryInMs > 240000 && snap.retryInMs <= 300000,
      '重开约5分钟 ' + snap.retryInMs);
  });

  await acheck('400 参数错/限流不计熔断（币种问题不误伤整源）', async () => {
    const t0 = Date.now() + 20000000;
    const e400 = new Error('bad'); e400.status = 400;
    const e429 = new Error('rl'); e429.status = 429;
    for (let i = 0; i < 5; i++) T.recordCircuitResult('hyperliquid', false, e400, t0);
    for (let i = 0; i < 5; i++) T.recordCircuitResult('hyperliquid', false, e429, t0);
    assert.strictEqual(T.circuitIsOpen('hyperliquid', t0), false);
    assert.strictEqual(T.circuitSnapshot('hyperliquid', t0).fails, 0);
  });

  await acheck('aggTrades 400 同币跨主机黑名单（换端点不刷）', async () => {
    let calls = 0;
    global.fetch = (url) => { calls++;
      return Promise.resolve({ ok: false, status: 400,
        text: () => Promise.resolve('bad symbol'),
        headers: { get: () => null } }); };
    await assert.rejects(T.fetchJson(
      'https://data-api.binance.vision/api/v3/aggTrades?symbol=NOPEUSDT&limit=1000',
      { method: 'GET' }, 5000, 'Binance现货'));
    const c1 = calls;
    // 换主机 + 换端点（klines）同币：本地黑名单拦截，零网络
    await assert.rejects(T.fetchJson(
      'https://api.binance.com/api/v3/klines?symbol=NOPEUSDT&interval=1h',
      { method: 'GET' }, 5000, 'Binance'),
      e => e.code === 'BLACKLISTED');
    await assert.rejects(T.fetchJson(
      'https://data-api.binance.vision/api/v3/aggTrades?symbol=NOPEUSDT&limit=1000&fromId=123',
      { method: 'GET' }, 5000, 'Binance现货'),
      e => e.code === 'BLACKLISTED');
    assert.strictEqual(calls, c1, '黑名单期间零网络');
    // 不跨交易所误伤：Bybit 同名币仍可请求（独有币补位）
    global.fetch = () => { calls++;
      return Promise.resolve({ ok: true, status: 200,
        json: () => Promise.resolve({ retCode: 0, result: { list: [] } }),
        headers: { get: () => null } }); };
    await T.fetchJson('https://api.bybit.com/v5/market/kline?category=linear&symbol=NOPEUSDT&interval=60',
      { method: 'GET' }, 5000, 'Bybit');
    assert.strictEqual(calls, c1 + 1, 'Bybit 不受 Binance 黑名单误伤');
  });

  await acheck('行情池失败退避：OKX 熔断期间 loadPoolSource 不发请求', async () => {
    // okx 熔断仍打开（第一项测试）
    assert.ok(T.circuitIsOpen('okx'));
    let calls = 0;
    global.fetch = () => { calls++; return Promise.reject(new Error('down')); };
    const c = await T.loadPoolSource('okxSwap',
      'https://www.okx.com/api/v5/market/tickers?instType=SWAP',
      () => [], 'OKX', 'okx', '/api/v5/market/tickers?instType=SWAP');
    assert.strictEqual(c.ok, false);
    assert.strictEqual(calls, 0, '熔断期间池加载零网络');
    assert.ok(c.nextRetryAt > Date.now(), '下次重试等到熔断到期');
  });

  await acheck('健康面板数据：OKX 标注不可用已降级+健康分', async () => {
    const h = T.getSourceHealth();
    const okx = h.sources.find(s => s.key === 'okx');
    assert.ok(/不可用已降级/.test(okx.status), okx.status);
    assert.strictEqual(okx.healthScore, 0);
    assert.ok(okx.circuit && okx.circuit.open);
  });

  await acheck('手动一键修复清熔断', async () => {
    T.resetPoolCaches();
    assert.strictEqual(T.circuitIsOpen('okx'), false);
  });

  console.log('\nv3.11 net: ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
