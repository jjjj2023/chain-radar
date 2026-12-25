'use strict';
const fs = require('fs'), path = require('path');
const A = require('../js/analysis.js'), D = require('../js/data.js');
let pass = 0, fail = 0;
const ok = (n, c) => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + n); };
ok('version 3.6', A.version === '3.10');

// 请求闸门：TTL / 去重 / 缓存 / 400 黑名单 / 429 退避暂停
const T = D._test;
ok('gate ttl klines>0 depth short', T.gateTtl('https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT', {}) >= 10000 &&
  T.gateTtl('https://data-api.binance.vision/api/v3/depth?symbol=BTCUSDT', {}) <= 5000);
ok('gate ttl HL meta', T.gateTtl('https://api.hyperliquid.xyz/info',
  { method: 'POST', body: JSON.stringify({ type: 'metaAndAssetCtxs' }) }) === 15000);
const now = 1700000000000;
const k400 = T.gateKey('https://data-api.binance.vision/api/v3/klines?symbol=SXPUSDT', {});
T.gateOnError(k400, 'https://data-api.binance.vision/api/v3/klines?symbol=SXPUSDT', 400, null, now);
ok('400 blacklist blocks repeat', T.gateCheck(k400, 'https://data-api.binance.vision/api/v3/klines?symbol=SXPUSDT', now + 1000).blocked === 'blacklist');
ok('400 blacklist expires 60m', !T.gateCheck(k400, 'https://data-api.binance.vision/api/v3/klines?symbol=SXPUSDT', now + 61 * 60000).blocked);
const k429 = T.gateKey('https://api.hyperliquid.xyz/info', { method: 'POST', body: '{"type":"metaAndAssetCtxs"}' });
const r1 = T.gateOnError(k429, 'https://api.hyperliquid.xyz/info', 429, null, now);
ok('429 pause >=15s', r1.pausedMs >= 15000 && r1.strikes === 1);
ok('429 paused host blocked', T.gateCheck(k429, 'https://api.hyperliquid.xyz/info', now + 1000).blocked === 'paused');
const r2 = T.gateOnError(k429, 'https://api.hyperliquid.xyz/info', 429, 120, now + 20000);
ok('429 Retry-After respected', r2.pausedMs === 120000);
const k418 = T.gateKey('https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT', {});
ok('418 also pauses', T.gateOnError(k418, 'https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT', 418, null, now).pausedMs >= 15000);
const kCache = T.gateKey('https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=BTC_USDT', {});
T.gateOnSuccess(kCache, 'https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=BTC_USDT', [{ t: 1 }], 12000, now);
ok('cache hit within ttl', !!T.gateCheck(kCache, 'https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=BTC_USDT', now + 5000).cached);
ok('cache expires', !T.gateCheck(kCache, 'https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=BTC_USDT', now + 20000).cached);

