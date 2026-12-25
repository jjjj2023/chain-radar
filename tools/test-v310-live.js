/* v3.10 子任务A：实时信号引擎（periodMs/liveTimingSignal/freshness/共振/tracker/延迟预算） */
const A = require('../js/analysis.js');
let pass = 0, fail = 0;
const ok = (n, c) => { c ? pass++ : (fail++, console.log('FAIL', n)); };

/* ── periodMs ── */
ok('periodMs 1m', A.periodMs('1m') === 60000);
ok('periodMs 3m', A.periodMs('3m') === 180000);
ok('periodMs 5m', A.periodMs('5m') === 300000);
ok('periodMs 15m', A.periodMs('15m') === 900000);
ok('periodMs 30m', A.periodMs('30m') === 1800000);
ok('periodMs 1h', A.periodMs('1h') === 3600000);
ok('periodMs 4h', A.periodMs('4h') === 14400000);
ok('periodMs 1d', A.periodMs('1d') === 86400000);
ok('periodMs unknown null', A.periodMs('2h') === null && A.periodMs('') === null && A.periodMs() === null);

/* ── 合成 K 线：60 根 1h，缓慢上行；最后一根形成中 ── */
const H = 3600000, T0 = 1700000000000; // 整点对齐不重要，candleTime 以最后一根为准
function gentle(n, step) {
  const out = []; let p = 100;
  for (let i = 0; i < n; i++) {
    p *= step;
    out.push({ time: T0 + i * H, open: p, high: p * 1.002, low: p * 0.998, close: p, volume: 1000 });
  }
  return out;
}
const cs = gentle(60, 1.001);
const lastT = cs[cs.length - 1].time;
const base12 = cs[cs.length - 1 - 12].close;
const jumpUp = base12 * 1.08;    // 近12根 +8% → score≈48，突破阈值70(scoreThr40)
const crashDn = base12 * 0.92;   // 近12根 -8% → 做空
const flatPx = base12;           // 近12根 0% → 中性

/* 盘中突破 → forming */
const sigF = A.liveTimingSignal(cs, { period: '1h', now: lastT + 10 * 60000, livePrice: jumpUp });
ok('forming state', sigF && sigF.state === 'forming');
ok('forming direction long', sigF.direction === '做多');
ok('forming crossed', sigF.crossed === true && sigF.prevScore < 40 && sigF.score >= 40);
ok('forming strength>=70', sigF.strength >= 70 && sigF.strength <= 95);
ok('forming fields', sigF.candleTime === lastT && sigF.triggerTime === lastT + 600000 &&
  sigF.ageMs === 0 && sigF.price === jumpUp && sigF.counterTrend === false);
ok('forming conditions zh', sigF.conditions.length >= 4 && sigF.conditions.some(c => /未收盘/.test(c)));
const mkF = sigF.marker;
ok('marker isomorphic', mkF && mkF.kind === 'ai-signal' && mkF.side === 'buy' &&
  mkF.entryPrice === jumpUp && Array.isArray(mkF.watchZone) && mkF.watchZone[1] === jumpUp &&
  mkF.invalidationPrice < jumpUp && mkF.trigger.threshold === 70 &&
  Array.isArray(mkF.trigger.conditions) && !!mkF.trigger.reason);
ok('marker forming label/detail', /做多/.test(mkF.label) && /形成中/.test(mkF.label) &&
  mkF.forming === true && mkF.period === '1h' && mkF.triggerTime === lastT + 600000 &&
  /预信号/.test(mkF.detail) && /未收盘/.test(mkF.detail) && /消失/.test(mkF.detail) && /误报/.test(mkF.detail));
ok('livePrice not mutate candles', cs[cs.length - 1].close !== jumpUp);

/* 收盘后 → confirmed */
const sigC = A.liveTimingSignal(cs, { period: '1h', now: lastT + H + 60000, livePrice: jumpUp });
ok('confirmed state', sigC.state === 'confirmed' && sigC.direction === '做多');
ok('confirmed marker', sigC.marker.forming === false && !/形成中/.test(sigC.marker.label) &&
  /已收盘确认/.test(sigC.marker.detail));

