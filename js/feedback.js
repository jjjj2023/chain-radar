/* 链上雷达 v3.17 —— 出错直接反馈修复闭环
 * 出错/崩溃已被 analysis.js 自动捕获记录；本模块把记录生成脱敏反馈包，
 * 用户点一下三选一提交：①GitHub Issue 预填 ②复制发飞机群 ③系统分享。
 * 没有服务器，App 不能后台自动把反馈发给 Amani；提交后 Amani 每日自查
 * 时查 GitHub Issues，修复后随新版本更新。Node 可 require 做单测。 */
(function (global) {
  'use strict';
  var VERSION = '3.17';
  var ISSUE_NEW = 'https://github.com/jjjj2023/chain-radar/issues/new';
  var TG_GROUP = 'https://t.me/lianshangleida';
  var MAX_ISSUE_BODY = 3200;   /* URL 预填长度上限，超了截断并注明 */
  var MAX_GROUPS = 12;

  function sanitize(text) {
    if (global.CRAnalysis && global.CRAnalysis.sanitize) return global.CRAnalysis.sanitize(text);
    var s = String(text == null ? '' : text);
    s = s.replace(/(api[_-]?key|api[_-]?secret|secret|password|passwd|private[_-]?key|access[_-]?token|authorization)\s*[:=]\s*\S+/gi, '$1=[已脱敏]');
    s = s.replace(/Bearer\s+[A-Za-z0-9._\-]+/g, 'Bearer [已脱敏]');
    s = s.replace(/\bsk-[A-Za-z0-9_\-]{8,}\b/g, '[已脱敏]');
    s = s.replace(/\b0x[0-9a-fA-F]{64}\b/g, '[私钥已脱敏]');
    s = s.replace(/\b0x[0-9a-fA-F]{40}\b/g, function (m) { return m.slice(0, 6) + '…' + m.slice(-4); });
    s = s.replace(/([?&](?:key|token|secret|sign|signature|password)=)[^&\s]+/gi, '$1[已脱敏]');
    s = s.replace(/\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b/g, '[邮箱已脱敏]');
    s = s.replace(/\b\d{11,}\b/g, '[长数字已脱敏]');
    return s;
  }
  function fmtTime(t) {
    var d = new Date(t); if (isNaN(d)) return '--';
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
      p(d.getHours()) + ':' + p(d.getMinutes());
  }

  /* summary: CRAnalysis.store.summarize() 结果；meta: {version, device, symbol, period, note} */
  function buildPackage(summary, meta) {
    summary = summary || {}; meta = meta || {};
    var ver = meta.version || VERSION;
    var groups = (summary.groups || []).slice(0, MAX_GROUPS);
    var health = summary.health || {};
    var top = groups[0];
    var title = '[反馈] v' + ver + ' ' + (top
      ? (top.module || '其他') + '：' + String(top.message || '').slice(0, 60)
      : '使用问题反馈');
    var lines = [
      '## 链上雷达出错反馈（自动生成，已脱敏）', '',
      '- 版本：v' + ver,
      '- 设备/系统：' + sanitize(meta.device || '未提供'),
      '- 当前币种/周期：' + sanitize((meta.symbol || '--') + ' ' + (meta.period || '')),
      '- 健康状态：' + (health.label || '未知') +
        '（问题 ' + groups.length + ' 类，累计 ' + (health.totalCount || 0) + ' 次，严重 ' +
        (health.severe || 0) + ' 类）',
      '- 生成时间：' + fmtTime(meta.at || Date.now()), ''
    ];
    if (meta.note) lines.push('## 用户补充', sanitize(String(meta.note).slice(0, 500)), '');
    if (summary.conclusion) lines.push('## 自动结论', sanitize(summary.conclusion), '');
    lines.push('## 错误摘要（按建议修复顺序）');
    if (!groups.length) lines.push('暂未自动记录到错误，请在上方补充说明哪里不对、点了什么、期望什么。');
    groups.forEach(function (g, i) {
      lines.push((i + 1) + '. [' + (g.severity || '一般') + '/' + (g.module || '其他') + '] ' +
        sanitize(g.message || '') + '（×' + (g.count || 1) + '，最近 ' + fmtTime(g.lastAt) + '）');
      if (g.stack) lines.push('   堆栈：' + sanitize(String(g.stack).split('\n').slice(0, 2).join(' / ')).slice(0, 300));
    });
    lines.push('', '---',
      '提交说明：点提交后 Amani 会在每日自查时查看并修复，修复随新版本发布。',
      '本反馈不含密钥、密码、私钥与完整地址。');
    var text = sanitize(lines.join('\n'));
    var body = text;
    if (body.length > MAX_ISSUE_BODY)
      body = body.slice(0, MAX_ISSUE_BODY) + '\n…（内容过长已截断，完整版可用复制/分享通道发送）';
    return { title: sanitize(title).slice(0, 120), body: body, text: text,
      groupCount: groups.length, version: ver };
  }
  function issueUrl(pkg) {
    pkg = pkg || {};
    return ISSUE_NEW + '?title=' + encodeURIComponent(pkg.title || '[反馈] 链上雷达问题') +
      '&body=' + encodeURIComponent(pkg.body || '');
  }
  /* 崩溃/严重错误时提示用户一键反馈（节流：同会话最多弹 3 次、间隔 60 秒） */
  function installCrashPrompt(onCrash) {
    if (typeof window === 'undefined' || installCrashPrompt._done) return;
    installCrashPrompt._done = true;
    var shown = 0, lastAt = 0;
    function fire(msg) {
      var now = Date.now();
      if (shown >= 3 || now - lastAt < 60000) return;
      shown++; lastAt = now;
      try { onCrash(sanitize(msg || '未知错误').slice(0, 120)); } catch (e) {}
    }
    window.addEventListener('error', function (e) {
      if (e && e.target && e.target !== window) return; /* 资源失败不打扰 */
      fire(e && e.message);
    });
    window.addEventListener('unhandledrejection', function (e) {
      var r = e && e.reason;
      fire('未处理异常：' + ((r && r.message) || r || '未知原因'));
    });
  }
  var api = { version: VERSION, ISSUE_NEW: ISSUE_NEW, TG_GROUP: TG_GROUP,
    sanitize: sanitize, buildPackage: buildPackage, issueUrl: issueUrl,
    installCrashPrompt: installCrashPrompt };
  global.CRFeedback = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
