/* v3.49 日志储存满修复测试：灌满模拟 → 轮转/写满自愈/重要数据不丢/账本检查点 */
const assert = require('assert'), fs = require('fs'), path = require('path');
const G = require('../js/storage-guard.js');
const DC = require('../js/decision-core.js');
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok -', name); };

function fakeStorage(quotaChars) {
  const map = {};
  const total = () => Object.keys(map).reduce((s, k) => s + k.length + map[k].length, 0);
  return {
    _map: map,
    get length() { return Object.keys(map).length; },
    key(i) { return Object.keys(map)[i] || null; },
    getItem(k) { return k in map ? map[k] : null; },
    setItem(k, v) {
      v = String(v);
      const next = total() - (k in map ? k.length + map[k].length : 0) + k.length + v.length;
      if (quotaChars && next > quotaChars) {
        const e = new Error('quota'); e.name = 'QuotaExceededError'; e.code = 22; throw e;
      }
      map[k] = v;
    },
    removeItem(k) { delete map[k]; },
    _total: total
  };
}
const big = (rows, size) => JSON.stringify(Array.from({ length: rows }, (_, i) =>
  ({ i, t: 1700000000000 + i, msg: 'x'.repeat(size) })));

/* 1) 灌满旧版量级数据，启动瘦身后大幅下降，重要数据原样 */
ok('启动瘦身截断旧日志/缓存且重要数据不丢', () => {
  const st = fakeStorage(0);
  st.setItem('chainradar.ui.v2', JSON.stringify({ settings: { theme: 'dark' }, layout: 4 }));
  st.setItem('chainradar.watchlist.v2', JSON.stringify(['BTC', 'ETH']));
  st.setItem('chainradar.copytrade.cred.v2', JSON.stringify({ enc: 'keep-me' }));
  st.setItem('chainradar.tickerCache.v1', JSON.stringify({ at: 1, rows: JSON.parse(big(1200, 200)) }));
  const idx = [];
  for (let i = 0; i < 40; i++) {
    const k = 'BTC|1h|' + i; idx.push(k);
    st.setItem('chainradar.klineCache.v1.' + k,
      JSON.stringify({ at: i, rows: JSON.parse(big(500, 60)) }));
  }
  st.setItem('chainradar.klineCache.idx', JSON.stringify(idx));
  st.setItem('chainradar.copytrade.v2', JSON.stringify({
    paper: { history: JSON.parse(big(10000, 120)), equityCurve: JSON.parse(big(5000, 20)), positions: [{ coin: 'BTC' }] },
    auto: { history: JSON.parse(big(10000, 120)) }, manual: { history: [] }
  }));
  st.setItem('chainradar.bugs.v1', JSON.stringify(Array.from({ length: 200 }, (_, i) =>
    ({ message: 'err' + i, stack: 's'.repeat(1200), count: 9 }))));
  st.setItem('chainradar.bugs.v1.archive', st.getItem('chainradar.bugs.v1'));
  const cons = {}; for (let i = 0; i < 80; i++) cons['C' + i] = { updatedAt: i, score: 1, blob: 'y'.repeat(2000) };
  st.setItem('chainradar.consensusCache.v1', JSON.stringify(cons));
  const before = G.usage(st).total;
  const freed = G.slim(st, 'auto'); /* v3.52 默认无限制，本项测自动清理口径 */
  const after = G.usage(st).total;
  console.log('  灌满模拟占用 ' + G.fmtBytes(before) + ' → 瘦身后 ' + G.fmtBytes(after) +
    '（释放 ' + G.fmtBytes(freed) + '）');
  assert.ok(before > 8 * 1048576, '模拟应超过8MB: ' + before);
  assert.ok(after < before * 0.35, '瘦身后应降到35%以下: ' + after);
  assert.strictEqual(JSON.parse(st.getItem('chainradar.ui.v2')).layout, 4);
  assert.deepStrictEqual(JSON.parse(st.getItem('chainradar.watchlist.v2')), ['BTC', 'ETH']);
  assert.strictEqual(JSON.parse(st.getItem('chainradar.copytrade.cred.v2')).enc, 'keep-me');
  assert.strictEqual(JSON.parse(st.getItem('chainradar.copytrade.v2')).paper.positions[0].coin, 'BTC');
  assert.strictEqual(JSON.parse(st.getItem('chainradar.copytrade.v2')).paper.history.length, 800);
  assert.strictEqual(JSON.parse(st.getItem('chainradar.klineCache.idx')).length, 12);
  assert.ok(JSON.parse(st.getItem('chainradar.bugs.v1')).length <= 120);
  assert.ok(Object.keys(JSON.parse(st.getItem('chainradar.consensusCache.v1'))).length <= 20);
});

