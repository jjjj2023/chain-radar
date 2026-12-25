/* 链上雷达 chart.js v3 自测: node tools/test-chart-v3.js */
'use strict';
const assert = require('assert');
const ChartEngine = require('../js/chart.js');
const I = ChartEngine._internals;
let pass = 0;
function ok(name, fn) { fn(); pass++; console.log('ok -', name); }
function near(a, b, eps, msg) {
  assert.ok(a != null && Math.abs(a - b) <= (eps || 1e-9),
    (msg || '') + ' expected ' + b + ' got ' + a);
}
const C = (t, o, h, l, c, v) => ({ t, o, h, l, c, v: v || 0 });

ok('MA', () => {
  const ma = I.smaSeries([1, 2, 3, 4, 5], 3);
  assert.deepStrictEqual(ma.slice(0, 2), [null, null]);
  near(ma[2], 2); near(ma[4], 4);
});
ok('EMA SMA种子', () => {
  const ema = I.emaSeries([10, 11, 12, 13, 13], 3); // 种子=(10+11+12)/3=11,k=0.5
  assert.deepStrictEqual(ema.slice(0, 2), [null, null]);
  near(ema[2], 11); near(ema[3], 12); near(ema[4], 12.5);
});
ok('MACD 常数序列=0 且预热期正确', () => {
  const m = I.macdSeries(new Array(60).fill(100));
  assert.strictEqual(m.dif[24], null); near(m.dif[25], 0);
  assert.strictEqual(m.dea[32], null); near(m.dea[33], 0); near(m.hist[59], 0);
  const up = I.macdSeries(Array.from({ length: 80 }, (_, i) => 100 + i));
  assert.ok(up.dif[79] > 0 && up.hist[79] != null, '上升趋势 DIF>0');
});
ok('RSI Wilder', () => {
  const r = I.rsiSeries([10, 11, 10, 11], 2);
  near(r[2], 50); near(r[3], 75);
  const up = I.rsiSeries(Array.from({ length: 30 }, (_, i) => i + 1), 14);
  near(up[29], 100);
  const dn = I.rsiSeries(Array.from({ length: 30 }, (_, i) => 100 - i), 14);
  near(dn[29], 0);
});
ok('KDJ', () => {
  const flat = Array.from({ length: 12 }, (_, i) => C(i, 100, 110, 90, 100));
  let k = I.kdjSeries(flat, 9);
  assert.strictEqual(k.k[7], null);
  near(k.k[11], 50); near(k.d[11], 50); near(k.j[11], 50);
  flat.push(C(12, 100, 110, 90, 110)); // RSV=100
  k = I.kdjSeries(flat, 9);
  near(k.k[12], 200 / 3, 1e-9); near(k.d[12], 500 / 9, 1e-9); near(k.j[12], 800 / 9, 1e-9);
});
ok('ATR Wilder', () => {
  const cs = [C(0, 100, 100, 100, 100)];
  for (let i = 1; i < 20; i++) cs.push(C(i, 100, 105, 95, 100)); // TR恒=10
  const atr = I.atrSeries(cs, 14);
  assert.strictEqual(atr[13], null); near(atr[14], 10); near(atr[19], 10);
});
ok('VWAP', () => {
  const cs = [C(0, 10, 12, 8, 10, 1), C(1, 20, 23, 17, 20, 3)]; // tp=10,20
  const v = I.vwapSeries(cs);
  near(v[0], 10); near(v[1], (10 * 1 + 20 * 3) / 4);
});
ok('BOLL', () => {
  const b = I.bollSeries(new Array(30).fill(50), 20, 2);
  near(b.mid[29], 50); near(b.upper[29], 50); near(b.lower[29], 50);
});
ok('parseInterval 秒级', () => {
  assert.strictEqual(I.parseInterval('1s'), 1000);
  assert.strictEqual(I.parseInterval('5s'), 5000);
  assert.strictEqual(I.parseInterval('15s'), 15000);
  assert.strictEqual(I.parseInterval('1m'), 60000);
  assert.strictEqual(I.parseInterval(5000), 5000);
  assert.strictEqual(I.parseInterval('x'), null);
});
ok('逐笔聚合 1s/5s/15s', () => {
  const base = 1700000010000; // 对齐 5s/15s 桶需自查 floor
  const ticks = [
    { time: base, price: 100, qty: 1, side: 'buy' },
    { time: base + 400, price: 102, qty: 2, side: 'sell' },
    { time: base + 900, price: 101, qty: 1, side: 'buy' },
    { time: base + 1200, price: 103, qty: 3, side: 'buy' },
    { time: base + 6000, price: 99, qty: 1, side: 'sell' },
  ];
  const s1 = ChartEngine.aggregateTrades(ticks, '1s');
  assert.strictEqual(s1.length, 3);
  assert.deepStrictEqual([s1[0].open, s1[0].high, s1[0].low, s1[0].close, s1[0].volume],
    [100, 102, 100, 101, 4]);
  near(s1[0].delta, 0); near(s1[1].cvd, 3); // 0 +3
  const s5 = ChartEngine.aggregateTrades(ticks, '5s');
  assert.strictEqual(s5.length, 2);
  near(s5[0].volume, 7); near(s5[0].close, 103);
  const s15 = ChartEngine.aggregateTrades(ticks, '15s');
  assert.strictEqual(s15.length, 1);
  near(s15[0].high, 103); near(s15[0].low, 99); near(s15[0].volume, 8);
});
ok('K线聚合到秒级桶', () => {
  const base = 1700000010000;
  const ones = Array.from({ length: 15 }, (_, i) =>
    ({ time: base + i * 1000, open: 100 + i, high: 101 + i, low: 99 + i, close: 100.5 + i, volume: 1 }));
  const five = ChartEngine.aggregateCandles(ones, '5s');
  assert.strictEqual(five.length, 3);
  near(five[0].open, 100); near(five[0].close, 104.5); near(five[0].volume, 5);
  near(five[0].high, 105); near(five[0].low, 99);
});
ok('标记聚合 同像素徽标+代表标记', () => {
  const mk = (side, usd) => ({ side, sizeUsd: usd, score: null });
  const items = [
    { x: 10, y: 10, marker: mk('buy', 1000) },
    { x: 14, y: 12, marker: mk('sell', 500000) },
    { x: 11, y: 15, marker: mk('buy', 2000) },
    { x: 200, y: 200, marker: mk('sell', 3000) },
  ];
  const cl = I.aggregateMarkers(items, 20, 20);
  assert.strictEqual(cl.length, 2);
  const big = cl.find(c => c.count === 3);
  assert.strictEqual(big.buy, 2); assert.strictEqual(big.sell, 1);
  assert.strictEqual(big.rep.sizeUsd, 500000);
  assert.ok(I.aggregationCell(5000, 3) > 0 && I.aggregationCell(5000, 3) <= 56);
  assert.strictEqual(I.aggregationCell(100, 10), 0);
});
ok('标记筛选 字符串形式/off/large/open/watched', () => {
  const ms = I.normalizeMarkers([
    { time: 1, side: 'buy', kind: 'open', sizeUsd: 200000, address: '0xABC' },
    { time: 2, side: 'sell', kind: 'close', sizeUsd: 1000, address: '0xdef' },
  ]);
  assert.strictEqual(I.filterMarkers(ms, 'off').length, 0);
  assert.strictEqual(I.filterMarkers(ms, 'all').length, 2);
  assert.strictEqual(I.filterMarkers(ms, 'open').length, 1);
  assert.strictEqual(I.filterMarkers(ms, { mode: 'large', minUsd: 100000 }).length, 1);
  assert.strictEqual(I.filterMarkers(ms, { mode: 'watched', watched: ['0xabc'] }).length, 1);
});
ok('画线命中检测 全类型', () => {
  const geom = { left: 0, plotW: 400, paneY: 0, paneH: 300, tol: 8,
    yOfPrice: p => 300 - p }; // price 100->y200, 200->y100
  const trend = { type: 'trend', points: [{ time: 0, price: 0 }, { time: 1, price: 0 }] };
  assert.ok(I.hitTestDrawing(trend, [{ x: 0, y: 0 }, { x: 100, y: 100 }], 50, 53, geom));
  assert.ok(!I.hitTestDrawing(trend, [{ x: 0, y: 0 }, { x: 100, y: 100 }], 50, 80, geom));
  const arrow = { type: 'arrow', points: trend.points };
  assert.ok(I.hitTestDrawing(arrow, [{ x: 0, y: 100 }, { x: 100, y: 100 }], 95, 104, geom));
  const hline = { type: 'hline', points: [{ time: 0, price: 100 }] };
  assert.ok(I.hitTestDrawing(hline, [{ x: 50, y: 200 }], 300, 205, geom));
  assert.ok(!I.hitTestDrawing(hline, [{ x: 50, y: 200 }], 300, 220, geom));
  const vline = { type: 'vline', points: [{ time: 0, price: 100 }] };
  assert.ok(I.hitTestDrawing(vline, [{ x: 120, y: 200 }], 124, 40, geom));
  assert.ok(!I.hitTestDrawing(vline, [{ x: 120, y: 200 }], 140, 40, geom));
  const rect = { type: 'rect', points: trend.points };
  const rpts = [{ x: 50, y: 50 }, { x: 150, y: 150 }];
  assert.ok(I.hitTestDrawing(rect, rpts, 50, 100, geom));   // 边
  assert.ok(I.hitTestDrawing(rect, rpts, 100, 100, geom));  // 内部选中
  assert.ok(!I.hitTestDrawing(rect, rpts, 200, 100, geom));
  const fib = { type: 'fib', points: [{ time: 0, price: 100 }, { time: 1, price: 200 }] };
  const fpts = [{ x: 50, y: 200 }, { x: 150, y: 100 }];
  assert.ok(I.hitTestDrawing(fib, fpts, 200, 300 - 161.8, geom)); // 0.618 线
  assert.ok(!I.hitTestDrawing(fib, fpts, 200, 300 - 130, geom));
  assert.ok(!I.hitTestDrawing(fib, fpts, 10, 300 - 161.8, geom)); // 锚点左侧
});
ok('成交量分布 POC/价值区', () => {
  const cs = [];
  for (let i = 0; i < 10; i++) cs.push(C(i, 100, 101, 99, 100.5, 10)); // 量集中 99-101
  cs.push(C(10, 120, 121, 119, 119.5, 1));
  const prof = I.volumeProfile(cs, 0, cs.length - 1, 22);
  assert.ok(prof.poc.price > 98 && prof.poc.price < 102, 'POC near 100: ' + prof.poc.price);
  assert.ok(prof.valueArea.pct >= 0.7);
  assert.ok(prof.rows.reduce((a, r) => a + r.total, 0) > 100);
});
ok('盘口归一/大单墙', () => {
  const book = I.normalizeBook({
    bids: [[100, 1], [99, 1], [98, 50], [97, 1], [96, 1], [95, 1]],
    asks: [[101, 1], [102, 1], [103, 1]],
  });
  near(book.mid, 100.5); near(book.spread, 1);
  assert.strictEqual(book.bids[0].price, 100);
  near(book.bids[book.bids.length - 1].cum, 55);
  assert.ok(book.walls.some(w => w.side === 'bid' && w.price === 98), '买墙识别');
  assert.deepStrictEqual(I.normalizeBook(null).bids, []);
});
ok('性能冒烟 5000K线指标+5000标记聚合', () => {
  const cs = Array.from({ length: 5000 }, (_, i) => {
    const p = 100 + Math.sin(i / 50) * 10;
    return C(i * 1000, p, p + 1, p - 1, p + 0.5, 10);
  });
  const t0 = Date.now();
  I.macdSeries(cs.map(c => c.c)); I.kdjSeries(cs); I.atrSeries(cs);
  I.vwapSeries(cs); I.volumeProfile(cs, 0, 4999, 28);
  const items = Array.from({ length: 5000 }, (_, i) => ({
    x: (i * 37) % 1200, y: (i * 91) % 600,
    marker: { side: i % 2 ? 'sell' : 'buy', sizeUsd: i * 100, score: null },
  }));
  const cl = I.aggregateMarkers(items, 40, 40);
  const ms = Date.now() - t0;
  assert.ok(cl.length < 600, '聚合后徽标有界: ' + cl.length);
  assert.ok(ms < 1000, '耗时 ' + ms + 'ms');
  console.log('   (5000根+5000标记纯计算 ' + ms + 'ms, 徽标 ' + cl.length + ')');
});
console.log('\n全部通过: ' + pass + ' 组');
