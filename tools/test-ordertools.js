/* 链上雷达 v2.1 四功能下单引擎自测：node tools/test-ordertools.js
 * 覆盖：模拟开/平/止损止盈、风控拒绝（超单笔/超杠杆/最多持仓/halted/单日熔断）、
 * real 二次确认+未实盘验证如实返回+刷新不恢复 armed、抢新基线/新币检测(mock fetch)/
 * 防插针/自动触发、趋势线触线/上破/下破/重复冷却、三键开多/开空/全平/防误触/自定义键、
 * 拆单四策略总和与进度/偏离跳过/暂停/取消(注入定时器)、killAll、日志导出。
 * 全部为模拟与 mock，不发真实网络请求、不下真实单。
 */
'use strict';
const path = require('path');
const ENGINE = path.join(__dirname, '..', 'js', 'ordertools.js');
let OT = require(ENGINE);

let passed = 0, failed = 0;
function assert(cond, msg) {
  if (cond) { passed++; console.log('  ✓ ' + msg); }
  else { failed++; console.log('  ✗ FAIL: ' + msg); }
}
function approx(a, b, eps, msg) {
  assert(Math.abs(a - b) <= (eps || 1e-6), msg + '（实际 ' + a + '，期望 ' + b + '）');
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, msg, timeoutMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < (timeoutMs || 3000)) {
    if (fn()) return true;
    await sleep(5);
  }
  assert(false, '等待超时：' + msg);
  return false;
}

/* ---------- 可变注入项：价格 / fetch / 定时器 / 随机数 ---------- */
const prices = { BTC: 100, ETH: 50 };
const events = [], toasts = [];
let fetchImpl = async () => { throw new Error('未设置 mock fetch'); };
let timerImpl = setTimeout, clearTimerImpl = clearTimeout;
let randomImpl = Math.random;
function setup() {
  OT.init({
    getPrice: coin => (prices[coin] != null ? prices[coin] : null),
    getSymbol: () => 'BTC',
    onEvent: (type, data) => events.push({ type, data }),
    toast: msg => toasts.push(msg),
    fetchFn: (url, init) => fetchImpl(url, init),
    setTimeoutFn: (fn, ms) => timerImpl(fn, ms),
    clearTimeoutFn: h => clearTimerImpl(h),
    randomFn: () => randomImpl()
  });
}
const GENEROUS = { maxOrderUsd: 1000, maxLeverage: 10, maxPositions: 20,
                   dailyLossLimit: 10000, stopLossPct: 0, takeProfitPct: 0 };
function resetGenerous() {
  delete global.CopyTrade;
  OT.resetAll();
  OT.setRisk(GENEROUS);
  prices.BTC = 100; prices.ETH = 50;
}

