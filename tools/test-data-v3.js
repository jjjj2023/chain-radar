#!/usr/bin/env node
/*
 * 链上雷达 v3 数据层自测：node tools/test-data-v3.js [--live] [--live-ms=10000]
 * 默认离线 mock 测试（解析/退避/聚合/节流/订阅引用计数/断线重连恢复订阅/心跳/统计）。
 * --live 时实测真实 WS 连接（HL + Binance 合约）默认 10 秒，记录消息量与延迟；
 * Binance 地区受限时如实报告 degraded，不算失败；HL 连不上算失败（无外网时说明）。
 */
'use strict';
const assert = require('assert');
const path = require('path');

const CRWS = require(path.join(__dirname, '..', 'js', 'ws.js'));
global.CRWS = CRWS;
const DataAPI = require(path.join(__dirname, '..', 'js', 'data.js'));
const CRData = DataAPI.CRData;

let passed = 0, failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('  ok -', name); }
  catch (e) { failed++; console.log('  FAIL -', name, '::', e.message); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- mock WebSocket ---------- */
class FakeWS {
  constructor(url) {
    this.url = url; this.readyState = 0; this.sent = [];
    FakeWS.instances.push(this);
    setTimeout(() => { if (this.readyState === 0) { this.readyState = 1; this.onopen && this.onopen(); } }, 1);
  }
  send(data) { this.sent.push(JSON.parse(data)); }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    setTimeout(() => this.onclose && this.onclose({ code: 1006 }), 0);
  }
  serverSend(obj) { this.onmessage && this.onmessage({ data: JSON.stringify(obj) }); }
  serverDrop() { this.readyState = 3; this.onclose && this.onclose({ code: 1006 }); }
}
FakeWS.instances = [];

