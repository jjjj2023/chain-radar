'use strict';
/* v3.63 核心修复测试：插针新鲜度/量未知/迟到判定、极端共振凑数、
   单指标周期不定性、基差口径、爆仓时间窗、三版块 CSS 滚动。 */
const fs = require('fs');
const path = require('path');
const W = require('../js/wick.js');
const X = require('../js/extreme.js');
let pass = 0, fail = 0;
function ok(name, cond) { if (cond) { pass++; } else { fail++; console.log('FAIL', name); } }

function base(n, volFn) {
  const cs = []; let p = 100;
  for (let i = 0; i < n; i++) {
    const o = p, c = p * (1 + (i % 2 ? 0.001 : -0.001));
    cs.push({ time: 1700000000000 + i * 900000, open: o,
      high: Math.max(o, c) * 1.002, low: Math.min(o, c) * 0.998, close: c,
      volume: volFn ? volFn(i) : 1000 });
    p = c;
  }
  return cs;
}
function pinCandle(cs, vol) {
  const last = cs[cs.length - 1];
  cs.push({ time: last.time + 900000, open: 100, high: 100.3, low: 94,
    close: 100.1, volume: vol == null ? 3000 : vol });
  return cs;
}

/* ── 1 信号 at = 收盘时刻 time+15m ── */
let r = W.scan(pinCandle(base(60)), {});
ok('下插针已确认', r.latest && r.latest.confirmed === true);
ok('at=收盘时刻 time+15m', r.latest && r.latest.at === r.latest.time + 15 * 60000 &&
  r.latest.closeTime === r.latest.at);
ok('closeTimeOf 用 at', W.closeTimeOf(r.latest) === r.latest.at);
ok('closeTimeOf 旧信号 time+15m',
  W.closeTimeOf({ time: 1000000 }) === 1000000 + 15 * 60000);

/* ── 2 旧针：墙钟新鲜度（ageBars=0 但收盘已久不提醒/不入账） ── */
const cfg = Object.assign(W.defaultConfig(), { minScore: 0 });
const sig = r.latest;
ok('收盘后10分钟可提醒', W.shouldAlert(cfg, sig, 0, sig.at + 10 * 60000));
ok('收盘后44分钟可提醒', W.shouldAlert(cfg, sig, 0, sig.at + 44 * 60000));
ok('收盘后45分钟不提醒（旧针）', !W.shouldAlert(cfg, sig, 0, sig.at + 45 * 60000));
ok('收盘后2小时不提醒（数据冻结旧针）', !W.shouldAlert(cfg, sig, 0, sig.at + 2 * 3600e3));
ok('未收盘（收盘时刻在未来）不提醒', !W.shouldAlert(cfg, sig, 0, sig.at - 30 * 60000));
let ap = W.appendLedger([], { at: sig.at, symbol: 'BTC', kind: sig.kind,
  dir: sig.dir, score: sig.score, price: sig.price, evidence: [sig.evidence],
  metrics: { volRatio: sig.volRatio, volSamples: sig.volSamples } },
  sig.at + 10 * 60000);
ok('新鲜针入账且 at 为收盘时刻', ap.added && ap.entry.at === sig.at);
ap = W.appendLedger([], { at: sig.at, symbol: 'BTC', kind: sig.kind,
  dir: sig.dir, score: sig.score, price: sig.price, evidence: [], metrics: {} },
  sig.at + 46 * 60000);
ok('旧针不入账', !ap.added && /旧针不入账/.test(ap.reason));
ap = W.appendLedger([], { time: sig.time, symbol: 'BTC', kind: sig.kind,
  dir: sig.dir, score: sig.score, price: sig.price, evidence: [], metrics: {} },
  sig.at + 5 * 60000);
ok('只给开盘 time 时入账 at 自动+15m', ap.added && ap.entry.at === sig.time + 15 * 60000);

/* ── 3 量未知：不确认/不提醒/不入账，标未确认（量未知） ── */
r = W.scan(pinCandle(base(60, () => 0)), {});
ok('量全缺失不进确认列表', !r.latest && r.signals.length === 0);
ok('量未知标未确认', r.unconfirmed.length === 1 &&
  r.unconfirmed[0].confirmed === false &&
  /未确认（量未知）/.test(r.unconfirmed[0].unconfirmedReason));
ok('量未知 unknown 通道明示', /未确认（量未知）/.test(r.unknown || ''));
ok('量未知不提醒', !W.shouldAlert(cfg,
  Object.assign({}, r.unconfirmed[0], { ageBars: 0 }),
  0, r.unconfirmed[0].at + 60000));
