const { app, BrowserWindow, Menu, shell, dialog, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const https = require('https');
const crypto = require('crypto');
const MDL = require('./model-dl.js'); /* v3.56 下载地址优化纯逻辑 */

/* v3.32 Windows 通知身份：不设 AppUserModelId 时系统通知头显示
   electron.app.Electron；设成与 appId 一致后显示「链上雷达」。 */
if (process.platform === 'win32') app.setAppUserModelId('com.chen.chainradar');

if (!app.requestSingleInstanceLock()) { app.quit(); }
else {
  let win = null;
  function createWindow() {
    win = new BrowserWindow({
      width: 1600, height: 1000, minWidth: 1024, minHeight: 640,
      title: '链上雷达 ChainRadar',
      icon: path.join(__dirname, 'icon.png'),
      backgroundColor: '#0b0e13',
      autoHideMenuBar: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, /* v3.32 最小化常驻提醒不停摆 */
        preload: path.join(__dirname, 'preload.js') }
    });
    win.maximize();
    win.loadFile(path.join(__dirname, 'app', 'index.html'));
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (e, url) => {
      if (!url.startsWith('file://')) { e.preventDefault(); shell.openExternal(url); }
    });
    win.on('close', (e) => {
      const r = dialog.showMessageBoxSync(win, {
        type: 'question', buttons: ['退出', '取消'], defaultId: 1, cancelId: 1,
        title: '链上雷达', message: '确定要退出链上雷达吗？',
        detail: '退出后常驻分析与提醒将停止。'
      });
      if (r !== 0) e.preventDefault();
    });
    win.on('closed', () => { win = null; });
    /* v3.39 渲染崩溃自愈：旧版崩溃后原地 reload，portable 临时解压文件
       若已被清理/拦截，css/js 子资源加载失败，界面变无样式崩坏图。
       现在页面已单文件内联（无子资源），崩溃时整体 relaunch 重新解压，
       10分钟内最多3次防死循环，原因记 userData/crash.log 供排查。 */
    function crashGuard() {
      const f = path.join(app.getPath('userData'), 'crash-guard.json');
      let rec = { times: [] };
      try { rec = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) {}
      const now = Date.now();
      rec.times = (rec.times || []).filter(t => now - t < 600000);
      rec.times.push(now);
      try {
        fs.mkdirSync(app.getPath('userData'), { recursive: true });
        fs.writeFileSync(f, JSON.stringify(rec));
      } catch (e) {}
      return rec.times.length <= 3;
    }
    function logCrash(kind, detail) {
      try {
        fs.mkdirSync(app.getPath('userData'), { recursive: true });
        fs.appendFileSync(path.join(app.getPath('userData'), 'crash.log'),
          new Date().toISOString() + ' ' + kind + ' ' + detail + '\n');
      } catch (e) {}
    }
    win.webContents.on('render-process-gone', (e, details) => {
      logCrash('render-process-gone', JSON.stringify(details || {}));
      if (crashGuard()) { app.relaunch(); app.exit(0); }
      else if (win && !win.isDestroyed()) win.webContents.reload();
    });
    win.webContents.on('did-fail-load', (e, code, desc, url, isMainFrame) => {
      if (!isMainFrame || code === -3) return; /* -3 是主动取消导航 */
      logCrash('did-fail-load', code + ' ' + desc + ' ' + url);
      if (crashGuard()) { app.relaunch(); app.exit(0); }
    });
  }
  const menu = Menu.buildFromTemplate([
    { label: '文件', submenu: [
      { label: '刷新数据页面', accelerator: 'CmdOrCtrl+R', click: () => win && win.webContents.reload() },
      { type: 'separator' },
      { label: '退出', accelerator: 'Alt+F4', click: () => app.quit() }
    ]},
    { label: '视图', submenu: [
      { label: '放大', accelerator: 'CmdOrCtrl+=', click: () => win && win.webContents.setZoomLevel(win.webContents.getZoomLevel() + 0.5) },
      { label: '缩小', accelerator: 'CmdOrCtrl+-', click: () => win && win.webContents.setZoomLevel(win.webContents.getZoomLevel() - 0.5) },
      { label: '恢复缩放', accelerator: 'CmdOrCtrl+0', click: () => win && win.webContents.setZoomLevel(0) },
      { label: '全屏', accelerator: 'F11', click: () => win && win.setFullScreen(!win.isFullScreen()) }
    ]},
    { label: '帮助', submenu: [
      { label: '关于链上雷达', click: () => dialog.showMessageBox(win, { title: '关于', message: '链上雷达 ChainRadar v3.39', detail: '专业交易终端 + 智能分析。数据来自公开接口，不保证盈利，非投资建议。' }) }
    ]}
  ]);
  /* v3.32 系统通知点击：渲染层跳K线前先把窗口恢复/显示/置前 */
  ipcMain.on('cr-focus-window', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    win.flashFrame(false);
  });

  /* ── v3.32 本地模型中心：配置检测 + 自选下载（国内/国外优选源）──
     下载目录 userData/models/<id>/；.part 断点续传（Range）；
     只允许官方/镜像域名，防渲染层传任意URL落盘。 */
  /* v3.36 优选名单按域名后缀放行：hf-mirror/HuggingFace 的 LFS 大文件会
     302 跳到 *.cdn.hf.co（如 us.aws.cdn.hf.co、eu.aws.cdn.hf.co）、
     cas-bridge.xethub.hf.co 等 CDN，旧名单只写单个主机名导致大模型
     全部「下载域名不在优选名单」。hf.co 后缀覆盖全部 HF 官方 CDN；
     modelscope 另加其官方 OSS 桶主机名。仍只放行这几家，不放任意URL。 */
  const MODEL_HOSTS = ['huggingface.co', 'hf.co', 'hf-mirror.com', 'modelscope.cn',
    'modelscope.oss-cn-beijing.aliyuncs.com'];
  let modelDlAbort = null;
  const modelDlGuard = MDL.createDownloadGuard(); /* v3.59 单活动下载守卫 */
  function modelProgress(p) {
    if (win && !win.isDestroyed()) win.webContents.send('cr-model-progress', p);
  }
  /* ── v3.36 模型下载路径：自动寻找大容量固态 / 手动配置 / 更新自动找回 ──
     持久化三保险：①userData/model-dir.json（更新exe不丢，同appId）
     ②模型文件夹内标记 .chainradar-models.json（userData被清也能扫盘找回）
     ③启动/打开模型中心自动扫各盘根目录标记与已知文件夹名。 */
  const { execFile } = require('child_process');
  const MODEL_MARKER = '.chainradar-models.json';
  const MODEL_DIR_NAMES = ['ChainRadarModels', '链上雷达模型', 'ChainRadar-Models'];
  function modelCfgPath() { return path.join(app.getPath('userData'), 'model-dir.json'); }
  function readModelCfg() {
    try { return JSON.parse(fs.readFileSync(modelCfgPath(), 'utf8')); } catch (e) { return null; }
  }
  function writeModelCfg(dir, mode) {
    try {
      fs.mkdirSync(app.getPath('userData'), { recursive: true });
      fs.writeFileSync(modelCfgPath(), JSON.stringify(
        { dir, mode: mode || 'auto', updatedAt: new Date().toISOString() }, null, 2));
    } catch (e) {}
    try {
      fs.mkdirSync(dir, { recursive: true });
      const marker = path.join(dir, MODEL_MARKER);
      if (!fs.existsSync(marker)) fs.writeFileSync(marker, JSON.stringify(
        { app: 'ChainRadar', kind: 'local-models', createdAt: new Date().toISOString() }, null, 2));
    } catch (e) {}
  }
  function driveRoots() {
    if (process.platform !== 'win32') return ['/'];
    const roots = [];
    for (let c = 67; c <= 90; c++) { /* C..Z */
      const r = String.fromCharCode(c) + ':\\';
      try { if (fs.existsSync(r)) roots.push(r); } catch (e) {}
    }
    return roots;
  }
  function driveInfo(root) {
    let freeGB = null, totalGB = null;
    try {
      const s = fs.statfsSync(root);
      freeGB = Math.round(s.bavail * s.bsize / 1073741824 * 10) / 10;
      totalGB = Math.round(s.blocks * s.bsize / 1073741824 * 10) / 10;
    } catch (e) {}
    return { root, letter: root.slice(0, 2), freeGB, totalGB, media: '未知' };
  }
  let mediaCache = null;
  function detectMedia() {
    if (mediaCache) return Promise.resolve(mediaCache);
    if (process.platform !== 'win32') { mediaCache = {}; return Promise.resolve(mediaCache); }
    const ps = "Get-Partition | Where-Object DriveLetter | ForEach-Object { " +
      "$d = Get-Disk -Number $_.DiskNumber; " +
      "$p = Get-PhysicalDisk | Where-Object DeviceId -eq $d.Number; " +
      "\"$($_.DriveLetter):$($p.MediaType)\" }";
    return new Promise((resolve) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps],
        { timeout: 8000, windowsHide: true }, (err, stdout) => {
          const map = {};
          if (!err && stdout) String(stdout).split(/\r?\n/).forEach(line => {
            const m = line.trim().match(/^([A-Z]):(.+)$/i);
            if (m) map[m[1].toUpperCase() + ':'] = /SSD/i.test(m[2]) ? 'SSD固态'
              : /HDD/i.test(m[2]) ? 'HDD机械' : m[2].trim();
          });
          mediaCache = map; resolve(map);
        });
    });
  }
  async function scanDrives() {
    const media = await detectMedia();
    return driveRoots().map(r => {
      const d = driveInfo(r);
      if (media[d.letter]) d.media = media[d.letter];
      return d;
    });
  }
  function hasModels(dir) {
    try {
      if (fs.existsSync(path.join(dir, MODEL_MARKER))) return true;
      return fs.readdirSync(dir, { withFileTypes: true })
        .some(e => e.isDirectory() && fs.readdirSync(path.join(dir, e.name))
          .some(f => /\.(gguf|safetensors)$/i.test(f)));
    } catch (e) { return false; }
  }
  function findExistingModelDir() {
    const cfg = readModelCfg();
    if (cfg && cfg.dir && fs.existsSync(cfg.dir)) return { dir: cfg.dir, mode: cfg.mode || 'saved', found: 'saved' };
    for (const root of driveRoots()) {
      for (const name of MODEL_DIR_NAMES) {
        const dir = path.join(root, name);
        if (fs.existsSync(dir) && hasModels(dir)) return { dir, mode: 'found', found: 'scan' };
      }
    }
    const legacy = path.join(app.getPath('userData'), 'models');
    if (fs.existsSync(legacy) && hasModels(legacy)) return { dir: legacy, mode: 'legacy', found: 'legacy' };
    return null;
  }
  async function recommendModelDir() {
    const drives = await scanDrives();
    const usable = drives.filter(d => d.freeGB == null || d.freeGB >= 10);
    const pool = usable.length ? usable : drives;
    /* 排序：固态优先 > 可用空间大 > 非C盘优先（C盘常小且重装易丢） */
    const scored = pool.slice().sort((a, b) => {
      const sa = (/SSD/.test(a.media) ? 2 : 0) + (a.letter !== 'C:' ? 1 : 0);
      const sb = (/SSD/.test(b.media) ? 2 : 0) + (b.letter !== 'C:' ? 1 : 0);
      if (sb !== sa) return sb - sa;
      return (b.freeGB || 0) - (a.freeGB || 0);
    });
    const best = scored[0] || { root: app.getPath('userData') + path.sep, letter: '', freeGB: null, media: '未知' };
    return { dir: path.join(best.root, 'ChainRadarModels'), drive: best, drives };
  }
  async function resolveModelDir(create) {
    const existing = findExistingModelDir();
    if (existing) { writeModelCfg(existing.dir, existing.mode); return existing; }
    const rec = await recommendModelDir();
    if (create !== false) writeModelCfg(rec.dir, 'auto');
    return { dir: rec.dir, mode: 'auto', found: 'recommended', drive: rec.drive };
  }
  function modelDirEntries(dir) {
    const out = {};
    try {
      /* v3.59: 跳过 .trash-* 删除回收站目录；只有主权重文件存在才算已安装，
         只有 config.json 等小文件不自动启用 */
      fs.readdirSync(dir, { withFileTypes: true })
        .filter(e => e.isDirectory() && !e.name.startsWith('.')).forEach(e => {
        let bytes = 0, files = 0; const names = [];
        try {
          fs.readdirSync(path.join(dir, e.name)).forEach(f => {
            if (/\.part$/i.test(f)) return;
            try { const sz = fs.statSync(path.join(dir, e.name, f)).size;
              if (sz > 0) { bytes += sz; files++; names.push(f); } } catch (err) {}
          });
        } catch (err) {}
        if (files && MDL.hasMainWeight(names))
          out[e.name] = { files, sizeMB: Math.round(bytes / 1048576) };
      });
    } catch (e) {}
    return out;
  }
  async function modelDirStatus(extra) {
    const cur = await resolveModelDir(true);
    const drives = await scanDrives();
    const letter = cur.dir.slice(0, 2).toUpperCase();
    const drive = drives.find(d => d.letter.toUpperCase() === letter) || null;
    return Object.assign({ ok: true, dir: cur.dir, mode: cur.mode, found: cur.found,
      drive, drives, installed: modelDirEntries(cur.dir) }, extra || {});
  }
  ipcMain.handle('cr-model-dir-get', async () => modelDirStatus());
  ipcMain.handle('cr-model-dir-auto', async () => {
    const existing = findExistingModelDir();
    if (existing && existing.found !== 'legacy') {
      writeModelCfg(existing.dir, existing.mode);
      return modelDirStatus({ note: '已自动找到已有模型文件夹，不用重新下载。' });
    }
    const rec = await recommendModelDir();
    writeModelCfg(rec.dir, 'auto');
    return modelDirStatus({ note: '已自动选大容量固态优先的盘：' + rec.dir });
  });
  ipcMain.handle('cr-model-dir-pick', async () => {
    const cur = await resolveModelDir(true);
    const r = await dialog.showOpenDialog(win, { title: '选择模型下载文件夹（建议大容量固态硬盘）',
      defaultPath: cur.dir, properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths.length) return modelDirStatus({ canceled: true });
    writeModelCfg(r.filePaths[0], 'manual');
    return modelDirStatus({ note: '已手动配置，更新软件后自动找回这个文件夹。' });
  });
  ipcMain.handle('cr-model-dir-set', async (event, req) => {
    const dir = String((req && req.dir) || '').trim();
    if (!dir || !path.isAbsolute(dir)) throw new Error('请填完整路径，如 D:\\ChainRadarModels');
    fs.mkdirSync(dir, { recursive: true });
    writeModelCfg(dir, 'manual');
    return modelDirStatus({ note: '路径已保存，更新软件后自动找回。' });
  });
  ipcMain.handle('cr-model-dir-open', async () => {
    const cur = await resolveModelDir(true);
    fs.mkdirSync(cur.dir, { recursive: true });
    const err = await shell.openPath(cur.dir);
    if (err) throw new Error(err);
    return { ok: true, dir: cur.dir };
  });

  ipcMain.handle('cr-sys-info', async () => {
    let gpu = '';
    try {
      const info = await app.getGPUInfo('complete');
      const dev = (info && info.gpuDevice && info.gpuDevice[0]) || {};
      gpu = String(dev.deviceString || dev.driverVendor || '');
      if (!gpu && info && info.auxAttributes) {
        gpu = String(info.auxAttributes.glRenderer || '');
      }
    } catch (e) { /* GPU信息拿不到不编造，渲染层WebGL兜底 */ }
    let driver = '', vramGB = null;
    if (process.platform === 'win32') {
      try {
        const ps = "Get-CimInstance Win32_VideoController | Sort-Object AdapterRAM -Descending | " +
          "Select-Object -First 1 Name,DriverVersion,AdapterRAM | ConvertTo-Json -Compress";
        const out = await new Promise((resolve) => {
          execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps],
            { timeout: 8000, windowsHide: true }, (err, stdout) => resolve(err ? '' : stdout));
        });
        const v = JSON.parse(String(out || '{}'));
        if (v.Name && !gpu) gpu = String(v.Name);
        driver = String(v.DriverVersion || '');
        if (v.AdapterRAM) vramGB = Math.round(v.AdapterRAM / 1073741824 * 10) / 10;
      } catch (e) { /* 驱动拿不到标未知，不编造 */ }
    }
    const cpus = os.cpus();
    /* v3.59: AdapterRAM uint32 上限约4GB，1080Ti(11GB)常上报4GB；
       明显低于型号已知显存时按已知值校正并标注估算 */
    const vc = MDL.correctVram(gpu, vramGB);
    return { cores: cpus.length, cpu: cpus[0] ? cpus[0].model.trim() : '',
      ramGB: Math.round(os.totalmem() / 1073741824),
      platform: process.platform, arch: process.arch, gpu: gpu, driver,
      vramGB: vc.vramGB, vramEstimated: vc.estimated, vramReportedGB: vc.reportedGB };
  });
  function downloadOne(url, dest, onPct, signal, depth) {
    return new Promise((resolve, reject) => {
      if ((depth || 0) > 10) return reject(new Error('下载跳转次数过多'));
      let u;
      try { u = new URL(url); } catch (e) { return reject(new Error('下载地址无效')); }
      if (u.protocol !== 'https:' || !MODEL_HOSTS.some(h => u.hostname === h || u.hostname.endsWith('.' + h))) {
        return reject(new Error('下载域名不在优选名单：' + u.hostname));
      }
      const part = dest + '.part';
      let have = 0;
      try { have = fs.statSync(part).size; } catch (e) {}
      const headers = { 'User-Agent': 'ChainRadar/3.39' };
      if (have > 0) headers.Range = 'bytes=' + have + '-';
      const req = https.get(u, { headers }, (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume();
          return resolve(downloadOne(new URL(res.headers.location, u).href, dest, onPct, signal, (depth || 0) + 1));
        }
        if (res.statusCode === 416 && have > 0) { /* 已下完 */
          fs.renameSync(part, dest); return resolve(dest);
        }
        if (res.statusCode !== 200 && res.statusCode !== 206) {
          res.resume();
          return reject(new Error('HTTP ' + res.statusCode));
        }
        const append = res.statusCode === 206 && have > 0;
        const total = append
          ? have + (parseInt(res.headers['content-length'] || '0', 10) || 0)
          : (parseInt(res.headers['content-length'] || '0', 10) || 0);
        let got = append ? have : 0;
        const ws = fs.createWriteStream(part, { flags: append ? 'a' : 'w' });
        const t0 = Date.now(); let winBytes = 0, winT = Date.now(), lastData = Date.now();
        const stallTimer = setInterval(() => {
          if (signal && signal.hasFallback && Date.now() - lastData >= 20000) {
            clearInterval(stallTimer); req.destroy(new Error('速度太慢/停滞，自动切换地址续传'));
          }
        }, 5000);
        res.on('data', (chunk) => {
          got += chunk.length; winBytes += chunk.length; lastData = Date.now();
          const now = Date.now();
          if (now - winT >= 2000) {
            const bps = Math.round(winBytes / (now - winT) * 1000);
            if (signal && signal.hasFallback &&
                MDL.shouldSwitchSlow({ hasFallback: true, gotBytes: got, recentBps: bps, stallMs: 0 })) {
              clearInterval(stallTimer); req.destroy(new Error('速度太慢，自动切换地址续传')); return;
            }
            if (onPct) onPct({ pct: total > 0 ? Math.min(99, Math.floor(got / total * 100)) : null,
              got, total, bps, host: u.hostname, eta: MDL.etaText(got, total, bps),
              speed: MDL.speedText(bps) });
            winBytes = 0; winT = now;
          } else if (total > 0 && onPct) onPct(Math.min(99, Math.floor(got / total * 100)));
        });
        res.on('end', () => clearInterval(stallTimer));
        res.pipe(ws);
        ws.on('finish', () => {
          ws.close(() => {
            try { fs.renameSync(part, dest); resolve(dest); }
            catch (e) { reject(e); }
          });
        });
        ws.on('error', reject);
        res.on('error', reject);
      });
      req.on('error', reject);
      if (signal) {
        signal.onabort = () => { req.destroy(new Error('已取消')); };
      }
    });
  }
  /* ── v3.36 自动搜索有效地址：候选地址并行探测（Range 0-0 只测通不下文件），
     通的按响应快慢排序下载，失败自动换下一个；上次成功的域名记住优先。
     探测失败不等于不能下（个别源拒 Range），全灭时仍按原顺序真下。 ── */
  function hostAllowed(u) {
    return u.protocol === 'https:' &&
      MODEL_HOSTS.some(h => u.hostname === h || u.hostname.endsWith('.' + h));
  }
  function probeOne(url, depth) {
    return new Promise((resolve) => {
      const t0 = Date.now();
      let u;
      try { u = new URL(url); } catch (e) { return resolve({ url, ok: false, ms: 0, error: '地址无效' }); }
      if (!hostAllowed(u)) return resolve({ url, ok: false, ms: 0, error: '域名不在优选名单：' + u.hostname });
      if ((depth || 0) > 10) return resolve({ url, ok: false, ms: Date.now() - t0, error: '跳转次数过多' });
      const req = https.get(u, { headers: { 'User-Agent': 'ChainRadar/3.56', Range: 'bytes=0-262143' } }, (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume();
          return resolve(probeOne(new URL(res.headers.location, u).href, (depth || 0) + 1)
            .then(r => ({ url, ok: r.ok, ms: Date.now() - t0, status: r.status, finalHost: r.finalHost, error: r.error })));
        }
        const okStatus = res.statusCode === 200 || res.statusCode === 206;
        let sampled = 0;
        res.on('data', (c) => { sampled += c.length;
          if (sampled >= 262144) req.destroy(); });
        res.on('end', () => { const ms = Math.max(1, Date.now() - t0);
          resolve({ url, ok: okStatus, ms, status: res.statusCode,
            bytesPerSec: Math.round(sampled / ms * 1000),
            finalHost: u.hostname, error: okStatus ? null : 'HTTP ' + res.statusCode }); });
        res.on('error', () => { const ms = Math.max(1, Date.now() - t0);
          resolve({ url, ok: okStatus && sampled > 0, ms, status: res.statusCode,
            bytesPerSec: Math.round(sampled / ms * 1000), finalHost: u.hostname,
            error: okStatus ? null : 'HTTP ' + res.statusCode }); });
      });
      req.setTimeout(8000, () => req.destroy(new Error('探测超时')));
      req.on('error', (e) => resolve({ url, ok: false, ms: Date.now() - t0, error: String((e && e.message) || e) }));
    });
  }
  function modelSourcesPath() { return path.join(app.getPath('userData'), 'model-sources.json'); }
  function readModelSources() {
    try { return JSON.parse(fs.readFileSync(modelSourcesPath(), 'utf8')); } catch (e) { return {}; }
  }
  function rememberModelSource(id, host, bps) {
    try {
      const all = readModelSources(); all[id] = { host, at: Date.now(), bps: bps || null };
      fs.mkdirSync(app.getPath('userData'), { recursive: true });
      fs.writeFileSync(modelSourcesPath(), JSON.stringify(all, null, 2));
    } catch (e) {}
  }
  async function rankCandidates(id, name, urls, source) {
    const uniq = [...new Set(urls.filter(Boolean))];
    if (uniq.length < 2) return uniq;
    modelProgress({ id, file: name, source,
      note: 'AI自动搜索有效地址：正在试 ' + uniq.length + ' 个地址…' });
    const probes = await MDL.mapLimit(uniq, 4, u => probeOne(u)); /* 测速限流并发≤4 */
    let remembered = readModelSources()[id];
    if (typeof remembered === 'string') remembered = { host: remembered, at: 0 };
    const okList = MDL.rankProbes(probes, remembered).filter(p => p.ok);
    if (okList.length) {
      const best = okList[0];
      modelProgress({ id, file: name, source,
        note: '已测速选最快：' + new URL(best.url).hostname + '（' + MDL.speedText(best.bytesPerSec) + '，' + best.ms + 'ms），开始下载；慢了自动切换续传' });
      return okList.map(p => p.url).concat(probes.filter(p => !p.ok).map(p => p.url));
    }
    modelProgress({ id, file: name, source,
      note: '地址探测都没通，按顺序逐个真下试…' });
    return uniq;
  }
  function sha256File(file) {
    return new Promise((resolve, reject) => {
      const h = crypto.createHash('sha256');
      fs.createReadStream(file).on('data', d => h.update(d))
        .on('end', () => resolve(h.digest('hex'))).on('error', reject);
    });
  }
  /* ── v3.36 无病毒校验：只下安全格式；每个大文件下完与官方仓库登记的
     SHA256（HF LFS oid）比对，对不上删掉换地址。无审核魔改版由官方
     API 自动搜索：免登录（非gated）、下载量最高、GGUF、带哈希才下。 ── */
  const MODEL_EXT_OK = /\.(gguf|safetensors|json|txt)$/i;
  function fetchJson(url, depth) {
    return new Promise((resolve, reject) => {
      let u;
      try { u = new URL(url); } catch (e) { return reject(new Error('地址无效')); }
      if (!hostAllowed(u)) return reject(new Error('域名不在优选名单：' + u.hostname));
      if ((depth || 0) > 5) return reject(new Error('跳转次数过多'));
      const req = https.get(u, { headers: { 'User-Agent': 'ChainRadar/3.39', Accept: 'application/json' } }, (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume();
          return resolve(fetchJson(new URL(res.headers.location, u).href, (depth || 0) + 1));
        }
        if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', d => { body += d; if (body.length > 5 * 1024 * 1024) req.destroy(new Error('响应过大')); });
        res.on('end', () => { try { resolve(JSON.parse(body)); } catch (e) { reject(new Error('官方接口返回无法解析')); } });
        res.on('error', reject);
      });
      req.setTimeout(12000, () => req.destroy(new Error('官方接口超时')));
      req.on('error', reject);
    });
  }
  const treeCache = {};
  async function repoTree(repo) {
    if (treeCache[repo]) return treeCache[repo];
    const bases = ['https://hf-mirror.com', 'https://huggingface.co'];
    let lastErr = null;
    for (const b of bases) {
      try {
        const tree = await fetchJson(b + '/api/models/' + repo + '/tree/main?recursive=true');
        if (Array.isArray(tree)) { treeCache[repo] = tree; return tree; }
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error('查不到官方文件清单');
  }
  async function expectedHash(f) {
    if (f.sha256) return String(f.sha256).toLowerCase();
    if (!f.repo || !f.path) return null;
    const tree = await repoTree(f.repo);
    const entry = tree.find(e => e && e.path === f.path);
    return entry && entry.lfs && entry.lfs.oid ? String(entry.lfs.oid).toLowerCase() : null;
  }
  /* v3.59: 官方模式不加 abliterated 过滤（且排除无审核仓）；大小上限按
     预期 sizeMB*1.5（9B 5.3GB/Qwen4 23-37GB 不再被 4.5GB 硬卡）；
     分片组必须齐全才下，缺片明确报错。返回文件数组。 */
  async function findSearchModel(id, search, source, expectedSizeMB, official) {
    let query = String(search.query || 'Qwen3-4B abliterated GGUF');
    if (official) query = query.replace(/\s*(abliterated|uncensored)\s*/gi, ' ').trim();
    const q = encodeURIComponent(query);
    const pattern = String(search.filePattern || 'Q4_K_M');
    modelProgress({ id, source, note: official
      ? '正在白名单可信发布者中搜索官方版（免登录GGUF、带哈希、下载量优先）…'
      : '正在白名单可信发布者中搜索无审核/低限制版（免登录GGUF、带哈希、下载量优先）…' });
    let models = null, lastErr = null;
    for (const b of ['https://hf-mirror.com', 'https://huggingface.co']) {
      try {
        const r = await fetchJson(b + '/api/models?search=' + q + '&sort=downloads&direction=-1&limit=30');
        if (Array.isArray(r) && r.length) { models = r; break; }
      } catch (e) { lastErr = e; }
    }
    if (!models) throw lastErr || new Error(official
      ? '没搜到官方版，请重试或切换下载源' : '没搜到低限制版，请一键切换官方备选');
    const ranked = models
      .filter(m => m && m.id && !m.gated && MDL.repoAllowed(m.id, official))
      .sort((a, b) => (b.downloads || 0) - (a.downloads || 0));
    let incompleteErr = null;
    for (const m of ranked.slice(0, 6)) {
      try {
        const tree = await repoTree(m.id);
        const pick = MDL.pickGgufSet(tree, pattern, expectedSizeMB);
        if (!pick) continue;
        if (pick.incomplete) {
          incompleteErr = new Error('找到的模型是分片版但分片不完整（共' + pick.total +
            '片、仓库只有第' + pick.have.join('/') + '片），不下残缺版；请重试或切换官方备选');
          continue; /* 先试其他仓库有没有完整版 */
        }
        modelProgress({ id, source, note: '已找到' + (official ? '官方版' : '低限制版') +
          '（白名单发布者）：' + m.id + '（下载量 ' + (m.downloads || 0) + '，' +
          (pick.sharded ? '分片共' + pick.files.length + '片全下，' : '') +
          '约' + (pick.totalBytes / 1073741824).toFixed(1) + 'GB），下完逐个校验SHA256哈希' });
        return pick.files.map(e => ({ name: path.basename(e.path), repo: m.id, path: e.path,
          sha256: String(e.lfs.oid).toLowerCase(),
          candidates: ['https://hf-mirror.com/' + m.id + '/resolve/main/' + e.path,
            'https://huggingface.co/' + m.id + '/resolve/main/' + e.path] }));
      } catch (e) { /* 这个仓库查不到就试下一个 */ }
    }
    if (incompleteErr) throw incompleteErr;
    throw new Error(official
      ? '白名单发布者中没找到带哈希的官方GGUF，请重试或切换下载源'
      : '白名单发布者中没找到带哈希的低限制GGUF，不收不明魔改；请一键切换官方备选');
  }
  ipcMain.handle('cr-model-download', async (event, req) => {
    const id = String((req && req.id) || '').replace(/[^a-z0-9-]/gi, '');
    let files = Array.isArray(req && req.files) ? req.files : [];
    if (!id || (!files.length && !req.search)) throw new Error('模型参数无效');
    const base = (await resolveModelDir(true)).dir;
    const dir = path.join(base, id);
    fs.mkdirSync(dir, { recursive: true });
    const source = req.source === 'intl' ? 'intl' : (req.source === 'auto' ? 'auto' : 'cn');
    /* v3.59 并发防重：同时只下一个模型，同模型连点/多勾选并发都会写坏
       同一 .part；第二个明确报错，等当前下完或先取消 */
    if (!modelDlGuard.tryAcquire(id)) {
      const busy = modelDlGuard.activeId();
      const err = new Error('已有模型正在下载（' + busy + '），请等它下完或先点「取消下载」，不能同时下两个');
      modelProgress({ id, done: true, error: err.message, source });
      throw err;
    }
    const signal = { onabort: null, cancelled: false };
    modelDlAbort = signal;
    try {
      if (!files.length && req.search) {
        const official = typeof req.official === 'boolean' ? req.official
          : typeof req.search.official === 'boolean' ? req.search.official
          : !/abliterated|uncensored/i.test(String(req.search.query || ''));
        files = await findSearchModel(id, req.search, source,
          Number(req.sizeMB) || 0, official);
      }
      for (const f of files) {
        if (signal.cancelled) throw new Error('已取消');
        const name = path.basename(String(f.name || 'model.bin'));
        if (!MODEL_EXT_OK.test(name)) throw new Error('为防病毒拒绝下载非模型格式文件：' + name);
        const dest = path.join(dir, name);
        if (fs.existsSync(dest) && fs.statSync(dest).size > 0) {
          /* v3.59 已有文件不无条件跳过：主权重先校验哈希，
             对不上删掉重下；拿不到哈希明确失败，不算校验通过 */
          if (!MDL.isWeightFile(name)) continue;
          const want0 = await expectedHash(f).catch(() => null);
          if (!want0) throw new Error('已有权重文件 ' + name +
            ' 拿不到官方登记SHA256，无法确认未被篡改，未算校验通过；请联网重试');
          modelProgress({ id, file: name, source, note: '已有文件，正在校验SHA256哈希…' });
          if (await sha256File(dest) === want0) {
            modelProgress({ id, file: name, source, note: '已有文件SHA256校验通过，跳过下载' });
            continue;
          }
          try { fs.unlinkSync(dest); } catch (e) {}
          try { fs.unlinkSync(dest + '.part'); } catch (e) {}
          modelProgress({ id, file: name, source, note: '已有文件哈希对不上，已删除重新下载' });
        }
        const rawUrls = Array.isArray(f.candidates) && f.candidates.length ? f.candidates
          : source === 'intl' ? [f.intl]
          : source === 'auto' ? [f.cn, f.cnAlt, f.intl].filter(Boolean)
          : [f.cn, f.cnAlt].filter(Boolean);
        const urls = await rankCandidates(id, name, rawUrls, source);
        if (signal.cancelled) throw new Error('已取消');
        let ok = false;
        try {
          const dlRes = await MDL.downloadWithFallback(urls, {
            downloadOne: async (url, hasFallback) => {
              signal.hasFallback = hasFallback;
              await downloadOne(url, dest, (st) => {
                if (typeof st === 'number') modelProgress({ id, file: name, pct: st, source });
                else modelProgress({ id, file: name, pct: st.pct, source, host: st.host,
                  speed: st.speed, eta: st.eta,
                  note: '来源 ' + st.host + ' · ' + st.speed + ' · ' + st.eta });
              }, signal);
              const wantSize = f.sizeBytes || null;
              if (wantSize && fs.existsSync(dest) &&
                  Math.abs(fs.statSync(dest).size - wantSize) > 1024) {
                try { fs.unlinkSync(dest); } catch (e) {}
                throw new Error('文件大小对不上，已删除换地址重下');
              }
            },
            verify: async () => {
              if (signal.cancelled) throw new Error('已取消');
              const want = await expectedHash(f).catch(() => null);
              /* v3.59 主权重拿不到哈希不静默放行：删掉未验证文件、明确报错
                 换源重试；config/tokenizer 等小文件无哈希放行（不算权重校验） */
              if (!want) {
                if (MDL.verifyOutcome(name, null, null) === 'missing') {
                  try { fs.unlinkSync(dest); } catch (e) {}
                  try { fs.unlinkSync(dest + '.part'); } catch (e) {}
                  throw new Error('拿不到官方登记SHA256，权重文件 ' + name +
                    ' 不放行，已删除未验证文件；请重试或切换下载源');
                }
                return null;
              }
              modelProgress({ id, file: name, source, note: '下载完成，正在校验SHA256哈希…' });
              const got = await sha256File(dest);
              if (got !== want) {
                try { fs.unlinkSync(dest); } catch (e) {}
                try { fs.unlinkSync(dest + '.part'); } catch (e) {}
                return false;
              }
              modelProgress({ id, file: name, source, note: 'SHA256哈希校验通过，无篡改' });
              return true;
            },
            onEvent: (ev) => {
              if (ev.type === 'switch' && ev.hasNext)
                modelProgress({ id, file: name, source,
                  note: ev.host + ' 失败/太慢（' + ev.error + '），自动切换下一地址断点续传…' });
            }
          });
          rememberModelSource(id, dlRes.host);
          ok = true;
        } catch (e) {
          if (String(e && e.message).includes('已取消')) throw e;
          throw e;
        }
        if (!ok) throw new Error('下载失败');
      }
      if (req.sha256) {
        const main = files.map(f => path.join(dir, path.basename(String(f.name))))
          .find(p => MDL.isWeightFile(p));
        if (!main) throw new Error('指定了SHA256但找不到主权重文件校验，未算校验通过');
        const got = await sha256File(main);
        if (got !== String(req.sha256).toLowerCase()) {
          try { fs.unlinkSync(main); } catch (e) {}
          throw new Error('SHA256校验不一致，已删除该文件，请切国外官方源重下');
        }
      }
      modelProgress({ id, done: true, pct: 100, source });
      return { ok: true, dir };
    } catch (e) {
      modelProgress({ id, done: true, error: String((e && e.message) || e), source });
      throw e;
    } finally {
      if (modelDlAbort === signal) modelDlAbort = null;
      modelDlGuard.release(id);
    }
  });
  ipcMain.on('cr-model-cancel', () => {
    /* v3.59 搜索/测速阶段也能取消（cancelled 标记在各阶段检查），
       不只取消正在传数据的那一个请求 */
    if (modelDlAbort) {
      modelDlAbort.cancelled = true;
      if (modelDlAbort.onabort) modelDlAbort.onabort();
    }
  });
  /* v3.56 删除模型（显眼可撤销）：移到 .trash-<id>-<时间>，撤销移回 */
  ipcMain.handle('cr-model-delete', async (event, req) => {
    const id = String((req && req.id) || '').replace(/[^a-z0-9-]/gi, '');
    if (!id) throw new Error('模型参数无效');
    if (modelDlGuard.activeId() === id) throw new Error('这个模型正在下载，先点「取消下载」再删除');
    const base = (await resolveModelDir(true)).dir;
    const dir = path.join(base, id);
    if (!fs.existsSync(dir)) return { ok: true, note: '本机没有这个模型文件' };
    const trash = path.join(base, '.trash-' + id + '-' + Date.now());
    fs.renameSync(dir, trash);
    return { ok: true, trash, note: '已删除（移到回收站文件夹，可撤销）' };
  });
  ipcMain.handle('cr-model-delete-undo', async (event, req) => {
    const id = String((req && req.id) || '').replace(/[^a-z0-9-]/gi, '');
    if (modelDlGuard.activeId() === id) throw new Error('这个模型正在下载，不能同时撤销删除');
    const trash = String((req && req.trash) || '');
    const base = (await resolveModelDir(true)).dir;
    if (!id || path.dirname(trash) !== base || !path.basename(trash).startsWith('.trash-' + id + '-'))
      throw new Error('撤销参数无效');
    const dir = path.join(base, id);
    if (fs.existsSync(dir)) throw new Error('模型文件夹已存在，不能撤销覆盖');
    fs.renameSync(trash, dir);
    return { ok: true, note: '已撤销删除，模型恢复' };
  });


  /* ── v3.37 随时自动调用本地模型解释 ──
     自动寻找已下载Qwen GGUF + llama.cpp运行时（模型文件夹/runtime、模型文件夹、
     userData/runtime、PATH），找到就常驻启动llama-server在本机127.0.0.1，
     Amani进入/切币/异动/定时自动调用。找不到运行时如实返回原因，渲染层
     自动兜底外部AI/内置模型，不假装本地模型在跑。 */
  const { spawn } = require('child_process');
  const http = require('http');
  let localModelProc = null, localModelReady = null, localModelFile = '', localModelKey = '';
  function walkFiles(dir, depth, out) {
    out = out || []; if (depth < 0) return out;
    try { fs.readdirSync(dir, { withFileTypes: true }).forEach(e => {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walkFiles(p, depth - 1, out); else out.push(p);
    }); } catch (e) {}
    return out;
  }
  async function findLocalGguf() {
    const base = (await resolveModelDir(true)).dir;
    const files = walkFiles(base, 2).filter(f => /\.gguf$/i.test(f) && !/\.part$/i.test(f));
    files.sort((a, b) => (/qwen/i.test(b) - /qwen/i.test(a)) ||
      ((fs.statSync(b).size || 0) - (fs.statSync(a).size || 0)));
    return { base, file: files[0] || '' };
  }
  function findLlamaRuntime(base) {
    const names = process.platform === 'win32'
      ? ['llama-server.exe', 'llama.exe'] : ['llama-server', 'llama'];
    const dirs = [path.join(base, 'runtime'), base,
      path.join(app.getPath('userData'), 'runtime'), app.getPath('userData'),
      path.join(process.env.ProgramFiles || '', 'llama.cpp'),
      path.join(process.env.LOCALAPPDATA || '', 'llama.cpp')];
    for (const d of dirs) for (const n of names) {
      const p = path.join(d, n); if (d && fs.existsSync(p)) return p;
    }
    return '';
  }
  function httpJson(method, urlPath, body, timeoutMs) {
    return new Promise((resolve, reject) => {
      const data = body ? JSON.stringify(body) : null;
      const req = http.request({ host: '127.0.0.1', port: 18137, path: urlPath,
        method, timeout: timeoutMs || 120000,
        headers: Object.assign(data ? { 'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(data) } : {},
          localModelKey ? { Authorization: 'Bearer ' + localModelKey } : {}) }, (res) => {
        let text = ''; res.setEncoding('utf8');
        res.on('data', d => { text += d; });
        res.on('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300)
            return reject(new Error('本地模型HTTP ' + res.statusCode));
          try { resolve(text ? JSON.parse(text) : {}); } catch (e) { resolve({ text }); }
        });
      });
      req.on('timeout', () => req.destroy(new Error('本地模型超时')));
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });
  }
  async function ensureLocalModel() {
    if (localModelReady) return localModelReady;
    localModelReady = (async () => {
      const found = await findLocalGguf();
      if (!found.file) return { ok: false, reason: '本地Qwen未下载，已自动兜底' };
      const runtime = findLlamaRuntime(found.base);
      if (!runtime) return { ok: false,
        reason: 'Qwen已下载但缺llama.cpp运行时，已自动兜底' };
      localModelFile = found.file;
      const isUnified = /llama(\.exe)?$/i.test(runtime);
      localModelKey = crypto.randomBytes(24).toString('hex');
      /* 安全：只监听127.0.0.1、随机API密钥、不带RPC（禁用ggml-rpc-server） */
      const args = (isUnified ? ['serve'] : []).concat([
        '-m', found.file, '--host', '127.0.0.1', '--port', '18137',
        '--api-key', localModelKey,
        '-c', '8192', '-ngl', '99', '--parallel', '1']);
      localModelProc = spawn(runtime, args, { cwd: path.dirname(runtime),
        windowsHide: true, stdio: 'ignore' });
      localModelProc.on('exit', () => { localModelProc = null; localModelReady = null; });
      const deadline = Date.now() + 180000;
      while (Date.now() < deadline) {
        try { await httpJson('GET', '/health', null, 3000); return { ok: true }; }
        catch (e) { await new Promise(r => setTimeout(r, 2000)); }
      }
      return { ok: false, reason: '本地Qwen启动超时，已自动兜底' };
    })();
    const r = await localModelReady;
    if (!r.ok) localModelReady = null;
    return r;
  }
  ipcMain.handle('cr-local-model-explain', async (event, req) => {
    const ready = await ensureLocalModel();
    if (!ready.ok) return ready;
    const data = await httpJson('POST', '/v1/chat/completions', {
      model: 'local-qwen', temperature: 0.3, max_tokens: 700,
      messages: [
        { role: 'system', content: String((req && req.system) || '你是链上雷达Amani，用中文简洁解释，只依据给定数据，不承诺收益。') },
        { role: 'user', content: String((req && req.question) || '解释当前币种和K线') }
      ] }, 180000);
    const text = data && data.choices && data.choices[0] && data.choices[0].message &&
      data.choices[0].message.content;
    return text ? { ok: true, text, source: '本地Qwen模型 · ' + path.basename(localModelFile) }
      : { ok: false, reason: '本地Qwen无返回，已自动兜底' };
  });
  app.on('before-quit', () => { if (localModelProc) localModelProc.kill(); });

  app.whenReady().then(() => { Menu.setApplicationMenu(menu); createWindow(); });
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.on('window-all-closed', () => app.quit());
}
