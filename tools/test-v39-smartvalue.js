/* v3.11 子任务A：smartvalue.js 聪明钱价值层单测 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const V = require('../js/smartvalue.js');
let pass = 0, fail = 0;
const ok = (n, c) => { c ? pass++ : (fail++, console.log('FAIL', n)); };
const near = (a, b, eps = 1e-6) => a != null && Math.abs(a - b) <= eps;

const NOW = 1700000000000;
const H = 3600e3;
const addr = i => '0x' + String(i).padStart(40, '0');
const act = (o) => Object.assign({ time: NOW - 60000, coin: 'BTC', kind: 'open_long', usd: 100000, price: 100, address: addr(1) }, o);

/* ---------- 导出 / 浏览器挂载 / fmtUsd ---------- */
ok('version 3.9', V.version === '3.14');
ok('exports', ['buildActivity', 'gradeAddress', 'detectAnomalies', 'conclusionForCoin', 'fmtUsd'].every(k => typeof V[k] === 'function'));
const sandbox = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../js/smartvalue.js'), 'utf8'), sandbox);
ok('window.SmartValue mounted', sandbox.window.SmartValue && sandbox.window.SmartValue.version === '3.14');
ok('fmtUsd wan/yi', V.fmtUsd(900000) === '$90万' && V.fmtUsd(123456789) === '$1.23亿');
ok('fmtUsd small/neg/null', V.fmtUsd(8000) === '$8,000' && V.fmtUsd(-50000) === '-$5万' &&
  V.fmtUsd(0) === '$0' && V.fmtUsd(null) === '--' && V.fmtUsd(undefined) === '--');

/* ---------- 方向流口径：只有开仓计方向，平仓单独，反手不计 ---------- */
const leaders = [1, 2, 3, 4, 5].map(i => ({ address: addr(i), pnlMonth: 100000, roiMonth: 0.3, accountValue: 500000, winRate: 60, sample: 50 }));
const actions = [
  act({ address: addr(1), usd: 300000, price: 100 }),
  act({ address: addr(2), usd: 200000, price: 110 }),
  act({ address: addr(3), usd: 100000, price: 90 }),
  act({ address: addr(4), kind: 'open_short', usd: 100000, price: 105 }),
  act({ address: addr(1), kind: 'close_long', usd: 500000, price: 108 }),
  act({ address: addr(2), kind: 'close_short', usd: 50000, price: 102 }),
  act({ address: addr(5), kind: 'flip_to_long', coin: 'ETH', usd: 900000, price: 3000 }),
  act({ address: addr(5), kind: 'flip_to_short', coin: 'ETH', usd: 800000, price: 3000 })
];
const orderBefore = actions.map(a => a.kind + a.usd).join(',');
let r = V.buildActivity({ actions, leaders, prices: { BTC: 102, ETH: 3000 }, now: NOW });
ok('input not mutated', actions.map(a => a.kind + a.usd).join(',') === orderBefore);
ok('version/generatedAt', r.version === '3.14' && r.generatedAt === NOW);
ok('directional flow only open', r.openLongUsd === 600000 && r.openShortUsd === 100000 && r.netUsd === 500000);
ok('close separate, flip excluded', r.closeUsd === 550000 && r.netUsd !== 500000 + 900000 - 800000);
ok('stance net long', r.stance === '净开多');
ok('topCoin consensus', r.topCoin === 'BTC');
ok('biggest is flip (all kinds) with dirZh', r.biggest.coin === 'ETH' && r.biggest.kind === 'flip_to_long' &&
  r.biggest.dirZh === '空转多' && r.biggest.usd === 900000 && r.biggest.address === addr(5));
ok('sample counts', r.sample.addresses === 5 && r.sample.actions === 8);
ok('coinStats BTC', r.coinStats.BTC.netUsd === 500000 && r.coinStats.BTC.peopleLong === 3 &&
  r.coinStats.BTC.peopleShort === 1 && r.coinStats.BTC.closeUsd === 550000 &&
  r.coinStats.BTC.biggestUsd === 500000 && r.coinStats.BTC.lastTime === NOW - 60000);