async function main() {
  setup();

  console.log('== 1. 默认 sim + 模拟开仓/止盈/止损 ==');
  resetGenerous();
  let st = OT.getState();
  assert(st.mode === 'sim' && st.realArmed === false, '默认 sim 且 real 未 armed');
  let r = await OT.execute({ coin: 'BTC', side: 'long', marginUsd: 50, leverage: 2,
                             stopLossPct: 5, takeProfitPct: 10, source: 'test' });
  assert(r.ok && r.position.entry === 100, '模拟开多 BTC @100');
  approx(r.position.stopPrice, 95, 1e-9, '止损价 95');
  approx(r.position.takePrice, 110, 1e-9, '止盈价 110');
  assert(r.position.feeEstimate > 0, '手续费估算已记录');
  let up = await OT.updatePrices({ BTC: 110 });
  assert(up.events.length === 1 && up.events[0].why === '止盈', 'updatePrices 触发止盈平仓');
  assert(OT.getState().positions.length === 0 && OT.getState().history.length === 1, '止盈后持仓清空、历史 1 笔');
  approx(OT.getState().history[0].pnl, 10 - 0.1, 1e-6, '止盈盈亏=毛利10-双边手续费0.1');
  prices.BTC = 100;
  r = await OT.execute({ coin: 'ETH', side: 'short', marginUsd: 40, leverage: 1, stopLossPct: 10 });
  assert(r.ok, '模拟开空 ETH @50');
  up = await OT.updatePrices({ ETH: 55 });
  assert(up.events.length === 1 && up.events[0].why === '止损', '做空涨到止损价触发止损');
  prices.ETH = 50;
  r = await OT.execute({ coin: 'BTC', side: 'long', marginUsd: 10, leverage: 1 });
  const closeR = OT.closePosition(r.position.id, 102);
  assert(closeR.ok && closeR.record.exitPrice === 102, 'closePosition 手动平仓');
  assert(!OT.closePosition('不存在的id').ok, 'closePosition 不存在的持仓返回失败');

  console.log('== 2. 风控拒绝：超单笔/超杠杆/最多持仓(含 CopyTrade)/halted ==');
  OT.resetAll(); prices.BTC = 100;
  let copyHalted = false;
  global.CopyTrade = {
    getState: () => ({ auto: {
      risk: { maxOrderUsd: 100, maxLeverage: 3, maxPositions: 3,
              dailyLossLimit: 50, stopLossPct: 5, takeProfitPct: 0 },
      halted: copyHalted,
      positions: [{ id: 'a1', coin: 'BTC' }, { id: 'a2', coin: 'ETH' }]
    } }),
    auto: { killAll: () => ({ ok: true }) }
  };
  r = await OT.execute({ coin: 'BTC', side: 'long', marginUsd: 101, leverage: 1 });
  assert(!r.ok && /单笔上限/.test(r.reason), '超单笔上限拒绝：' + r.reason);
  r = await OT.execute({ coin: 'BTC', side: 'long', marginUsd: 50, leverage: 4 });
  assert(!r.ok && /杠杆上限/.test(r.reason), '超杠杆上限拒绝：' + r.reason);
  r = await OT.execute({ coin: 'BTC', side: 'long', marginUsd: 50, leverage: 2 });
  assert(r.ok, '本引擎1+CopyTrade2=3 未超最多持仓，开仓成功');
  r = await OT.execute({ coin: 'ETH', side: 'long', marginUsd: 10, leverage: 1 });
  assert(!r.ok && /最多持仓/.test(r.reason), '最多持仓（本引擎+CopyTrade）拒绝：' + r.reason);
  OT.closeAll({ BTC: 100 });
  copyHalted = true;
  r = await OT.execute({ coin: 'BTC', side: 'long', marginUsd: 10, leverage: 1 });
  assert(!r.ok && /halted|熔断|全停/.test(r.reason), 'CopyTrade halted 时拒绝：' + r.reason);
  copyHalted = false;
  delete global.CopyTrade;
  assert(OT.getLogs(50).some(l => l.type === 'order-reject'), '风控拒绝已记日志');

  console.log('== 3. 单日熔断：浮动亏损拒新单 + updatePrices 熔断平仓 ==');
  OT.resetAll(); prices.BTC = 100;
  OT.setRisk({ maxOrderUsd: 1000, maxLeverage: 10, maxPositions: 10,
               dailyLossLimit: 20, stopLossPct: 0, takeProfitPct: 0 });
  r = await OT.execute({ coin: 'BTC', side: 'long', marginUsd: 100, leverage: 1, stopLossPct: 0 });
  assert(r.ok, '熔断测试开仓 $100 @100');
  prices.BTC = 70; // 浮动 -30，已超熔断线 20
  r = await OT.execute({ coin: 'ETH', side: 'long', marginUsd: 10, leverage: 1 });
  assert(!r.ok && /单日熔断/.test(r.reason), '今日已实现+浮动达熔断线，拒绝新单：' + r.reason);
  up = await OT.updatePrices({ BTC: 70 });
  st = OT.getState();
  assert(st.halted === true && st.positions.length === 0, 'updatePrices 触发熔断并平模拟仓');
  assert(st.history.length === 1 && st.history[0].closeReason === '单日熔断', '熔断平仓已入历史');
  r = await OT.execute({ coin: 'BTC', side: 'long', marginUsd: 10, leverage: 1 });
  assert(!r.ok, '熔断后继续拒绝下单');
  prices.BTC = 100;

  console.log('== 4. real 模式：二次确认 / 未实盘验证如实返回 / 刷新不恢复 armed ==');
  resetGenerous();
  r = OT.setMode('real', {});
  assert(!r.ok && r.needsConfirmation && OT.getState().mode === 'sim', 'real 无确认词拒绝切换');
  r = OT.setMode('real', { confirmed: true, confirmText: '确认' });
  assert(!r.ok && OT.getState().realArmed === false, 'real 确认词错误拒绝');
  r = OT.setMode('real', { confirmed: true, confirmText: '我确认风险' });
  assert(r.ok && OT.getState().mode === 'real' && OT.getState().realArmed === true, 'real 输入确认词后 armed');
  r = await OT.execute({ coin: 'BTC', side: 'long', marginUsd: 50, leverage: 1 });
  assert(!r.ok && r.unverified === true, 'real 无手动下单接口时如实返回未实盘验证（不伪造成功）');
  assert(r.reason.indexOf('真实下单未实盘验证且需在自动跟单中解锁密钥') === 0, 'reason 明示未实盘验证+需解锁密钥');
  assert(OT.getState().positions.length === 0, 'real 拒绝后无假持仓');
  // 若 CopyTrade 将来暴露手动入口则改走它（mock 验证）
  let manualCalled = 0;
  global.CopyTrade = {
    getState: () => ({ auto: { risk: GENEROUS, halted: false, positions: [] } }),
    manualOrder: async order => { manualCalled++; return { ok: true, position: { id: 'real1', coin: order.coin } }; },
    auto: { killAll: () => ({ ok: true }) }
  };
  r = await OT.execute({ coin: 'BTC', side: 'long', marginUsd: 50, leverage: 1 });
  assert(r.ok && r.unverified === true && manualCalled === 1, '有 CopyTrade.manualOrder 时走该入口且仍标记 unverified');
  delete global.CopyTrade;
  OT.setMode('sim');
  assert(OT.getState().mode === 'sim' && OT.getState().realArmed === false, '切回 sim 且解除 armed');
  // 持久化 + 刷新（模拟 localStorage 后重新 require）
  const store = {};
  global.localStorage = {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: k => { delete store[k]; }
  };
  delete require.cache[require.resolve(ENGINE)];
  OT = require(ENGINE); setup();
  OT.setMode('real', { confirmed: true, confirmText: '我确认风险' });
  assert(OT.getState().realArmed === true, '刷新前 real armed');
  delete require.cache[require.resolve(ENGINE)];
  OT = require(ENGINE); setup(); // 模拟刷新页面
  st = OT.getState();
  assert(st.mode === 'real' && st.realArmed === false, '刷新后 mode 保留 real 但不自动恢复 armed');
  r = await OT.execute({ coin: 'BTC', side: 'long', marginUsd: 10, leverage: 1 });
  assert(!r.ok && r.unverified === true && /未 armed/.test(r.reason), '刷新后未重新确认拒绝真实下单');
  OT.setMode('sim');
  delete global.localStorage;
  delete require.cache[require.resolve(ENGINE)];
  OT = require(ENGINE); setup();

  console.log('== 5. 抢新开盘：基线/新币检测(mock fetch)/防插针/自动触发/失败不崩 ==');
  resetGenerous();
  const hlCoins = ['BTC', 'ETH'];
  const bnSymbols = [
    { symbol: 'BTCUSDT', quoteAsset: 'USDT', status: 'TRADING' },
    { symbol: 'ETHUSDT', quoteAsset: 'USDT', status: 'TRADING' },
    { symbol: 'ETHBTC', quoteAsset: 'BTC', status: 'TRADING' },
    { symbol: 'XYZUSDT', quoteAsset: 'USDT', status: 'BREAK' }
  ];
  const fetchUrls = [];
  fetchImpl = async url => {
    fetchUrls.push(url);
    if (url.indexOf('hyperliquid') >= 0)
      return { ok: true, json: async () => ({ universe: hlCoins.map(name => ({ name })) }) };
    return { ok: true, json: async () => ({ symbols: bnSymbols }) };
  };
  OT.newListing.configure({ autoTrigger: false, marginUsd: 50, leverage: 1, side: 'long',
                            limitPrice: 100, maxDeviationPct: 5, maxSlippagePct: 10, watchCoins: [] });
  events.length = 0;
  r = await OT.newListing.checkNow();
  assert(r.ok && r.newCoins.length === 0, '首次检查只建基线不误报');
  assert(fetchUrls.some(u => u.indexOf('api.hyperliquid.xyz/info') >= 0) &&
         fetchUrls.some(u => u.indexOf('data-api.binance.vision/api/v3/exchangeInfo') >= 0),
         '轮询 Hyperliquid meta + Binance exchangeInfo 两个数据源');
  st = OT.getState();
  assert(st.newListing.known.indexOf('hyperliquid:BTC') >= 0 &&
         st.newListing.known.indexOf('binance:BTCUSDT') >= 0 &&
         st.newListing.known.indexOf('binance:ETHBTC') < 0 &&
         st.newListing.known.indexOf('binance:XYZUSDT') < 0,
         '基线名单正确（只收 USDT 交易对且 TRADING）');
  assert(st.newListing.baselineDone === true, '双源基线完成');
  hlCoins.push('NEW1');
  bnSymbols.push({ symbol: 'NEW2USDT', quoteAsset: 'USDT', status: 'TRADING' });
  prices.NEW1 = 100; prices.NEW2 = 50;
  r = await OT.newListing.checkNow();
  assert(r.newCoins.length === 2, '检测到 2 个新币（HL NEW1 + Binance NEW2）');
  assert(events.filter(e => e.type === 'new-listing').length === 2, 'onEvent 收到 new-listing 事件');
  assert(OT.getState().positions.length === 0, 'autoTrigger 关时只提醒不下单');
  assert(OT.getState().newListing.events.length === 2, '新币事件已记录');
  r = await OT.newListing.triggerNow('NEW1', 120);
  assert(!r.ok && /防插针/.test(r.reason), '现价偏离限价 20% 超上限 5%，防插针拒绝');
  r = await OT.newListing.triggerNow('NEW1', 103);
  assert(r.ok && r.position.coin === 'NEW1' && r.position.source === 'new-listing', '偏离内手动一键抢单成功');
  OT.closeAll();
  // 自动触发 + 关注名单过滤
  OT.newListing.configure({ autoTrigger: true, watchCoins: ['NEW3'], limitPrice: null, marginUsd: 40 });
  hlCoins.push('NEW3');
  bnSymbols.push({ symbol: 'OTHERUSDT', quoteAsset: 'USDT', status: 'TRADING' });
  prices.NEW3 = 10; prices.OTHER = 10;
  r = await OT.newListing.checkNow();
  assert(r.newCoins.length === 2, '自动触发轮次检测到 NEW3 + OTHER');
  st = OT.getState();
  assert(st.positions.length === 1 && st.positions[0].coin === 'NEW3', 'autoTrigger 只抢关注名单内 NEW3');
  const otherEv = st.newListing.events.filter(e => e.coin === 'OTHER')[0];
  assert(otherEv && otherEv.autoResult && otherEv.autoResult.ok === false, '名单外新币记录未自动抢单原因');
  OT.closeAll();
  // fetch 失败不崩
  fetchImpl = async () => { throw new Error('网络不可用(mock)'); };
  r = await OT.newListing.checkNow();
  assert(!r.ok && r.errors.length === 2 && OT.getState().newListing.lastError, 'fetch 失败记状态不崩');
  // 监控启停 + arm 预设
  fetchImpl = async url => url.indexOf('hyperliquid') >= 0
    ? { ok: true, json: async () => ({ universe: hlCoins.map(name => ({ name })) }) }
    : { ok: true, json: async () => ({ symbols: bnSymbols }) };
  OT.newListing.configure({ autoTrigger: false, watchCoins: [] });
  r = await OT.newListing.startMonitor(60000);
  assert(r.ok && OT.getState().newListing.monitoring === true, 'startMonitor 开启轮询');
  OT.newListing.stopMonitor();
  assert(OT.getState().newListing.monitoring === false, 'stopMonitor 停止轮询');
  r = OT.newListing.arm('ARM1');
  assert(r.ok && r.armedCoin === 'ARM1' && r.config.autoTrigger === true &&
         r.config.watchCoins.indexOf('ARM1') >= 0, 'arm(coin) 预设抢单（关注+自动触发）');
  await sleep(30);
  assert(OT.getState().newListing.monitoring === true, 'arm 后监控运行中');
  OT.newListing.stopMonitor();

  console.log('== 6. 趋势线下单：触线/上破/下破/重复冷却/启停删除 ==');
  resetGenerous();
  events.length = 0;
  const t0 = Date.now();
  let trend = OT.trend.add({ coin: 'BTC', type: 'hline', p1: { t: t0, price: 95 },
                             side: 'long', marginUsd: 50, leverage: 1, trigger: 'touch', stopLossPct: 0 });
  assert(trend.ok && trend.id, '添加水平线触线单');
  up = await OT.updatePrices({ BTC: 96 });
  assert(up.trendTriggered.length === 0 && OT.getState().positions.length === 0, '未触线不触发');
  up = await OT.updatePrices({ BTC: 95.05 }); // 距线 0.05% < 容差 0.1%
  assert(up.trendTriggered.length === 1 && OT.getState().positions.length === 1, '触线（容差0.1%内）触发开多');
  assert(events.some(e => e.type === 'trend-trigger'), 'onEvent 收到 trend-trigger');
  assert(OT.trend.list()[0].enabled === false && OT.trend.list()[0].status === 'triggered', '一次性趋势单触发后自动停用');
  OT.closeAll(); prices.BTC = 100;
  trend = OT.trend.add({ coin: 'BTC', type: 'trend',
                         p1: { t: t0, price: 100 }, p2: { t: t0 + 60000, price: 100 },
                         side: 'long', marginUsd: 30, leverage: 1, trigger: 'break_up', stopLossPct: 0 });
  up = await OT.updatePrices({ BTC: 99 });
  assert(up.trendTriggered.length === 0, '上破单：线下不触发');
  up = await OT.updatePrices({ BTC: 101 });
  assert(up.trendTriggered.length === 1 && OT.getState().positions[0].side === 'long', '上破触发开多');
  OT.closeAll(); prices.BTC = 100;
  trend = OT.trend.add({ coin: 'BTC', type: 'hline', p1: { t: t0, price: 100 },
                         side: 'short', marginUsd: 30, leverage: 1, trigger: 'break_down', stopLossPct: 0 });
  up = await OT.updatePrices({ BTC: 101 });
  assert(up.trendTriggered.length === 0, '下破单：线上不触发');
  up = await OT.updatePrices({ BTC: 99 });
  assert(up.trendTriggered.length === 1 && OT.getState().positions[0].side === 'short', '下破触发开空');
  OT.closeAll(); prices.BTC = 100;
  // 线性外推：p1=90(t0-60s) p2=100(t0)，当前线价约 100，触线触发
  trend = OT.trend.add({ coin: 'ETH', type: 'trend',
                         p1: { t: t0 - 60000, price: 40 }, p2: { t: t0, price: 50 },
                         side: 'long', marginUsd: 10, leverage: 1, trigger: 'touch', stopLossPct: 0 });
  up = await OT.updatePrices({ ETH: 50 });
  assert(up.trendTriggered.length === 1, '趋势线按当前时间线性外推线价并触线触发');
  OT.closeAll(); prices.ETH = 50;
  // repeat + 60 秒冷却
  trend = OT.trend.add({ coin: 'BTC', type: 'hline', p1: { t: t0, price: 100 },
                         side: 'long', marginUsd: 10, leverage: 1, trigger: 'touch',
                         repeat: true, stopLossPct: 0 });
  up = await OT.updatePrices({ BTC: 100 });
  assert(up.trendTriggered.length === 1, 'repeat 趋势单首次触线触发');
  await OT.updatePrices({ BTC: 102 });
  up = await OT.updatePrices({ BTC: 100 });
  const repeatOrder = OT.trend.list().filter(o => o.id === trend.id)[0];
  assert(up.trendTriggered.length === 0 && repeatOrder.triggerCount === 1 &&
         repeatOrder.enabled === true, 'repeat 冷却 60 秒内不重复触发且保持启用');
  OT.trend.setEnabled(trend.id, false);
  assert(OT.trend.list().filter(o => o.id === trend.id)[0].enabled === false, 'setEnabled 停用');
  const beforeRemove = OT.trend.list().length;
  assert(OT.trend.remove(trend.id).ok && OT.trend.list().length === beforeRemove - 1, 'remove 删除趋势单');
  OT.closeAll(); prices.BTC = 100;

  console.log('== 7. 三键下单：防误触/开多/开空/全平/键位映射/自定义 split 键 ==');
  resetGenerous();
  OT.quick.configure({ amounts: [25, 50], amountIndex: 1, leverage: 2, confirm: true,
                       keys: { long: 'q', short: 'w', closeAll: 'e' } });
  let cfg = OT.quick.getConfig();
  assert(cfg.selectedAmount === 50 && cfg.confirm === true && cfg.keys.long === 'q', 'quick 配置档位/杠杆/键位');
  r = await OT.quick.press('long', { coin: 'BTC' });
  assert(!r.ok && r.needsConfirm === true && OT.getState().positions.length === 0, '防误触开启未确认返回 needsConfirm 且不下单');
  r = await OT.quick.press('q', { coin: 'BTC', confirmed: true });
  assert(r.ok && r.action === 'long' && r.position.side === 'long' &&
         r.position.marginUsd === 50 && r.position.leverage === 2, '按 q 键确认后开多（档位$50 2x）');
  r = await OT.quick.press('short', { coin: 'ETH', confirmed: true });
  assert(r.ok && r.position.side === 'short' && r.position.coin === 'ETH', '三键开空 ETH');
  r = await OT.quick.press('closeAll', { confirmed: true });
  assert(r.ok && r.closed === 2 && OT.getState().positions.length === 0, '三键一键全平 2 笔');
  OT.quick.configure({ confirm: false });
  r = await OT.quick.press('w', { coin: 'BTC' });
  assert(r.ok && r.position.side === 'short', '关防误触后按 w 直接开空');
  r = await OT.quick.press('e', {});
  assert(r.ok && r.closed === 1, '按 e 全平');
  OT.quick.configure({ actions: { r: 'split' } });
  r = await OT.quick.press('r', { coin: 'BTC', split: { coin: 'BTC', side: 'long', totalUsd: 20,
                                parts: 2, intervalMs: 1, strategy: 'equal', leverage: 1 } });
  assert(r.ok && r.action === 'split' && r.job.id, '自定义键 r 映射到 split 并启动拆单');
  await waitFor(() => OT.split.list().filter(j => j.id === r.job.id)[0].status === 'done', 'quick split 完成');
  assert(OT.getState().positions.length === 2, 'quick split 两笔已开仓');
  OT.closeAll();

  console.log('== 8. 智能拆单：四策略总和/进度/均价/偏离跳过 ==');
  resetGenerous();
  async function runSplit(spec, label) {
    const job = OT.split.start(spec);
    assert(!!job.id, label + ' 启动');
    await waitFor(() => OT.split.list().filter(j => j.id === job.id)[0].status === 'done', label + ' 完成');
    return OT.split.list().filter(j => j.id === job.id)[0];
  }
  let job = await runSplit({ coin: 'BTC', side: 'long', totalUsd: 90, parts: 3, intervalMs: 1,
                             strategy: 'equal', leverage: 1, refPrice: 100, maxDeviationPct: 5 }, 'equal');
  assert(job.details.every(d => d.amountUsd === 30 && d.status === 'done'), 'equal 等额每笔 $30 全部成交');
  approx(job.details.reduce((a, d) => a + d.amountUsd, 0), 90, 1e-6, 'equal 总和=总额');
  assert(job.progress.done === 3 && job.progress.total === 3, 'equal 进度 3/3');
  approx(job.progress.filledUsd, 90, 1e-6, 'equal 已填 $90');
  approx(job.progress.avgPrice, 100, 1e-6, 'equal 均价 100');
  assert(OT.getState().positions.length === 3, 'equal 开出 3 个模拟仓');
  OT.closeAll();
  const seq = [1, 2, 3]; let seqI = 0;
  randomImpl = () => seq[seqI++ % seq.length];
  job = await runSplit({ coin: 'BTC', side: 'long', totalUsd: 60, parts: 3, intervalMs: 1,
                         strategy: 'random', leverage: 1 }, 'random');
  randomImpl = Math.random;
  assert(job.details.map(d => d.amountUsd).join(',') === '10,20,30', 'random 随机金额按权重分配 10/20/30');
  approx(job.details.reduce((a, d) => a + d.amountUsd, 0), 60, 1e-6, 'random 总和=总额');
  OT.closeAll();
  job = await runSplit({ coin: 'BTC', side: 'long', totalUsd: 40, parts: 4, intervalSec: 999,
                         intervalMs: 2, strategy: 'twap', leverage: 1 }, 'twap');
  assert(job.details.every(d => d.amountUsd === 10), 'twap 等额每笔 $10');
  assert(job.details[1].scheduledAt - job.details[0].scheduledAt === 2 &&
         job.details[3].scheduledAt - job.details[2].scheduledAt === 2,
         'twap 记录计划时间且 intervalMs 覆盖 intervalSec 加速');
  OT.closeAll();
  job = await runSplit({ coin: 'BTC', side: 'short', totalUsd: 100, parts: 2, intervalMs: 1,
                         strategy: 'iceberg', leverage: 1 }, 'iceberg');
  assert(job.details.every(d => d.amountUsd === 50 && d.displayUsd === 10 && d.hiddenUsd === 40),
         'iceberg 每笔 $50 只露 20%（$10）');
  OT.closeAll();
  prices.BTC = 120; // 偏离参考价 100 达 20% > 上限 5%
  job = await runSplit({ coin: 'BTC', side: 'long', totalUsd: 30, parts: 3, intervalMs: 1,
                         strategy: 'equal', leverage: 1, refPrice: 100, maxDeviationPct: 5 }, '偏离跳过');
  assert(job.progress.skipped === 3 && job.progress.filledUsd === 0 &&
         OT.getState().positions.length === 0, '价格偏离超限逐笔跳过并记录，不下单');
  assert(job.details.every(d => d.status === 'skipped' && /偏离/.test(d.reason)), '跳过明细含原因');
  prices.BTC = 100;

  console.log('== 9. 拆单暂停/恢复/取消（注入定时器） ==');
  resetGenerous();
  let fakeTimers = [], timerSeq = 0;
  timerImpl = (fn, ms) => { const id = ++timerSeq; fakeTimers.push({ id, fn, ms }); return id; };
  clearTimerImpl = id => { fakeTimers = fakeTimers.filter(t => t.id !== id); };
  job = OT.split.start({ coin: 'BTC', side: 'long', totalUsd: 30, parts: 3,
                         intervalMs: 1000, strategy: 'equal', leverage: 1 });
  assert(fakeTimers.length === 1, '拆单第一笔经注入定时器调度');
  assert(OT.split.pause(job.id).ok && fakeTimers.length === 0, 'pause 即时取消定时器');
  assert(OT.getState().positions.length === 0, '暂停后未成交');
  assert(OT.split.resume(job.id).ok && fakeTimers.length === 1, 'resume 重新调度');
  fakeTimers.shift().fn();
  await sleep(10);
  assert(OT.getState().positions.length === 1 && fakeTimers.length === 1, '恢复后第一笔成交、下一笔已调度');
  const cancelR = OT.split.cancel(job.id);
  assert(cancelR.ok && fakeTimers.length === 0, 'cancel 即时取消定时器');
  const cancelledJob = OT.split.list().filter(j => j.id === job.id)[0];
  assert(cancelledJob.status === 'cancelled' && cancelledJob.progress.filled === 1 &&
         cancelledJob.progress.cancelled === 2, '取消后进度：成交1 取消2');
  timerImpl = setTimeout; clearTimerImpl = clearTimeout;
  OT.closeAll();

  console.log('== 10. killAll：拆单取消/趋势停用/抢新自动关/平模拟仓/同步 CopyTrade ==');
  resetGenerous();
  let copyKillCalled = 0;
  global.CopyTrade = {
    getState: () => ({ auto: { risk: GENEROUS, halted: false, positions: [] } }),
    auto: { killAll: () => { copyKillCalled++; return { ok: true, simClosed: 0 }; } }
  };
  r = await OT.execute({ coin: 'BTC', side: 'long', marginUsd: 50, leverage: 1, source: 'test' });
  assert(r.ok, 'killAll 前开仓');
  OT.trend.add({ coin: 'BTC', type: 'hline', p1: { t: Date.now(), price: 90 },
                 side: 'long', marginUsd: 10, leverage: 1, trigger: 'touch' });
  OT.newListing.configure({ autoTrigger: true, watchCoins: [] });
  const splitJob = OT.split.start({ coin: 'BTC', side: 'long', totalUsd: 30, parts: 3,
                                    intervalMs: 60000, strategy: 'equal', leverage: 1 });
  const killR = OT.killAll(); // 同步调用，拆单第一笔定时器尚未触发
  st = OT.getState();
  assert(killR.ok && killR.splitCancelled === 1 && killR.trendDisabled === 1 && killR.closed === 1,
         'killAll 取消拆单1/停用趋势1/平模拟仓1');
  assert(copyKillCalled === 1, 'killAll 同步调用 CopyTrade.auto.killAll()');
  assert(st.positions.length === 0 && st.halted === true, 'killAll 后无持仓且 halted');
  assert(st.newListing.config.autoTrigger === false && st.newListing.monitoring === false,
         'killAll 关闭抢新自动触发与监控');
  assert(st.trendOrders.every(o => !o.enabled), 'killAll 后趋势线单全部停用');
  assert(st.splitJobs.filter(j => j.id === splitJob.id)[0].status === 'cancelled', 'killAll 后拆单已取消');
  r = await OT.execute({ coin: 'BTC', side: 'long', marginUsd: 10, leverage: 1 });
  assert(!r.ok && /全停|halted/.test(r.reason), 'killAll 后拒绝新单');
  OT.setMode('sim'); // 解除一键全停
  r = await OT.execute({ coin: 'BTC', side: 'long', marginUsd: 10, leverage: 1 });
  assert(r.ok, 'setMode(sim) 解除全停后可重新下单');
  delete global.CopyTrade;
  OT.closeAll();

  console.log('== 11. 事件订阅 / 日志导出 / 状态形状 ==');
  resetGenerous();
  const opened = [];
  const off = OT.on('order-open', p => opened.push(p));
  r = await OT.execute({ coin: 'BTC', side: 'long', marginUsd: 10, leverage: 1 });
  off();
  OT.closeAll();
  assert(opened.length === 1 && opened[0].coin === 'BTC', 'on(order-open) 收到事件且可取消订阅');
  const csv = OT.exportLogs('csv');
  assert(typeof csv === 'string' && csv.indexOf('时间,类型,内容,详情') >= 0 && csv.indexOf('模拟开仓') >= 0,
         'exportLogs(csv) 返回含表头与记录的字符串');
  const jsonLogs = JSON.parse(OT.exportLogs('json'));
  assert(Array.isArray(jsonLogs) && jsonLogs.length > 0 && jsonLogs[0].msg, 'exportLogs(json) 返回可解析 JSON 字符串');
  assert(OT.getLogs(5).length === 5, 'getLogs(n) 限制条数');
  st = OT.getState();
  assert(['mode', 'realArmed', 'positions', 'history', 'logs', 'newListing',
          'trendOrders', 'splitJobs', 'quick'].every(k => k in st),
         'getState 含契约字段 mode/realArmed/positions/history/logs/newListing/trendOrders/splitJobs/quick');
  assert('config' in st.newListing && 'known' in st.newListing && 'events' in st.newListing,
         'getState.newListing 含 config/known/events');

  console.log('\n汇总：通过 ' + passed + '，失败 ' + failed);
  if (failed > 0) process.exit(1);
  console.log('全部断言通过 ✓');
}

main().catch(e => {
  console.error('测试异常：', e && e.stack || e);
  process.exit(1);
});
