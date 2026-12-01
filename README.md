# GaussPerp — Dynamic `pm-AMM` Liquidation-Free Event Perps & Perpetual Risk-Hedge Engine on Solana

> **Solana Foundation "Perps and Prediction Markets" Buildathon**  
> **Tracks:** `$50,000` Main Track · `$1,000` Spark Bounty (*Best use of the pm-AMM by PREDICT*) · OrbitFlare RPC Ready  
> **Live Devnet Terminal:** `https://ngominhtam1998.github.io/gaussperp/` *(1-click auto-funded Devnet burner wallet — zero extension setup required for judges)*  
> **Solana Devnet Program (Identical on Devnet & Mainnet):** [`GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`](https://solscan.io/account/GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y?cluster=devnet)

---

## 1. The Problem & Why `GaussPerp` Unifies Perps + Prediction Markets

1. **Perpetual Traders Get Wicked Out on Event Catalysts:** High-leverage perp positions (`10×–50×`) routinely get liquidated by momentary volatility wicks around CPI/FOMC prints, breakout cascades, or funding flips—even when the trader's directional thesis is right. Traditional stop-losses suffer slippage and premature wick-out, while short-dated on-chain options lack liquidity on Solana.
2. **Existing Prediction Market Mechanisms Fail Short-Dated Perp Strikes:**
   - **CLOBs (Polymarket / Kalshi)** require active market-maker quoting for every strike and expiry; short-dated perp-catalyst strikes (*"SOL > $75 in 24h"*, *"4-Bucket SOL-PERP Range Ladder"*) starve of resting order-book depth.
   - **CPMM ($x \cdot y = k$) & LMSR** suffer catastrophic, non-uniform **Loss-Versus-Rebalancing (LVR)** on binary outcome tokens whose payoff jumps to `0` or `1` at expiry—LPs bleed out at extreme probabilities and lose 100% of expected principal by expiry.
3. **Unresolved Protocol Gaps in `$PREDICT` (`pm-AMM` §5 & §7):**
   - **No on-chain oracle resolution path** (markets rely on manual creator resolution with no cryptographic settlement proof).
   - **Multi-outcome probability drift** ($\sum_{i=1}^n P_i \neq 1$ across independent binary legs of a categorical `GroupMarket`).
   - **No perpetual futures risk-management layer** connecting live perp marks, liquidation prices, and Gaussian risk-neutral pricing directly to `pm-AMM` swaps.

**`GaussPerp`** solves all three in a single end-to-end Solana Devnet protocol and institutional trading terminal.

---

## 2. Why Paradigm's Dynamic Gaussian `pm-AMM` Is Structurally Irreplaceable

Built directly on **Moallemi & Robinson (2024)** (*"pm-AMM: A Uniform AMM for Prediction Markets"*) via the live Solana BPF program `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`:

- **Gaussian Invariant & Accrued Effective Liquidity:**
  $$(y - x)\,\Phi\!\left(\frac{y - x}{L_{\text{eff}}(t)}\right) + L_{\text{eff}}(t)\,\phi\!\left(\frac{y - x}{L_{\text{eff}}(t)}\right) - y = 0, \qquad L_{\text{eff}}(t) = L_0\sqrt{\max(T - t,\, 1)}$$
- **Implied Probability & Mark-to-Market Pool Value:**
  $$P_{\text{amm}}(t) = \Phi\!\left(\frac{y(t) - x(t)}{L_{\text{eff}}(t)}\right), \qquad V(P, t) = L_{\text{eff}}(t)\,\phi\!\left(\Phi^{-1}(P)\right)$$
- **Liquidation-Free Convex Leverage:** Buying an out-of-the-money binary hedge token at $P_{\text{amm}} = 0.125$ delivers **`8.0×` effective upside ($1 / P_{\text{amm}}$)** with **zero liquidation price** and **zero ongoing funding fee**.

| Property | Dynamic `pm-AMM` (`GaussPerp`) | Constant Product (`xy = k`) | LMSR | CLOB |
|---|---|---|---|---|
| **Fractional LVR Rate** | **Uniform $\frac{1}{2(T-t)}$ across ALL $P$** (`0.00%` variance) | **Explodes at wings** ($\propto \frac{\phi(z)^2}{8(P(1-P))^2(T-t)}$; `2.85×` center-to-wing blowup & `1.8×` above pm-AMM at $P=0.01$, diverging to $\infty$) | Non-uniform (`2.6×` higher at $P=0.01$) | Requires active MMs |
| **Expected Terminal LP Wealth (Pre-Fee)** | **50% preserved** via continuous $dC_t$ withdrawal | **0%** (bleeds out by $t \to T$) | **0%** (unbounded subsidy loss) | Inventory / adverse selection |
| **Long-Tail Perp Strikes (24h–48h)** | **Instant 1-TX AMM + Crowd Commitment Vaults** | Capital-inefficient, toxic wing LVR | Bounded loss, no LP yield | Empty order books |
| **Multi-Outcome Coherence ($\sum P_i = 1$)** | **Restored via GaussPerp Newton-Raphson Keeper** | N/A | Native, non-LP | Cross-book fragmentation |

---

## 3. System Architecture (4 Core Pillars · All 6 `@pm-amm/sdk` Primitives)

```mermaid
flowchart LR
  subgraph Feeds["Live Zero-API-Key Market & Oracle Feeds"]
    PYTH["Solana Devnet Pyth PriceUpdateV2\n(SOL/USD · BTC/USD · ETH/USD · 134 B)"]
    CEX["Hyperliquid + Binance Futures\n(Mark · Index · Funding APR · OI)"]
  end

  subgraph Core["@gaussperp/core (Pure TS Quant & Binary Parser)"]
    GM["Gaussian pm-AMM Math\n(erfc · Phi^-1 · Uniform LVR · dC_t)"]
    PH["Perp Hedge Engine\n(P_liq · GBM Barrier Touch · Fee-Aware Sizing)"]
    CS["Newton-Raphson Coherence Solver\n(sum Phi(u_i + lambda) = 1 & Risk-Free Arb)"]
    QS["Exact Accrued-Reserve quoteSwap\n(6 dirs · 2% USDC-leg fee · 0.000000% BPF parity)"]
    PD["Pyth PriceUpdateV2 Binary Unpacker\n(Owner/Disc/Conf <= 1.5%/Freshness Guards)"]
  end

  subgraph Exec["Execution Surfaces"]
    WEB["apps/web Institutional Terminal\n(React 19 · Vite 6 · Tailwind v4 · 1-Click Burner)"]
    BOTS["packages/bots Autonomous Keepers\n(seed · coherence-keeper · oracle-resolver · verify-e2e)"]
  end

  subgraph Chain["Solana Devnet On-Chain Programs"]
    PMAMM["$PREDICT Dynamic pm-AMM\nGV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y"]
    MEMO["SPL Memo Program v2\n(Atomic Hedge / Arb / Pyth Oracle Proofs)"]
  end

  PYTH --> PD
  CEX --> PH
  PYTH --> PH
  GM --> QS
  GM --> CS
  QS --> WEB
  PH --> WEB
  CS --> WEB
  PD --> WEB
  CS --> BOTS
  PD --> BOTS
  QS --> BOTS
  WEB -->|"Atomic [CU 1.4M + Dual ATAs + Memo + ix]"| PMAMM
  WEB --> MEMO
  BOTS -->|"Atomic [Memo Proof + swap/resolve]"| PMAMM
  BOTS --> MEMO
```

### The 4 Pillars
1. **Pillar 1 — Liquidation-Free Event Perps & Perpetual Risk-Hedge Terminal (`PerpHedgeTerminal.tsx`, `perp-hedge.ts`):**
   - Inputs: Asset (`SOL`/`BTC`/`ETH`), Side (`LONG`/`SHORT`), Notional, `2×–50×` Leverage, Entry, Maint Margin, Vol.
   - Outputs: Exact $P_{\text{liq}}$, GBM reflection intraday wick-touch probability, Black-Scholes Gaussian $P_{\text{fair}}$, accrued on-chain $P_{\text{amm}}$, **Liquidation-Free Effective Leverage ($1 / P_{\text{amm}}$)**, Skew Edge (bps), and curve+fee-aware optimal hedge notional.
   - 1-Click execution builds an atomic Solana Devnet transaction: `[ComputeBudget(1.4M) + Dual YES/NO ATAs + USDC ATA + Creator ATA (allowOwnerOffCurve=true) + SPL Memo("GAUSSPERP_HEDGE|...") + client.ix.swap]`.
2. **Pillar 2 — Multi-Outcome Perp Range Ladders + Coherence Arb Keeper (`RangeLadderPanel.tsx`, `coherence-solver.ts`, `coherence-keeper.cjs`):**
   - Deploys 4-bucket SOL-PERP price range ladders via `client.flows.createGroup()`.
   - Measures real-time $\sum P_i$ drift across independent legs and computes exact trade vectors via Newton-Raphson in both **`restore_unity`** ($\sum \Phi(u_i + \lambda) = 1$) and **`risk_free_arb`** (strictly positive guaranteed payout net of 2% swap fee) modes—executable via 1-click UI button or autonomous CLI keeper.
3. **Pillar 3 — On-Chain Pyth `PriceUpdateV2` Binary Verifier & Atomic SPL Memo Resolver (`OracleTractionTab.tsx`, `pyth-devnet.ts`, `oracle-resolver.cjs`):**
   - Directly fetches and unpacks raw 134-byte Solana Devnet Pyth `PriceUpdateV2` accounts via native `DataView` (zero API keys), verifying program owner (`rec5EKMG...`), Anchor discriminator (`22f123639d7ef4cd`), `Full` verification level, `conf / |price| <= 1.5%`, freshness, and expiry.
   - Atomically bundles `SPL Memo("GAUSSPERP_PYTH_RESOLVE|v1|market=...|slot=...|price=...|conf=...|outcome=...")` + `resolveMarket` / `resolveGroup` + `resolveGroupLeg` so anyone can cryptographically audit resolution on Solscan Devnet.
4. **Pillar 4 — Dynamic `pm-AMM` LVR Quant Lab, LP Yield, Commitment Vaults & 1v1 Perp Duels (`LvrQuantLab.tsx`, `VaultsAndDuels.tsx`):**
   - Renders live SVG proofs directly from on-chain Devnet reserves (`V(P,t)` vs CPMM/LMSR, Uniform LVR %/day wing blowup comparison, continuous `dC_t` 50% terminal LP wealth curve) alongside live Devnet LP controls (`depositLiquidity`, `accrue`, `claimLpResiduals`, `withdrawLiquidity`).
   - Full UI + CLI support for **Crowd Commitment Vaults** (`createVault`, `vaultCommit`, `launchVaultMarket`, `claimCommitter`) and **1v1 Perp Directional Duels — Bet Vault v2** (`createBetVault`, `betCommit`, `launchBetVault`, `claimBet`).

---

## 4. Verified Solana Devnet Infrastructure & Parity Evidence

| Component | Verified Solana Devnet Address / Endpoint |
|---|---|
| **`$PREDICT` `pm-AMM` Program** | [`GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`](https://solscan.io/account/GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y?cluster=devnet) |
| **Devnet Mock USDC (`mUSDC`, 6 dp)** | [`3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ`](https://solscan.io/account/3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ?cluster=devnet) |
| **Protocol DAO Fee Recipient** | [`4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph`](https://solscan.io/account/4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph?cluster=devnet) |
| **SPL Memo Program v2** | `MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr` |
| **Pyth Devnet `SOL/USD` (`PriceUpdateV2`)** | [`7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE`](https://solscan.io/account/7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE?cluster=devnet) |
| **Pyth Devnet `BTC/USD` (`PriceUpdateV2`)** | [`4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo`](https://solscan.io/account/4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo?cluster=devnet) |
| **Pyth Devnet `ETH/USD` (`PriceUpdateV2`)** | [`42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC`](https://solscan.io/account/42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC?cluster=devnet) |
| **Official Devnet Faucet** | `POST https://pm-amm-devnet.vercel.app/api/faucet` |
| **Devnet Builder Wallet (Funded `+1,000 mUSDC`)** | [`3LPSBZz3yypY6jD56FKXKq8vegDarcMpKphzAeXRZfVH`](https://solscan.io/account/3LPSBZz3yypY6jD56FKXKq8vegDarcMpKphzAeXRZfVH?cluster=devnet) |
| **OrbitFlare Pro RPC Support** | Supported via `?rpc=<URL>` query param, UI Settings gear, or `SOLANA_RPC_URL` env var |

### Verification Benchmarks
- **`0.000000%` Exact Micro-Token Parity vs Live Devnet BPF:** `@gaussperp/core`'s accrued-reserve `quoteSwap()` was verified directly against live Solana Devnet `simulateTransaction` on `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` with **0 micro-token divergence (`0.000000%` error)**.
- **Automated Test Suite (`41/41` PASS):**
  - **`@gaussperp/core` (`37/37` PASS):** 1,000-run Gaussian invariant conservation fuzz (`< 1e-7`), 100-run Newton-Raphson coherence convergence fuzz (`< 1e-10`), Uniform LVR vs CPMM wing-blowup proof, continuous `dC_t` 50% terminal LP wealth proof, Black-Scholes & GBM barrier-touch reflection tests, fee-aware curve hedge solver, live Pyth `PriceUpdateV2` binary parser + tampered-account security rejections, and Hyperliquid/Binance parser tests.
  - **`@gaussperp/web` (`4/4` PASS):** SPEC §4.1 polyfill-first bootstrap guardrail verification (confirming isolated `polyfills` chunk boots `globalThis.Buffer` BEFORE `@solana/web3.js` / `@anchor-lang/core` loads), `/gaussperp/` base asset path integrity, JS syntax verification on every emitted chunk, and ephemeral HTTP static server `HTTP 200` bundle smoke test.
- **Full-Lifecycle On-Chain E2E & Seeded Suite:** Run `pnpm run verify-e2e` and `pnpm run seed-markets` (requires ~0.25 Devnet SOL gas on the builder wallet; receipts automatically write to `packages/bots/config/e2e_proof.json`, `markets.json`, and `traction_snapshot.json`).

---

## 5. Repository Structure

```text
solana-perps-pm/
├── SPEC.md                               # Full mathematical & protocol specification
├── README.md                             # Project overview, proofs & quickstart
├── package.json                          # pnpm workspace scripts & single-copy @solana overrides
├── packages/
│   ├── core/                             # Pure TS quant, pm-AMM math, Pyth binary decoder, perp feeds
│   │   ├── src/
│   │   │   ├── constants.ts              # Verified Devnet program, mUSDC, Memo & Pyth PDAs
│   │   │   ├── gaussian-math.ts          # erfc, Phi, Phi^-1, dynamic pm-AMM invariant, LVR & dC_t curves
│   │   │   ├── pm-amm-helpers.ts         # Exact accrued-reserve 6-direction quoteSwap + batched fetchMarkets
│   │   │   ├── perp-hedge.ts             # Liq metrics, GBM barrier touch, convexity leverage, hedge sizing
│   │   │   ├── coherence-solver.ts       # Multi-outcome sum(P_i)=1 drift detector & Newton-Raphson solver
│   │   │   ├── pyth-devnet.ts            # Direct 134-byte PriceUpdateV2 binary unpacker & resolution guards
│   │   │   └── perp-feeds.ts             # Zero-key Hyperliquid + Binance Futures live feed merger
│   │   └── tests/                        # 37 deterministic + 1,100 fuzz unit tests
│   └── bots/                             # Zero-mock Node CJS Devnet keepers & E2E verifier
│       ├── seed-markets.cjs              # Deploys binary markets, 4-bucket ladder, Commitment & Bet Vaults
│       ├── coherence-keeper.cjs          # Monitors GroupMarkets & restores sum(P_i)=1 on Devnet
│       ├── oracle-resolver.cjs           # Reads Pyth Devnet binary + executes atomic [Memo + resolve]
│       ├── traction-stats.cjs            # On-chain telemetry collector for GV1FMG...N16y
│       └── verify-e2e.cjs                # Full 300s create->swap->LP->dC_t->Pyth resolve->1:1 claim proof
└── apps/
    └── web/                              # React 19 + Vite 6 + Tailwind v4 Institutional Trading Terminal
        ├── vite.config.ts                # base: "/gaussperp/", isolated polyfills chunk
        ├── src/
        │   ├── polyfills.ts              # globalThis.Buffer loaded strictly FIRST
        │   ├── main.tsx                  # Polyfills -> dynamic import("./App") bootstrap
        │   ├── lib/                      # Official auto-funded burner wallet + Phantom/Solflare + batched RPC
        │   └── components/               # WalletBar, PerpTicker, PerpHedgeTerminal, RangeLadderPanel,
        │                                 # LvrQuantLab, VaultsAndDuels, OracleTractionTab
        └── tests/smoke.test.ts           # Production bundle, chunk isolation & HTTP 200 smoke verification
```

---

## 6. Quickstart

### Prerequisites
- Node.js `>= 22` (tested on `v24.15.0`) and `pnpm >= 10` (`pnpm 11.1.1`)
- Zero local Rust/Anchor/Docker required — executes directly against live Solana Devnet BPF program `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`!

### Install, Typecheck, Build & Test
```bash
pnpm install
pnpm typecheck
pnpm build
pnpm test
```

### Launch Institutional Web Terminal Locally
```bash
pnpm dev:web
# Optional: pre-configure OrbitFlare Devnet RPC via query param:
# http://localhost:5173/gaussperp/?rpc=https://your-orbitflare-devnet-rpc
```

### Run Live Solana Devnet Keepers & E2E Proof
```bash
# Optional custom OrbitFlare RPC
export SOLANA_RPC_URL="https://api.devnet.solana.com"

# 1. Full 300s create -> atomic swaps -> LP deposit -> dC_t residuals -> Pyth Memo resolve -> 1:1 claim
pnpm run verify-e2e

# 2. Seed full GaussPerp market suite (3 binary markets + 4-bucket SOL ladder + Commitment Vault + 1v1 Duel)
pnpm run seed-markets

# 3. Monitor & restore multi-outcome probability coherence (sum(P_i) = 1.0000)
pnpm run coherence-keeper -- --mode restore_unity --dry-run

# 4. Run Pyth Devnet binary oracle auto-resolver (dry-run preview)
pnpm run oracle-resolver -- --dry-run

# 5. Snapshot live on-chain Devnet traction telemetry
pnpm run traction-stats
```

---

## License

MIT — built for the Solana Foundation **Perps and Prediction Markets** Buildathon.
