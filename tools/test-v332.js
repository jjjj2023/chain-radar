#!/usr/bin/env node
/* v3.35 K线周期同步/错周期拒绝/模型中心配置推荐/国内外优选源/长运行封顶 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
const data = fs.readFileSync(path.join(root, 'js/data.js'), 'utf8');
const chart = fs.readFileSync(path.join(root, 'js/chart.js'), 'utf8');
const main = fs.readFileSync(path.join(root, 'desktop/main.js'), 'utf8');
const preload = fs.readFileSync(path.join(root, 'desktop/preload.js'), 'utf8');
const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const M = require(path.join(root, 'js/v332.js'));
let n = 0;
function ok(c, name) { assert(c, name); n++; console.log('ok -', name); }

/* K线根源修复 */
ok(/inst\.setPeriod\) inst\.setPeriod\(i === 0 \? state\.period/.test(app), '喂数据前同步图表周期');
ok(/inst\.setSymbolInfo/.test(app), '喂数据前同步图表币种');
ok(/周期不符已跳过/.test(data) && /INTERVALS\[interval\] \* 1\.8/.test(data), '错周期数据不许竞速胜出');
ok(!/数据过旧已跳过/.test(data), '过旧但周期正确仍显示不空白');
ok(/agg\.length >= 30/.test(chart), '聚合后不足30根不采用');
ok(/chartLoadSeq/.test(app) && /seq !== chartLoadSeq\[i\]/.test(app), '旧K线请求不覆盖新图');
ok(/Math\.ceil\(-Math\.log10\(a\)\) \+ 3/.test(app), '小价格自适应小数位');

/* 长运行 */
ok(/startLoops\._bound/.test(app), '轮询监听防重复绑定');
ok(/agentHistory\.slice\(-40\)/.test(app), '对话历史封顶');
ok(/ck\.length > 60/.test(data), 'K线内存缓存封顶');

/* 配置检测与推荐 */
ok(M.estimateVram('NVIDIA GeForce GTX 1080 Ti') === 11, '1080Ti识别11GB');
ok(M.estimateVram('Intel UHD Graphics') === 0, '核显识别0');
ok(M.estimateVram('Unknown GPU XYZ') === null, '未知显卡不编造');
const hi = M.recommend({ isDesktop: true, ramGB: 16, vramGB: 11, cores: 8 });
ok(hi.tier === '高配独显' && hi.picks.includes('kronos-base') &&
   hi.picks.includes('chronos-2') && hi.picks.includes('qwen3-4b-uncensored'), '1080Ti推荐全套');
const mid = M.recommend({ isDesktop: true, ramGB: 16, vramGB: 0 });
ok(mid.picks.includes('kronos-small') && !mid.picks.includes('kronos-base'), '无独显推荐small');
const low = M.recommend({ isDesktop: true, ramGB: 4, vramGB: 0 });
ok(low.picks.length === 1 && low.picks[0] === 'lightgbm', '低配只内置');
const phone = M.recommend({ isDesktop: false, ramGB: 8 });
ok(phone.picks.length === 1, '手机不下大模型');

/* 国内外优选源 */
const qwen = M.CATALOG.find(m => m.id === 'qwen3-4b');
ok(qwen.files[0].cn.includes('modelscope.cn/models/Qwen/Qwen3-4B-GGUF/resolve/master/'), 'Qwen国内ModelScope官方');
ok(qwen.files[0].intl.includes('huggingface.co/Qwen/Qwen3-4B-GGUF'), 'Qwen国外HF官方');
ok(qwen.sha256 && qwen.sha256.length === 64, 'Qwen带SHA256');
M.CATALOG.filter(m => !m.builtin).forEach(m => {
  m.files.forEach(f => {
    assert(f.cn.startsWith('https://'), m.id + '国内源https');
    assert(f.intl.startsWith('https://huggingface.co/'), m.id + '国外源HF官方');
  });
});
ok(true, '全部模型双源齐全');
const kb = M.CATALOG.find(m => m.id === 'kronos-base');
ok(kb.files.some(f => f.name.startsWith('tokenizer-')), 'Kronos含Tokenizer必下件');
ok(M.CATALOG.find(m => m.id === 'lightgbm').builtin, 'LightGBM内置基础程序');

/* 桌面下载器 */
ok(/cr-model-download/.test(main) && /cr-sys-info/.test(main), '主进程配置+下载IPC');
ok(/MODEL_HOSTS/.test(main) && /hf-mirror\.com/.test(main) && /modelscope\.cn/.test(main), '下载域名优选名单');
ok(/Range.*bytes=/.test(main) && /\.part/.test(main), '断点续传');
ok(/sha256File/.test(main), '下载后SHA256校验');
ok(/downloadModel/.test(preload) && /onModelProgress/.test(preload), 'preload模型桥');
ok(index.includes('js/v332.js') && index.includes('ver-badge">v3.35<'), '页面挂模型中心+v3.35徽章');
ok(app.includes('CRV332.render'), '我的页渲染模型中心');

ok(/backgroundThrottling: false/.test(main), '桌面最小化常驻不停摆');
ok(/render-process-gone/.test(main), '渲染崩溃自动恢复');
const ac = fs.readFileSync(path.join(root, 'js/autocopy.js'), 'utf8');
ok(!/toISOString\(\)\.slice\(0, 10\)/.test(ac), '熔断用本地日期');
ok(/dailyLossHalted = false/.test(ac), '单日熔断次日解除');
ok(app.includes("replace(/[0-9.]+%?/g, '#')"), '主动推送去重不含数字');
console.log('test-v332:', n, 'passed');
// v3.35 模型中心入口显眼回归
ok(index.includes('data-view="models"') && index.includes('本地模型中心'), '电脑版顶部模型中心按钮');
ok(app.includes("v==='models'") && app.includes('renderMine()'), '点击模型中心打开模型页');
ok(app.indexOf('cr332Models') < app.indexOf('飞机群组'), '模型卡在我的页第一位');
