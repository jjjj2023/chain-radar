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
 * written to <out>/console-report-v328.txt (+ .json). Exit code is 0 when both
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
        try{localStorage.setItem('chainradar.onboard.v319',JSON.stringify({doneAt:1}));
        localStorage.setItem('chainradar.ui.v2',JSON.stringify({symbol:'BTC',period:'1h'}))}catch(e){}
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
      const scenarios = [
        ['chart-labels', `(function(){ var sk=document.getElementById('onboardSkip'); if(sk) sk.click();
          var t=document.querySelector('[data-mtab="chart"]'); if(t) t.click();
          var host=document.getElementById('chartEl1');
          var ov=document.createElement('div'); ov.id='v328mock';
          ov.style.cssText='position:absolute;inset:0;background:#0d121b;z-index:5';
          host.style.position='relative'; host.appendChild(ov);
          var now=Date.now(), candles=[], price=97000;
          for(var i=0;i<120;i++){var tt=now-(120-i)*3600e3;var o=price;
            price*=1+(Math.sin(i/7)*0.004+(i%5-2)*0.001);
            candles.push({time:tt,open:o,high:Math.max(o,price)*1.002,low:Math.min(o,price)*0.998,close:price,volume:100+i});}
          function mk(i,dir,usd,addr){var c=candles[i];return{time:c.time+1800e3,price:c.close,
            side:dir==='开多'?'buy':'sell',kind:dir==='开多'?'open_long':'open_short',
            dirZh:dir,actionZh:'开仓',sizeUsd:usd,usd:usd,address:addr,coin:'BTC',sz:1};}
          var markers=[mk(70,'开多',1200000,'0xab12cd34ef5678901234567890abcdef1234cd34'),
            mk(78,'开空',850000,'0x1111111111111111111111111111111111112222'),
            mk(86,'开多',2300000,'0x9999888877776666555544443333222211110000'),
            mk(92,'开空',640000,'0x555544443333222211110000ffffeeeedddd'),
            mk(100,'开多',1750000,'0x1234567890abcdef1234567890abcdef12345678'),
            mk(108,'开空',980000,'0xabcdefabcdefabcdefabcdefabcdefabcdefabcd'),
            mk(114,'开多',3100000,'0x77776666555544443333222211110000aaaabbbb')];
          var ch=ChartEngine.create(ov,{symbol:'BTC',cnColors:true});
          ch.setData(candles,markers);
          return 'ver='+document.body.innerText.includes('v3.28')+' mock=labels overflow='+(document.documentElement.scrollWidth>369); })()`],
        ['klineopt-log', `(function(){ var ov=document.getElementById('v328mock'); if(ov) ov.remove();
          var b=document.getElementById('btnKlineOpt'); if(b) b.click();
          var txt=document.body.innerText;
          return 'shadow='+txt.includes('Kronos + LightGBM 影子模型')+' lgbm='+txt.includes('LightGBM 本地真跑')+' log='+txt.includes('聪明钱标注日志')+' hash='+txt.includes('哈希链')+
            ' alertToggle='+!!document.getElementById('chkSmartOpenAlert')+
            ' overflow='+(document.documentElement.scrollWidth>369); })()`],
      ];
      for (const [name, expr] of scenarios) {
        const rr = await S('Runtime.evaluate', { expression: expr, returnByValue: true });
        console.log('[' + vp.name + '-' + name + ']', String(rr.result && rr.result.value).slice(0, 300));
        await sleep(2500);
        const shot = await S('Page.captureScreenshot', { format: 'png', fromSurface: true });
        const file = path.join(OUT_DIR, `v328-${vp.name}-${name}-${vp.width}x${vp.height}.png`);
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
  fs.writeFileSync(path.join(OUT_DIR, 'console-report-v328.txt'), lines.join('\n') + '\n');
  fs.writeFileSync(path.join(OUT_DIR, 'console-report-v328.json'), JSON.stringify(report, null, 2));
  console.log(lines.slice(4).join('\n') || 'no console entries');
  console.log(`report: ${path.join(OUT_DIR, 'console-report-v328.txt')}`);
  if (STRICT && errors.length) { console.error(`STRICT: ${errors.length} JS/network errors`); process.exit(1); }
}

main().catch((e) => { console.error('ERROR:', e.message); process.exit(2); });
