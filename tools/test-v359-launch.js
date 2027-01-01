/* v3.59 第二组行为测试：launch / orchestrator / smart / data / v324 */
const assert = require('assert');
const L = require('../js/launch.js');
const O = require('../js/orchestrator.js');
const S = require('../js/smart.js').intelligence;
const D = require('../js/data.js');
const V = require('../js/v324.js');
let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('ok -', name); };
const NOW = Date.UTC(2026, 11, 31, 0, 0, 0);
function flat(bars, close) {
  const a = [], N = bars || 80;
  for (let i = 0; i < N; i++) a.push({ time: NOW - (N - i) * 3600e3, open: 1, high: 1.01, low: 0.99, close: 1, volume: 100000 });
  a.push({ time: NOW, open: 1, high: (close || 1) * 1.02, low: 0.99, close: close || 1, volume: 100000 });
  return a;
}
const large = { symbol: 'AAA', price: 1.05, change24hPct: 20, volume24hUsd: 200000000,
  oiUsd: 50000000, fundingPct8h: 0.01, now: NOW, candles1h: flat(80, 1.05), candles15m: flat(60, 1.05) };

/* ── 1 OI 窗口跨度 ── */
ok('OI 11分钟+25%不判堆空，标未知不给分', () => {
  const oi = [{ time: NOW - 11 * 60000, oiCoins: 100, oiUsd: 100, price: 1 },
    { time: NOW, oiCoins: 125, oiUsd: 125, price: 1.05 }];
  assert.strictEqual(L._oiWindow(oi, 24 * 3600e3), null);
  const r = L.classify({ ...large, lsRatio: 1.3, oiSeries: oi });
  assert.notStrictEqual(r.stage, '堆空');
  assert.ok(r.unknowns.some(u => u.includes('跨度不足4h')), r.unknowns.join(';'));
});
ok('OI 3天前基线不判，6.2h跨度照实标注并判堆空', () => {
  const old = [{ time: NOW - 72 * 3600e3, oiCoins: 100, oiUsd: 100, price: 1 },
    { time: NOW, oiCoins: 125, oiUsd: 125, price: 1.05 }];
  assert.strictEqual(L._oiWindow(old, 24 * 3600e3), null);
  const oi = [{ time: NOW - 6.2 * 3600e3, oiCoins: 100, oiUsd: 100, price: 1 },
    { time: NOW, oiCoins: 125, oiUsd: 131, price: 1.05 }];
  const w = L._oiWindow(oi, 24 * 3600e3);
  assert.strictEqual(w.spanHours, 6.2);
  const r = L.classify({ ...large, lsRatio: 1.3, oiSeries: oi });
  assert.strictEqual(r.stage, '堆空');
  assert.ok(r.evidence.join(';').includes('近6.2h持仓币数 +25.0%'), r.evidence.join(';'));
  assert.strictEqual(r.metrics.oiSpanHours, 6.2);
});

/* ── 2 候选名额预留 ── */
ok('候选预留：主梯队占满时费率/OI通道仍进得来', () => {
  const rows = [];
  for (let i = 0; i < 60; i++) rows.push({ symbol: 'M' + i, price: 1, change: 30, volume: 9e8, fundingPct8h: 0.01, oiUsd: 1e8 });
  rows.push({ symbol: 'FUND', price: 1, change: 0, volume: 9e8, fundingPct8h: 0.65, oiUsd: 1e8 });
  rows.push({ symbol: 'OICOIN', price: 1, change: 0, volume: 1e6, fundingPct8h: 0, oiUsd: 5e6 });
  const picked = L.pickCandidates(rows, 40).map(t => t.symbol);
  assert.strictEqual(picked.length, 40);
  assert.ok(picked.includes('FUND'), picked.join(','));
  assert.ok(picked.includes('OICOIN'), picked.join(','));
});
ok('候选分纳入1h字段（若上游供给）：刚启动24h+4%能进', () => {
  const rows = [];
  for (let i = 0; i < 60; i++) rows.push({ symbol: 'M' + i, price: 1, change: 30, volume: 9e8, fundingPct8h: 0.01, oiUsd: 1e8 });
  rows.push({ symbol: 'START', price: 1, change: 4, change1hPct: 10, volume: 3e6, fundingPct8h: 0, oiUsd: 1e6 });
  assert.ok(L.candidateScore(rows[60]) > L.candidateScore({ ...rows[60], change1hPct: null }));
  assert.ok(L.pickCandidates(rows, 40).some(t => t.symbol === 'START'));
});

