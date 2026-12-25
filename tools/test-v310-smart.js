#!/usr/bin/env node
/* v3.11 子任务B：聪明钱样本分层扩充 + 版块 CSS 避让自测
 * node tools/test-v310-smart.js
 * 覆盖：pickSmartPool 分层挑选（严格→ROI≥1%→月盈亏为正→月盈亏前列兜底）、
 * getSmartActivity sampleInfo（mock 排行榜+成交，复刻真机严格档仅 3 个）、
 * smartvalue buildActivity sample.coverage 透传与活跃偏小打折说明、CSS 守卫。
 * 全部离线 mock fetch，不发真实网络请求。 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

let passed = 0, failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('  ok -', name); }
  catch (e) { failed++; console.log('  FAIL -', name, '::', e.message); }
}
async function acheck(name, fn) {
  try { await fn(); passed++; console.log('  ok -', name); }
  catch (e) { failed++; console.log('  FAIL -', name, '::', e.message); }
}

const addr = i => '0x' + i.toString(16).padStart(40, '0');
const row = (i, accountValue, pnlMonth, roiMonth) =>
  ({ address: addr(i), accountValue, pnlMonth, roiMonth });

/* mock fetch 必须在调用 getSmartActivity 前就位（smart.js 调用时取 global fetch） */
const now = Date.now();
let fetchCalls = [];
const lbRow = (address, pnlMonth, roiMonth) => ({
  ethAddress: address, displayName: null, accountValue: '500000',
  windowPerformances: [
    ['day', { pnl: '1000', roi: '0.01', vlm: '100000' }],
    ['week', { pnl: '5000', roi: '0.02', vlm: '500000' }],
    ['month', { pnl: String(pnlMonth), roi: String(roiMonth), vlm: '2000000' }],
    ['allTime', { pnl: '100000', roi: '0.2', vlm: '9000000' }],
  ],
});
/* 真机复刻：严格档（roi≥3%）只有 3 个，其余 17 个 roi 2% 只能靠放宽补足 */
const boardRows = [];
for (let i = 1; i <= 3; i++) boardRows.push(lbRow(addr(i), 60000 - i * 1000, 0.05));
for (let i = 4; i <= 20; i++) boardRows.push(lbRow(addr(i), 50000 - i * 1000, 0.02));
const fill = (time, coin) => ({
  time, coin, dir: 'Open Long', px: '100', sz: '10', side: 'B',
  startPosition: '0', closedPnl: '0', fee: '1', hash: '0x1', tid: time,
});
global.fetch = function (url, opts) {
  fetchCalls.push(String(url));
  let data;
  if (String(url).indexOf('leaderboard') !== -1) {
    data = { leaderboardRows: boardRows };
  } else {
    const b = JSON.parse((opts && opts.body) || '{}');
    /* 只有前 3 个严格地址近24h有动作，其余地址池成员无成交 */
    data = [addr(1), addr(2), addr(3)].indexOf(b.user) !== -1
      ? [fill(now - 3600e3, 'BTC')] : [];
  }
  return Promise.resolve({
    ok: true, status: 200, headers: { get: () => null },
    text: () => Promise.resolve(JSON.stringify(data)),
    json: () => Promise.resolve(data),
  });
};

const Smart = require('../js/smart.js');
const V = require('../js/smartvalue.js');

