(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.CryptoHub = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var X402_API_BASE = 'https://cipherhouse-x402-api.pages.dev';

  var GAS_PRESETS = {
    transfer: { label: 'ETH Transfer', gasUnits: 21000 },
    approve: { label: 'ERC-20 Approve', gasUnits: 46000 },
    bridge: { label: 'Bridge Deposit', gasUnits: 110000 },
    nft: { label: 'NFT Mint', gasUnits: 120000 },
    swap: { label: 'DEX Token Swap', gasUnits: 150000 }
  };

  var NETWORKS = [
    {
      id: 'ethereum',
      name: 'Ethereum L1',
      l2ExecutionGweiMultiplier: 1.0,
      l1DataGasShare: 0,
      bridgeExtraUsd: 0,
      finality: '~12s',
      isL1: true
    },
    {
      id: 'base',
      name: 'Base',
      l2ExecutionGweiMultiplier: 0.0025,
      l1DataGasShare: 0.008,
      bridgeExtraUsd: 0.35,
      finality: '~2s',
      isL1: false
    },
    {
      id: 'arbitrum',
      name: 'Arbitrum One',
      l2ExecutionGweiMultiplier: 0.005,
      l1DataGasShare: 0.01,
      bridgeExtraUsd: 0.45,
      finality: '~0.25s',
      isL1: false
    },
    {
      id: 'optimism',
      name: 'OP Mainnet',
      l2ExecutionGweiMultiplier: 0.003,
      l1DataGasShare: 0.009,
      bridgeExtraUsd: 0.4,
      finality: '~2s',
      isL1: false
    },
    {
      id: 'polygon',
      name: 'Polygon PoS',
      l2ExecutionGweiMultiplier: 0.0015,
      l1DataGasShare: 0.001,
      bridgeExtraUsd: 0.65,
      finality: '~2s',
      isL1: false
    }
  ];

  function toFiniteNumber(value, fallback) {
    var num = Number(value);
    return Number.isFinite(num) ? num : fallback;
  }

  function clampNonNegative(value, fallback) {
    var num = toFiniteNumber(value, fallback);
    return num < 0 ? 0 : num;
  }

  function parseHexGasPriceGwei(hexWei) {
    if (typeof hexWei !== 'string' || !/^0x[0-9a-fA-F]+$/.test(hexWei.trim())) {
      return null;
    }
    var wei = parseInt(hexWei.trim(), 16);
    if (!Number.isFinite(wei) || wei <= 0) return null;
    var gwei = wei / 1e9;
    return Math.max(0.01, Number(gwei.toFixed(3)));
  }

  function parseEthPricePayload(payload) {
    if (!payload || typeof payload !== 'object') return null;
    if (payload.data && payload.data.amount !== undefined) {
      var cb = Number(payload.data.amount);
      if (Number.isFinite(cb) && cb > 0) return Number(cb.toFixed(2));
    }
    if (payload.ethereum && payload.ethereum.usd !== undefined) {
      var cg = Number(payload.ethereum.usd);
      if (Number.isFinite(cg) && cg > 0) return Number(cg.toFixed(2));
    }
    if (payload.price !== undefined) {
      var direct = Number(payload.price);
      if (Number.isFinite(direct) && direct > 0) return Number(direct.toFixed(2));
    }
    return null;
  }

  function normalizeFundingMarkets(payload) {
    var list = payload && Array.isArray(payload.markets) ? payload.markets : [];
    return list
      .filter(function (m) {
        return m && typeof m.symbol === 'string' && Number.isFinite(Number(m.fundingRate8hPct));
      })
      .map(function (m) {
        var raw8h = Number(m.fundingRate8hPct);
        var abs8h = Math.abs(raw8h);
        var annualizedAbsPct = Number.isFinite(Number(m.fundingAnnualizedPct))
          ? Math.abs(Number(m.fundingAnnualizedPct))
          : abs8h * 3 * 365;
        var isLongPerpCollect = raw8h < 0 || m.carryBias === 'long_perp_collect';
        return {
          symbol: m.symbol.toUpperCase(),
          rawFunding8hPct: raw8h,
          collectRate8hPct: Number(abs8h.toFixed(4)),
          annualizedAbsPct: Number(annualizedAbsPct.toFixed(1)),
          strategyLabel: isLongPerpCollect ? 'Long Perp + Short Hedge' : 'Short Perp + Long Spot',
          shortBias: isLongPerpCollect ? 'Long Perp' : 'Short Perp',
          openInterestUsd: clampNonNegative(m.openInterestUsd, 0),
          markPrice: clampNonNegative(m.markPrice, 0)
        };
      })
      .sort(function (a, b) {
        return b.collectRate8hPct - a.collectRate8hPct;
      })
      .slice(0, 5);
  }

  /**
   * 1. L2 Gas & Bridge Cost Estimator
   */
  function calculateL2GasAndBridge(input) {
    var params = input || {};
    var ethPriceUsd = clampNonNegative(params.ethPriceUsd, 3200);
    var l1GasGwei = clampNonNegative(params.l1GasGwei, 15);
    var gasUnits = clampNonNegative(params.gasUnits, 150000);
    var monthlyTxs = Math.max(1, Math.round(clampNonNegative(params.monthlyTxs, 20)));
    var includeBridge = params.includeBridge !== false;

    var l1TxEth = gasUnits * l1GasGwei * 1e-9;
    var l1TxUsd = l1TxEth * ethPriceUsd;

    var rows = NETWORKS.map(function (net) {
      var txEth;
      var txUsd;
      if (net.isL1) {
        txEth = l1TxEth;
        txUsd = l1TxUsd;
      } else {
        var execGwei = Math.max(0.001, l1GasGwei * net.l2ExecutionGweiMultiplier);
        var execEth = gasUnits * execGwei * 1e-9;
        var blobDataEth = l1TxEth * net.l1DataGasShare;
        txEth = execEth + blobDataEth;
        txUsd = txEth * ethPriceUsd;
      }

      var bridgeCostUsd = (!net.isL1 && includeBridge)
        ? (l1TxUsd * 0.75 + net.bridgeExtraUsd)
        : 0;

      var monthlyTxCostUsd = txUsd * monthlyTxs;
      var totalFirstMonthUsd = monthlyTxCostUsd + bridgeCostUsd;
      var savingsVsL1Pct = l1TxUsd > 0
        ? Math.max(0, ((l1TxUsd - txUsd) / l1TxUsd) * 100)
        : 0;

      var perTxSavings = l1TxUsd - txUsd;
      var breakEvenTxs = (!net.isL1 && bridgeCostUsd > 0 && perTxSavings > 0)
        ? Math.ceil(bridgeCostUsd / perTxSavings)
        : (net.isL1 ? 0 : 1);

      return {
        id: net.id,
        name: net.name,
        isL1: net.isL1,
        finality: net.finality,
        txEth: txEth,
        txUsd: txUsd,
        bridgeCostUsd: bridgeCostUsd,
        monthlyTxCostUsd: monthlyTxCostUsd,
        totalFirstMonthUsd: totalFirstMonthUsd,
        savingsVsL1Pct: savingsVsL1Pct,
        breakEvenTxs: breakEvenTxs
      };
    });

    var l2Rows = rows.filter(function (r) { return !r.isL1; });
    var cheapestL2 = l2Rows.reduce(function (best, cur) {
      return cur.txUsd < best.txUsd ? cur : best;
    }, l2Rows[0]);

    return {
      ethPriceUsd: ethPriceUsd,
      l1GasGwei: l1GasGwei,
      gasUnits: gasUnits,
      monthlyTxs: monthlyTxs,
      includeBridge: includeBridge,
      l1TxUsd: l1TxUsd,
      cheapestL2: cheapestL2,
      networks: rows
    };
  }

  /**
   * 2. Staking & DeFi APY Compounding Calculator
   */
  function calculateStakingApy(input) {
    var params = input || {};
    var principalUsd = clampNonNegative(params.principalUsd, 10000);
    var baseAprPct = clampNonNegative(params.baseAprPct, 8.5);
    var validatorFeePct = Math.min(100, clampNonNegative(params.validatorFeePct, 5));
    var compoundsPerYear = Math.max(1, Math.round(clampNonNegative(params.compoundsPerYear, 52)));
    var durationMonths = Math.max(1, clampNonNegative(params.durationMonths, 12));
    var gasPerCompoundUsd = clampNonNegative(params.gasPerCompoundUsd, 0.05);
    var priceRatio = Math.max(0.01, toFiniteNumber(params.lpPriceRatio, 1.0));

    var years = durationMonths / 12;
    var grossAprDecimal = baseAprPct / 100;
    var netAprDecimal = grossAprDecimal * (1 - validatorFeePct / 100);

    var grossApyPct = (Math.pow(1 + grossAprDecimal / compoundsPerYear, compoundsPerYear) - 1) * 100;
    var netApyPct = (Math.pow(1 + netAprDecimal / compoundsPerYear, compoundsPerYear) - 1) * 100;

    var totalCompounds = Math.max(1, Math.round(compoundsPerYear * years));
    var grossFinalUsd = principalUsd * Math.pow(1 + grossAprDecimal / compoundsPerYear, compoundsPerYear * years);
    var beforeGasFinalUsd = principalUsd * Math.pow(1 + netAprDecimal / compoundsPerYear, compoundsPerYear * years);

    var totalValidatorFeesUsd = Math.max(0, grossFinalUsd - beforeGasFinalUsd);
    var totalGasCostUsd = gasPerCompoundUsd * totalCompounds;
    var netFinalUsd = beforeGasFinalUsd - totalGasCostUsd;
    var netProfitUsd = netFinalUsd - principalUsd;
    var netEffectiveReturnPct = principalUsd > 0 ? (netProfitUsd / principalUsd) * 100 : 0;

    var ilDecimal = (2 * Math.sqrt(priceRatio)) / (1 + priceRatio) - 1;
    var impermanentLossPct = Math.abs(ilDecimal) * 100;
    var ilExceedsYield = impermanentLossPct > Math.max(0, netEffectiveReturnPct);

    return {
      principalUsd: principalUsd,
      baseAprPct: baseAprPct,
      validatorFeePct: validatorFeePct,
      compoundsPerYear: compoundsPerYear,
      durationMonths: durationMonths,
      gasPerCompoundUsd: gasPerCompoundUsd,
      grossApyPct: grossApyPct,
      netApyPct: netApyPct,
      totalCompounds: totalCompounds,
      totalValidatorFeesUsd: totalValidatorFeesUsd,
      totalGasCostUsd: totalGasCostUsd,
      netFinalUsd: netFinalUsd,
      netProfitUsd: netProfitUsd,
      netEffectiveReturnPct: netEffectiveReturnPct,
      impermanentLossPct: impermanentLossPct,
      ilExceedsYield: ilExceedsYield
    };
  }

  /**
   * 3. Perp Funding Rate & Carry Yield Estimator
   */
  function calculatePerpFundingCarry(input) {
    var params = input || {};
    var notionalUsd = clampNonNegative(params.notionalUsd, 25000);
    var funding8hPct = toFiniteNumber(params.funding8hPct, 0.01);
    var makerFeePct = clampNonNegative(params.makerFeePct, 0.02);
    var takerFeePct = clampNonNegative(params.takerFeePct, 0.05);
    var spotHedgeFeePct = clampNonNegative(params.spotHedgeFeePct, 0.05);
    var leverage = Math.max(1, clampNonNegative(params.leverage, 2));
    var holdingDays = Math.max(1, clampNonNegative(params.holdingDays, 30));
    var orderType = params.orderType === 'taker' ? 'taker' : 'maker';

    var periodsPerDay = 3;
    var dailyFundingPct = funding8hPct * periodsPerDay;
    var annualizedAprPct = dailyFundingPct * 365;

    var grossFundingYieldUsd = notionalUsd * (funding8hPct / 100) * periodsPerDay * holdingDays;

    var selectedPerpFeePct = orderType === 'taker' ? takerFeePct : makerFeePct;
    var perpRoundTripFeeUsd = notionalUsd * (selectedPerpFeePct / 100) * 2;
    var spotRoundTripFeeUsd = notionalUsd * (spotHedgeFeePct / 100) * 2;
    var totalFeesUsd = perpRoundTripFeeUsd + spotRoundTripFeeUsd;

    var makerTotalFeesUsd = notionalUsd * (makerFeePct / 100) * 2 + spotRoundTripFeeUsd;
    var takerTotalFeesUsd = notionalUsd * (takerFeePct / 100) * 2 + spotRoundTripFeeUsd;

    var dailyFundingUsd = notionalUsd * (dailyFundingPct / 100);
    var breakevenDays = dailyFundingUsd > 0 ? totalFeesUsd / dailyFundingUsd : Infinity;

    var netCarryProfitUsd = grossFundingYieldUsd - totalFeesUsd;
    var marginRequiredUsd = notionalUsd / leverage;
    var netCarryAprOnNotionalPct = notionalUsd > 0
      ? (netCarryProfitUsd / notionalUsd) * (365 / holdingDays) * 100
      : 0;
    var netCarryAprOnMarginPct = marginRequiredUsd > 0
      ? (netCarryProfitUsd / marginRequiredUsd) * (365 / holdingDays) * 100
      : 0;

    return {
      notionalUsd: notionalUsd,
      funding8hPct: funding8hPct,
      dailyFundingPct: dailyFundingPct,
      annualizedAprPct: annualizedAprPct,
      holdingDays: holdingDays,
      leverage: leverage,
      marginRequiredUsd: marginRequiredUsd,
      orderType: orderType,
      grossFundingYieldUsd: grossFundingYieldUsd,
      perpRoundTripFeeUsd: perpRoundTripFeeUsd,
      spotRoundTripFeeUsd: spotRoundTripFeeUsd,
      totalFeesUsd: totalFeesUsd,
      makerTotalFeesUsd: makerTotalFeesUsd,
      takerTotalFeesUsd: takerTotalFeesUsd,
      dailyFundingUsd: dailyFundingUsd,
      breakevenDays: breakevenDays,
      netCarryProfitUsd: netCarryProfitUsd,
      netCarryAprOnNotionalPct: netCarryAprOnNotionalPct,
      netCarryAprOnMarginPct: netCarryAprOnMarginPct
    };
  }

  function formatUsd(val, decimals) {
    var d = typeof decimals === 'number' ? decimals : 2;
    if (!Number.isFinite(val)) return 'N/A';
    var sign = val < 0 ? '-' : '';
    return sign + '$' + Math.abs(val).toLocaleString('en-US', {
      minimumFractionDigits: d,
      maximumFractionDigits: d
    });
  }

  function formatPct(val, decimals) {
    var d = typeof decimals === 'number' ? decimals : 2;
    if (!Number.isFinite(val)) return 'N/A';
    return val.toFixed(d) + '%';
  }

  function buildGasActionSummary(res) {
    if (!res || !res.cheapestL2) {
      return 'Model your monthly swaps to compare L2 execution savings and pre-trade safety checks.';
    }
    var l1Month = res.l1TxUsd * res.monthlyTxs;
    var l2Month = res.cheapestL2.monthlyTxCostUsd;
    var monthlySaved = Math.max(0, l1Month - l2Month);
    return 'Moving ' + res.monthlyTxs + ' monthly txs from Ethereum L1 to ' + res.cheapestL2.name +
      ' saves ' + formatUsd(monthlySaved, 2) + '/mo (' + formatPct(res.cheapestL2.savingsVsL1Pct, 1) +
      ' cheaper per tx). Always screen Base/L2 tokens for hidden taxes before swapping.';
  }

  function buildPerpActionSummary(res, selectedMarket) {
    var label = selectedMarket && selectedMarket.symbol
      ? (selectedMarket.symbol + ' (' + selectedMarket.strategyLabel + ')')
      : 'Custom Carry Position';
    var breakevenText = Number.isFinite(res.breakevenDays)
      ? (res.breakevenDays.toFixed(1) + 'd fee breakeven')
      : 'negative/zero funding';
    var summary = label + ': ' + formatUsd(res.netCarryProfitUsd, 2) + ' est. net carry over ' +
      res.holdingDays + 'd (' + formatPct(res.netCarryAprOnMarginPct, 1) + ' margin APR, ' +
      breakevenText + '). Cut hedge fees 20% on Binance or automate live alerts.';
    var minApr = Math.max(10, Math.round(Math.abs(res.annualizedAprPct || 25)));
    var curl = 'curl -s "' + X402_API_BASE + '/v1/pro/funding-alpha?minApr=' + minApr +
      '" # x402 Base USDC ($0.005/call) · free preview: /v1/free/funding';
    return {
      kicker: selectedMarket && selectedMarket.symbol
        ? ('LIVE CARRY MODEL · ' + selectedMarket.symbol + ' (' + selectedMarket.shortBias.toUpperCase() + ')')
        : 'CARRY TRADE EXECUTION & AUTOMATION',
      summary: summary,
      curl: curl
    };
  }

  // Browser UI Controller
  function initBrowserApp() {
    if (typeof document === 'undefined') return;

    var selectedMarket = null;

    // Tab switching
    var tabButtons = document.querySelectorAll('.tab-btn');
    var panels = document.querySelectorAll('.panel');
    tabButtons.forEach(function (btn) {
      btn.addEventListener('click', function () {
        var target = btn.getAttribute('data-tab');
        tabButtons.forEach(function (b) {
          b.classList.remove('active');
          b.setAttribute('aria-selected', 'false');
        });
        panels.forEach(function (p) { p.classList.remove('active'); });
        btn.classList.add('active');
        btn.setAttribute('aria-selected', 'true');
        var panel = document.getElementById('panel-' + target);
        if (panel) panel.classList.add('active');
      });
    });

    // Gas preset sync
    var presetEl = document.getElementById('gas-preset');
    var gasUnitsEl = document.getElementById('gas-units');
    if (presetEl && gasUnitsEl) {
      presetEl.addEventListener('change', function () {
        var preset = GAS_PRESETS[presetEl.value];
        if (preset) {
          gasUnitsEl.value = preset.gasUnits;
        }
        renderGas();
      });
    }

    function fetchEthPriceLive() {
      return fetch('https://api.coinbase.com/v2/prices/ETH-USD/spot')
        .then(function (res) {
          if (!res.ok) throw new Error('Coinbase HTTP ' + res.status);
          return res.json();
        })
        .then(function (data) {
          var p = parseEthPricePayload(data);
          if (p) return { price: p, source: 'Coinbase' };
          throw new Error('Bad Coinbase payload');
        })
        .catch(function () {
          return fetch('https://api.coingecko.com/api/v3/simple/price?ids=ethereum&vs_currencies=usd')
            .then(function (res) {
              if (!res.ok) throw new Error('CoinGecko HTTP ' + res.status);
              return res.json();
            })
            .then(function (data) {
              var p = parseEthPricePayload(data);
              if (p) return { price: p, source: 'CoinGecko' };
              throw new Error('Bad CoinGecko payload');
            });
        });
    }

    function fetchL1GweiLive() {
      var rpcPayload = JSON.stringify({ jsonrpc: '2.0', method: 'eth_gasPrice', params: [], id: 1 });
      return fetch('https://ethereum-rpc.publicnode.com', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: rpcPayload
      })
        .then(function (res) {
          if (!res.ok) throw new Error('RPC HTTP ' + res.status);
          return res.json();
        })
        .then(function (data) {
          var gwei = data && data.result ? parseHexGasPriceGwei(data.result) : null;
          if (gwei !== null) return { gwei: gwei, source: 'Ethereum RPC' };
          throw new Error('Bad RPC payload');
        });
    }

    function renderFundingChips(markets) {
      var container = document.getElementById('funding-chips');
      var statusEl = document.getElementById('live-funding-status');
      if (!container) return;
      if (!markets.length) {
        if (statusEl) statusEl.textContent = 'Live feed unavailable; enter custom 8h funding rate below.';
        return;
      }
      container.innerHTML = '';
      markets.forEach(function (m, idx) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'funding-chip' + (idx === 0 && selectedMarket && selectedMarket.symbol === m.symbol ? ' active' : '');
        btn.setAttribute('data-umami-event', 'funding-preset-click');
        btn.innerHTML = '<span>' + m.symbol + '</span>' +
          '<span class="funding-chip-rate">' + formatPct(m.annualizedAbsPct, 0) + ' APR</span>' +
          '<span class="funding-chip-bias">' + m.shortBias + '</span>';
        btn.addEventListener('click', function () {
          selectedMarket = m;
          var inputEl = document.getElementById('perp-funding-8h');
          if (inputEl) inputEl.value = m.collectRate8hPct;
          container.querySelectorAll('.funding-chip').forEach(function (c) { c.classList.remove('active'); });
          btn.classList.add('active');
          renderPerp();
        });
        container.appendChild(btn);
      });
      if (statusEl) {
        statusEl.textContent = 'Top ' + markets.length + ' live Hyperliquid carry extremes — click any pair to load';
      }
    }

    function fetchFundingLive() {
      return fetch(X402_API_BASE + '/v1/free/funding')
        .then(function (res) {
          if (!res.ok) throw new Error('x402 funding HTTP ' + res.status);
          return res.json();
        })
        .then(function (data) {
          var markets = normalizeFundingMarkets(data);
          renderFundingChips(markets);
          return markets;
        })
        .catch(function () {
          var statusEl = document.getElementById('live-funding-status');
          if (statusEl) statusEl.textContent = 'Offline fallback — enter any custom 8h funding rate below.';
          return [];
        });
    }

    function syncAllLiveFeeds() {
      var fetchStatus = document.getElementById('eth-fetch-status');
      var gasBadge = document.getElementById('gas-live-badge');
      if (fetchStatus) fetchStatus.textContent = 'Syncing live ETH price, L1 Gwei & Hyperliquid funding...';

      Promise.allSettled([fetchEthPriceLive(), fetchL1GweiLive(), fetchFundingLive()]).then(function (results) {
        var parts = [];
        if (results[0].status === 'fulfilled' && results[0].value) {
          var ethInput = document.getElementById('gas-eth-price');
          if (ethInput) ethInput.value = results[0].value.price;
          parts.push('ETH ' + formatUsd(results[0].value.price, 2));
        }
        if (results[1].status === 'fulfilled' && results[1].value) {
          var gweiInput = document.getElementById('gas-l1-gwei');
          if (gweiInput) gweiInput.value = results[1].value.gwei;
          parts.push('L1 ' + results[1].value.gwei + ' Gwei');
          if (gasBadge) gasBadge.textContent = 'Live: ' + results[1].value.gwei + ' Gwei';
        }
        if (results[2].status === 'fulfilled' && Array.isArray(results[2].value) && results[2].value.length) {
          parts.push('HL Top: ' + results[2].value[0].symbol + ' ' + formatPct(results[2].value[0].annualizedAbsPct, 0) + ' APR');
        }
        renderGas();
        renderPerp();
        if (fetchStatus) {
          fetchStatus.textContent = parts.length
            ? ('Live synced: ' + parts.join(' · '))
            : 'Live feeds unavailable; using editable manual inputs.';
        }
      });
    }

    var fetchBtn = document.getElementById('btn-fetch-eth');
    if (fetchBtn) {
      fetchBtn.addEventListener('click', syncAllLiveFeeds);
    }

    // Copy USDC address
    var copyBtn = document.getElementById('btn-copy-usdc');
    var copyStatus = document.getElementById('copy-status');
    if (copyBtn) {
      copyBtn.addEventListener('click', function () {
        var addr = '0x9bf9be52795B16B15984Cb031bA26A8718a05737';
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(addr).then(function () {
            if (copyStatus) copyStatus.textContent = 'Copied Base/EVM USDC address to clipboard.';
          });
        } else if (copyStatus) {
          copyStatus.textContent = 'Address: ' + addr;
        }
      });
    }

    // Copy x402 curl snippet
    var copyX402Btn = document.getElementById('btn-copy-x402');
    var copyX402Status = document.getElementById('x402-copy-status');
    if (copyX402Btn) {
      copyX402Btn.addEventListener('click', function () {
        var codeEl = document.getElementById('perp-x402-curl');
        var snippet = codeEl ? codeEl.textContent : '';
        if (navigator.clipboard && navigator.clipboard.writeText && snippet) {
          navigator.clipboard.writeText(snippet).then(function () {
            if (copyX402Status) copyX402Status.textContent = 'Copied x402 curl command.';
          });
        } else if (copyX402Status) {
          copyX402Status.textContent = 'Select and copy the curl command.';
        }
      });
    }

    function renderGas() {
      var res = calculateL2GasAndBridge({
        ethPriceUsd: document.getElementById('gas-eth-price').value,
        l1GasGwei: document.getElementById('gas-l1-gwei').value,
        gasUnits: document.getElementById('gas-units').value,
        monthlyTxs: document.getElementById('gas-monthly-txs').value,
        includeBridge: document.getElementById('gas-include-bridge').value === 'yes'
      });

      document.getElementById('kpi-l1-cost').textContent = formatUsd(res.l1TxUsd, 2);
      document.getElementById('kpi-cheapest-l2').textContent = res.cheapestL2.name;
      document.getElementById('kpi-cheapest-cost').textContent = formatUsd(res.cheapestL2.txUsd, 4);
      document.getElementById('kpi-l2-savings').textContent = formatPct(res.cheapestL2.savingsVsL1Pct, 2);

      var tbody = document.getElementById('gas-table-body');
      tbody.innerHTML = res.networks.map(function (n) {
        return '<tr>' +
          '<td><strong>' + n.name + '</strong> <span class="badge">' + n.finality + '</span></td>' +
          '<td>' + formatUsd(n.txUsd, n.isL1 ? 2 : 4) + '</td>' +
          '<td>' + (n.isL1 ? '—' : formatUsd(n.bridgeCostUsd, 2)) + '</td>' +
          '<td>' + formatUsd(n.totalFirstMonthUsd, 2) + '</td>' +
          '<td>' + (n.isL1 ? 'Baseline' : '<span class="badge badge-green">' + formatPct(n.savingsVsL1Pct, 2) + '</span>') + '</td>' +
          '<td>' + (n.isL1 ? '—' : (n.breakEvenTxs + ' txs')) + '</td>' +
          '</tr>';
      }).join('');

      var gasActionSummary = document.getElementById('gas-action-summary');
      if (gasActionSummary) gasActionSummary.textContent = buildGasActionSummary(res);
    }

    function renderApy() {
      var res = calculateStakingApy({
        principalUsd: document.getElementById('apy-principal').value,
        baseAprPct: document.getElementById('apy-apr').value,
        validatorFeePct: document.getElementById('apy-validator-fee').value,
        compoundsPerYear: document.getElementById('apy-freq').value,
        durationMonths: document.getElementById('apy-months').value,
        gasPerCompoundUsd: document.getElementById('apy-gas').value,
        lpPriceRatio: document.getElementById('apy-il-ratio').value
      });

      document.getElementById('kpi-gross-apy').textContent = formatPct(res.grossApyPct, 2);
      document.getElementById('kpi-net-apy').textContent = formatPct(res.netApyPct, 2);
      document.getElementById('kpi-net-final').textContent = formatUsd(res.netFinalUsd, 2);
      document.getElementById('kpi-net-profit').textContent = formatUsd(res.netProfitUsd, 2);
      document.getElementById('kpi-val-fees').textContent = formatUsd(res.totalValidatorFeesUsd, 2);
      document.getElementById('kpi-gas-fees').textContent = formatUsd(res.totalGasCostUsd, 2);

      var ilNote = document.getElementById('apy-il-note');
      ilNote.innerHTML = '<strong>Impermanent Loss Risk Note:</strong> At a ' +
        document.getElementById('apy-il-ratio').value + 'x LP token price divergence, 50/50 AMM Impermanent Loss is <strong>' +
        formatPct(res.impermanentLossPct, 2) + '</strong> vs your net period yield of <strong>' +
        formatPct(res.netEffectiveReturnPct, 2) + '</strong>. ' +
        (res.ilExceedsYield
          ? 'Warning: IL currently exceeds projected net staking/LP yield.'
          : 'Single-sided staking has 0% IL; LP positions remain net positive at this divergence.');

      var apySummary = document.getElementById('apy-action-summary');
      if (apySummary) {
        apySummary.textContent = 'Projected net profit: ' + formatUsd(res.netProfitUsd, 2) + ' (' +
          formatPct(res.netApyPct, 2) + ' Net APY). ' +
          (res.ilExceedsYield
            ? 'IL risk exceeds yield — consider delta-neutral perp carry or audited single-sided pools.'
            : 'Verify pool token contract taxes & honeypot status before committing ' + formatUsd(res.principalUsd, 0) + '.');
      }
    }

    function renderPerp() {
      var res = calculatePerpFundingCarry({
        notionalUsd: document.getElementById('perp-notional').value,
        funding8hPct: document.getElementById('perp-funding-8h').value,
        makerFeePct: document.getElementById('perp-maker-fee').value,
        takerFeePct: document.getElementById('perp-taker-fee').value,
        spotHedgeFeePct: document.getElementById('perp-spot-fee').value,
        leverage: document.getElementById('perp-leverage').value,
        holdingDays: document.getElementById('perp-days').value,
        orderType: document.getElementById('perp-order-type').value
      });

      document.getElementById('kpi-perp-apr').textContent = formatPct(res.annualizedAprPct, 2);
      document.getElementById('kpi-perp-gross').textContent = formatUsd(res.grossFundingYieldUsd, 2);
      document.getElementById('kpi-perp-fees').textContent = formatUsd(res.totalFeesUsd, 2);
      document.getElementById('kpi-perp-breakeven').textContent = Number.isFinite(res.breakevenDays)
        ? res.breakevenDays.toFixed(1) + ' days'
        : 'Never (<=0 funding)';

      var netEl = document.getElementById('kpi-perp-net');
      netEl.textContent = formatUsd(res.netCarryProfitUsd, 2);
      netEl.className = 'kpi-value ' + (res.netCarryProfitUsd >= 0 ? 'good' : 'bad');

      document.getElementById('kpi-perp-margin-apr').textContent = formatPct(res.netCarryAprOnMarginPct, 2);
      document.getElementById('perp-fee-compare').textContent =
        'Maker round-trip (perp + spot hedge): ' + formatUsd(res.makerTotalFeesUsd, 2) +
        ' vs Taker round-trip: ' + formatUsd(res.takerTotalFeesUsd, 2) +
        ' | Margin required at ' + res.leverage + 'x: ' + formatUsd(res.marginRequiredUsd, 2);

      var action = buildPerpActionSummary(res, selectedMarket);
      var kickerEl = document.getElementById('perp-action-kicker');
      var summaryEl = document.getElementById('perp-action-summary');
      var curlEl = document.getElementById('perp-x402-curl');
      if (kickerEl) kickerEl.textContent = action.kicker;
      if (summaryEl) summaryEl.textContent = action.summary;
      if (curlEl) curlEl.textContent = action.curl;
    }

    ['gas-eth-price', 'gas-l1-gwei', 'gas-units', 'gas-monthly-txs', 'gas-include-bridge'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.addEventListener('input', renderGas);
    });
    ['apy-principal', 'apy-apr', 'apy-validator-fee', 'apy-freq', 'apy-months', 'apy-gas', 'apy-il-ratio'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.addEventListener('input', renderApy);
    });
    ['perp-notional', 'perp-funding-8h', 'perp-maker-fee', 'perp-taker-fee', 'perp-spot-fee', 'perp-leverage', 'perp-days', 'perp-order-type'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) {
        el.addEventListener('input', function () {
          if (id === 'perp-funding-8h') {
            selectedMarket = null;
            document.querySelectorAll('.funding-chip').forEach(function (c) { c.classList.remove('active'); });
          }
          renderPerp();
        });
      }
    });

    renderGas();
    renderApy();
    renderPerp();
    syncAllLiveFeeds();
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initBrowserApp);
    } else {
      initBrowserApp();
    }
  }

  return {
    GAS_PRESETS: GAS_PRESETS,
    NETWORKS: NETWORKS,
    parseHexGasPriceGwei: parseHexGasPriceGwei,
    parseEthPricePayload: parseEthPricePayload,
    normalizeFundingMarkets: normalizeFundingMarkets,
    calculateL2GasAndBridge: calculateL2GasAndBridge,
    calculateStakingApy: calculateStakingApy,
    calculatePerpFundingCarry: calculatePerpFundingCarry,
    buildGasActionSummary: buildGasActionSummary,
    buildPerpActionSummary: buildPerpActionSummary,
    formatUsd: formatUsd,
    formatPct: formatPct
  };
}));
