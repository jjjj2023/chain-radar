#!/usr/bin/env node
/* v3.11 组合筛选 + 试用/打赏解锁纯逻辑测试 */
'use strict';
const assert = require('assert');
const crypto = require('crypto');
const path = require('path');
const A = require(path.join(__dirname, '..', 'js', 'analysis.js'));
let passed = 0, failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('  ok -', name); }
  catch (e) { failed++; console.log('  FAIL -', name, '::', e.message); }
}
const rows = [
  { symbol: 'BTC', price: 100, change: 8, volume: 5e9, source: 'Hyperliquid' },
  { symbol: 'ETH', price: 10, change: 6, volume: 2e8, source: 'Binance现货' },
  { symbol: 'PHB', price: 1, change: -54, volume: 3e5, source: 'Binance现货' },
  { symbol: 'ATA', price: 1, change: -42, volume: 4e5, source: 'OKX合约' },
  { symbol: 'SOL', price: 10, change: 0.5, volume: 9e8, source: 'Hyperliquid' }
];
check('无条件返回全部', () =>
  assert.strictEqual(A.applyComboFilter(rows, {}, []).length, 5));
check('做空+量阈值组合', () => {
  const r = A.applyComboFilter(rows, { dir: 'short', minVolumeUsd: 350000 }, []);
  assert.deepStrictEqual(r.map(x => x.symbol), ['ATA']);
});
check('做多+强度+交易所多选', () => {
  const r = A.applyComboFilter(rows,
    { dir: 'long', minStrength: 60, exchanges: ['Hyperliquid', 'OKX'] }, []);
  assert.deepStrictEqual(r.map(x => x.symbol), ['BTC']);
});
check('涨跌幅区间+仅自选', () => {
  const r = A.applyComboFilter(rows,
    { changeMin: -50, changeMax: 0, watchOnly: true }, ['PHB', 'ATA']);
  assert.deepStrictEqual(r.map(x => x.symbol), ['ATA']);
});
check('条件计数与描述', () => {
  assert.strictEqual(A.comboFilterActiveCount(
    { dir: 'short', minStrength: 70, exchanges: ['OKX'] }), 3);
  assert.ok(/做空/.test(A.describeComboFilter({ dir: 'short', minStrength: 70 })));
});
check('试用状态机', () => {
  const t0 = 1700000000000;
  assert.strictEqual(A.trialStatus(t0, t0, null).phase, 'trial');
  assert.strictEqual(A.trialStatus(t0, t0, null).daysLeft, 3);
  assert.strictEqual(A.trialStatus(t0 + 3 * 86400000, t0, null).phase, 'expired');
  assert.strictEqual(A.trialStatus(t0 + 9 * 86400000, t0, t0 + 4 * 86400000).phase, 'unlocked');
});
check('Tron USDT 入账解析（合约/方向/时间窗过滤）', () => {
  const addr = A.TIP_ADDRESS, since = 1700000000000;
  const json = { data: [
    { to: addr, from: 'TX', value: '1000000', block_timestamp: since + 1000,
      transaction_id: 'a', token_info: { symbol: 'USDT', decimals: 6,
        contract_address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t' } },
    { to: addr, value: '5000000', block_timestamp: since - 99999,
      token_info: { symbol: 'USDT', decimals: 6,
        contract_address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t' } },
    { to: 'TOther', value: '9000000', block_timestamp: since + 2000,
      token_info: { symbol: 'USDT', decimals: 6,
        contract_address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t' } },
    { to: addr, value: '9000000', block_timestamp: since + 3000,
      token_info: { symbol: 'FAKE', decimals: 6, contract_address: 'TFake' } }
  ] };
  const r = A.parseTronUsdtIncoming(json, addr, since);
  assert.strictEqual(r.totalUsdt, 1);
  assert.strictEqual(r.enough, true);
  assert.strictEqual(A.parseTronUsdtIncoming({ data: [] }, addr, since).enough, false);
});
check('打赏地址格式与密码哈希常量', () => {
  assert.ok(/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(A.TIP_ADDRESS));
  assert.ok(/^[0-9a-f]{64}$/.test(A.TIP_PASSWORD_SHA256));
  const wrong = crypto.createHash('sha256').update('wrong-password').digest('hex');
  assert.notStrictEqual(wrong, A.TIP_PASSWORD_SHA256);
});
console.log('\nv3.11 combo-tip: ' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
