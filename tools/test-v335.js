/* v3.35 模型下载域名优选名单：HF CDN 跳转域名放行，仿冒域名仍拒绝 */
const fs = require('fs'), path = require('path');
let pass = 0, fail = 0;
const ok = (c, n) => { c ? pass++ : (fail++, console.log('FAIL', n)); };
const main = fs.readFileSync(path.join(__dirname, '../desktop/main.js'), 'utf8');
const idx = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const m = main.match(/const MODEL_HOSTS = \[([^\]]+)\]/);
ok(!!m, 'MODEL_HOSTS 存在');
const hosts = m ? [...m[1].matchAll(/'([^']+)'/g)].map(x => x[1]) : [];
/* 与 main.js downloadOne 完全相同的判定逻辑 */
const allowed = (host) => hosts.some(h => host === h || host.endsWith('.' + h));
/* Chen 截图实测失败域名 + 各源真实跳转域名必须放行 */
[
  'us.aws.cdn.hf.co',            /* 截图失败：hf-mirror LFS 跳转 */
  'eu.aws.cdn.hf.co',
  'cas-bridge.xethub.hf.co',
  'cdn-lfs.huggingface.co',
  'cdn-lfs-us-1.huggingface.co',
  'huggingface.co',
  'hf-mirror.com',
  'modelscope.cn',
  'cdn-lfs.modelscope.cn',
  'modelscope.oss-cn-beijing.aliyuncs.com'
].forEach(h => ok(allowed(h), '放行 ' + h));
/* 仿冒/任意域名必须拒绝 */
[
  'hf.co.evil.com',
  'evilhf.co',
  'huggingface.co.evil.com',
  'evil-hf-mirror.com',
  'modelscope.cn.evil.com',
  'evil.aliyuncs.com',
  'example.com'
].forEach(h => ok(!allowed(h), '拒绝 ' + h));
ok(/depth \|\| 0\) > 10/.test(main) && /下载跳转次数过多/.test(main), '跳转次数上限');
ok(/u\.protocol !== 'https:'/.test(main), '只允许 https');
ok(/v3\.\d+/.test(idx) && idx.includes('ver-badge'), '徽章为当前版本');
/* 自动搜索有效地址 + 无审核魔改优先 + 哈希校验无病毒 */
const M = require('../js/v332.js');
const kronos = M.CATALOG.find(x => x.id === 'kronos-base');
const cands = M.candidatesFor(kronos.files[0], 'auto');
ok(cands.length === 2 && cands[0].includes('hf-mirror.com') && cands[1].includes('huggingface.co'),
  'auto候选含国内镜像+国外官方');
ok(M.candidatesFor(kronos.files[0], 'cn').length === 1, 'cn只试国内');
const unc = M.CATALOG.find(x => x.id === 'qwen35-4b-low');
ok(!!unc && /无审核/.test(unc.name) && unc.search && /abliterated/.test(unc.search.query),
  '无审核魔改版在目录且带自动搜索');
const hi = M.recommend({ isDesktop: true, ramGB: 16, vramGB: 11, cores: 8 });
ok(hi.picks.some(id => /-low$/.test(id)),
  '推荐优先无审核魔改版');
ok(/probeOne/.test(main) && /rankCandidates/.test(main) && /AI自动搜索有效地址/.test(main),
  '主进程并行探测排序');
ok(/model-sources\.json/.test(main) && /rememberModelSource/.test(main), '记住成功地址');
ok(/findUncensoredModel/.test(main) && /!m\.gated/.test(main) && /downloads/.test(main),
  '官方API搜免登录下载量最高');
ok(/MODEL_EXT_OK/.test(main) && /gguf\|safetensors/.test(main), '只下安全格式防病毒');
const mdl = fs.readFileSync(path.join(__dirname, '../desktop/model-dl.js'), 'utf8');
ok(/expectedHash/.test(main) && /lfs\.oid/.test(main) && /SHA256哈希对不上，已删除/.test(main + mdl),
  '下完校验SHA256对不上删掉换地址');
const ui = fs.readFileSync(path.join(__dirname, '../js/v332.js'), 'utf8');
ok(/value="auto" checked/.test(ui) && /自动(测速选最快|搜索有效地址)/.test(ui),
  '界面默认自动搜索');
console.log(`test-v335: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
