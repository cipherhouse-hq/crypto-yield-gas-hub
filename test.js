'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const hub = require('./app.js');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`PASS: ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`FAIL: ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

// 1. L2 Gas & Bridge Cost Estimator tests
test('L2 Gas: calculates exact L1 cost and finds cheaper L2s', () => {
  const res = hub.calculateL2GasAndBridge({
    ethPriceUsd: 3000,
    l1GasGwei: 20,
    gasUnits: 150000,
    monthlyTxs: 10,
    includeBridge: true
  });
  assert(Math.abs(res.l1TxUsd - 9.0) < 1e-9, `Expected L1 $9.00, got ${res.l1TxUsd}`);
  assert.strictEqual(res.networks.length, 5);
  assert(!res.cheapestL2.isL1, 'Cheapest L2 should not be L1');
  assert(res.cheapestL2.txUsd < res.l1TxUsd, 'Cheapest L2 txUsd must be less than L1');
  assert(res.cheapestL2.savingsVsL1Pct > 95, 'L2 savings should exceed 95%');
});

test('L2 Gas: omitting bridge sets bridgeCostUsd to 0', () => {
  const res = hub.calculateL2GasAndBridge({
    ethPriceUsd: 3200,
    l1GasGwei: 15,
    gasUnits: 21000,
    monthlyTxs: 5,
    includeBridge: false
  });
  for (const net of res.networks) {
    assert.strictEqual(net.bridgeCostUsd, 0);
  }
});

// 2. Staking & DeFi APY Compounding Calculator tests
test('Staking APY: compounds APR and deducts validator fee and gas', () => {
  const res = hub.calculateStakingApy({
    principalUsd: 10000,
    baseAprPct: 10,
    validatorFeePct: 10,
    compoundsPerYear: 12,
    durationMonths: 12,
    gasPerCompoundUsd: 1,
    lpPriceRatio: 1.0
  });
  assert(res.grossApyPct > 10.4 && res.grossApyPct < 10.55);
  assert(Math.abs(res.netApyPct - 9.3806897) < 0.01);
  assert.strictEqual(res.totalGasCostUsd, 12);
  assert(res.netProfitUsd > 900 && res.netProfitUsd < 950);
  assert.strictEqual(res.impermanentLossPct, 0);
  assert.strictEqual(res.ilExceedsYield, false);
});

test('Staking APY: detects when Impermanent Loss exceeds yield', () => {
  const res = hub.calculateStakingApy({
    principalUsd: 5000,
    baseAprPct: 6,
    validatorFeePct: 5,
    compoundsPerYear: 52,
    durationMonths: 6,
    gasPerCompoundUsd: 0.05,
    lpPriceRatio: 2.0
  });
  assert(res.impermanentLossPct > 5.7 && res.impermanentLossPct < 5.75);
  assert.strictEqual(res.ilExceedsYield, true);
});

// 3. Perp Funding Rate & Carry Yield Estimator tests
test('Perp Carry: annualizes 8h funding rate and computes fee breakeven', () => {
  const res = hub.calculatePerpFundingCarry({
    notionalUsd: 20000,
    funding8hPct: 0.01,
    makerFeePct: 0.02,
    takerFeePct: 0.05,
    spotHedgeFeePct: 0.05,
    leverage: 2,
    holdingDays: 30,
    orderType: 'maker'
  });
  assert(Math.abs(res.annualizedAprPct - 10.95) < 1e-9);
  assert(Math.abs(res.grossFundingYieldUsd - 180) < 1e-9);
  assert(Math.abs(res.totalFeesUsd - 28) < 1e-9);
  assert(Math.abs(res.breakevenDays - (28 / 6)) < 1e-9);
  assert(Math.abs(res.netCarryProfitUsd - 152) < 1e-9);
  assert(res.takerTotalFeesUsd > res.makerTotalFeesUsd);
});

test('Perp Carry: handles zero or negative funding rate safely', () => {
  const res = hub.calculatePerpFundingCarry({
    notionalUsd: 10000,
    funding8hPct: -0.005,
    makerFeePct: 0.02,
    takerFeePct: 0.05,
    spotHedgeFeePct: 0.05,
    leverage: 1,
    holdingDays: 14,
    orderType: 'taker'
  });
  assert(res.annualizedAprPct < 0);
  assert.strictEqual(res.breakevenDays, Infinity);
  assert(res.netCarryProfitUsd < 0);
});

// 4. Formatting helpers
test('Formatters: formatUsd and formatPct handle edge cases', () => {
  assert.strictEqual(hub.formatUsd(1234.567, 2), '$1,234.57');
  assert.strictEqual(hub.formatUsd(-42.5, 2), '-$42.50');
  assert.strictEqual(hub.formatPct(10.954, 2), '10.95%');
  assert.strictEqual(hub.formatUsd(Infinity, 2), 'N/A');
});

