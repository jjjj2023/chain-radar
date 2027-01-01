/* v3.59 模型中心修复测试（第三组）：纯函数 + 守卫字符串 */
const fs = require('fs'), assert = require('assert');
const M = require('../js/v332.js');
const D = require('../desktop/model-dl.js');
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok -', name); };
const byId = id => M.CATALOG.find(m => m.id === id);
const entry = (path, gb) => ({ path, lfs: { oid: 'a'.repeat(64), size: Math.round(gb * 1073741824) } });

ok('搜索大小上限按sizeMB*1.5：9B 5.3GB能挑（旧4.5GB硬卡）', () => {
  const tree = [entry('Qwen3.5-9B-Q4_K_M.gguf', 5.3), entry('mmproj-Qwen.gguf', 0.8)];
  const pick = D.pickGgufSet(tree, 'Q4_K_M', 5300);
  assert.ok(pick && !pick.incomplete && pick.files.length === 1);
  assert.ok(pick.files[0].path.includes('9B'));
});
ok('Qwen4 28GB分片齐全全下', () => {
  const tree = [1, 2, 3].map(i => entry(`Qwen4-35B-A3B-UD-IQ3_XXS-0000${i}-of-00003.gguf`, 9.3));
  const pick = D.pickGgufSet(tree, 'IQ3_XXS', 28000);
  assert.ok(pick.sharded && pick.files.length === 3);
  assert.ok(Math.abs(pick.totalBytes / 1073741824 - 27.9) < 0.2);
});
ok('分片缺片返回incomplete不下残缺版', () => {
  const tree = [entry('Qwen4-UD-IQ3_XXS-00001-of-00003.gguf', 9),
    entry('Qwen4-UD-IQ3_XXS-00003-of-00003.gguf', 9)];
  const pick = D.pickGgufSet(tree, 'IQ3_XXS', 28000);
  assert.ok(pick.incomplete && pick.total === 3);
  assert.deepStrictEqual(pick.have, [1, 3]);
});
ok('超过预期1.5倍不挑；mmproj不冒充主模型', () => {
  assert.strictEqual(D.pickGgufSet([entry('Qwen-Q8_0.gguf', 20)], 'Q4_K_M', 5300), null);
  assert.strictEqual(D.pickGgufSet([entry('mmproj-f16.gguf', 1)], 'Q4_K_M', 5300), null);
});
ok('官方模式不搜无审核仓，低限制模式反之', () => {
  assert.ok(D.repoAllowed('unsloth/Qwen3.5-9B-GGUF', true));
  assert.ok(!D.repoAllowed('huihui-ai/Qwen3.5-9B-abliterated-GGUF', true));
  assert.ok(D.repoAllowed('huihui-ai/Qwen3.5-9B-abliterated-GGUF', false));
  assert.ok(!D.repoAllowed('unsloth/Qwen3.5-9B-GGUF', false));
  assert.ok(!D.repoAllowed('evil/Qwen-abliterated-GGUF', false));
  assert.strictEqual(byId('qwen35-9b').search.official, true);
  assert.strictEqual(byId('qwen35-9b-low').search.official, false);
});
ok('哈希结论：权重缺哈希失败，小文件无哈希放行', () => {
  assert.strictEqual(D.verifyOutcome('m.gguf', null, null), 'missing');
  assert.strictEqual(D.verifyOutcome('model.safetensors', null, null), 'missing');
  assert.strictEqual(D.verifyOutcome('pytorch_model.bin', null, null), 'missing');
  assert.strictEqual(D.verifyOutcome('config.json', null, null), 'skipped');
  assert.strictEqual(D.verifyOutcome('tokenizer.json', null, null), 'skipped');
  assert.strictEqual(D.verifyOutcome('m.gguf', 'AB', 'ab'), 'ok');
  assert.strictEqual(D.verifyOutcome('m.gguf', 'ab', 'cd'), 'mismatch');
});
ok('只有config不算已安装，有主权重才算', () => {
  assert.ok(!D.hasMainWeight(['config.json', 'tokenizer.json']));
  assert.ok(!D.hasMainWeight(['model.gguf.part']));
  assert.ok(D.hasMainWeight(['config.json', 'model.safetensors']));
  assert.ok(D.hasMainWeight(['Qwen-Q4_K_M.gguf']));
});
ok('单活动下载守卫防并发/连点', () => {
  const g = D.createDownloadGuard();
  assert.ok(g.tryAcquire('qwen35-9b-low'));
  assert.ok(!g.tryAcquire('qwen35-9b-low')); /* 同模型连点 */
  assert.ok(!g.tryAcquire('kronos-base'));   /* 并发另一模型 */
  g.release('kronos-base'); assert.strictEqual(g.activeId(), 'qwen35-9b-low');
  g.release('qwen35-9b-low'); assert.ok(g.tryAcquire('kronos-base'));
});
ok('1080Ti显存校正：上报4GB→11GB估算，真小显存不乱改', () => {
  const a = D.correctVram('NVIDIA GeForce GTX 1080 Ti', 4);
  assert.strictEqual(a.vramGB, 11); assert.ok(a.estimated); assert.strictEqual(a.reportedGB, 4);
  assert.strictEqual(D.correctVram('NVIDIA GeForce GTX 1080 Ti', 11).estimated, false);
  assert.strictEqual(D.correctVram('NVIDIA GeForce GTX 1060', 3).vramGB, 3);
  assert.strictEqual(D.correctVram('Unknown GPU', 4).vramGB, 4);
  const b = M.correctVram('NVIDIA GeForce GTX 1080 Ti', 4);
  assert.strictEqual(b.vramGB, 11); assert.ok(b.estimated);
});
ok('手机推荐不含search-only下不了的，改推官方版', () => {
  const ph8 = { isPhone: true, ramGB: 8, vramGB: 0 };
  const combo = M.recommendCombo(ph8, true);
  assert.ok(!combo.picks.includes('qwen35-4b-low'));
  assert.ok(combo.picks.includes('qwen3-4b'));
  assert.ok(M.phoneBlocked(byId('qwen35-4b-low'), ph8));
  assert.ok(!M.phoneBlocked(byId('qwen3-4b'), ph8));
  assert.ok(!M.phoneBlocked(byId('qwen35-4b-low'), { isDesktop: true, ramGB: 32 }));
});
ok('分片命名解析', () => {
  assert.deepStrictEqual(D.shardInfo('a/b-00002-of-00005.gguf'),
    { base: 'a/b', index: 2, total: 5 });
  assert.strictEqual(D.shardInfo('model-Q4_K_M.gguf'), null);
});

