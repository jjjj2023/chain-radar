/* v3.54 本地模型中心 + 下载地址优化测试 */
const assert = require('assert');
const M = require('../js/v332.js');
const D = require('../desktop/model-dl.js');
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok -', name); };
const okA = async (name, fn) => { await fn(); n++; console.log('ok -', name); };
const byId = id => M.CATALOG.find(m => m.id === id);
const HW = {
  '1080Ti+16GB': { gpu: 'NVIDIA GeForce GTX 1080 Ti', vramGB: 11, ramGB: 16, cores: 8, isDesktop: true },
  '1080Ti+32GB': { gpu: 'NVIDIA GeForce GTX 1080 Ti', vramGB: 11, ramGB: 32, cores: 8, isDesktop: true },
  '1080Ti+64GB': { gpu: 'NVIDIA GeForce GTX 1080 Ti', vramGB: 11, ramGB: 64, cores: 8, isDesktop: true },
  '无独显': { gpu: 'Intel UHD Graphics', vramGB: 0, ramGB: 16, cores: 8, isDesktop: true },
  'AMD': { gpu: 'AMD Radeon RX 6700', vramGB: 12, ramGB: 32, cores: 8, isDesktop: true },
  '24GB': { gpu: 'NVIDIA GeForce RTX 4090', vramGB: 24, ramGB: 64, cores: 16, isDesktop: true },
};

ok('1080Ti画像 Pascal sm_61 禁CUDA13', () => {
  const p = M.profileGpu('NVIDIA GeForce GTX 1080 Ti');
  assert.strictEqual(p.arch, 'Pascal'); assert.strictEqual(p.cc, 'sm_61');
  assert.ok(p.backend.includes('CUDA 13'));
});
ok('目录齐全：主判/Kronos四档/Chronos/TimesFM排除/CryptoBERT/Qwen档', () => {
  ['lightgbm', 'xgboost', 'catboost', 'kronos-mini', 'kronos-small', 'kronos-base',
   'kronos-large', 'chronos-bolt-small', 'chronos-2', 'timesfm-25', 'cryptobert',
   'qwen35-4b-low', 'qwen35-9b-low', 'qwen4-iq2xxs-low', 'qwen4-iq3xxs-low',
   'qwen4-q3kxl', 'qwen4-iq4xs', 'qwen4-q4kxl-low'].forEach(id => assert.ok(byId(id), id));
  assert.ok(byId('kronos-large').excluded.includes('未开源'));
  assert.ok(byId('timesfm-25').excluded.includes('非商用'));
});
ok('五种硬件推荐组合', () => {
  assert.strictEqual(M.recommendCombo(HW['1080Ti+16GB'], true).deep, 'qwen4-iq2xxs-low');
  assert.strictEqual(M.recommendCombo(HW['1080Ti+32GB'], true).deep, 'qwen4-iq3xxs-low');
  assert.strictEqual(M.recommendCombo(HW['1080Ti+64GB'], true).deep, 'qwen4-q4kxl-low');
  assert.strictEqual(M.recommendCombo(HW['1080Ti+32GB'], true).explain, 'qwen35-9b-low');
  assert.strictEqual(M.recommendCombo(HW['无独显'], true).explain, null);
  assert.strictEqual(M.recommendCombo(HW['无独显'], true).deep, null);
  assert.ok(M.recommendCombo(HW['AMD'], true).picks.includes('kronos-base'));
  assert.strictEqual(M.recommendCombo(HW['24GB'], true).deep, 'qwen4-q4kxl-low');
});
ok('内存档结论：16GB不推荐32GB档Qwen4', () => {
  assert.strictEqual(M.verdictFor(byId('qwen4-iq3xxs-low'), HW['1080Ti+16GB']).level, '不推荐');
  assert.strictEqual(M.verdictFor(byId('qwen4-iq3xxs-low'), HW['1080Ti+32GB']).level, '推荐');
  assert.strictEqual(M.verdictFor(byId('timesfm-25'), HW['24GB']).level, '排除');
});
ok('无审核优先开关排序+推荐', () => {
  const cfg = HW['1080Ti+32GB'];
  const on = M.sortCatalog(M.CATALOG, cfg, true).map(m => m.id);
  const off = M.sortCatalog(M.CATALOG, cfg, false).map(m => m.id);
  assert.ok(on.indexOf('qwen35-9b-low') < on.indexOf('qwen35-9b'), '开：低限制在官方前');
  assert.ok(off.indexOf('qwen35-9b') < off.indexOf('qwen35-9b-low'), '关：官方在前');
  assert.strictEqual(M.recommendCombo(cfg, false).explain, 'qwen35-9b');
  assert.strictEqual(M.recommendCombo(cfg, false).deep, 'qwen4-iq3xxs');
});
ok('低限制卡标注限制/基座/发布者/许可/官方备选', () => {
  const m = byId('qwen35-9b-low');
  assert.strictEqual(m.restriction, '无审核'); assert.ok(m.base && m.publisher && m.license);
  assert.strictEqual(m.fallbackId, 'qwen35-9b');
  assert.ok(m.role.includes('质量可能'));
});
ok('下载白名单过滤', () => {
  assert.ok(D.hostAllowed('https://huggingface.co/Qwen/x.gguf'));
  assert.ok(D.hostAllowed('https://hf-mirror.com/Qwen/x.gguf'));
  assert.ok(!D.hostAllowed('https://evil.example.com/x.gguf'));
  assert.ok(!D.hostAllowed('http://huggingface.co/x.gguf'));
});
ok('记住最快优先+7天复测', () => {
  const urls = ['https://huggingface.co/a', 'https://hf-mirror.com/a'];
  const now = Date.now();
  assert.strictEqual(D.orderCandidates(urls, { host: 'hf-mirror.com', at: now }, now)[0],
    'https://hf-mirror.com/a');
  assert.ok(D.needsRetest({ host: 'hf-mirror.com', at: now - 8 * 86400e3 }, now));
  assert.ok(!D.needsRetest({ host: 'hf-mirror.com', at: now }, now));
});
ok('测速排序吞吐优先', () => {
  const r = D.rankProbes([
    { url: 'https://huggingface.co/a', ok: true, ms: 100, bytesPerSec: 100000 },
    { url: 'https://hf-mirror.com/a', ok: true, ms: 300, bytesPerSec: 5000000 },
    { url: 'https://modelscope.cn/a', ok: false, ms: 10, bytesPerSec: 0 }], null);
  assert.strictEqual(r[0].url, 'https://hf-mirror.com/a');
  assert.strictEqual(r[2].ok, false);
});
ok('慢速替换判定', () => {
  assert.ok(D.shouldSwitchSlow({ hasFallback: true, gotBytes: 10 * 1048576, recentBps: 30000, stallMs: 0 }));
  assert.ok(D.shouldSwitchSlow({ hasFallback: true, gotBytes: 0, recentBps: 0, stallMs: 25000 }));
  assert.ok(!D.shouldSwitchSlow({ hasFallback: false, gotBytes: 10 * 1048576, recentBps: 30000, stallMs: 0 }));
  assert.ok(!D.shouldSwitchSlow({ hasFallback: true, gotBytes: 10 * 1048576, recentBps: 5000000, stallMs: 0 }));
});