ok('coinStats ETH flip only zero net', r.coinStats.ETH.netUsd === 0 && r.coinStats.ETH.peopleLong === 0);
ok('conclusion has stance+amount+people+topcoin+biggest',
  /净开多 \$50万/.test(r.conclusion) && /4人参与/.test(r.conclusion) &&
  /共识最强 BTC 做多/.test(r.conclusion) && /3人共开多 \$60万/.test(r.conclusion) &&
  /最大单笔 ETH 空转多 \$90万/.test(r.conclusion));
ok('conclusion notes close excluded', /平仓 \$55万（不计方向流）/.test(r.conclusion));

/* 信号聚合：人数/金额/加权均价/偏离/理由/原始子集 */
const sig = r.signals.find(s => s.id === 'BTC:long');
ok('signal aggregation', sig && sig.people === 3 && sig.usd === 600000 && sig.addresses.length === 3);
ok('signal weighted avgEntry', near(sig.avgEntry, (300000 * 100 + 200000 * 110 + 100000 * 90) / 600000, 0.01));
ok('signal price/deviation', sig.price === 102 && near(sig.deviationPct, (102 - sig.avgEntry) / sig.avgEntry * 100, 0.1));
ok('signal reason has people/usd/avg/deviation/quality',
  /3人近24h共开多 \$60万/.test(sig.reason) && /均价 \$101/.test(sig.reason) &&
  /现价较均价/.test(sig.reason) && /3\/3人近30天盈利/.test(sig.reason));
ok('signal actions subset raw', sig.actions.length === 3 && sig.actions.every(a => a.kind === 'open_long'));
ok('signal times', sig.firstTime === NOW - 60000 && sig.lastTime === NOW - 60000);
ok('signals sorted by score desc', r.signals.every((s, i) => i === 0 || r.signals[i - 1].score >= s.score));
ok('level thresholds consistent', r.signals.every(s =>
  (s.score >= 70 && s.level === '强') || (s.score >= 45 && s.score < 70 && s.level === '中') ||
  (s.score < 45 && s.level === '弱')));

/* 分歧 / 净开空 */
r = V.buildActivity({ now: NOW, actions: [
  act({ usd: 100000 }), act({ kind: 'open_short', usd: 90000, address: addr(2) })] });
ok('stance divergence', r.stance === '分歧' && /分歧/.test(r.conclusion) && /净额 \+\$1万/.test(r.conclusion));
r = V.buildActivity({ now: NOW, actions: [
  act({ kind: 'open_short', usd: 300000 }), act({ usd: 50000, address: addr(2) })] });
ok('stance net short', r.stance === '净开空' && r.netUsd === -250000 && /净开空 \$25万/.test(r.conclusion));

/* ---------- 信号评分：排序 / 偏离惩罚 / 质量 / 新鲜度 / 单人封顶 ---------- */
function signalOf(input, id) {
  return V.buildActivity(input).signals.find(s => s.id === (id || 'BTC:long'));
}
const fiveLong = [1, 2, 3, 4, 5].map(i => act({ address: addr(i), usd: 200000, price: 100 }));
const base = signalOf({ actions: fiveLong, leaders, prices: { BTC: 100 }, now: NOW });
ok('strong consensus signal', base.level === '强' && base.score >= 70);
const chased = signalOf({ actions: fiveLong, leaders, prices: { BTC: 120 }, now: NOW });
ok('deviation >8% chase-high penalty', chased.score <= base.score - 15 && /追高风险/.test(chased.reason) &&
  near(chased.deviationPct, 20, 0.01));
const fiveShort = [1, 2, 3, 4, 5].map(i => act({ address: addr(i), kind: 'open_short', usd: 200000, price: 100 }));
const shortBase = signalOf({ actions: fiveShort, leaders, prices: { BTC: 100 }, now: NOW }, 'BTC:short');
const shortChased = signalOf({ actions: fiveShort, leaders, prices: { BTC: 80 }, now: NOW }, 'BTC:short');
ok('deviation chase-short penalty', shortChased.score <= shortBase.score - 15 && /追空风险/.test(shortChased.reason) &&
  near(shortChased.deviationPct, -20, 0.01));
const adverse = signalOf({ actions: fiveLong, leaders, prices: { BTC: 85 }, now: NOW });
ok('adverse deviation penalty smaller', adverse.score < base.score && adverse.score > chased.score &&
  /信号可能失效/.test(adverse.reason));