/* 未突破 → none / marker null */
const sigN = A.liveTimingSignal(cs, { period: '1h', now: lastT + 10 * 60000, livePrice: flatPx });
ok('none state', sigN.state === 'none' && sigN.direction === '中性' && sigN.marker === null && sigN.crossed === false);

/* 做空 forming */
const sigS = A.liveTimingSignal(cs, { period: '1h', now: lastT + 5 * 60000, livePrice: crashDn });
ok('short forming', sigS.state === 'forming' && sigS.direction === '做空' &&
  sigS.marker.side === 'sell' && /做空/.test(sigS.marker.label) && sigS.marker.invalidationPrice > crashDn);

/* 已在阈值外延续 → crossed=false */
const ramp = gentle(60, 1.01); // 每根+1%，近12根≈+12.7%，上一根已突破
const sigR = A.liveTimingSignal(ramp, { period: '1h', now: ramp.at(-1).time + 60000 });
ok('continuation not crossed', sigR.direction === '做多' && sigR.crossed === false);

/* 数据不足 → null */
ok('insufficient null', A.liveTimingSignal(cs.slice(0, 29), { period: '1h', now: lastT }) === null);
ok('empty null', A.liveTimingSignal([], {}) === null && A.liveTimingSignal(null, {}) === null);

/* ── signalFreshness ── */
const now0 = lastT + 600000;
ok('fresh 3min', (() => { const f = A.signalFreshness(mkF, now0 + 3 * 60000, '15m');
  return f.level === 'fresh' && f.ageMs === 180000 && f.label === '3分钟前'; })());
ok('aging >2 candles', (() => { const f = A.signalFreshness(mkF, now0 + 40 * 60000, '15m');
  return f.level === 'aging' && f.ageCandles > 2 && /变旧/.test(f.label); })());
ok('expired >6 candles', (() => { const f = A.signalFreshness(mkF, now0 + 100 * 60000, '15m');
  return f.level === 'expired' && /已过期/.test(f.label); })());
ok('expired flag', A.signalFreshness({ ...mkF, expired: true }, now0, '1h').level === 'expired');
ok('freshness period from marker', A.signalFreshness(mkF, now0 + 3 * H).level === 'aging');
ok('freshness null marker', A.signalFreshness(null, now0).level === 'expired');

/* ── multiPeriodResonance ── */
const res = A.multiPeriodResonance([
  { period: '15m', direction: '做多', strength: 78, state: 'forming' },
  { period: '1h', direction: '做多', strength: 82, state: 'confirmed' },
  { period: '4h', direction: '做多', strength: 80, state: 'confirmed' }]);
ok('resonance same dir', res.resonant === true && res.direction === '做多' &&
  res.bonus >= 5 && res.bonus <= 10 && /多周期共振/.test(res.label) && /形成中/.test(res.label));
const conf = A.multiPeriodResonance([
  { period: '15m', direction: '做多', strength: 78, state: 'forming' },
  { period: '1h', direction: '做空', strength: 85, state: 'confirmed' }]);
ok('resonance conflict', conf.resonant === false && conf.conflict === true && /冲突/.test(conf.label));
ok('resonance insufficient', A.multiPeriodResonance([
  { period: '15m', direction: '做多', strength: 78, state: 'forming' }]).resonant === false);
ok('resonance small neutral', A.multiPeriodResonance([
  { period: '15m', direction: '中性', strength: 55, state: 'none' },
  { period: '1h', direction: '做多', strength: 82, state: 'confirmed' }]).resonant === false);
ok('resonance larger neutral no bonus', A.multiPeriodResonance([
  { period: '15m', direction: '做空', strength: 80, state: 'forming' },
  { period: '1h', direction: '中性', strength: 55, state: 'none' }]).resonant === false);

/* ── tracker：去重 / 升级 / 跌回过期 ── */
const tr = A.createLiveSignalTracker({ threshold: 70 });
const u1 = tr.update({ symbol: 'BTC', period: '1h', candles: cs, price: jumpUp, now: lastT + 10 * 60000 });
ok('tracker forming event', u1.events.length === 1 && u1.events[0].type === 'forming' &&
  u1.signal.state === 'forming' && tr.current() && tr.current().forming === true);
