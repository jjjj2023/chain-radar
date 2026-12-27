/* v3.28 聪明钱开多/开空标签 + 新开仓提醒去重 单测 */
'use strict';
const assert = require('assert');
const V = require('../js/v328.js');
const Chart = require('../js/chart.js');
const I = Chart._internals;
let n = 0;
function ok(cond, msg) { assert(cond, msg); n++; console.log('ok -', msg); }

const now = new Date('2026-12-28T14:32:00').getTime();
const addr = '0xab12cd34ef5678901234567890abcdef1234cd34';
const openLong = { time: now - 5 * 60000, price: 97000, side: 'buy', kind: 'open_long',
  dir: 'Open Long', dirZh: '开多', actionZh: '开仓', sizeUsd: 1200000, usd: 1200000,
  address: addr, coin: 'BTC', sz: 12.37 };
const openShort = { time: now - 3 * 60000, price: 3400, side: 'sell', kind: 'open_short',
  dir: 'Open Short', dirZh: '开空', actionZh: '加仓', sizeUsd: 850000,
  address: '0x1111111111111111111111111111111111112222', coin: 'ETH', sz: 250 };
const closeLong = { time: now - 60000, price: 97000, side: 'sell', kind: 'close_long',
  dir: 'Close Long', dirZh: '平多', actionZh: '平仓', sizeUsd: 500000, address: addr, coin: 'BTC' };
const flip = { time: now - 60000, side: 'sell', kind: 'flip_to_short', dir: 'Long > Short',
  dirZh: '多转空', sizeUsd: 500000, address: addr, coin: 'BTC' };

ok(V.VERSION === '3.28', '版本号 3.28');
ok(V.openDirection(openLong) === '开多', 'open_long 判开多');
ok(V.openDirection(openShort) === '开空', 'open_short(加仓) 判开空');
ok(V.openDirection(closeLong) === null, '平多不算开仓');
ok(V.openDirection(flip) === null, '反手不算新开仓');
ok(V.openDirection({ kind: 'ai-signal', side: 'buy' }) === null, 'AI信号不算聪明钱开仓');
ok(V.openDirection({ dirZh: '开空', side: 'sell' }) === '开空', 'dirZh 兜底判定');

const label = V.labelText(openLong);
ok(/^\d{2}:\d{2} 开多 \$1\.20M 0xab12…cd34$/.test(label), '标签四要素 时间+方向+金额+地址: ' + label);
ok(V.labelText(closeLong) === '', '平仓无开仓标签');

const rows = V.detailRows(openLong);
const rowMap = {}; rows.forEach(r => { rowMap[r.label] = r.value; });
ok(rowMap['方向'] === '开多（开仓）', '详情方向');
ok(/2026-12-28 14:27:00/.test(rowMap['时间']), '详情完整时间: ' + rowMap['时间']);
ok(rowMap['金额'] === '$1.20M' && rowMap['地址'] === addr, '详情金额+完整地址');
ok(rowMap['成交价'] === '$97000', '详情成交价');

/* 去重：首次种子不提醒，之后新开仓提醒一次，重复不重报，旧的不报 */
let r = V.collectNewOpens([openLong, openShort, closeLong], [], { seeded: false, now });
ok(r.fresh.length === 0, '首次拉取只登记不提醒（防历史刷屏）');
const newer = Object.assign({}, openLong, { time: now - 60000, sizeUsd: 2000000 });
r = V.collectNewOpens([openLong, newer], r.seenKeys, { seeded: true, now });
ok(r.fresh.length === 1 && r.fresh[0] === newer, '新开多被检出');
r = V.collectNewOpens([newer], r.seenKeys, { seeded: true, now: now + 60000 });
ok(r.fresh.length === 0, '同一笔重复拉取不重报（去重）');
const stale = Object.assign({}, openShort, { time: now - 2 * 3600e3, address: '0x9999999999999999999999999999999999998888' });
r = V.collectNewOpens([stale], r.seenKeys, { seeded: true, now });
ok(r.fresh.length === 0, '超过30分钟新鲜窗的旧开仓不提醒');
const future = Object.assign({}, openShort, { time: now + 3600e3, address: '0x7777777777777777777777777777777777776666' });
r = V.collectNewOpens([future], r.seenKeys, { seeded: true, now });
ok(r.fresh.length === 0, '未来时间异常不提醒');

