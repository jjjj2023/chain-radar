'use strict';
/* 链上雷达 v3.27：K线补位源无等价周期不再冒充。
 * Bybit 无 3d（旧 '3d'->'D' 日线冒充）、Gate/MEXC 无 3m（旧 '3m'->'5m' 冒充）
 * 一律返回 null 跳过该源；等价映射保持不变。全部离线 mock，不发真实请求。 */
const fs = require('fs'), path = require('path'), assert = require('assert');
const R = path.resolve(__dirname, '..'); const rd = f => fs.readFileSync(path.join(R, f), 'utf8');
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok -', name); };
async function aok(name, fn) { await fn(); n++; console.log('ok -', name); }

let fetchCalls = [];
global.fetch = function (url) {
  fetchCalls.push(String(url));
  return Promise.resolve({ ok: true, status: 200,
    json: () => Promise.resolve([]), text: () => Promise.resolve('[]') });
};
const T = require(path.join(R, 'js', 'data.js'))._test;

ok('three wrong-period mappings are null', () => {
  assert.strictEqual(T.bybitInterval('3d'), null);
  assert.strictEqual(T.gateInterval('3m'), null);
  assert.strictEqual(T.mexcInterval('3m'), null);
});

ok('equivalent mappings unchanged', () => {
  // OKX: all equivalent incl 3m/3d
  assert.strictEqual(T.okxBar('3m'), '3m'); assert.strictEqual(T.okxBar('3d'), '3D');
  assert.strictEqual(T.okxBar('1h'), '1H'); assert.strictEqual(T.okxBar('1M'), '1M');
  // Bybit equivalents
  assert.strictEqual(T.bybitInterval('3m'), '3'); assert.strictEqual(T.bybitInterval('1d'), 'D');
  assert.strictEqual(T.bybitInterval('1w'), 'W'); assert.strictEqual(T.bybitInterval('1M'), 'M');
  assert.strictEqual(T.bybitInterval('12h'), '720');
  // Gate equivalents + unsupported stay null
  assert.strictEqual(T.gateInterval('5m'), '5m'); assert.strictEqual(T.gateInterval('1d'), '1d');
  for (const iv of ['2h', '8h', '12h', '3d', '1w', '1M', 'bogus'])
    assert.strictEqual(T.gateInterval(iv), null, 'gate ' + iv);
  // MEXC equivalents + unsupported stay null
  assert.strictEqual(T.mexcInterval('1h'), '60m'); assert.strictEqual(T.mexcInterval('1w'), '1W');
  assert.strictEqual(T.mexcInterval('5m'), '5m'); assert.strictEqual(T.mexcInterval('8h'), '8h');
  for (const iv of ['2h', '12h', '3d', 'bogus'])
    assert.strictEqual(T.mexcInterval(iv), null, 'mexc ' + iv);
});

ok('no wrong-period mapping left in data.js source', () => {
  const src = rd('js/data.js');
  assert.ok(!/'3d':\s*'D'/.test(src), 'bybit 3d->D gone');
  assert.ok(!/'3m':\s*'5m'/.test(src), 'gate/mexc 3m->5m gone');
});

ok('version 3.27 consistent', () => {
  const html = rd('index.html'), app = rd('js/app.js');
  assert.ok(html.includes('ver-badge">v3.32'));
  assert.ok(rd('js/analysis.js').includes("VERSION = '3.32'"));
  assert.ok(app.includes("version: '3.32'"));
  assert.ok(app.includes('-v3.32.md'), 'export filenames v3.27');
  const manifest = rd('android/AndroidManifest.xml');
  assert.ok(manifest.includes('versionCode=\"36\"') && manifest.includes('versionName="3.32"'));
  assert.ok(rd('android/build.sh').includes('--version-code 36 --version-name 3.32'));
  assert.strictEqual(JSON.parse(rd('desktop/package.json')).version, '3.32.0');
  assert.ok(rd('使用说明.md').includes('## v3.27 升级重点'));
});

ok('no user-visible stale v3.14 in index/app (comments excluded)', () => {
  for (const f of ['index.html', 'js/app.js']) {
    const bad = rd(f).split('\n').filter(ln => ln.includes('v3.14') &&
      !ln.trim().startsWith('/*') && !ln.trim().startsWith('*') &&
      !/\/\*[^*]*v3\.14[^*]*\*\//.test(ln));
    assert.deepStrictEqual(bad, [], f + ' stale v3.14: ' + bad.join(' | '));
  }
  assert.ok(rd('index.html').includes('agent-foot">v3.32'));
});

function attempt(name, interval) {
  const a = T.klineSourceAttempts('BTC', interval, 100, Date.now(), null)
    .find(x => x.name === name);
  assert.ok(a, name + ' attempt exists');
  return a;
}

(async () => {
  await aok('Bybit 3d attempts skip without request', async () => {
    for (const name of ['bybit-linear', 'bybit-spot']) {
      fetchCalls = [];
      assert.deepStrictEqual(await attempt(name, '3d').fn(), []);
      assert.strictEqual(fetchCalls.length, 0, name + ' must not fetch 3d');
    }
  });
  await aok('Gate/MEXC 3m attempts skip without request', async () => {
    for (const name of ['gate-spot', 'mexc-spot']) {
      fetchCalls = [];
      assert.deepStrictEqual(await attempt(name, '3m').fn(), []);
      assert.strictEqual(fetchCalls.length, 0, name + ' must not fetch 3m');
    }
  });
  console.log('test-v322', n, 'passed');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
