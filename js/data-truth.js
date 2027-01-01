/* 数据真实化统一层（阶段1）：真实(HL)清算聚合 / 聪明钱分级扩池 /
 * 数据年龄+覆盖组件 / 缺失冒充审计。纯函数为主，可 Node 单测；
 * 浏览器挂 window.CRDataTruth。原则：真实与估算分开标，缺失标未知，
 * 过期/覆盖不足降级弃权，绝不编造地址、盈亏或全市场覆盖。 */
(function (g) {
  'use strict';
  function num(v) {
    if (v === null || v === undefined || v === '') return null;
    var n = Number(v); return isFinite(n) ? n : null;
  }
  function num0(v) { var n = num(v); return n === null ? 0 : n; }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  var ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
  function normAddress(a) {
    if (typeof a !== 'string') return null;
    var s = a.trim().toLowerCase();
    return ADDRESS_RE.test(s) ? s : null;
  }
  function fmtUsd(v) {
    var n = num(v); if (n === null) return '--';
    var sign = n < 0 ? '-' : '', a = Math.abs(n);
    if (a >= 1e8) return sign + '$' + (a / 1e8).toFixed(2).replace(/\.?0+$/, '') + '亿';
    if (a >= 1e4) return sign + '$' + (a / 1e4).toFixed(1).replace(/\.0$/, '') + '万';
    return sign + '$' + a.toFixed(a >= 100 ? 0 : 2);
  }
  function sourceLabel(kind) {
    if (kind === 'real-hl' || kind === 'hl-real') return '真实(HL)';
    if (kind === 'estimate') return '估算';
    if (kind === 'real') return '真实';
    return '未知';
  }

  /* ── 数据年龄/覆盖统一组件 ─────────────────────────────
   * meta:{source,kind,updatedAt|asOf|dataAt,ttlMs,
   *       coveragePct(0-1) | coverage:{have,need},missing:[],required}
   * verdict: 可用 / 降级 / 弃权。来源或时间缺失=未知+弃权（required 时），
   * 过期(>ttl)=弃权，临近过期或覆盖<80%=降级，覆盖<40%=弃权。 */
  function fmtAge(ageMs) {
    if (ageMs === null || ageMs === undefined) return '年龄未知';
    if (ageMs < 60000) return Math.max(0, Math.round(ageMs / 1000)) + '秒前';
    if (ageMs < 3600000) return Math.round(ageMs / 60000) + '分钟前';
    if (ageMs < 86400000) return (ageMs / 3600000).toFixed(1).replace(/\.0$/, '') + '小时前';
    return (ageMs / 86400000).toFixed(1).replace(/\.0$/, '') + '天前';
  }
  function assessData(meta, now) {
    meta = meta || {};
    var tNow = num(now) || Date.now();
    var ttl = num(meta.ttlMs) > 0 ? num(meta.ttlMs) : 15 * 60000;
    var updatedAt = num(meta.updatedAt != null ? meta.updatedAt
      : meta.asOf != null ? meta.asOf : meta.dataAt);
    var source = meta.source ? String(meta.source) : null;
    var missing = Array.isArray(meta.missing) ? meta.missing.slice() : [];
    if (!source) missing.push('来源');
    if (updatedAt === null) missing.push('更新时间');
    var cov = num(meta.coveragePct);
    if (cov === null && meta.coverage && typeof meta.coverage === 'object') {
      var have = num(meta.coverage.have), need = num(meta.coverage.need);
      if (have !== null && need > 0) cov = have / need;
    }
    if (cov !== null) cov = clamp(cov, 0, 1);
    else if (meta.requiredCoverage) missing.push('覆盖率');
    var reasons = [], state, verdict;
    var ageMs = updatedAt === null ? null : tNow - updatedAt;
    if (!source || updatedAt === null) {
      state = 'unknown'; verdict = meta.required === false ? '降级' : '弃权';
      reasons.push('数据' + missing.join('、') + '缺失，标未知');
    } else if (ageMs < -5 * 60000) {
      state = 'unknown'; verdict = '弃权'; ageMs = null;
      reasons.push('更新时间在未来，时钟异常标未知');
    } else if (ageMs > ttl) {
      state = 'expired'; verdict = '弃权';
      reasons.push('数据已过期（' + fmtAge(ageMs) + '，上限' + fmtAge(ttl).replace('前', '') + '）');
    } else if (ageMs > ttl / 2) {
      state = 'stale'; verdict = '降级';
      reasons.push('数据临近过期（' + fmtAge(ageMs) + '）');
    } else { state = 'fresh'; verdict = '可用'; }
    if (cov !== null && cov < 0.4) {
      if (verdict !== '弃权') reasons.push('覆盖率仅' + Math.round(cov * 100) + '%，不足40%');
      verdict = '弃权'; if (state === 'fresh') state = 'low-coverage';
    } else if (cov !== null && cov < 0.8 && verdict === '可用') {
      verdict = '降级'; state = 'partial';
      reasons.push('覆盖率' + Math.round(cov * 100) + '%，未达80%');
    }
    if (missing.length && verdict === '可用') {
      verdict = '降级'; reasons.push('缺失：' + missing.join('、'));
    }
    if (meta.degraded && verdict === '可用') {
      verdict = '降级'; reasons.push(meta.degradedNote || '已降级（缓存/兜底源）');
    }
    var label = (source || '来源未知') + ' · ' + fmtAge(ageMs) +
      ' · 覆盖' + (cov === null ? '未知' : Math.round(cov * 100) + '%') +
      ' · ' + verdict;
    return { state: state, verdict: verdict, source: source, kind: meta.kind || null,
      kindLabel: sourceLabel(meta.kind), updatedAt: updatedAt, ageMs: ageMs,
      ageText: fmtAge(ageMs), ttlMs: ttl, coveragePct: cov,
      missing: missing, reasons: reasons, label: label,
      unknown: state === 'unknown' };
  }
  function badgeHTML(meta, now) {
    var a = assessData(meta, now);
    var cls = a.verdict === '可用' ? 'dt-ok' : a.verdict === '降级' ? 'dt-warn' : 'dt-bad';
    return '<span class="dt-badge ' + cls + '" data-dt-state="' + esc(a.state) +
      '" title="' + esc(a.reasons.join('；') || '数据新鲜且覆盖达标') + '">' +
      esc(a.label) + '</span>';
  }
  /* 结论门禁：数据弃权时方向结论强制改弃权（保留 rawDir 供复盘），不改入参 */
  function gateConclusion(conclusion, meta, now) {
    var a = assessData(meta, now);
    if (!conclusion || typeof conclusion !== 'object') {
      return { dir: '弃权', rawDir: null, score: null, gated: true, unknown: true,
        dataMeta: a, conflicts: ['结论缺失，标未知弃权'] };
    }
    var out = {};
    Object.keys(conclusion).forEach(function (k) { out[k] = conclusion[k]; });
    out.dataMeta = a;
    var directional = ['做多', '做空', 'long', 'short'].indexOf(out.dir) >= 0;
    if (a.verdict === '弃权' && directional) {
      out.rawDir = out.dir; out.dir = '弃权'; out.gated = true;
      if (num(out.score) !== null) out.score = Math.min(out.score, 54);
      out.conflicts = (Array.isArray(out.conflicts) ? out.conflicts.slice() : [])
        .concat(['数据门禁弃权：' + (a.reasons.join('；') || a.label)]);
    } else if (a.verdict === '降级') {
      out.degraded = true;
      out.conflicts = (Array.isArray(out.conflicts) ? out.conflicts.slice() : [])
        .concat(['数据降级：' + (a.reasons.join('；') || a.label)]);
    }
    return out;
  }
  /* 缺失冒充审计：注入缺失/过期/低覆盖，断言一律未知或弃权，无一漏网 */
  function auditMissing(cases, now) {
    var leaks = [], results = [];
    (cases || []).forEach(function (c) {
      var gated = gateConclusion(c.conclusion, c.meta, now);
      var directional = ['做多', '做空', 'long', 'short'].indexOf(gated.dir) >= 0;
      var expectUnknown = !c.meta || !c.meta.source ||
        (c.meta.updatedAt == null && c.meta.asOf == null && c.meta.dataAt == null);
      var pass = !directional && (!expectUnknown || gated.dataMeta.unknown);
      results.push({ name: c.name, dir: gated.dir, state: gated.dataMeta.state,
        verdict: gated.dataMeta.verdict, label: gated.dataMeta.label, pass: pass });
      if (!pass) leaks.push(c.name);
    });
    return { total: results.length, passed: results.length - leaks.length,
      leaks: leaks, results: results, clean: leaks.length === 0 };
  }
  function defaultAuditCases(now) {
    var t = num(now) || Date.now();
    var concl = { dir: '做多', score: 80 };
    return [
      { name: '无来源', conclusion: concl, meta: { updatedAt: t } },
      { name: '无更新时间', conclusion: concl, meta: { source: 'Hyperliquid' } },
      { name: '来源时间全缺', conclusion: concl, meta: {} },
      { name: '数据过期', conclusion: concl,
        meta: { source: 'Hyperliquid', updatedAt: t - 3600000, ttlMs: 900000 } },
      { name: '覆盖率过低', conclusion: concl,
        meta: { source: 'Hyperliquid', updatedAt: t, coveragePct: 0.1 } },
      { name: '结论本身缺失', conclusion: null,
        meta: { source: 'Hyperliquid', updatedAt: t } },
      { name: '未来时间戳', conclusion: concl,
        meta: { source: 'Hyperliquid', updatedAt: t + 3600000 } }
    ];
  }

  /* ── Hyperliquid 真实仓位清算聚合 ───────────────────────
   * 输入样本地址真实仓位（含 liquidationPx），按距标记价%分桶聚合名义额。
   * 多头清算应在现价下方、空头在上方；方向不一致（陈旧/全仓口径）剔除并计数。
   * 覆盖范围只 HL 一所 + 样本地址，绝不冒充全市场。 */
  function posLiq(p) { return num(p.liquidationPx != null ? p.liquidationPx
    : p.liqPrice != null ? p.liqPrice : p.liqPx); }
  function posUsd(p) {
    var v = num(p.positionValue != null ? p.positionValue
      : p.sizeUsd != null ? p.sizeUsd : p.notionalUsd);
    return v === null ? 0 : Math.abs(v);
  }
  function posSide(p) {
    if (p.side === 'long' || p.side === 'short') return p.side;
    var s = num(p.signedSize != null ? p.signedSize : p.szi);
    return s === null ? null : s >= 0 ? 'long' : 'short';
  }
  function aggregateRealLiquidation(positions, markPx, opts) {
    opts = opts || {};
    var mark = num(markPx) > 0 ? num(markPx) : null;
    var bucketPct = num(opts.bucketPct) > 0 ? num(opts.bucketPct) : 0.5;
    var rangePct = num(opts.rangePct) > 0 ? num(opts.rangePct) : 100; /* 全仓大户清算价常远离现价，30%会误报无覆盖 */
    var coin = opts.coin || opts.symbol || null;
    var list = (Array.isArray(positions) ? positions : []).filter(function (p) {
      return p && typeof p === 'object' && (!coin || (p.coin || p.symbol) === coin);
    });
    var holders = {}, withLiq = 0, noLiq = 0, inconsistent = 0, outOfRange = 0;
    var bands = {}, used = 0, totalUsd = 0, nearUsed = 0;
    var nearestRaw = { upper: null, lower: null };
    list.forEach(function (p) {
      var addr = normAddress(p.address) || ('row:' + (p.coin || coin || ''));
      holders[addr] = 1;
      var liq = posLiq(p), side = posSide(p), usd = posUsd(p);
      if (!(liq > 0) || !side) { noLiq++; return; }
      withLiq++;
      if (!mark) { inconsistent++; return; }
      var distPct = (liq - mark) / mark * 100;
      if ((side === 'long' && distPct >= 0) || (side === 'short' && distPct <= 0)) {
        inconsistent++; return;
      }
      if (Math.abs(distPct) > rangePct) { outOfRange++; return; }
      used++; totalUsd += usd; if (Math.abs(distPct) <= 30) nearUsed++;
      var loPct = Math.floor(distPct / bucketPct) * bucketPct;
      var key = loPct.toFixed(4);
      var band = bands[key] || (bands[key] = {
        side: distPct > 0 ? 'upper' : 'lower',
        loPct: Math.round(loPct * 100) / 100,
        hiPct: Math.round((loPct + bucketPct) * 100) / 100,
        priceLo: mark * (1 + loPct / 100),
        priceHi: mark * (1 + (loPct + bucketPct) / 100),
        center: mark * (1 + (loPct + bucketPct / 2) / 100),
        distPct: Math.abs(loPct + bucketPct / 2),
        notionalUsd: 0, count: 0, _addrs: {}
      });
      band.notionalUsd += usd; band.count++; band._addrs[addr] = 1;
      var slot = distPct > 0 ? 'upper' : 'lower';
      if (!nearestRaw[slot] || Math.abs(distPct) < Math.abs(nearestRaw[slot].distPct)) {
        nearestRaw[slot] = { price: liq, distPct: distPct, notionalUsd: usd,
          side: side, address: normAddress(p.address) };
      }
    });
    var bandList = Object.keys(bands).map(function (k) {
      var b = bands[k];
      return { side: b.side, loPct: b.loPct, hiPct: b.hiPct, priceLo: b.priceLo,
        priceHi: b.priceHi, center: b.center, distPct: b.distPct,
        notionalUsd: b.notionalUsd, count: b.count,
        addresses: Object.keys(b._addrs).length, kind: 'real-hl', label: '真实(HL)' };
    }).sort(function (a, b) { return a.loPct - b.loPct; });
    function nearestBand(side) {
      var c = bandList.filter(function (b) { return b.side === side; })
        .sort(function (a, b) { return a.distPct - b.distPct; });
      return c.length ? c[0] : null;
    }
    function biggestBand(side) {
      var c = bandList.filter(function (b) { return b.side === side; })
        .sort(function (a, b) { return b.notionalUsd - a.notionalUsd; });
      return c.length ? c[0] : null;
    }
    var sampled = num(opts.sampledAddresses), ok = num(opts.okAddresses);
    var holderCount = Object.keys(holders).length;
    var available = used > 0;
    return {
      available: available, kind: 'real-hl', label: '真实(HL)',
      coin: coin, markPx: mark, bands: bandList,
      nearest: { upper: nearestBand('upper'), lower: nearestBand('lower') },
      biggest: { upper: biggestBand('upper'), lower: biggestBand('lower') },
      nearestRaw: nearestRaw,
      totalNotionalUsd: totalUsd, usedPositions: used, nearPositions: nearUsed,
      positions: list.length, holders: holderCount,
      withLiqPx: withLiq, noLiqPx: noLiq, inconsistent: inconsistent,
      outOfRange: outOfRange, bucketPct: bucketPct, rangePct: rangePct,
      sampledAddresses: sampled, okAddresses: ok,
      coveragePct: sampled > 0 && ok !== null ? clamp(ok / sampled, 0, 1) : null,
      holderCoveragePct: sampled > 0 ? clamp(holderCount / sampled, 0, 1) : null,
      updatedAt: num(opts.updatedAt) || Date.now(),
      scope: '仅Hyperliquid一所·样本地址真实仓位清算价，非全市场',
      reason: available ? null : !mark ? '无标记价，真实清算带未知'
        : !list.length ? '样本地址无该币持仓，真实清算带未知'
        : '样本仓位无可用清算价（全仓/低杠杆/超范围），真实清算带未知'
    };
  }
  /* 抽查：独立重算原始仓位合计/最近清算价，与聚合结果比误差 */
  function spotCheckReal(positions, agg, markPx, opts) {
    opts = opts || {};
    var mark = num(markPx) > 0 ? num(markPx) : null;
    var rangePct = num(opts.rangePct) > 0 ? num(opts.rangePct) : 100;
    var coin = opts.coin || (agg && agg.coin) || null;
    var rawUsd = 0, rawCount = 0, rawNear = { upper: null, lower: null };
    (Array.isArray(positions) ? positions : []).forEach(function (p) {
      if (!p || (coin && (p.coin || p.symbol) !== coin)) return;
      var liq = posLiq(p), side = posSide(p);
      if (!(liq > 0) || !side || !mark) return;
      var d = (liq - mark) / mark * 100;
      if ((side === 'long' && d >= 0) || (side === 'short' && d <= 0)) return;
      if (Math.abs(d) > rangePct) return;
      rawUsd += posUsd(p); rawCount++;
      var slot = d > 0 ? 'upper' : 'lower';
      if (!rawNear[slot] || Math.abs(d) < Math.abs(rawNear[slot].distPct)) {
        rawNear[slot] = { price: liq, distPct: d };
      }
    });
    var aggUsd = agg ? num0(agg.totalNotionalUsd) : 0;
    var aggCount = agg ? num0(agg.usedPositions) : 0;
    function priceErr(slot) {
      var a = agg && agg.nearestRaw && agg.nearestRaw[slot];
      var r = rawNear[slot];
      if (!a && !r) return 0;
      if (!a || !r) return null;
      return Math.abs(a.price - r.price) / r.price * 100;
    }
    return { rawUsd: rawUsd, aggUsd: aggUsd, rawCount: rawCount, aggCount: aggCount,
      usdErrorPct: rawUsd > 0 ? Math.abs(aggUsd - rawUsd) / rawUsd * 100
        : aggUsd === 0 ? 0 : null,
      countMatch: rawCount === aggCount,
      nearestUpperPriceErrorPct: priceErr('upper'),
      nearestLowerPriceErrorPct: priceErr('lower') };
  }

  /* ── 聪明钱分级扩池（目标300+有效地址机制）──────────────
   * 只用排行榜真实字段分级，不编造胜率/盈亏；核心字段缺失=未知C级不计有效。
   * S: 账户≥50万+月盈≥5万+月ROI≥5%+周成交>0
   * A: 账户≥10万+月盈≥1万+月ROI≥3%+月成交>0（原严格聪明钱定义+活跃）
   * B: 账户≥5万+月盈>0+月ROI>0+月成交>0
   * C: 其余/字段缺失（观察，不计有效）
   * 7天活跃：有成交记录用记录，否则周成交量>0 作代理并明示。 */
  function gradeAddress(row, opts) {
    opts = opts || {};
    row = row || {};
    var addr = normAddress(row.address);
    var acct = num(row.accountValue), pnlM = num(row.pnlMonth),
      roiM = num(row.roiMonth), vlmM = num(row.vlmMonth), vlmW = num(row.vlmWeek);
    var missing = [];
    if (!addr) missing.push('地址');
    if (acct === null) missing.push('账户规模');
    if (pnlM === null) missing.push('月盈亏');
    if (roiM === null) missing.push('月ROI');
    if (vlmM === null) missing.push('月成交量');
    var act = opts.activityByAddress && addr
      ? opts.activityByAddress[addr] : null;
    var lastActiveAt = act ? num(act.lastActiveAt != null ? act.lastActiveAt : act) : null;
    var now = num(opts.now) || Date.now();
    var active7d, activeState;
    if (lastActiveAt !== null) {
      active7d = now - lastActiveAt <= 7 * 86400000;
      activeState = active7d ? '7天活跃(成交记录)' : '7天未活跃(成交记录)';
    } else if (vlmW !== null) {
      active7d = vlmW > 0;
      activeState = active7d ? '7天活跃(周成交量代理)'
        : vlmM > 0 ? '月活跃·周不活跃' : '不活跃';
    } else { active7d = false; activeState = '活跃未知'; }
    var grade = 'C', reasons = [];
    if (missing.length) {
      reasons.push('字段缺失（' + missing.join('、') + '），分级未知不计有效');
    } else if (acct >= 500000 && pnlM >= 50000 && roiM >= 0.05 && vlmW > 0) {
      grade = 'S'; reasons.push('账户/月盈/月ROI/周活跃均达S档');
    } else if (acct >= 100000 && pnlM >= 10000 && roiM >= 0.03 && vlmM > 0) {
      grade = 'A'; reasons.push('达严格聪明钱定义且月活跃');
    } else if (acct >= 50000 && pnlM > 0 && roiM > 0 && vlmM > 0) {
      grade = 'B'; reasons.push('月盈与月ROI为正且月活跃');
    } else {
      reasons.push('未达B档门槛（规模/月盈/ROI/活跃至少一项不足）');
    }
    var effective = grade !== 'C' && !missing.length;
    return { address: addr, grade: grade, effective: effective,
      active7d: !!active7d, activeState: activeState, reasons: reasons,
      missing: missing, accountValue: acct, pnlMonth: pnlM, roiMonth: roiM,
      pnlWeek: num(row.pnlWeek), vlmWeek: vlmW, vlmMonth: vlmM,
      displayName: row.displayName || null, seed: !!row.seed,
      source: row.seed ? '种子(未验证)' : 'Hyperliquid排行榜' };
  }
  var GRADE_RANK = { S: 0, A: 1, B: 2, C: 3 };
  function gradePool(rows, opts) {
    opts = opts || {};
    var target = Math.max(1, Math.floor(num(opts.target) || 300));
    var list = Array.isArray(rows) ? rows : [];
    var seen = {}, graded = [], invalid = 0, seedCount = 0;
    list.forEach(function (r) {
      var a = r && normAddress(r.address);
      if (!a) { invalid++; return; }
      if (seen[a]) return;
      seen[a] = 1;
      if (r.seed) seedCount++;
      graded.push(gradeAddress(r, opts));
    });
    graded.sort(function (x, y) {
      return GRADE_RANK[x.grade] - GRADE_RANK[y.grade] ||
        (y.active7d ? 1 : 0) - (x.active7d ? 1 : 0) ||
        num0(y.pnlMonth) - num0(x.pnlMonth) ||
        num0(y.accountValue) - num0(x.accountValue) ||
        (x.address < y.address ? -1 : 1);
    });
    var effectiveRows = graded.filter(function (r) { return r.effective; });
    var selected = effectiveRows.slice(0, target);
    var grades = { S: 0, A: 0, B: 0, C: 0 };
    graded.forEach(function (r) { grades[r.grade]++; });
    return {
      target: target, totalRows: list.length, valid: graded.length,
      invalid: invalid, seedCount: seedCount,
      effective: effectiveRows.length, selected: selected.length,
      active7d: effectiveRows.filter(function (r) { return r.active7d; }).length,
      active7dSelected: selected.filter(function (r) { return r.active7d; }).length,
      grades: grades,
      coveragePct: clamp(selected.length / target, 0, 1),
      poolCoveragePct: clamp(effectiveRows.length / target, 0, 1),
      shortfall: Math.max(0, target - effectiveRows.length),
      rows: selected, gradedRows: graded,
      updatedAt: num(opts.updatedAt) || Date.now(),
      source: opts.source || 'Hyperliquid排行榜',
      note: effectiveRows.length >= target
        ? '有效池达目标' + target + '+（S/A/B分级，C级观察不计有效）'
        : '有效池' + effectiveRows.length + '个，未达目标' + target +
          '，差' + (target - effectiveRows.length) + '个（如实标，不编造地址补足）'
    };
  }
  /* 共识触发：同币同向不同地址数达门槛（持仓快照或成交事件均可） */
  function consensusTriggers(events, opts) {
    opts = opts || {};
    var minHolders = Math.max(2, Math.floor(num(opts.minHolders) || 5));
    var windowMs = num(opts.windowMs) > 0 ? num(opts.windowMs) : 24 * 3600000;
    var now = num(opts.now) || Date.now();
    var groups = {};
    (Array.isArray(events) ? events : []).forEach(function (e) {
      if (!e) return;
      var addr = normAddress(e.address);
      var coin = e.coin || e.symbol;
      var side = e.side === 'long' || e.side === 'short' ? e.side : posSide(e);
      if (!addr || !coin || !side) return;
      var t = num(e.time != null ? e.time : e.at);
      if (t !== null && now - t > windowMs) return;
      var key = coin + '|' + side;
      var grp = groups[key] || (groups[key] = { coin: coin, side: side,
        _addrs: {}, notionalUsd: 0, grades: { S: 0, A: 0, B: 0, C: 0 } });
      if (!grp._addrs[addr]) {
        grp._addrs[addr] = 1;
        var gr = e.grade || (opts.gradesByAddress && opts.gradesByAddress[addr]);
        if (gr && grp.grades[gr] !== undefined) grp.grades[gr]++;
      }
      grp.notionalUsd += posUsd(e) || num0(e.usd);
    });
    return Object.keys(groups).map(function (k) {
      var grp = groups[k];
      var addrs = Object.keys(grp._addrs);
      return { coin: grp.coin, side: grp.side, holders: addrs.length,
        notionalUsd: grp.notionalUsd, grades: grp.grades,
        addresses: addrs.slice(0, 10) };
    }).filter(function (x) { return x.holders >= minHolders; })
      .sort(function (a, b) { return b.holders - a.holders ||
        b.notionalUsd - a.notionalUsd; });
  }
  function poolReport(pool, opts) {
    opts = opts || {};
    pool = pool || gradePool([], opts);
    var triggers = Array.isArray(opts.triggers) ? opts.triggers : [];
    var headline = '聪明钱池：有效' + pool.effective + '个（目标' + pool.target +
      '，覆盖' + Math.round(pool.poolCoveragePct * 100) + '%）· 7天活跃' +
      pool.active7d + '个 · S/A/B/C=' + pool.grades.S + '/' + pool.grades.A +
      '/' + pool.grades.B + '/' + pool.grades.C +
      ' · 共识触发' + triggers.length + '个';
    return { headline: headline, target: pool.target, effective: pool.effective,
      selected: pool.selected, active7d: pool.active7d, grades: pool.grades,
      coveragePct: pool.coveragePct, poolCoveragePct: pool.poolCoveragePct,
      shortfall: pool.shortfall, triggers: triggers,
      triggerCount: triggers.length, updatedAt: pool.updatedAt,
      source: pool.source, note: pool.note,
      meta: assessData({ source: pool.source, updatedAt: pool.updatedAt,
        ttlMs: num(opts.ttlMs) || 30 * 60000, coveragePct: pool.poolCoveragePct },
        opts.now) };
  }

  /* ── 匀速闸门+缓存（防限流）：请求启动间隔固定，缓存/去重/过期降级 ── */
  function createPacer(opts) {
    opts = opts || {};
    var intervalMs = num(opts.intervalMs) >= 0 ? num(opts.intervalMs) : 200;
    var nowFn = opts.nowFn || function () { return Date.now(); };
    var sleepFn = opts.sleepFn || function (ms) {
      return new Promise(function (res) { setTimeout(res, ms); });
    };
    var chain = Promise.resolve(), lastStart = -Infinity, started = 0;
    var cache = {}, inflight = {};
    function schedule(fn) {
      var run = chain.then(function () {
        var wait = Math.max(0, lastStart + intervalMs - nowFn());
        return (wait > 0 ? sleepFn(wait) : Promise.resolve()).then(function () {
          lastStart = nowFn(); started++;
          return fn();
        });
      });
      chain = run.then(function () {}, function () {});
      return run;
    }
    function cached(key, ttlMs, fn, force) {
      var c = cache[key];
      if (!force && c && nowFn() - c.at < ttlMs) {
        return Promise.resolve({ data: c.data, at: c.at, stale: false, fromCache: true });
      }
      if (inflight[key]) return inflight[key];
      var p = schedule(fn).then(function (data) {
        cache[key] = { data: data, at: nowFn() };
        delete inflight[key];
        return { data: data, at: cache[key].at, stale: false, fromCache: false };
      }, function (e) {
        delete inflight[key];
        if (c) return { data: c.data, at: c.at, stale: true, fromCache: true,
          error: e && e.message || String(e) };
        throw e;
      });
      inflight[key] = p;
      return p;
    }
    return { schedule: schedule, cached: cached,
      stats: function () { return { started: started, intervalMs: intervalMs,
        cacheKeys: Object.keys(cache).length }; },
      clear: function () { cache = {}; } };
  }

  var api = { num: num, fmtUsd: fmtUsd, fmtAge: fmtAge, sourceLabel: sourceLabel,
    assessData: assessData, badgeHTML: badgeHTML, gateConclusion: gateConclusion,
    auditMissing: auditMissing, defaultAuditCases: defaultAuditCases,
    aggregateRealLiquidation: aggregateRealLiquidation,
    spotCheckReal: spotCheckReal, gradeAddress: gradeAddress,
    gradePool: gradePool, consensusTriggers: consensusTriggers,
    poolReport: poolReport, createPacer: createPacer, normAddress: normAddress };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  g.CRDataTruth = api;
})(typeof window !== 'undefined' ? window : globalThis);
