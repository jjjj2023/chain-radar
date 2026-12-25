/* 链上雷达 v3.8 TVPro 逻辑模块自测: node tools/test-v38-tv.js */
'use strict';
const assert = require('assert');
const T = require('../js/tvpro.js');
let pass = 0;
function ok(name, fn) { fn(); pass++; console.log('ok -', name); }
function near(a, b, eps, msg) {
  assert.ok(a != null && Math.abs(a - b) <= (eps || 1e-9),
    (msg || '') + ' expected ' + b + ' got ' + a);
}
const C = (t, o, h, l, c, v) => ({ time: t, open: o, high: h, low: l, close: c, volume: v || 0 });
const series = (prices, t0) => prices.map((p, i) =>
  C((t0 == null ? 1700000000000 : t0) + i * 3600000, p, p * 1.01, p * 0.99, p, 100));

/* ---------- 基础 / 数据归一 ---------- */
ok('version 与全局导出结构', () => {
  assert.strictEqual(T.version, '3.14');
  assert.deepStrictEqual(T.FIB_LEVELS, [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1]);
  assert.ok(T.indicators && T.drawings && T.alerts && T.inertia);
  assert.strictEqual(globalThis.TVPro, T);
});
ok('normalizeCandles 双字段/数组/排序去重', () => {
  const cs = T.normalizeCandles([
    { t: 2000, o: 2, h: 3, l: 1, c: 2.5, v: 9 },
    [1000, 1, 2, 0.5, 1.5, 5],
    { time: 2000, open: 2, high: 4, low: 1, close: 3, volume: 7 }, // 同戳保留最后
    { time: 3000, open: 'x', high: 1, low: 1, close: 1 },
    null,
  ]);
  assert.strictEqual(cs.length, 2);
  assert.strictEqual(cs[0].close, 1.5);
  assert.strictEqual(cs[1].close, 3);
  assert.deepStrictEqual(T.normalizeCandles('nope'), []);
});

