/* v3.2 单测：AI服务商/模型列表、自选删除撤销、K线AI标记、交易所自动连接、
 * 下单报错翻译/预检、自动模拟胜率。全部 mock，不用真实密钥。 */
'use strict';
const A = require('../js/analysis.js');
let pass = 0, fail = 0;
function ok(c, n) { if (c) pass++; else { fail++; console.log('FAIL:', n); } }
function mem() { const m = {}; return { getItem: k => k in m ? m[k] : null,
  setItem: (k, v) => { m[k] = String(v); }, removeItem: k => { delete m[k]; } }; }

(async function () {
/* 1 服务商预置 */
ok(A.AI_PROVIDERS.length >= 7, '服务商>=7');
const ds = A.aiProviderById('deepseek');
ok(ds.url === 'https://api.deepseek.com' && ds.model === 'deepseek-chat', 'DeepSeek 预置');
ok(A.aiProviderById('openai').url === 'https://api.openai.com/v1', 'OpenAI 预置');
ok(/dashscope/.test(A.aiProviderById('qwen').url), '通义预置');
ok(/moonshot/.test(A.aiProviderById('moonshot').url), 'Kimi 预置');
ok(/bigmodel/.test(A.aiProviderById('zhipu').url), '智谱预置');
ok(/siliconflow/.test(A.aiProviderById('siliconflow').url), '硅基预置');
ok(A.aiProviderByUrl('https://api.deepseek.com/').id === 'deepseek', '按地址匹配服务商');
ok(A.modelsUrl('https://api.deepseek.com') === 'https://api.deepseek.com/models', 'modelsUrl 拼接');
ok(A.modelsUrl('https://api.openai.com/v1/chat/completions') === 'https://api.openai.com/v1/models', 'modelsUrl 去 chat');
ok(JSON.stringify(A.parseModelList({ data: [{ id: 'b' }, { id: 'a' }, { id: 'a' }] })) === '["a","b"]', '模型列表解析去重排序');
let seenAuth = '';
let r = await A.fetchModelList({ url: ds.url, key: 'mock-key',
  fetchFn: async (url, init) => { seenAuth = init.headers.Authorization;
    return { ok: true, json: async () => ({ data: [{ id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }] }) }; } });
ok(r.ok && r.models.length === 2 && seenAuth === 'Bearer mock-key', 'mock 获取模型列表');
r = await A.fetchModelList({ url: ds.url, key: 'bad',
  fetchFn: async () => ({ ok: false, status: 401 }) });
ok(!r.ok && /密钥不对/.test(r.error), '401 中文提示');
r = await A.fetchModelList({ url: ds.url, key: 'k',
  fetchFn: async () => ({ ok: false, status: 404 }) });
ok(!r.ok && /手动填/.test(r.error), '404 不支持列表提示');
r = await A.fetchModelList({ url: ds.url, key: '',
  fetchFn: async () => { throw new Error('不应调用'); } });
ok(!r.ok && /先填密钥/.test(r.error), '无密钥不请求');
r = await A.fetchModelList({ url: ds.url, key: 'k',
  fetchFn: async () => { throw new Error('net down'); } });
ok(!r.ok && /网络连不上/.test(r.error), '网络失败中文提示');

/* 2 自选删除撤销 */
let wl = ['BTC', 'ETH', 'SOL'];
let rm = A.removeWatchSymbol(wl, 'ETH');
ok(rm.list.join() === 'BTC,SOL' && rm.index === 1, '自选删除');
ok(A.undoRemoveWatch(rm.list, rm.removed, rm.index).join() === 'BTC,ETH,SOL', '撤销恢复原位置');
ok(A.removeWatchSymbol(wl, 'DOGE').removed === null, '删不存在不报错');

/* 3 K线 AI 标记 */
const candles = [];
let px = 100;
for (let i = 0; i < 80; i++) { px *= i < 40 ? 1.008 : 0.992;
  candles.push({ time: 1700000000000 + i * 3600000, open: px, high: px * 1.002,
    low: px * 0.998, close: px, volume: 1000 + (i % 7) * 300 }); }
const mk = A.chartSignalMarkers(candles);
ok(mk.length >= 2, 'AI标记生成 ' + mk.length);
ok(mk.some(m => m.direction === '做多') && mk.some(m => m.direction === '做空'), '多空标记都有');
ok(mk.every(m => m.kind === 'ai-signal' && m.strength >= 65 && /仅供参考/.test(m.detail)), '标记强度与免责');
const flat = Array.from({ length: 60 }, (_, i) => ({ time: i, open: 100, high: 100.1, low: 99.9, close: 100, volume: 100 }));
ok(A.chartSignalMarkers(flat).length === 0, '中性不乱标');
ok(A.chartSignalMarkers(candles.slice(0, 10)).length === 0, '数据不足不标');

/* 4 自动模拟 */
const sim = A.createAutoSim(mem());
ok(sim.config().enabled === false, '自动模拟默认关');
sim.setConfig({ enabled: true, legacySignalOrder: true, legacySignalOrder: true, threshold: 65, amountUsd: 100, leverage: 3,
  stopLossPct: 3, takeProfitPct: 6, maxPositions: 2, direction: 'both', shortThresholdBonus: 0, shortConfirmMs: 0, confirmMs: 0, minHoldMs: 0, reentryCooldownMs: 0 });
const up = [{ symbol: 'BTC', price: 100, change: 6, volume: 5e9, high: 101, low: 94 },
            { symbol: 'ETH', price: 50, change: -6, volume: 3e9, high: 54, low: 49.5 }];
let ev = sim.tick(up, 1000);
ok(ev.filter(e => e.type === 'open').length === 2, '强度达标自动开仓2');
ok(sim.positions().length === 2, '持仓2');
/* BTC 继续涨触发止盈（杠杆后 +6% 需价格 +2%） */
ev = sim.tick([{ symbol: 'BTC', price: 103, change: 8, volume: 5e9, high: 103, low: 94 },
               { symbol: 'ETH', price: 50, change: -6, volume: 3e9, high: 54, low: 49.5 }], 2000);
ok(ev.some(e => e.type === 'close' && e.trade.reason === '触发止盈' && e.trade.pnl > 0), '止盈自动平仓盈利');
/* ETH 反向信号平仓 */
ev = sim.tick([{ symbol: 'ETH', price: 52, change: 7, volume: 3e9, high: 52, low: 46 }], 3000);
ok(sim.trades().length >= 2, '反向/消失平仓记录');
const st = sim.stats();
ok(st.total === sim.trades().length && st.winRate >= 0 && st.byDirection && st.byStrength, '胜率与分组统计');
const md = sim.markdown({ device: '安卓 test', exportedAt: 4000 });
['自动模拟下单', '胜率', '参数设置', '按强度区间', '给 Amani 的指令清单', '纯模拟'].forEach(x =>
  ok(md.includes(x), '反馈含 ' + x));
ok(!/sk-|apiKey|secret/i.test(md), '反馈脱敏');
/* 止损 */
const sim2 = A.createAutoSim(mem());
sim2.setConfig({ enabled: true, legacySignalOrder: true, legacySignalOrder: true, threshold: 60, stopLossPct: 3, takeProfitPct: 50, maxPositions: 1, confirmMs: 0, minHoldMs: 0 });
sim2.tick([{ symbol: 'SOL', price: 100, change: 8, volume: 2e9, high: 100, low: 92 }], 1000);
sim2.tick([{ symbol: 'SOL', price: 98.5, change: 5, volume: 2e9, high: 100, low: 92 }], 2000);
ok(sim2.trades().length === 1 && sim2.trades()[0].reason.indexOf('触发止损')===0 && sim2.trades()[0].pnl < 0, '止损自动平仓');

/* 5 交易所自动连接 + 报错翻译 + 预检（mock fetch） */
global.localStorage = mem();
delete require.cache[require.resolve('../js/autocopy.js')];
const CT = require('../js/autocopy.js');
ok(CT.connection.status().status === 'unconfigured', '未配置状态');
ok(/保证金不足/.test(CT.translateOrderError(Object.assign(new Error('x'), { code: -2019 })).human), '翻译-2019');
ok(/双向持仓/.test(CT.translateOrderError(Object.assign(new Error('x'), { code: -4061 })).human), '翻译-4061');
ok(/时间/.test(CT.translateOrderError(Object.assign(new Error('x'), { code: -1021 })).human), '翻译-1021');
ok(/权限|IP/.test(CT.translateOrderError(Object.assign(new Error('x'), { code: -2015 })).human), '翻译-2015');
ok(/最小下单额/.test(CT.translateOrderError(Object.assign(new Error('x'), { code: -4164 })).human), '翻译-4164');
ok(/地区/.test(CT.translateOrderError(new Error('451 restricted location')).human), '翻译地区限制');
let pre = await CT.precheckOrder({ coin: 'BTC', side: 'long', price: 100000, marginUsd: 10, leverage: 3, real: true });
ok(!pre.ok && pre.problems.some(x => /还没连接|未连接|解锁/.test(x)), '预检拦未连接');
pre = await CT.precheckOrder({ coin: '', side: null, price: 0, marginUsd: 0, leverage: 99 });
ok(!pre.ok && pre.problems.length >= 3, '预检拦信息不全/杠杆');

/* mock Binance：时间/账户/持仓/挂单/双向/精度 */
let orderParams = null, failFirst = true;
const mockFetch = async (url, init) => {
  const u = String(url);
  const json = (obj, okFlag = true, status = 200) => ({ ok: okFlag, status, json: async () => obj });
  if (u.includes('/fapi/v1/time')) return json({ serverTime: Date.now() + 5000 });
  if (u.includes('/fapi/v2/account')) {
    if (failFirst) { failFirst = false; return json({ code: -1021, msg: 'Timestamp outside recvWindow' }, false, 400); }
    return json({ totalWalletBalance: '1000', availableBalance: '800' });
  }
  if (u.includes('/fapi/v2/positionRisk')) return json([{ symbol: 'BTCUSDT', positionAmt: '0.01', entryPrice: '90000', unRealizedProfit: '10', leverage: '3' }]);
  if (u.includes('/fapi/v1/openOrders')) return json([]);
  if (u.includes('/fapi/v1/positionSide/dual')) return json({ dualSidePosition: true });
  if (u.includes('/fapi/v1/leverage')) return json({ leverage: 3 });
  if (u.includes('/fapi/v1/exchangeInfo')) return json({ symbols: [{ filters: [
    { filterType: 'LOT_SIZE', stepSize: '0.001', minQty: '0.001' },
    { filterType: 'PRICE_FILTER', tickSize: '0.1' },
    { filterType: 'MIN_NOTIONAL', notional: '5' }] }] });
  if (u.includes('/fapi/v1/order')) { orderParams = u; return json({ orderId: 1, status: 'FILLED' }); }
  return json({}, false, 404);
};
CT.init({ fetchFn: mockFetch });
await CT.credentials.save({ exchange: 'binance', apiKey: 'mockkey', apiSecret: 'mocksecret', testnet: true }, 'pass1234');
await new Promise(r2 => setTimeout(r2, 300));
let cs = CT.connection.status();
ok(cs.status === 'connected', '保存后自动连接（含校时重试）实际 ' + cs.status + ' ' + (cs.error || ''));
ok(cs.balance === 1000 && cs.positions.length === 1, '只读同步余额持仓');
pre = await CT.precheckOrder({ coin: 'BTC', side: 'long', price: 100000, marginUsd: 1, leverage: 1, real: true });
ok(!pre.ok && pre.problems.some(x => /太小|最少/.test(x)), '预检拦最小金额 ' + pre.problems.join());
const ord = await CT.manualOrder({ coin: 'BTC', side: 'long', price: 100000, marginUsd: 100,
  leverage: 3, confirmed: true, confirmText: CT.CONFIRM_TEXT });
ok(ord.ok === true, 'mock 真实单发送 ' + (ord.reason || ''));
ok(orderParams && /positionSide=LONG/.test(orderParams), '双向模式补 positionSide');
ok(orderParams && !/reduceOnly/.test(orderParams), '开仓不带 reduceOnly');
/* 真实开关隔离：自动模拟开启不影响真实跟单 */
ok(CT.getState().auto.enabled === false, '真实跟单仍默认关');
CT.credentials.lock();
ok(CT.connection.status().status === 'locked', '锁定后待解锁状态');

console.log('v3.2 tests: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
