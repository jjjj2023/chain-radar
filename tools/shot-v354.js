#!/usr/bin/env node
/*
 * 链上雷达 ChainRadar visual-QA screenshots — zero dependencies.
 * Drives headless Chromium over CDP (Node >= 22 global WebSocket/fetch).
 * No Playwright/Puppeteer needed (neither is installed in this VM).
 *
 * Usage:
 *   node tools/screenshot.js [--wait 8000] [--out DIR] [--url URL] [--strict]
 *   tools/screenshot.sh [same options]
 *
 * Default: loads ../index.html via file:// (same as the Android assets shell;
 * this VM's Chromium blocks 127.0.0.1 via Local Network Access checks).
 * Pass --serve to use a local http server instead (may be blocked as above).
 *   PC     1600x1000 -> <out>/pc-1600x1000.png
 *   mobile  412x915  -> <out>/mobile-412x915.png   (touch + mobile emulation)
 * <out> defaults to ~/workspace/your_files/chain-radar/screenshots/
 * Console errors / uncaught exceptions / failed requests are printed and
 * written to <out>/console-report-v354.txt (+ .json). Exit code is 0 when both
 * screenshots were taken; pass --strict to exit 1 if JS errors were seen.
 */
'use strict';
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const crypto = require('crypto');

const args = process.argv.slice(2);
function opt(name, dflt) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
}
const WAIT_MS = parseInt(opt('--wait', '6000'), 10);
const STRICT = args.includes('--strict');
const WEB_ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.resolve(
  opt('--out', path.join(os.homedir(), 'workspace/your_files/chain-radar/screenshots')));
const EXTERNAL_URL = opt('--url', null);

const VIEWPORTS = [
  { name: 'pc', width: 1600, height: 1000, mobile: false, dsf: 1 },
  { name: 'mobile', width: 369, height: 774, mobile: true, dsf: 2 },
];

function findChrome() {
  const candidates = [
    process.env.CHROME_BIN,
    '/opt/meta-chromium/chrome',
    'chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable', 'chrome',
  ].filter(Boolean);
  for (const c of candidates) {
    if (c.includes('/')) { if (fs.existsSync(c)) return c; continue; }
    const r = spawnSync('which', [c], { encoding: 'utf8' });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  }
  return null;
}

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css',
  '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff' };

function serveStatic(root) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let urlPath = decodeURIComponent(req.url.split('?')[0]);
      if (urlPath === '/') urlPath = '/index.html';
      const file = path.join(root, urlPath);
      if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404); res.end('not found'); return;
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
        'Cache-Control': 'no-store' });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

/* Minimal CDP client over the browser-level WebSocket (flatten sessions). */
class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.handlers = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const h of this.handlers) h(msg);
      }
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
    });
  }
  on(fn) { this.handlers.push(fn); }
}