// fetchJson 去重+黑名单不发网络（mock fetch 计数）
(async () => {
  let calls = 0;
  global.fetch = async (url) => {
    calls++;
    if (String(url).includes('BAD')) return { ok: false, status: 400, headers: { get: () => null }, text: async () => 'bad symbol' };
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: 1 }) };
  };
  const u = 'https://example-gate.test/api/v3/depth?symbol=BTCUSDT';
  const [a, b] = await Promise.all([T.fetchJson(u, {}, 5000, 'test'), T.fetchJson(u, {}, 5000, 'test')]);
  ok('inflight dedupe single fetch', calls === 1 && a.ok === 1 && b.ok === 1);
  await T.fetchJson(u, {}, 5000, 'test');
  ok('cache no refetch', calls === 1);
  const bad = 'https://example-gate.test/api/v3/klines?symbol=BADUSDT';
  await T.fetchJson(bad, {}, 5000, 'test').catch(() => {});
  const afterBad = calls;
  const err = await T.fetchJson(bad, {}, 5000, 'test').catch(e => e);
  ok('400 repeat blocked no network', calls === afterBad && err.code === 'BLACKLISTED');

  // Bug 总结：健康时间窗 + 限流合并
  const mem = () => { const m = {}; return { getItem: k => k in m ? m[k] : null, setItem: (k, v) => { m[k] = String(v); }, removeItem: k => { delete m[k]; } }; };
  const st = A.createBugStore(mem());
  const t0 = Date.now();
  st.record({ kind: 'js-error', message: "Cannot set properties of null (setting 'onclick')", at: t0 - 12 * 3600e3 });
  ok('old severe not critical after 6h', st.health(t0).level === 'warn');
  ok('old severe ok after 24h', st.health(t0 + 13 * 3600e3).level === 'ok');
  st.record({ kind: 'js-error', message: 'fresh boom', at: t0 });
  ok('fresh severe critical', st.health(t0).level === 'critical');
  const st2 = A.createBugStore(mem());
  for (let i = 0; i < 5; i++)
    st2.record({ kind: 'api', message: '接口失败 HTTP 429：https://api.hyperliquid.xyz/info', at: t0 + i });
  st2.record({ kind: 'api', message: '接口失败 HTTP 400：https://data-api.binance.vision/api/v3/klines', at: t0 });
  st2.record({ kind: 'api', message: '接口失败 HTTP 400：https://data-api.binance.vision/api/v3/depth', at: t0 });
  const sum = st2.summarize(t0 + 1000);
  ok('network merged by host+class', sum.groups.length === 2 && sum.rawGroups.length === 3);
  ok('merged count sum', sum.groups.some(g => g.count === 5) && sum.groups.some(g => g.count === 2 && g.mergedKinds === 2));
  ok('conclusion current version count', /本版未修复/.test(sum.conclusion));

  // sortByDirection 预计算正确性（长任务优化不改结果）
  const rows = [{ symbol: 'A', price: 100, change: 5, volume: 1e9 }, { symbol: 'B', price: 100, change: -5, volume: 1e9 }, { symbol: 'C', price: 100, change: 1, volume: 1e8 }];
  ok('sort long first', A.sortByDirection(rows, 'long')[0].symbol === 'A');
  ok('sort short first', A.sortByDirection(rows, 'short')[0].symbol === 'B');

  // 静态断言：空守卫 / 降频 / 版本
  const app = fs.readFileSync(path.join(__dirname, '../js/app.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  const unguarded = app.split('\n').filter(l => /\$\('[\w-]+'\)\.onclick/.test(l) && !/if \(\$\('/.test(l));
  ok('no unguarded onclick bindings', unguarded.length === 0);
  ok('onEl guard helper + renderMine guarded', app.includes('function onEl') && app.includes("onEl('mineGoBug'"));
  ok('polling slowed', app.includes('Math.max(20, settings.refreshSec') && app.includes('Math.max(60, settings.agentIntervalSec'));
  ok('version shown 3.6', app.includes('ChainRadar v3.10') && html.includes('ChainRadar v3.10'));
  const smart = fs.readFileSync(path.join(__dirname, '../js/smart.js'), 'utf8');
  ok('smart gate dedupe+pause', smart.includes('_piInflight') && smart.includes('_piPauseUntil'));
  // 聪明钱纯黑修复 + 缓存降级静态断言
  const css2=fs.readFileSync(path.join(__dirname,'..','css/style.css'),'utf8');
  const html2=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  const app2=fs.readFileSync(path.join(__dirname,'..','js/app.js'),'utf8');
  const smart2=fs.readFileSync(path.join(__dirname,'..','js/smart.js'),'utf8');
  ok('聪明钱父容器 display:contents 不再纯黑', /data-mtab="smart"\] #mainGrid\{display:contents/.test(css2));
  ok('降级横幅容器存在', html2.includes('smartStaleBanner'));
  ok('排行榜本地缓存+重试按钮', app2.includes('chainradar.leadersCache.v1')&&app2.includes('btnSmartRetry'));
  ok('共识本地缓存', app2.includes('chainradar.consensusCache.v1'));
  ok('共识失败返回过期缓存', smart2.includes('_consCache')&&smart2.includes('stale = true'));
  ok('失败不再清空排行榜', !app2.includes('state.leaders = []'));
  console.log(`\nv3.5: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