ok('五档标签+手机分档+跑不了差多少', () => {
  const pc = HW['1080Ti+32GB'];
  assert.strictEqual(M.speedTier(byId('lightgbm'), pc).tier, '⚡极速');
  assert.strictEqual(M.speedTier(byId('qwen35-9b-low'), pc).tier, '✅稳定');
  assert.strictEqual(M.speedTier(byId('qwen4-iq3xxs-low'), pc).tier, '🟡可跑');
  assert.strictEqual(M.speedTier(byId('qwen4-iq2xxs-low'), HW['1080Ti+16GB']).tier, '🟠不建议');
  const cant = M.speedTier(byId('qwen4-q4kxl-low'), pc);
  assert.strictEqual(cant.tier, '⛔跑不了'); assert.ok(cant.why.includes('差 32GB'));
  const ph8 = { isPhone: true, ramGB: 8, vramGB: 0 };
  const ph4 = { isPhone: true, ramGB: 4, vramGB: 0 };
  assert.strictEqual(M.speedTier(byId('qwen35-4b-low'), ph8).tier, '🟡可跑');
  assert.strictEqual(M.speedTier(byId('qwen35-4b-low'), ph4).tier, '⛔跑不了');
  assert.strictEqual(M.speedTier(byId('qwen4-iq3xxs-low'), ph8).tier, '⛔跑不了');
  assert.strictEqual(M.runsOn(byId('kronos-small')), '两端可跑');
  assert.strictEqual(M.runsOn(byId('qwen4-iq3xxs-low')), '电脑可跑');
  assert.ok(M.recommendCombo(ph8, true).picks.includes('qwen3-4b')); /* v3.59 手机推荐改能直接下的官方版 */
  assert.ok(!M.recommendCombo(ph4, true).picks.includes('qwen35-4b-low'));
});
ok('实测降档', () => {
  const est = M.speedTier(byId('qwen35-9b-low'), HW['1080Ti+32GB']);
  const slow = M.applyBench(est, { tokPerSec: 5, at: Date.now() });
  assert.strictEqual(slow.tier, '🟡可跑'); assert.ok(slow.speed.includes('实测'));
  const fast = M.applyBench(est, { tokPerSec: 30, at: Date.now() });
  assert.strictEqual(fast.tier, '✅稳定');
});

(async () => {
  await okA('失效切换+续传编排（第一源失败切第二源）', async () => {
    const tried = [];
    const r = await D.downloadWithFallback(
      ['https://huggingface.co/a.gguf', 'https://hf-mirror.com/a.gguf'], {
        downloadOne: async (url) => { tried.push(url);
          if (url.includes('huggingface.co/')) throw new Error('HTTP 503'); },
        verify: async () => true });
    assert.strictEqual(tried.length, 2); assert.strictEqual(r.host, 'hf-mirror.com');
  });
  await okA('哈希不符删掉换源重下', async () => {
    let calls = 0;
    const r = await D.downloadWithFallback(
      ['https://huggingface.co/a.gguf', 'https://hf-mirror.com/a.gguf'], {
        downloadOne: async () => { calls++; },
        verify: async (url) => !url.includes('huggingface.co/') });
    assert.strictEqual(calls, 2); assert.strictEqual(r.attempts, 2);
  });
  await okA('测速限流并发≤4', async () => {
    let cur = 0, max = 0;
    await D.mapLimit([1, 2, 3, 4, 5, 6, 7, 8], 4, async () => {
      cur++; max = Math.max(max, cur);
      await new Promise(r => setTimeout(r, 10)); cur--;
    });
    assert.ok(max <= 4, 'max=' + max);
  });
  console.log('\n' + n + ' 项全过');
})().catch(e => { console.error(e); process.exit(1); });
