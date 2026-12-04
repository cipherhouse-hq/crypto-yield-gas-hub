# Crypto Yield, L2 Gas & Fee Calculator Hub

Zero-dependency L2 gas, staking APY compounding, and perpetual carry calculator suite for DeFi and L2 users — [Open live app](https://cipherhouse-hq.github.io/crypto-yield-gas-hub/).

By [CipherHouse](https://cipherhouse-hq.github.io/) · [@cipher__house](https://x.com/cipher__house)

![L2 Gas and Bridge Cost Estimator](.github/screenshots/l2-gas-estimator.png)

![L2 network fee comparison table](.github/screenshots/l2-comparison-table.png)

## Included Calculators

1. **L2 Gas & Bridge Cost Estimator**
   - Compares Ethereum L1 against Base, Arbitrum One, OP Mainnet, and Polygon PoS.
   - Supports editable ETH price (with optional live CoinGecko fetch), L1 Gwei, transaction presets (Swap, Transfer, Approve, Bridge, NFT Mint), and bridge breakeven transaction count.

2. **Staking & DeFi APY Compounding Calculator**
   - Converts Base APR into Gross & Net APY after validator/protocol commission.
   - Deducts compounding gas fees and includes an Impermanent Loss (IL) divergence risk note.

3. **Perp Funding Rate & Carry Yield Estimator**
   - Annualizes 8-hour perpetual funding rates (`8h * 3 * 365`).
   - Calculates round-trip Maker vs Taker perp + spot hedge fees, breakeven days, and net carry APR on margin.

## Local Development & Tests

No build step or external packages required. Run the automated unit test suite with Node.js:

```bash
node test.js
```

## Ecosystem Cross-Links

- [Crypto Alpha Scanner](https://cipherhouse-hq.github.io/crypto-alpha-scanner/)
- [Base USDC Allowance Check](https://cipherhouse-hq.github.io/base-usdc-allowance-check/)
- [All CipherHouse tools & kits](https://cipherhouse-hq.github.io/)

## B2B Sponsorship & White-Label Widget Inquiries

Want to sponsor a protocol slot or embed a custom white-label version of these calculators? Contact `cipherhouse@ratingplay.cc`.

Optional Base/EVM USDC tips: `0x9bf9be52795B16B15984Cb031bA26A8718a05737`