/* ── 3 结论列表/排序/文案/拥挤分 ── */
ok('结论只收有阶段，按阶段优先级排，称优先看不称最强', () => {
  const res = [
    { symbol: 'LAU', stage: '启动', score: 80 }, { symbol: 'STK', stage: '堆空', score: 100 },
    { symbol: 'SQZ', stage: '挤空', score: 90 }, { symbol: 'DNG', stage: '危险顶', score: 20 },
    { symbol: 'NONE', stage: null, score: 50 }];
  assert.deepStrictEqual(L.sortConclusion(res).map(r => r.symbol), ['DNG', 'SQZ', 'STK', 'LAU']);
  const txt = L.conclusionText(res);
  assert.ok(txt.includes('优先看 DNG') && !txt.includes('最强'), txt);
  const empty = L.conclusionText([{ symbol: 'X', stage: null, score: 50 }]);
  assert.ok(empty.includes('单项核心证据可触发') && !empty.includes('需≥2项'), empty);
});
ok('无阶段score=0（多空比<1.5的50分不进结论），拥挤观察给20分', () => {
  const r = L.classify({ ...large, lsRatio: 1.3, oiSeries: null });
  assert.strictEqual(r.stage, null);
  assert.strictEqual(r.score, 0);
  assert.strictEqual(r.stages['堆空'].score, 50);
  const c = L.classify({ ...large, fundingPct8h: 0.12 });
  assert.strictEqual(c.stage, '危险顶');
  assert.strictEqual(c.level, '拥挤观察');
  assert.strictEqual(c.score, 20);
});

/* ── 6 阈值文案 ── */
ok('极薄确认文案收紧非放宽；资金费文案写清三层阈值', () => {
  const micro = L.classify({ symbol: 'MAGMA', price: 1.2, change24hPct: 40, volume24hUsd: 3200000,
    oiUsd: 2100000, fundingPct8h: 0.02, now: NOW,
    candles1h: (() => { const a = flat(80, 1.2); a[a.length - 1].volume = 900000; return a; })(),
    candles15m: flat(60, 1.2) });
  const confirmTxt = micro.stages['启动'].items.find(x => x.name === '1h确认').text;
  assert.ok(confirmTxt.includes('收紧为25%') && !confirmTxt.includes('放宽'), confirmTxt);
  const thin = L.classify({ ...large, volume24hUsd: 20000000, fundingPct8h: 0.45 });
  assert.strictEqual(thin.stage, '危险顶');
  const fundTxt = thin.evidence.join(';');
  assert.ok(fundTxt.includes('薄层≥0.20%/≥0.40%') && fundTxt.includes('极薄≥0.30%/≥0.60%'), fundTxt);
});

