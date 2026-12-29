const fs=require('fs'),assert=require('assert'),path=require('path');
const root=path.join(__dirname,'..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const app=fs.readFileSync(path.join(root,'js/app.js'),'utf8');
const manifest=fs.readFileSync(path.join(root,'android/AndroidManifest.xml'),'utf8');
// extract cmpVersion and test it for real
const m=app.match(/function cmpVersion[\s\S]*?\n}/); eval(m[0]);
let n=0; const ok=(name,fn)=>{fn();n++;console.log('ok -',name)};
ok('版本比对',()=>{assert.strictEqual(cmpVersion('3.44','3.43'),1);assert.strictEqual(cmpVersion('v3.44','3.44'),0);assert.strictEqual(cmpVersion('3.9','3.44'),-1);assert.strictEqual(cmpVersion('4.0','3.99'),1)});
ok('启动自动检查+6小时周期',()=>{assert.ok(app.includes('initAutoUpdate()'));assert.ok(app.includes('6 * 3600 * 1000'))});
ok('查GitHub正式版并按平台选包',()=>{assert.ok(app.includes('/releases/latest'));assert.ok(app.includes("plat === 'windows' ? '.exe' : '.apk'"));assert.ok(app.includes('browser_download_url'))});
ok('无正式版退CHANGELOG检测',()=>{assert.ok(app.includes('CHANGELOG.md'))});
ok('横幅下载/稍后/跳过',()=>{assert.ok(html.includes('id="updateBar"'));assert.ok(app.includes('ubDownload'));assert.ok(app.includes('ubLater'));assert.ok(app.includes('ubSkip'));assert.ok(app.includes('chainradar.update.skip'))});
ok('手动检查入口',()=>{assert.ok(app.includes('mineCheckUpdate'));assert.ok(app.includes('checkForUpdate(true)'))});
ok('含v3.43筛选修复',()=>{assert.ok(app.includes('hideNeutralResetV343'));assert.ok(app.includes('显示全部（清除筛选）'))});
ok('版本v3.44',()=>{assert.ok(html.includes('ver-badge">v3.44'));assert.ok(manifest.includes('android:versionName="3.44"')&&manifest.includes('android:versionCode="48"'));assert.ok(app.includes("APP_VERSION = '3.44'"))});
console.log(`test-v344: ${n} passed`);
