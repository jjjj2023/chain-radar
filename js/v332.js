/* v3.32 本地模型中心：自动检测电脑配置 -> 推荐 -> 自选下载（国内/国外优选源）
 * 基础程序内置 LightGBM 影子模型（几十KB）；大模型全部可选下载，不塞安装包。
 * 下载走桌面版主进程（进度/取消/断点续传/大小校验），手机/网页版打开官方链接。
 * 模型只作影子证据：下载了不等于启用喊单，验证门不过不影响正式提醒。 */
(function (root) {
  'use strict';
  var VERSION = '3.48';
  var HF = 'https://huggingface.co/', MIRROR = 'https://hf-mirror.com/';
  function hfFiles(repo, names) {
    return names.map(function (n) {
      return { name: n, repo: repo, path: n,
        cn: MIRROR + repo + '/resolve/main/' + n,
        intl: HF + repo + '/resolve/main/' + n };
    });
  }
  var CATALOG = [
    { id: 'lightgbm', name: 'LightGBM 主判断（内置）', role: '做空概率/期望主评分，影子运行中',
      sizeMB: 0, builtin: true, license: '内置', minRamGB: 0, minVramGB: 0, files: [] },
    { id: 'kronos-small', name: 'Kronos-small K线形态', role: 'K线形态特征（影子），普通电脑首选',
      sizeMB: 115, license: 'MIT', minRamGB: 4, minVramGB: 0,
      files: hfFiles('NeoQuasar/Kronos-small', ['model.safetensors', 'config.json'])
        .concat(hfFiles('NeoQuasar/Kronos-Tokenizer-base', ['model.safetensors', 'config.json'])
          .map(function (f) { f.name = 'tokenizer-' + f.name; return f; })) },
    { id: 'kronos-base', name: 'Kronos-base K线形态', role: 'K线形态特征（影子），有独显选它',
      sizeMB: 425, license: 'MIT', minRamGB: 8, minVramGB: 2,
      files: hfFiles('NeoQuasar/Kronos-base', ['model.safetensors', 'config.json'])
        .concat(hfFiles('NeoQuasar/Kronos-Tokenizer-base', ['model.safetensors', 'config.json'])
          .map(function (f) { f.name = 'tokenizer-' + f.name; return f; })) },
    { id: 'chronos-bolt-small', name: 'Chronos-Bolt-small 波动风险', role: '波动/OI/费率区间，定仓位止损',
      sizeMB: 191, license: 'Apache-2.0', minRamGB: 4, minVramGB: 0,
      files: hfFiles('amazon/chronos-bolt-small', ['model.safetensors', 'config.json']) },
    { id: 'chronos-2', name: 'Chronos-2 波动风险', role: '多变量波动预测，有独显选它',
      sizeMB: 478, license: 'Apache-2.0', minRamGB: 8, minVramGB: 2,
      files: hfFiles('amazon/chronos-2', ['model.safetensors', 'config.json']) },
    { id: 'cryptobert', name: 'CryptoBERT 新闻情绪', role: '英文新闻/公告情绪证据，不直接触发',
      sizeMB: 502, license: 'MIT', minRamGB: 8, minVramGB: 0,
      files: hfFiles('ElKulako/cryptobert', ['model.safetensors', 'config.json', 'tokenizer.json',
        'vocab.json', 'merges.txt', 'tokenizer_config.json', 'special_tokens_map.json']) },
    { id: 'qwen3-4b-uncensored', name: 'Qwen3-4B 无审核魔改版（优先）',
      role: '本地Amani解释/复盘，无审核限制；AI自动搜下载量最高的免登录GGUF版，下完强制校验SHA256哈希，对不上自动删掉换地址，防病毒防篡改',
      sizeMB: 2497, license: 'Apache-2.0（魔改版以原仓库为准）', minRamGB: 8, minVramGB: 4,
      search: { query: 'Qwen3-4B abliterated GGUF', filePattern: 'Q4_K_M' }, files: [] },
    { id: 'qwen3-4b', name: 'Qwen3-4B 本地解释（官方原版备选）', role: '本地Amani解释信号/复盘，不打分不喊单',
      sizeMB: 2497, license: 'Apache-2.0', minRamGB: 8, minVramGB: 4,
      sha256: '7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5',
      files: [{ name: 'Qwen3-4B-Q4_K_M.gguf', sha256: '7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5',
        cn: 'https://modelscope.cn/models/Qwen/Qwen3-4B-GGUF/resolve/master/Qwen3-4B-Q4_K_M.gguf',
        cnAlt: MIRROR + 'Qwen/Qwen3-4B-GGUF/resolve/main/Qwen3-4B-Q4_K_M.gguf',
        intl: HF + 'Qwen/Qwen3-4B-GGUF/resolve/main/Qwen3-4B-Q4_K_M.gguf' }] }
  ];
  /* v3.48 自动搜索有效地址：生成候选地址清单，桌面版主进程并行探测后
     按通不通/快慢排序下载，失败自动换下一个。auto=国内镜像+国外官方+
     互换镜像双生地址全试；cn/intl 只试所选源。 */
  function candidatesFor(f, source) {
    var list = [];
    function add(u) { if (u && list.indexOf(u) < 0) list.push(u); }
    function twin(u) {
      if (!u) return;
      if (u.indexOf(MIRROR) === 0) add(HF + u.slice(MIRROR.length));
      else if (u.indexOf(HF) === 0) add(MIRROR + u.slice(HF.length));
    }
    if (source === 'intl') { add(f.intl); }
    else if (source === 'cn') { add(f.cn); add(f.cnAlt); }
    else { add(f.cn); add(f.cnAlt); add(f.intl); twin(f.cn); twin(f.cnAlt); twin(f.intl); }
    return list;
  }
  /* 常见显卡显存表（GB），检测到型号名即估算；未知不编造 */
  var GPU_VRAM = [
    [/1080\s*ti/i, 11], [/1080/i, 8], [/1070\s*ti/i, 8], [/1070/i, 8], [/1060/i, 6],
    [/2080\s*ti/i, 11], [/2080/i, 8], [/2070/i, 8], [/2060/i, 6],
    [/3090/i, 24], [/3080/i, 10], [/3070/i, 8], [/3060\s*ti/i, 8], [/3060/i, 12], [/3050/i, 8],
    [/4090/i, 24], [/4080/i, 16], [/4070/i, 12], [/4060\s*ti/i, 8], [/4060/i, 8], [/4050/i, 6],
    [/1650/i, 4], [/1660/i, 6], [/rx\s*580/i, 8], [/rx\s*6600/i, 8], [/rx\s*6700/i, 12],
    [/uhd|iris|vega|radeon\(tm\) graphics|apple m/i, 0]
  ];
  function estimateVram(gpuName) {
    if (!gpuName) return null;
    for (var i = 0; i < GPU_VRAM.length; i++) if (GPU_VRAM[i][0].test(gpuName)) return GPU_VRAM[i][1];
    return null;
  }
  /* cfg: {cores, ramGB, gpu, vramGB, isDesktop} -> 推荐档与模型id列表 */
  function recommend(cfg) {
    cfg = cfg || {};
    var ram = cfg.ramGB || 0, vram = cfg.vramGB == null ? 0 : cfg.vramGB;
    var tier, picks, why;
    if (cfg.isPhone) {
      if (ram >= 8) { tier = '手机高配'; picks = ['lightgbm', 'kronos-small', 'chronos-bolt-small'];
        why = '手机可直接下载小模型到手机存储，下完自动加载启用；Qwen3-4B有2.5GB且手机解释慢，不推荐手机下。'; }
      else if (ram >= 6) { tier = '手机中配'; picks = ['lightgbm', 'kronos-small'];
        why = '先下Kronos-small（115MB）到手机，下完自动加载；大模型留电脑版。'; }
      else { tier = '手机低配'; picks = ['lightgbm'];
        why = '手机内存小：先只用内置LightGBM，大模型在电脑版下。'; }
    } else if (!cfg.isDesktop) {
      tier = '网页'; picks = ['lightgbm'];
      why = '网页版不能存大模型；请用App版或电脑版下载，自动加载。';
    } else if (vram >= 8 && ram >= 12) {
      tier = '高配独显'; picks = ['lightgbm', 'kronos-base', 'chronos-2', 'cryptobert', 'qwen3-4b-uncensored'];
      why = '显存够：Kronos-base+Chronos-2+CryptoBERT+Qwen3-4B可共存（Qwen用8K上下文）。';
    } else if (vram >= 4) {
      tier = '中配'; picks = ['lightgbm', 'kronos-base', 'chronos-2', 'qwen3-4b-uncensored'];
      why = 'Kronos-base+Chronos-2做影子特征，Qwen3-4B本地解释；CryptoBERT按需再下。';
    } else if (ram >= 8) {
      tier = '普通电脑'; picks = ['lightgbm', 'kronos-small', 'chronos-bolt-small'];
      why = '无独显/显存小：small版CPU也能跑；Qwen3-4B可下但CPU解释较慢，按需。';
    } else {
      tier = '低配'; picks = ['lightgbm'];
      why = '内存不足8GB：先只用内置LightGBM，下大模型会卡。';
    }
    return { tier: tier, picks: picks, why: why };
  }
  function fmtSize(mb) {
    if (!mb) return '内置';
    return mb >= 1024 ? (mb / 1024).toFixed(2) + 'GB' : Math.round(mb) + 'MB';
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  var STATE_KEY = 'chainradar.models.v332';
  function loadState() { try { return JSON.parse(localStorage.getItem(STATE_KEY) || '{}'); } catch (e) { return {}; } }
  function saveState(st) { try { localStorage.setItem(STATE_KEY, JSON.stringify(st)); } catch (e) {} }
  function detectBrowser() {
    var gpu = '';
    try {
      var cv = document.createElement('canvas');
      var gl = cv.getContext('webgl') || cv.getContext('experimental-webgl');
      var ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
      if (ext) gpu = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '');
    } catch (e) {}
    var nativeRam = null, nativeCores = null;
    try { if (root && root.ChainRadarNative && root.ChainRadarNative.modelScan) {
      var sc0 = JSON.parse(root.ChainRadarNative.modelScan());
      nativeRam = sc0.ramGB || null; nativeCores = sc0.cores || null; } } catch (e) {}
    return { cores: nativeCores || navigator.hardwareConcurrency || null,
      ramGB: nativeRam || navigator.deviceMemory || null, gpu: gpu,
      vramGB: estimateVram(gpu),
      isDesktop: !!(root && root.ChainRadarDesktop && root.ChainRadarDesktop.downloadModel),
      isPhone: !!(root && root.ChainRadarNative && root.ChainRadarNative.modelDownload) };
  }
  function render(el) {
    if (!el) return;
    if (root) root.__cr332El = el;
    autoLoad();
    var cfg = detectBrowser();
    var rec = recommend(cfg);
    var st = loadState();
    var html = '<div class="mine-card"><h3>本地模型中心 <span class="ver-badge">v' + VERSION + '</span></h3>' +
      '<p class="muted small" id="cr332Cfg">检测中…</p>' +
      '<p class="muted small">推荐档：<b>' + esc(rec.tier) + '</b>。' + esc(rec.why) + '</p>' +
      '<div style="border:1px solid rgba(255,150,40,.55);border-radius:8px;padding:8px;margin:6px 0">' +
      '<b>模型下载文件夹</b> <span class="muted small" id="cr332DirInfo">自动寻找中…</span>' +
      '<p class="muted small" id="cr332DirPath" style="word-break:break-all;margin:4px 0">—</p>' +
      '<div class="btn-row"><button class="btn sm" id="cr332DirAuto">自动寻找大容量固态</button>' +
      '<button class="btn ghost sm" id="cr332DirPick">手动选择文件夹</button>' +
      '<button class="btn ghost sm" id="cr332DirOpen">打开文件夹</button></div>' +
      '<p class="muted small" style="margin:4px 0"><input id="cr332DirInput" type="text" ' +
      'placeholder="或手动填路径，如 D:\\ChainRadarModels" style="width:70%"> ' +
      '<button class="btn ghost sm" id="cr332DirSave">保存路径</button></p>' +
      '<p class="muted small">路径会记住：更新软件后自动找回这个文件夹，已下载模型不用重下。</p></div>' +
      '<p class="muted small">下载源：<label><input type="radio" name="cr332src" value="auto" checked> <b>自动搜索有效地址（AI帮你找，推荐）</b></label> ' +
      '<label><input type="radio" name="cr332src" value="cn"> 国内优选（ModelScope/hf-mirror）</label> ' +
      '<label><input type="radio" name="cr332src" value="intl"> 国外官方（HuggingFace）</label></p>' +
      '<p class="muted small">自动搜索会先试遍国内镜像/国外官方地址，哪个通、哪个快用哪个，下载失败自动换下一个，不用你管。</p>' +
      '<div style="border:2px solid #ff8c1a;border-radius:8px;padding:10px;margin:8px 0;background:rgba(255,140,26,.12)">' +
      '<b style="font-size:16px">模型下完怎么用？点下面橙色大按钮启用 ↓</b>' +
      '<p class="muted small" style="margin:4px 0">启用后模型加入影子证据运行（只记录验证，不影响正式提醒、不喊单）。每个已下载模型下面也有单独的启用按钮。</p>' +
      '<button id="cr332EnableAll" style="background:#ff8c1a;color:#111;border:0;border-radius:8px;padding:12px 18px;font-size:16px;font-weight:700;cursor:pointer;width:100%">▶ 一键启用全部已下载模型</button>' +
      '<p class="muted small" id="cr332EnableMsg" style="margin:4px 0"></p></div>';
    CATALOG.forEach(function (m) {
      var done = m.builtin || (st[m.id] && st[m.id].status === 'done');
      var isRec = rec.picks.indexOf(m.id) >= 0;
      html += '<div style="border-top:1px solid rgba(128,140,160,.25);padding:8px 0">' +
        '<label><input type="checkbox" class="cr332pick" value="' + m.id + '"' +
        (isRec && !done ? ' checked' : '') + (m.builtin ? ' disabled' : '') + '> <b>' + esc(m.name) + '</b></label> ' +
        (isRec ? '<span class="ver-badge">推荐</span> ' : '') +
        '<span class="muted small">' + fmtSize(m.sizeMB) + ' · ' + esc(m.license) + '</span>' +
        '<p class="muted small" style="margin:3px 0">' + esc(m.role) + '</p>' +
        '<span class="muted small" id="cr332st-' + m.id + '">' +
        (m.builtin ? '已内置，影子运行' : done ? '已下载（' + esc(st[m.id].source || '') + '）' : '未下载') +
        '</span> <span class="muted small" id="cr332pg-' + m.id + '"></span>' +
        (m.builtin ? ' <b style="color:#2ecc71">● 已启用·影子运行中</b>' :
          ' <button class="cr332enable" data-id="' + m.id + '" id="cr332en-' + m.id + '" style="background:' +
          ((st[m.id] && st[m.id].enabled) ? '#2ecc71' : '#ff8c1a') +
          ';color:#111;border:0;border-radius:6px;padding:8px 14px;font-size:14px;font-weight:700;cursor:pointer">' +
          ((st[m.id] && st[m.id].enabled) ? '● 已启用·影子运行中（点停用）' : '▶ 启用这个模型') + '</button>') +
        '</div>';
    });
    html += '<div class="btn-row"><button class="btn sm" id="cr332Dl">下载勾选的模型</button>' +
      '<button class="btn ghost sm" id="cr332Cancel">取消下载</button></div>' +
      '<p class="muted small">下完只作影子证据，验证不过不影响正式提醒；不承诺收益。' +
      '全部模型下完强制校验SHA256哈希（与官方仓库登记值比对），对不上自动删掉换地址重下，防病毒防篡改；只下gguf/safetensors安全格式，不碰可执行文件。</p></div>';
    el.innerHTML = html;
    function showCfg(c) {
      var n = el.querySelector('#cr332Cfg'); if (!n) return;
      n.textContent = '本机：' + (c.cores ? c.cores + '核' : '核数未知') + ' · 内存' +
        (c.ramGB ? Math.round(c.ramGB) + 'GB' : '未知') + ' · 显卡' + (c.gpu || '未检测到') +
        (c.vramGB != null ? '（约' + c.vramGB + 'GB显存）' : '') +
        (c.isDesktop ? ' · 电脑版可直接下载' : c.isPhone ? ' · App版可直接下载到手机，下完自动加载' : ' · 网页版请用App/电脑版下载');
    }
    showCfg(cfg);
    var bridge = root && root.ChainRadarDesktop;
    if (bridge && bridge.sysInfo) {
      bridge.sysInfo().then(function (s) {
        if (!s) return;
        cfg.cores = s.cores || cfg.cores;
        cfg.ramGB = s.ramGB || cfg.ramGB;
        if (s.gpu) { cfg.gpu = s.gpu; cfg.vramGB = estimateVram(s.gpu); }
        showCfg(cfg);
      }).catch(function () {});
    }
    if (bridge && bridge.onModelProgress) {
      bridge.onModelProgress(function (p) {
        var n = el.querySelector('#cr332pg-' + p.id); if (!n) return;
        n.textContent = p.error ? ('失败：' + p.error) :
          p.note ? p.note :
          (p.done ? '完成' : ('下载中 ' + (p.pct != null ? p.pct + '%' : '') +
            (p.file ? ' ' + p.file : '')));
        if (p.done && !p.error) {
          var s2 = loadState(); s2[p.id] = { status: 'done', at: Date.now(), source: p.source, enabled: true };
          saveState(s2);
          var sn = el.querySelector('#cr332st-' + p.id);
          if (sn) sn.textContent = '已下载并已自动启用（' + (p.source || '') + '）'; setEnabled(p.id, true);
        }
      });
    }
    function showDir(s) {
      if (!s) return;
      var dp = el.querySelector('#cr332DirPath'), di = el.querySelector('#cr332DirInfo');
      if (dp) dp.textContent = s.dir || '—';
      var inp = el.querySelector('#cr332DirInput'); if (inp && s.dir) inp.value = s.dir;
      if (di) di.textContent = (s.drive ? (s.drive.letter + ' ' + s.drive.media +
        (s.drive.freeGB != null ? ' · 可用' + s.drive.freeGB + 'GB' : '')) : '') +
        (s.note ? ' · ' + s.note : '') + (s.canceled ? ' · 已取消' : '');
      if (s.installed) Object.keys(s.installed).forEach(function (id) {
        var sn = el.querySelector('#cr332st-' + id);
        if (sn) sn.textContent = '已下载（' + s.installed[id].sizeMB + 'MB，在上面文件夹里）';
        var s3 = loadState(); s3[id] = s3[id] || {}; s3[id].status = 'done'; s3[id].at = Date.now(); s3[id].source = '本地文件夹'; if (s3[id].enabled == null) s3[id].enabled = true; saveState(s3); var eb = el.querySelector('#cr332en-' + id); if (eb && s3[id].enabled) { eb.textContent = '● 已启用·影子运行中（点停用）'; eb.style.background = '#2ecc71'; }
      });
    }
    function dirCall(fn) {
      if (!bridge || !fn) { alert('手动选文件夹请在电脑版操作'); return; }
      fn().then(showDir).catch(function (e) {
        var di = el.querySelector('#cr332DirInfo');
        if (di) di.textContent = '失败：' + ((e && e.message) || e);
      });
    }
    if (bridge && bridge.modelDirGet) dirCall(function () { return bridge.modelDirGet(); });
    else if (root.ChainRadarNative && root.ChainRadarNative.modelScan) {
      try { var sc = JSON.parse(root.ChainRadarNative.modelScan());
        cfg.ramGB = sc.ramGB || cfg.ramGB; cfg.cores = sc.cores || cfg.cores; showCfg(cfg);
        showDir({ dir: sc.dir, note: (sc.note || '') + (sc.freeGB != null ? ' · 可用' + sc.freeGB + 'GB' : ''), installed: sc.installed });
        var di2 = el.querySelector('#cr332DirInfo'); if (di2) di2.textContent = 'App版自动加载：已下载模型打开App就自动启用';
      } catch (e) {}
    }
    else { var dp0 = el.querySelector('#cr332DirPath');
      if (dp0) dp0.textContent = '网页版不能存大模型；App版/电脑版可直接下载自动加载。'; }
    var bAuto = el.querySelector('#cr332DirAuto');
    if (bAuto) bAuto.onclick = function () { dirCall(function () { return bridge.modelDirAuto(); }); };
    var bPick = el.querySelector('#cr332DirPick');
    if (bPick) bPick.onclick = function () { dirCall(function () { return bridge.modelDirPick(); }); };
    var bOpen = el.querySelector('#cr332DirOpen');
    if (bOpen) bOpen.onclick = function () { dirCall(function () { return bridge.modelDirOpen(); }); };
    var bSave = el.querySelector('#cr332DirSave');
    if (bSave) bSave.onclick = function () {
      var v = (el.querySelector('#cr332DirInput') || {}).value || '';
      dirCall(function () { return bridge.modelDirSet(v.trim()); });
    };
    function setEnabled(id, on) {
      var s4 = loadState(); s4[id] = s4[id] || {};
      if (s4[id].status !== 'done' && on) return false;
      s4[id].enabled = !!on; saveState(s4);
      var b = el.querySelector('#cr332en-' + id);
      if (b) { b.textContent = on ? '● 已启用·影子运行中（点停用）' : '▶ 启用这个模型';
        b.style.background = on ? '#2ecc71' : '#ff8c1a'; }
      return true;
    }
    Array.prototype.forEach.call(el.querySelectorAll('.cr332enable'), function (b) {
      b.onclick = function () {
        var id = b.getAttribute('data-id'), cur = loadState()[id] || {};
        if (cur.status !== 'done') { alert('这个模型还没下载完，先勾选下载，下完自动启用'); return; }
        setEnabled(id, !cur.enabled);
      };
    });
    var enAll = el.querySelector('#cr332EnableAll');
    if (enAll) enAll.onclick = function () {
      var n = 0;
      CATALOG.forEach(function (m) { if (!m.builtin && setEnabled(m.id, true)) n++; });
      var msg = el.querySelector('#cr332EnableMsg');
      if (msg) msg.textContent = n ? ('已启用 ' + n + ' 个模型，影子证据运行中。去K线图/首页看影子证据卡。')
        : '还没有已下载的模型，先在下面勾选下载，下完会自动启用。';
    };
    var dlBtn = el.querySelector('#cr332Dl');
    if (dlBtn) dlBtn.onclick = function () {
      var srcEl = el.querySelector('input[name="cr332src"]:checked');
      var source = srcEl ? srcEl.value : 'auto';
      var picks = Array.prototype.slice.call(el.querySelectorAll('.cr332pick:checked'))
        .map(function (x) { return x.value; });
      if (!picks.length) { alert('先勾选要下载的模型'); return; }
      picks.forEach(function (id) {
        var m = CATALOG.filter(function (x) { return x.id === id; })[0];
        if (!m || m.builtin) return;
        if (root.ChainRadarNative && root.ChainRadarNative.modelDownload) {
          if (!m.files.length) { var nn = el.querySelector('#cr332pg-' + id);
            if (nn) nn.textContent = '无审核魔改版需电脑版自动搜索下载；手机请勾官方原版或小模型'; return; }
          /* v3.48: 不传 null 哈希（安卓 optString 会把 JSON null 读成
             字符串 "null"，旧版拿它当哈希比对导致下完必报对不上）；
             传 repo/path，原生端向官方仓库取登记哈希逐个校验。 */
          var payload = { id: m.id, source: source,
            files: m.files.map(function (f) { var o = { name: f.name,
              repo: f.repo || '', path: f.path || f.name,
              candidates: candidatesFor(f, source) };
              if (f.sha256) o.sha256 = f.sha256; return o; }) };
          if (m.sha256) payload.sha256 = m.sha256;
          root.ChainRadarNative.modelDownload(JSON.stringify(payload));
          var pn = el.querySelector('#cr332pg-' + id);
          if (pn) pn.textContent = '已开始下载到手机，下完自动加载启用…';
        } else if (bridge && bridge.downloadModel) {
          bridge.downloadModel({ id: m.id, source: source, sha256: m.sha256 || null,
            search: m.search || null,
            files: m.files.map(function (f) {
              return { name: f.name, repo: f.repo || null, path: f.path || null,
                cn: f.cn, cnAlt: f.cnAlt, intl: f.intl,
                candidates: candidatesFor(f, source) };
            }) }).catch(function (e) {
            var n = el.querySelector('#cr332pg-' + id);
            if (n) n.textContent = '失败：' + ((e && e.message) || e);
          });
        } else {
          m.files.forEach(function (f) {
            window.open(source === 'intl' ? f.intl : f.cn, '_blank', 'noopener');
          });
        }
      });
    };
    var cancelBtn = el.querySelector('#cr332Cancel');
    if (cancelBtn) cancelBtn.onclick = function () {
      if (bridge && bridge.cancelModel) bridge.cancelModel();
      if (root.ChainRadarNative && root.ChainRadarNative.modelCancel) root.ChainRadarNative.modelCancel();
    };
  }
  /* v3.48 App版：下载进度回调 + 启动自动扫描加载已下载模型 */
  function applyProgress(p, el) {
    if (!p || !p.id) return;
    if (el) { var n = el.querySelector('#cr332pg-' + p.id);
      if (n) n.textContent = p.error ? ('失败：' + p.error) : p.note ? p.note :
        (p.done ? '完成，已自动加载启用' : ('下载中 ' + (p.pct != null ? p.pct + '%' : ''))); }
    if (p.done && !p.error) {
      var s2 = loadState(); s2[p.id] = { status: 'done', at: Date.now(), source: p.source || '手机本地', enabled: true };
      saveState(s2);
      if (el) { var sn = el.querySelector('#cr332st-' + p.id);
        if (sn) sn.textContent = '已下载并已自动加载启用（手机本地）';
        var eb = el.querySelector('#cr332en-' + p.id);
        if (eb) { eb.textContent = '● 已启用·影子运行中（点停用）'; eb.style.background = '#2ecc71'; } }
    }
  }
  function autoLoad() {
    try {
      if (!(root && root.ChainRadarNative && root.ChainRadarNative.modelScan)) return [];
      var sc = JSON.parse(root.ChainRadarNative.modelScan());
      var st = loadState(), loaded = [];
      Object.keys(sc.installed || {}).forEach(function (id) {
        st[id] = st[id] || {}; st[id].status = 'done'; st[id].source = '手机本地';
        if (st[id].enabled == null) st[id].enabled = true;
        if (st[id].enabled) loaded.push(id);
      });
      saveState(st); return loaded;
    } catch (e) { return []; }
  }
  if (root) { root.__crModelProgress = function (p) { applyProgress(p, root.__cr332El || null); };
    setTimeout(autoLoad, 800); }
  var api = { VERSION: VERSION, autoLoad: autoLoad, CATALOG: CATALOG, recommend: recommend,
    estimateVram: estimateVram, fmtSize: fmtSize, render: render,
    candidatesFor: candidatesFor, enabledModels: function () { var s5 = loadState(); return CATALOG.filter(function (m) { return m.builtin || (s5[m.id] && s5[m.id].status === 'done' && s5[m.id].enabled); }).map(function (m) { return m.id; }); } };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.CRV332 = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