/* ── 4/5 账本判定/哈希/提醒计划/清理 ── */
ok('账本：迟到>2h标错过判定不计胜率，2h内照常判定', () => {
  let list = L.appendLedger([], { at: NOW, symbol: 'AAA', stage: '启动', score: 80, price: 1, evidence: ['x'] }).list;
  const inGrace = L.judgeLedger(list, () => 1.1, NOW + 3 * 3600e3); /* h1 迟到正好2h */
  assert.strictEqual(inGrace.list[0].h1, 10);
  const late = L.judgeLedger(list, () => 1.5, NOW + 10 * 3600e3);
  assert.strictEqual(late.list[0].h1, null);
  assert.strictEqual(late.list[0].h1Missed, true);
  assert.strictEqual(late.list[0].h4Missed, true);
  assert.ok(!late.list[0].h24Missed);
  const sc = L.scorecard(late.list);
  assert.strictEqual(sc.h1.n, 0);
  assert.strictEqual(sc.h1.missed, 1);
  /* 已标错过后不再被现价补判 */
  const again = L.judgeLedger(late.list, () => 2, NOW + 30 * 3600e3);
  assert.strictEqual(again.list[0].h1, null);
  assert.strictEqual(again.list[0].h24Missed, true);
});
ok('账本：测试提醒不入账；哈希覆盖metrics/unknowns', () => {
  assert.strictEqual(L.appendLedger([], { at: NOW, symbol: 'MAGMA', stage: '启动', score: 80, price: 1, injected: true }).added, false);
  const list = L.appendLedger([], { at: NOW, symbol: 'AAA', stage: '启动', score: 80, price: 1,
    evidence: ['x'], unknowns: ['u1'], metrics: { oiCoinsPct: 25 } }).list;
  assert.ok(L.verifyChain(list).ok);
  assert.strictEqual(L.verifyChain(list.map(e => ({ ...e, metrics: { oiCoinsPct: 999 } }))).ok, false);
  assert.strictEqual(L.verifyChain(list.map(e => ({ ...e, unknowns: [] }))).ok, false);
});
ok('提醒计划：冷却压下不更新prevStage，冷却结束能补提醒', () => {
  const cfg = L.defaultConfig();
  const res = { symbol: 'AAA', stage: '启动' };
  const suppressed = L.planHandle(null, res, cfg, NOW - 60000, NOW);
  assert.strictEqual(suppressed.alert, false);
  assert.strictEqual(suppressed.nextPrevStage, null);
  const later = L.planHandle(suppressed.nextPrevStage, res, cfg, NOW - 60000, NOW + 121 * 60000);
  assert.strictEqual(later.alert, true);
  assert.strictEqual(later.nextPrevStage, '启动');
  const same = L.planHandle('启动', res, cfg, null, NOW);
  assert.strictEqual(same.alert, false);
  assert.strictEqual(same.nextPrevStage, '启动');
  const left = L.planHandle('启动', { symbol: 'AAA', stage: null }, cfg, null, NOW);
  assert.strictEqual(left.nextPrevStage, null);
  const off = L.planHandle(null, res, { ...cfg, enabled: false }, null, NOW);
  assert.strictEqual(off.alert, false);
  assert.strictEqual(off.nextPrevStage, null);
});
ok('pruneResults：清非候选与超30分钟未更新', () => {
  const results = { A: { symbol: 'A', at: NOW }, B: { symbol: 'B', at: NOW - 31 * 60000 },
    C: { symbol: 'C', at: NOW } };
  assert.deepStrictEqual(Object.keys(L.pruneResults(results, { candidates: ['A', 'B'], now: NOW })), ['A']);
  assert.deepStrictEqual(Object.keys(L.pruneResults(results, { now: NOW })).sort(), ['A', 'C']);
});

/* ── 7 orchestrator ── */
ok('融合：覆盖率分母按车道族最大权重，全齐100%', () => {
  const all = O.fuseEvidence([
    { ok: true, family: 'trend', vote: 1, weight: 3 },
    { ok: true, family: 'positioning', vote: 1, weight: 2.6 },
    { ok: true, family: 'sentiment', vote: 1, weight: 0.8 }]);
  assert.strictEqual(all.coverage, 100);
  assert.strictEqual(all.decision, '偏多');
  const missing = O.fuseEvidence([
    { ok: true, family: 'trend', vote: 1, weight: 3 },
    { ok: true, family: 'positioning', vote: 1, weight: 2.6 },
    { ok: false, family: 'sentiment', vote: null, weight: 0.8 }]);
  assert.strictEqual(missing.coverage, 88); /* 5.6/6.4 */
});
ok('融合：单族证据弃权；risk只算ok车道', () => {
  const single = O.fuseEvidence([
    { ok: true, family: 'trend', vote: 1, weight: 3 },
    { ok: true, family: 'trend', vote: 1, weight: 2.2 }]);
  assert.strictEqual(single.decision, '弃权');
  assert.ok(single.why.join(';').includes('单族'), single.why.join(';'));
  const badRisk = O.fuseEvidence([
    { ok: true, family: 'trend', vote: 1, weight: 3 },
    { ok: true, family: 'positioning', vote: 1, weight: 2.6 },
    { ok: false, risk: 99 }]);
  assert.strictEqual(badRisk.decision, '偏多');
  assert.strictEqual(badRisk.risk, null);
  const okRisk = O.fuseEvidence([
    { ok: true, family: 'trend', vote: 1, weight: 3 },
    { ok: true, family: 'positioning', vote: 1, weight: 2.6 },
    { ok: true, risk: 90 }]);
  assert.strictEqual(okRisk.decision, '弃权');
});

