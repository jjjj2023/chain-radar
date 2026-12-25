#!/usr/bin/env node
'use strict';
const assert = require('assert');
const M = require('../js/v314.js');
let n = 0; const ok = (c, m) => { assert(c, m); n++; };

const dex = M.parseDexScreener({ pairs: [
  { chainId: 'solana', dexId: 'raydium', priceUsd: '100', liquidity: { usd: 1000 },
    baseToken: { symbol: 'BTC' }, volume: { h24: 5 }, priceChange: { h24: 1 } },
  { chainId: 'bsc', dexId: 'pancakeswap', priceUsd: '97000', liquidity: { usd: 9000000 },
    baseToken: { symbol: 'BTC' }, volume: { h24: 500000 }, priceChange: { h24: 2.5 } },
  { chainId: 'bsc', dexId: 'x', priceUsd: '1', liquidity: { usd: 9000000 },
    baseToken: { symbol: 'ETH' } }
] }, 'BTC');
ok(dex && dex.price === 97000 && dex.chain === 'bsc', 'dex picks liquid pool');
ok(M.parseDexScreener({ pairs: [] }, 'BTC') === null, 'dex empty null');
const g = M.parseGecko({ data: [{ id: 'eth_pool', attributes: { name: 'ETH / USDC',
  base_token_price_usd: '3400', reserve_in_usd: '8000000',
  volume_usd: { h24: '100000' }, price_change_percentage: { h24: '1.2' } } }] }, 'ETH');
ok(g && g.price === 3400, 'gecko parse');
ok(M.dexVerdict(97000, 97500).ok === true, 'verdict close ok');
ok(M.dexVerdict(50000, 97000).ok === false, 'verdict deviant not ok');
ok(M.freshnessLabel(Date.now()).level === 'live', 'fresh live');
ok(M.freshnessLabel(Date.now() - 20 * 60000).level === 'expired', 'fresh expired');
ok(M.resonanceGate([{ period: '15m', direction: 'long', strength: 80 },
  { period: '1h', direction: 'long', strength: 75 },
  { period: '4h', direction: 'long', strength: 70 }]).pass === true, 'resonance pass');
ok(M.resonanceGate([{ period: '15m', direction: 'long', strength: 80 }]).pass === false, 'resonance single fail');
ok(M.resonanceGate([{ period: '15m', direction: 'long', strength: 80 },
  { period: '1h', direction: 'short', strength: 80 }]).pass === false, 'resonance conflict fail');
ok(M.confidenceGate(78, { total: 31, winRate: 6.5 }).threshold === 84, 'gate raises on low winrate');
ok(M.confidenceGate(78, { total: 5, winRate: 0 }).threshold === 78, 'gate small sample hold');
ok(M.confidenceGate(78, { total: 60, winRate: 60, profitFactor: 1.5 }).threshold === 75, 'gate relaxes on good');
ok(M.NAV_PLAN.primary.length === 5 && M.NAV_PLAN.more.includes('klineopt'), 'nav plan');
ok(M.RECOMMENDED_PATH.length >= 4, 'recommended path');
const A = require('../js/analysis.js');
ok(A.matchSymbols('b', [{symbol:'BTC'},{symbol:'ETH'}], 12).some(r=>r.symbol==='BTC'), 'single letter fuzzy');
ok(A.matchSymbols('比特', [], 12).some(r=>r.symbol==='BTC'), 'chinese fuzzy');
ok(A.matchSymbols('bite', [], 12).some(r=>r.symbol==='BTC'), 'pinyin fuzzy');
ok(M.directionTag('spot_delisting').label==='利空','delist bearish');
ok(M.directionTag('spot_listing').label==='利多','listing bullish');
const ev=M.parseListingEvents({events:[{cex:'binance',ticker:'ABC',type:'spot_listing',detected_at_us:1798095604795649}]});
ok(ev[0].symbol==='ABC'&&ev[0].side==='buy'&&ev[0].time>0,'listing parse');
ok(M.credibility('交易所公告')>M.credibility('公开社媒'),'credibility order');
ok(M.dedupeNews([{symbol:'BTC',title:'BTC ETF approval',source:'CoinDesk',time:1},{symbol:'BTC',title:'BTC ETF approval',source:'公开社媒',time:2}]).length===1,'dedupe');
const rss=M.parseRss('<rss><channel><item><title>BTC ETF approval wins</title><pubDate>Fri, 25 Dec 2026 10:00:00 GMT</pubDate><link>https://x</link></item></channel></rss>','CoinDesk');
ok(rss[0].symbol==='BTC'&&rss[0].side==='buy','rss parse');
ok(M.alertGrade(3).untilAck===true&&M.alertGrade(1).banner==='toast','alert grades');
ok(M.falsePositiveAdjust({ack:2,false:3}).factor===1.5,'false positive learn');
console.log('v314 tests passed:', n);
