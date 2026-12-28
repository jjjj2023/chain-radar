#!/usr/bin/env node
/* v3.32 电脑系统通知点击跳K线：onclick绑定/窗口置前桥/AppUserModelId/版本号 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
const main = fs.readFileSync(path.join(root, 'desktop/main.js'), 'utf8');
const preload = fs.readFileSync(path.join(root, 'desktop/preload.js'), 'utf8');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'desktop/package.json'), 'utf8'));
const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
let n = 0;
function ok(cond, name) { assert(cond, name); n++; console.log('ok -', name); }

/* 通知必须绑 onclick 且跳到该币K线（旧版只有 new Notification 无点击动作） */
ok(/var n = new Notification\(title, \{ body: body, tag: 'cr-signal-' \+ a\.symbol \}\)/.test(app),
  '通知带同币tag防刷屏');
ok(/n\.onclick = function \(\) \{[\s\S]{0,400}gotoSymbolChart\(a\.symbol\)/.test(app),
  '通知onclick跳该币K线图');
ok(/n\.onclick[\s\S]{0,300}ChainRadarDesktop\.focusWindow\(\)/.test(app),
  '通知onclick先请桌面版置前窗口');
ok(/Notification\.requestPermission\(\)\.then/.test(app), '权限未定先请求再弹通知');
ok(!/try \{ new Notification\(title, \{ body: body \}\); \}/.test(app), '旧版无点击通知已移除');

/* 桌面桥与主进程置前 */
ok(/exposeInMainWorld\('ChainRadarDesktop'/.test(preload) &&
   /ipcRenderer\.send\('cr-focus-window'\)/.test(preload), 'preload暴露focusWindow桥');
ok(/ipcMain\.on\('cr-focus-window'/.test(main) &&
   /win\.isMinimized\(\)\) win\.restore\(\)/.test(main) &&
   /win\.show\(\);\s*\n\s*win\.focus\(\)/.test(main), '主进程恢复+显示+置前窗口');
ok(/preload: path\.join\(__dirname, 'preload\.js'\)/.test(main), '窗口加载preload');
ok(/app\.setAppUserModelId\('com\.chen\.chainradar'\)/.test(main),
  'Windows通知身份不再是electron.app.Electron');
ok(pkg.build.files.includes('preload.js'), '打包清单含preload.js');

/* 版本号显眼且一致 */
ok(pkg.version === '3.32.0', '桌面版版本3.32.0');
ok(index.includes('ver-badge">v3.32<') && index.includes('ChainRadar v3.32'), '顶栏/标题v3.32');
ok(app.includes('ver-badge">v3.32<'), '页面徽章v3.32');
const manifest = fs.readFileSync(path.join(root, 'android/AndroidManifest.xml'), 'utf8');
ok(manifest.includes('android:versionName="3.32"') && manifest.includes('android:versionCode="36"'),
  '安卓版本3.32/code36');

console.log('test-v331:', n, 'passed');
