#!/usr/bin/env node
/*
 * 链上雷达 v3.9 网络层自测：node tools/test-v39-net.js
 * 覆盖真机 v3.8 Bug（HL HTTP 500×48、WS 超时/1006、连接失败源）修复：
 * 500 coin+type 黑名单 30 分钟（换时间桶不绕过）、主机退避暂停、
 * HL 本地参数校验不发网络、smart 500 失败缓存、源降权排序、
 * WS 退避区分超时/1006 与连续失败降权、getSmartActivity。
 * 全部离线 mock fetch / mock WebSocket，不发真实网络请求。
 */
'use strict';
const assert = require('assert');
const path = require('path');

const CRWS = require(path.join(__dirname, '..', 'js', 'ws.js'));
global.CRWS = CRWS;
const DataAPI = require(path.join(__dirname, '..', 'js', 'data.js'));
const T = DataAPI._test;
const Smart = require(path.join(__dirname, '..', 'js', 'smart.js'));

let passed = 0, failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('  ok -', name); }
  catch (e) { failed++; console.log('  FAIL -', name, '::', e.message); }
}
async function acheck(name, fn) {
  try { await fn(); passed++; console.log('  ok -', name); }
  catch (e) { failed++; console.log('  FAIL -', name, '::', e.message); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ADDR = '0x' + 'a'.repeat(40);
const ADDR2 = '0x' + 'b'.repeat(40);
const ADDR3 = '0x' + 'c'.repeat(40);
const ADDR4 = '0x' + 'd'.repeat(40); // 活动测试专用，避开 [6] 的 500 失败缓存
const ADDR5 = '0x' + 'e'.repeat(40);

/* ---------- mock fetch（可切换 handler，计数） ---------- */
let fetchCalls = [];
let fetchHandler = () => ({ status: 500, data: { error: 'mock' } });
global.fetch = function (url, opts) {
  fetchCalls.push({ url: String(url), opts: opts || {} });
  const r = fetchHandler(String(url), opts || {});
  return Promise.resolve({
    ok: r.status >= 200 && r.status < 300,
    status: r.status,
    headers: { get: () => null },
    text: () => Promise.resolve(JSON.stringify(r.data || {})),
    json: () => Promise.resolve(r.data),
  });
};
function bodyOf(call) {
  try { return JSON.parse(call.opts.body || '{}'); } catch (e) { return {}; }
}

async function main() {
  console.log('[1] HL 本地参数校验（validateHlBody 纯函数）');
  check('合法 body 通过（coin/user/candle/meta）', () => {
    assert.strictEqual(T.validateHlBody({ type: 'l2Book', coin: 'BTC' }), null);
    assert.strictEqual(T.validateHlBody({ type: 'l2Book', coin: 'kPEPE' }), null);
    assert.strictEqual(T.validateHlBody({ type: 'clearinghouseState', user: ADDR }), null);
    assert.strictEqual(T.validateHlBody({ type: 'metaAndAssetCtxs' }), null);
    assert.strictEqual(T.validateHlBody({ type: 'candleSnapshot',
      req: { coin: 'ETH', interval: '1h', startTime: 1000, endTime: 2000 } }), null);
    assert.strictEqual(T.validateHlBody({ type: 'fundingHistory', coin: 'BTC', startTime: 1000 }), null);
  });
  check('非法 type/coin/user/interval/时间范围被拦', () => {
    assert.ok(T.validateHlBody({ type: 'noSuchType', coin: 'BTC' }));
    assert.ok(T.validateHlBody({ coin: 'BTC' }));
    assert.ok(T.validateHlBody({ type: 'l2Book', coin: '' }));
    assert.ok(T.validateHlBody({ type: 'l2Book', coin: 'BAD COIN!' }));
    assert.ok(T.validateHlBody({ type: 'l2Book', coin: 'BTC/USDT' }));
    assert.ok(T.validateHlBody({ type: 'recentTrades' }));
    assert.ok(T.validateHlBody({ type: 'clearinghouseState', user: '0x123' }));
    assert.ok(T.validateHlBody({ type: 'userFills', user: 'not-an-address' }));
    assert.ok(T.validateHlBody({ type: 'candleSnapshot',
      req: { coin: 'BTC', interval: '7x', startTime: 1000, endTime: 2000 } }));
    assert.ok(T.validateHlBody({ type: 'candleSnapshot',
      req: { coin: 'BTC', interval: '1h', startTime: 2000, endTime: 1000 } }));
    assert.ok(T.validateHlBody({ type: 'fundingHistory', coin: 'BTC', startTime: 2000, endTime: 2000 }));
    assert.ok(T.validateHlBody(null));
  });

  console.log('[2] 本地校验不发网络（hlPost + 直连 fetchJson 的 candleSnapshot）');
  fetchCalls = [];
  await acheck('hlPost 非法 coin/地址/type -> LOCAL_INVALID 且 fetch 0 次', async () => {
    for (const body of [
      { type: 'l2Book', coin: 'BAD COIN!' },
      { type: 'clearinghouseState', user: '0x123' },
      { type: 'bogusType', coin: 'BTC' },
      { type: 'candleSnapshot', req: { coin: 'BTC', interval: '1h', startTime: 9, endTime: 1 } },
    ]) {
      const err = await T.hlPost(body).catch(e => e);
      assert.strictEqual(err.code, 'LOCAL_INVALID', JSON.stringify(body));
    }
    assert.strictEqual(fetchCalls.length, 0);
  });
  await acheck('fetchJson 直连 HL 非法 candleSnapshot 同样本地拒绝', async () => {
    const err = await T.fetchJson('https://api.hyperliquid.xyz/info', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'candleSnapshot',
        req: { coin: '', interval: '1h', startTime: 1000, endTime: 2000 } }),
    }, 5000, 'Hyperliquid').catch(e => e);
    assert.strictEqual(err.code, 'LOCAL_INVALID');
    assert.strictEqual(fetchCalls.length, 0);
  });

  console.log('[3] HL 500：coin+type 黑名单（同 coin 不再发、换桶不绕过、其他 type/coin 不误伤）');
  fetchHandler = (url, opts) => {
    const b = bodyOf({ opts });
    if (b.coin === 'BTC' || (b.req && b.req.coin === 'BTC')) return { status: 200, data: { levels: [[], []] } };
    return { status: 500, data: { error: 'unknown coin' } };
  };
  fetchCalls = [];
  await acheck('l2Book 500 后同 coin+type 快速拒绝、不发网络', async () => {
    const e1 = await T.hlPost({ type: 'l2Book', coin: 'ZZ500A' }).catch(e => e);
    assert.strictEqual(e1.status, 500);
    assert.strictEqual(fetchCalls.length, 1);
    const e2 = await T.hlPost({ type: 'l2Book', coin: 'ZZ500A' }).catch(e => e);
    assert.strictEqual(e2.code, 'BLACKLISTED');
    assert.strictEqual(fetchCalls.length, 1, '黑名单期内不应再发请求');
  });
  await acheck('candleSnapshot 500 后换时间桶仍黑名单', async () => {
    const now = Date.now();
    const e1 = await T.hlPost({ type: 'candleSnapshot', req: {
      coin: 'ZZ500B', interval: '1h', startTime: now - 86400e3, endTime: now } }).catch(e => e);
    assert.strictEqual(e1.status, 500);
    const n = fetchCalls.length;
    const e2 = await T.hlPost({ type: 'candleSnapshot', req: {
      coin: 'ZZ500B', interval: '15m', startTime: now - 3600e3, endTime: now } }).catch(e => e);
    assert.strictEqual(e2.code, 'BLACKLISTED');
    assert.strictEqual(fetchCalls.length, n);
  });
  await acheck('同 coin 其他 type / 其他 coin 不误伤，成功清 strikes', async () => {
    const n = fetchCalls.length;
    const e = await T.hlPost({ type: 'recentTrades', coin: 'ZZ500A' }).catch(x => x);
    assert.strictEqual(e.status, 500);
    assert.strictEqual(fetchCalls.length, n + 1, '其他 type 应正常发请求');
    const okData = await T.hlPost({ type: 'l2Book', coin: 'BTC' });
    assert.ok(okData && Array.isArray(okData.levels));
  });

  console.log('[4] 500 主机退避（gateOnError 纯函数层）');
  check('短时多次 500 触发主机暂停、指数增长、封顶 5 分钟', () => {
    const host = 'https://example500.test/info';
    const key = T.gateKey(host, { method: 'POST', body: JSON.stringify({ type: 'metaAndAssetCtxs' }) });
    const now = Date.now();
    let r;
    for (let i = 0; i < 3; i++) r = T.gateOnError(key, host, 500, null, now + i * 1000);
    assert.strictEqual(r.serverStrikes, 3);
    assert.ok(!r.pausedMs, '3 次未达阈值不暂停');
    r = T.gateOnError(key, host, 502, null, now + 3000);
    assert.strictEqual(r.serverStrikes, 4);
    assert.strictEqual(r.pausedMs, 20000);
    const chk = T.gateCheck(key, host, now + 4000);
    assert.strictEqual(chk.blocked, 'paused');
    assert.strictEqual(chk.reason, 'server');
    r = T.gateOnError(key, host, 503, null, now + 5000);
    assert.strictEqual(r.pausedMs, 40000, '指数退避翻倍');
    for (let i = 0; i < 12; i++) r = T.gateOnError(key, host, 500, null, now + 6000 + i * 1000);
    assert.ok(r.pausedMs <= 300000, '封顶 5 分钟, got ' + r.pausedMs);
  });
  check('成功清 500 strikes；间隔太久 strikes 重置；coin 黑名单 30 分钟过期', () => {
    const host = 'https://example501.test/info';
    const key = T.gateKey(host, { method: 'POST',
      body: JSON.stringify({ type: 'l2Book', coin: 'ZZEXP' }) });
    const now = Date.now();
    let r = T.gateOnError(key, host, 500, null, now);
    assert.strictEqual(r.blacklistedMs, 30 * 60000);
    assert.ok(r.coinKey.indexOf('ZZEXP') !== -1 && r.coinKey.indexOf('l2Book') !== -1);
    assert.strictEqual(T.gateCheck(key, host, now + 1000).blocked, 'blacklist');
    assert.ok(!T.gateCheck(key, host, now + 31 * 60000).blocked, '30 分钟后过期');
    T.gateOnSuccess(key, host, {}, 0, now + 2000);
    r = T.gateOnError(key, host, 500, null, now + 3000);
    assert.strictEqual(r.serverStrikes, 1, '成功后 strikes 清零重新计');
    r = T.gateOnError(key, host, 500, null, now + 3000 + 181000);
    assert.strictEqual(r.serverStrikes, 1, '间隔 >3 分钟不算短时多次');
  });

  console.log('[5] 连接失败源降权排序');
  check('失败降权靠后、400 参数错误不降权、成功清降权', () => {
    const netErr = new Error('network'); netErr.code = 'NETWORK';
    T.recordSourceResult('test-src-a', false, netErr);
    assert.ok(T.sourceDemotedUntil('test-src-a') > Date.now());
    const ordered = T.orderByPenalty(['test-src-a', 'test-src-b', 'test-src-c'], x => x);
    assert.deepStrictEqual(ordered, ['test-src-b', 'test-src-c', 'test-src-a']);
    const badErr = new Error('bad'); badErr.status = 400;
    T.recordSourceResult('test-src-c', false, badErr);
    assert.strictEqual(T.sourceDemotedUntil('test-src-c'), 0);
    T.recordSourceResult('test-src-a', true);
    assert.strictEqual(T.sourceDemotedUntil('test-src-a'), 0);
  });
  check('K线竞速尝试：降权的 binance-futures 排到 gate/mexc 之后', () => {
    const netErr = new Error('conn fail'); netErr.code = 'NETWORK';
    T.recordSourceResult('binance-futures', false, netErr);
    const names = T.klineSourceAttempts('BTC', '1h', 100, Date.now()).map(a => a.name);
    assert.ok(names.indexOf('binance-futures') > names.indexOf('gate-spot'), names.join(','));
    assert.strictEqual(names[0], 'hyperliquid');
    T.recordSourceResult('binance-futures', true);
    const names2 = T.klineSourceAttempts('BTC', '1h', 100, Date.now()).map(a => a.name);
    assert.ok(names2.indexOf('binance-futures') < names2.indexOf('gate-spot'));
  });

  console.log('[6] smart postInfo 本地校验 + 500 失败缓存 120 秒');
  fetchHandler = (url, opts) => {
    const b = bodyOf({ opts });
    if (b.user === ADDR3) return { status: 200, data: [] };
    return { status: 500, data: { error: 'boom' } };
  };
  fetchCalls = [];
  await acheck('非法地址/type 本地拒绝不发网络', async () => {
    const e1 = await Smart._test.postInfo({ type: 'userFills', user: '0x123' }).catch(e => e);
    assert.strictEqual(e1.code, 'LOCAL_INVALID');
    const e2 = await Smart._test.postInfo({ type: 'bogus', user: ADDR }).catch(e => e);
    assert.strictEqual(e2.code, 'LOCAL_INVALID');
    assert.strictEqual(fetchCalls.length, 0);
  });
  await acheck('500 后同 key 120 秒内快速拒绝、不同地址不误伤', async () => {
    const e1 = await Smart._test.postInfo({ type: 'userFills', user: ADDR }).catch(e => e);
    assert.strictEqual(e1.status, 500);
    assert.strictEqual(fetchCalls.length, 1);
    const e2 = await Smart._test.postInfo({ type: 'userFills', user: ADDR }).catch(e => e);
    assert.strictEqual(e2.code, 'HTTP_500_CACHED');
    assert.strictEqual(fetchCalls.length, 1, '失败缓存期内不应再发请求');
    const e3 = await Smart._test.postInfo({ type: 'userFills', user: ADDR2 }).catch(e => e);
    assert.strictEqual(e3.status, 500);
    assert.strictEqual(fetchCalls.length, 2);
    const okData = await Smart._test.postInfo({ type: 'userFills', user: ADDR3 });
    assert.deepStrictEqual(okData, []);
  });

  console.log('[7] WS 退避函数：超时/1006 区分、连续失败降权、只拉长不缩短');
  check('reconnectDelay 类型倍率与连续失败额外档位', () => {
    const noJitter = () => 0.5;
    assert.strictEqual(CRWS.reconnectDelay(0, 'abnormal', { baseMs: 5000 }, noJitter), 5000);
    assert.strictEqual(CRWS.reconnectDelay(0, 'timeout', { baseMs: 5000 }, noJitter), 7500);
    assert.strictEqual(CRWS.reconnectDelay(0, 'watchdog', { baseMs: 5000 }, noJitter), 6250);
    assert.strictEqual(CRWS.reconnectDelay(0, 'abnormal',
      { baseMs: 5000, consecutiveFails: 5 }, noJitter), 40000);
    assert.strictEqual(CRWS.reconnectDelay(10, 'timeout',
      { baseMs: 5000, maxMs: 300000, consecutiveFails: 9 }, noJitter), 300000);
    for (let attempt = 0; attempt < 6; attempt++) {
      assert.ok(CRWS.reconnectDelay(attempt, 'timeout', { baseMs: 5000, consecutiveFails: 4 }, noJitter) >=
        CRWS.backoffDelay(attempt, { baseMs: 5000 }, noJitter), '不得比原退避更短');
    }
  });
  await acheck('WS 1006 连续失败计数+降权标注', async () => {
    class FailWS {
      constructor(url) { this.url = url; this.readyState = 0;
        setTimeout(() => { this.readyState = 3; this.onclose && this.onclose({ code: 1006 }); }, 1); }
      send() {} close() {}
    }
    const client = CRWS.createClient({ WebSocketImpl: FailWS, flushMs: 10, noRaf: true,
      sources: { hyperliquid: false, binance: true },
      reconnect: { baseMs: 5, maxMs: 20, degradedMaxMs: 30 } });
    client.subscribeLiquidations();
    client.start();
    await sleep(800);
    const st = client.getStats().sources['binance-futures'];
    assert.ok(st.failCounts.abnormal >= 3, JSON.stringify(st.failCounts));
    assert.strictEqual(st.failCounts.timeout, 0);
    assert.ok(st.consecutiveFails >= 3);
    assert.strictEqual(st.demoted, true);
    assert.strictEqual(st.degraded, true);
    client.stop();
  });
  await acheck('WS 握手超时单独计数（与 1006 区分）', async () => {
    class HangWS {
      constructor(url) { this.url = url; this.readyState = 0; HangWS.instances.push(this); }
      send() {} close() { this.readyState = 2; } // 不触发 onclose，走超时手动路径
    }
    HangWS.instances = [];
    const client = CRWS.createClient({ WebSocketImpl: HangWS, flushMs: 10, noRaf: true,
      sources: { hyperliquid: true, binance: false }, connectTimeoutMs: 30,
      reconnect: { baseMs: 5, maxMs: 20, degradedMaxMs: 30 } });
    client.subscribeAllMids();
    client.start();
    await sleep(500);
    const st = client.getStats().sources.hyperliquid;
    assert.ok(st.failCounts.timeout >= 2, JSON.stringify(st.failCounts));
    assert.strictEqual(st.failCounts.abnormal, 0);
    assert.strictEqual(st.lastFailKind, 'timeout');
    client.stop();
  });
  await acheck('收到数据清连续失败降权', async () => {
    class OpenWS {
      constructor(url) { this.url = url; this.readyState = 0; OpenWS.instances.push(this);
        setTimeout(() => { this.readyState = 1; this.onopen && this.onopen(); }, 1); }
      send() {} close() { this.readyState = 3; }
    }
    OpenWS.instances = [];
    const client = CRWS.createClient({ WebSocketImpl: OpenWS, flushMs: 10, noRaf: true,
      sources: { hyperliquid: true, binance: false }, watchdogMs: 60000 });
    client.subscribeAllMids();
    client.start();
    await sleep(30);
    client._sources.hyperliquid.consecutiveFails = 5;
    const ws = OpenWS.instances.find(w => w.url.includes('hyperliquid'));
    ws.onmessage({ data: JSON.stringify({ channel: 'allMids', data: { mids: { BTC: '97000' } } }) });
    assert.strictEqual(client.getStats().sources.hyperliquid.consecutiveFails, 0);
    client.stop();
  });

  console.log('[8] SmartMoney.getSmartActivity（mock 排行榜+成交）');
  const now = Date.now();
  const lbRow = (addr, pnlMonth) => ({
    ethAddress: addr, displayName: null, accountValue: '500000',
    windowPerformances: [
      ['day', { pnl: '1000', roi: '0.01', vlm: '100000' }],
      ['week', { pnl: '5000', roi: '0.02', vlm: '500000' }],
      ['month', { pnl: String(pnlMonth), roi: '0.05', vlm: '2000000' }],
      ['allTime', { pnl: '100000', roi: '0.2', vlm: '9000000' }],
    ],
  });
  const fill = (time, coin, dir, px, sz, closedPnl) => ({
    time, coin, dir, px: String(px), sz: String(sz),
    side: dir.indexOf('Long') !== -1 && dir.indexOf('Close') === -1 ? 'B' : 'A',
    startPosition: '0', closedPnl: String(closedPnl || 0), fee: '1', hash: '0x1', tid: time,
  });
  fetchHandler = (url, opts) => {
    if (url.indexOf('leaderboard') !== -1) {
      return { status: 200, data: { leaderboardRows: [lbRow(ADDR4, 50000), lbRow(ADDR5, 30000)] } };
    }
    const b = bodyOf({ opts });
    if (b.type === 'userFills' && b.user === ADDR4) {
      return { status: 200, data: [
        fill(now - 3600e3, 'BTC', 'Open Long', 97000, 1),
        fill(now - 25 * 3600e3, 'BTC', 'Open Long', 96000, 1), // 超 24h 应排除
      ] };
    }
    if (b.type === 'userFills' && b.user === ADDR5) {
      return { status: 200, data: [
        fill(now - 1800e3, 'ETH', 'Close Short', 3400, 10, 5000),
        fill(now - 7200e3, 'SOL', 'Open Short', 200, 100),
      ] };
    }
    return { status: 500, data: { error: 'unexpected ' + JSON.stringify(b) } };
  };
  await acheck('导出存在（SmartMoney + CRSmart 兼容层）', async () => {
    assert.strictEqual(typeof Smart.getSmartActivity, 'function');
    assert.strictEqual(typeof global.CRSmart.getSmartActivity, 'function');
  });
  await acheck('近24h全币种动作降序、leaders/addressCount/errors 正确', async () => {
    const r = await Smart.getSmartActivity({ addressCount: 20, includeWatchlist: true });
    assert.ok(!r.error, r.message);
    assert.strictEqual(r.addressCount, 2);
    assert.strictEqual(r.leaders.length, 2);
    assert.strictEqual(r.leaders[0].address, ADDR4);
    assert.deepStrictEqual(r.errors, []);
    assert.strictEqual(r.actions.length, 3);
    assert.ok(r.actions[0].time > r.actions[1].time && r.actions[1].time > r.actions[2].time,
      '按时间降序');
    assert.strictEqual(r.actions[0].coin, 'ETH');
    assert.strictEqual(r.actions[0].address, ADDR5);
    assert.strictEqual(r.actions[0].closedPnl, 5000);
    assert.strictEqual(r.actions[0].price, 3400);
    assert.strictEqual(r.actions[0].usd, 34000);
    assert.ok(r.actions.every(a => a.time >= now - 24 * 3600e3), '只含近24h');
    assert.ok(r.actions.every(a => a.kind && a.dirZh && a.actionZh && a.side));
    assert.ok(r.source && r.updatedAt > 0);
  });
  await acheck('addressCount 参数钳制（0 -> 1）且复用缓存不新增请求量级', async () => {
    const before = fetchCalls.length;
    const r = await Smart.getSmartActivity({ addressCount: 0, includeWatchlist: false });
    assert.strictEqual(r.addressCount, 1);
    assert.strictEqual(r.leaders.length, 1);
    assert.ok(fetchCalls.length - before <= 1,
      '排行榜+成交应走缓存, 新增请求 ' + (fetchCalls.length - before));
  });

  console.log('\n结果: ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error('测试脚本异常:', e); process.exit(2); });
