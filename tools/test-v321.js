'use strict';
/* 链上雷达 v3.21 起：MEXC 现货 K线周期格式修复（3m 顶替已于 v3.27 取消）。
 * MEXC 只认 1m/5m/15m/30m/60m/4h/8h/1d/1W/1M；旧版直接传 interval=1h/3m
 * 返回 400 Invalid interval，默认 1h 下 MEXC 补位源永远失败。
 * 全部离线 mock fetch，不发真实网络请求。 */
const fs = require('fs'), path = require('path'), assert = require('assert');
const R = path.resolve(__dirname, '..'); const rd = f => fs.readFileSync(path.join(R, f), 'utf8');
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok -', name); };
async function aok(name, fn) { await fn(); n++; console.log('ok -', name); }

const html = rd('index.html'), manifest = rd('android/AndroidManifest.xml');
const pkg = JSON.parse(rd('desktop/package.json'));

ok('version 3.27 badge+manifest+exe', () => {
  assert.ok(html.includes('ver-badge">v3.30'));
  assert.ok(manifest.includes('versionCode=\"34\"') && manifest.includes('versionName="3.30"'));
  assert.strictEqual(pkg.version, '3.30.0');
});

/* mock fetch：记录 URL，返回一根 Binance 格式 K线 */
let fetchCalls = [];
global.fetch = function (url) {
  fetchCalls.push(String(url));
  const body = [[1700000000000, '100', '110', '90', '105', '12.5', 1700003600000, '1312.5', 42]];
  return Promise.resolve({ ok: true, status: 200,
    json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)) });
};
const DataAPI = require(path.join(R, 'js', 'data.js'));
const T = DataAPI._test;

ok('mexcInterval mapping', () => {
  assert.strictEqual(typeof T.mexcInterval, 'function');
  assert.strictEqual(T.mexcInterval('1h'), '60m');
  assert.strictEqual(T.mexcInterval('3m'), null); /* v3.27: no impersonation */
  assert.strictEqual(T.mexcInterval('1m'), '1m');
  assert.strictEqual(T.mexcInterval('5m'), '5m');
  assert.strictEqual(T.mexcInterval('15m'), '15m');
  assert.strictEqual(T.mexcInterval('30m'), '30m');
  assert.strictEqual(T.mexcInterval('4h'), '4h');
  assert.strictEqual(T.mexcInterval('8h'), '8h');
  assert.strictEqual(T.mexcInterval('1d'), '1d');
  assert.strictEqual(T.mexcInterval('1w'), '1W');
  assert.strictEqual(T.mexcInterval('1M'), '1M');
  /* MEXC 无等价周期：返回 null 跳过该源，不发注定 400 的请求 */
  assert.strictEqual(T.mexcInterval('2h'), null);
  assert.strictEqual(T.mexcInterval('12h'), null);
  assert.strictEqual(T.mexcInterval('3d'), null);
  assert.strictEqual(T.mexcInterval('bogus'), null);
});

function mexcAttempt(interval) {
  const attempts = T.klineSourceAttempts('BTC', interval, 100, Date.now(), null);
  const a = attempts.find(x => x.name === 'mexc-spot');
  assert.ok(a, 'mexc-spot attempt exists for ' + interval);
  return a;
}

(async () => {
  await aok('MEXC 1h URL uses interval=60m and parses rows', async () => {
    fetchCalls = [];
    const rows = await mexcAttempt('1h').fn();
    assert.strictEqual(fetchCalls.length, 1);
    assert.ok(fetchCalls[0].includes('api.mexc.com/api/v3/klines'), fetchCalls[0]);
    assert.ok(fetchCalls[0].includes('interval=60m'), fetchCalls[0]);
    assert.ok(!fetchCalls[0].includes('interval=1h'), fetchCalls[0]);
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].close, 105);
  });
  await aok('MEXC 3m skips without request (v3.27)', async () => {
    fetchCalls = [];
    const rows = await mexcAttempt('3m').fn();
    assert.deepStrictEqual(rows, []);
    assert.strictEqual(fetchCalls.length, 0);
  });
  await aok('MEXC unsupported 2h/12h/3d skips without request', async () => {
    for (const iv of ['2h', '12h', '3d']) {
      fetchCalls = [];
      const rows = await mexcAttempt(iv).fn();
      assert.deepStrictEqual(rows, []);
      assert.strictEqual(fetchCalls.length, 0, iv + ' must not fetch');
    }
  });
  console.log('test-v321', n, 'passed');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