const losingLeaders = leaders.map(l => Object.assign({}, l, { pnlMonth: -50000 }));
const lowQuality = signalOf({ actions: fiveLong, leaders: losingLeaders, prices: { BTC: 100 }, now: NOW });
ok('address quality affects score', base.score - lowQuality.score >= 14 && /0\/5人近30天盈利/.test(lowQuality.reason));
const noLeaders = signalOf({ actions: fiveLong, prices: { BTC: 100 }, now: NOW });
ok('no leaders quality neutral+noted', /地址质量未知/.test(noLeaders.reason) &&
  lowQuality.score < noLeaders.score && noLeaders.score < base.score);
const stale = signalOf({ actions: fiveLong.map(a => Object.assign({}, a, { time: NOW - 20 * H })),
  leaders, prices: { BTC: 100 }, now: NOW });
ok('freshness affects score', stale.score < base.score - 8);
const soloWhale = signalOf({ actions: [act({ usd: 5000000, price: 100 })], leaders, prices: { BTC: 100 }, now: NOW });
ok('single person capped below strong', soloWhale.score <= 69 && soloWhale.level !== '强' && /尚未形成共识/.test(soloWhale.reason));
const oldOnly = V.buildActivity({ actions: [act({ time: NOW - 25 * H })], now: NOW });
ok('signal excludes >24h but totals keep', oldOnly.signals.length === 0 && oldOnly.openLongUsd === 100000 &&
  oldOnly.topCoin === 'BTC');
const noPrice = signalOf({ actions: fiveLong, leaders, now: NOW });
ok('missing price deviation null not fabricated', noPrice.price === null && noPrice.deviationPct === null &&
  /现价未知/.test(noPrice.reason));

/* 信号上限12 + 排序 */
const manyCoins = [];
for (let i = 0; i < 15; i++) {
  manyCoins.push(act({ coin: 'C' + i, usd: (i + 1) * 10000, address: addr(i + 1) }));
}
r = V.buildActivity({ actions: manyCoins, now: NOW });
ok('signals max 12 sorted', r.signals.length === 12 &&
  r.signals.every((s, i) => i === 0 || r.signals[i - 1].score >= s.score));

/* ---------- flows 三窗 ---------- */
r = V.buildActivity({ now: NOW, actions: [
  act({ coin: 'BTC', time: NOW - 0.5 * H, usd: 100000, address: addr(1) }),
  act({ coin: 'BTC', time: NOW - 2 * H, kind: 'open_short', usd: 40000, address: addr(2) }),
  act({ coin: 'ETH', time: NOW - 3 * H, usd: 200000, address: addr(1), price: 3000 }),
  act({ coin: 'SOL', time: NOW - 12 * H, kind: 'open_short', usd: 300000, address: addr(3), price: 20 }),
  act({ coin: 'DOGE', time: NOW - 30 * H, usd: 999000, address: addr(4), price: 1 }),
  act({ coin: 'BTC', time: NOW - 0.5 * H, kind: 'close_long', usd: 777000, address: addr(1) })
]});
ok('flows 1h only recent open', r.flows['1h'].length === 1 && r.flows['1h'][0].coin === 'BTC' &&
  r.flows['1h'][0].netUsd === 100000 && r.flows['1h'][0].people === 1);
ok('flows 4h sorted by |net|', r.flows['4h'].map(f => f.coin).join() === 'ETH,BTC' &&
  r.flows['4h'][1].netUsd === 60000 && r.flows['4h'][1].people === 2 &&
  r.flows['4h'][1].openLongUsd === 100000 && r.flows['4h'][1].openShortUsd === 40000);
ok('flows 24h includes 12h excludes 30h', r.flows['24h'].map(f => f.coin).join() === 'SOL,ETH,BTC' &&
  r.flows['24h'][0].netUsd === -300000);
const flowMany = [];
for (let i = 0; i < 13; i++) flowMany.push(act({ coin: 'F' + i, usd: (i + 1) * 1000, address: addr(i + 1) }));
r = V.buildActivity({ actions: flowMany, now: NOW });
ok('flows max 10', r.flows['1h'].length === 10 && r.flows['1h'][0].coin === 'F12');

