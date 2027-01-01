/* v3.56 本地模型下载地址优化（纯逻辑，主进程与测试共用）：
 * 多候选并行测速（限流：并发≤4、每源采样≤256KB）选最快有效；
 * 慢/失败自动切换（断点续传由主进程 .part 实现）；记住最快地址，
 * 7 天定期复测；只白名单域名；大小/SHA256 不符删掉换源重下。 */
'use strict';
const HOSTS = ['huggingface.co', 'hf.co', 'hf-mirror.com', 'modelscope.cn',
  'cdn-lfs.huggingface.co', 'cdn-lfs.hf.co'];
function hostAllowed(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' &&
      HOSTS.some(h => u.hostname === h || u.hostname.endsWith('.' + h));
  } catch (e) { return false; }
}
function hostOf(url) { try { return new URL(url).hostname; } catch (e) { return ''; } }
/* 候选去重+白名单过滤+记住的最快优先（未过期时） */
function orderCandidates(urls, remembered, now) {
  const uniq = [...new Set((urls || []).filter(u => u && hostAllowed(u)))];
  const fresh = remembered && remembered.host &&
    (now || Date.now()) - (remembered.at || 0) < 7 * 24 * 3600e3;
  if (!fresh) return uniq;
  return uniq.slice().sort((a, b) =>
    (hostOf(b) === remembered.host) - (hostOf(a) === remembered.host));
}
function needsRetest(remembered, now) {
  if (!remembered || !remembered.host) return true;
  return (now || Date.now()) - (remembered.at || 0) >= 7 * 24 * 3600e3;
}
/* 测速结果排序：有效优先，吞吐高优先，延迟低优先；记住的最快在复测前优先 */
function rankProbes(probes, remembered, now) {
  const fresh = remembered && !needsRetest(remembered, now);
  return (probes || []).slice().sort((a, b) => {
    if (!!b.ok !== !!a.ok) return b.ok ? 1 : -1;
    if (fresh) {
      const ra = hostOf(a.url) === remembered.host ? 0 : 1;
      const rb = hostOf(b.url) === remembered.host ? 0 : 1;
      if (ra !== rb) return ra - rb;
    }
    const sa = a.bytesPerSec || 0, sb = b.bytesPerSec || 0;
    if (sb !== sa) return sb - sa;
    return (a.ms || 1e9) - (b.ms || 1e9);
  });
}
/* 慢速替换判定：已下载≥8MB 且近窗速度 <50KB/s 持续，或停滞>20s，且还有备用源 */
function shouldSwitchSlow(stat) {
  if (!stat || !stat.hasFallback) return false;
  if (stat.stallMs >= 20000) return true;
  return stat.gotBytes >= 8 * 1048576 && stat.recentBps > 0 && stat.recentBps < 50 * 1024;
}
function etaText(got, total, bps) {
  if (!total || !bps || bps <= 0) return '剩余时间未知';
  const sec = Math.max(0, Math.round((total - got) / bps));
  if (sec < 60) return '约剩 ' + sec + ' 秒';
  if (sec < 3600) return '约剩 ' + Math.round(sec / 60) + ' 分钟';
  return '约剩 ' + (sec / 3600).toFixed(1) + ' 小时';
}
function speedText(bps) {
  if (!bps || bps <= 0) return '速度未知';
  return bps >= 1048576 ? (bps / 1048576).toFixed(1) + ' MB/s'
    : Math.round(bps / 1024) + ' KB/s';
}
/* 并发限流 map（测速不刷爆：默认并发4） */
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  async function worker() {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }
  await Promise.all(Array.from({ length: Math.min(limit || 4, items.length) }, worker));
  return out;
}
/* 下载编排：逐源尝试，失败/哈希不符/慢速切换到下一源（续传在 downloadOne 内）。
 * deps: {downloadOne(url,onStat), verify() -> true/false/null, onEvent} */