async function main() {
  console.log('[1] 纯函数：退避 / 聚合 / 符号映射');
  check('backoff 指数增长且封顶', () => {
    const noJitter = () => 0.5; // rand=0.5 -> 抖动 0
    assert.strictEqual(CRWS.backoffDelay(0, {}, noJitter), 1000);
    assert.strictEqual(CRWS.backoffDelay(1, {}, noJitter), 2000);
    assert.strictEqual(CRWS.backoffDelay(3, {}, noJitter), 8000);
    assert.strictEqual(CRWS.backoffDelay(10, {}, noJitter), 30000);
    assert.strictEqual(CRWS.backoffDelay(10, { maxMs: 60000 }, noJitter), 60000);
  });
  check('backoff 抖动在 ±30% 内', () => {
    for (let i = 0; i < 200; i++) {
      const d = CRWS.backoffDelay(2, {});
      assert.ok(d >= 2800 && d <= 5200, 'd=' + d);
    }
  });
  check('computeAggregate 加权+中位+剔除过期/无效', () => {
    const agg = CRWS.computeAggregate([
      { source: 'HL', price: 100, weight: 0.45, ageMs: 10 },
      { source: 'BN', price: 102, weight: 0.35, ageMs: 20 },
      { source: 'SPOT', price: 101, weight: 0.20, ageMs: 0 },
      { source: 'STALE', price: 999, weight: 1, ageMs: 99999, stale: true },
      { source: '451', price: null, weight: 1 },
    ]);
    assert.strictEqual(agg.median, 101);
    assert.ok(Math.abs(agg.weightedMean - (100 * .45 + 102 * .35 + 101 * .20)) < 1e-9);
    assert.strictEqual(agg.used.length, 3);
    assert.strictEqual(agg.excluded.length, 2);
    assert.ok(Math.abs(agg.used.reduce((a, u) => a + u.weight, 0) - 1) < 1e-9);
    assert.ok(agg.spreadPct > 1.9 && agg.spreadPct < 2.1);
  });
  check('computeAggregate 全无效不编造', () => {
    const agg = CRWS.computeAggregate([{ source: 'x', price: null }]);
    assert.strictEqual(agg.price, null);
    assert.strictEqual(agg.used.length, 0);
  });
  check('data.js 聚合兜底与 ws.js 同口径', () => {
    const a = DataAPI._test.computeAggregate([
      { source: 'a', price: 10, weight: 1 }, { source: 'b', price: 20, weight: 1 }]);
    assert.strictEqual(a.median, 15);
    assert.strictEqual(a.weightedMean, 15);
  });
  check('Binance 符号映射 kPEPE<->1000PEPE', () => {
    assert.strictEqual(CRWS.binanceStreamSymbol('BTC'), 'BTCUSDT');
    assert.strictEqual(CRWS.binanceStreamSymbol('kPEPE'), '1000PEPEUSDT');
    assert.strictEqual(CRWS.coinFromBinanceSymbol('1000PEPEUSDT'), 'kPEPE');
    assert.strictEqual(CRWS.coinFromBinanceSymbol('BTCUSDT'), 'BTC');
  });

  console.log('[2] 消息解析（mock HL / Binance）');
  const now = Date.now();
  check('HL allMids/trades/l2Book/candle/activeAssetCtx/userFills', () => {
    let ev = CRWS.parseHLMessage({ channel: 'allMids', data: { mids: { BTC: '97000.5', ETH: '3400' } } }, now);
    assert.strictEqual(ev[0].type, 'mids'); assert.strictEqual(ev[0].mids.BTC, 97000.5);

    ev = CRWS.parseHLMessage({ channel: 'trades', data: [
      { coin: 'BTC', side: 'B', px: '97000', sz: '0.5', hash: '0xabc', time: now - 120, tid: 1, users: ['0x1111111111111111111111111111111111111111', '0x2222222222222222222222222222222222222222'] },
      { coin: 'BTC', side: 'A', px: '96999', sz: '2', hash: '0xdef', time: now - 100, tid: 2, users: [] },
    ] }, now);
    assert.strictEqual(ev[0].type, 'trades');
    assert.strictEqual(ev[0].trades[0].side, 'buy');
    assert.strictEqual(ev[0].trades[1].side, 'sell');
    assert.strictEqual(ev[0].trades[0].sizeUsd, 48500);
    assert.strictEqual(ev[0].latencyMs, 100);

    ev = CRWS.parseHLMessage({ channel: 'l2Book', data: { coin: 'BTC', time: now - 50,
      levels: [[{ px: '96999', sz: '1.5', n: 3 }], [{ px: '97001', sz: '2', n: 4 }]] } }, now);
    assert.strictEqual(ev[0].type, 'book');
    assert.strictEqual(ev[0].midPrice, 97000);
    assert.strictEqual(ev[0].latencyMs, 50);

    ev = CRWS.parseHLMessage({ channel: 'candle', data: { t: now - 60000, T: now - 1, s: 'BTC', i: '1m',
      o: '96000', c: '97000', h: '97100', l: '95900', v: '12.5', n: 300 } }, now);
    assert.strictEqual(ev[0].candle.c, 97000);

    ev = CRWS.parseHLMessage({ channel: 'activeAssetCtx', data: { coin: 'BTC', ctx: {
      funding: '0.0000125', openInterest: '20000', prevDayPx: '95000', dayNtlVlm: '1000000000',
      dayBaseVlm: '10300', premium: '0.0003', oraclePx: '96980', markPx: '97010', midPx: '97000' } } }, now);
    assert.strictEqual(ev[0].type, 'assetCtx');
    assert.strictEqual(ev[0].ctx.openInterestUsd, 20000 * 97000);
    assert.ok(Math.abs(ev[0].ctx.fundingAnnualizedPct - 0.0000125 * 24 * 365 * 100) < 1e-9);
    assert.ok(ev[0].ctx.change24hPct > 2);

    ev = CRWS.parseHLMessage({ channel: 'userFills', data: { user: '0xabc', isSnapshot: true,
      fills: [{ coin: 'BTC', px: '97000', sz: '0.1', side: 'B', time: now }] } }, now);
    assert.strictEqual(ev[0].type, 'userFills'); assert.strictEqual(ev[0].isSnapshot, true);

    assert.deepStrictEqual(CRWS.parseHLMessage({ channel: 'unknownX', data: {} }, now), []);
    assert.strictEqual(CRWS.parseHLMessage({ channel: 'pong' }, now)[0].type, '_pong');
  });
  check('Binance aggTrade/depth20/kline/markPrice/forceOrder（含 combined 包装）', () => {
    let ev = CRWS.parseBinanceMessage({ e: 'aggTrade', E: now - 80, s: 'BTCUSDT', a: 9,
      p: '97005', q: '0.25', T: now - 90, m: true }, now);
    assert.strictEqual(ev[0].type, 'trades');
    assert.strictEqual(ev[0].trades[0].side, 'sell'); // m=true 主动卖
    assert.strictEqual(ev[0].latencyMs, 80);

    ev = CRWS.parseBinanceMessage({ stream: 'btcusdt@depth20@100ms',
      data: { lastUpdateId: 1, bids: [['97000', '1']], asks: [['97002', '2']] } }, now);
    assert.strictEqual(ev[0].type, 'book'); assert.strictEqual(ev[0].symbol, 'BTC');
    assert.strictEqual(ev[0].midPrice, 97001);

    ev = CRWS.parseBinanceMessage({ e: 'kline', E: now - 30, s: 'ETHUSDT',
      k: { t: now - 60000, T: now, s: 'ETHUSDT', i: '1m', o: '3400', c: '3410', h: '3420',
        l: '3390', v: '100', n: 50, x: false, q: '340500', V: '60', Q: '204300' } }, now);
    assert.strictEqual(ev[0].candle.takerBuyVolume, 60);

    ev = CRWS.parseBinanceMessage({ e: 'markPriceUpdate', E: now - 1000, s: 'BTCUSDT',
      p: '97010', i: '96990', P: '97000', r: '0.0001', T: now + 3600000 }, now);
    assert.strictEqual(ev[0].type, 'markPrice');
    assert.ok(Math.abs(ev[0].fundingPct8h - 0.01) < 1e-12);

    ev = CRWS.parseBinanceMessage({ stream: '!forceOrder@arr', data: { e: 'forceOrder', E: now - 200,
      o: { s: 'BTCUSDT', S: 'SELL', o: 'LIMIT', f: 'IOC', q: '1.5', p: '96000', ap: '95900',
        X: 'FILLED', l: '1.5', z: '1.5', T: now - 200 } } }, now);
    assert.strictEqual(ev[0].type, 'liquidation');
    assert.strictEqual(ev[0].side, 'long'); // SELL 强平 = 多头被爆
    assert.strictEqual(ev[0].sizeUsd, 95900 * 1.5);
  });

  console.log('[3] 节流合并 batcher');
  await (async () => {
    const got = [];
    const b = CRWS.createBatcher({ flushMs: 20, noRaf: true }, ev => got.push(ev));
    for (let i = 0; i < 100; i++) b.pushCoalesce('book|BTC', { type: 'book', symbol: 'BTC', midPrice: i });
    for (let i = 0; i < 50; i++) b.pushQueue({ type: 'trades', source: 'hyperliquid', symbol: 'BTC',
      trades: [{ price: i }], time: i, recvAt: now, latencyMs: 1 });
    b.pushQueue({ type: 'liquidation', symbol: 'BTC', sizeUsd: 1 });
    await sleep(60);
    check('coalesce 只派发最新 + trades 合并一条不丢 + 强平不丢', () => {
      const books = got.filter(e => e.type === 'book');
      const trades = got.filter(e => e.type === 'trades');
      assert.strictEqual(books.length, 1);
      assert.strictEqual(books[0].midPrice, 99);
      assert.strictEqual(trades.length, 1);
      assert.strictEqual(trades[0].trades.length, 50);
      assert.strictEqual(got.filter(e => e.type === 'liquidation').length, 1);
      assert.strictEqual(b.stats().coalescedDropped, 99);
    });
  })();

  console.log('[4] 客户端：订阅引用计数 / 心跳 / 断线重连恢复 / 统计');
  await (async () => {
    FakeWS.instances = [];
    const client = CRWS.createClient({
      WebSocketImpl: FakeWS, flushMs: 10, noRaf: true,
      heartbeatMs: 30, watchdogMs: 60000,
      reconnect: { baseMs: 20, maxMs: 100 },
    });
    const events = [];
    client.on('*', ev => events.push(ev));
    const un1 = client.subscribeAllMids();
    const un2 = client.subscribeAllMids(); // 同订阅 refcount=2
    const unWatch = client.watchSymbol('BTC', { interval: '1m' });
    const unAddr = client.watchAddress('0x1111111111111111111111111111111111111111');
    check('watchAddress 拒绝无效地址', () => assert.strictEqual(client.watchAddress('nope'), null));
    client.start();
    await sleep(30);
    const hlWs = FakeWS.instances.find(w => w.url.includes('hyperliquid'));
    const bnWs = FakeWS.instances.find(w => w.url.includes('binance'));
    check('双源连接 + 订阅已发送（allMids 去重只发一次）', () => {
      assert.ok(hlWs && bnWs);
      const hlSubs = hlWs.sent.filter(m => m.method === 'subscribe');
      assert.strictEqual(hlSubs.filter(m => m.subscription.type === 'allMids').length, 1);
      assert.ok(hlSubs.some(m => m.subscription.type === 'trades' && m.subscription.coin === 'BTC'));
      assert.ok(hlSubs.some(m => m.subscription.type === 'l2Book'));
      assert.ok(hlSubs.some(m => m.subscription.type === 'candle' && m.subscription.interval === '1m'));
      assert.ok(hlSubs.some(m => m.subscription.type === 'activeAssetCtx'));
      assert.ok(hlSubs.some(m => m.subscription.type === 'userFills'));
      assert.ok(hlSubs.some(m => m.subscription.type === 'userEvents'));
      const bnSubs = bnWs.sent.filter(m => m.method === 'SUBSCRIBE').flatMap(m => m.params);
      assert.ok(bnSubs.includes('btcusdt@aggTrade'));
      assert.ok(bnSubs.includes('btcusdt@depth20@100ms'));
      assert.ok(bnSubs.includes('btcusdt@kline_1m'));
      assert.ok(bnSubs.includes('btcusdt@markPrice@1s'));
    });
    // 注入消息
    hlWs.serverSend({ channel: 'allMids', data: { mids: { BTC: '97000', ETH: '3400' } } });
    hlWs.serverSend({ channel: 'trades', data: [{ coin: 'BTC', side: 'B', px: '97001', sz: '1',
      hash: '0x1', time: Date.now() - 40, tid: 7, users: [] }] });
    bnWs.serverSend({ e: 'markPriceUpdate', E: Date.now() - 500, s: 'BTCUSDT', p: '97010',
      i: '96990', r: '0.0001', T: Date.now() + 3600000 });
    bnWs.serverSend({ e: 'forceOrder', E: Date.now() - 100, o: { s: 'ETHUSDT', S: 'BUY',
      q: '10', p: '3500', ap: '3510', X: 'FILLED', T: Date.now() - 100 } });
    await sleep(40);
    check('事件派发 + live 缓存 + 统计（消息量/延迟/状态）', () => {
      assert.ok(events.some(e => e.type === 'mids'));
      assert.ok(events.some(e => e.type === 'price' && e.symbol === 'BTC')); // 关注币种才发 price
      assert.ok(events.some(e => e.type === 'trades'));
      assert.ok(events.some(e => e.type === 'markPrice'));
      assert.ok(events.some(e => e.type === 'liquidation' && e.side === 'short'));
      assert.strictEqual(client.getLivePrice('BTC').price, 97001); // trades 更新
      assert.strictEqual(client.getLiquidations('ETH').length, 1);
      const st = client.getStats();
      assert.strictEqual(st.sources.hyperliquid.state, 'open');
      assert.ok(st.sources.hyperliquid.msgCount >= 2);
      assert.ok(st.sources.hyperliquid.lastMsgAt > 0);
      assert.ok(st.sources['binance-futures'].avgLatencyMs > 0);
      assert.ok(st.sources.hyperliquid.subscriptions.length >= 7);
    });
    await sleep(80);
    check('HL 心跳 ping 已发送', () => {
      assert.ok(hlWs.sent.some(m => m.method === 'ping'));
    });
    // 退订引用计数：un1 后 allMids 仍在，un2 后才发 unsubscribe
    un1(); await sleep(5);
    check('refcount>0 不退订', () => {
      assert.ok(!hlWs.sent.some(m => m.method === 'unsubscribe' && m.subscription.type === 'allMids'));
    });
    un2(); await sleep(5);
    check('refcount=0 发 unsubscribe', () => {
      assert.ok(hlWs.sent.some(m => m.method === 'unsubscribe' && m.subscription.type === 'allMids'));
    });
    // 断线重连 + 订阅恢复
    const before = FakeWS.instances.length;
    hlWs.serverDrop();
    await sleep(150);
    check('断线后指数退避重连并恢复全部订阅', () => {
      assert.ok(FakeWS.instances.length > before);
      const newHl = FakeWS.instances.filter(w => w.url.includes('hyperliquid')).pop();
      assert.notStrictEqual(newHl, hlWs);
      const subs = newHl.sent.filter(m => m.method === 'subscribe');
      assert.ok(subs.some(m => m.subscription.type === 'trades' && m.subscription.coin === 'BTC'));
      assert.ok(!subs.some(m => m.subscription.type === 'allMids')); // 已退订的不恢复
      assert.ok(client.getStats().sources.hyperliquid.reconnects >= 1);
    });
    unWatch(); unAddr();
    client.stop();
    await sleep(10);
    check('stop 后状态 stopped', () => {
      assert.strictEqual(client.getStats().sources.hyperliquid.state, 'stopped');
    });
  })();

  console.log('[5] Binance 降级标注（连不上 -> degraded 慢重试）');
  await (async () => {
    class FailWS {
      constructor(url) { this.url = url; this.readyState = 0;
        setTimeout(() => { this.readyState = 3; this.onclose && this.onclose({ code: 1006 }); }, 1); }
      send() {} close() {}
    }
    const client = CRWS.createClient({ WebSocketImpl: FailWS, flushMs: 10, noRaf: true,
      sources: { hyperliquid: false, binance: true }, reconnect: { baseMs: 5, maxMs: 20, degradedMaxMs: 30 } });
    client.subscribeLiquidations();
    client.start();
    await sleep(900); // 退避下限 100ms/次，5 次失败后进入 degraded
    const st = client.getStats().sources['binance-futures'];
    check('多次失败后 degraded + 地区限制标注', () => {
      assert.strictEqual(st.state, 'degraded');
      assert.strictEqual(st.degraded, true);
      assert.ok(/地区限制/.test(st.note), st.note);
      assert.strictEqual(st.msgCount, 0);
    });
    client.stop();
  })();

  console.log('[6] data.js 兼容层');
  check('旧接口齐全（DataAPI + CRData）', () => {
    ['getTickers', 'getKlines', 'getDerivatives', 'getLargeTrades', 'getOrderBook',
     'getFearGreed', 'searchSymbols', 'getFundFlow', 'getCVD', 'getBasis',
     'getOpenInterestHistory', 'getLiquidationHeatmap', 'getSignalInputs',
     'canonicalSymbol', 'fmtUsd', 'fmtPrice', 'fmtPct'].forEach(k =>
      assert.strictEqual(typeof DataAPI[k], 'function', 'DataAPI.' + k));
    ['getPrices', 'getCandles', 'getFearGreed', 'getDerivatives', 'getLargeTrades',
     'getLiquidations', 'getOrderBook', 'fmtUsd'].forEach(k =>
      assert.strictEqual(typeof CRData[k], 'function', 'CRData.' + k));
  });
  check('v3 接口齐全 + 事件总线 on/emit/off/once', () => {
    ['on', 'emit', 'off', 'once', 'startRealtime', 'stopRealtime', 'setFocusSymbol',
     'watchAddress', 'unwatchAddress', 'getRealtimeStats', 'getLivePrice',
     'getAggregatedPrice', 'getRankings', 'getFundingHistory', 'getOpenInterest',
     'getAddressState', 'getAddressFills', 'getAddressOrders'].forEach(k => {
      assert.strictEqual(typeof DataAPI[k], 'function', 'DataAPI.' + k);
      assert.strictEqual(typeof CRData[k], 'function', 'CRData.' + k);
    });
    let n = 0;
    const un = CRData.on('test-ev', () => n++);
    CRData.emit('test-ev', {});
    un();
    CRData.emit('test-ev', {});
    assert.strictEqual(n, 1);
    assert.strictEqual(CRData.getRealtimeStats().running, false); // Node 不自动启动
    assert.ok(CRData.getRealtimeStats().sources.hyperliquid);
  });
  await (async () => {
    const bad = await DataAPI.getAddressState('not-an-address');
    const badFills = await DataAPI.getAddressFills('0x123');
    check('地址校验失败标注暂不可用不抛错', () => {
      assert.strictEqual(bad.error, '暂不可用');
      assert.strictEqual(badFills.error, '暂不可用');
    });
    const liq = await CRData.getLiquidations('BTC');
    check('无 WS 强平数据时 getLiquidations 诚实标注', () => {
      assert.strictEqual(liq.available, false);
      assert.ok(liq.reason.length > 10);
    });
  })();

  if (process.argv.includes('--live')) {
    const msArg = process.argv.find(a => a.startsWith('--live-ms='));
    const liveMs = msArg ? parseInt(msArg.split('=')[1], 10) : 10000;
    console.log('[7] 实测真实 WS（' + liveMs + 'ms）：HL allMids+BTC 全流 / Binance 合约 BTC 流+强平');
    if (typeof WebSocket !== 'function') {
      console.log('  SKIP - 当前 Node 无全局 WebSocket，无法实测');
    } else {
      const client = CRWS.createClient({ flushMs: 50 });
      const counts = {};
      client.on('*', ev => { counts[ev.type] = (counts[ev.type] || 0) + 1; });
      client.subscribeAllMids();
      client.subscribeLiquidations();
      client.watchSymbol('BTC', { interval: '1m' });
      client.start();
      await sleep(liveMs);
      const st = client.getStats();
      console.log('  事件计数(节流后):', JSON.stringify(counts));
      ['hyperliquid', 'binance-futures'].forEach(name => {
        const s = st.sources[name];
        console.log('  ' + name + ': state=' + s.state + ' msgCount=' + s.msgCount +
          ' lastLatencyMs=' + s.lastLatencyMs + ' avgLatencyMs=' + s.avgLatencyMs +
          ' reconnects=' + s.reconnects + (s.note ? ' note=' + s.note : ''));
      });
      const lp = client.getLivePrice('BTC');
      console.log('  BTC live price:', lp ? lp.price + ' (' + lp.source + ', age ' + lp.ageMs + 'ms)' : '无');
      check('HL 实测收到消息', () => {
        assert.ok(st.sources.hyperliquid.msgCount > 0,
          'HL msgCount=0（可能无外网或被地区限制）state=' + st.sources.hyperliquid.state);
      });
      if (st.sources['binance-futures'].msgCount === 0) {
        console.log('  注意: Binance 合约 WS 本环境无消息（疑似地区限制），已如实标注 degraded=' +
          st.sources['binance-futures'].degraded + ' state=' + st.sources['binance-futures'].state);
      }
      client.stop();
    }
  }

  console.log('\n结果: ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error('测试脚本异常:', e); process.exit(2); });