/* ---------- 空数据 / 只有平仓反手 / 脏数据 ---------- */
for (const [name, input] of [['undefined', undefined], ['empty obj', {}], ['empty actions', { actions: [], now: NOW }]]) {
  r = V.buildActivity(input);
  ok('empty ' + name, r.stance === '数据不足' && r.topCoin === null && r.biggest === null &&
    r.signals.length === 0 && r.flows['1h'].length === 0 && r.netUsd === 0 &&
    /数据不足/.test(r.conclusion) && r.sample.actions === 0);
}
r = V.buildActivity({ now: NOW, actions: [
  act({ kind: 'close_long', usd: 200000 }),
  act({ kind: 'flip_to_short', usd: 300000, address: addr(2) })] });
ok('close/flip only insufficient', r.stance === '数据不足' && r.netUsd === 0 && r.closeUsd === 200000 &&
  /暂无开多\/开空/.test(r.conclusion) && /2人、2笔/.test(r.conclusion) && r.topCoin === null);
r = V.buildActivity({ now: NOW, actions: [null, {}, { coin: 'BTC' }, act({ usd: 0 }), act({ coin: 'btc-usdt', usd: 50000 })] });
ok('dirty actions filtered, coin normalized', r.sample.actions === 1 && r.openLongUsd === 50000 && r.topCoin === 'BTC');

/* ---------- gradeAddress 评级 ---------- */
let g = V.gradeAddress({ address: addr(1), pnlMonth: 500000, roiMonth: 0.8, accountValue: 2000000, winRate: 68, sample: 100 });
ok('grade S excellent', g.grade === 'S' && g.score >= 85 && g.roiMonthPct === 80 && g.winRatePct === 68 && g.sample === 100);
ok('grade reasons evidence', g.reasons.some(x => /30天盈利 \$50万/.test(x)) &&
  g.reasons.some(x => /ROI \+80/.test(x)) && g.reasons.some(x => /胜率68.*样本100/.test(x)));
g = V.gradeAddress({ pnlMonth: 100000, roiMonth: 0.3, accountValue: 500000, winRate: 0.6, sample: 50 });
ok('grade A good, winRate 0-1 normalized', g.grade === 'A' && g.winRatePct === 60);
const g68 = V.gradeAddress({ pnlMonth: 100000, roiMonth: 0.3, accountValue: 500000, winRate: 68, sample: 50 });
const g068 = V.gradeAddress({ pnlMonth: 100000, roiMonth: 0.3, accountValue: 500000, winRate: 0.68, sample: 50 });
ok('winRate 68 == 0.68', g68.score === g068.score && g68.winRatePct === g068.winRatePct);
g = V.gradeAddress({ pnlMonth: -100000, roiMonth: -0.3, accountValue: 100000, winRate: 40, sample: 80 });
ok('grade D losing', g.grade === 'D' && g.score < 40 && g.reasons.some(x => /亏损/.test(x)));
const fullSample = V.gradeAddress({ pnlMonth: 50000, roiMonth: 0.2, accountValue: 300000, winRate: 80, sample: 100 });
const tinySample = V.gradeAddress({ pnlMonth: 50000, roiMonth: 0.2, accountValue: 300000, winRate: 80, sample: 5 });
ok('sample<20 discounted+noted', tinySample.score < fullSample.score &&
  tinySample.reasons.some(x => /样本仅5（<20），已打折/.test(x)));
const noSample = V.gradeAddress({ pnlMonth: 50000, roiMonth: 0.2, accountValue: 300000, winRate: 80 });
ok('sample missing discounted+null', noSample.sample === null && noSample.score < fullSample.score &&
  noSample.reasons.some(x => /样本数未知/.test(x)));
g = V.gradeAddress({});
ok('grade all missing not fabricated', g.pnlMonth === null && g.roiMonthPct === null &&
  g.winRatePct === null && g.sample === null && g.grade === 'D' &&
  g.reasons.filter(x => /缺/.test(x)).length === 4);
g = V.gradeAddress({ accountValue: 50000000 });
ok('single huge account cannot grade high', g.score <= 39 && g.grade === 'D' &&
  g.reasons.some(x => /封顶/.test(x)));
g = V.gradeAddress(null);
ok('grade null safe', g.grade === 'D' && Array.isArray(g.reasons));