async function downloadWithFallback(urls, deps) {
  const list = [...new Set((urls || []).filter(u => u && hostAllowed(u)))];
  if (!list.length) throw new Error('没有白名单内的下载地址');
  let lastErr = null;
  for (let i = 0; i < list.length; i++) {
    const url = list[i];
    try {
      if (deps.onEvent) deps.onEvent({ type: 'try', url, host: hostOf(url), index: i });
      await deps.downloadOne(url, i < list.length - 1);
      if (deps.verify) {
        const ok = await deps.verify(url);
        if (ok === false) {
          if (deps.onEvent) deps.onEvent({ type: 'hash-mismatch', url, host: hostOf(url) });
          throw new Error('SHA256哈希对不上，已删除该文件换地址重下');
        }
      }
      if (deps.onEvent) deps.onEvent({ type: 'done', url, host: hostOf(url) });
      return { url, host: hostOf(url), attempts: i + 1 };
    } catch (e) {
      lastErr = e;
      if (String(e && e.message).includes('已取消')) throw e;
      if (deps.onEvent) deps.onEvent({ type: 'switch', url, host: hostOf(url),
        error: String((e && e.message) || e), hasNext: i < list.length - 1 });
    }
  }
  throw lastErr || new Error('全部地址下载失败');
}
/* ── v3.59 模型中心修复纯逻辑（主进程与测试共用）── */
/* 主权重文件：拿不到官方登记哈希不放行；config/tokenizer 等小文件无哈希可放行 */
function isWeightFile(name) {
  return /\.(gguf|safetensors|bin)$/i.test(String(name || '')) &&
    !/\.part$/i.test(String(name || ''));
}
/* 校验结论：ok=哈希对上 / mismatch=对不上 / missing=权重拿不到哈希(失败)
 * / skipped=小文件无哈希放行(不算权重校验通过) */
function verifyOutcome(name, wantHash, gotHash) {
  if (!wantHash) return isWeightFile(name) ? 'missing' : 'skipped';
  if (!gotHash) return 'missing';
  return String(gotHash).toLowerCase() === String(wantHash).toLowerCase() ? 'ok' : 'mismatch';
}
/* GGUF 分片命名：xxx-00001-of-00003.gguf */
function shardInfo(p) {
  const m = String(p || '').match(/^(.*)-(\d{5})-of-(\d{5})\.gguf$/i);
  if (!m) return null;
  return { base: m[1], index: parseInt(m[2], 10), total: parseInt(m[3], 10) };
}
/* 从仓库文件树挑 GGUF（单文件或完整分片组）：
 * 大小上限按目标模型预期 sizeMB*1.5（不再硬卡 4.5GB，9B/Qwen4 能下）；
 * 分片必须 1..total 齐全，缺片返回 {incomplete:true} 明确报错不下残缺版；
 * mmproj/draft 等附属 gguf 不当主模型挑。 */
function pickGgufSet(tree, pattern, expectedSizeMB) {
  const cap = expectedSizeMB > 0 ? expectedSizeMB * 1048576 * 1.5 : Infinity;
  const pat = String(pattern || 'Q4_K_M');
  const entries = (tree || []).filter(e => e && /\.gguf$/i.test(e.path || '') &&
    e.lfs && e.lfs.oid && !/mmproj|draft|mtp/i.test(e.path));
  const sizeOf = e => e.lfs.size || e.size || 0;
  const score = name => name.includes(pat) ? 0
    : /Q4_K_M/i.test(name) ? 1
    : /Q4_K_S|Q5_K_M/i.test(name) ? 2
    : /Q4/i.test(name) ? 3 : 4;
  const groups = new Map(); /* base|total -> entries[] */
  const singles = [];
  for (const e of entries) {
    const sh = shardInfo(e.path);
    if (sh && sh.total > 1) {
      const key = sh.base + '|' + sh.total;
      if (!groups.has(key)) groups.set(key, { total: sh.total, base: sh.base, files: [] });
      groups.get(key).files.push(e);
    } else singles.push(e);
  }
  const candidates = [];
  let incomplete = null;
  for (const g of groups.values()) {
    const idx = new Set(g.files.map(e => shardInfo(e.path).index));
    const complete = g.files.length === g.total &&
      Array.from({ length: g.total }, (_, i) => i + 1).every(i => idx.has(i));
    const totalBytes = g.files.reduce((s, e) => s + sizeOf(e), 0);
    if (!complete) {
      if (!incomplete || score(g.base) < score(incomplete.base))
        incomplete = { incomplete: true, base: g.base, total: g.total,
          have: [...idx].sort((a, b) => a - b), totalBytes };
      continue;
    }
    if (totalBytes > cap) continue;
    candidates.push({ files: g.files.slice().sort((a, b) =>
      shardInfo(a.path).index - shardInfo(b.path).index),
      totalBytes, sharded: true, score: score(g.base) });
  }
  for (const e of singles) {
    const sz = sizeOf(e);
    if (sz > cap) continue;
    candidates.push({ files: [e], totalBytes: sz, sharded: false, score: score(e.path) });
  }
  candidates.sort((a, b) => a.score - b.score || a.totalBytes - b.totalBytes);
  if (candidates.length) return candidates[0];
  return incomplete; /* null=没找到；incomplete=只有残缺分片，调用方明确报错 */
}
/* 搜索仓库过滤：白名单发布者；低限制模式要求 abliterated/uncensored，
 * 官方模式反之排除无审核仓（官方备选不再被迫搜无审核仓） */