/* 2) 写满自愈：配额满时写设置，自动清缓存后成功，设置/自选不丢 */
ok('写满自愈：清最旧缓存后设置写入成功', () => {
  const st = fakeStorage(290000);
  st.setItem('chainradar.watchlist.v2', JSON.stringify(['BTC']));
  st.setItem('chainradar.klineCache.v1.BTC|1h', big(500, 280));
  st.setItem('chainradar.tickerCache.v1', big(400, 280));
  assert.throws(() => st.setItem('chainradar.ui.v2', big(50, 200)), /quota/);
  const okWrite = G.safeSet(st, 'chainradar.ui.v2', JSON.stringify({ layout: 2, pad: 'z'.repeat(5000) }));
  assert.strictEqual(okWrite, true);
  assert.strictEqual(JSON.parse(st.getItem('chainradar.ui.v2')).layout, 2);
  assert.deepStrictEqual(JSON.parse(st.getItem('chainradar.watchlist.v2')), ['BTC']);
});

/* 3) 日志键写不进也不崩：返回 false 不抛 */
ok('日志写满吞掉不崩', () => {
  const st = fakeStorage(2000);
  st.setItem('chainradar.ui.v2', 'x'.repeat(1500));
  const r = G.safeSet(st, 'chainradar.copytrade.log.v2', big(100, 200));
  assert.strictEqual(r, false);
  assert.ok(st.getItem('chainradar.ui.v2'));
});

/* 4) 一键清理：缓存全删、日志截断、账本与设置不动，报告释放量 */
ok('一键清理保留设置与账本', () => {
  const st = fakeStorage(0);
  st.setItem('chainradar.ui.v2', '{"layout":4}');
  st.setItem('chainradar.smartAnnotLog.v328', big(100, 100));
  st.setItem('chainradar.klineCache.v1.BTC|1h', big(500, 100));
  st.setItem('chainradar.bugs.v1', big(200, 200));
  const freed = G.cleanup(st, 0, { aggressive: true });
  assert.ok(freed > 0);
  assert.strictEqual(st.getItem('chainradar.klineCache.v1.BTC|1h'), null);
  assert.strictEqual(st.getItem('chainradar.ui.v2'), '{"layout":4}');
  assert.ok(st.getItem('chainradar.smartAnnotLog.v328'));
});

/* 5) 账本检查点轮转：截断后验链通过、续写 seq 连续 */
ok('账本轮转检查点验链通过', () => {
  const ledger = DC.createLedger();
  for (let i = 0; i < 1600; i++) ledger.append('ANNOTATION', { key: 'k' + i, coin: 'BTC' }, 1700000000000 + i);
  const dropped = ledger.rotate(1000);
  assert.ok(dropped > 500);
  assert.ok(ledger.length() <= 1001);
  const v = ledger.verify();
  assert.strictEqual(v.ok, true, JSON.stringify(v));
  const e = ledger.append('VERDICT', { key: 'k1599' }, 1700000009999);
  assert.strictEqual(ledger.verify().ok, true);
  assert.strictEqual(e.seq, 1601);
  const reloaded = DC.ledgerFromJSON(ledger.toJSON());
  assert.strictEqual(reloaded.verify().ok, true);
  /* 篡改仍能查出 */
  const tampered = JSON.parse(ledger.toJSON());
  tampered[5].payload.coin = 'ETH';
  assert.strictEqual(DC.verifyLedger(tampered).ok, false);
});

/* 6) 源头上限已下调（防内存再涨回去） */
ok('各模块源头上限已下调', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.ok(!/history\.length > 10000/.test(read('js/autocopy.js')));
  assert.ok(!/history\.length > 5000/.test(read('js/ordertools.js')));
  assert.ok(/MAX_GROUPS = 120/.test(read('js/analysis.js')));
  assert.ok(/idx\.length > 12/.test(read('js/data.js')));
  assert.ok(read('index.html').indexOf('js/storage-guard.js') <
    read('index.html').indexOf('js/analysis.js'), '守卫必须最先加载');
  assert.ok(/日志占用/.test(read('js/app.js')) && /删除旧日志/.test(read('js/app.js')) && /清空日志/.test(read('js/app.js')));
});

console.log('test-v349: ' + n + ' passed');