ap = W.appendLedger([], { at: r.unconfirmed[0].at, symbol: 'BTC',
  kind: '下插针', dir: '做多', score: 80, price: 100, evidence: [],
  confirmed: false, volRatio: null, metrics: {} },
  r.unconfirmed[0].at + 60000);
ok('量未知不入账', !ap.added && /量未知/.test(ap.reason));
/* 量样本<10：量比算得出（3倍）也不确认 */
r = W.scan(pinCandle(base(60, i => (i >= 55 ? 1000 : 0))), {});
ok('量样本5根不确认', !r.latest && r.unconfirmed.length === 1 &&
  r.unconfirmed[0].volSamples === 5 && r.unconfirmed[0].volRatio >= 1.3);
ap = W.appendLedger([], { at: Date.now(), symbol: 'BTC', kind: '下插针',
  dir: '做多', score: 80, price: 100, evidence: [],
  metrics: { volRatio: 3, volSamples: 5 } }, Date.now());
ok('metrics 量样本<10 不入账', !ap.added);

/* ── 4 conclusionText 只统计近端 ageBars≤4 并写最旧多久 ── */
let txt = W.conclusionText([{ symbol: 'AAA', latest:
  { dir: '做多', kind: '下插针', score: 80, ageBars: 10, confirmed: true } }]);
ok('旧针不算近端', /暂无近端确认插针/.test(txt) && /不冒充刚确认/.test(txt) &&
  !/1 个币近端/.test(txt));
txt = W.conclusionText([
  { symbol: 'AAA', latest: { dir: '做多', kind: '下插针', score: 80, ageBars: 2, confirmed: true } },
  { symbol: 'BBB', latest: { dir: '做空', kind: '上插针', score: 70, ageBars: 10, confirmed: true } }]);
ok('只统计近端并报最旧', /1 个币近端/.test(txt) &&
  /最旧一根是2根15m前收盘确认（约30分钟前收盘，不是刚确认）/.test(txt) &&
  /另有1个更旧的未计入近端/.test(txt));
ok('结论保留证据分非胜率+山寨只做空',
  /证据分非胜率/.test(txt) && /山寨只做空/.test(txt));
txt = W.conclusionText([{ symbol: 'AAA', latest:
  { dir: '做空', kind: '上插针', score: 80, ageBars: 0, confirmed: true } }]);
ok('ageBars=0 才说刚收盘', /最旧一根是0根15m前收盘确认（刚收盘）/.test(txt));

/* ── 5 成绩单判定宽限≤15分钟，迟到标错过不用现价冒充 ── */
const t0 = 1700000000000;
const led = W.appendLedger([], { at: t0, symbol: 'BTC', kind: '下插针',
  dir: '做多', score: 80, price: 100, evidence: ['x'], metrics: {} },
  t0 + 60000).list;
ok('判定宽限常量15分钟', W.JUDGE_GRACE_MS === 15 * 60000);
let judged = W.judgeLedger(led, () => 110, t0 + 3600e3 + 14 * 60000);
ok('到期后14分钟可判定', judged.list[0].h1 === 10);
judged = W.judgeLedger(led, () => 110, t0 + 3600e3 + 15 * 60000);
ok('到期后恰15分钟可判定', judged.list[0].h1 === 10);
judged = W.judgeLedger(led, () => 110, t0 + 3600e3 + 16 * 60000);
ok('迟到16分钟标错过不用现价冒充',
  judged.list[0].h1 == null && judged.list[0].h1Missed === true);
ok('成绩单文案写15分钟', /超15分钟标错过/.test(W.scorecard(led).note));

/* ── 6 极端共振：布林收窄 signed=0 不凑数，同向极端须≥3 ── */
function series(n, fn) {
  const cs = []; let p = 100;
  for (let i = 0; i < n; i++) {
    const o = p; p = p * (1 + fn(i));
    cs.push({ time: 1700000000000 + i * 3600000, open: o,
      high: Math.max(o, p) * 1.003, low: Math.min(o, p) * 0.997,
      close: p, volume: 1000 });
  }
  return cs;
}
/* 先剧烈后极平：布林收窄极端(signed=0) + 费率极端 + 插针极端 = 极端3个但同向仅2 */
let cs = series(140, i => (i < 80 ? (i % 2 ? 0.02 : -0.02)
  : (i % 2 ? 0.0005 : -0.0005)));
let res = X.resonance({ candles: cs, fundingPct8h: -0.05, oiChangePct: 1,
  change24hPct: 0.2, wick: { kind: '下插针', score: 85 } });
const boll = res.parts.find(p => p.name === '布林带宽');
ok('布林收窄极端但 signed=0', boll.extreme === true && boll.signed === 0 &&
  res.squeeze === true);
