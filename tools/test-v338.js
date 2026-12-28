/* v3.38 运行一段时间界面崩坏修复：单文件内联+关键样式兜底+看门狗自愈+崩溃重启 */
const fs = require('fs'), path = require('path');
let pass = 0, fail = 0;
const ok = (c, n) => { c ? pass++ : (fail++, console.log('FAIL', n)); };
const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const main = fs.readFileSync(path.join(root, 'desktop/main.js'), 'utf8');
const buildSh = fs.readFileSync(path.join(root, 'android/build.sh'), 'utf8');
const { buildInline, escapeScript } = require('./build-inline.js');

ok(html.includes('v3.38'), '徽章 v3.38');
ok(html.includes('关键样式兜底') && html.includes('svg.ic{width:16px'), '关键样式兜底防巨大白按钮');
ok(html.indexOf('关键样式兜底') < html.indexOf('<link rel="stylesheet"'), '兜底样式在主样式表之前');
ok(html.includes('__crSelfHeal') && html.includes('crBootReloadAt'), '看门狗自动重载自愈');
ok(html.includes('600000'), '自愈10分钟内最多一次防死循环');
ok(html.includes('style-lost-runtime') && html.includes('60000'), '长运行每60秒巡检样式');
ok(html.includes("__crStyleOk") && html.includes("display==='flex'"), '主样式丢失探针');

const { html: inline, inlined } = buildInline(root);
ok(inlined >= 20, '内联脚本数>=20 实际' + inlined);
ok(!/<script src=/.test(inline), '内联版无外链脚本');
ok(!/<link rel="stylesheet"/.test(inline), '内联版无外链样式表');
ok(inline.includes('css/style.css 内联') && inline.includes('#topbar{display:flex'), '主样式已内联');
ok(inline.includes('js/app.js 内联') && inline.includes('__crBooted = true'), 'app.js 已内联');
ok(inline.includes('v3.38'), '内联版徽章 v3.38');
ok(escapeScript('a</script>b<!--c') === 'a<\\/script>b<\\!--c', '脚本转义防提前闭合');

ok(main.includes('render-process-gone') && main.includes('app.relaunch()'), '渲染崩溃整体重启');
ok(main.includes('crash.log') && main.includes('crashGuard'), '崩溃原因记录+防死循环');
ok(main.includes('did-fail-load'), '主页面加载失败自愈');
ok(!main.includes('crashReloads'), '旧原地reload已移除');
ok(buildSh.includes('build-inline.js'), '安卓单文件内联打包');
ok(buildSh.includes('--version-code 42 --version-name 3.38'), '安卓版本 3.38/code42');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'desktop/package.json'), 'utf8'));
ok(pkg.version === '3.38.0', '桌面版本 3.38.0');

console.log(`test-v338: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