// 5. Live feed parsers (ETH spot, L1 Gwei RPC, x402 Hyperliquid funding)
test('Live Gas Parser: converts eth_gasPrice hex wei to Gwei safely', () => {
  assert.strictEqual(hub.parseHexGasPriceGwei('0x3b9aca00'), 1);
  assert.strictEqual(hub.parseHexGasPriceGwei('0x2b4de94'), 0.045);
  assert.strictEqual(hub.parseHexGasPriceGwei('0x0'), null);
  assert.strictEqual(hub.parseHexGasPriceGwei('not-hex'), null);
});

test('Live ETH Price Parser: handles Coinbase and CoinGecko payloads', () => {
  assert.strictEqual(hub.parseEthPricePayload({ data: { amount: '1624.815' } }), 1624.82);
  assert.strictEqual(hub.parseEthPricePayload({ ethereum: { usd: 2150.4 } }), 2150.4);
  assert.strictEqual(hub.parseEthPricePayload({}), null);
});

test('Live Funding Parser: normalizes Hyperliquid x402 markets sorted by carry rate', () => {
  const normalized = hub.normalizeFundingMarkets({
    markets: [
      { symbol: 'eth', fundingRate8hPct: 0.015, fundingAnnualizedPct: 16.4, carryBias: 'short_perp_collect', openInterestUsd: 1e8 },
      { symbol: 'blur', fundingRate8hPct: -0.25, fundingAnnualizedPct: -273.75, carryBias: 'long_perp_collect', openInterestUsd: 1.2e6 }
    ]
  });
  assert.strictEqual(normalized.length, 2);
  assert.strictEqual(normalized[0].symbol, 'BLUR');
  assert.strictEqual(normalized[0].collectRate8hPct, 0.25);
  assert.strictEqual(normalized[0].shortBias, 'Long Perp');
  assert.strictEqual(normalized[1].symbol, 'ETH');
  assert.strictEqual(normalized[1].shortBias, 'Short Perp');
});

// 6. Dynamic action strip builders
test('Action Builders: generate contextual gas savings and x402 perp curl snippets', () => {
  const gasRes = hub.calculateL2GasAndBridge({ ethPriceUsd: 2000, l1GasGwei: 10, gasUnits: 150000, monthlyTxs: 20 });
  const gasMsg = hub.buildGasActionSummary(gasRes);
  assert(gasMsg.includes('Moving 20 monthly txs'));
  assert(gasMsg.includes('saves $'));

  const perpRes = hub.calculatePerpFundingCarry({ notionalUsd: 25000, funding8hPct: 0.05, holdingDays: 30 });
  const perpAction = hub.buildPerpActionSummary(perpRes, { symbol: 'WLFI', strategyLabel: 'Long Perp + Short Hedge', shortBias: 'Long Perp' });
  assert(perpAction.kicker.includes('WLFI'));
  assert(perpAction.summary.includes('WLFI (Long Perp + Short Hedge)'));
  assert(perpAction.curl.includes('https://cipherhouse-x402-api.pages.dev/v1/pro/funding-alpha?minApr='));
});

// 7. Brand hygiene & 4-portal conversion funnel HTML check
test('HTML Hygiene: zero personal email/QuietStack leaks + full 4-portal CipherHouse funnel wired', () => {
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  assert(!/alborotv/i.test(html), 'Leaked personal email alborotv found in index.html');
  assert(!/quietstack/i.test(html), 'Cross-brand QuietStack leak found in index.html');
  assert(html.includes('data-website-id="602910a4-1961-442e-9165-1c764be4c25b"'), 'CipherHouse Umami ID missing');
  assert(!/VV7NYW90|binance-click/.test(html), 'Binance referral must stay removed');
  assert(!html.includes('gumroad.com') && html.includes('crypto-alpha-scanner/#pro-kit'), 'Direct USDC kit link missing or Gumroad link left');
  assert(html.includes('https://cipherhouse-x402-api.pages.dev/'), 'x402 API portal missing');
  assert(html.includes('https://cipherhouse-alerts.pages.dev/'), 'Alerts portal missing');
  assert(html.includes('https://cipherhouse-sponsors.pages.dev/'), 'Sponsors portal missing');
  assert(html.includes('cipherhouse@ratingplay.cc'), 'Official CipherHouse/RatingPlay email missing');
  assert.strictEqual((html.match(/name="twitter:card"/g) || []).length, 1, 'Duplicate twitter:card meta tag found');
});

console.log(`\nAll ${passed} tests passed.`);