function launchChrome(chromeBin) {
  return new Promise((resolve, reject) => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chainradar-qa-'));
    // This VM's Chromium (/opt/meta-chromium) refuses to start without a
    // Hatch WebGL domain policy (file + SHA-256 switches). Supply a minimal
    // restrictive policy: header + example.com only, so no real site gets
    // WebGL; our local QA page uses 2D canvas. Stock Chrome ignores these.
    const policyFile = path.join(userDataDir, 'webgl-domains.txt');
    const policy = 'hatch-webgl-allowed-domains-v1\nexample.com\n';
    fs.writeFileSync(policyFile, policy);
    const policySha = crypto.createHash('sha256').update(policy).digest('hex');
    const proc = spawn(chromeBin, [
      '--headless=new', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage',
      `--hatch-webgl-allowed-domains-file=${policyFile}`,
      `--hatch-webgl-allowed-domains-sha256=${policySha}`,
      '--hide-scrollbars', '--mute-audio', '--remote-debugging-port=0',
      // Allow the local static server (127.0.0.1) used for QA screenshots.
      '--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests',
      '--allow-insecure-localhost', '--allow-file-access-from-files',
      '--remote-allow-origins=*', `--user-data-dir=${userDataDir}`,
      ...(process.env.QA_PROXY ? [`--proxy-server=${process.env.QA_PROXY}`, '--ignore-certificate-errors'] : []),
      '--window-size=1600,1000', 'about:blank',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    let buf = '';
    const timer = setTimeout(() => reject(new Error('Chrome DevTools endpoint timeout')), 30000);
    proc.stderr.on('data', (d) => {
      buf += d.toString();
      const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) { clearTimeout(timer); resolve({ proc, wsUrl: m[1], userDataDir }); }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (code ${code}): ${buf.slice(-500)}`));
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const chromeBin = findChrome();
  if (!chromeBin) { console.error('ERROR: no Chromium/Chrome found'); process.exit(2); }
  const ver = spawnSync(chromeBin, ['--version'], { encoding: 'utf8' });
  console.log(`browser: ${chromeBin} (${(ver.stdout || '').trim()})`);

  let server = null;
  let pageUrl = EXTERNAL_URL;
  if (!pageUrl) {
    if (!fs.existsSync(path.join(WEB_ROOT, 'index.html'))) {
      console.error(`ERROR: ${WEB_ROOT}/index.html missing`); process.exit(2);
    }
    if (args.includes('--serve')) {
      server = await serveStatic(WEB_ROOT);
      pageUrl = `http://127.0.0.1:${server.address().port}/index.html`;
    } else {
      pageUrl = 'file://' + path.join(WEB_ROOT, 'index.html');
    }
  }
  console.log(`page: ${pageUrl}  wait: ${WAIT_MS}ms  out: ${OUT_DIR}`);
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const { proc, wsUrl, userDataDir } = await launchChrome(chromeBin);
  const report = { url: pageUrl, browser: chromeBin, waitMs: WAIT_MS,
    takenAt: new Date().toISOString(), viewports: [], console: [] };
  try {
    const ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
    const cdp = new CDP(ws);
    let currentViewport = null;
    cdp.on((msg) => {
      const p = msg.params || {};
      const entry = (kind, text) => report.console.push({ viewport: currentViewport, kind, text: String(text).slice(0, 1000) });
      if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning', 'assert'].includes(p.type)) {
        entry(`console.${p.type}`, (p.args || []).map((a) => a.value ?? a.description ?? a.type).join(' '));
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const d = p.exceptionDetails || {};
        entry('exception', d.exception?.description || d.text || 'unknown exception');
      } else if (msg.method === 'Log.entryAdded' && ['error', 'warning'].includes(p.entry?.level)) {
        entry(`log.${p.entry.level}`, `${p.entry.text} ${p.entry.url || ''}`);
      } else if (msg.method === 'Network.loadingFailed') {
        entry('network.failed', `${p.errorText || ''} ${p.type || ''}`);
      }
    });

    for (const vp of VIEWPORTS) {
      currentViewport = vp.name;
      const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
      const S = (m, params) => cdp.send(m, params, sessionId);
      await S('Page.enable'); await S('Runtime.enable');
      await S('Log.enable'); await S('Network.enable');
      await S('Page.addScriptToEvaluateOnNewDocument', { source: `
        try{localStorage.removeItem('chainradar.launch.v1');localStorage.removeItem('chainradar.launchLedger.v1');localStorage.setItem('chainradar.onboard.v319',JSON.stringify({doneAt:1}));
        localStorage.setItem('chainradar.ui.v2',JSON.stringify({symbol:'ACH',period:'1h',leftSeg:'watch',hideNeutral:true}));localStorage.setItem('chainradar.watchlist.v2',JSON.stringify(['BTC','ETH','SOL','HYPE','DOGE','XRP','BNB','PEPE','ADA']));
        var _res=[{symbol:'DOGE',score:86.4,reportable:true,price:0.2,change24hPct:18.2,reasons:['永续主动买强于现货，杠杆推涨现货不跟','OI+14%、资金费0.0900%/8h，多头拥挤'],vetoes:[]},
        {symbol:'PEPE',score:61.2,reportable:false,price:0.001,change24hPct:9.1,reasons:[],vetoes:['证据分未达80','爆仓数据未知']},
        {symbol:'XRP',score:44.0,reportable:false,price:2.1,change24hPct:3.2,reasons:[],vetoes:['强趋势逼空风险：价格突破+现货跟随+费率不拥挤，弃权']}];
        localStorage.setItem('chainradar.v329.results',JSON.stringify(_res));
        localStorage.setItem('chainradar.v329.at',JSON.stringify(Date.now()));
        localStorage.setItem('chainradar.autosim.v1',JSON.stringify({equity:10000,positions:[],trades:[],shadowLog:[],config:{stopLossPct:6}}));
        var _big=function(r,z){var a=[];for(var i=0;i<r;i++)a.push({i:i,t:1700000000000+i,msg:new Array(z).join('x')});return a;};
        try{localStorage.setItem('chainradar.tickerCache.v1',JSON.stringify({at:1,rows:_big(1200,200)}));}catch(e){}
        try{localStorage.setItem('chainradar.signalHistory.v2',JSON.stringify(_big(1000,80)));}catch(e){}
        try{localStorage.setItem('chainradar.bugs.v1',JSON.stringify(_big(200,900)));}catch(e){}
        try{localStorage.setItem('chainradar.copytrade.v2',JSON.stringify({paper:{history:_big(3000,120),positions:[]},auto:{history:_big(3000,120)},manual:{history:[]}}));}catch(e){}
}catch(e){}
      `});

      await S('Emulation.setDeviceMetricsOverride', {
        width: vp.width, height: vp.height, deviceScaleFactor: vp.dsf, mobile: vp.mobile });
      if (vp.mobile) {
        await S('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
        await S('Emulation.setUserAgentOverride', { userAgent:
          'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36 ChainRadar/2.0 Android' });
      }
      const loaded = new Promise((res) => {
        const h = (msg) => { if (msg.method === 'Page.loadEventFired' && msg.sessionId === sessionId) res(); };
        cdp.on(h); setTimeout(res, 20000);
      });
      await S('Page.navigate', { url: pageUrl });
      await loaded;
      await sleep(WAIT_MS); // let live data / charts render
      const evalRes = await S('Runtime.evaluate', {
        expression: `JSON.stringify({title:document.title,ready:document.readyState,
          scrollH:document.documentElement.scrollHeight,
          bodyTextLen:(document.body?document.body.innerText.length:0)})`,
        returnByValue: true });
      const info = JSON.parse(evalRes.result.value || '{}');
      // v3.3 scenarios: K线时机标注 / K线优化版块 / 提醒横幅（mock K线注入真实渲染链路）
      const mkDaily = (sufficient, total, drift) => `(function(){
          var DAY=86400000, now=Date.now();
          function mk(n,drift,seed){var s=seed,p=100,out=[];var lastOpen=Math.floor(now/DAY)*DAY-DAY;
            for(var i=0;i<n;i++){s=(s*1103515245+12345)%2147483648;var r=(s/2147483648-0.5)*0.01+drift;
              var o=p;p=p*(1+r);out.push({t:lastOpen-(n-i)*DAY,open:o,high:Math.max(o,p)*1.004,
              low:Math.min(o,p)*0.996,close:p,volume:1000+(s%5000)});}return out;}
          var cands=[];
          for(var i=0;i<${total};i++){var suf=i<${sufficient};
            cands.push({symbol:i===0?'ACH':'C'+i,rows:mk(suf?260:30,${drift},100+i*17),funding:0.0001});}
          var ev=window.CRV327.evaluateDaily({now:now,symbol:'ACH',candidates:cands,
            risk:{equity:10000,dayPnlPct:0,requestedRiskPct:1}});
          window.CRV327._injectDaily(ev,'ACH');
          var sk=document.getElementById('onboardSkip'); if(sk) sk.click();
          var hv=document.querySelector('[data-view=home]'); if(hv&&window.innerWidth>768) hv.click();
          var mt=document.querySelector('[data-mtab=home]'); if(mt&&window.innerWidth<=768) mt.click();
          var old=document.getElementById('v327Cards'); if(old) old.remove();
          return 'action='+ev.action+' cov='+Math.round(ev.poolCoverage*100)+'% trend='+ev.trendScore+
            ' prob='+(ev.decision&&ev.decision.probability)+' ev='+(ev.decision&&ev.decision.expectedValue);
        })()`;
      const scenarios = [
        ['launch-page', `(function(){
          var sk=document.getElementById('onboardSkip'); if(sk) sk.click();
          var entry=document.querySelector('[data-view=launch]');
          var er=entry?entry.getBoundingClientRect():null;
          var mtab=document.querySelector('[data-mtab=launch]');
          var mr=mtab?mtab.getBoundingClientRect():null;
          if(window.innerWidth>768 && entry) entry.click();
          if(window.innerWidth<=768 && mtab) mtab.click();
          var res=window.launchInjectTest('MAGMA','启动');
          var lv=document.getElementById('launchView');
          var card=document.querySelector('[data-launchsym=MAGMA]');
          var cr=card?card.getBoundingClientRect():null;
          return JSON.stringify({entryText:entry?entry.innerText:'',entryVisible:!!(er&&er.width>0&&er.top>=0&&er.top<innerHeight),
            mobileEntryVisible:!!(mr&&mr.width>0),view:document.body.dataset.view,
            launchVisible:!!(lv&&!lv.hidden),stage:res.stage,score:res.score,
            cardTop:cr?Math.round(cr.top):null,cardInFirstScreen:!!(cr&&cr.top<innerHeight),
            concl:(document.querySelector('.launch-concl')||{}).innerText||'',
            hasFilter:!!document.querySelector('[data-launchfilter]'),
            hasSettings:document.body.innerText.includes('提醒设置（分级可关'),
            hasLedger:document.body.innerText.includes('模拟账本成绩'),
            sideCard:!!document.querySelector('#signalBanner .sb-card')});
        })()`],
        ['view-home', `(function(){
          var sk=document.getElementById('onboardSkip'); if(sk) sk.click();
          var nav=Array.from(document.querySelectorAll('.topnav [data-view],header [data-view]'));
          var navInfo=nav.map(function(b){var r=b.getBoundingClientRect();return b.dataset.view+':'+Math.round(r.left)+'-'+Math.round(r.right);}).join(',');
          if(window.gotoView) window.gotoView('home');
          var el=document.getElementById('homeView');
          var vis=el?!el.hidden&&el.getBoundingClientRect().height>0:null;
          var head=el?el.innerText.replace(/\\s+/g,' ').slice(0,160):'';
          var grid=document.querySelectorAll('.home-nav-btn').length;
          return JSON.stringify({view:document.body.dataset.view,mtab:document.body.dataset.mtab,visible:vis,gridBtns:grid,nav:navInfo,head:head});
        })()`],
        ['view-decision', `(function(){
          var sk=document.getElementById('onboardSkip'); if(sk) sk.click();
          var nav=Array.from(document.querySelectorAll('.topnav [data-view],header [data-view]'));
          var navInfo=nav.map(function(b){var r=b.getBoundingClientRect();return b.dataset.view+':'+Math.round(r.left)+'-'+Math.round(r.right);}).join(',');
          if(window.gotoView) window.gotoView('decision');
          var el=document.getElementById('decisionView');
          var vis=el?!el.hidden&&el.getBoundingClientRect().height>0:null;
          var head=el?el.innerText.replace(/\\s+/g,' ').slice(0,160):'';
          var grid=document.querySelectorAll('.home-nav-btn').length;
          return JSON.stringify({view:document.body.dataset.view,mtab:document.body.dataset.mtab,visible:vis,gridBtns:grid,nav:navInfo,head:head});
        })()`],
        ['view-copy', `(function(){
          var sk=document.getElementById('onboardSkip'); if(sk) sk.click();
          var nav=Array.from(document.querySelectorAll('.topnav [data-view],header [data-view]'));
          var navInfo=nav.map(function(b){var r=b.getBoundingClientRect();return b.dataset.view+':'+Math.round(r.left)+'-'+Math.round(r.right);}).join(',');
          if(window.gotoView) window.gotoView('copy');
          var el=document.getElementById('copyView');
          var vis=el?!el.hidden&&el.getBoundingClientRect().height>0:null;
          var head=el?el.innerText.replace(/\\s+/g,' ').slice(0,160):'';
          var grid=document.querySelectorAll('.home-nav-btn').length;
          return JSON.stringify({view:document.body.dataset.view,mtab:document.body.dataset.mtab,visible:vis,gridBtns:grid,nav:navInfo,head:head});
        })()`],
        ['view-trade', `(function(){
          var sk=document.getElementById('onboardSkip'); if(sk) sk.click();
          var nav=Array.from(document.querySelectorAll('.topnav [data-view],header [data-view]'));
          var navInfo=nav.map(function(b){var r=b.getBoundingClientRect();return b.dataset.view+':'+Math.round(r.left)+'-'+Math.round(r.right);}).join(',');
          if(window.gotoView) window.gotoView('trade');
          var el=document.getElementById('tradeView');
          var vis=el?!el.hidden&&el.getBoundingClientRect().height>0:null;
          var head=el?el.innerText.replace(/\\s+/g,' ').slice(0,160):'';
          var grid=document.querySelectorAll('.home-nav-btn').length;
          return JSON.stringify({view:document.body.dataset.view,mtab:document.body.dataset.mtab,visible:vis,gridBtns:grid,nav:navInfo,head:head});
        })()`],
        ['view-analysis', `(function(){
          var sk=document.getElementById('onboardSkip'); if(sk) sk.click();
          var nav=Array.from(document.querySelectorAll('.topnav [data-view],header [data-view]'));
          var navInfo=nav.map(function(b){var r=b.getBoundingClientRect();return b.dataset.view+':'+Math.round(r.left)+'-'+Math.round(r.right);}).join(',');
          if(window.gotoView) window.gotoView('analysis');
          var el=document.getElementById('analysisView');
          var vis=el?!el.hidden&&el.getBoundingClientRect().height>0:null;
          var head=el?el.innerText.replace(/\\s+/g,' ').slice(0,160):'';
          var grid=document.querySelectorAll('.home-nav-btn').length;
          return JSON.stringify({view:document.body.dataset.view,mtab:document.body.dataset.mtab,visible:vis,gridBtns:grid,nav:navInfo,head:head});
        })()`],
        ['view-news', `(function(){
          var sk=document.getElementById('onboardSkip'); if(sk) sk.click();
          var nav=Array.from(document.querySelectorAll('.topnav [data-view],header [data-view]'));
          var navInfo=nav.map(function(b){var r=b.getBoundingClientRect();return b.dataset.view+':'+Math.round(r.left)+'-'+Math.round(r.right);}).join(',');
          if(window.gotoView) window.gotoView('news');
          var el=document.getElementById('newsView');
          var vis=el?!el.hidden&&el.getBoundingClientRect().height>0:null;
          var head=el?el.innerText.replace(/\\s+/g,' ').slice(0,160):'';
          var grid=document.querySelectorAll('.home-nav-btn').length;
          return JSON.stringify({view:document.body.dataset.view,mtab:document.body.dataset.mtab,visible:vis,gridBtns:grid,nav:navInfo,head:head});
        })()`],
        ['view-models', `(function(){
          var sk=document.getElementById('onboardSkip'); if(sk) sk.click();
          var nav=Array.from(document.querySelectorAll('.topnav [data-view],header [data-view]'));
          var navInfo=nav.map(function(b){var r=b.getBoundingClientRect();return b.dataset.view+':'+Math.round(r.left)+'-'+Math.round(r.right);}).join(',');
          if(window.gotoView) window.gotoView('models');
          var el=document.getElementById('modelsView');
          var vis=el?!el.hidden&&el.getBoundingClientRect().height>0:null;
          var head=el?el.innerText.replace(/\\s+/g,' ').slice(0,160):'';
          var grid=document.querySelectorAll('.home-nav-btn').length;
          return JSON.stringify({view:document.body.dataset.view,mtab:document.body.dataset.mtab,visible:vis,gridBtns:grid,nav:navInfo,head:head});
        })()`],
        ['view-mine', `(function(){
          var sk=document.getElementById('onboardSkip'); if(sk) sk.click();
          var nav=Array.from(document.querySelectorAll('.topnav [data-view],header [data-view]'));
          var navInfo=nav.map(function(b){var r=b.getBoundingClientRect();return b.dataset.view+':'+Math.round(r.left)+'-'+Math.round(r.right);}).join(',');
          if(window.gotoView) window.gotoView('mine');
          var el=document.getElementById('mineView');
          var vis=el?!el.hidden&&el.getBoundingClientRect().height>0:null;
          var head=el?el.innerText.replace(/\\s+/g,' ').slice(0,160):'';
          var grid=document.querySelectorAll('.home-nav-btn').length;
          return JSON.stringify({view:document.body.dataset.view,mtab:document.body.dataset.mtab,visible:vis,gridBtns:grid,nav:navInfo,head:head});
        })()`],
        ['view-smart', `(function(){
          var sk=document.getElementById('onboardSkip'); if(sk) sk.click();
          var nav=Array.from(document.querySelectorAll('.topnav [data-view],header [data-view]'));
          var navInfo=nav.map(function(b){var r=b.getBoundingClientRect();return b.dataset.view+':'+Math.round(r.left)+'-'+Math.round(r.right);}).join(',');
          if(window.gotoView) window.gotoView('smart');
          var el=document.getElementById('smartView');
          var vis=el?!el.hidden&&el.getBoundingClientRect().height>0:null;
          var head=el?el.innerText.replace(/\\s+/g,' ').slice(0,160):'';
          var grid=document.querySelectorAll('.home-nav-btn').length;
          return JSON.stringify({view:document.body.dataset.view,mtab:document.body.dataset.mtab,visible:vis,gridBtns:grid,nav:navInfo,head:head});
        })()`],
        ['view-terminal', `(function(){
          var sk=document.getElementById('onboardSkip'); if(sk) sk.click();
          var nav=Array.from(document.querySelectorAll('.topnav [data-view],header [data-view]'));
          var navInfo=nav.map(function(b){var r=b.getBoundingClientRect();return b.dataset.view+':'+Math.round(r.left)+'-'+Math.round(r.right);}).join(',');
          if(window.gotoView) window.gotoView('terminal');
          var el=document.getElementById('terminalView');
          var vis=el?!el.hidden&&el.getBoundingClientRect().height>0:null;
          var head=el?el.innerText.replace(/\\s+/g,' ').slice(0,160):'';
          var grid=document.querySelectorAll('.home-nav-btn').length;
          return JSON.stringify({view:document.body.dataset.view,mtab:document.body.dataset.mtab,visible:vis,gridBtns:grid,nav:navInfo,head:head});
        })()`],
        ['launch-alert-multi', `(function(){
          var res=window.launchInjectTest('AKE','启动');
          var card=document.querySelector('#signalBanner .sb-card:last-child');
          var title=card?card.innerText.replace(/\\s+/g,' ').slice(0,120):'NO-CARD';
          if(card) card.click();
          return JSON.stringify({stage:res.stage,score:res.score,sideTitle:title,
            view:document.body.dataset.view,mtab:document.body.dataset.mtab,
            cells:Array.from(document.querySelectorAll('.cell-tag,[id^=chartTag]')).map(function(e){return e.innerText;}).join('|').slice(0,160),
            bodyHasAKE:document.body.innerText.includes('AKE')});
        })()`],
      ];
      for (const [name, expr] of scenarios) {
        const rr = await S('Runtime.evaluate', { expression: expr, returnByValue: true });
        console.log('[' + vp.name + '-' + name + ']', String(rr.result && rr.result.value).slice(0, 300));
        await sleep(1200);
        await sleep(800);
        const shot = await S('Page.captureScreenshot', { format: 'png', fromSurface: true });
        const file = path.join(OUT_DIR, `v354-${vp.name}-${name}-${vp.width}x${vp.height}.png`);
        fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
        const sizeKb = Math.round(fs.statSync(file).size / 1024);
        console.log(`[${vp.name}-${name}] ${file} (${sizeKb} KB)`);
        report.viewports.push({ ...vp, file, sizeKb, ...info });
      }
      await cdp.send('Target.closeTarget', { targetId });
    }
    ws.close();
  } finally {
    proc.kill('SIGKILL');
    if (server) server.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }

  const errors = report.console.filter((c) => /error|exception|failed/.test(c.kind));
  const lines = [
    `ChainRadar visual QA — ${report.takenAt}`,
    `URL: ${report.url}  browser: ${report.browser}  wait: ${report.waitMs}ms`,
    ...report.viewports.map((v) => `${v.name} ${v.width}x${v.height}: ${v.file} (${v.sizeKb} KB) title="${v.title}"`),
    ``, `Console entries (error/warning/exception/network-failed): ${report.console.length}, errors: ${errors.length}`,
    ...report.console.map((c) => `[${c.viewport}] ${c.kind}: ${c.text}`),
  ];
  fs.writeFileSync(path.join(OUT_DIR, 'console-report-v354.txt'), lines.join('\n') + '\n');
  fs.writeFileSync(path.join(OUT_DIR, 'console-report-v354.json'), JSON.stringify(report, null, 2));
  console.log(lines.slice(4).join('\n') || 'no console entries');
  console.log(`report: ${path.join(OUT_DIR, 'console-report-v354.txt')}`);
  if (STRICT && errors.length) { console.error(`STRICT: ${errors.length} JS/network errors`); process.exit(1); }
}

main().catch((e) => { console.error('ERROR:', e.message); process.exit(2); });