const SEARCH_PUBLISHERS = /^(huihui-ai|bartowski|mradermacher|unsloth|ggml-org|Qwen)\//i;
function repoAllowed(repoId, official) {
  const id = String(repoId || '');
  if (!SEARCH_PUBLISHERS.test(id)) return false;
  const low = /abliterated|uncensored/i.test(id);
  return official ? !low : low;
}
/* 目录里是否有主权重（只有 config.json 不算已安装） */
function hasMainWeight(fileNames) {
  return (fileNames || []).some(f => isWeightFile(f));
}
/* 单活动下载守卫：防并发/同模型连点写同一 .part，取消目标明确 */
function createDownloadGuard() {
  let active = null;
  return {
    tryAcquire(id) { if (active) return false; active = id; return true; },
    release(id) { if (active === id) active = null; },
    activeId() { return active; }
  };
}
/* 常见显卡已知显存（GB）；Win32 AdapterRAM 是 uint32，>4GB 显卡常上报约4GB */
const KNOWN_VRAM = [
  [/1080\s*ti/i, 11], [/1080/i, 8], [/1070\s*ti/i, 8], [/1070/i, 8], [/1060/i, 6],
  [/2080\s*ti/i, 11], [/2080/i, 8], [/2070/i, 8], [/2060/i, 6],
  [/3090/i, 24], [/3080/i, 10], [/3070/i, 8], [/3060\s*ti/i, 8], [/3060/i, 12], [/3050/i, 8],
  [/4090/i, 24], [/4080/i, 16], [/4070/i, 12], [/4060\s*ti/i, 8], [/4060/i, 8], [/4050/i, 6],
  [/1650/i, 4], [/1660/i, 6], [/rx\s*580/i, 8], [/rx\s*6600/i, 8], [/rx\s*6700/i, 12]
];
function knownVramGB(gpuName) {
  if (!gpuName) return null;
  for (const [re, gb] of KNOWN_VRAM) if (re.test(gpuName)) return gb;
  return null;
}
/* 显存校正：上报值贴着 4GB 上限且明显低于型号已知值（如1080Ti报4GB）
 * 按已知值校正并标注估算；上报3GB的1060等真小显存不乱改 */
function correctVram(gpuName, reportedGB) {
  const known = knownVramGB(gpuName);
  const rep = (reportedGB == null || isNaN(reportedGB)) ? null : Number(reportedGB);
  if (known && rep == null) return { vramGB: known, estimated: true, reportedGB: null };
  if (known && rep >= 3.5 && known > rep * 1.5)
    return { vramGB: known, estimated: true, reportedGB: rep };
  return { vramGB: rep, estimated: false, reportedGB: rep };
}
module.exports = { HOSTS, hostAllowed, hostOf, orderCandidates, needsRetest,
  rankProbes, shouldSwitchSlow, etaText, speedText, mapLimit, downloadWithFallback,
  isWeightFile, verifyOutcome, shardInfo, pickGgufSet, repoAllowed,
  hasMainWeight, createDownloadGuard, knownVramGB, correctVram };
