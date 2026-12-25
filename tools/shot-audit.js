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
 * written to <out>/console-report-v31.txt (+ .json). Exit code is 0 when both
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
const mock = `
(function(){
  var coins=[['BTC',97000,2.6,3e9],['ETH',3400,1.9,1.5e9],['ZEC',700,15.1,8e8],['SOL',190,-6.2,9e8],
   ['DOGE',0.32,-9.5,6e8],['XRP',2.4,0.4,5e8],['HYPE',65,8.8,4e8],['PEPE',0.00002,-3.1,3e8],
   ['NEAR',5.1,0.2,1e8],['STRK',0.5,12.9,9e7],['PUMP',0.0025,1.1,8e7],['BNB',690,-1.2,7e8]];
  for(var i=0;i<400;i++) coins.push(['COIN'+i,1+i/100,((i*7)%41)-20,1e6+i*1000]);
  var of=window.fetch;
  function J(o){return Promise.resolve(new Response(JSON.stringify(o),{status:200,headers:{'Content-Type':'application/json'}}));}
  window.fetch=function(url,opt){
    url=String(url);
    if(url.indexOf('api.hyperliquid.xyz/info')>=0){
      var body={}; try{body=JSON.parse((opt&&opt.body)||'{}')}catch(e){}
      if(body.type==='metaAndAssetCtxs'){
        return J([{universe:coins.map(function(c){return{name:c[0],maxLeverage:20,szDecimals:2}})},
          coins.map(function(c){return{markPx:String(c[1]),midPx:String(c[1]),
            prevDayPx:String(c[1]/(1+c[2]/100)),dayNtlVlm:String(c[3]),funding:'0.0000125',
            openInterest:'1000',oraclePx:String(c[1]),premium:'0.0002'}})]);
      }
      return J({});
    }
    if(url.indexOf('ticker/24hr')>=0) return J(coins.map(function(c){
      return{symbol:c[0]+'USDT',lastPrice:String(c[1]),priceChangePercent:String(c[2]),
      quoteVolume:String(c[3]),highPrice:String(c[1]*1.05),lowPrice:String(c[1]*0.95),prevClosePrice:String(c[1])}}));
    if(url.indexOf('okx.com')>=0){var swap=url.indexOf('SWAP')>=0;
      return J({code:'0',data:coins.map(function(c){return{instId:c[0]+(swap?'-USDT-SWAP':'-USDT'),
      last:String(c[1]),open24h:String(c[1]/(1+c[2]/100)),volCcy24h:String(c[3]/c[1]),
      high24h:String(c[1]*1.05),low24h:String(c[1]*0.95)}})});}
    if(url.indexOf('bybit.com')>=0) return J({retCode:0,result:{list:coins.map(function(c){
      return{symbol:c[0]+'USDT',lastPrice:String(c[1]),price24hPcnt:String(c[2]/100),
      turnover24h:String(c[3]),highPrice24h:String(c[1]*1.05),lowPrice24h:String(c[1]*0.95)}})}});
    return of.apply(this,arguments);
  };
})();
`;

      await S('Page.addScriptToEvaluateOnNewDocument', { source: mock });
      await S('Page.navigate', { url: pageUrl });
      await loaded;
      await sleep(WAIT_MS); // let live data / charts render
      const evalRes = await S('Runtime.evaluate', {
        expression: `JSON.stringify({title:document.title,ready:document.readyState,
          scrollH:document.documentElement.scrollHeight,
          bodyTextLen:(document.body?document.body.innerText.length:0)})`,
        returnByValue: true });
      const info = JSON.parse(evalRes.result.value || '{}');
      const states = vp.mobile ? [
        ['market', "document.querySelector('[data-mtab=market]').click()"],
        ['chart', "document.querySelector('[data-mtab=chart]').click()"],
        ['smart', "document.querySelector('[data-mtab=smart]').click()"],
        ['order', "document.querySelector('[data-mtab=order]').click()"],
        ['mine', "document.querySelector('[data-mtab=mine]').click()"],
        ['ai-detail', "document.querySelector('[data-mtab=market]').click();setTimeout(function(){var a=document.querySelector('.s-ai');if(a)a.click()},300)"],
        ['search', "var i=document.getElementById('globalSearch');i.focus();i.value='比特币';i.dispatchEvent(new Event('input',{bubbles:true}))"],
        ['help', "document.getElementById('mineGoHelp')?document.getElementById('mineGoHelp').click():document.getElementById('btnHelpTop').click()"],
        ['agent', "document.getElementById('agentFab').click()"],
      ] : [
        ['terminal', "document.querySelector('[data-view=terminal]').click()"],
        ['smart', "document.querySelector('[data-view=smart]').click()"],
        ['news', "document.querySelector('[data-view=news]').click()"],
        ['search', "document.querySelector('[data-view=terminal]').click();var i=document.getElementById('globalSearch');i.focus();i.value='比特币';i.dispatchEvent(new Event('input',{bubbles:true}))"],
        ['order', "document.querySelector('[data-btab=order]').click()"],
        ['help', "document.getElementById('btnHelpTop').click()"],
        ['settings', "document.getElementById('btnSettings').click()"],
        ['agent', "document.getElementById('btnAgent').click()"],
      ];
      for (const [name, expr] of states) {
        await S('Runtime.evaluate', { expression: `(function(){try{${expr}}catch(e){} return 1})()`, returnByValue: true });
        await sleep(name === 'search' ? 900 : 550);
        const shot = await S('Page.captureScreenshot', { format: 'png', fromSurface: true });
        const file = path.join(OUT_DIR, `audit-${vp.name}-${name}.png`);
        fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
        console.log(`[${vp.name}-${name}] ${file}`);
        report.viewports.push({ ...vp, file, sizeKb: 0, ...info });
        await S('Runtime.evaluate', { expression:
          "document.querySelectorAll('#helpModal.open,#agentDrawer.open,#settingsDrawer.open,#aiDetailModal.open').forEach(function(e){e.classList.remove('open')});var m=document.getElementById('drawerMask');if(m)m.hidden=true;" });
        await sleep(250);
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
  fs.writeFileSync(path.join(OUT_DIR, 'console-report-v31.txt'), lines.join('\n') + '\n');
  fs.writeFileSync(path.join(OUT_DIR, 'console-report-v31.json'), JSON.stringify(report, null, 2));
  console.log(lines.slice(4).join('\n') || 'no console entries');
  console.log(`report: ${path.join(OUT_DIR, 'console-report-v31.txt')}`);
  if (STRICT && errors.length) { console.error(`STRICT: ${errors.length} JS/network errors`); process.exit(1); }
}

main().catch((e) => { console.error('ERROR:', e.message); process.exit(2); });
