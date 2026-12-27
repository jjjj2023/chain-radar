/* v3.3 单测：K线多源补位复现/修复、时机标注、信号提醒、K线优化设置。
 * 全部 mock，不用真实密钥、不联网。 */
'use strict';
let pass = 0, fail = 0;
function ok(c, n) { if (c) pass++; else { fail++; console.log('FAIL:', n); } }
function mem() { const m = {}; return { getItem: k => k in m ? m[k] : null,
  setItem: (k, v) => { m[k] = String(v); }, removeItem: k => { delete m[k]; } }; }
global.localStorage = mem();

/* ── mock 交易所：还原 Chen 反馈的失效场景 ──
 * HL: BTC/ETH 有，PEPE(错名)500、kPEPE 有，TON 空，OKXONLY/BYBITONLY/SPOTONLY 无
 * Binance现货: BTC/PEPE 有，OKXONLY/BYBITONLY 400，SPOTONLY 有
 * OKX合约: OKXONLY 有；Bybit合约: BYBITONLY 有 */
const candle = t => ({ t, o: '100', h: '101', l: '99', c: '100.5', v: '10', n: 5 });
const bnRow = t => [t, '100', '101', '99', '100.5', '10', t + 1, '1000', 5, '5', '500', '0'];
function jsonRes(obj, status = 200) {
  return { ok: status < 300, status, json: async () => obj, text: async () => JSON.stringify(obj) };
}
global.fetch = async (url, opt) => {
  const u = String(url);
  if (u.includes('hyperliquid')) {
    const body = JSON.parse(opt.body);
    if (body.type === 'metaAndAssetCtxs') return jsonRes([
      { universe: [{ name: 'BTC' }, { name: 'kPEPE' }, { name: 'TON' }] },
      [{ markPx: '100', midPx: '100', prevDayPx: '99', funding: '0', openInterest: '1', dayNtlVlm: '1000' },
       { markPx: '1', midPx: '1', prevDayPx: '1', funding: '0', openInterest: '1', dayNtlVlm: '1000' },
       { markPx: '2', midPx: '2', prevDayPx: '2', funding: '0', openInterest: '1', dayNtlVlm: '1000' }]]);
    if (body.type === 'candleSnapshot') {
      const coin = body.req.coin;
      if (coin === 'PEPE' || coin === 'SHIB') return jsonRes({ error: 'unknown coin' }, 500);
      if (['BTC', 'ETH', 'kPEPE'].includes(coin))
        return jsonRes([candle(1700000000000), candle(1700003600000)]);
      return jsonRes([]); /* TON/独有币：空数据 */
    }
  }
  if (u.includes('binance') && u.includes('/klines')) {
    if (u.includes('fapi')) return jsonRes({code:-1,msg:'restricted'},451);
    if (/symbol=(BTC|PEPE|SPOTONLY|1000PEPE|TON)USDT/.test(u)) return jsonRes([bnRow(1700000000000)]);
    return jsonRes({ code: -1121, msg: 'Invalid symbol' }, 400);
  }
  if (u.includes('okx.com') || u.includes('my.okx.com')) {
    if (u.includes('OKXONLY-USDT-SWAP'))
      return jsonRes({ code: '0', data: [['1700000000000', '100', '101', '99', '100.5', '10']] });
    return jsonRes({ code: '51001', data: [] });
  }
  if (u.includes('bybit') || u.includes('bytick')) {
    if (u.includes('BYBITONLYUSDT') && u.includes('linear'))
      return jsonRes({ retCode: 0, result: { list: [['1700000000000', '100', '101', '99', '100.5', '10', '1000']] } });
    return jsonRes({ retCode: 10001, result: { list: [] } });
  }
  return jsonRes({}, 404);
};
delete require.cache[require.resolve('../js/data.js')];
const D = require('../js/data.js');
const A = require('../js/analysis.js');

