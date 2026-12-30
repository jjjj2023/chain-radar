/* v3.52 日志无限制档位 + 手动删除 + 配额安全阀 + 分片/长运行性能测试 */
const assert = require('assert'), fs = require('fs'), path = require('path');
const G = require('../js/storage-guard.js');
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

ok('默认无限制：无设置时 getMode=unlimited，capFor=Infinity', () => {
  const st = fakeStorage(0);
  assert.strictEqual(G.getMode(st), 'unlimited');
  assert.strictEqual(G.capFor(800, 'unlimited'), Infinity);
  assert.strictEqual(G.capFor(800, 'large'), 3200);
  assert.strictEqual(G.capFor(800, 'auto'), 800);
  G.setMode(st, 'large'); assert.strictEqual(G.getMode(st), 'large');
  G.setMode(st, 'bad'); assert.strictEqual(G.getMode(st), 'unlimited');
});

ok('无限制档启动瘦身不截日志/历史，只轮转缓存', () => {
  const st = fakeStorage(0);
  st.setItem('chainradar.bugs.v1', big(500, 200));
  st.setItem('chainradar.copytrade.v2', JSON.stringify({
    paper: { history: JSON.parse(big(3000, 100)), positions: [{ coin: 'BTC' }] } }));
  st.setItem('chainradar.tickerCache.v1', JSON.stringify({ at: 1, rows: JSON.parse(big(1200, 100)) }));
  G.slim(st); /* 默认无限制 */
  assert.strictEqual(JSON.parse(st.getItem('chainradar.bugs.v1')).length, 500);
  assert.strictEqual(JSON.parse(st.getItem('chainradar.copytrade.v2')).paper.history.length, 3000);
  assert.strictEqual(JSON.parse(st.getItem('chainradar.tickerCache.v1')).rows.length, 400);
});

ok('大容量档上限×4，自动清理档原口径', () => {
  const st = fakeStorage(0);
  st.setItem('chainradar.copytrade.log.v2', big(2000, 50));
  G.slim(st, 'large');
  assert.strictEqual(JSON.parse(st.getItem('chainradar.copytrade.log.v2')).length, 1200);
  const st2 = fakeStorage(0);
  st2.setItem('chainradar.copytrade.log.v2', big(2000, 50));
  G.slim(st2, 'auto');
  assert.strictEqual(JSON.parse(st2.getItem('chainradar.copytrade.log.v2')).length, 300);
});

ok('手动删旧日志只留最近20%，保护设置/自选/持仓/账本', () => {
  const st = fakeStorage(0);
  st.setItem('chainradar.ui.v2', '{"layout":4}');
  st.setItem('chainradar.watchlist.v2', '["BTC","ETH"]');
  st.setItem('chainradar.smartAnnotLog.v328', big(100, 50));
  st.setItem('chainradar.copytrade.v2', JSON.stringify({
    paper: { history: JSON.parse(big(900, 50)), positions: [{ coin: 'ETH' }] } }));
  st.setItem('chainradar.signalHistory.v2', big(1000, 80));
  st.setItem('chainradar.bugs.v1', JSON.stringify(Array.from({ length: 100 }, (_, i) =>
    ({ message: 'e' + i, count: 3, lastAt: 2000 - i }))));
  const stats = G.logStats(st);
  assert.strictEqual(stats.count, 1000 + 300);
  assert.ok(stats.bytes > 0);
  const r = G.deleteOldLogs(st, 0.2);
  assert.ok(r.freed > 0 && r.removed > 0);
  const sig = JSON.parse(st.getItem('chainradar.signalHistory.v2'));
  assert.strictEqual(sig.length, 200);
  assert.strictEqual(sig[sig.length - 1].i, 999); /* 留最近 */
  const bugs = JSON.parse(st.getItem('chainradar.bugs.v1'));
  assert.strictEqual(bugs.length, 20);
  assert.strictEqual(bugs[0].message, 'e0'); /* Bug 新在前留头部 */
  assert.strictEqual(st.getItem('chainradar.ui.v2'), '{"layout":4}');
  assert.strictEqual(st.getItem('chainradar.watchlist.v2'), '["BTC","ETH"]');
  assert.ok(st.getItem('chainradar.smartAnnotLog.v328'));
  assert.strictEqual(JSON.parse(st.getItem('chainradar.copytrade.v2')).paper.positions[0].coin, 'ETH');
  assert.strictEqual(JSON.parse(st.getItem('chainradar.copytrade.v2')).paper.history.length, 900);
});

