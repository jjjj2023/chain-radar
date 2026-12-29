const fs=require('fs'),assert=require('assert'),path=require('path');
const root=path.join(__dirname,'..');
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
const css=fs.readFileSync(path.join(root,'css/style.css'),'utf8');
const app=fs.readFileSync(path.join(root,'js/app.js'),'utf8');
const manifest=fs.readFileSync(path.join(root,'android/AndroidManifest.xml'),'utf8');
let n=0; const ok=(name,fn)=>{fn();n++;console.log('ok -',name)};
ok('AI回答板块存在且置顶于调度中心之前',()=>{
  assert.ok(html.includes('id="aiAnswerBoard"')); assert.ok(html.includes('AI回答'));
  assert.ok(html.indexOf('id="aiAnswerBoard"')<html.indexOf('id="aiManagerDetails"'));
});
ok('最新回答固定区在历史问答和输入框之前',()=>{
  assert.ok(html.indexOf('id="agentLatestAnswer"')<html.indexOf('id="agentChat"'));
  assert.ok(html.indexOf('id="agentChat"')<html.indexOf('id="agentInput"'));
  assert.ok(html.includes('id="btnLatestAnswer"'));
});
ok('调度中心默认折叠不挡回答',()=>{
  assert.ok(html.includes('<details class="ai-manager-details" id="aiManagerDetails">'));
  assert.ok(!html.includes('<details class="ai-manager-details" id="aiManagerDetails" open'));
});
ok('输入后先显示正在回答',()=>{
  assert.ok(app.includes('showAnswerPending(q)')); assert.ok(app.includes('正在回答…'));
  assert.ok(app.includes('回答出来后会固定显示在这个板块'));
});
ok('答完更新最新回答并闪烁定位',()=>{
  assert.ok(app.includes('showLatestAnswer(text, kind, pendingQ)'));
  assert.ok(app.includes('aab-flash')); assert.ok(css.includes('@keyframes aabFlash'));
});
ok('回答板块样式大字限高可滚',()=>{
  assert.ok(css.includes('.ai-answer-board')); assert.ok(css.includes('.agent-latest-answer'));
  assert.ok(css.includes('height:min(560px,58dvh)')); assert.ok(css.includes('height:300px')); assert.ok(css.includes('font-size:15px'));
});
ok('版本v3.42',()=>{
  assert.ok(html.includes('ver-badge">v3.42'));
  assert.ok(manifest.includes('android:versionName="3.42"')&&manifest.includes('android:versionCode="46"'));
});
ok('手动回答优先自动不抢板块',()=>{
  assert.ok(app.includes('agentManualAnswerAt'));
  assert.ok(app.includes('自动巡检/异动只进历史，不抢最新回答板块'));
});
console.log(`test-v342: ${n} passed`);