/* chart.js：normalize + 标签 + 避让 */
const norm = I.normalizeMarkers([openLong, openShort, closeLong]);
ok(norm[0].kind === 'open' && norm[1].kind === 'open' && norm[2].kind === 'close',
  'chart normalize open_long/open_short/close_long');
ok(I.smartLabelText(norm[0]) === label, 'chart 标签与 v328 同口径');
ok(I.smartLabelText(norm[2]) === '', 'chart 平仓无标签');

function item(x, y, m) { return { x, y, marker: m }; }
const many = [];
for (let i = 0; i < 30; i++) {
  const m = I.normalizeMarkers([Object.assign({}, openLong,
    { time: now - i * 60000, sizeUsd: 100000 + i * 50000,
      address: '0x' + String(i).padStart(40, '0') })])[0];
  many.push(item(200 + (i % 5) * 8, 200 + (i % 3) * 6, m)); /* 挤在一处 */
}
const placed = I.layoutSmartLabels(many, { plotLeft: 0, plotW: 800, paneY: 0, paneH: 400,
  maxLabels: 10, measure: t => t.length * 6.2 });
ok(placed.length > 0 && placed.length <= 10, '标签数量有界: ' + placed.length);
let overlap = false;
for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) {
  const a = placed[i].rect, b = placed[j].rect;
  if (a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y) overlap = true;
}
ok(!overlap, '密集开仓标签互不遮挡');
ok(placed[0].marker.sizeUsd >= placed[placed.length - 1].marker.sizeUsd, '大金额优先占标签位');
const narrow = I.layoutSmartLabels(many, { plotLeft: 0, plotW: 360, paneY: 0, paneH: 300,
  maxLabels: 6, measure: t => t.length * 6.2 });
ok(narrow.length <= 6, '窄屏标签更少: ' + narrow.length);
ok(narrow.every(l => l.rect.x >= 0 && l.rect.x + l.rect.w <= 360 &&
  l.rect.y >= 0 && l.rect.y + l.rect.h <= 300), '标签不出图界');

console.log('\nv3.28 全部 ' + n + ' 项通过');

/* ── 标注日志：哈希链防马后炮 + 到期判定 + 成绩含错 ── */
const log = V.createAnnotationLog(null);
ok(log.ok, '标注日志创建');
let a1 = log.appendAnnotation(openLong, now); /* lag 5 分钟，实时 */
ok(a1.appended && a1.entry.seq === 1, '实时开多标注入账');
ok(log.appendAnnotation(openLong, now).appended === false, '同一标注不重复入账');
const old = Object.assign({}, openShort, { time: now - 3600e3 });
ok(log.appendAnnotation(old, now).appended === false, '历史标注不回填（防马后炮）');
ok(log.appendAnnotation(closeLong, now).appended === false, '平仓不入标注日志');
let a2 = log.appendAnnotation(openShort, now); /* lag 3 分钟 */
ok(a2.appended, '实时开空标注入账');
ok(log.verify().ok, '哈希链校验通过');
/* 篡改方向/时间必被发现 */
const tampered = JSON.parse(log.toJSON());
tampered[0].payload.direction = '开空';
ok(V.createAnnotationLog(JSON.stringify(tampered)).ok === false, '事后改方向校验失败');
const tampered2 = JSON.parse(log.toJSON());
tampered2[0].payload.markerTime -= 3600e3;
ok(V.createAnnotationLog(JSON.stringify(tampered2)).ok === false, '事后改时间校验失败');
const tampered3 = JSON.parse(log.toJSON());
tampered3.splice(0, 1);
ok(V.createAnnotationLog(JSON.stringify(tampered3)).ok === false, '删条目断链校验失败');
/* 到期判定：BTC 1h 后涨（开多对），ETH 1h 后涨（开空错），无价不判定 */
const priceAt = (coin, t) => coin === 'BTC' ? 98000 : coin === 'ETH' ? 3500 : null;
let added = log.appendDueVerdicts(priceAt, now + 3600e3);
ok(added.length === 2, '1h 到期判定 2 笔');
let sc = V.scorecard(log.entries());
ok(sc.overall.correct === 1 && sc.overall.wrong === 1 && sc.overall.winRate === 50,
  '成绩含错：对1错1对率50%');