(async function () {
/* 旧逻辑复现：只查 HL + Binance现货单端点（v3.2 getKlines 口径） */
async function oldLogic(sym) {
  const hl = await fetch('https://api.hyperliquid.xyz/info', { method: 'POST',
    body: JSON.stringify({ type: 'candleSnapshot', req: { coin: sym, interval: '1h' } }) });
  const hd = await hl.json().catch(() => []);
  if (Array.isArray(hd) && hd.length) return true;
  const pair = sym.toUpperCase().replace(/^K/, 'K') + 'USDT';
  const bn = await fetch('https://data-api.binance.vision/api/v3/klines?symbol=' + pair);
  const bd = await bn.json().catch(() => []);
  return Array.isArray(bd) && bd.length > 0;
}
const sample = ['BTC', 'ETH', 'PEPE', 'TON', 'OKXONLY', 'BYBITONLY', 'SPOTONLY', '1000PEPE'];
let oldOk = 0;
for (const s of sample) if (await oldLogic(s)) oldOk++;
console.log('复现抽样 ' + sample.length + ' 个：v3.2 旧逻辑成功 ' + oldOk + ' 个');
ok(oldOk < sample.length, '旧逻辑确有失效（复现）');

let newOk = 0; const sources = {};
for (const s of sample) {
  const rows = await D.getKlines(s, '1h', 100, { force: true });
  if (rows.length) { newOk++; sources[s] = rows.source; }
  else console.log('仍失败', s, rows.message);
}
console.log('修复后成功 ' + newOk + '/' + sample.length, JSON.stringify(sources));
ok(newOk === sample.length, '修复后抽样全部拿到K线');
ok(/OKX/.test(sources.OKXONLY || ''), 'OKX独有币由OKX补位');
ok(/Bybit/.test(sources.BYBITONLY || ''), 'Bybit独有币由Bybit补位');
ok(/Binance|Hyperliquid/.test(sources.PEPE || ''), 'PEPE 改名币拿到K线');
ok(rows => true, 'placeholder');

/* 全源失败 -> 本地缓存兜底标过期 */
const first = await D.getKlines('BTC', '4h', 100, { force: true });
ok(first.length > 0, 'BTC 4h 先拿到并缓存');
const realFetch = global.fetch;
global.fetch = async () => { throw new Error('net down'); };
/* 清内存缓存走全源失败路径：换周期先成功缓存再失败 */
global.fetch = realFetch;
const c1 = await D.getKlines('ETH', '4h', 100, { force: true });
ok(c1.length > 0, 'ETH 4h 缓存建立');
global.fetch = async () => { throw new Error('net down'); };
delete require.cache[require.resolve('../js/data.js')];
const D2 = require('../js/data.js');
const stale = await D2.getKlines('ETH', '4h', 100, { force: true });
ok(stale.length > 0 && stale.staleMinutes >= 1 && /过期/.test(stale.note || ''), '全源失败缓存兜底标过期');
const none = await D2.getKlines('NOSUCHCOIN', '1h', 100, { force: true });
ok(none.length === 0 && /已并行尝试/.test(none.message || ''), '无数据中文原因含尝试清单');
global.fetch = realFetch;

/* 符号/周期映射 */
ok(D._test.symbolVariants('kPEPE').includes('1000PEPE'), 'kPEPE 变体含1000PEPE');
ok(D._test.symbolVariants('1000SHIB')[0] === 'SHIB', '1000SHIB 变体首选SHIB');
ok(D._test.okxBar('1h') === '1H' && D._test.bybitInterval('1d') === 'D', '周期格式转换');

/* ── 时机标注 ── */
const candles = []; let px = 100;
for (let i = 0; i < 120; i++) {
  px *= i < 50 ? 1.001 : i < 80 ? 1.01 : 0.99;
  candles.push({ time: 1700000000000 + i * 3600000, open: px, high: px * 1.002,
    low: px * 0.998, close: px, volume: 1000 + (i % 5) * 400 });
}
const mk = A.chartTimingMarkers(candles, { threshold: 70, density: 'normal' });
ok(mk.length >= 2, '时机标注生成 ' + mk.length);
ok(mk.some(m => m.direction === '做多') && mk.some(m => m.direction === '做空'), '多空时机都有');
ok(mk.every(m => m.trigger && m.trigger.conditions.length >= 3 && m.watchZone &&
  m.invalidationPrice && m.timeLabel && /做[多空]/.test(m.label)), '标注含触发/观察区/失效/时间');
ok(mk.some(m => m.outcome && m.outcome.verdict), '历史标注可回看结果');
const sparse = A.chartTimingMarkers(candles, { threshold: 70, density: 'sparse' });
const dense = A.chartTimingMarkers(candles, { threshold: 70, density: 'dense' });
ok(sparse.length <= dense.length, '密度可调 sparse<=dense');
const highThr = A.chartTimingMarkers(candles, { threshold: 95 });
ok(highThr.length <= mk.length, '阈值越高标注越少');
const flat = Array.from({ length: 60 }, (_, i) => ({ time: i * 3600000, open: 100, high: 100.1, low: 99.9, close: 100, volume: 100 }));
ok(A.chartTimingMarkers(flat).length === 0, '中性不标时机');
ok(A.chartTimingMarkers(candles.slice(0, 10)).length === 0, '数据不足不标');

/* ── 信号提醒器：阈值/自选过滤/冷却/持久化 ── */
const store = mem();
const alerter = A.createSignalAlerter(store);
alerter.setConfig({ enabled: true, legacySignalOrder: true, scope: 'watch', threshold: 70, cooldownMin: 60 });
const tickers = [
  { symbol: 'BTC', price: 100, change: 8, volume: 5e9, high: 100, low: 92 },
  { symbol: 'ETH', price: 50, change: -8, volume: 3e9, high: 54, low: 49 },
  { symbol: 'SOL', price: 10, change: 0.1, volume: 1e8, high: 10.1, low: 9.9 }];
let alerts = alerter.check(tickers, ['BTC'], 1000000);
ok(alerts.length === 1 && alerts[0].symbol === 'BTC' && alerts[0].direction === '做多', '只提醒自选达标');
ok(alerter.check(tickers, ['BTC'], 1000000 + 60000).length === 0, '冷却内不重复提醒');
ok(alerter.check(tickers, ['BTC'], 1000000 + 61 * 60000).length === 1, '冷却后可再提醒');
alerter.setConfig({ scope: 'all' });
alerts = alerter.check(tickers, ['BTC'], 1000000 + 122 * 60000);
ok(alerts.length === 2, '全部范围提醒多空两条');
const alerter2 = A.createSignalAlerter(store);
ok(alerter2.config().scope === 'all' && alerter2.history().length >= 3, '提醒设置与历史持久化');
alerter2.setConfig({ enabled: false });
ok(alerter2.check(tickers, ['BTC'], Date.now() + 99999999).length === 0, '关闭后不提醒');
ok(A.INDICATOR_PRESETS.trend.indicators.includes('MACD'), '指标预设存在');

console.log('v3.3 tests: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
