/* v3.32 本地模型中心：自动检测电脑配置 -> 推荐 -> 自选下载（国内/国外优选源）
 * 基础程序内置 LightGBM 影子模型（几十KB）；大模型全部可选下载，不塞安装包。
 * 下载走桌面版主进程（进度/取消/断点续传/大小校验），手机/网页版打开官方链接。
 * 模型只作影子证据：下载了不等于启用喊单，验证门不过不影响正式提醒。 */
(function (root) {
  'use strict';
  var VERSION = '3.63';
  var HF = 'https://huggingface.co/', MIRROR = 'https://hf-mirror.com/';
  function hfFiles(repo, names) {
    return names.map(function (n) {
      return { name: n, repo: repo, path: n,
        cn: MIRROR + repo + '/resolve/main/' + n,
        intl: HF + repo + '/resolve/main/' + n };
    });
  }
  /* v3.56 全部模型目录：按用途分组；无审核/低限制优先（可关），
   * 只收白名单可信发布者免登录 GGUF/safetensors + SHA256 校验，
   * 不收不明魔改，不承诺无病毒，低限制版质量可能下降，官方备选一键切换。 */
  var TRUSTED = ['Qwen', 'unsloth', 'bartowski', 'ggml-org', 'huihui-ai', 'mradermacher',
    'NeoQuasar', 'amazon', 'ElKulako', 'microsoft', 'google'];
  /* v3.62 official 明确标记：官方备选搜索不加 abliterated 过滤 */
  function ggufSearch(query, pattern) {
    return { query: query, filePattern: pattern || 'Q4_K_M',
      official: !/abliterated|uncensored/i.test(query) };
  }
  var CATALOG = [
    /* 主判 */
    { id: 'lightgbm', name: 'LightGBM 主判断（内置）', group: '主判', role: '做空概率/期望主评分，影子运行中',
      sizeMB: 0, builtin: true, license: '内置', publisher: '链上雷达', base: 'LightGBM', restriction: '官方标准',
      minRamGB: 0, minVramGB: 0, files: [] },
    { id: 'xgboost', name: 'XGBoost 对照主判', group: '主判', role: '与LightGBM对照的梯度提升影子；暂无训练权重包，不单独下载',
      sizeMB: 0, license: 'Apache-2.0', publisher: 'dmlc', base: 'XGBoost', restriction: '官方标准',
      minRamGB: 4, minVramGB: 0, files: [], excluded: '暂无权重包：等训练导出后随软件更新，不下空壳' },
    { id: 'catboost', name: 'CatBoost 对照主判', group: '主判', role: '类别特征友好的对照影子；暂无训练权重包，不单独下载',
      sizeMB: 0, license: 'Apache-2.0', publisher: 'CatBoost', base: 'CatBoost', restriction: '官方标准',
      minRamGB: 4, minVramGB: 0, files: [], excluded: '暂无权重包：等训练导出后随软件更新，不下空壳' },
    /* K线形态 */
    { id: 'kronos-mini', name: 'Kronos-mini K线形态', group: 'K线形态', role: '最小形态特征（4.1M参数），无独显/手机也能跑',
      sizeMB: 20, sizeApprox: true, license: 'MIT', publisher: 'NeoQuasar', base: 'Kronos-mini', restriction: '官方标准',
      minRamGB: 2, minVramGB: 0,
      files: hfFiles('NeoQuasar/Kronos-mini', ['model.safetensors', 'config.json'])
        .concat(hfFiles('NeoQuasar/Kronos-Tokenizer-2k', ['model.safetensors', 'config.json'])
          .map(function (f) { f.name = 'tokenizer-' + f.name; return f; })) },
    { id: 'kronos-small', name: 'Kronos-small K线形态', group: 'K线形态', role: 'K线形态特征（影子），普通电脑首选',
      sizeMB: 115, license: 'MIT', publisher: 'NeoQuasar', base: 'Kronos-small', restriction: '官方标准',
      minRamGB: 4, minVramGB: 0,
      files: hfFiles('NeoQuasar/Kronos-small', ['model.safetensors', 'config.json'])
        .concat(hfFiles('NeoQuasar/Kronos-Tokenizer-base', ['model.safetensors', 'config.json'])
          .map(function (f) { f.name = 'tokenizer-' + f.name; return f; })) },
    { id: 'kronos-base', name: 'Kronos-base K线形态', group: 'K线形态', role: 'K线形态特征（影子），有独显选它',
      sizeMB: 425, license: 'MIT', publisher: 'NeoQuasar', base: 'Kronos-base', restriction: '官方标准',
      minRamGB: 8, minVramGB: 2,
      files: hfFiles('NeoQuasar/Kronos-base', ['model.safetensors', 'config.json'])
        .concat(hfFiles('NeoQuasar/Kronos-Tokenizer-base', ['model.safetensors', 'config.json'])
          .map(function (f) { f.name = 'tokenizer-' + f.name; return f; })) },
    { id: 'kronos-large', name: 'Kronos-large K线形态', group: 'K线形态', role: '最大版（499M参数）',
      sizeMB: 0, license: '未开源', publisher: 'NeoQuasar', base: 'Kronos-large', restriction: '排除',
      minRamGB: 16, minVramGB: 4, files: [], excluded: 'large 未开源，无官方权重，不下载不明来源' },
    /* 波动风险 */
    { id: 'chronos-bolt-small', name: 'Chronos-Bolt-small 波动风险', group: '波动风险', role: '波动/OI/费率区间，定仓位止损',
      sizeMB: 191, license: 'Apache-2.0', publisher: 'amazon', base: 'Chronos-Bolt', restriction: '官方标准',
      minRamGB: 4, minVramGB: 0,
      files: hfFiles('amazon/chronos-bolt-small', ['model.safetensors', 'config.json']) },
    { id: 'chronos-2', name: 'Chronos-2 波动风险', group: '波动风险', role: '多变量波动预测，有独显选它',
      sizeMB: 478, license: 'Apache-2.0', publisher: 'amazon', base: 'Chronos-2', restriction: '官方标准',
      minRamGB: 8, minVramGB: 2,
      files: hfFiles('amazon/chronos-2', ['model.safetensors', 'config.json']) },
    { id: 'timesfm-25', name: 'TimesFM-2.5 时序预测', group: '波动风险', role: '谷歌时序基础模型',
      sizeMB: 0, license: '非商用', publisher: 'google', base: 'TimesFM-2.5', restriction: '排除',
      minRamGB: 8, minVramGB: 2, files: [], excluded: '许可为非商用，收费软件排除，不下载' },
    /* 新闻情绪 */
    { id: 'cryptobert', name: 'CryptoBERT 新闻情绪', group: '新闻情绪', role: '英文新闻/公告情绪证据，不直接触发',
      sizeMB: 502, license: 'MIT', publisher: 'ElKulako', base: 'CryptoBERT', restriction: '官方标准',
      minRamGB: 8, minVramGB: 0,
      files: hfFiles('ElKulako/cryptobert', ['model.safetensors', 'config.json', 'tokenizer.json',
        'vocab.json', 'merges.txt', 'tokenizer_config.json', 'special_tokens_map.json']) },
    /* 本地解释：低限制优先，官方备选 */
    { id: 'qwen35-4b-low', name: 'Qwen3.5-4B 无审核版（优先）', group: '本地解释',
      role: '本地Amani快速解释/复盘，无审核低限制；白名单可信发布者免登录GGUF，哈希校验；质量可能略降',
      sizeMB: 2700, sizeApprox: true, license: 'Apache-2.0（变体以发布者为准）', publisher: '白名单搜索',
      base: 'Qwen3.5-4B', restriction: '无审核', minRamGB: 8, minVramGB: 4,
      search: ggufSearch('Qwen3.5-4B abliterated GGUF'), files: [], fallbackId: 'qwen3-4b' },
    { id: 'qwen3-4b', name: 'Qwen3-4B 本地解释（官方备选）', group: '本地解释', role: '本地Amani解释信号/复盘，不打分不喊单',
      sizeMB: 2497, license: 'Apache-2.0', publisher: 'Qwen', base: 'Qwen3-4B', restriction: '官方标准',
      minRamGB: 8, minVramGB: 4,
      sha256: '7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5',
      files: [{ name: 'Qwen3-4B-Q4_K_M.gguf', sha256: '7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5',
        cn: 'https://modelscope.cn/models/Qwen/Qwen3-4B-GGUF/resolve/master/Qwen3-4B-Q4_K_M.gguf',
        cnAlt: MIRROR + 'Qwen/Qwen3-4B-GGUF/resolve/main/Qwen3-4B-Q4_K_M.gguf',
        intl: HF + 'Qwen/Qwen3-4B-GGUF/resolve/main/Qwen3-4B-Q4_K_M.gguf' }] },
    { id: 'qwen35-9b-low', name: 'Qwen3.5-9B 无审核版（优先）', group: '本地解释',
      role: '常驻快速解释首选（Q4_K_M约5.3GB整模型进11GB显存）；低限制，质量可能略降',
      sizeMB: 5300, sizeApprox: true, license: 'Apache-2.0（变体以发布者为准）', publisher: '白名单搜索',
      base: 'Qwen3.5-9B', restriction: '无审核', minRamGB: 16, minVramGB: 6,
      search: ggufSearch('Qwen3.5-9B abliterated GGUF'), files: [], fallbackId: 'qwen35-9b' },
    { id: 'qwen35-9b', name: 'Qwen3.5-9B 本地解释（官方备选）', group: '本地解释',
      role: '常驻快速解释，官方原版；白名单搜索官方GGUF并校验哈希',
      sizeMB: 5300, sizeApprox: true, license: 'Apache-2.0', publisher: 'Qwen/unsloth/bartowski',
      base: 'Qwen3.5-9B', restriction: '官方标准', minRamGB: 16, minVramGB: 6,
      search: ggufSearch('Qwen3.5-9B GGUF'), files: [] },
    /* 深度复盘 Qwen4-35B-A3B 量化档（按内存） */
    { id: 'qwen4-iq2xxs-low', name: 'Qwen4-35B-A3B UD-IQ2_XXS 低限制（16GB内存档）', group: '深度复盘',
      role: '深度复盘按需加载：专家放内存、n-gram表留NVMe；16GB内存能跑，质量损失明显',
      sizeMB: 23000, sizeApprox: true, license: 'Apache-2.0（变体以发布者为准）', publisher: '白名单搜索',
      base: 'Qwen4-35B-A3B', restriction: '低限制', minRamGB: 16, minVramGB: 8,
      search: ggufSearch('Qwen4-35B-A3B abliterated GGUF', 'IQ2_XXS'), files: [], fallbackId: 'qwen4-iq2xxs' },
    { id: 'qwen4-iq2xxs', name: 'Qwen4-35B-A3B UD-IQ2_XXS（官方备选·16GB档）', group: '深度复盘',
      role: '16GB内存档官方量化；专家约占10GB内存',
      sizeMB: 23000, sizeApprox: true, license: 'Apache-2.0', publisher: 'unsloth/Qwen',
      base: 'Qwen4-35B-A3B', restriction: '官方标准', minRamGB: 16, minVramGB: 8,
      search: ggufSearch('Qwen4-35B-A3B GGUF', 'IQ2_XXS'), files: [] },
    { id: 'qwen4-iq3xxs-low', name: 'Qwen4-35B-A3B UD-IQ3_XXS 低限制（32GB内存档·推荐）', group: '深度复盘',
      role: '32GB内存稳妥档：专家约13-15GB；1080Ti显存放注意力/KV，Vulkan与CUDA12实测二选一',
      sizeMB: 28000, sizeApprox: true, license: 'Apache-2.0（变体以发布者为准）', publisher: '白名单搜索',
      base: 'Qwen4-35B-A3B', restriction: '低限制', minRamGB: 32, minVramGB: 8,
      search: ggufSearch('Qwen4-35B-A3B abliterated GGUF', 'IQ3_XXS'), files: [], fallbackId: 'qwen4-iq3xxs' },
    { id: 'qwen4-iq3xxs', name: 'Qwen4-35B-A3B UD-IQ3_XXS（官方备选·32GB档）', group: '深度复盘',
      role: '32GB内存稳妥档官方量化',
      sizeMB: 28000, sizeApprox: true, license: 'Apache-2.0', publisher: 'unsloth/Qwen',
      base: 'Qwen4-35B-A3B', restriction: '官方标准', minRamGB: 32, minVramGB: 8,
      search: ggufSearch('Qwen4-35B-A3B GGUF', 'IQ3_XXS'), files: [] },
    { id: 'qwen4-q3kxl', name: 'Qwen4-35B-A3B UD-Q3_K_XL（32GB内存档）', group: '深度复盘',
      role: '32GB内存另一稳妥档，质量与速度平衡',
      sizeMB: 30000, sizeApprox: true, license: 'Apache-2.0', publisher: 'unsloth/Qwen',
      base: 'Qwen4-35B-A3B', restriction: '官方标准', minRamGB: 32, minVramGB: 8,
      search: ggufSearch('Qwen4-35B-A3B GGUF', 'Q3_K_XL'), files: [] },
    { id: 'qwen4-iq4xs', name: 'Qwen4-35B-A3B UD-IQ4_XS（32GB强机档）', group: '深度复盘',
      role: '32GB且CPU/内存较强可试：专家约16GB，总下载约32GB',
      sizeMB: 32000, sizeApprox: true, license: 'Apache-2.0', publisher: 'unsloth/Qwen',
      base: 'Qwen4-35B-A3B', restriction: '官方标准', minRamGB: 32, minVramGB: 8,
      search: ggufSearch('Qwen4-35B-A3B GGUF', 'IQ4_XS'), files: [] },
    { id: 'qwen4-q4kxl-low', name: 'Qwen4-35B-A3B UD-Q4_K_XL 低限制（64GB内存档）', group: '深度复盘',
      role: '64GB内存质量最稳档；下载与内存占用最高',
      sizeMB: 37000, sizeApprox: true, license: 'Apache-2.0（变体以发布者为准）', publisher: '白名单搜索',
      base: 'Qwen4-35B-A3B', restriction: '低限制', minRamGB: 64, minVramGB: 8,
      search: ggufSearch('Qwen4-35B-A3B abliterated GGUF', 'Q4_K_XL'), files: [], fallbackId: 'qwen4-q4kxl' },
    { id: 'qwen4-q4kxl', name: 'Qwen4-35B-A3B UD-Q4_K_XL（官方备选·64GB档）', group: '深度复盘',
      role: '64GB内存质量最稳档官方量化',
      sizeMB: 37000, sizeApprox: true, license: 'Apache-2.0', publisher: 'unsloth/Qwen',
      base: 'Qwen4-35B-A3B', restriction: '官方标准', minRamGB: 64, minVramGB: 8,
      search: ggufSearch('Qwen4-35B-A3B GGUF', 'Q4_K_XL'), files: [] }
  ];
  var GROUPS = ['主判', 'K线形态', '波动风险', '新闻情绪', '本地解释', '深度复盘'];
  var RESTRICTION_RANK = { '无审核': 0, '低限制': 1, '官方标准': 2, '排除': 3 };
  /* 显卡画像：架构/计算能力/后端（1080Ti=Pascal sm_61，CUDA13不支持） */
  function profileGpu(name) {
    var n = String(name || '');
    if (/1080|1070|1060|1050|titan x|p40|p100/i.test(n))
      return { arch: 'Pascal', cc: 'sm_61', backend: 'Vulkan 或 CUDA 12（CUDA 13 已删除 Pascal 支持，禁用）',
        note: '无 Tensor Core，FP16 很慢；大模型专家放内存、n-gram 表留 NVMe' };
    if (/2080|2070|2060|1660|1650/i.test(n))
      return { arch: 'Turing', cc: 'sm_75', backend: 'CUDA 12 / Vulkan', note: '有 Tensor Core，可用 FP16' };
    if (/3090|3080|3070|3060|3050/i.test(n))
      return { arch: 'Ampere', cc: 'sm_86', backend: 'CUDA 12 / Vulkan', note: '' };
    if (/4090|4080|4070|4060|4050/i.test(n))
      return { arch: 'Ada Lovelace', cc: 'sm_89', backend: 'CUDA 12 / Vulkan', note: '' };
    if (/5090|5080|5070|5060/i.test(n))
      return { arch: 'Blackwell', cc: 'sm_120', backend: 'CUDA 12.8+ / Vulkan', note: '' };
    if (/radeon|rx\s*\d/i.test(n))
      return { arch: 'AMD RDNA', cc: '—', backend: 'Vulkan（ROCm 视型号）', note: 'llama.cpp 优先 Vulkan 后端' };
    if (/uhd|iris|vega|radeon\(tm\) graphics|apple m/i.test(n) || !n)
      return { arch: '核显/未检测到独显', cc: '—', backend: 'CPU / Vulkan 核显', note: '大模型靠内存+CPU，速度慢；小模型优先' };
    return { arch: '未知架构', cc: '未知', backend: 'Vulkan 通用后端', note: '识别不全，可手动选档' };
  }
  /* 本机结论：推荐/可跑/勉强/不推荐/排除 */
  function verdictFor(m, cfg) {
    cfg = cfg || {};
    if (m.excluded) return { level: '排除', why: m.excluded };
    if (m.builtin) return { level: '推荐', why: '已内置影子运行' };
    var ram = cfg.ramGB || 0, vram = cfg.vramGB == null ? 0 : cfg.vramGB;
    if (ram && ram < m.minRamGB) return { level: '不推荐',
      why: '内存 ' + Math.round(ram) + 'GB < 需要 ' + m.minRamGB + 'GB' };
    if (m.minVramGB && vram < m.minVramGB) {
      if (m.group === '深度复盘' || m.group === '本地解释')
        return { level: '勉强', why: '显存 ' + vram + 'GB < 建议 ' + m.minVramGB + 'GB：专家/层卸载到内存可跑但慢' };
      return { level: '勉强', why: '显存 ' + vram + 'GB < 建议 ' + m.minVramGB + 'GB：CPU 跑较慢' };
    }
    if (!ram) return { level: '可跑', why: '内存未知，按显存估算可跑；下载前确认内存≥' + m.minRamGB + 'GB' };
    return { level: '推荐', why: '内存/显存够（需内存≥' + m.minRamGB + 'GB、显存≥' + m.minVramGB + 'GB）' };
  }
  var VERDICT_RANK = { '推荐': 0, '可跑': 1, '勉强': 2, '不推荐': 3, '排除': 4 };
  /* 排序：同组内先适配结论，同等适配低限制优先（开关关则官方优先） */
  function sortCatalog(list, cfg, lowFirst) {
    return list.slice().sort(function (a, b) {
      var ga = GROUPS.indexOf(a.group), gb = GROUPS.indexOf(b.group);
      if (ga !== gb) return ga - gb;
      var ta = TIERS.indexOf(speedTier(a, cfg).tier), tb = TIERS.indexOf(speedTier(b, cfg).tier);
      if (ta !== tb) return ta - tb;
      var va = VERDICT_RANK[verdictFor(a, cfg).level], vb = VERDICT_RANK[verdictFor(b, cfg).level];
      if (va !== vb) return va - vb;
      var ra = RESTRICTION_RANK[a.restriction] == null ? 2 : RESTRICTION_RANK[a.restriction];
      var rb = RESTRICTION_RANK[b.restriction] == null ? 2 : RESTRICTION_RANK[b.restriction];
      return lowFirst === false ? rb - ra : ra - rb;
    });
  }
  /* 第一屏本机推荐组合结论（大模型优先低限制） */
  function recommendCombo(cfg, lowFirst) {
    cfg = cfg || {};
    if (deviceKind(cfg) === 'phone') {
      var pram = cfg.ramGB || 0;
      /* v3.62 手机下不了 search-only 无审核版（files空、需电脑版搜索），
         推荐/默认勾选改推手机能直接下的官方 qwen3-4b，不再默认勾下不了的 */
      var ppicks = pram >= 8 ? ['lightgbm', 'kronos-small', 'chronos-bolt-small', 'cryptobert', 'qwen3-4b']
        : pram >= 6 ? ['lightgbm', 'kronos-small', 'chronos-bolt-small']
        : ['lightgbm', 'kronos-mini'];
      return { picks: ppicks, explain: pram >= 8 ? ppicks[ppicks.length - 1] : null, deep: null,
        text: '本机是手机（' + (pram ? Math.round(pram) + 'GB档' : '内存未知') +
          '）：推荐 ' + ppicks.join(' + ') +
          (pram >= 8 ? '（无审核版需电脑版搜索下载，手机推荐官方版）' : '') +
          '。Qwen4/9B大模型手机跑不了已标⛔防白下；下载自动优化地址、自动加载、更新App不重下；' +
          '大模型解释发热耗电，建议插电+仅WiFi下载。电脑版才有完整目录与Qwen4按内存分档。' };
    }
    var ram = cfg.ramGB || 0, vram = cfg.vramGB == null ? 0 : cfg.vramGB;
    var picks = ['lightgbm'];
    picks.push(vram >= 2 ? 'kronos-base' : ram >= 4 ? 'kronos-small' : 'kronos-mini');
    picks.push(vram >= 2 ? 'chronos-2' : 'chronos-bolt-small');
    if (ram >= 8) picks.push('cryptobert');
    var explain = null, deep = null;
    if (vram >= 6 && ram >= 16) explain = lowFirst === false ? 'qwen35-9b' : 'qwen35-9b-low';
    else if (vram >= 4 && ram >= 8) explain = lowFirst === false ? 'qwen3-4b' : 'qwen35-4b-low';
    if (explain) picks.push(explain);
    if (ram >= 64 && vram >= 8) deep = lowFirst === false ? 'qwen4-q4kxl' : 'qwen4-q4kxl-low';
    else if (ram >= 32 && vram >= 8) deep = lowFirst === false ? 'qwen4-iq3xxs' : 'qwen4-iq3xxs-low';
    else if (ram >= 16 && vram >= 8) deep = lowFirst === false ? 'qwen4-iq2xxs' : 'qwen4-iq2xxs-low';
    if (deep) picks.push(deep);
    var prof = profileGpu(cfg.gpu);
    return { picks: picks, explain: explain, deep: deep,
      text: '本机推荐组合：LightGBM 主判 + ' + (vram >= 2 ? 'Kronos-base' : 'Kronos-small/mini') +
        ' 形态 + ' + (vram >= 2 ? 'Chronos-2' : 'Chronos-Bolt') + ' 风险' +
        (ram >= 8 ? ' + CryptoBERT 情绪' : '') +
        (explain ? ' + ' + explain + ' 常驻解释' : '（显存/内存不足，暂不下本地大模型）') +
        (deep ? ' + ' + deep + ' 按需深度复盘' : '') +
        '。后端：' + prof.backend + '。大模型只解释不下单，影子证据验证门不过不影响正式提醒。' };
  }
  /* ── 两端区分 + 五档速度标签 ── */
  function deviceKind(cfg) {
    cfg = cfg || {};
    if (cfg.isPhone) return 'phone';
    if (cfg.isDesktop) return 'desktop';
    return 'web';
  }
  var PHONE_OK = ['lightgbm', 'kronos-mini', 'kronos-small', 'chronos-bolt-small',
    'cryptobert', 'qwen35-4b-low', 'qwen3-4b'];
  function runsOn(m) {
    if (m.excluded) return '两端不下';
    return PHONE_OK.indexOf(m.id) >= 0 ? '两端可跑' : '电脑可跑';
  }
  var TIERS = ['⚡极速', '✅稳定', '🟡可跑', '🟠不建议', '⛔跑不了'];
  var TIER_COLOR = { '⚡极速': '#22c55e', '✅稳定': '#38bdf8', '🟡可跑': '#eab308',
    '🟠不建议': '#f97316', '⛔跑不了': '#ef4444' };
  /* 五档预估：速度为预估标注，下载启用后本机测速更新实测 */
  function speedTier(m, cfg) {
    cfg = cfg || {};
    var kind = deviceKind(cfg), ram = cfg.ramGB || 0, vram = cfg.vramGB == null ? 0 : cfg.vramGB;
    function T(tier, speed, extra) {
      return { tier: tier, color: TIER_COLOR[tier], speed: speed,
        resident: m.sizeMB ? ('占用约' + fmtSize(m.sizeMB) + (m.group === '本地解释' ? '，可常驻' : '，按需加载')) : '内置常驻',
        heat: kind === 'phone' ? (m.sizeMB > 1000 ? '发热耗电：高，插电+WiFi用' :
          m.sizeMB > 200 ? '发热耗电：中' : '发热耗电：低') : '',
        why: extra || '' };
    }
    if (m.excluded) return T('⛔跑不了', '不可下载', m.excluded);
    if (m.builtin) return T('⚡极速', '毫秒级评分');
    if (kind === 'phone') {
      if (PHONE_OK.indexOf(m.id) < 0)
        return T('⛔跑不了', '手机跑不了', '大模型需电脑：内存差 ' +
          Math.max(0, m.minRamGB - ram) + 'GB 且无独显，别白下占存储');
      if (m.id === 'qwen35-4b-low' || m.id === 'qwen3-4b') {
        if (ram >= 8) return T('🟡可跑', '预估 5-10 tok/s（小量化）', '8GB档可跑，解释慢且发热');
        if (ram >= 6) return T('🟠不建议', '预估 3-6 tok/s', '6GB档勉强，易杀后台');
        return T('⛔跑不了', '手机跑不了', '内存差 ' + (8 - ram) + 'GB（需8GB档）');
      }
      if (ram >= 8) return T(m.sizeMB <= 200 ? '⚡极速' : '✅稳定', '预估延迟 <1秒/次');
      if (ram >= 6) return T('✅稳定', '预估延迟 1-2秒/次');
      if (ram >= 4) return T(m.sizeMB <= 200 ? '🟡可跑' : '🟠不建议', '预估延迟 2-4秒/次', '4GB档只下小模型');
      return T('⛔跑不了', '手机跑不了', '内存差 ' + Math.max(0, 4 - ram) + 'GB（需4GB档）');
    }
    if (ram && ram < m.minRamGB)
      return T('⛔跑不了', '跑不了', '内存差 ' + (m.minRamGB - ram) + 'GB（需' + m.minRamGB + 'GB）');
    if (m.group === '主判' || m.group === 'K线形态' || m.group === '波动风险')
      return T(vram >= 2 || m.sizeMB <= 200 ? '⚡极速' : '✅稳定', '预估延迟 <0.5秒/次');
    if (m.group === '新闻情绪') return T('✅稳定', '预估延迟 <1秒/条');
    if (m.id.indexOf('qwen35-9b') === 0 || m.id === 'qwen3-4b' || m.id === 'qwen35-4b-low')
      return vram >= 6 ? T('✅稳定', '预估 25-40 tok/s（整模型进显存）')
        : T('🟡可跑', '预估 8-15 tok/s（部分卸载内存）');
    if (m.group === '深度复盘') {
      if (ram >= 64) return T('🟡可跑', '预估 12-20 tok/s（专家放内存）');
      if (ram >= 32) return T('🟡可跑', '预估 12-20 tok/s（专家放内存）', '32GB稳妥档');
      return T('🟠不建议', '预估 8-15 tok/s', '16GB档能跑但质量损失明显');
    }
    return T('🟡可跑', '速度待实测');
  }
  /* 实测降档：实测速度 < 预估下限 60% 降一档 */
  function applyBench(est, bench) {
    if (!bench || !bench.tokPerSec || !est) return est;
    var m2 = /预估\s*([\d.]+)/.exec(est.speed || '');
    var out = Object.assign({}, est);
    out.speed = '实测 ' + bench.tokPerSec + ' tok/s（' +
      new Date(bench.at).toLocaleString('zh-CN') + '）';
    if (m2 && bench.tokPerSec < parseFloat(m2[1]) * 0.6) {
      var i = TIERS.indexOf(est.tier);
      if (i >= 0 && i < TIERS.length - 1) {
        out.tier = TIERS[i + 1]; out.color = TIER_COLOR[out.tier];
        out.why = (out.why ? out.why + '；' : '') + '实测低于预估，已降一档';
      }
    }
    return out;
  }
  /* 手动选档（识别失败或想预看） */
  var MANUAL_TIERS = [
    { key: 'auto', label: '自动检测', cfg: null },
    { key: '1080ti-16', label: 'GTX 1080 Ti 11GB + 16GB内存', cfg: { gpu: 'NVIDIA GeForce GTX 1080 Ti', vramGB: 11, ramGB: 16, cores: 8, isDesktop: true } },
    { key: '1080ti-32', label: 'GTX 1080 Ti 11GB + 32GB内存', cfg: { gpu: 'NVIDIA GeForce GTX 1080 Ti', vramGB: 11, ramGB: 32, cores: 8, isDesktop: true } },
    { key: '1080ti-64', label: 'GTX 1080 Ti 11GB + 64GB内存', cfg: { gpu: 'NVIDIA GeForce GTX 1080 Ti', vramGB: 11, ramGB: 64, cores: 8, isDesktop: true } },
    { key: 'igpu', label: '无独显（核显）+ 16GB内存', cfg: { gpu: 'Intel UHD Graphics', vramGB: 0, ramGB: 16, cores: 8, isDesktop: true } },
    { key: 'amd', label: 'AMD RX 6700 12GB + 32GB内存', cfg: { gpu: 'AMD Radeon RX 6700', vramGB: 12, ramGB: 32, cores: 8, isDesktop: true } },
    { key: 'phone-8', label: '手机 8GB内存档', cfg: { gpu: '', vramGB: 0, ramGB: 8, cores: 8, isPhone: true } },
    { key: 'phone-6', label: '手机 6GB内存档', cfg: { gpu: '', vramGB: 0, ramGB: 6, cores: 8, isPhone: true } },
    { key: 'phone-4', label: '手机 4GB内存档', cfg: { gpu: '', vramGB: 0, ramGB: 4, cores: 8, isPhone: true } },
    { key: '24gb', label: 'RTX 3090/4090 24GB + 64GB内存', cfg: { gpu: 'NVIDIA GeForce RTX 4090', vramGB: 24, ramGB: 64, cores: 16, isDesktop: true } }
  ];
  /* v3.51 自动搜索有效地址：生成候选地址清单，桌面版主进程并行探测后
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
  /* v3.62 显存校正：系统上报贴着4GB上限且明显低于型号已知值
     （如1080Ti报4GB、已知11GB）按已知值校正并标注估算；
     上报3GB的真小显存不乱改。返回 {vramGB, estimated, reportedGB} */
  function correctVram(gpuName, reportedGB) {
    var known = estimateVram(gpuName);
    var rep = (reportedGB == null || isNaN(reportedGB)) ? null : Number(reportedGB);
    if (known && rep == null) return { vramGB: known, estimated: true, reportedGB: null };
    if (known && rep >= 3.5 && known > rep * 1.5)
      return { vramGB: known, estimated: true, reportedGB: rep };
    return { vramGB: rep, estimated: false, reportedGB: rep };
  }
  /* 手机下不了的模型：files空且只有search（需电脑版搜索下载） */
  function phoneBlocked(m, cfg) {
    return deviceKind(cfg) === 'phone' && !m.builtin && !m.excluded &&
      !(m.files && m.files.length) && !!m.search;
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
      tier = '高配独显'; picks = ['lightgbm', 'kronos-base', 'chronos-2', 'cryptobert', 'qwen35-9b-low'];
      why = '显存够：Kronos-base+Chronos-2+CryptoBERT+Qwen3.5-9B无审核版可共存。';
    } else if (vram >= 4) {
      tier = '中配'; picks = ['lightgbm', 'kronos-base', 'chronos-2', 'qwen35-4b-low'];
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
    var nativeRam = null, nativeCores = null, nativeExtra = {};
    try { if (root && root.ChainRadarNative && root.ChainRadarNative.modelScan) {
      var sc0 = JSON.parse(root.ChainRadarNative.modelScan());
      nativeRam = sc0.ramGB || null; nativeCores = sc0.cores || null;
      nativeExtra = sc0; } } catch (e) {}
    return { deviceModel: nativeExtra.deviceModel || '', soc: nativeExtra.soc || '',
      androidVersion: nativeExtra.androidVersion || '', freeGB: nativeExtra.freeGB,
      totalGB: nativeExtra.totalGB,
      cores: nativeCores || navigator.hardwareConcurrency || null,
      ramGB: nativeRam || navigator.deviceMemory || null, gpu: gpu,
      vramGB: estimateVram(gpu),
      isDesktop: !!(root && root.ChainRadarDesktop && root.ChainRadarDesktop.downloadModel),
      isPhone: !!(root && root.ChainRadarNative && root.ChainRadarNative.modelDownload) };
  }
  /* v3.62 防闪烁:sysInfo/modelDir 只取一次并缓存。旧版 sysInfo 回调里
     无条件 render(el),render 又调 sysInfo,形成无限整页重绘循环,
     卡片按钮前后闪、点按被重建的 DOM 吞掉。 */
  var sysInfoCache = null, sysInfoFetching = false, dirCache = null, dirFetching = false;
  function setTextIfChanged(n, t) { if (n && n.textContent !== t) n.textContent = t; }
  function render(el) {
    if (!el) return;
    if (root) root.__cr332El = el;
    autoLoad();
    var cfg = detectBrowser();
    if (sysInfoCache) { cfg.cores = sysInfoCache.cores || cfg.cores;
      cfg.ramGB = sysInfoCache.ramGB || cfg.ramGB;
      if (sysInfoCache.gpu) { cfg.gpu = sysInfoCache.gpu;
        cfg.vramGB = sysInfoCache.vramGB != null ? sysInfoCache.vramGB
          : estimateVram(sysInfoCache.gpu);
        cfg.vramEstimated = !!sysInfoCache.vramEstimated;
        cfg.vramReportedGB = sysInfoCache.vramReportedGB; }
      cfg.cpu = sysInfoCache.cpu || cfg.cpu; cfg.driver = sysInfoCache.driver || cfg.driver; }
    /* v3.62 显存校正（1080Ti上报4GB→按型号11GB估算），结论按校正值算 */
    var _vc = correctVram(cfg.gpu, cfg.vramGB);
    cfg.vramGB = _vc.vramGB;
    if (_vc.estimated) { cfg.vramEstimated = true;
      if (cfg.vramReportedGB == null) cfg.vramReportedGB = _vc.reportedGB; }
    var rec = recommend(cfg);
    var st = loadState();
    var prefs = loadState().__prefs || {};
    var lowFirst = prefs.lowFirst !== false;
    var manualKey = prefs.manualTier || 'auto';
    var manual = MANUAL_TIERS.filter(function (t) { return t.key === manualKey; })[0];
    if (manual && manual.cfg) { cfg = Object.assign({}, cfg, manual.cfg);
      cfg.vramEstimated = false; cfg.vramReportedGB = null; }
    var prof = profileGpu(cfg.gpu);
    var combo = recommendCombo(cfg, lowFirst);
    var html = '<div class="mine-card"><h3>本地模型中心 <span class="ver-badge">v' + VERSION + '</span></h3>' +
      '<div style="border:2px solid #f59e0b;border-radius:10px;padding:10px;margin:6px 0;background:rgba(245,158,11,.08)">' +
      '<b style="font-size:16px">🖥 本机硬件（第一屏）</b>' +
      '<p class="muted small" id="cr332Cfg" style="margin:4px 0">检测中…</p>' +
      '<p class="muted small" style="margin:4px 0">显卡：<b>' + esc(cfg.gpu || '未检测到（识别失败可手动选档）') + '</b>' +
      (cfg.vramGB != null ? ' · 显存约' + cfg.vramGB + 'GB' +
        (cfg.vramEstimated ? '（按型号估算' +
          (cfg.vramReportedGB != null ? '，系统上报' + cfg.vramReportedGB + 'GB' : '') + '）' : '')
        : ' · 显存未知') +
      (cfg.driver ? ' · 驱动 ' + esc(cfg.driver) : ' · 驱动未知') +
      ' · 架构 ' + esc(prof.arch) + '（' + esc(prof.cc) + '）<br>后端：' + esc(prof.backend) +
      (prof.note ? '<br>' + esc(prof.note) : '') +
      (deviceKind(cfg) === 'phone'
        ? '<br>📱 手机：' + esc(cfg.deviceModel || '型号未知（可手动选档）') +
          ' · 芯片 ' + esc(cfg.soc || '未知') + ' · 安卓 ' + esc(cfg.androidVersion || '未知') +
          ' · 存储可用 ' + (cfg.freeGB != null ? cfg.freeGB + 'GB' : '未知') +
          (cfg.totalGB ? '/' + cfg.totalGB + 'GB' : '')
        : '<br>💻 电脑版完整目录') +
      '<br>CPU：' + esc(cfg.cpu || (cfg.cores ? cfg.cores + '核' : '未知')) +
      ' · 内存：' + (cfg.ramGB ? Math.round(cfg.ramGB) + 'GB' : '未知') +
      ' · 模型盘空间见下方文件夹卡' +
      (manual && manual.cfg ? '<br><b>当前为手动选档：' + esc(manual.label) + '</b>（结论按此档估算）' : '') +
      '</p>' +
      '<p style="margin:6px 0"><b>✅ ' + esc(combo.text) + '</b></p>' +
      '<p class="muted small" style="margin:4px 0">安全：只下白名单可信发布者（' + TRUSTED.join('/') +
      '）免登录 GGUF/safetensors，主权重文件强制校验SHA256（拿不到登记哈希不放行）、不符删掉换源；config/tokenizer等小文件无登记哈希时放行；不收不明魔改，不承诺无病毒；' +
      'llama.cpp 禁用 RPC、只监听 127.0.0.1、随机 API 密钥。低限制版质量可能下降，官方备选一键切换。</p>' +
      '<div class="btn-row" style="flex-wrap:wrap;gap:6px">' +
      '<label>手动选档 <select id="cr332Tier">' +
      MANUAL_TIERS.map(function (t) {
        return '<option value="' + t.key + '"' + (t.key === manualKey ? ' selected' : '') + '>' + esc(t.label) + '</option>';
      }).join('') + '</select></label>' +
      '<label><input type="checkbox" id="cr332LowFirst"' + (lowFirst ? ' checked' : '') +
      '> 无审核/低限制优先排序</label></div>' +
      '<p style="margin:6px 0"><input id="cr332Search" type="search" placeholder="搜模型：输字母即过滤（如 qwen / kronos / 无审核）" style="width:100%;padding:9px" autocomplete="off"></p>' +
      '<div class="btn-row" id="cr332Groups" style="flex-wrap:wrap;gap:6px">' +
      ['全部'].concat(GROUPS).map(function (g) {
        return '<button class="btn ghost sm" data-cr332group="' + g + '">' + g + '</button>';
      }).join('') + '</div>' +
      '<div class="btn-row" style="flex-wrap:wrap;gap:6px;margin-top:6px">' +
      ['全部档'].concat(TIERS).map(function (t) {
        return '<button class="btn ghost sm" data-cr332tier="' + t + '">' + t + '</button>';
      }).join('') +
      '<label><input type="checkbox" id="cr332WifiOnly"' + (prefs.wifiOnly ? ' checked' : '') +
      '> 仅WiFi下载（手机防耗流量）</label></div></div>' +
      '<p class="muted small">推荐档：<b>' + esc(rec.tier) + '</b>。' + esc(rec.why) + '</p>';
    html += '<div style="border:1px solid rgba(255,150,40,.55);border-radius:8px;padding:8px;margin:6px 0">' +
      '<b>模型下载文件夹</b> <span class="muted small" id="cr332DirInfo">自动寻找中…</span>' +
      '<p class="muted small" id="cr332DirPath" style="word-break:break-all;margin:4px 0">—</p>' +
      '<div class="btn-row"><button class="btn sm" id="cr332DirAuto">自动寻找大容量固态</button>' +
      '<button class="btn ghost sm" id="cr332DirPick">手动选择文件夹</button>' +
      '<button class="btn ghost sm" id="cr332DirOpen">打开文件夹</button></div>' +
      '<p class="muted small" style="margin:4px 0"><input id="cr332DirInput" type="text" ' +
      'placeholder="或手动填路径，如 D:\\ChainRadarModels" style="width:70%"> ' +
      '<button class="btn ghost sm" id="cr332DirSave">保存路径</button></p>' +
      '<p class="muted small">路径会记住：更新软件后自动找回这个文件夹，已下载模型不用重下。</p></div>' +
      '<p class="muted small">下载源（手动切换）：<label><input type="radio" name="cr332src" value="auto" checked> <b>自动测速选最快（推荐）</b></label> ' +
      '<label><input type="radio" name="cr332src" value="cn"> 国内镜像</label> ' +
      '<label><input type="radio" name="cr332src" value="intl"> 国外官方/CDN</label></p>' +
      '<p class="muted small">每模型多候选地址并行测速（限流）选最快有效，慢或失败自动切换断点续传，记住最快地址下次优先、7天复测；进度显示来源/速度/剩余时间。</p>' +
      '<div style="border:2px solid #ff8c1a;border-radius:8px;padding:10px;margin:8px 0;background:rgba(255,140,26,.12)">' +
      '<b style="font-size:16px">模型下完怎么用？点下面橙色大按钮启用 ↓</b>' +
      '<p class="muted small" style="margin:4px 0">启用后模型加入影子证据运行（只记录验证，不影响正式提醒、不喊单）。每个已下载模型下面也有单独的启用/删除按钮。</p>' +
      '<button id="cr332EnableAll" style="background:#ff8c1a;color:#111;border:0;border-radius:8px;padding:12px 18px;font-size:16px;font-weight:700;cursor:pointer;width:100%">▶ 一键启用全部已下载模型</button>' +
      '<p class="muted small" id="cr332EnableMsg" style="margin:4px 0"></p></div>';
    var lastGroup = '';
    sortCatalog(CATALOG, cfg, lowFirst).forEach(function (m) {
      /* v3.62 deleted 是持久状态：render/showDir/autoLoad 都尊重，
         只有真重新下载完成或用户撤销才恢复 done */
      var deleted = !!(st[m.id] && st[m.id].status === 'deleted');
      var done = !deleted && (m.builtin || (st[m.id] && st[m.id].status === 'done'));
      var isRec = combo.picks.indexOf(m.id) >= 0;
      var pBlocked = phoneBlocked(m, cfg); /* 手机下不了search-only，不默认勾选 */
      var isLLM = m.group === '本地解释' || m.group === '深度复盘';
      var vd = verdictFor(m, cfg);
      var stier = applyBench(speedTier(m, cfg), st[m.id] && st[m.id].bench);
      var cantRun = stier.tier === '⛔跑不了';
      if (m.group !== lastGroup) { lastGroup = m.group;
        html += '<h4 style="margin:14px 0 2px" data-cr332grouphead="' + esc(m.group) + '">' + esc(m.group) + '</h4>'; }
      html += '<div data-cr332card="' + m.id + '" data-group="' + esc(m.group) + '" data-search="' +
        esc((m.name + ' ' + m.group + ' ' + m.restriction + ' ' + m.base + ' ' + m.publisher).toLowerCase()) +
        '" data-tier="' + esc(stier.tier) + '" style="border-top:1px solid rgba(128,140,160,.25);padding:8px 0">' +
        '<label><input type="checkbox" class="cr332pick" value="' + m.id + '"' +
        (isRec && !done && !cantRun && !pBlocked ? ' checked' : '') +
        (m.builtin || cantRun || pBlocked ? ' disabled' : '') +
        '> <b>' + esc(m.name) + '</b></label> ' +
        (isRec ? '<span class="ver-badge">本机推荐' + (pBlocked ? '（需电脑版下载）' : '') + '</span> ' : '') +
        (pBlocked && !isRec ? '<span class="ver-badge">需电脑版下载</span> ' : '') +
        '<span class="ver-badge">' + esc(m.restriction) + '</span> ' +
        '<span class="ver-badge" style="background:' + stier.color + ';color:#111">' + esc(stier.tier) + '</span> ' +
        '<span class="ver-badge">' + esc(runsOn(m)) + '</span> ' +
        '<span class="muted small">' + (m.sizeApprox ? '约' : '') + fmtSize(m.sizeMB) +
        ' · 需内存≥' + m.minRamGB + 'GB · 显存≥' + m.minVramGB + 'GB · ' + esc(m.license) + '</span>' +
        '<p class="muted small" style="margin:3px 0">' + esc(m.role) + '</p>' +
        '<p class="muted small" style="margin:3px 0">基座 ' + esc(m.base) + ' · 发布者 ' + esc(m.publisher) +
        ' · 下载量 ' + (m.search ? '下载时按白名单仓库实时取最高' : '官方仓库') +
        ' · 本机结论：<b>' + esc(stier.tier) + '</b> ' + esc(stier.speed) + ' · ' + esc(stier.resident) +
        (stier.heat ? ' · ' + esc(stier.heat) : '') +
        (stier.why ? '（' + esc(stier.why) + '）' : '') +
        (m.excluded ? '<br><b style="color:#f87171">' + esc(m.excluded) + '</b>' : '') + '</p>' +
        '<span class="muted small" id="cr332st-' + m.id + '">' +
        (m.builtin ? '已内置，影子运行' : deleted ? '已删除（可撤销恢复，或重新勾选下载）' :
          pBlocked && !done ? '需电脑版下载：手机下不了搜索版，请勾官方备选或小模型' :
          cantRun ? '⛔跑不了，禁用下载（见上差多少）' :
          done ? '已下载（' + esc(st[m.id].source || '') + '）' : '未下载') +
        '</span> <span class="muted small" id="cr332pg-' + m.id + '"></span>' +
        /* v3.62 撤销入口状态驱动渲染，重绘后不消失 */
        (deleted && !m.builtin && !m.excluded
          ? ' <button class="cr332undo" data-id="' + m.id + '" data-trash="' +
            esc(st[m.id].trash || '') + '" style="background:#334155;color:#fff;border:0;' +
            'border-radius:6px;padding:8px 14px;font-size:14px;font-weight:700;cursor:pointer">↩ 撤销删除</button>'
          : '') +
        (m.builtin || m.excluded ? '' :
          /* v3.56 未下载时启用/删除置灰禁用,不许看起来能点 */
          ' <button class="cr332enable" data-id="' + m.id + '" id="cr332en-' + m.id + '"' +
          (done ? '' : ' disabled title="还没下载，先勾选下载，下完自动启用"') +
          ' style="background:' + (!done ? '#475569' : (st[m.id] && st[m.id].enabled) ? '#2ecc71' : '#ff8c1a') +
          ';color:' + (!done ? '#cbd5e1' : '#111') + ';border:0;border-radius:6px;padding:8px 14px;font-size:14px;font-weight:700;cursor:' +
          (done ? 'pointer' : 'not-allowed') + ';opacity:' + (done ? '1' : '.65') + '">' +
          (!done ? '未下载·先下载' : (st[m.id] && st[m.id].enabled) ? '● 已启用·影子运行中（点停用）' : '▶ 启用这个模型') + '</button>' +
          ' <button class="cr332del" data-id="' + m.id + '"' +
          (done ? '' : ' disabled title="还没下载，没有可删的文件"') +
          ' style="background:' + (done ? '#dc2626' : '#475569') + ';color:#fff;border:0;border-radius:6px;padding:8px 14px;font-size:14px;font-weight:700;cursor:' +
          (done ? 'pointer' : 'not-allowed') + ';opacity:' + (done ? '1' : '.65') + '">🗑 删除</button>' +
          /* v3.62 tok/s 测速只对本地大模型(LLM)有意义；Kronos/Chronos/CryptoBERT
             不是生成模型，不拿Qwen速度冒充它们的成绩 */
          (done && isLLM ? ' <button class="cr332bench" data-id="' + m.id + '" style="background:#0ea5e9;color:#fff;border:0;border-radius:6px;padding:8px 12px;cursor:pointer">⏱ 本机测速</button>'
            : done ? ' <button disabled title="这类模型不是生成模型，没有tok/s速度，保留预估标签" style="background:#475569;color:#cbd5e1;border:0;border-radius:6px;padding:8px 12px;cursor:not-allowed;opacity:.65">⏱ 测速仅本地大模型</button>' : '') +
          (m.fallbackId ? ' <button class="cr332fallback" data-id="' + m.fallbackId +
            '" style="background:#334155;color:#fff;border:0;border-radius:6px;padding:8px 12px;cursor:pointer">官方备选一键切换</button>' : '')) +
        '</div>';
    });
    html += '<div class="btn-row"><button class="btn sm" id="cr332Dl"' +
      (el.__cr332DlBusy ? ' disabled' : '') + '>下载勾选的模型</button>' +
      '<button class="btn ghost sm" id="cr332Cancel">取消下载</button></div>' +
      '<p class="muted small">下完只作影子证据，验证不过不影响正式提醒；不承诺收益。' +
      '主权重文件（gguf/safetensors）下完强制校验SHA256哈希（与官方仓库登记值比对，拿不到登记哈希不放行），对不上自动删掉换地址重下，防病毒防篡改；config/tokenizer等小文件无登记哈希时放行（不算权重校验）；只下gguf/safetensors等模型格式，不碰可执行文件。</p></div>';
    /* v3.62 增量更新:HTML 没变不重建 DOM(按钮状态/滚动/输入全保留);
       变了才替换,并恢复滚动位置与搜索框内容焦点,防前后闪。
       v3.62 重建前保存并恢复:用户动过的勾选/下载源单选/筛选/路径输入/
       进度文本,不再整页重建全丢。筛选存 el.__cr332Filter 跨 render 保留,
       HTML不变时闭包也不再把筛选重置。 */
    var _sameHtml = el.__cr332Html === html && !!el.firstChild;
    var _scrollEl = el, _st = 0, _searchVal = '', _searchFocus = false;
    if (!_sameHtml) {
      var _oldSearch = el.querySelector('#cr332Search');
      if (_oldSearch) { _searchVal = _oldSearch.value || '';
        _searchFocus = document.activeElement === _oldSearch; }
      var _keepPicks = {};
      Array.prototype.forEach.call(el.querySelectorAll('.cr332pick'), function (cb) {
        if (cb.dataset && cb.dataset.touched) _keepPicks[cb.value] = cb.checked;
      });
      var _keepSrc = null;
      if (el.__cr332SrcTouched) {
        var _srcChecked = el.querySelector('input[name="cr332src"]:checked');
        if (_srcChecked) _keepSrc = _srcChecked.value;
      }
      var _keepDir = null, _keepDirDirty = false, _keepDirFocus = false;
      var _oldDir = el.querySelector('#cr332DirInput');
      if (_oldDir) { _keepDir = _oldDir.value || '';
        _keepDirDirty = !!(_oldDir.dataset && _oldDir.dataset.dirty);
        _keepDirFocus = document.activeElement === _oldDir; }
      var _keepPg = {};
      Array.prototype.forEach.call(el.querySelectorAll('[id^="cr332pg-"]'), function (n) {
        if (n.textContent) _keepPg[n.id] = n.textContent;
      });
      var _oldEnableMsg = el.querySelector('#cr332EnableMsg');
      var _keepEnableMsg = _oldEnableMsg ? _oldEnableMsg.textContent : '';
      var _n = el; while (_n && _n !== document.body) {
        if (_n.scrollHeight > _n.clientHeight + 4) { _scrollEl = _n; _st = _n.scrollTop; break; }
        _n = _n.parentElement; }
      el.innerHTML = html; el.__cr332Html = html;
      if (_st) _scrollEl.scrollTop = _st;
      if (_searchVal) { var _ns = el.querySelector('#cr332Search');
        if (_ns) { _ns.value = _searchVal; if (_searchFocus) _ns.focus(); } }
      Array.prototype.forEach.call(el.querySelectorAll('.cr332pick'), function (cb) {
        if (Object.prototype.hasOwnProperty.call(_keepPicks, cb.value) && !cb.disabled) {
          cb.checked = _keepPicks[cb.value];
          if (cb.dataset) cb.dataset.touched = '1';
        }
      });
      if (_keepSrc) Array.prototype.forEach.call(
        el.querySelectorAll('input[name="cr332src"]'), function (r) {
          r.checked = r.value === _keepSrc;
        });
      var _newDir = el.querySelector('#cr332DirInput');
      if (_newDir && _keepDir != null && (_keepDirDirty || _keepDirFocus)) {
        _newDir.value = _keepDir;
        if (_keepDirDirty && _newDir.dataset) _newDir.dataset.dirty = '1';
        if (_keepDirFocus) _newDir.focus();
      }
      Object.keys(_keepPg).forEach(function (pid) {
        var pn2 = el.querySelector('#' + pid);
        if (pn2 && !pn2.textContent) pn2.textContent = _keepPg[pid];
      });
      if (_keepEnableMsg) { var _em = el.querySelector('#cr332EnableMsg');
        if (_em && !_em.textContent) _em.textContent = _keepEnableMsg; }
    }
    function savePrefs(patch) { var s9 = loadState(); s9.__prefs = Object.assign({}, s9.__prefs || {}, patch); saveState(s9); }
    var tierSel = el.querySelector('#cr332Tier');
    if (tierSel) tierSel.onchange = function () { savePrefs({ manualTier: tierSel.value }); render(el); };
    var lowCb = el.querySelector('#cr332LowFirst');
    if (lowCb) lowCb.onchange = function () { savePrefs({ lowFirst: lowCb.checked }); render(el); };
    /* v3.62 用户动过的勾选/下载源标记 touched，重建时只恢复这些，
       没动过的仍跟随最新推荐默认 */
    Array.prototype.forEach.call(el.querySelectorAll('.cr332pick'), function (cb) {
      cb.onchange = function () { if (cb.dataset) cb.dataset.touched = '1'; };
    });
    Array.prototype.forEach.call(el.querySelectorAll('input[name="cr332src"]'), function (r) {
      r.onchange = function () { el.__cr332SrcTouched = true; };
    });
    var dirInp0 = el.querySelector('#cr332DirInput');
    if (dirInp0) dirInp0.oninput = function () {
      if (dirInp0.dataset) dirInp0.dataset.dirty = '1';
    };
    var searchInp = el.querySelector('#cr332Search');
    /* v3.62 筛选状态跨 render 保留（存 el 上），闭包不再重置 */
    var _flt = el.__cr332Filter || (el.__cr332Filter = { group: '全部', tier: '全部档' });
    var curGroup = _flt.group, curTier = _flt.tier;
    function applyFilter() {
      _flt.group = curGroup; _flt.tier = curTier;
      var q = (searchInp ? searchInp.value : '').trim().toLowerCase();
      Array.prototype.forEach.call(el.querySelectorAll('[data-cr332card]'), function (card) {
        var show = (curGroup === '全部' || card.getAttribute('data-group') === curGroup) &&
          (curTier === '全部档' || card.getAttribute('data-tier') === curTier) &&
          (!q || card.getAttribute('data-search').indexOf(q) >= 0);
        card.style.display = show ? '' : 'none';
      });
      Array.prototype.forEach.call(el.querySelectorAll('[data-cr332grouphead]'), function (h) {
        h.style.display = (curGroup === '全部' || h.getAttribute('data-cr332grouphead') === curGroup) ? '' : 'none';
      });
    }
    if (searchInp) searchInp.oninput = applyFilter;
    Array.prototype.forEach.call(el.querySelectorAll('[data-cr332group]'), function (b) {
      b.onclick = function () { curGroup = b.getAttribute('data-cr332group'); applyFilter(); };
    });
    Array.prototype.forEach.call(el.querySelectorAll('[data-cr332tier]'), function (b) {
      b.onclick = function () { curTier = b.getAttribute('data-cr332tier'); applyFilter(); };
    });
    var wifiCb = el.querySelector('#cr332WifiOnly');
    if (wifiCb) wifiCb.onchange = function () { savePrefs({ wifiOnly: wifiCb.checked }); };
    /* v3.62 重建/同HTML重绑后把保留的筛选重新应用到 DOM */
    if (curGroup !== '全部' || curTier !== '全部档' ||
        (searchInp && searchInp.value)) applyFilter();
    Array.prototype.forEach.call(el.querySelectorAll('.cr332bench'), function (b) {
      b.onclick = function () {
        var id = b.getAttribute('data-id');
        var pg = el.querySelector('#cr332pg-' + id);
        var bridge3 = root && root.ChainRadarDesktop;
        if (!bridge3 || !bridge3.localModelExplain) {
          if (pg) pg.textContent = '测速需电脑版已启用本地Qwen；手机/网页保留预估标签';
          return;
        }
        b.disabled = true; var _bt = b.textContent; b.textContent = '⏱ 测速中…';
        if (pg) pg.textContent = '测速中…';
        var t0 = Date.now();
        /* v3.62 finally 必恢复按钮（成功走 render 重建也恢复旧节点兜底）；
           空文本/ok:false 不记录成绩，不再记假的 1 tok/s */
        bridge3.localModelExplain({ system: '只回复一句话', question: '用一句话解释什么是资金费率' })
          .then(function (r) {
            if (!r || r.ok === false || !r.text || !String(r.text).trim()) {
              if (pg) pg.textContent = '测速无返回，未记录成绩（保留预估）' +
                (r && r.reason ? '：' + r.reason : '');
              return;
            }
            var sec = Math.max(0.1, (Date.now() - t0) / 1000);
            var tok = Math.max(0.1, Math.round(r.text.length / 1.5 / sec * 10) / 10);
            var s10 = loadState(); s10[id] = s10[id] || {};
            s10[id].bench = { tokPerSec: tok, at: Date.now() }; saveState(s10);
            render(el);
          }).catch(function (e) {
            if (pg) pg.textContent = '测速失败保留预估：' + ((e && e.message) || e);
          }).then(function () {
            b.disabled = false; b.textContent = _bt;
          });
      };
    });
    Array.prototype.forEach.call(el.querySelectorAll('.cr332fallback'), function (b) {
      b.onclick = function () {
        var id = b.getAttribute('data-id');
        var card = el.querySelector('[data-cr332card="' + id + '"]');
        var pick = card && card.querySelector('.cr332pick');
        if (pick && !pick.disabled) { pick.checked = true;
          if (pick.dataset) pick.dataset.touched = '1'; }
        if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        var pg = el.querySelector('#cr332pg-' + id);
        if (pg) pg.textContent = '已切换到官方备选并勾选，点下方「下载勾选的模型」';
      };
    });
    Array.prototype.forEach.call(el.querySelectorAll('.cr332del'), function (b) {
      b.onclick = function () {
        var id = b.getAttribute('data-id');
        if (!confirm('删除这个模型？删后可撤销恢复。')) return;
        var bridge2 = root && root.ChainRadarDesktop;
        var pg = el.querySelector('#cr332pg-' + id);
        function afterDelete(trash) {
          /* v3.62 删除持久化 trash 路径；清 dirCache 该项防 showDir 用旧
             installed 复活；清 __doneSeen 防重下 done 被吞；禁用相关按钮；
             render 状态驱动出撤销按钮（重绘不消失） */
          var s8 = loadState(); s8[id] = s8[id] || {};
          s8[id].status = 'deleted'; s8[id].enabled = false;
          s8[id].trash = trash || ''; s8[id].deletedAt = Date.now(); saveState(s8);
          if (dirCache && dirCache.installed) delete dirCache.installed[id];
          if (el.__doneSeen) delete el.__doneSeen[id];
          ['#cr332en-' + id].forEach(function (sel) {
            var btn = el.querySelector(sel); if (btn) btn.disabled = true;
          });
          b.disabled = true;
          if (pg) pg.textContent = '已删除，可点「撤销删除」恢复';
          render(el);
        }
        if (bridge2 && bridge2.deleteModel) {
          bridge2.deleteModel(id).then(function (r) { afterDelete(r && r.trash); })
            .catch(function (e) { if (pg) pg.textContent = '删除失败：' + ((e && e.message) || e); });
        } else afterDelete(null);
      };
    });
    /* v3.62 撤销删除（状态驱动按钮，每次 render 重新绑定） */
    Array.prototype.forEach.call(el.querySelectorAll('.cr332undo'), function (b) {
      b.onclick = function () {
        var id = b.getAttribute('data-id');
        var trash = b.getAttribute('data-trash') || '';
        var bridge2 = root && root.ChainRadarDesktop;
        var pg = el.querySelector('#cr332pg-' + id);
        function afterUndo() {
          var s8 = loadState(); s8[id] = s8[id] || {};
          s8[id].status = 'done'; s8[id].enabled = true;
          delete s8[id].trash; delete s8[id].deletedAt; saveState(s8);
          dirCache = null; /* 重新扫文件夹 installed，不用旧缓存 */
          if (pg) pg.textContent = '已撤销删除，模型恢复';
          render(el);
        }
        if (bridge2 && bridge2.deleteModelUndo && trash) {
          b.disabled = true;
          bridge2.deleteModelUndo(id, trash).then(afterUndo)
            .catch(function (e) { b.disabled = false;
              if (pg) pg.textContent = '撤销失败：' + ((e && e.message) || e); });
        } else afterUndo(); /* 手机/网页删除只改状态，撤销即恢复 */
      };
    });
    function showCfg(c) {
      var n = el.querySelector('#cr332Cfg'); if (!n) return;
      n.textContent = '本机：' + (c.cores ? c.cores + '核' : '核数未知') + ' · 内存' +
        (c.ramGB ? Math.round(c.ramGB) + 'GB' : '未知') + ' · 显卡' + (c.gpu || '未检测到') +
        (c.vramGB != null ? '（约' + c.vramGB + 'GB显存' +
          (c.vramEstimated ? '，按型号估算' +
            (c.vramReportedGB != null ? '，系统上报' + c.vramReportedGB + 'GB' : '') : '') + '）' : '') +
        (c.isDesktop ? ' · 电脑版可直接下载' : c.isPhone ? ' · App版可直接下载到手机，下完自动加载' : ' · 网页版请用App/电脑版下载');
    }
    showCfg(cfg);
    var bridge = root && root.ChainRadarDesktop;
    if (bridge && bridge.sysInfo && !sysInfoCache && !sysInfoFetching) {
      sysInfoFetching = true;
      bridge.sysInfo().then(function (s) {
        sysInfoFetching = false;
        if (!s) return;
        sysInfoCache = s; /* 缓存后 render 不再调 sysInfo,循环断开,只补绘一次 */
        if (!(manual && manual.cfg)) render(el);
      }).catch(function () { sysInfoFetching = false; });
    }
    if (bridge && bridge.onModelProgress) {
      bridge.onModelProgress(function (p) {
        var n = el.querySelector('#cr332pg-' + p.id); if (!n) return;
        var _pt = p.error ? ('失败：' + p.error) :
          p.note ? p.note :
          (p.done ? '完成' : ('下载中 ' + (p.pct != null ? p.pct + '%' : '') +
            (p.host ? ' · 来源 ' + p.host : '') + (p.speed ? ' · ' + p.speed : '') +
            (p.eta ? ' · ' + p.eta : '') + (p.file ? ' ' + p.file : '')));
        setTextIfChanged(n, _pt); /* 进度文本没变不碰 DOM */
        if (p.done && !p.error && !(el.__doneSeen && el.__doneSeen[p.id])) {
          (el.__doneSeen = el.__doneSeen || {})[p.id] = 1;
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
      setTextIfChanged(dp, s.dir || '—');
      /* v3.62 路径输入聚焦/已手填修改时不覆盖 */
      var inp = el.querySelector('#cr332DirInput');
      if (inp && s.dir && document.activeElement !== inp &&
          !(inp.dataset && inp.dataset.dirty)) inp.value = s.dir;
      if (di) setTextIfChanged(di, (s.drive ? (s.drive.letter + ' ' + s.drive.media +
        (s.drive.freeGB != null ? ' · 可用' + s.drive.freeGB + 'GB' : '')) : '') +
        (s.note ? ' · ' + s.note : '') + (s.canceled ? ' · 已取消' : ''));
      if (s.installed) Object.keys(s.installed).forEach(function (id) {
        /* v3.62 已删除的不被旧 installed 复活（真重下/撤销才恢复） */
        var _cur = loadState()[id];
        if (_cur && _cur.status === 'deleted') return;
        var sn = el.querySelector('#cr332st-' + id);
        if (sn) sn.textContent = '已下载（' + s.installed[id].sizeMB + 'MB，在上面文件夹里）';
        var s3 = loadState(); s3[id] = s3[id] || {};
        if (s3[id].status !== 'done' || s3[id].enabled == null) {
          s3[id].status = 'done'; s3[id].at = Date.now(); s3[id].source = '本地文件夹';
          if (s3[id].enabled == null) s3[id].enabled = true; saveState(s3); }
        var eb = el.querySelector('#cr332en-' + id);
        if (eb && s3[id].enabled) { setTextIfChanged(eb, '● 已启用·影子运行中（点停用）');
          if (eb.style.background !== 'rgb(46, 204, 113)') eb.style.background = '#2ecc71';
          if (eb.disabled) eb.disabled = false; }
      });
    }
    function dirCall(fn) {
      if (!bridge || !fn) { alert('手动选文件夹请在电脑版操作'); return; }
      return fn().then(function (r) { if (r && r.dir) dirCache = r; showDir(r); }).catch(function (e) {
        var di = el.querySelector('#cr332DirInfo');
        if (di) di.textContent = '失败：' + ((e && e.message) || e);
      });
    }
    if (bridge && bridge.modelDirGet) {
      if (dirCache) showDir(dirCache);
      else if (!dirFetching) { dirFetching = true;
        dirCall(function () { return bridge.modelDirGet(); })
          .then(function () { dirFetching = false; }, function () { dirFetching = false; }); }
    }
    else if (root.ChainRadarNative && root.ChainRadarNative.modelScan) {
      try { var sc = JSON.parse(root.ChainRadarNative.modelScan());
        cfg.ramGB = sc.ramGB || cfg.ramGB; cfg.cores = sc.cores || cfg.cores;
        cfg.deviceModel = sc.deviceModel || ''; cfg.soc = sc.soc || '';
        cfg.androidVersion = sc.androidVersion || ''; cfg.freeGB = sc.freeGB;
        cfg.totalGB = sc.totalGB;
        if (!(manual && manual.cfg) && !el.__phoneRerendered) {
          el.__phoneRerendered = true; render(el); return;
        }
        showCfg(cfg);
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
      /* v3.62 防连点/并发：一次只跑一轮，勾选的模型顺序下载，
         不再全部同时开下写坏同一 .part；取消按钮停当前这个 */
      if (el.__cr332DlBusy) { alert('已有模型正在下载，请等它下完或先点「取消下载」'); return; }
      var srcEl = el.querySelector('input[name="cr332src"]:checked');
      var source = srcEl ? srcEl.value : 'auto';
      var picks = Array.prototype.slice.call(el.querySelectorAll('.cr332pick:checked'))
        .map(function (x) { return x.value; });
      if (!picks.length) { alert('先勾选要下载的模型'); return; }
      el.__cr332DlBusy = true;
      var _dlText = dlBtn.textContent;
      dlBtn.disabled = true; dlBtn.textContent = '下载中…（点「取消下载」可停当前）';
      var _dlCancelled = false;
      function one(id) {
        if (_dlCancelled) { var cn = el.querySelector('#cr332pg-' + id);
          if (cn) cn.textContent = '已取消，未开始下载'; return Promise.resolve(); }
        var m = CATALOG.filter(function (x) { return x.id === id; })[0];
        if (!m || m.builtin) return Promise.resolve();
        /* v3.62 真重新下载前清 doneSeen，done 不被旧记录吞 */
        if (el.__doneSeen) delete el.__doneSeen[id];
        if (root.ChainRadarNative && root.ChainRadarNative.modelDownload) {
          if (!m.files.length) { var nn = el.querySelector('#cr332pg-' + id);
            if (nn) nn.textContent = '无审核魔改版需电脑版自动搜索下载；手机请勾官方原版或小模型';
            return Promise.resolve(); }
          /* v3.51: 不传 null 哈希（安卓 optString 会把 JSON null 读成
             字符串 "null"，旧版拿它当哈希比对导致下完必报对不上）；
             传 repo/path，原生端向官方仓库取登记哈希逐个校验。 */
          var payload = { id: m.id, source: source, wifiOnly: !!(loadState().__prefs || {}).wifiOnly,
            files: m.files.map(function (f) { var o = { name: f.name,
              repo: f.repo || '', path: f.path || f.name,
              candidates: candidatesFor(f, source) };
              if (f.sha256) o.sha256 = f.sha256; return o; }) };
          if (m.sha256) payload.sha256 = m.sha256;
          root.ChainRadarNative.modelDownload(JSON.stringify(payload));
          var pn = el.querySelector('#cr332pg-' + id);
          if (pn) pn.textContent = '已开始下载到手机，下完自动加载启用…';
          return Promise.resolve();
        }
        if (bridge && bridge.downloadModel) {
          var pg0 = el.querySelector('#cr332pg-' + id);
          if (pg0) pg0.textContent = '开始下载…';
          return bridge.downloadModel({ id: m.id, source: source, sha256: m.sha256 || null,
            /* v3.62 传预期大小与官方标记：搜索大小上限按 sizeMB*1.5，
               官方备选不搜无审核仓 */
            sizeMB: m.sizeMB || 0,
            official: m.restriction === '官方标准',
            search: m.search || null,
            files: m.files.map(function (f) {
              return { name: f.name, repo: f.repo || null, path: f.path || null,
                sha256: f.sha256 || null,
                cn: f.cn, cnAlt: f.cnAlt, intl: f.intl,
                candidates: candidatesFor(f, source) };
            }) }).then(function () {
            /* 真下载完成：deleted 状态由进度 done 事件清，这里兜底清 trash */
            var s11 = loadState();
            if (s11[id] && s11[id].status === 'deleted') {
              s11[id] = { status: 'done', at: Date.now(), source: source, enabled: true };
              saveState(s11);
            }
            if (dirCache && dirCache.installed)
              dirCache.installed[id] = dirCache.installed[id] || { files: 1, sizeMB: m.sizeMB || 0 };
          }).catch(function (e) {
            if (String((e && e.message) || e).indexOf('已取消') >= 0) _dlCancelled = true;
            var n = el.querySelector('#cr332pg-' + id);
            if (n) n.textContent = '失败：' + ((e && e.message) || e);
          });
        }
        m.files.forEach(function (f) {
          window.open(source === 'intl' ? f.intl : f.cn, '_blank', 'noopener');
        });
        return Promise.resolve();
      }
      picks.reduce(function (chain, id) {
        return chain.then(function () { return one(id); });
      }, Promise.resolve()).then(function () {
        el.__cr332DlBusy = false;
        dlBtn.disabled = false; dlBtn.textContent = _dlText;
        render(el);
      });
    };
    var cancelBtn = el.querySelector('#cr332Cancel');
    if (cancelBtn) cancelBtn.onclick = function () {
      if (bridge && bridge.cancelModel) bridge.cancelModel();
      if (root.ChainRadarNative && root.ChainRadarNative.modelCancel) root.ChainRadarNative.modelCancel();
    };
  }
  /* v3.51 App版：下载进度回调 + 启动自动扫描加载已下载模型 */
  function applyProgress(p, el) {
    if (!p || !p.id) return;
    if (el) { var n = el.querySelector('#cr332pg-' + p.id);
      if (n) n.textContent = p.error ? ('失败：' + p.error) : p.note ? p.note :
        (p.done ? '完成，已自动加载启用' : ('下载中 ' + (p.pct != null ? p.pct + '%' : ''))); }
    if (p.done && !p.error) {
      /* 真下载完成才清 deleted/trash（整对象替换） */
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
        /* v3.62 已删除的不被手机 autoLoad 复活（真重下/撤销才恢复） */
        if (st[id] && st[id].status === 'deleted') return;
        st[id] = st[id] || {}; st[id].status = 'done'; st[id].source = '手机本地';
        if (st[id].enabled == null) st[id].enabled = true;
        if (st[id].enabled) loaded.push(id);
      });
      saveState(st); return loaded;
    } catch (e) { return []; }
  }
  if (root) { root.__crModelProgress = function (p) { applyProgress(p, root.__cr332El || null); };
    setTimeout(autoLoad, 800); }
  var api = { VERSION: VERSION, autoLoad: autoLoad, CATALOG: CATALOG, GROUPS: GROUPS, TRUSTED: TRUSTED,
    profileGpu: profileGpu, verdictFor: verdictFor, sortCatalog: sortCatalog,
    recommendCombo: recommendCombo, MANUAL_TIERS: MANUAL_TIERS, deviceKind: deviceKind,
    runsOn: runsOn, speedTier: speedTier, applyBench: applyBench, TIERS: TIERS, PHONE_OK: PHONE_OK, recommend: recommend,
    estimateVram: estimateVram, correctVram: correctVram, phoneBlocked: phoneBlocked,
    fmtSize: fmtSize, render: render,
    candidatesFor: candidatesFor, enabledModels: function () { var s5 = loadState(); return CATALOG.filter(function (m) { return m.builtin || (s5[m.id] && s5[m.id].status === 'done' && s5[m.id].enabled); }).map(function (m) { return m.id; }); } };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.CRV332 = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