ok(sc.byHorizon['1h'].total === 2 && sc.byHorizon['4h'].total === 0, '分周期成绩');
ok(sc.long.correct === 1 && sc.short.wrong === 1, '开多/开空分开计');
added = log.appendDueVerdicts(priceAt, now + 3600e3);
ok(added.length === 0, '同一周期不重复判定');
added = log.appendDueVerdicts(() => null, now + 25 * 3600e3);
ok(added.length === 0, '无到期价不编造判定');
added = log.appendDueVerdicts(priceAt, now + 25 * 3600e3);
ok(added.length === 4, '4h/24h 到期补判定');
sc = V.scorecard(log.entries());
ok(sc.verdicts === 6 && sc.overall.wrong === 3, '全部判定入账且错的全计入');
ok(log.verify().ok, '判定后哈希链仍校验通过');
/* 进行中浮动 */
const inter = V.interim(a1.entry.payload, 96000);
ok(inter.state === '暂时错' && inter.dirPct < 0, '进行中实时反馈暂时错');
/* 导出含对错与哈希 */
const txt = V.logExportText(log.entries(), log.head());
ok(txt.includes('判定') && txt.includes('错') && txt.includes('哈希链'), '日志导出含判定与口径');
/* 重启恢复 */
const log2 = V.createAnnotationLog(log.toJSON());
ok(log2.ok && log2.entries().length === log.entries().length, '日志持久化恢复');
console.log('\nv3.28 标注日志追加全部通过（累计 ' + n + ' 项）');

/* ── Kronos+LightGBM 影子模型 ── */
const Shadow = require('../js/shadow.js');
const candles = [];
let px = 100;
for (let i = 0; i < 200; i++) {
  const o = px; px *= 1 + Math.sin(i / 9) * 0.01 + 0.001;
  candles.push({ time: now - (200 - i) * 3600e3, open: o, high: Math.max(o, px) * 1.003,
    low: Math.min(o, px) * 0.997, close: px, volume: 100 + i });
}
const feat = Shadow.features(candles, 199);
ok(feat && feat.length === 16 && feat.every(Number.isFinite), '影子特征16维齐全');
ok(Shadow.features(candles.slice(0, 50), 49) === null, 'K线不足不预测不编造');
const pred = Shadow.predictLgbm(candles, 199);
ok(pred && pred.probUp > 0 && pred.probUp < 1, 'LightGBM本地推理概率: ' + pred.probUp.toFixed(3));
ok(Shadow.predictLgbm(candles, 199).probUp === pred.probUp, '推理确定性');
const meta = Shadow.modelMeta();
ok(meta && meta.trees === 60 && /走步/.test(meta.validation), '模型元数据含走步验证');
ok(Shadow.kronosStatus('').configured === false &&
   /跑不动/.test(Shadow.kronosStatus('').text), 'Kronos未配置明说手机跑不动');
ok(Shadow.blend(0.6, null) === 0.6 && Math.abs(Shadow.blend(0.6, 0.4) - 0.52) < 1e-9, '融合权重0.6/0.4');
ok(Shadow.verdictOf(0.7, 1.2) === '对' && Shadow.verdictOf(0.7, -1.2) === '错' &&
   Shadow.verdictOf(0.3, -1.2) === '对' && Shadow.verdictOf(null, 1) === '弃权', '影子判定对错/弃权');
const ab = Shadow.abScorecard([
  { type: 'SHADOW_PREDICTION', payload: {} }, { type: 'SHADOW_PREDICTION', payload: {} },
  { type: 'SHADOW_VERDICT', payload: { aVerdict: '对', bVerdict: '对', cVerdict: '弃权' } },
  { type: 'SHADOW_VERDICT', payload: { aVerdict: '错', bVerdict: '对', cVerdict: '对' } }
]);
ok(ab.A.winRate === 50 && ab.B.winRate === 100 && ab.deltaBA === 50, 'A/B增量计算');
(async () => {
  const none = await Shadow.fetchKronos('', 'BTC', '1h', candles);
  ok(none === null, '无Kronos接口不发请求返回空');
  const mockFetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({ probUp: 0.72, model: 'Kronos-mini' }) });
  const k = await Shadow.fetchKronos('https://example.invalid/kronos', 'BTC', '1h', candles, mockFetch);
  ok(k && k.probUp === 0.72 && k.direction === '做多', 'Kronos接口预留可接入');
  const badFetch = () => Promise.reject(new Error('down'));
  ok(await Shadow.fetchKronos('https://example.invalid', 'BTC', '1h', candles, badFetch) === null,
    'Kronos接口失败降级不编造');
  console.log('\nv3.28 影子模型追加全部通过（累计 ' + n + ' 项）');
})();
