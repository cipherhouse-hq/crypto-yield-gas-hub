'use strict';

const assert = require('assert');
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
  // L1 cost = 150000 * 20 * 1e-9 * 3000 = 9.00 USD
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
  // Net APR = 9%, monthly compounding APY = (1 + 0.09/12)^12 - 1 = ~9.38069%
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
    lpPriceRatio: 2.0 // 2x divergence -> ~5.72% IL vs ~2.89% 6m yield
  });
  assert(res.impermanentLossPct > 5.7 && res.impermanentLossPct < 5.75);
  assert.strictEqual(res.ilExceedsYield, true);
});

// 3. Perp Funding Rate & Carry Yield Estimator tests
test('Perp Carry: annualizes 8h funding rate and computes fee breakeven', () => {
  const res = hub.calculatePerpFundingCarry({
    notionalUsd: 20000,
    funding8hPct: 0.01, // 0.03%/day -> 10.95% APR
    makerFeePct: 0.02,
    takerFeePct: 0.05,
    spotHedgeFeePct: 0.05,
    leverage: 2,
    holdingDays: 30,
    orderType: 'maker'
  });
  assert(Math.abs(res.annualizedAprPct - 10.95) < 1e-9);
  // Daily funding = 20000 * 0.0003 = $6/day; 30 days = $180
  assert(Math.abs(res.grossFundingYieldUsd - 180) < 1e-9);
  // Maker fees = 20000 * 0.0002 * 2 ($8) + spot 20000 * 0.0005 * 2 ($20) = $28
  assert(Math.abs(res.totalFeesUsd - 28) < 1e-9);
  // Breakeven = 28 / 6 = 4.666... days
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

console.log(`\nAll ${passed} tests passed.`);