/* ── 8 smart parseSymbol ── */
ok('parseSymbol：长别名/英文全称/数字前缀/位置优先', () => {
  const p = S.parseSymbol;
  assert.strictEqual(p('比特币现金怎么样'), 'BCH');
  assert.strictEqual(p('以太坊经典'), 'ETC');
  assert.strictEqual(p('1000PEPE'), '1000PEPE');
  assert.strictEqual(p('bitcoin'), 'BTC');
  assert.strictEqual(p('Bitcoin Cash'), 'BCH');
  assert.strictEqual(p('ethereum classic'), 'ETC');
  assert.strictEqual(p('ETH和比特币哪个好'), 'ETH');
  assert.strictEqual(p('比特币和ETH'), 'BTC');
  assert.strictEqual(p('先看SOL再看BTC'), 'SOL');
  assert.strictEqual(p('1000SHIB和PEPE'), '1000SHIB');
  assert.strictEqual(p('BTCUSDT'), 'BTC');
});

/* ── 9 data 费率因子 ── */
ok('data费率因子扣11%基准：中性年化≈0分', () => {
  const f = D._test.fundingFactorScore;
  assert.ok(Math.abs(f(11)) < 1e-9, String(f(11)));
  assert.ok(Math.abs(f(71) - (-Math.tanh(1) * 100)) < 1e-9);
  assert.ok(f(-49) > 70);
  assert.strictEqual(f(null), null);
});

/* ── 10 v324 funding 口径 ── */
ok('v324：funding每小时小数×800，fundingRate 8h小数×100', () => {
  assert.strictEqual(V.normalizeMarketRow({ symbol: 'X', funding: 0.000125 }).fundingRatePct, 0.1);
  assert.strictEqual(V.normalizeMarketRow({ symbol: 'X', fundingRate: 0.001 }).fundingRatePct, 0.1);
  assert.strictEqual(V.normalizeMarketRow({ symbol: 'X', fundingRatePct: 0.05, funding: 0.001 }).fundingRatePct, 0.05);
});

(async () => {
  /* runParallel 异步项 */
  const r = await O.runParallel([
    { id: 'sync-bad', label: '同步抛错', timeoutMs: 1000, run: () => { throw new Error('boom'); } },
    { id: 'evil', label: '覆盖元数据', timeoutMs: 1000,
      run: async () => ({ ok: true, id: 'hacked', label: 'hacked', ms: 99999, summary: 'done' }) },
    { id: 'good', label: '正常', timeoutMs: 1000, run: async () => ({ ok: true, summary: 'ok' }) }]);
  assert.strictEqual(r.lanes.length, 3);
  assert.strictEqual(r.lanes[0].ok, false);
  assert.strictEqual(r.lanes[0].status, 'error');
  assert.strictEqual(r.lanes[1].id, 'evil');
  assert.strictEqual(r.lanes[1].label, '覆盖元数据');
  assert.ok(r.lanes[1].ms < 99999);
  assert.strictEqual(r.lanes[2].ok, true);
  n++; console.log('ok - runParallel同步抛错隔离+返回值不覆盖id/label/ms');
  console.log('\ntest-v359-launch: ' + n + ' 项全过');
})().catch(e => { console.error(e); process.exit(1); });