ok('清空日志整删含分片，其余不动', () => {
  const st = fakeStorage(0);
  st.setItem('chainradar.watchlist.v2', '["BTC"]');
  G.writeValue(st, 'chainradar.signalHistory.v2', big(3000, 150)); /* >256KB 分片 */
  assert.ok(Object.keys(st._map).some(k => /__shard/.test(k)), '应已分片');
  const r = G.clearLogs(st);
  assert.ok(r.freed > 0);
  assert.strictEqual(st.getItem('chainradar.signalHistory.v2'), null);
  assert.ok(!Object.keys(st._map).some(k => /__shard/.test(k)), '分片应清干净');
  assert.strictEqual(st.getItem('chainradar.watchlist.v2'), '["BTC"]');
  assert.strictEqual(G.logStats(st).count, 0);
});

ok('分片写读透明重组 + 紧凑不去重(v3.53) + 索引清单', () => {
  const st = fakeStorage(0);
  const rows = Array.from({ length: 4000 }, (_, i) => ({ i, msg: 'y'.repeat(120) }));
  rows.push(rows[0]); rows.push(rows[0]); /* v3.53 重复条目保留，不静默删日志 */
  const value = JSON.stringify(rows);
  assert.ok(value.length > 262144);
  const sharded = G.writeValue(st, 'chainradar.copytrade.log.v2', value);
  assert.strictEqual(sharded, true);
  const manifest = JSON.parse(st.getItem('chainradar.copytrade.log.v2'));
  assert.ok(manifest.__crShards >= 2 && manifest.len > 0);
  const back = JSON.parse(G.readValue(st, 'chainradar.copytrade.log.v2'));
  assert.strictEqual(back.length, 4002);
  assert.strictEqual(back[3999].i, 3999);
  /* 小值不分片 */
  G.writeValue(st, 'chainradar.copytrade.log.v2', '[]');
  assert.strictEqual(st.getItem('chainradar.copytrade.log.v2'), '[]');
  assert.ok(!Object.keys(st._map).some(k => /__shard/.test(k)));
});

ok('配额安全阀：无限制档真写满才降级，设置写入成功且有中文提示', () => {
  const st = fakeStorage(290000);
  G.setMode(st, 'unlimited');
  st.setItem('chainradar.watchlist.v2', '["BTC"]');
  st.setItem('chainradar.klineCache.v1.BTC|1h', big(500, 280));
  st.setItem('chainradar.signalHistory.v2', big(400, 280));
  const okWrite = G.safeSet(st, 'chainradar.ui.v2', JSON.stringify({ layout: 2, pad: 'z'.repeat(20000) }));
  assert.strictEqual(okWrite, true);
  assert.strictEqual(JSON.parse(st.getItem('chainradar.ui.v2')).layout, 2);
  assert.strictEqual(st.getItem('chainradar.watchlist.v2'), '["BTC"]');
  assert.ok(G.lastDegrade && /存储已满/.test(G.lastDegrade.text), '应有降级中文提示');
});

ok('长运行性能：2万条日志分片写读+统计+删旧不卡', () => {
  const st = fakeStorage(0);
  const t0 = Date.now();
  G.writeValue(st, 'chainradar.signalHistory.v2', big(20000, 100));
  const stats = G.logStats(st);
  assert.strictEqual(stats.count, 20000);
  const back = G.readValue(st, 'chainradar.signalHistory.v2');
  assert.strictEqual(JSON.parse(back).length, 20000);
  const r = G.deleteOldLogs(st, 0.2);
  assert.strictEqual(r.after.count, 4000);
  const ms = Date.now() - t0;
  console.log('  2万条日志写读统计删旧耗时 ' + ms + 'ms，占用 ' + G.fmtBytes(stats.bytes));
  assert.ok(ms < 5000, '耗时过高: ' + ms);
});

ok('界面接线：档位按钮/删旧/清空/二次确认/条数占用', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'js/app.js'), 'utf8');
  assert.ok(/data-logmode/.test(app) && /无限制/.test(app) && /大容量/.test(app) && /自动清理/.test(app));
  assert.ok(/mineDeleteOldLogs/.test(app) && /mineClearLogs/.test(app));
  assert.ok(/confirm\('删除旧日志/.test(app) && /confirm\('清空全部日志/.test(app));
  assert.ok(/logStats/.test(app) && /条 ·/.test(app));
  assert.ok(/onStorageDegrade/.test(app));
});

console.log('test-v351: ' + n + ' passed');