async function main() {
  console.log('[1] pickSmartPool 分层挑选纯函数');
  check('导出 pickSmartPool', () => {
    assert.strictEqual(typeof Smart.pickSmartPool, 'function');
  });
  check('严格档足够：只取严格档前 N，tierNote 如实', () => {
    const rows = [];
    for (let i = 1; i <= 25; i++) rows.push(row(i, 500000, i * 1000 + 20000, 0.05));
    const before = rows.map(r => r.address).join(',');
    const p = Smart.pickSmartPool(rows, 20);
    assert.strictEqual(p.poolSize, 20);
    assert.strictEqual(p.strictCount, 25);
    assert.strictEqual(p.smartTotal, 25);
    assert.strictEqual(p.tier, 'strict');
    assert.deepStrictEqual(p.tierCounts, { strict: 20, relaxed: 0, positive: 0, week: 0, active: 0, fallback: 0 });
    assert.strictEqual(p.tierNote, '严格聪明钱25个，取月盈亏前20个');
    assert.strictEqual(p.addresses[0], addr(25), '档内按月盈亏降序');
    assert.strictEqual(rows.map(r => r.address).join(','), before, '不改入参顺序');
  });
  check('真机复刻：严格3个 + 放宽(roi≥1%)补足至20个', () => {
    const rows = [];
    for (let i = 1; i <= 3; i++) rows.push(row(i, 500000, 60000 - i * 1000, 0.05));
    for (let i = 4; i <= 30; i++) rows.push(row(i, 500000, 50000 - i * 1000, 0.02));
    const p = Smart.pickSmartPool(rows, 20);
    assert.strictEqual(p.poolSize, 20);
    assert.strictEqual(p.strictCount, 3);
    assert.deepStrictEqual(p.tierCounts, { strict: 3, relaxed: 17, positive: 0, week: 0, active: 0, fallback: 0 });
    assert.strictEqual(p.tier, 'relaxed');
    assert.strictEqual(p.tierNote, '严格聪明钱3个+放宽补足至20个');
    assert.strictEqual(new Set(p.addresses).size, 20, '地址不重复');
    assert.strictEqual(p.tierByAddress[addr(1)], 'strict');
    assert.strictEqual(p.tierByAddress[p.addresses[19]], 'relaxed');
  });
  check('逐级放宽：roi≥1%→月盈亏为正→月盈亏前列兜底，档位优先于金额', () => {
    const rows = [
      row(1, 500000, 30000, 0.05),   // strict
      row(2, 500000, 20000, 0.02),   // relaxed
      row(3, 500000, 5000, 0.005),   // positive（月盈亏<1万）
      row(4, 50000, 999999, 0.9),    // fallback（账户<10万，金额再大也排最后档）
      row(5, 500000, -8000, -0.02),  // fallback（月盈亏为负）
    ];
    const p = Smart.pickSmartPool(rows, 5);
    assert.deepStrictEqual(p.addresses, [addr(1), addr(2), addr(3), addr(4), addr(5)]);
    assert.deepStrictEqual(p.tierCounts, { strict: 1, relaxed: 1, positive: 1, week: 0, active: 0, fallback: 2 });
    assert.strictEqual(p.tier, 'fallback');
    assert.ok(/含月盈亏前列兜底2个/.test(p.tierNote), p.tierNote);
  });
  check('门槛边界：roi=3%严格 / =1%放宽 / <1%且月盈亏≥1万落 positive', () => {
    const p = Smart.pickSmartPool([
      row(1, 100000, 10000, 0.03),
      row(2, 100000, 10000, 0.01),
      row(3, 100000, 10000, 0.0099),
      row(4, 100000, 0, 0),          // 月盈亏=0 不算 positive，落兜底
    ], 4);
    assert.deepStrictEqual(p.tierCounts, { strict: 1, relaxed: 1, positive: 1, week: 0, active: 0, fallback: 1 });
  });
  check('可用地址不足目标 / 空 / 脏数据 / 去重 / 默认20', () => {
    const p = Smart.pickSmartPool([row(1, 500000, 30000, 0.05), row(2, 500000, 20000, 0.05)], 20);
    assert.strictEqual(p.poolSize, 2);
    assert.ok(/不足目标20个/.test(p.tierNote), p.tierNote);
    assert.strictEqual(Smart.pickSmartPool([], 20).poolSize, 0);
    assert.strictEqual(Smart.pickSmartPool(null).requested, 20);
    assert.strictEqual(Smart.pickSmartPool(null).tierNote, '排行榜无可用地址，聪明钱样本为空');
    const dirty = Smart.pickSmartPool([
      { address: 'not-an-address', accountValue: 9e6, pnlMonth: 9e6, roiMonth: 9 },
      row(1, 500000, 30000, 0.05),
      { address: addr(1).toUpperCase().replace('0X', '0x'), accountValue: 500000, pnlMonth: 29000, roiMonth: 0.05 },
      null, {},
    ], 20);
    assert.deepStrictEqual(dirty.addresses, [addr(1)], '无效地址跳过、大小写去重');
    assert.strictEqual(Smart.pickSmartPool([row(1, 1, 1, 0)], 0).requested, 1, 'count 钳制下限1');
  });

  console.log('[2] getSmartActivity sampleInfo（mock 排行榜+成交）');
  await acheck('严格3个放宽补足20，sampleInfo/activeAddresses 正确，请求量级不变', async () => {
    fetchCalls = [];
    const r = await Smart.getSmartActivity({ addressCount: 20, includeWatchlist: false });
    assert.ok(!r.error, r.message);
    assert.strictEqual(r.addressCount, 20);
    assert.strictEqual(r.leaders.length, 20);
    assert.strictEqual(r.actions.length, 3);
    assert.deepStrictEqual(
      {
        requested: r.sampleInfo.requested, poolSize: r.sampleInfo.poolSize,
        strictCount: r.sampleInfo.strictCount,
        activeAddresses: r.sampleInfo.activeAddresses,
        tier: r.sampleInfo.tier, tierNote: r.sampleInfo.tierNote,
      },
      {
        requested: 20, poolSize: 20, strictCount: 3, activeAddresses: 3,
        tier: 'relaxed', tierNote: '严格聪明钱3个+放宽补足至20个',
      });
    assert.deepStrictEqual(r.sampleInfo.tierCounts,
      { strict: 3, relaxed: 17, positive: 0, week: 0, active: 0, fallback: 0 });
    assert.ok(/严格聪明钱3个\+放宽补足至20个/.test(r.note), r.note);
    const fillsCalls = fetchCalls.filter(u => u.indexOf('leaderboard') === -1).length;
    assert.strictEqual(fillsCalls, 20, '每地址一次成交请求（并发4+缓存），不新增量级');
  });

  console.log('[3] smartvalue buildActivity sample.coverage');
  const act = (i, t) => ({
    time: t === undefined ? now - 60000 : t, coin: 'BTC', kind: 'open_long',
    usd: 100000, price: 100, address: addr(i),
  });
  check('sampleInfo 透传为 sample.coverage，活跃3个结论明说打折', () => {
    const sampleInfo = {
      requested: 20, poolSize: 20, strictCount: 3, activeAddresses: 3,
      tier: 'relaxed', tierCounts: { strict: 3, relaxed: 17, positive: 0, week: 0, active: 0, fallback: 0 },
      tierNote: '严格聪明钱3个+放宽补足至20个',
    };
    const r = V.buildActivity({ actions: [act(1), act(2), act(3)], now, sampleInfo });
    assert.strictEqual(r.sample.addresses, 3);
    assert.strictEqual(r.sample.actions, 3);
    assert.strictEqual(r.sample.activeAddresses, 3);
    assert.strictEqual(r.sample.coverage.tierNote, sampleInfo.tierNote);
    assert.strictEqual(r.sample.coverage.strictCount, 3);
    assert.strictEqual(r.sample.coverage.poolSize, 20);
    assert.deepStrictEqual(r.sampleInfo, r.sample.coverage);
    assert.ok(/近24h仅3个地址有动作，样本偏小结论打折/.test(r.conclusion), r.conclusion);
    sampleInfo.tierCounts.strict = 99;
    assert.strictEqual(r.sample.coverage.tierCounts.strict, 3, 'coverage 不与入参共享引用');
  });
  check('活跃充足不打折；coverage.activeAddresses 以入参（截断前统计）为准', () => {
    const many = [];
    for (let i = 1; i <= 8; i++) many.push(act(i));
    const r = V.buildActivity({
      actions: many, now,
      sampleInfo: { requested: 20, poolSize: 20, strictCount: 20, activeAddresses: 12, tierNote: '严格聪明钱20个，取月盈亏前20个' },
    });
    assert.strictEqual(r.sample.coverage.activeAddresses, 12);
    assert.ok(!/样本偏小结论打折/.test(r.conclusion), r.conclusion);
  });
  check('无 sampleInfo：coverage 未知字段为 null，活跃数按近24h实算', () => {
    const r = V.buildActivity({ actions: [act(1), act(2), act(3, now - 25 * 3600e3)], now });
    assert.strictEqual(r.sample.coverage.requested, null);
    assert.strictEqual(r.sample.coverage.poolSize, null);
    assert.strictEqual(r.sample.coverage.tierNote, null);
    assert.strictEqual(r.sample.coverage.activeAddresses, 2, '超24h动作不算活跃');
    assert.ok(/近24h仅2个地址有动作，样本偏小结论打折/.test(r.conclusion), r.conclusion);
    const empty = V.buildActivity({ actions: [], now });
    assert.strictEqual(empty.sample.coverage.activeAddresses, 0);
    assert.ok(!/样本偏小结论打折/.test(empty.conclusion), '空样本已有数据不足说明，不叠加');
  });

  console.log('[4] CSS 避让/横滑/实时信号条守卫');
  check('style.css 含结论避让、82%露边+snap+渐隐、live-sig-bar 四状态', () => {
    const css = fs.readFileSync(path.join(__dirname, '..', 'css', 'style.css'), 'utf8');
    assert.ok(/\.sv-concl,\.sv-meta\{padding-right:112px/.test(css), '桌面结论避让');
    assert.ok(/\.sv-concl,\.sv-meta\{padding-right:104px\}/.test(css), '移动结论避让');
    assert.ok(/\.sv-card\{flex:0 0 82%\}/.test(css), '移动卡宽82%露下一张');
    assert.ok(/scroll-snap-type:x proximity/.test(css), '横滑吸附');
    assert.ok(/mask-image:linear-gradient\(to right/.test(css), '右侧渐隐');
    ['.live-sig-bar', '.lsb-long', '.lsb-short', '.lsb-forming', '.lsb-expired',
     '.lsb-strength', '.lsb-time'].forEach(sel =>
      assert.ok(css.indexOf(sel) !== -1, '缺样式 ' + sel));
    assert.ok(/\.live-sig-bar\{[^}]*flex-wrap:nowrap[^}]*overflow:hidden/.test(css),
      '实时信号条单行不溢出');
  });

  console.log('\ntest-v310-smart: ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error('测试脚本异常:', e); process.exit(2); });
