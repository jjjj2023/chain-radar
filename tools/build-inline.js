#!/usr/bin/env node
/* v3.39 单文件内联构建：把 index.html 引用的 css/style.css 与 js/*.js
 * 全部内联进一个 HTML。根源修复「运行一段时间界面崩坏」：
 * 旧版电脑版是 portable 单 exe，运行时解压到系统临时目录，
 * 渲染进程崩溃/重载或临时文件被清理/杀软拦截后，css/js 子资源
 * 加载失败，界面变成无样式的巨大白按钮、启动看门狗横幅。
 * 内联后页面只有一个文件，重载不再依赖任何子资源。
 * 用法: node tools/build-inline.js <输出.html>
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function escapeScript(code) {
  return code
    .replace(/<\/script/gi, '<\\/script')
    .replace(/<!--/g, '<\\!--');
}
function escapeStyle(css) {
  return css.replace(/<\/style/gi, '<\\/style');
}

function buildInline(root) {
  root = root || ROOT;
  let html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'css', 'style.css'), 'utf8');
  if (!/<link rel="stylesheet" href="css\/style\.css">/.test(html)) {
    throw new Error('index.html 里找不到 css/style.css 引用，内联中止');
  }
  html = html.replace(/<link rel="stylesheet" href="css\/style\.css">/,
    '<style>/* css/style.css 内联 v3.39 */\n' + escapeStyle(css) + '\n</style>');
  let inlined = 0;
  html = html.replace(/<script src="(js\/[^"]+)"><\/script>/g, (m, src) => {
    const code = fs.readFileSync(path.join(root, src), 'utf8');
    inlined++;
    return '<script>/* ' + src + ' 内联 v3.39 */\n' + escapeScript(code) + '\n</script>';
  });
  if (inlined < 10) throw new Error('内联脚本太少(' + inlined + ')，中止');
  if (/<script src=|<link rel="stylesheet"/.test(html)) {
    throw new Error('仍有外链子资源残留，内联不完整');
  }
  return { html, inlined };
}

if (require.main === module) {
  const out = process.argv[2];
  if (!out) { console.error('用法: node tools/build-inline.js <输出.html>'); process.exit(2); }
  const { html, inlined } = buildInline();
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, html);
  console.log('inline OK: ' + out + ' ' + Buffer.byteLength(html) + ' bytes, scripts=' + inlined);
}
module.exports = { buildInline, escapeScript, escapeStyle };
