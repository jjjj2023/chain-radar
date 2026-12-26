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
 * written to <out>/console-report-v316.txt (+ .json). Exit code is 0 when both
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
  { name: 'mobile', width: 412, height: 915, mobile: true, dsf: 2 },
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
        try{var __rows=[];for(var i=0;i<30;i++)__rows.push({address:'0x'+String(i+1000).padStart(40,'a'),pnl:5000000-i*120000,roi:180-i*4,winRate:72-i,accountValue:9000000-i*200000,trades:300-i*5});
localStorage.setItem('chainradar.leadersCache.v1',JSON.stringify(__rows));
localStorage.setItem('chainradar.leadersAt.v1',String(Date.now()-40*60000));
if(!/Mobile/.test(navigator.userAgent))localStorage.setItem('chainradar.onboard.v316',JSON.stringify({doneAt:1}));else localStorage.removeItem('chainradar.onboard.v316');
localStorage.setItem('chainradar.consHistory.v316',JSON.stringify({BTC:[{time:Date.now()-7200000,score:-35,longPct:32},{time:Date.now()-3600000,score:5,longPct:52},{time:Date.now()-600000,score:38,longPct:69}]}));
localStorage.setItem('chainradar.ui.v2',JSON.stringify({symbol:'BTC',period:'1h'}))}catch(e){} window.__mockCandles=[]; let __px=88000; const __nowH=Math.floor(Date.now()/3600000)*3600000;
        for(let i=0;i<220;i++){ const __o=__px; __px=88000*(1+0.09*Math.sin(i/8)+i*0.0006)*(i>=207?1.03:1);
          window.__mockCandles.push({t:__nowH-(219-i)*3600000,o:String(__o),h:String(Math.max(__o,__px)*1.001),l:String(Math.min(__o,__px)*0.999),c:String(__px),v:String(i>=207?4000:1000+(i%5)*300),n:10}); }
        const __origFetch=window.fetch;
        window.fetch=function(url,opt){ const u=String(url);
          const J=(o,st)=>Promise.resolve({ok:(st||200)<300,status:st||200,json:()=>Promise.resolve(o),text:()=>Promise.resolve(JSON.stringify(o))});
          if(u.includes('leaderboard')){ const rows=[]; for(let i=0;i<30;i++) rows.push({ethAddress:'0x'+String(i+1000).padStart(40,'a'),accountValue:String(9000000-i*200000),windowPerformances:[['day',{pnl:String(200000-i*5000),roi:'0.02',vlm:'10000000'}],['week',{pnl:String(900000-i*30000),roi:'0.09',vlm:'60000000'}],['month',{pnl:String(5000000-i*120000),roi:String(0.6-i*0.012),vlm:'300000000'}],['allTime',{pnl:String(20000000-i*400000),roi:'1.8',vlm:'2000000000'}]]}); return J({leaderboardRows:rows}); }
          if(u.includes('hyperliquid')){ let b={}; try{b=JSON.parse(opt&&opt.body||'{}')}catch(e){}
            if(b.type==='candleSnapshot') return J(window.__mockCandles);
            if(b.type==='metaAndAssetCtxs') return J([{universe:[{name:'BTC'},{name:'ETH'},{name:'SOL'},{name:'HYPE'},{name:'kPEPE'}]},
              [{markPx:'103593',midPx:'103593',prevDayPx:'96000',funding:'0.0001',openInterest:'100',dayNtlVlm:'5000000000'},
               {markPx:'3400',midPx:'3400',prevDayPx:'3300',funding:'0.0001',openInterest:'100',dayNtlVlm:'2000000000'},
               {markPx:'210',midPx:'210',prevDayPx:'200',funding:'0.0001',openInterest:'100',dayNtlVlm:'900000000'},
               {markPx:'28',midPx:'28',prevDayPx:'27',funding:'0.0001',openInterest:'100',dayNtlVlm:'300000000'},
               {markPx:'0.012',midPx:'0.012',prevDayPx:'0.011',funding:'0.0001',openInterest:'100',dayNtlVlm:'100000000'}]]);
            if(b.type==='userFills'){ const n=parseInt((b.user||'0x0').slice(2,6),16)%7; const now=Date.now();
              const mk=(coin,dir,px,sz,mins)=>({time:now-mins*60000,coin,side:dir.includes('Long')&&!dir.startsWith('Close')||dir==='Close Short'?'B':'A',dir,px:String(px),sz:String(sz),startPosition:'0',closedPnl:'0',fee:'10',hash:'0x1',oid:1,tid:Math.random()});
              return J([mk('BTC','Open Long',96500,8+n,25),mk('BTC','Open Long',96800,5,50),mk('ETH','Open Long',3380,300,80),
                mk('SOL','Open Short',212,4000,120),mk('HYPE','Open Long',27.5,20000,180),mk('BTC','Close Long',97000,2,300)]); }
            if(b.type==='clearinghouseState') return J({marginSummary:{accountValue:'5000000'},assetPositions:[
              {position:{coin:'BTC',szi:'5',entryPx:'95000',positionValue:'485000',unrealizedPnl:'10000',leverage:{value:5,type:'cross'},liquidationPx:'80000'}}]});
            if(b.type==='l2Book') return J({levels:[[{px:'96990',sz:'2'}],[{px:'97010',sz:'2'}]]});
            if(b.type==='recentTrades') return J([]);
            return J({}); }
          if(u.includes('leaderboard')){ const rows=[]; for(let i=0;i<30;i++) rows.push({
            ethAddress:'0x'+String(i+1000).padStart(40,'a'),accountValue:String(9000000-i*200000),
            windowPerformances:[['day',{pnl:String(200000-i*5000),roi:'0.02',vlm:'10000000'}],
              ['week',{pnl:String(900000-i*30000),roi:'0.09',vlm:'60000000'}],
              ['month',{pnl:String(5000000-i*120000),roi:String(0.6-i*0.012),vlm:'300000000'}],
              ['allTime',{pnl:String(20000000-i*400000),roi:'1.8',vlm:'2000000000'}]]});
            return J({leaderboardRows:rows}); }
          if(u.includes('klines')||u.includes('candles')||u.includes('kline'))
            return J(window.__mockCandles.map(c=>[c.t,c.o,c.h,c.l,c.c,c.v]));
          if(u.includes('ticker')) return J([]);
          return J({}); };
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
      const scenarios = vp.mobile ? [
        ['onboard', `(function(){ var el=document.getElementById('onboardCard');
          return 'onboard='+(el?el.innerText.slice(0,160).split(String.fromCharCode(10)).join(' '):'none')+' ver='+document.body.innerText.includes('v3.16'); })()`],
        ['chart', `(function(){ var sk=document.getElementById('onboardSkip'); if(sk) sk.click();
          var bc=document.getElementById('signalBannerClose'); if(bc) bc.click();
          var t=document.querySelector('[data-mtab="chart"]'); if(t) t.click();
          var w=document.getElementById('chartWrap').getBoundingClientRect();
          return 'chartTop='+Math.round(w.top)+' chartH='+Math.round(w.height)+' ver='+document.body.innerText.includes('v3.16'); })()`],
        ['advisor', `(function(){ var t=document.querySelector('[data-mtab="order"]'); if(t) t.click();
          var b=document.querySelector('[data-btab="advisor"]'); if(b) b.click();
          return 'advisor-clicked'; })()`],
        ['advisor2', `(function(){ var el=document.getElementById('bp-advisor');
          return 'adv='+(el?el.innerText.slice(0,320).split(String.fromCharCode(10)).join(' '):'none'); })()`],
        ['autosim', `(function(){ var b=document.querySelector('[data-btab="paper"]'); if(b) b.click();
          var el=document.getElementById('bp-paper');
          return 'autosim='+(el?el.innerText.slice(0,300).split(String.fromCharCode(10)).join(' '):'none'); })()`],
        ['smart2', `(function(){ var t=document.querySelector('[data-mtab="smart"]'); if(t) t.click();
          var top=document.getElementById('btnComboTop'); if(top) top.click();
          var run=document.getElementById('btnComboRun'); if(run) run.click();
          var el=document.getElementById('smart2');
          return 'smart2='+(el?el.innerText.slice(0,320).split(String.fromCharCode(10)).join(' '):'none'); })()`],
        ['mine', `(function(){ var t=document.querySelector('[data-mtab="mine"]'); if(t) t.click();
          var el=document.getElementById('mineView');
          return 'mine='+(el?el.innerText.slice(0,600).split(String.fromCharCode(10)).join(' '):'none'); })()`],
        ['feedback', `(function(){ var b=document.getElementById('mineFeedback'); if(b) b.click();
          var el=document.getElementById('feedbackModal');
          return 'fb='+(el?el.innerText.slice(0,200).split(String.fromCharCode(10)).join(' '):'none'); })()`],
        ['tip', `(function(){ var m=document.getElementById('feedbackModal'); if(m) m.classList.remove('open');
          var b=document.getElementById('mineTip'); if(b) b.click();
          var el=document.getElementById('tipBody');
          return 'tip='+(el?el.innerText.slice(0,600).split(String.fromCharCode(10)).join(' '):'none'); })()`],
      ] : [
        ['terminal', `(function(){ var sk=document.getElementById('onboardSkip'); if(sk) sk.click();
          var bc=document.getElementById('signalBannerClose'); if(bc) bc.click();
          var t=document.querySelector('[data-view="terminal"]'); if(t) t.click();
          var w=document.getElementById('chartWrap').getBoundingClientRect();
          return 'chartH='+Math.round(w.height)+' ver='+document.body.innerText.includes('v3.16'); })()`],
        ['advisor', `(function(){ var b=document.querySelector('[data-btab="advisor"]'); if(b) b.click();
          return 'advisor-clicked'; })()`],
        ['advisor2', `(function(){ var el=document.getElementById('bp-advisor');
          return 'adv='+(el?el.innerText.slice(0,320).split(String.fromCharCode(10)).join(' '):'none'); })()`],
        ['smart2', `(function(){ var t=document.querySelector('[data-view="smart"]'); if(t) t.click();
          var top=document.getElementById('btnComboTop'); if(top) top.click();
          var run=document.getElementById('btnComboRun'); if(run) run.click();
          var el=document.getElementById('smart2');
          return 'smart2='+(el?el.innerText.slice(0,320).split(String.fromCharCode(10)).join(' '):'none'); })()`],
        ['help', `(function(){ var b=document.getElementById('btnHelpTop'); if(b) b.click();
          var el=document.getElementById('helpBody');
          return 'help='+(el?el.innerText.slice(0,600).split(String.fromCharCode(10)).join(' '):'none'); })()`],
      ];
      for (const [name, expr] of scenarios) {
        const rr = await S('Runtime.evaluate', { expression: expr, returnByValue: true });
        console.log('[' + vp.name + '-' + name + ']', String(rr.result && rr.result.value).slice(0, 100));
        await sleep(name==='advisor'?3500:1100);
        const shot = await S('Page.captureScreenshot', { format: 'png', fromSurface: true });
        const file = path.join(OUT_DIR, `v316-${vp.name}-${name}-${vp.width}x${vp.height}.png`);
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
  fs.writeFileSync(path.join(OUT_DIR, 'console-report-v316.txt'), lines.join('\n') + '\n');
  fs.writeFileSync(path.join(OUT_DIR, 'console-report-v316.json'), JSON.stringify(report, null, 2));
  console.log(lines.slice(4).join('\n') || 'no console entries');
  console.log(`report: ${path.join(OUT_DIR, 'console-report-v316.txt')}`);
  if (STRICT && errors.length) { console.error(`STRICT: ${errors.length} JS/network errors`); process.exit(1); }
}

main().catch((e) => { console.error('ERROR:', e.message); process.exit(2); });