/* ---------- 1) 指标库 ---------- */
ok('MA 参数可调 + 预热 null', () => {
  assert.deepStrictEqual(T.ma([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]);
  near(T.ma([1, 2, 3, 4, 5], { period: 5 })[4], 3);
  near(T.ma(series([10, 20, 30]), 2)[2], 25); // 蜡烛输入取 close
});
ok('EMA SMA 种子 / first 种子', () => {
  const e = T.ema([10, 11, 12, 13, 13], 3);
  assert.deepStrictEqual(e.slice(0, 2), [null, null]);
  near(e[2], 11); near(e[3], 12); near(e[4], 12.5);
  near(T.ema([10, 20], { period: 3, seed: 'first' })[1], 15); // k=0.5
});
ok('RSI Wilder / 平盘 50 / 只涨 100 只跌 0', () => {
  const r = T.rsi([10, 11, 10, 11], 2);
  near(r[2], 50); near(r[3], 75);
  near(T.rsi(new Array(20).fill(50), 14)[19], 50);
  near(T.rsi(Array.from({ length: 30 }, (_, i) => i + 1), 14)[29], 100);
  near(T.rsi(Array.from({ length: 30 }, (_, i) => 100 - i), 14)[29], 0);
});
ok('MACD 默认 12/26/9 柱×2 + 参数可调', () => {
  const flat = T.macd(new Array(60).fill(100));
  assert.strictEqual(flat.dif[24], null); near(flat.dif[25], 0);
  assert.strictEqual(flat.dea[32], null); near(flat.dea[33], 0); near(flat.hist[59], 0);
  const up = Array.from({ length: 80 }, (_, i) => 100 + i);
  const m2 = T.macd(up), m1 = T.macd(up, { histFactor: 1 });
  assert.ok(m2.dif[79] > 0);
  near(m2.hist[79], m1.hist[79] * 2, 1e-9);
  const fast = T.macd(up, { fast: 2, slow: 3, signal: 2 });
  assert.ok(fast.dea[10] != null, '小参数预热更短');
});
ok('BOLL 中轨/上下轨/%B/带宽', () => {
  const b = T.boll([1, 2, 3, 4, 5], { period: 5, mult: 2 });
  near(b.mid[4], 3);
  near(b.upper[4], 3 + 2 * Math.SQRT2, 1e-9);
  near(b.lower[4], 3 - 2 * Math.SQRT2, 1e-9);
  near(b.pctB[4], (5 - (3 - 2 * Math.SQRT2)) / (4 * Math.SQRT2), 1e-9);
  const flat = T.boll(new Array(30).fill(50), 20);
  near(flat.upper[29], 50); near(flat.pctB[29], 0.5);
});
ok('KDJ 9/3/3 与参数可调', () => {
  const flat = Array.from({ length: 12 }, (_, i) => C(i, 100, 110, 90, 100));
  let k = T.kdj(flat, 9);
  assert.strictEqual(k.k[7], null);
  near(k.k[11], 50); near(k.d[11], 50); near(k.j[11], 50);
  flat.push(C(12, 100, 110, 90, 110)); // RSV=100
  k = T.kdj(flat, { period: 9, m1: 3, m2: 3 });
  near(k.k[12], 200 / 3, 1e-9); near(k.d[12], 500 / 9, 1e-9); near(k.j[12], 800 / 9, 1e-9);
});
ok('ATR Wilder', () => {
  const cs = [C(0, 100, 100, 100, 100)];
  for (let i = 1; i < 20; i++) cs.push(C(i, 100, 105, 95, 100)); // TR 恒 10
  const a = T.atr(cs, 14);
  assert.strictEqual(a[13], null); near(a[14], 10); near(a[19], 10);
  near(T.atr(cs, { period: 5 })[5], 10);
});
ok('VWAP 累计 / 滚动 / 按日重置 / 无量退化', () => {
  const cs = [C(0, 10, 12, 8, 10, 1), C(1, 20, 23, 17, 20, 3)]; // tp=10,20
  const v = T.vwap(cs);
  near(v[0], 10); near(v[1], 17.5);
  near(T.vwap(cs, { period: 1 })[1], 20); // 滚动 1 根 = 当根典型价
  const day = 86400000;
  const cs2 = [C(0, 10, 12, 8, 10, 1), C(day, 20, 23, 17, 20, 3)];
  near(T.vwap(cs2, { anchor: 'day' })[1], 20); // 跨 UTC 日重置
  near(T.vwap([C(0, 10, 12, 8, 10, 0), C(1, 20, 23, 17, 20, 0)])[1], 15);
  assert.strictEqual(T.vwap(cs, { anchorIndex: 1 })[0], null);
});
ok('computeIndicators 全套与子集', () => {
  const cs = series(Array.from({ length: 120 }, (_, i) => 100 + i * 0.5));
  const all = T.computeIndicators(cs);
  assert.ok(all.ma.ma7 && all.ma.ma99 && all.ema.ema12 && all.rsi &&
    all.macd.dif && all.boll.upper && all.kdj.k && all.atr && all.vwap);
  assert.strictEqual(all.rsi.length, 120);
  const sub = T.computeIndicators(cs, { rsi: 6, ma: [5] });
  assert.deepStrictEqual(Object.keys(sub).sort(), ['ma', 'rsi']);
  assert.ok(sub.rsi[6] != null);
});
ok('指标非法周期抛 RangeError / 空输入', () => {
  assert.throws(() => T.ma([1, 2], 0), RangeError);
  assert.throws(() => T.macd([1, 2], { fast: -1 }), RangeError);
  assert.deepStrictEqual(T.ema([], 12), []);
  assert.deepStrictEqual(T.kdj([], 9), { k: [], d: [], j: [] });
});
ok('crossState / lastCross', () => {
  assert.strictEqual(T.crossState(1, 3, 2, 2), 'up');
  assert.strictEqual(T.crossState(3, 1, 2, 2), 'down');
  assert.strictEqual(T.crossState(1, 1.5, 2, 2), null);
  assert.strictEqual(T.crossState(null, 3, 2, 2), null);
  assert.strictEqual(T.lastCross([1, 3], [2, 2]), 'up');
});

/* ---------- 2) 画线几何 ---------- */
const trend = T.createDrawing('trendline', [{ time: 0, price: 100 }, { time: 10, price: 110 }], { id: 't1' });
const hline = T.createDrawing('horizontal', [{ time: 0, price: 105 }], { id: 'h1' });
const ray = T.createDrawing('ray', [{ time: 0, price: 100 }, { time: 10, price: 110 }], { id: 'r1' });
const fib = T.createDrawing('fibonacci', [{ time: 0, price: 100 }, { time: 10, price: 200 }], { id: 'f1' });
const rect = T.createDrawing('rectangle', [{ time: 0, price: 120 }, { time: 10, price: 100 }], { id: 'b1' });

ok('createDrawing 别名归一 / 非法抛错', () => {
  assert.strictEqual(trend.type, 'trend');
  assert.strictEqual(hline.type, 'hline');
  assert.strictEqual(fib.type, 'fib');
  assert.strictEqual(rect.type, 'rect');
  assert.throws(() => T.createDrawing('spiral', [{ time: 0, price: 1 }]), TypeError);
  assert.throws(() => T.createDrawing('trend', [{ time: 0, price: 1 }]), TypeError);
  assert.strictEqual(T.validateDrawing({ type: 'ray', points: [{ time: 0, price: 1 }, { time: 0, price: 1 }] }), false);
});
ok('fibLevels 七档价位', () => {
  const lv = T.fibLevels(fib);
  assert.strictEqual(lv.length, 7);
  near(lv[0].price, 100); near(lv[1].price, 123.6); near(lv[3].price, 150);
  near(lv[4].price, 161.8); near(lv[6].price, 200);
  assert.strictEqual(lv[4].label, '0.618');
  near(T.fibLevels(200, 100)[4].price, 138.2); // 反向锚点
});
ok('drawingPriceAt trend 段内/段外 ray 外推 hline 恒定', () => {
  near(T.drawingPriceAt(trend, 5), 105);
  assert.strictEqual(T.drawingPriceAt(trend, 15), null);
  near(T.drawingPriceAt(ray, 20), 120);
  assert.strictEqual(T.drawingPriceAt(ray, -5), null);
  near(T.drawingPriceAt(hline, 99999), 105);
  assert.strictEqual(T.drawingPriceAt(fib, 5), null);
});
ok('rectBounds / drawingBounds', () => {
  assert.deepStrictEqual(T.rectBounds(rect),
    { timeStart: 0, timeEnd: 10, priceLow: 100, priceHigh: 120 });
  assert.strictEqual(T.drawingBounds(ray).timeEnd, null); // 向右无界
  near(T.drawingBounds(fib).priceHigh, 200);
  near(T.drawingBounds(trend).priceLow, 100);
});
ok('serialize/deserialize 往返 + 旧格式 + 脏数据', () => {
  const styled = T.createDrawing('trend', trend.points,
    { id: 's1', style: { color: '#f0b90b' }, meta: { note: '支撑' }, symbol: 'BTC' });
  const raw = T.serializeDrawings([styled, hline, { type: 'bad', points: [] }]);
  const back = T.deserializeDrawings(raw);
  assert.strictEqual(back.length, 2);
  assert.strictEqual(back[0].style.color, '#f0b90b');
  assert.strictEqual(back[0].meta.note, '支撑');
  assert.strictEqual(back[0].symbol, 'BTC');
  // chart.js 旧格式裸数组
  const legacy = T.deserializeDrawings(JSON.stringify([
    { id: 'd1', type: 'hline', points: [{ time: 1, price: 2 }] }]));
  assert.strictEqual(legacy.length, 1);
  assert.deepStrictEqual(T.deserializeDrawings('{oops'), []);
  assert.deepStrictEqual(T.deserializeDrawings(''), []);
});
ok('moveDrawing / cloneDrawing 不改原对象', () => {
  const moved = T.moveDrawing(trend, 5, -10);
  near(moved.points[0].price, 90); assert.strictEqual(moved.points[1].time, 15);
  near(trend.points[0].price, 100);
  const cl = T.cloneDrawing(trend);
  cl.points[0].price = 1;
  near(trend.points[0].price, 100);
});
ok('命中检测 屏幕模式 trend/hline/ray 延长', () => {
  const geom = {
    tol: 6, left: 0, plotW: 400, paneY: 0, paneH: 300,
    xOfTime: (t) => t * 10, yOfPrice: (p) => 300 - p,
  };
  // trend: (0,200)-(100,190)，中点 (50,195)
  assert.ok(T.hitTestDrawing(trend, { x: 50, y: 196 }, geom));
  assert.ok(!T.hitTestDrawing(trend, { x: 50, y: 150 }, geom));
  assert.ok(!T.hitTestDrawing(trend, { x: 200, y: 180 }, geom), '段外延长不命中');
  assert.ok(T.hitTestDrawing(ray, { x: 200, y: 180 }, geom), '射线延长命中');
  assert.ok(!T.hitTestDrawing(ray, { x: -50, y: 205 }, geom), '射线反向不命中');
  assert.ok(T.hitTestDrawing(hline, { x: 300, y: 197 }, geom)); // y=195
  assert.ok(!T.hitTestDrawing(hline, { x: 300, y: 180 }, geom));
});
ok('命中检测 屏幕模式 fib/rect + hitTestDrawings 取最上层', () => {
  const geom = {
    tol: 5, left: 0, plotW: 400, paneY: 0, paneH: 300,
    xOfTime: (t) => t * 10, yOfPrice: (p) => 300 - p,
  };
  // fib 0.5 档 price=150 -> y=150，x 在锚点右侧
  assert.ok(T.hitTestDrawing(fib, { x: 200, y: 152 }, geom));
  assert.ok(!T.hitTestDrawing(fib, { x: 200, y: 130 }, geom));
  // rect: x 0..100, y 180..200
  assert.ok(T.hitTestDrawing(rect, { x: 50, y: 190 }, geom), '内部命中');
  assert.ok(!T.hitTestDrawing(rect, { x: 50, y: 190 },
    Object.assign({}, geom, { rectInterior: false })), 'edgeOnly 内部不命中');
  assert.ok(T.hitTestDrawing(rect, { x: 50, y: 181 },
    Object.assign({}, geom, { rectInterior: false })), 'edgeOnly 边命中');
  const hit = T.hitTestDrawings([hline, trend], { x: 50, y: 195 }, geom);
  assert.strictEqual(hit.id, 't1', '靠后为最上层');
  assert.strictEqual(T.hitTestDrawings([hline], { x: 50, y: 10 }, geom), null);
});
ok('命中检测 数据模式', () => {
  assert.ok(T.hitTestDrawing(hline, { time: 5, price: 105.4 }, { priceTol: 0.5 }));
  assert.ok(!T.hitTestDrawing(hline, { time: 5, price: 106 }, { priceTol: 0.5 }));
  assert.ok(T.hitTestDrawing(trend, { time: 5, price: 105.2 },
    { timeTol: 1, priceTol: 0.5 }));
  assert.ok(T.hitTestDrawing(fib, { time: 99, price: 161.9 }, { priceTol: 0.5 }));
  assert.ok(!T.hitTestDrawing(fib, { time: 99, price: 161.9 },
    { priceTol: 0.5, fibExtend: false }));
  assert.ok(T.hitTestDrawing(rect, { time: 5, price: 110 }, { priceTol: 0.5, timeTol: 1 }));
});
ok('穿越判定 hline 上穿/下穿/未穿/起点在线上不重复', () => {
  const up = T.crossesDrawing(hline, 104, 106);
  assert.strictEqual(up.direction, 'up'); near(up.levelPrice, 105);
  assert.strictEqual(T.crossesDrawing(hline, 106, 104).direction, 'down');
  assert.strictEqual(T.crossesDrawing(hline, 100, 104), null);
  assert.strictEqual(T.crossesDrawing(hline, 105, 106), null);
  assert.ok(T.priceCrossedDrawing(hline, 104, 105), '恰好到达算穿越');
});
ok('穿越判定 trend/ray/fib/rect', () => {
  // trend 在 t=5 价格 105，t=6 价格 106
  const th = T.crossesDrawing(trend, { time: 5, price: 104 }, { time: 6, price: 107 });
  assert.strictEqual(th.direction, 'up'); near(th.levelPrice, 106);
  assert.strictEqual(T.crossesDrawing(trend,
    { time: 20, price: 1 }, { time: 21, price: 999 }), null, '段外不判');
  const rh = T.crossesDrawing(ray, { time: 15, price: 110 }, { time: 16, price: 120 });
  assert.strictEqual(rh.direction, 'up'); near(rh.levelPrice, 116);
  const fh = T.crossesDrawing(fib, { time: 20, price: 150 }, { time: 21, price: 170 });
  near(fh.level, 0.618); near(fh.levelPrice, 161.8);
  const bh = T.crossesDrawing(rect, { time: 5, price: 125 }, { time: 6, price: 115 });
  assert.strictEqual(bh.edge, 'top'); assert.strictEqual(bh.direction, 'down');
  assert.strictEqual(T.crossesDrawing(rect,
    { time: 50, price: 125 }, { time: 51, price: 115 }), null, '矩形时间外不判');
});

/* ---------- 3) 十字光标 + 惯性 ---------- */
ok('crosshairReadout OHLC/涨跌幅/量/振幅', () => {
  const cs = [C(1000, 100, 110, 95, 105, 1234), C(2000, 105, 115, 100, 99.75, 2000)];
  const r0 = T.crosshairReadout(cs, 0);
  near(r0.changePct, 5); // 第一根相对开盘
  assert.strictEqual(r0.direction, 'up'); assert.strictEqual(r0.volume, 1234);
  const r1 = T.crosshairReadout(cs, 1);
  near(r1.changePct, -5); // 相对上一根收盘 105
  near(r1.amplitudePct, 15 / 105 * 100, 1e-9);
  assert.strictEqual(r1.candle.c, 99.75);
  assert.strictEqual(T.crosshairReadout(cs, 5), null);
  assert.strictEqual(T.crosshairReadout(cs, 5, { clamp: true }).index, 1);
  assert.strictEqual(T.crosshairReadout([], 0), null);
});
ok('nearestCandleIndex 二分最近', () => {
  const cs = series([1, 2, 3, 4], 0); // time 0,1h,2h,3h
  assert.strictEqual(T.nearestCandleIndex(cs, 0), 0);
  assert.strictEqual(T.nearestCandleIndex(cs, 3600000 * 1.4), 1);
  assert.strictEqual(T.nearestCandleIndex(cs, 3600000 * 1.6), 2);
  assert.strictEqual(T.nearestCandleIndex(cs, 999999999), 3);
  assert.strictEqual(T.nearestCandleIndex([], 0), -1);
});
ok('惯性衰减 decayVelocity / inertiaStep 解析积分', () => {
  near(T.decayVelocity(1, 220), Math.exp(-1), 1e-12);
  near(T.decayVelocity(2, 0), 2);
  const step = T.inertiaStep(2, 220, { maxDtMs: 1000 });
  near(step.velocity, 2 * Math.exp(-1), 1e-12);
  near(step.delta, 2 * 220 * (1 - Math.exp(-1)), 1e-9);
  assert.ok(step.active);
  const dead = T.inertiaStep(0.001, 16);
  assert.strictEqual(dead.active, false);
  assert.strictEqual(dead.velocity, 0);
  near(T.inertiaTotalDisplacement(0.5), 110);
});
ok('estimateVelocity 采样估速 + createInertia 状态机', () => {
  near(T.estimateVelocity([{ x: 0, t: 0 }, { x: 10, t: 50 }, { x: 30, t: 100 }]), 0.3);
  assert.strictEqual(T.estimateVelocity([{ x: 0, t: 0 }]), 0);
  const inertia = T.createInertia({ velocity: 1 });
  assert.ok(inertia.active());
  let total = 0, guard = 0;
  while (inertia.active() && guard++ < 1000) total += inertia.step(16).delta;
  assert.ok(total > 200 && total < 220, '总位移趋近 v*tau=220, got ' + total);
  inertia.kick(-0.5); near(inertia.velocity(), -0.5);
  inertia.stop(); assert.strictEqual(inertia.active(), false);
});

/* ---------- 4) 警报引擎 ---------- */
ok('警报 price_cross 触发/方向过滤', () => {
  const ctx = { candles: series([99, 101]) };
  const hit = T.evaluateCondition({ type: 'price_cross', price: 100, direction: 'up' }, ctx);
  assert.ok(hit.matched && hit.triggered && hit.direction === 'up');
  const miss = T.evaluateCondition({ type: 'price_cross', price: 100, direction: 'down' }, ctx);
  assert.ok(!miss.matched);
  const above = T.evaluateCondition({ type: 'price_above', price: 100 }, ctx);
  assert.ok(above.matched && above.triggered);
});
ok('警报 RSI 超买/超卖边沿触发', () => {
  // RSI(2): 50 -> 100，穿越超买线 70
  const ob = T.evaluateCondition({ type: 'rsi_overbought', period: 2 },
    { candles: series([10, 10, 10, 11]) });
  assert.ok(ob.matched && ob.triggered, JSON.stringify(ob));
  near(ob.value, 100);
  // 已在超买区持续：matched 但不重复 triggered
  const stay = T.evaluateCondition({ type: 'rsi_overbought', period: 2 },
    { candles: series([10, 10, 10, 11, 12]) });
  assert.ok(stay.matched && !stay.triggered);
  const os = T.evaluateCondition({ type: 'rsi_oversold', period: 2 },
    { candles: series([10, 10, 10, 9]) });
  assert.ok(os.matched && os.triggered);
  near(os.value, 0);
});
ok('警报 MACD 金叉 / 均线金叉', () => {
  const sine = series(Array.from({ length: 300 }, (_, i) => 100 + 20 * Math.sin(i / 15)));
  const m = T.macd(sine);
  let gi = -1;
  for (let i = 1; i < sine.length; i++) {
    if (T.crossState(m.dif[i - 1], m.dif[i], m.dea[i - 1], m.dea[i]) === 'up') { gi = i; break; }
  }
  assert.ok(gi > 0);
  const macdHit = T.evaluateCondition({ type: 'macd_cross', direction: 'golden' },
    { candles: sine.slice(0, gi + 1) });
  assert.ok(macdHit.matched && macdHit.direction === 'golden');
  const maHit = T.evaluateCondition(
    { type: 'ma_cross', fastPeriod: 5, slowPeriod: 20, direction: 'up' },
    { candles: sine.slice(0, gi + 40) });
  assert.strictEqual(typeof maHit.matched, 'boolean');
  // 均线金叉精确截断验证
  const f = T.ma(sine, 5), s = T.ma(sine, 20);
  let mi = -1;
  for (let i = 1; i < sine.length; i++) {
    if (T.crossState(f[i - 1], f[i], s[i - 1], s[i]) === 'up') { mi = i; break; }
  }
  assert.ok(mi > 0);
  assert.ok(T.evaluateCondition(
    { type: 'ma_cross', fastPeriod: 5, slowPeriod: 20, direction: 'up' },
    { candles: sine.slice(0, mi + 1) }).triggered);
});
ok('警报 drawing_cross 内嵌画线 / 按 id 查', () => {
  const ctx = { candles: series([104, 106]) };
  const hit = T.evaluateCondition(
    { type: 'drawing_cross', drawing: hline, direction: 'up' }, ctx);
  assert.ok(hit.triggered); near(hit.levelPrice, 105);
  const byId = T.evaluateCondition(
    { type: 'drawing_cross', drawingId: 'h1' },
    Object.assign({ drawings: [hline] }, ctx));
  assert.ok(byId.triggered);
  const missing = T.evaluateCondition(
    { type: 'drawing_cross', drawingId: 'nope' }, ctx);
  assert.ok(!missing.matched);
});
ok('警报 AND/OR 组合', () => {
  // 价格上穿 100 且 RSI(2)=100（状态满足）-> AND 触发
  const hot = { candles: series([90, 95, 99, 101]) };
  const ruleAnd = {
    logic: 'AND',
    conditions: [
      { type: 'price_cross', price: 100, direction: 'up' },
      { type: 'rsi_overbought', period: 2 },
    ],
  };
  assert.ok(T.evaluateRule(ruleAnd, hot).fired);
  // RSI 低位时 AND 不触发、OR 触发
  const cold = { candles: series([110, 105, 99, 101]) };
  assert.ok(!T.evaluateRule(ruleAnd, cold).fired);
  assert.ok(T.evaluateRule(Object.assign({}, ruleAnd, { logic: 'OR' }), cold).fired);
});
ok('警报引擎 冷却/去重/历史/禁用/删除', () => {
  const engine = T.createAlertEngine({ cooldownMs: 3600000 });
  engine.addRule({
    id: 'a1', name: '破百', symbol: 'BTC',
    conditions: [{ type: 'price_cross', price: 100, direction: 'up' }],
  });
  const t0 = 1700000000000;
  const ctx1 = { candles: series([99, 101], t0) };
  const fired1 = engine.evaluate(ctx1);
  assert.strictEqual(fired1.length, 1);
  assert.strictEqual(fired1[0].ruleName, '破百');
  assert.ok(fired1[0].message.includes('上穿'));
  assert.strictEqual(engine.evaluate(ctx1).length, 0, '同一时刻去重');
  // 1 小时内再次上穿：冷却拦截
  const ctx2 = { candles: series([99, 102], t0 + 1800000) };
  assert.strictEqual(engine.evaluate(ctx2).length, 0, '冷却中');
  // 冷却过后放行
  const ctx3 = { candles: series([99, 103], t0 + 3600000 + 7200000) };
  assert.strictEqual(engine.evaluate(ctx3).length, 1);
  assert.strictEqual(engine.history().length, 2);
  engine.setEnabled('a1', false);
  assert.strictEqual(engine.evaluate(
    { candles: series([99, 104], t0 + 99999999) }).length, 0, '禁用不触发');
  assert.ok(engine.removeRule('a1'));
  assert.strictEqual(engine.listRules().length, 0);
  engine.clearHistory();
  assert.strictEqual(engine.history().length, 0);
});
ok('警报引擎 历史上限 / 非法规则抛错', () => {
  const engine = T.createAlertEngine({ maxHistory: 2 });
  engine.addRule({ id: 'x', conditions: [{ type: 'price_cross', price: 100 }] });
  for (let i = 0; i < 4; i++) {
    engine.evaluate({ candles: series([99, 101 + i], 1700000000000 + i * 7200000) });
  }
  assert.strictEqual(engine.history().length, 2);
  assert.throws(() => engine.addRule({ conditions: [{ type: 'nope' }] }), TypeError);
  assert.strictEqual(T.normalizeAlertRule({ conditions: [] }), null);
});

/* ---------- 5) 轻量回测 ---------- */
function vShape() {
  const prices = [];
  for (let i = 0; i < 30; i++) prices.push(100 - i);
  for (let i = 1; i < 40; i++) prices.push(70 + i * 2);
  for (let i = 1; i < 30; i++) prices.push(148 - i * 2);
  return series(prices);
}
ok('回测 均线交叉 V 形精确成交（次根开盘）', () => {
  const bt = T.backtest(vShape(), { type: 'ma_cross', fastPeriod: 5, slowPeriod: 10 },
    { feeRate: 0, slippageRate: 0 });
  assert.strictEqual(bt.tradeCount, 1);
  assert.strictEqual(bt.winCount, 1);
  near(bt.winRate, 1);
  near(bt.trades[0].entryPrice, 80);
  near(bt.trades[0].exitPrice, 136);
  assert.strictEqual(bt.trades[0].exitReason, 'signal');
  near(bt.totalReturnPct, 70, 1e-6);
  near(bt.finalEquity, 17000, 1e-6);
  assert.strictEqual(bt.equityCurve.length, vShape().length);
  assert.ok(bt.maxDrawdownPct > 0 && bt.maxDrawdownPct < 20);
});
ok('回测 手续费/滑点/仓位比例影响收益', () => {
  const free = T.backtest(vShape(), { type: 'ma_cross', fastPeriod: 5, slowPeriod: 10 },
    { feeRate: 0, slippageRate: 0 });
  const cost = T.backtest(vShape(), { type: 'ma_cross', fastPeriod: 5, slowPeriod: 10 },
    { feeRate: 0.001, slippageRate: 0.0005 });
  assert.ok(cost.totalReturnPct < free.totalReturnPct);
  assert.ok(cost.trades[0].fees > 0);
  near(cost.trades[0].entryPrice, 80 * 1.0005, 1e-9);
  near(cost.trades[0].exitPrice, 136 * 0.9995, 1e-9);
  const half = T.backtest(vShape(), { type: 'ma_cross', fastPeriod: 5, slowPeriod: 10 },
    { feeRate: 0, slippageRate: 0, positionPct: 0.5 });
  near(half.totalPnl, free.totalPnl / 2, 1e-6);
});
ok('回测 RSI 反转', () => {
  const prices = []; let p = 100;
  for (let i = 0; i < 25; i++) { p *= 0.97; prices.push(p); }
  for (let i = 0; i < 25; i++) { p *= 1.03; prices.push(p); }
  for (let i = 0; i < 10; i++) { p *= 0.98; prices.push(p); }
  const bt = T.backtest(series(prices), { type: 'rsi_reversal', period: 14 },
    { feeRate: 0, slippageRate: 0 });
  assert.strictEqual(bt.tradeCount, 1);
  assert.ok(bt.totalReturnPct > 40, 'got ' + bt.totalReturnPct);
  assert.strictEqual(bt.trades[0].exitReason, 'signal');
});
ok('回测 MACD 正弦多笔 + 胜率/回撤结构', () => {
  const sine = series(Array.from({ length: 300 }, (_, i) => 100 + 20 * Math.sin(i / 15)));
  const bt = T.backtest(sine, 'macd', { feeRate: 0, slippageRate: 0 });
  assert.strictEqual(bt.tradeCount, 3);
  near(bt.winRate, 1);
  assert.ok(bt.totalReturnPct > 100);
  assert.ok(bt.maxDrawdown >= 0 && bt.maxDrawdownPct >= 0);
  bt.trades.forEach((t) => {
    assert.ok(t.exitIndex > t.entryIndex);
    near(t.netPnl, t.grossPnl - t.fees, 1e-6);
  });
});
ok('回测 期末强制平仓 / close 成交 / 空数据 / 标注模拟', () => {
  const rising = series(Array.from({ length: 80 }, (_, i) => 50 + i));
  const bt = T.backtest(rising, { type: 'ma_cross', fastPeriod: 5, slowPeriod: 10 },
    { feeRate: 0, slippageRate: 0 });
  if (bt.tradeCount) {
    assert.strictEqual(bt.trades[bt.trades.length - 1].exitReason, 'forced_end');
  }
  const closeExec = T.backtest(vShape(),
    { type: 'ma_cross', fastPeriod: 5, slowPeriod: 10 },
    { feeRate: 0, slippageRate: 0, execution: 'close' });
  assert.strictEqual(closeExec.execution, 'close');
  assert.ok(closeExec.tradeCount >= 1);
  const empty = T.backtest([], 'macd');
  assert.strictEqual(empty.tradeCount, 0);
  near(empty.finalEquity, empty.initialCapital);
  near(empty.winRate, 0);
  assert.strictEqual(bt.simulated, true);
  assert.ok(bt.disclaimer.includes('仅模拟参考'));
  assert.throws(() => T.backtest(rising, 'grid_magic'), TypeError);
});

console.log('\n全部通过: ' + pass + ' 组');