/* ---------- detectAnomalies 异动 + 冷却 ---------- */
const mkActivity = (o) => Object.assign({
  version: '3.14', generatedAt: NOW, stance: '净开多', netUsd: 100000, topCoin: 'BTC',
  biggest: { coin: 'BTC', kind: 'open_long', dirZh: '开多', usd: 100000, price: 100, address: addr(1), time: NOW - H },
  signals: [], coinStats: { BTC: { coin: 'BTC', netUsd: 100000 } }
}, o);
let d = V.detectAnomalies(null, mkActivity({ biggest: { coin: 'BTC', kind: 'open_long', dirZh: '开多', usd: 900000, price: 100, address: addr(1), time: NOW } }), {});
ok('prev null baseline no alerts', d.alerts.length === 0 && d.state && typeof d.state.lastAlertAt === 'object');

const prev = mkActivity({});
const currBig = mkActivity({ generatedAt: NOW + 60000,
  biggest: { coin: 'ETH', kind: 'open_short', dirZh: '开空', usd: 600000, price: 3000, address: addr(9), time: NOW } });
d = V.detectAnomalies(prev, currBig, {});
ok('big trade new alert', d.alerts.length === 1 && d.alerts[0].coin === 'ETH' &&
  d.alerts[0].level === '重要' && /巨鲸大单：ETH 开空 \$60万/.test(d.alerts[0].title));
const state1 = d.state;
d = V.detectAnomalies(currBig, Object.assign({}, currBig, { generatedAt: NOW + 120000 }), { cooldownState: state1 });
ok('same biggest no repeat', d.alerts.length === 0);
/* 大单消失又在冷却内重现 -> 抑制；冷却后重现 -> 再报 */
const gone = mkActivity({ generatedAt: NOW + 180000 });
d = V.detectAnomalies(currBig, gone, { cooldownState: state1 });
ok('big gone no alert', d.alerts.length === 0);
const backSoon = Object.assign({}, currBig, { generatedAt: NOW + 10 * 60000 });
d = V.detectAnomalies(gone, backSoon, { cooldownState: state1 });
ok('cooldown suppresses reappear', d.alerts.length === 0);
const backLate = Object.assign({}, currBig, { generatedAt: NOW + 31 * 60000 });
d = V.detectAnomalies(gone, backLate, { cooldownState: state1 });
ok('after cooldown alerts again', d.alerts.length === 1);
ok('state input not mutated', Object.keys(state1.lastAlertAt).length === 1);
d = V.detectAnomalies(prev, mkActivity({ generatedAt: NOW + 60000,
  biggest: { coin: 'BTC', kind: 'open_long', dirZh: '开多', usd: 400000, price: 100, address: addr(2), time: NOW } }), {});
ok('below bigUsd no alert', d.alerts.length === 0);
d = V.detectAnomalies(prev, currBig, { bigUsd: 700000 });
ok('custom bigUsd respected', d.alerts.length === 0);
d = V.detectAnomalies(prev, mkActivity({ generatedAt: NOW + 60000,
  biggest: { coin: 'BTC', kind: 'open_long', dirZh: '开多', usd: 3000000, price: 100, address: addr(2), time: NOW } }), {});
ok('huge big urgent', d.alerts.length === 1 && d.alerts[0].level === '紧急');

/* 共识翻转：stance + topCoin 方向合并一条 */
const currFlip = mkActivity({ generatedAt: NOW + 60000, stance: '净开空', netUsd: -200000,
  signals: [{ id: 'BTC:short', coin: 'BTC', direction: 'short', level: '中', score: 60, people: 3, usd: 300000, reason: 'x' }],
  coinStats: { BTC: { coin: 'BTC', netUsd: -200000 } } });
const prevLongSig = mkActivity({ signals: [{ id: 'BTC:long', coin: 'BTC', direction: 'long', level: '中', score: 60, people: 3, usd: 300000, reason: 'x' }] });
d = V.detectAnomalies(prevLongSig, currFlip, {});
ok('consensus flip merged urgent', d.alerts.length === 1 && d.alerts[0].level === '紧急' &&
  /BTC 共识由做多翻为做空/.test(d.alerts[0].text) && /净开多翻为净开空/.test(d.alerts[0].text));
/* 经分歧过渡不算 stance 直接翻转 */
d = V.detectAnomalies(mkActivity({ stance: '分歧' }), currFlip, {});
ok('via divergence no stance flip (dir still flips via coinStats)', d.alerts.length === 1 &&
  !/整体由/.test(d.alerts[0].text));
