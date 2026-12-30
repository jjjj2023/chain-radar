/* v3.54 本地模型下载地址优化（纯逻辑，主进程与测试共用）：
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
module.exports = { HOSTS, hostAllowed, hostOf, orderCandidates, needsRetest,
  rankProbes, shouldSwitchSlow, etaText, speedText, mapLimit, downloadWithFallback };
