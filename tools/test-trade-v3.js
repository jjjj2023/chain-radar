/* 链上雷达 v3 交易/跟单自测：node tools/test-trade-v3.js
 * 覆盖：模拟盘账户/保证金/市价限价触发单/止损止盈/部分平仓/强平/资金费/历史/资金曲线，
 * 自动跟单比例与固定仓位/信号过滤(金额·胜率·币种)/风控拒绝/单日熔断/killAll，
 * OrderTools 模拟账户/挂单/强平/拆单四策略/趋势过期/三键档位，
 * Binance(测试网 mock) 与 Hyperliquid API wallet EIP-712 签名(mock fetch，不发真实请求)、
 * AES-GCM 密钥加密、真实单二次确认与风控上限。全部模拟/mock，不下真实单、不承诺收益。 */
'use strict';
const path = require('path');
const CT = require(path.join(__dirname, '..', 'js', 'autocopy.js'));
const OT = require(path.join(__dirname, '..', 'js', 'ordertools.js'));

let passed = 0, failed = 0;
function assert(cond, msg) {
  if (cond) { passed++; console.log('  ✓ ' + msg); }
  else { failed++; console.log('  ✗ FAIL: ' + msg); }
}
function approx(a, b, eps, msg) {
  assert(Math.abs(a - b) <= (eps || 1e-6), msg + '（实际 ' + a + '，期望 ' + b + '）');
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, msg) {
  const t0 = Date.now();
  while (Date.now() - t0 < 3000) { if (fn()) return; await sleep(5); }
  assert(false, '等待超时：' + msg);
}
const PRIV1 = '0x' + '0'.repeat(63) + '1';
const ADDR1 = '0x7e5f4552091a69125d5dfcb7b8c2659029395bdf';