/* 强信号新出现 / 升级 / 已强不重复 / 冷却 */
const strongSig = { id: 'SOL:long', coin: 'SOL', direction: 'long', level: '强', score: 82, people: 5, usd: 800000, reason: '5人近24h共开多 $80万，均价 $20，现价较均价+1.0%；其中4/5人近30天盈利。' };
const currStrong = mkActivity({ generatedAt: NOW + 60000, signals: [strongSig] });
d = V.detectAnomalies(prev, currStrong, {});
ok('strong signal new alert', d.alerts.length === 1 && /强共识信号：SOL 做多（82分）/.test(d.alerts[0].title) &&
  /5人/.test(d.alerts[0].text));
const strongState = d.state;
const prevMedium = mkActivity({ signals: [Object.assign({}, strongSig, { level: '中', score: 60 })] });
d = V.detectAnomalies(prevMedium, currStrong, {});
ok('upgrade to strong alerts', d.alerts.length === 1);
const prevStrong = mkActivity({ signals: [strongSig] });
d = V.detectAnomalies(prevStrong, Object.assign({}, currStrong, { generatedAt: NOW + 120000 }), { cooldownState: strongState });
ok('already strong no repeat', d.alerts.length === 0);
d = V.detectAnomalies(prev, Object.assign({}, currStrong, { generatedAt: NOW + 5 * 60000 }), { cooldownState: strongState });
ok('strong cooldown suppresses', d.alerts.length === 0);
/* 裸 map 形式的 cooldownState 兼容 */
const bareState = {}; bareState['strong:SOL:long'] = NOW;
d = V.detectAnomalies(prev, currStrong, { cooldownState: bareState });
ok('bare-map cooldown state accepted', d.alerts.length === 0 && bareState['strong:SOL:long'] === NOW);
/* 集成：buildActivity -> detectAnomalies */
const actPrev = V.buildActivity({ actions: [act({ usd: 100000 })], leaders, prices: { BTC: 100 }, now: NOW });
const actCurr = V.buildActivity({ actions: fiveLong.map(a => Object.assign({}, a, { usd: 600000 })),
  leaders, prices: { BTC: 100 }, now: NOW + 60000 });
d = V.detectAnomalies(actPrev, actCurr, {});
ok('integration strong+big alerts', d.alerts.some(a => /强共识/.test(a.title)) &&
  d.alerts.some(a => /巨鲸大单/.test(a.title)));
/* 同一笔金额修订跨过门槛也算新出现 */
d = V.detectAnomalies(prev, mkActivity({ generatedAt: NOW + 60000,
  biggest: { coin: 'BTC', kind: 'open_long', dirZh: '开多', usd: 600000, price: 100, address: addr(1), time: NOW - H } }), {});
ok('big threshold crossing same identity alerts', d.alerts.length === 1 && /巨鲸大单/.test(d.alerts[0].title));

/* ---------- conclusionForCoin ---------- */
r = V.buildActivity({ actions, leaders, prices: { BTC: 102, ETH: 3000 }, now: NOW });
let c = V.conclusionForCoin(r, 'BTC');
ok('coin conclusion evidence', /BTC 聪明钱净开多 \$50万/.test(c) && /开多 \$60万、3人/.test(c) &&
  /近24h最强信号做多（强，\d+分）/.test(c) && /最大单笔 \$50万/.test(c) && /最近动作1分钟前/.test(c));
c = V.conclusionForCoin(r, 'eth');
ok('coin conclusion flip-only no direction', /ETH 聪明钱暂无方向开仓/.test(c) && /无法判断方向/.test(c));
c = V.conclusionForCoin(r, 'DOGE');
ok('coin conclusion unknown', /DOGE 聪明钱数据不足/.test(c));
ok('coin conclusion null activity', /数据不足/.test(V.conclusionForCoin(null, 'BTC')) &&
  /未指定/.test(V.conclusionForCoin(r, '')));
r = V.buildActivity({ now: NOW, actions: [
  act({ usd: 100000 }), act({ kind: 'open_short', usd: 95000, address: addr(2) })] });
ok('coin conclusion divergence', /BTC 聪明钱分歧/.test(V.conclusionForCoin(r, 'BTC')));

console.log(`\ntest-v39-smartvalue: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