/* 守卫字符串：DOM/主进程行为无法纯函数测，查关键修复点在源码里 */
const main = fs.readFileSync('desktop/main.js', 'utf8');
const v = fs.readFileSync('js/v332.js', 'utf8');
ok('main无4.5GB硬卡、官方过滤、缺哈希删文件报错', () => {
  assert.ok(!main.includes('4.5 * 1024'));
  assert.ok(main.includes('MDL.repoAllowed(m.id, official)'));
  assert.ok(main.includes('MDL.pickGgufSet(tree, pattern, expectedSizeMB)'));
  assert.ok(main.includes('拿不到官方登记SHA256'));
  assert.ok(main.includes('已有文件哈希对不上，已删除重新下载'));
  assert.ok(main.includes('modelDlGuard.tryAcquire(id)'));
  assert.ok(main.includes('MDL.hasMainWeight(names)'));
  assert.ok(main.includes('MDL.correctVram(gpu, vramGB)'));
  assert.ok(main.includes('modelDlAbort.cancelled = true'));
});
ok('v332删除不复活：dirCache清项/showDir/autoLoad尊重deleted/撤销状态驱动', () => {
  assert.ok(v.includes('delete dirCache.installed[id]'));
  assert.ok(v.includes("if (_cur && _cur.status === 'deleted') return;"));
  assert.ok(v.includes("if (st[id] && st[id].status === 'deleted') return;"));
  assert.ok(v.includes('class="cr332undo"'));
  assert.ok(v.includes('delete el.__doneSeen[id]'));
  assert.ok(v.includes("s8[id].trash = trash || ''"));
});
ok('v332控件保留：勾选/下载源/筛选/路径/进度', () => {
  assert.ok(v.includes('_keepPicks') && v.includes('_keepSrc'));
  assert.ok(v.includes('el.__cr332Filter'));
  assert.ok(v.includes('_keepDirDirty') && v.includes('dataset.dirty'));
  assert.ok(v.includes('_keepPg'));
  assert.ok(v.includes("document.activeElement !== inp"));
});
ok('v332测速：finally恢复、空文本不记、非LLM禁用', () => {
  assert.ok(v.includes('测速无返回，未记录成绩'));
  assert.ok(v.includes('b.disabled = false; b.textContent = _bt;\n          });'));
  assert.ok(v.includes('测速仅本地大模型'));
  assert.ok(!v.includes('Math.max(1, Math.round(chars'));
});
ok('v332文案准确：权重强制校验、小文件放行说明', () => {
  assert.ok(v.includes('主权重文件（gguf/safetensors）下完强制校验SHA256'));
  assert.ok(!v.includes('全部模型下完强制校验'));
  assert.ok(v.includes('sizeMB: m.sizeMB || 0'));
  assert.ok(v.includes("__cr332DlBusy"));
});
console.log('\ntest-v359-models:', n, 'passed');