async function main() {
  /* ============ 1. 模拟盘：市价开平仓盈亏/账户/曲线/历史 ============ */
  console.log('== 1. 模拟盘市价开平仓 ==');
  CT.resetAll(); CT.credentials.clear();
  CT.paper.start({ initialBalance: 10000, feeRate: 0.0005, stopLossPct: 0, takeProfitPct: 0 });
  let r = CT.paper.placeOrder({ coin: 'BTC', side: 'long', type: 'market', price: 100, marginUsd: 100, leverage: 2 });
  assert(r.ok && r.position.qty === 2, '市价开多 保证金$100 2x @100，qty=2');
  let dash = CT.paper.getDashboard();
  approx(dash.cash, 10000 - 100 - 0.1, 1e-6, '开仓扣保证金+手续费，现金正确');
  approx(dash.lockedMargin, 100, 1e-9, '锁定保证金 $100');
  assert(r.position.liquidationPrice > 50 && r.position.liquidationPrice < 51, '强平价≈50.5 已计算');
  CT.updatePrices({ BTC: 110 });
  dash = CT.paper.getDashboard();
  approx(dash.unrealizedPnl, 20, 1e-6, '持仓实时浮盈 +$20');
  approx(dash.equity, 10000 - 0.1 + 20, 1e-6, '权益=现金+保证金+浮盈');
  assert(dash.equityCurve.length >= 2, '资金曲线已采样');
  let close = CT.paper.closePosition(r.position.id, 110);
  approx(close.record.pnl, 20 - 0.2, 1e-6, '平仓盈亏=毛利20-双边手续费0.2');
  dash = CT.paper.getDashboard();
  approx(dash.cash, 10000 + 19.8, 1e-6, '平仓后现金回流');
  assert(dash.totalTrades === 1 && dash.winRate === 100, '历史 1 笔胜率 100%');
  assert(CT.paper.exportHistory('csv').indexOf('BTC') > 0, '历史 CSV 可导出');
  assert(JSON.parse(CT.paper.exportHistory('json')).length === 1, '历史 JSON 可导出');
  r = CT.paper.placeOrder({ coin: 'BTC', side: 'long', price: 100, marginUsd: 999999, leverage: 1 });
  assert(!r.ok && /余额不足/.test(r.reason), '保证金超可用余额拒绝');

  /* ============ 2. 限价/触发挂单、预留、撤单 ============ */
  console.log('== 2. 模拟限价/触发挂单 ==');
  CT.paper.reset(10000);
  CT.updatePrices({ BTC: 100 });
  r = CT.paper.placeOrder({ coin: 'BTC', side: 'long', type: 'limit', limitPrice: 90, marginUsd: 100, leverage: 1, stopLossPct: 0 });
  assert(r.ok && r.pending, '限价单挂单等待');
  dash = CT.paper.getDashboard();
  approx(dash.reservedMargin, 100.05, 1e-6, '挂单预留保证金+手续费');
  approx(dash.cash, 10000 - 100.05, 1e-6, '预留后可用现金减少');
  let up = CT.updatePrices({ BTC: 95 });
  assert(CT.paper.getDashboard().openCount === 0, '未到限价不成交');
  up = CT.paper.updatePrices ? null : CT.updatePrices({ BTC: 89 });
  dash = CT.paper.getDashboard();
  assert(dash.openCount === 1 && dash.positions[0].entry === 90, '限价触发按限价 90 成交');
  approx(dash.reservedMargin, 0, 1e-9, '成交后预留释放');
  CT.paper.closeAll();
  r = CT.paper.placeOrder({ coin: 'ETH', side: 'long', type: 'stop', triggerPrice: 60, marginUsd: 50, leverage: 1, markPrice: 50, stopLossPct: 0 });
  assert(r.ok && r.pending, '触发单挂单');
  CT.updatePrices({ ETH: 61 });
  dash = CT.paper.getDashboard();
  assert(dash.openCount === 1 && dash.positions[0].entry === 61, '触发单按现价 61 成交');
  CT.paper.closeAll();
  r = CT.paper.placeOrder({ coin: 'BTC', side: 'short', type: 'limit', limitPrice: 120, marginUsd: 100, leverage: 1, markPrice: 100 });
  const cashBefore = CT.paper.getDashboard().cash;
  const cancel = CT.paper.cancelOrder(r.order.id);
  assert(cancel.ok, '撤单成功');
  approx(CT.paper.getDashboard().cash, cashBefore + 100.05, 1e-6, '撤单退回预留保证金+手续费');

  /* ============ 3. 止损止盈/部分平仓/保证金调整/资金费 ============ */
  console.log('== 3. 止损止盈/部分平仓/资金费 ==');
  CT.paper.reset(10000);
  r = CT.paper.placeOrder({ coin: 'BTC', side: 'long', price: 100, marginUsd: 100, leverage: 1, stopLossPct: 5, takeProfitPct: 10 });
  up = CT.updatePrices({ BTC: 110 });
  assert(up.events.some(e => e.why === '止盈'), '止盈触发平仓');
  r = CT.paper.placeOrder({ coin: 'BTC', side: 'short', price: 100, marginUsd: 100, leverage: 1, stopLossPct: 5, takeProfitPct: 0 });
  up = CT.updatePrices({ BTC: 105 });
  assert(up.events.some(e => e.why === '止损'), '做空止损触发平仓');
  r = CT.paper.placeOrder({ coin: 'BTC', side: 'long', price: 100, marginUsd: 100, leverage: 1, stopLossPct: 0 });
  close = CT.paper.closePosition(r.position.id, 120, { fraction: 0.5 });
  assert(close.record.partial && CT.paper.getDashboard().positions[0].marginUsd === 50, '部分平仓 50% 后剩保证金 $50');
  const adj = CT.paper.adjustMargin(r.position.id, 50);
  assert(adj.ok && adj.position.marginUsd === 100, '追加保证金后 $100');
  const fund = CT.paper.applyFunding({ BTC: 0.001 });
  approx(fund.totalPayment, 0.1, 1e-9, '资金费：多头按名义$100×0.1% 付 $0.1');
  CT.paper.closeAll();

  /* ============ 4. 强平模拟 ============ */
  console.log('== 4. 强平模拟 ==');
  CT.paper.reset(10000);
  r = CT.paper.placeOrder({ coin: 'BTC', side: 'long', price: 100, marginUsd: 100, leverage: 10, stopLossPct: 0 });
  approx(r.position.liquidationPrice, 90.5, 1e-9, '10x 多仓强平价 90.5');
  up = CT.updatePrices({ BTC: 90 });
  assert(up.events.some(e => e.why === '强平模拟' && e.record.liquidated), '跌破强平价触发强平模拟');
  dash = CT.paper.getDashboard();
  assert(dash.openCount === 0 && dash.cash >= 0 && dash.cash < 10000, '强平后无持仓且现金不为负');
  approx(dash.history[0].pnl, -96, 1e-6, '强平盈亏≈-96（保证金封顶口径）');

  /* ============ 5. 自动跟单：比例/固定/过滤/风控拒绝 ============ */
  console.log('== 5. 自动跟单比例与过滤 ==');
  CT.resetAll();
  CT.auto.configure({ mode: 'sim',
    risk: { maxOrderUsd: 1000, maxLeverage: 5, maxPositions: 2, dailyLossLimit: 10000,
            stopLossPct: 5, takeProfitPct: 0, minSignalUsd: 1000, minWinRate: 50 },
    copy: { sizing: 'proportional', copyRatio: 0.01, coins: [], sides: [] } });
  CT.auto.start();
  r = await CT.onSignal({ address: '0xaaa', coin: 'BTC', side: 'long', sizeUsd: 20000, price: 100, winRate: 60, leverage: 2 });
  assert(r.auto.ok && r.auto.position.marginUsd === 200, '比例跟单：信号$20000×1%=$200 保证金');
  assert(r.auto.position.leverage === 2, '跟随信号杠杆 2x');
  r = await CT.onSignal({ address: '0xaaa', coin: 'ETH', side: 'long', sizeUsd: 500, price: 50, winRate: 60 });
  assert(!r.auto.ok && /低于门槛/.test(r.auto.reason), '信号金额低于门槛拒绝');
  r = await CT.onSignal({ address: '0xaaa', coin: 'ETH', side: 'long', sizeUsd: 5000, price: 50, winRate: 30 });
  assert(!r.auto.ok && /胜率/.test(r.auto.reason), '胜率低于门槛拒绝');
  r = await CT.onSignal({ address: '0xaaa', coin: 'ETH', side: 'long', sizeUsd: 5000, price: 50, winRate: 60, leverage: 20 });
  assert(!r.auto.ok && /杠杆/.test(r.auto.reason), '信号杠杆超上限拒绝');
  CT.auto.configure({ copy: { coins: ['BTC'] } });
  r = await CT.onSignal({ address: '0xaaa', coin: 'ETH', side: 'long', sizeUsd: 5000, price: 50, winRate: 60 });
  assert(!r.auto.ok && /币种/.test(r.auto.reason), '币种名单过滤拒绝');
  CT.auto.configure({ copy: { coins: [], sizing: 'fixed', fixedMarginUsd: 30 } });
  r = await CT.onSignal({ address: '0xbbb', coin: 'ETH', side: 'short', sizeUsd: 999999, price: 50, winRate: 90 });
  assert(r.auto.ok && r.auto.position.marginUsd === 30, '固定仓位跟单 $30（不受信号金额影响）');
  r = await CT.onSignal({ address: '0xccc', coin: 'SOL', side: 'long', sizeUsd: 5000, price: 10, winRate: 90 });
  assert(!r.auto.ok && /最多同时持仓/.test(r.auto.reason), '达最多持仓拒绝');
  assert(CT.getLogs(100).some(l => l.type === 'reject'), '风控拒绝已记日志');
  assert(CT.exportLogs('csv').indexOf('时间,类型') >= 0, '跟单日志 CSV 可导出');
  assert(Array.isArray(JSON.parse(CT.exportLogs('json', { download: false }))), '跟单日志 JSON 可导出');
  /* 跟随平仓信号 */
  r = await CT.onSignal({ address: '0xaaa', coin: 'BTC', side: 'long', kind: 'close', sizeUsd: 20000, price: 110 });
  assert(r.auto.closed === 1, '跟随平仓信号平掉自动仓');

  /* ============ 6. 单日熔断 + killAll ============ */
  console.log('== 6. 熔断与一键全停 ==');
  CT.resetAll();
  CT.auto.configure({ mode: 'sim',
    risk: { maxOrderUsd: 1000, maxLeverage: 5, maxPositions: 5, dailyLossLimit: 20,
            stopLossPct: 0, minSignalUsd: 0, minWinRate: 0 },
    copy: { sizing: 'proportional', copyRatio: 0.01 } });
  CT.auto.start();
  await CT.onSignal({ address: '0xaaa', coin: 'BTC', side: 'long', sizeUsd: 10000, price: 100, leverage: 1 });
  CT.updatePrices({ BTC: 70 }); // 浮亏 -30 超熔断线 20
  let st = CT.getState();
  assert(st.auto.halted && st.auto.positions.length === 0, '单日熔断触发：全停并平模拟仓');
  r = await CT.onSignal({ address: '0xaaa', coin: 'ETH', side: 'long', sizeUsd: 10000, price: 50 });
  assert(!r.auto.ok, '熔断后拒绝新信号');
  CT.resetAll();
  CT.paper.start({ initialBalance: 10000, stopLossPct: 0 });
  CT.paper.placeOrder({ coin: 'BTC', side: 'long', price: 100, marginUsd: 50, leverage: 1, stopLossPct: 0 });
  CT.paper.placeOrder({ coin: 'BTC', side: 'long', type: 'limit', limitPrice: 80, marginUsd: 50, leverage: 1, markPrice: 100 });
  CT.paper.stop(); // 隔离：信号只进自动仓，不进模拟跟单仓
  CT.auto.configure({ mode: 'sim', risk: { minSignalUsd: 0, minWinRate: 0, dailyLossLimit: 10000 } });
  CT.auto.start();
  await CT.onSignal({ address: '0xaaa', coin: 'ETH', side: 'long', sizeUsd: 10000, price: 50 });
  const kill = CT.auto.killAll();
  assert(kill.ok && kill.simClosed === 1 && kill.paperClosed === 1 && kill.paperOrdersCancelled === 1,
    'killAll：平自动仓+模拟仓+撤挂单');
  assert(CT.getState().auto.state === 'killed' && CT.paper.getDashboard().openCount === 0, 'killAll 后无持仓');

  /* ============ 7. OrderTools 模拟账户/挂单/强平/部分平 ============ */
  console.log('== 7. OrderTools 模拟账户 ==');
  const prices = { BTC: 100, ETH: 50 };
  OT.init({ getPrice: c => prices[c] != null ? prices[c] : null, getSymbol: () => 'BTC', copyTrade: null });
  OT.resetAll(10000);
  OT.setRisk({ maxOrderUsd: 1000, maxLeverage: 20, maxPositions: 20, dailyLossLimit: 100000, stopLossPct: 0, takeProfitPct: 0 });
  r = await OT.execute({ coin: 'BTC', side: 'long', type: 'limit', limitPrice: 90, marginUsd: 100, leverage: 1 });
  assert(r.ok && r.pending, 'OrderTools 限价挂单');
  approx(OT.getAccount().reservedMargin, 100.05, 1e-6, 'OrderTools 挂单预留保证金');
  prices.BTC = 89;
  up = await OT.updatePrices({ BTC: 89 });
  assert(OT.getState().positions.length === 1 && OT.getState().positions[0].entry === 90, 'OrderTools 限价成交 @90');
  prices.BTC = 100;
  OT.closeAll({ BTC: 100 });
  r = await OT.execute({ coin: 'BTC', side: 'long', marginUsd: 100, leverage: 10, price: 100, stopLossPct: 0 });
  assert(r.ok && Math.abs(r.position.liquidationPrice - 90.5) < 1e-9, 'OrderTools 强平价 90.5');
  prices.BTC = 90;
  up = await OT.updatePrices({ BTC: 90 });
  assert(up.events.some(e => e.why === '强平模拟'), 'OrderTools 强平模拟触发');
  assert(OT.getAccount().cash >= 0 && OT.getState().equityCurve.length >= 2, '强平后现金不为负且有资金曲线');
  prices.BTC = 100;
  r = await OT.execute({ coin: 'BTC', side: 'long', marginUsd: 100, leverage: 1, price: 100 });
  close = OT.closePosition(r.position.id, 110, { fraction: 0.5 });
  assert(close.record.partial && OT.getState().positions[0].marginUsd === 50, 'OrderTools 部分平仓');
  OT.closeAll({ BTC: 100 });
  r = await OT.execute({ coin: 'BTC', side: 'long', type: 'limit', limitPrice: 80, marginUsd: 50, leverage: 1 });
  const oc = OT.cancelOrder(r.order.id);
  assert(oc.ok && OT.listOrders('pending').length === 0, 'OrderTools 撤单退回保证金');

  /* ============ 8. 拆单四策略 + 计划预览 ============ */
  console.log('== 8. 智能拆单四策略 ==');
  OT.resetAll(100000);
  OT.setRisk({ maxOrderUsd: 1000, maxLeverage: 10, maxPositions: 50, dailyLossLimit: 100000, stopLossPct: 0, takeProfitPct: 0 });
  prices.BTC = 100;
  const plan = OT.split.plan({ totalUsd: 90, parts: 3, strategy: 'equal' });
  assert(plan.ok && plan.details.every(d => d.amountUsd === 30), 'split.plan 预览等额 $30（不下单）');
  async function runSplit(spec, label) {
    const job = OT.split.start(spec);
    assert(!!job.id, label + ' 启动');
    await waitFor(() => OT.split.get(job.id).status === 'done', label + ' 完成');
    return OT.split.get(job.id);
  }
  let job = await runSplit({ coin: 'BTC', side: 'long', totalUsd: 90, parts: 3, intervalMs: 1, strategy: 'equal', leverage: 1 }, 'equal');
  assert(job.details.reduce((a, d) => a + d.amountUsd, 0) === 90 && job.progress.filled === 3, 'equal 总和/成交正确');
  OT.closeAll();
  job = await runSplit({ coin: 'BTC', side: 'long', totalUsd: 60, parts: 3, intervalMs: 1, strategy: 'random', leverage: 1 }, 'random');
  approx(job.details.reduce((a, d) => a + d.amountUsd, 0), 60, 1e-6, 'random 总和=总额');
  OT.closeAll();
  job = await runSplit({ coin: 'BTC', side: 'long', totalUsd: 40, parts: 4, intervalMs: 1, strategy: 'twap', leverage: 1, jitterPct: 10 }, 'twap');
  assert(job.details.every(d => d.amountUsd === 10) && job.progress.filled === 4, 'twap 等额分时成交');
  OT.closeAll();
  job = await runSplit({ coin: 'BTC', side: 'short', totalUsd: 100, parts: 2, intervalMs: 1, strategy: 'iceberg', leverage: 1, displayRatio: 0.1 }, 'iceberg');
  assert(job.details.every(d => d.displayUsd === 5 && d.hiddenUsd === 45), 'iceberg 露出比 10%');
  OT.closeAll();
  /* 趋势过期 + 三键档位 */
  const trend = OT.trend.add({ coin: 'BTC', type: 'hline', p1: { t: Date.now(), price: 90 },
    side: 'long', marginUsd: 10, leverage: 1, trigger: 'touch', expiresAt: Date.now() - 1000 });
  await OT.updatePrices({ BTC: 90 });
  assert(OT.trend.list().filter(o => o.id === trend.id)[0].status === 'expired', '趋势单过期自动停用');
  OT.quick.configure({ amounts: [10, 50, 100], amountIndex: 0, confirm: false });
  r = await OT.quick.press('cycleAmount');
  assert(r.ok && r.amountUsd === 50, '三键 cycleAmount 切换档位');
  const killOT = OT.killAll();
  assert(killOT.ok && OT.getState().halted, 'OrderTools killAll 全停');
  OT.setMode('sim');

  /* ============ 9. Hyperliquid 签名原语 ============ */
  console.log('== 9. Hyperliquid EIP-712 签名 ==');
  assert(CT.hyperliquid._keccak256Hex('') ===
    'c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470', 'keccak256 空串向量正确');
  assert(CT.hyperliquid.addressFromPrivateKey(PRIV1) === ADDR1, '私钥→地址正确');
  const action = CT.hyperliquid.buildOrderAction({ asset: 0, isBuy: false, price: 60000, size: 0.01, reduceOnly: false, tif: 'Ioc' });
  assert(CT.hyperliquid._msgpackHex(action) ===
    '83a474797065a56f72646572a66f72646572739186a16100a162c2a170a53630303030a173a4302e3031a172c2a17481a56c696d697481a3746966a3496f63a867726f7570696e67a26e61',
    'msgpack 编码与官方示例一致');
  const payload = CT.hyperliquid.signL1Action({ action, privateKey: PRIV1, nonce: 1700000000000, isMainnet: true });
  const digest = CT.hyperliquid._l1DigestHex(action, null, 1700000000000, true);
  assert(CT.hyperliquid._recoverAddress(digest, payload.signature) === ADDR1, 'EIP-712 签名可恢复出签名地址');
  assert(payload.signature.v === 27 || payload.signature.v === 28, 'v 为 27/28');

  /* ============ 10. 密钥加密 + Binance/HL 真实单 mock ============ */
  console.log('== 10. 真实下单 mock（不发真实请求）==');
  CT.resetAll(); CT.credentials.clear();
  CT.auto.configure({ mode: 'sim', risk: { maxOrderUsd: 1000, maxLeverage: 10, maxPositions: 10,
    dailyLossLimit: 100000, stopLossPct: 5, takeProfitPct: 10, minSignalUsd: 0, minWinRate: 0 } });
  r = await CT.manualOrder({ coin: 'BTC', side: 'long', marginUsd: 50, leverage: 2, price: 100 });
  assert(!r.ok && r.needsConfirmation, '真实单无二次确认拒绝');
  let threw = false;
  try { await CT.credentials.save({ exchange: 'hyperliquid', apiSecret: 'not-a-key' }, 'pass123'); }
  catch (e) { threw = /API wallet/.test(e.message); }
  assert(threw, 'Hyperliquid 非私钥格式拒绝保存');
  await CT.credentials.save({ exchange: 'binance', apiKey: 'testkey', apiSecret: 'testsecret', testnet: true }, 'pass123');
  assert(CT.credentials.status().saved && CT.credentials.status().unlocked, 'Binance 密钥 AES-GCM 加密保存并解锁');
  CT.credentials.lock();
  assert(!CT.credentials.status().unlocked, '锁定后内存密钥清除');
  await CT.credentials.unlock('pass123');
  assert(CT.credentials.status().unlocked, '口令解锁成功');
  const bnCalls = [];
  CT.init({ fetchFn: async (url, init) => {
    bnCalls.push({ url, method: (init && init.method) || 'GET' });
    if (url.indexOf('exchangeInfo') >= 0) return { ok: true, json: async () => ({ symbols: [{
      symbol: 'BTCUSDT', filters: [
        { filterType: 'LOT_SIZE', stepSize: '0.001', minQty: '0.001' },
        { filterType: 'PRICE_FILTER', tickSize: '0.10' },
        { filterType: 'MIN_NOTIONAL', notional: '5' }] }] }) };
    return { ok: true, json: async () => ({ orderId: 123, status: 'NEW' }) };
  } });
  r = await CT.manualOrder({ coin: 'BTC', side: 'long', marginUsd: 5000, leverage: 2, price: 100,
    confirmed: true, confirmText: '我确认风险' });
  assert(!r.ok && /风控上限/.test(r.reason), '真实单超单笔风控上限拒绝');
  r = await CT.manualOrder({ coin: 'BTC', side: 'long', marginUsd: 50, leverage: 2, price: 100,
    confirmed: true, confirmText: '我确认风险' });
  assert(r.ok && r.unverified === true, 'Binance 测试网手动单已发送（mock，未实盘验证标记）');
  const orderCall = bnCalls.filter(c => c.url.indexOf('/fapi/v1/order') >= 0 && c.url.indexOf('type=MARKET') >= 0)[0];
  assert(orderCall && orderCall.url.indexOf('testnet.binancefuture.com') >= 0 &&
    orderCall.url.indexOf('quantity=1.000') >= 0 && orderCall.url.indexOf('signature=') >= 0,
    'Binance 签名下单走测试网且数量按 stepSize 取整');
  assert(bnCalls.some(c => c.url.indexOf('STOP_MARKET') >= 0) &&
         bnCalls.some(c => c.url.indexOf('TAKE_PROFIT_MARKET') >= 0), '止损/止盈保护单已发送');
  /* Hyperliquid mock */
  await CT.credentials.save({ exchange: 'hyperliquid', apiKey: ADDR1, apiSecret: PRIV1, testnet: true }, 'pass123');
  let hlPayload = null, hlUrl = null;
  CT.init({ fetchFn: async (url, init) => {
    if (url.indexOf('/info') >= 0) return { ok: true, json: async () => ({ universe: [{ name: 'BTC' }, { name: 'ETH' }] }) };
    hlUrl = url; hlPayload = JSON.parse(init.body);
    return { ok: true, json: async () => ({ status: 'ok', response: { type: 'order', data: { statuses: [{ filled: { totalSz: '1.0' } }] } } }) };
  } });
  r = await CT.manualOrder({ coin: 'BTC', side: 'long', marginUsd: 50, leverage: 2, price: 100,
    confirmed: true, confirmText: '我确认风险' });
  assert(r.ok && r.unverified === true, 'Hyperliquid 测试网手动单已发送（mock）');
  assert(hlUrl.indexOf('api.hyperliquid-testnet.xyz/exchange') >= 0, 'HL 走测试网 exchange 端点');
  assert(hlPayload.action.orders[0].a === 0 && hlPayload.action.orders[0].b === true &&
         hlPayload.action.orders[0].p === '105' && hlPayload.action.orders[0].s === '1',
    'HL 订单 action 正确（IOC+5%滑点保护价 105，数量 1）');
  const hlDigest = CT.hyperliquid._l1DigestHex(hlPayload.action, null, hlPayload.nonce, false);
  assert(CT.hyperliquid._recoverAddress(hlDigest, hlPayload.signature) === ADDR1,
    'HL payload 签名恢复地址=API wallet 地址');

  /* ============ 11. OrderTools real 经 CopyTrade.manualOrder ============ */
  console.log('== 11. OrderTools 真实模式集成 ==');
  OT.init({ copyTrade: CT });
  OT.resetAll(10000);
  OT.setRisk({ maxOrderUsd: 1000, maxLeverage: 10, maxPositions: 10, dailyLossLimit: 100000, stopLossPct: 0, takeProfitPct: 0 });
  prices.BTC = 100;
  r = OT.setMode('real', {});
  assert(!r.ok && r.needsConfirmation, 'OrderTools real 无确认词拒绝');
  r = OT.setMode('real', { confirmed: true, confirmText: '我确认风险' });
  assert(r.ok && r.realArmed, 'OrderTools real 二次确认后 armed');
  hlPayload = null;
  r = await OT.execute({ coin: 'BTC', side: 'long', marginUsd: 50, leverage: 2, price: 100, source: 'test' });
  assert(r.ok && r.unverified === true && hlPayload, 'OrderTools real 经 CopyTrade.manualOrder 发送（mock）');
  assert(OT.getState().positions.some(p => p.mode === 'real'), '真实仓已本地跟踪（待交易所核对）');
  const closeAllR = OT.closeAll({ BTC: 100 });
  assert(closeAllR.realPositionsNeedManualClose.length === 1, '全平时真实仓提示手动平仓核对');
  const kill2 = OT.killAll();
  assert(kill2.ok && kill2.copyTrade && kill2.copyTrade.ok, 'OrderTools killAll 同步 CopyTrade 全停');
  OT.setMode('sim');
  CT.credentials.clear();

  console.log('\n汇总：通过 ' + passed + '，失败 ' + failed);
  if (failed > 0) process.exit(1);
  console.log('全部断言通过 ✓');
}
main().catch(e => { console.error('测试异常：', e && e.stack || e); process.exit(1); });