ok('收窄不凑数：极端3同向2不共振', res.extremeCount === 3 &&
  res.directionalExtremeCount === 2 && res.sameDir === 2 &&
  res.resonant === false);
ok('未共振文案写同向≥3', /同向极端≥3/.test(res.note));
/* 同向极端≥3 才共振（暴跌夹具，爆仓带1h窗口） */
cs = series(120, i => (i < 90 ? 0.001 : -0.012));
cs[cs.length - 1].volume = 4000;
res = X.resonance({ candles: cs, fundingPct8h: -0.05, oiChangePct: 25,
  change24hPct: -15, wick: { kind: '下插针', score: 85 },
  liquidations: { available: true, shortUsd: 100000, longUsd: 3000000,
    windowMin: 60 }, oiUsd: 100000000 });
ok('同向极端≥3共振', res.resonant === true && res.sameDir >= 3);
ok('共振文案保留证据分非胜率+山寨只做空',
  /证据分非胜率/.test(res.note) && /山寨只做空/.test(res.note));

/* ── 7 爆仓时间窗：无窗口累积口径不判极端；有明细按近1h过滤 ── */
res = X.resonance({ candles: cs, fundingPct8h: -0.05, oiChangePct: 25,
  change24hPct: -15, wick: { kind: '下插针', score: 85 },
  liquidations: { available: true, shortUsd: 100000, longUsd: 3000000 },
  oiUsd: 100000000 });
let liqPart = res.parts.find(p => p.name === '爆仓占比');
ok('爆仓无时间窗标未知不计极端', liqPart.signed === null &&
  liqPart.extreme === false && res.unknowns.includes('爆仓占比') &&
  /累积口径/.test(liqPart.note));
const now = 1700100000000;
res = X.resonance({ candles: cs, fundingPct8h: 0.01, oiChangePct: 1,
  change24hPct: 0, now: now, oiUsd: 100000000,
  liquidations: { available: true, rows: [
    { side: 'long', sizeUsd: 5000000, time: now - 2 * 3600e3 },  /* 2h前，不算 */
    { side: 'short', sizeUsd: 100000, time: now - 10 * 60000 } ] } });
liqPart = res.parts.find(p => p.name === '爆仓占比');
ok('爆仓明细按近1h过滤', liqPart.signed != null && liqPart.extreme === false &&
  /近1h窗口/.test(liqPart.note) && /多爆0\.00%/.test(liqPart.note));
res = X.resonance({ candles: cs, fundingPct8h: 0.01, oiChangePct: 1,
  change24hPct: 0, oiUsd: 100000000,
  liquidations: { available: true, shortUsd: 0, longUsd: 3000000,
    windowMin: 30 } });
liqPart = res.parts.find(p => p.name === '爆仓占比');
ok('爆仓汇总带窗口可判极端并标注', liqPart.extreme === true &&
  /近30分钟窗口/.test(liqPart.note));

/* ── 8 周期合成：已知指标<3 数据不足不定性 ── */
let comp = X.cycleComposite([{ score: 5 }]);
ok('单指标周期数据不足', comp.label === '数据不足' && comp.score === null &&
  comp.insufficient === true && comp.coverage === '1/1');
comp = X.cycleComposite([{ score: 5 }, { score: 10 }, { score: null }]);
ok('两指标周期数据不足不定性', comp.label === '数据不足' && comp.score === null);
comp = X.cycleComposite([{ score: 5 }, { score: 10 }, { score: 15 },
  { score: null }]);
ok('三指标周期可合成定性', comp.score === 10 && comp.label === '底部区' &&
  comp.coverage === '3/4' && comp.insufficient === false);

/* ── 9 基差 desc 是瞬时溢价% 不是 %/8h ── */
const basisDef = X.CYCLE_DEFS.find(d => d.key === 'basis');
ok('基差desc瞬时溢价口径', /瞬时溢价%/.test(basisDef.desc) &&
  /不是%\/8h/.test(basisDef.desc) && !/溢价%\/8h等值/.test(basisDef.desc));

/* ── 10 CSS 三版块滚动规则存在 ── */
const css = fs.readFileSync(path.join(__dirname, '..', 'css', 'style.css'), 'utf8');
ok('css 三版块滚动规则', /#wickView,#extremeView,#cycleView\{[^}]*grid-column:1\/-1[^}]*overflow-y:auto/.test(css));
ok('css 三版块 hidden 不显示',
  /#wickView\[hidden\],#extremeView\[hidden\],#cycleView\[hidden\]\{display:none!important\}/.test(css));
ok('css 移动端底部padding避胶囊',
  /@media\(max-width:768px\)\{[^}]*#wickView,#extremeView,#cycleView\{padding:10px 10px 84px\}/.test(css));

console.log('test-v363-core: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