const u2 = tr.update({ symbol: 'BTC', period: '1h', candles: cs, price: jumpUp * 1.001, now: lastT + 12 * 60000 });
ok('tracker forming dedup', u2.events.length === 0 && tr.current().entryPrice === jumpUp * 1.001);
const u3 = tr.update({ symbol: 'BTC', period: '1h', candles: cs, price: jumpUp, now: lastT + H + 60000 });
ok('tracker upgrade confirmed', u3.events.length === 1 && u3.events[0].type === 'confirmed' &&
  tr.current().forming === false);
const u4 = tr.update({ symbol: 'BTC', period: '1h', candles: cs, price: jumpUp, now: lastT + H + 120000 });
ok('tracker confirmed dedup', u4.events.length === 0);
const u5 = tr.update({ symbol: 'BTC', period: '1h', candles: cs, price: flatPx, now: lastT + H + 180000 });
ok('tracker fall-back expired', u5.events.length === 1 && u5.events[0].type === 'expired' &&
  u5.events[0].marker.expired === true && tr.current() === null && u5.signal.state === 'none');

/* tracker：反转先 expired 旧再发新 */
const tr2 = A.createLiveSignalTracker({ threshold: 70 });
tr2.update({ symbol: 'ETH', period: '1h', candles: cs, price: jumpUp, now: lastT + 10 * 60000 });
const rev = tr2.update({ symbol: 'ETH', period: '1h', candles: cs, price: crashDn, now: lastT + 20 * 60000 });
ok('tracker reversal order', rev.events.length === 2 && rev.events[0].type === 'expired' &&
  rev.events[0].marker.direction === '做多' && rev.events[1].type === 'forming' &&
  rev.events[1].marker.direction === '做空' && tr2.current().direction === '做空');

/* tracker：age 超 expireCandles 过期且不补发陈旧 confirmed */
const tr3 = A.createLiveSignalTracker({ threshold: 70, expireCandles: 6 });
tr3.update({ symbol: 'SOL', period: '1h', candles: cs, price: jumpUp, now: lastT + 10 * 60000 });
const aged = tr3.update({ symbol: 'SOL', period: '1h', candles: cs, price: jumpUp, now: lastT + 10 * 60000 + 7 * H });
ok('tracker age expired', aged.events.length === 1 && aged.events[0].type === 'expired' && tr3.current() === null);

/* tracker：新一根 K 线同向再发 forming；reset 清空 */
const csNext = cs.concat([{ time: lastT + H, open: jumpUp, high: jumpUp * 1.002, low: jumpUp * 0.998, close: jumpUp, volume: 1000 }]);
const tr4 = A.createLiveSignalTracker({ threshold: 70 });
tr4.update({ symbol: 'BTC', period: '1h', candles: cs, price: jumpUp, now: lastT + 10 * 60000 });
const nextBar = tr4.update({ symbol: 'BTC', period: '1h', candles: csNext, price: jumpUp * 1.01, now: lastT + H + 10 * 60000 });
ok('tracker new candle re-emit', nextBar.events.some(e => e.type === 'forming') && tr4.current().candleTime === lastT + H);
tr4.reset();
ok('tracker reset', tr4.current() === null);
ok('tracker insufficient data', (() => { const t = A.createLiveSignalTracker({});
  const r = t.update({ symbol: 'BTC', period: '1h', candles: cs.slice(0, 10), price: 1, now: lastT });
  return r.signal === null && r.events.length === 0 && t.current() === null; })());

/* ── latencyBudget ── */
const lb = A.latencyBudget();
ok('latency shape', Array.isArray(lb) && lb.length >= 3 &&
  lb.every(x => x.stage && typeof x.beforeMs === 'number' && typeof x.afterMs === 'number' && x.note));
ok('latency before>after', lb.every(x => x.beforeMs > x.afterMs));
ok('latency honest estimate', lb.every(x => /估算|约数|均值|上限/.test(x.note)) &&
  lb.some(x => /45s/.test(x.note)) && lb.some(x => /1\.5s/.test(x.note)) &&
  lb.some(x => x.beforeMs === 1800000));

console.log(`v310-live: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
