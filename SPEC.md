# `GaussPerp` — Dynamic `pm-AMM` Liquidation-Free Event Perps & Perpetual Risk-Hedge Engine on Solana

> **Hackathon Target:** Solana Foundation **"Perps and Prediction Markets"** Buildathon (`https://hackathons.solana.com/hackathons/perps-and-prediction-markets`)  
> **Prize Scope (Dual-Track Single Submission):**  
> 1. **Main Track — `$100,000 USDC`** (1st `$50,000`, 2nd `$30,000`, 3rd `$20,000` · Judged by **Solana Foundation + Phoenix (`phoenix.trade`) + World (`world.xyz`)** across all submissions)  
> 2. **Sponsor Bounty — `$1,000 USDC` (Escrowed on-chain `5QmKa5J9WqNBjpcVeWi99zsGB1Ms2uXzwuFfCAbp1VCc`) + up to `$25,000` Backable Raise Support** — *"Best use of the pm-AMM by PREDICT"* (Spark / `mathis_btc`)  
> 3. **Infrastructure Sponsor — OrbitFlare Free 7-Day Developer RPC (`$49/mo` value, `$0` cardless)**  
> **Timeline:** Launches **`2026-12-01 13:30 UTC`** (`20:30 VN`) · Due **`2026-12-08 21:00 UTC`** (`Dec 9 04:00 VN`) · Judging ends **`2026-12-15 21:00 UTC`** · Payouts **`~Dec 16–24` USDC**  
> **Capital Rule:** Strict **`$0.00` upfront** (Solana Devnet + free mUSDC/SOL faucet + free OrbitFlare 7-day RPC + free GitHub Pages) · Solo builder (`ngominhtam1998`).

---

## 1. Verified Hackathon Rules, Judging Rubric & Environment Facts

### 1.1 Official Hackathon Metadata (Verified Live from `hackathons.solana.com` `2026-12-01`)
- **Slug / ID:** `perps-and-prediction-markets` (`03c8c7c0-e505-43b3-8204-e67fa83549b5`)
- **Registered / Submissions at Launch:** `1,027` registered · `0` submissions
- **Dual Eligibility Confirmed (`how-it-works` Steps 06–07):** One submission automatically enters the **`$100,000` Main Track** AND can select **up to 3 sponsor tracks** (select **`Best use of the pm-AMM by PREDICT`**). Main track judges (SF + Phoenix + World) review every submission; sponsor judges pick their own bounty winner independently. Solo builders explicitly eligible.
- **Deliverables Checklist (`how-it-works`):**
  1. **Public GitHub Repo** (`https://github.com/ngominhtam1998/gaussperp`, MIT license)
  2. **Live Demo URL** (deployed on Solana Devnet with 1-click auto-funded burner wallet — zero Phantom setup required for judges!)
  3. **Pitch Video** (`<= 3 min`, target `2:30`, 1080p `-14.0 LUFS`)
  4. **Technical Walkthrough Video** (`<= 5 min`, target `4:00`, 1080p `-14.0 LUFS`)
  5. **Sponsor Track Selection:** Check `Best use of the pm-AMM by PREDICT` (+ credit OrbitFlare in submission description)
  6. **Optional Traction Amplifier:** X demo post tagging `@solana`, `@Predict_PM_AMM`, `@JustSparkIdeas`, `@orbitflare` with live 1-click burner demo URL so real users generate on-chain devnet trades on `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`.
- **Spark / PREDICT `$1,000` Bounty Exact Judging Criteria (Ordered by Weight):**
  1. **Traction (BIGGEST WEIGHT):** Real on-chain results on `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` — unique users, trades, volume, and fees generated on the `pm-AMM`.
  2. **Why the `pm-AMM`:** Technical mastery of Paradigm's dynamic Gaussian `pm-AMM` vs CLOB / LMSR / CPMM / parimutuel and what it unlocks that alternatives cannot.
  3. **Narrative:** Why this product matters, why now, why users & Backable backers care.
  4. **Depth of `pm-AMM` integration:** Core architecture, not a wrapper or mock.
  5. **Product today:** End-to-end working product on Devnet.
  6. **Standalone potential:** Real post-hackathon business/protocol viability.
  - *Note:* Spark prize is structured as a `$1,000` investment (escrowed in USDC) + Spark support to raise up to `$25,000` on Backable.

### 1.2 Local Toolchain Audit (Verified `2026-12-01`)
- **Available Locally:** `Node v24.15.0`, `npm 11.17.0`, `pnpm 11.1.1`, `Python 3.12.10`, `gh 2.94.0`
- **Not Installed Locally:** `rustc`, `cargo`, `solana`, `anchor`, `wsl`, `docker`
- **Key Architectural Advantage:** The official `$PREDICT` `pm-AMM` Anchor program (**34 instructions, 266 tests, identical Program ID on Devnet & Mainnet**) is **already deployed and executable on Solana Devnet**, with an official TypeScript SDK (`@pm-amm/sdk`) explicitly designed for zero-Rust full-stack builds (`predict-pm-amm.dev/hackathon.md`). Every trade, market creation, LP deposit, residual yield claim, commitment vault, bet vault, coherence arb, and Pyth-verified oracle resolution runs as a **100% real signed Solana Devnet transaction** with **0 MB** of local Rust/LLVM/Docker bloat.

---

## 2. Verified Live Solana Devnet & Market-Data Endpoints (`$0.00`, Zero API Keys)

| Component | Verified Live Address / Endpoint | Status (`2026-12-01`) |
|---|---|---|
| **`$PREDICT` `pm-AMM` Program (Devnet & Mainnet)** | `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` | `executable: true` (`BPFLoaderUpgradeable`) |
| **Devnet Mock USDC (`mUSDC`, 6 dp)** | `3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ` | Verified in `hackathon.md` & `llms.txt` |
| **Protocol DAO Fee Recipient (50% of 2% fee)** | `4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph` | Auto-derived by `@pm-amm/sdk` |
| **Devnet Faucet (`1,000 mUSDC + 0.2 SOL` / hr)** | `POST https://pm-amm-devnet.vercel.app/api/faucet` `{"wallet":"<PUBKEY>"}` | Verified live endpoint |
| **SPL Memo Program (On-Chain Oracle/Hedge Proof)** | `MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr` | Standard Solana Devnet program |
| **Pyth Devnet `SOL/USD` (`PriceUpdateV2`)** | `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE` (`rec5EKMG...`) | Verified live RPC: `$72.4231` (`134 B`) |
| **Pyth Devnet `BTC/USD` (`PriceUpdateV2`)** | `4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo` (`rec5EKMG...`) | Verified live RPC: `$61,601.11` (`134 B`) |
| **Pyth Devnet `ETH/USD` (`PriceUpdateV2`)** | `42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC` (`rec5EKMG...`) | Verified live RPC: `$1,820.36` (`134 B`) |
| **Hyperliquid Perps (Live Mark, Funding, OI)** | `POST https://api.hyperliquid.xyz/info` `{"type":"metaAndAssetCtxs"}` | Verified `HTTP 200` (SOL/BTC/ETH live) |
| **Binance Futures (Live Mark, Index, 8h Funding)** | `GET https://fapi.binance.com/fapi/v1/premiumIndex?symbol=SOLUSDT` | Verified `HTTP 200` (`$72.46`, `0.01%`) |
| **Official `@pm-amm/sdk` Helpers & Burner Kit** | `https://predict-pm-amm.dev/helpers/pm-amm-helpers.ts`, `/burner/burner.ts`, `/burner/useBurnerWallet.ts` | All verified `HTTP 200` |
| **OrbitFlare Free 7-Day RPC (Claim at Launch)** | `https://orbitflare.com` + `discord.gg/orbitflare` ticket (`Perps and Prediction Markets`) | Eliminates public Devnet 429 rate limits |

---

## 3. Core Product & Mathematical Architecture

### 3.1 The Problem & Why `pm-AMM` Is Structurally Irreplaceable
1. **Perpetuals Failure Mode (Why Phoenix & Perp Traders Care):** High-leverage perpetual positions get liquidated by momentary catalyst wicks (CPI/FOMC, breakout stops, funding regime flips), even when directional thesis is right. Hedging with options on Solana is illiquid for short-dated binary catalysts; hedging with perpetual stop-losses suffers slippage/wick-out.
2. **Prediction Market Failure Mode (Why Spark & DeFi LPs Care):**
   - **CLOBs (Polymarket/Kalshi)** require active market-maker quoting for every strike and expiry; long-tail perp-strike markets (e.g., *"SOL-PERP > $76 in 4h"*, *"BTC 8h Funding > 20% APR"*) die of empty order books.
   - **CPMM ($xy=k$) & LMSR** have catastrophic, non-uniform **Loss-Versus-Rebalancing (LVR)** on binary outcome tokens whose volatility explodes near $P = 0.5$ and as $t \to T$; LPs are mathematically guaranteed to bleed out near expiry.
   - **`$PREDICT` Dynamic `pm-AMM` Limitations Today (`predict-pm-amm.dev` §5 & §7):** Manual creator resolution (no oracle), un-arbitraged multi-outcome probability drift ($\sum P_i \neq 1$), and zero integration with perpetual futures risk management.

### 3.2 How `GaussPerp` Unifies Perps + Dynamic `pm-AMM` (4 Core Pillars)

#### Pillar 1 — Liquidation-Free Event Perps & Perpetual Risk-Hedge Terminal (`apps/web` + `packages/core`)
- **Live Perp Risk Engine:** Streams live mark price, index price, open interest, and annualized funding rate from **Hyperliquid + Binance Futures** cross-checked against **on-chain Solana Devnet Pyth `PriceUpdateV2` accounts** (`SOL/USD`, `BTC/USD`, `ETH/USD`).
- **Perp Liquidation & Catalyst Hedge Calculator:**
  - Trader inputs an active or planned perp position: Asset (`SOL`/`BTC`/`ETH`), Side (`LONG`/`SHORT`), Notional (`$1,000–$100,000`), Leverage (`2×–50×`), Entry Price, Maintenance Margin (`0.5%–2.5%`).
  - Engine computes:
    - Exact liquidation price $P_{\text{liq}}$
    - Risk-neutral Gaussian score probability of touching/settling beyond strike $K$ before expiry $T$:
      $$d_2 = \frac{\ln(S_0 / K) + \left(r_{\text{fund}} - \frac{1}{2}\sigma^2\right)\tau}{\sigma\sqrt{\tau}}, \qquad P_{\text{fair}} = \Phi(d_2)$$
    - Live on-chain accrued `pm-AMM` probability:
      $$P_{\text{amm}}(t) = \Phi\!\left(\frac{y(t) - x(t)}{L_{\text{eff}}(t)}\right), \qquad L_{\text{eff}}(t) = L_0\sqrt{\max(T - t,\, 1)}$$
    - **Effective Liquidation-Free Leverage:** $M_{\text{eff}} = \frac{1}{P_{\text{amm}}}$ (e.g. buying YES at $P = 0.125$ delivers **`8.0×` convex upside with ZERO liquidation price and ZERO funding fee!**)
    - **Skew / Mispricing Edge:** $\Delta P = (P_{\text{fair}} - P_{\text{amm}}) \times 10{,}000\text{ bps}$
    - **Optimal Hedge Notional:** Exact mUSDC input required so winning outcome payout (`1 mUSDC/token`) offsets exact liquidation loss or funding drawdown, accounting for the `2%` (`200 bps`) `pm-AMM` USDC-leg fee!
  - **1-Click Real On-Chain Hedge Execution:** Calls `quoteSwap(market, direction, amountInMicro)` → `minOutput(quote, 100)` → atomic Solana Devnet TX combining `[ComputeBudget + pm-AMM swap + SPL Memo("GAUSSPERP_HEDGE|asset|lev|liq|edgeBps")]`.

#### Pillar 2 — Multi-Outcome Perp Range Ladders + Autonomous Coherence Arbitrage Keeper (`packages/bots/coherence-keeper.cjs`)
- Uses `client.flows.createGroup()` to deploy live **4-Bucket Perp Price Range Ladders** on Devnet (e.g. `SOL-PERP 24h Close`: Bucket 0 `< $68`, Bucket 1 `$68–$72`, Bucket 2 `$72–$76`, Bucket 3 `> $76`).
- **Solves PREDICT §7 Open Problem ("Multi-outcome drift"):** Because each leg is an independent binary `pm-AMM` pool, trader flow causes $\sum_{i=1}^n P_i \neq 1$.
- Our **Coherence Arb Engine**:
  - Computes real-time probability sum $S_P = \sum_{i=1}^n P_i(t)$ and exact drift $|S_P - 1|$.
  - When $S_P > 1 + \delta$ (overpriced YES basket → buy NO across legs / sell YES) or $S_P < 1 - \delta$ (underpriced YES basket → buy YES across legs to assemble synthetic `$1.00` guaranteed payout for $< \$1.00$):
    - Solves optimal trade sizes $\Delta u_i$ across all $n$ legs via Newton-Raphson against accrued `pm-AMM` reserves (net of `2%` swap fee).
    - Executes real on-chain `swap` instructions on `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` + logs live coherence restoration (`sumP_before → sumP_after`, expected risk-free edge, Solscan TX signatures) both in CLI keeper AND via 1-click **"Rebalance Ladder"** button in the UI!

#### Pillar 3 — On-Chain Pyth `PriceUpdateV2` Auto-Resolver with Atomic SPL Memo Proofs (`packages/bots/oracle-resolver.cjs`)
- **Solves PREDICT §5/§7 Open Problem ("Centralized resolution — no oracle yet"):**
- Market metadata encodes a deterministic machine-readable settlement spec in its `name` (<= 64 bytes) + registry JSON:
  - Example: `SOL > $74.00 @ 2026-12-03 12:00 UTC [PYTH:SOL]`
  - Example: `SOL 4-Range <68|68-72|72-76|>76 [PYTH:SOL]`
- **Direct On-Chain Pyth Devnet Binary Reader (`packages/core/src/pyth-devnet.ts`):**
  - Fetches raw 134-byte `PriceUpdateV2` account directly from Solana Devnet RPC (`getAccountInfo` on `7UVimffx...` / `4cSM2e6r...` / `42amVS4K...`), validates owner == `rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ`, unpacks `feed_id`, `price (i64)`, `conf (u64)`, `expo (i32)`, `publish_time (i64)` and slot context.
  - Enforces strict safety guards before resolving:
    1. `now >= market.endTs`
    2. `conf / |price| <= 0.015` (reject wide/unreliable oracle spread)
    3. `abs(publish_time - endTs)` freshness check (warn/guard stale feeds)
- **Atomic Verifiable Resolution Transaction:**
  - Composes a single Solana transaction containing:
    1. `SPL Memo`: `GAUSSPERP_PYTH_RESOLVE|v1|market=<PDA>|feed=<PYTH_ACCOUNT>|slot=<SLOT>|price=<PRICE>|conf=<CONF>|pubTs=<TS>|strike=<K>|outcome=<YES|NO>`
    2. `client.ix.resolveMarket({ signer, market, side })` (or `resolveGroup` + permissionless `resolveGroupLeg` cascade for multi-outcome ladders!)
  - Any judge or user can inspect the resolution TX on Solscan Devnet and independently cross-verify the exact Pyth Devnet slot & price against the settled side!

#### Pillar 4 — Dynamic `pm-AMM` LVR Quant Lab, LP Yield Vaults & Crowd/Duel Primitives (`apps/web`)
- **Why `pm-AMM` Interactive Proof (Directly Targets Spark Criteria #2 & Phoenix Quants):**
  - Renders live curves directly from on-chain Devnet market state (`reserveYes`, `reserveNo`, `lZero`, `endTs`, `lastAccrualTs`):
    - Static & Dynamic `pm-AMM` invariant: $(y - x)\Phi\!\left(\frac{y - x}{L_{\text{eff}}(t)}\right) + L_{\text{eff}}(t)\phi\!\left(\frac{y - x}{L_{\text{eff}}(t)}\right) - y = 0$
    - Pool value $V(P, t) = L_{\text{eff}}(t)\,\phi(\Phi^{-1}(P))$ vs CPMM ($2\sqrt{kP}$) and LMSR
    - **Uniform LVR % / day** across $P \in [0.05, 0.95]$ vs CPMM's extreme LVR explosion at the wings and near expiry ($t \to T$)
    - Continuous `dC_t` withdrawn liquidity schedule showing expected terminal LP wealth = $50\%$ of initial deposit (instead of $0\%$ under static CPMM!)
- **Full `@pm-amm/sdk` Primitive Showcase (All 6 Primitives Working End-to-End on Devnet):**
  1. Binary Perp-Catalyst Markets (`createMarket`, `swap`, `redeemPair`, `claimWinnings`)
  2. Multi-Outcome Perp Range Ladders (`flows.createGroup`, `resolveGroup`, `resolveGroupLeg`)
  3. LP Provision & Continuous `dC_t` Residual Harvesting (`depositLiquidity`, `accrue`, `claimLpResiduals`, `withdrawLiquidity`)
  4. Crowd-Bootstrapped **Commitment Vaults** (`createVault` → `vaultCommit` → `launchVaultMarket` → `claimCommitter`) — lets traders crowd-fund liquidity for custom perp strike catalysts before launch!
  5. **1v1 Perp Directional Duel (`Bet Vault v2`)** (`createBetVault` → `betCommit` → `launchBetVault` → live side-pool AMM trading!) — challenge any trader on SOL/BTC direction with winner-take-pot + live tradeable AMM tail!
  6. **Live On-Chain Traction Telemetry Panel:** Real-time Devnet audit board pulling every market PDA, swap count, volume (mUSDC), protocol/creator fees, unique burner + wallet traders, and clickable Solscan Devnet TX links!

---

## 4. Exact SDK Gotchas & Engineering Guardrails (Verified from `hackathon.md` & `llms.txt`)

Every builder script and UI hook MUST enforce these 7 verified `@pm-amm/sdk` invariants:

1. **Node CJS vs Browser Bundler:** `@anchor-lang/core` is CommonJS. All Node bots/scripts in `packages/bots/` MUST be `.cjs` using `require("@pm-amm/sdk")`. The Vite web app in `apps/web/` MUST load `src/polyfills.ts` (`globalThis.Buffer = Buffer`) FIRST, then dynamically `import("./App")` in `src/main.tsx` (prevents hoisted ESM `Buffer is not defined` crashes).
2. **Single Copy of `@solana/web3.js`:** Enforce strict peer dependency alignment (`@solana/web3.js@^1.98`, `@anchor-lang/core@^1.0`, `@solana/spl-token@^0.4`) via pnpm workspace overrides so `PublicKey instanceof` never breaks.
3. **Accrued-Reserve Quoting ONLY (Never Raw Reserves!):** Stored `reserveYes`/`reserveNo` date from `lastAccrualTs`. Every quote MUST rescale to `now` via `quoteSwap(market, direction, amountInRaw)` from `pm-amm-helpers.ts` (includes 2% USDC-leg fee and all 6 directions; `estimateSwapOutput` is fee-unaware and buys-only and causes `SlippageExceeded 6007`!).
4. **Human vs Micro Units:**
   - `client.send.createMarket`, `depositLiquidity`, `vaultCommit`, `createVault` take **human USDC** (`50` = 50 mUSDC).
   - `client.send.swap` and `client.send.redeemPair` take **raw 6-dp micro-units** (`5_000_000` = 5 mUSDC).
   - All `client.ix.*` builders take **raw micro-units** (`BN | number | bigint`) and do NOT auto-prepend Compute Budget or ATAs!
5. **Dual ATA Requirement on `ix.swap`:** Whenever composing custom atomic transactions with `client.ix.swap` + `SPL Memo`, ALWAYS prepend `ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 })` AND `createAssociatedTokenAccountIdempotentInstruction` for **BOTH** YES and NO mints (otherwise `AccountNotInitialized 3012`).
6. **RPC Rate-Limit Hygiene:** Batch market reads with `fetchMarkets(client, pdas)` and `getMultipleParsedAccounts`; poll `>= 15s` and pause on `document.hidden`; wire primary RPC to **OrbitFlare free 7-day Developer RPC** (with graceful fallback to `https://api.devnet.solana.com`).
7. **Market Filtering & Limits:** Always call `client.fetchAllMarkets(443)` (or track curated `GaussPerp` market PDAs in `markets.json` + on-chain prefix `[GP]`!). Enforce `durationSecs >= 300`, `commitDurationSecs >= 60`, `minCommit >= 1 USDC`, `initialPriceBps` in `100..9900`, `name <= 64 bytes`.
8. **Zero Secrets Committed:** Store devnet builder keypair strictly in `C:\Users\DELL\.gemini\antigravity\scratch\survival-30d\.private\solana_devnet_builder.json` (outside the git repo / strictly gitignored). Never touch or print mainnet keys.

---

## 5. Exact Repository Blueprint (`survival-30d/hackathons/solana-perps-pm/`)

```text
solana-perps-pm/
├── SPEC.md                              # This architecture blueprint
├── README.md                            # Judge-ready overview, math proof, live TX table, quickstart
├── LICENSE                              # MIT
├── package.json                         # pnpm workspace root (build, test, dev, verify-e2e)
├── pnpm-workspace.yaml
├── packages/
│   ├── core/                            # Pure TS quant + oracle + pm-AMM math (zero DOM deps)
│   │   ├── package.json
│   │   ├── src/
│   │   │   ├── constants.ts             # Verified Devnet IDs (pm-AMM, mUSDC, Pyth accounts, Memo)
│   │   │   ├── gaussian-math.ts         # phi, Phi, Phi^-1, static/dynamic pm-AMM invariant, LVR vs CPMM/LMSR
│   │   │   ├── pm-amm-helpers.ts        # Exact accrued-reserve quoteSwap (6 dirs), minOutput, marketState
│   │   │   ├── perp-hedge.ts            # Liq price, Black-Scholes/Gaussian fair prob, convexity, optimal hedge
│   │   │   ├── coherence-solver.ts      # Multi-outcome sum(P_i)=1 drift detector & Newton-Raphson arb sizer
│   │   │   ├── pyth-devnet.ts           # Zero-API-key Solana Devnet Pyth PriceUpdateV2 binary decoder
│   │   │   ├── perp-feeds.ts            # Live Hyperliquid + Binance Futures mark/funding/OI client
│   │   │   └── index.ts
│   │   └── tests/
│   │       ├── gaussian-math.test.ts    # 1,000-run fuzz invariant + LVR uniformity vs CPMM proof
│   │       ├── perp-hedge.test.ts       # Liquidation math, convexity leverage, fee-aware hedge sizing
│   │       ├── coherence-solver.test.ts # Multi-outcome drift & risk-free arb convergence tests
│   │       └── pyth-devnet.test.ts      # Binary PriceUpdateV2 parser + confidence/freshness guard tests
│   └── bots/                            # Node CJS Solana Devnet scripts (zero-mock live execution)
│       ├── package.json
│       ├── config/markets.json          # Deployed Devnet market/group/vault PDAs + metadata
│       ├── seed-markets.cjs             # Funds builder wallet via faucet & deploys full market suite
│       ├── oracle-resolver.cjs          # Pyth Devnet reader + atomic [Memo Proof + resolveMarket/Group]
│       ├── coherence-keeper.cjs         # Live multi-outcome group drift monitor & on-chain arb executor
│       ├── traction-stats.cjs           # Queries on-chain signatures/volume/fees on GaussPerp markets
│       └── verify-e2e.cjs               # Full 300s create->swap->LP->dC_t->Pyth resolve->claim E2E proof
└── apps/
    └── web/                             # React 19 + Vite 6 + Tailwind v4 institutional terminal
        ├── package.json
        ├── vite.config.ts               # Base path for GH Pages + clean Buffer polyfill support
        ├── src/
        │   ├── polyfills.ts             # globalThis.Buffer loaded FIRST
        │   ├── main.tsx                 # Imports polyfills then dynamic import("./App")
        │   ├── lib/
        │   │   ├── burner.ts            # Official auto-funded Devnet burner wallet (1,000 mUSDC + 0.02 SOL)
        │   │   ├── useBurnerWallet.ts   # React hook w/ OrbitFlare RPC + faucet refill + Phantom toggle
        │   │   └── solanaClient.ts      # Batched fetchMarkets + atomic Memo+Swap tx builder
        │   ├── components/
        │   │   ├── WalletBar.tsx        # 1-click burner balance, faucet drip, cluster/RPC indicator
        │   │   ├── PerpTicker.tsx       # Live Pyth Devnet + Hyperliquid + Binance mark/funding strip
        │   │   ├── PerpHedgeTerminal.tsx# Position inputs -> liq/edge/convexity -> 1-click Devnet swap
        │   │   ├── RangeLadderPanel.tsx # 4-bucket SOL-PERP group + sum(P_i) gauge + 1-click Arb button
        │   │   ├── LvrQuantLab.tsx      # Interactive Dynamic pm-AMM vs CPMM/LMSR SVG charts + LP actions
        │   │   ├── VaultsAndDuels.tsx   # Crowd Commitment Vaults + 1v1 Perp Duel Bet Vaults
        │   │   └── OracleTractionTab.tsx# Live Pyth PriceUpdateV2 inspector + Solscan TX audit log
        │   └── App.tsx
        └── tests/smoke.test.ts          # Build & bundle verification
```

---

## 6. Verification & Zero-Mock Acceptance Criteria

Before submission (`2026-12-08 21:00 UTC`), ALL 6 gates must pass 100%:
1. **Unit & Fuzz Math Suite (`packages/core`):** `>= 30` deterministic + randomized tests PASS (Gaussian invariant conservation `< 1e-7`, 6-direction `quoteSwap` parity against `simulateTransaction < 0.01%`, LVR uniformity, Pyth binary parser, coherence arb convergence).
2. **Real Solana Devnet Full-Lifecycle E2E (`verify-e2e.cjs`):** Fresh 300s market created → `usdcToYes` & `usdcToNo` swaps → `depositLiquidity` → `accrue` + `claimLpResiduals` → live **Pyth Devnet `PriceUpdateV2` + `SPL Memo` atomic resolution** → `claimWinnings` 1:1 mUSDC payout → every Solscan Devnet TX signature recorded in `README.md`.
3. **Live Multi-Outcome Coherence Proof:** 4-bucket SOL-PERP group seeded → intentionally perturbed via real swap → `coherence-keeper.cjs` restores $\sum P_i \to 1.00$ on-chain with real Solscan TX hashes.
4. **Live Web App Smoke & Zero-Friction Judge UX:** Deployed live on GitHub Pages (`HTTP 200`, `0` console errors, `0` RPC 429 errors via OrbitFlare), fresh incognito browser auto-creates burner wallet, auto-funds `1,000 mUSDC + 0.02 SOL`, and completes a real Devnet swap in `< 15s` with clickable Solscan TX receipt!
5. **Real On-Chain Traction on `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`:** Multiple live markets, multi-outcome group, commitment vault, bet vault, and real multi-wallet trades/volume/fees visibly tracked in the live Traction tab & `README.md`.
6. **Broadcast-Grade Demo Videos (Self-Review Gates 1–5):**
   - Pitch Video (`<= 3:00`, target `2:30`, 1080p `-14.0 LUFS`, bright frame 0)
   - Technical Video (`<= 5:00`, target `4:00`, 1080p `-14.0 LUFS`, real code + Solscan TX walkthrough)

---

## 7. Day-by-Day Execution Sprint (`2026-12-01` → `2026-12-08`)

- **Day 0 (Tonight `Dec 1 13:30 UTC` / `20:30 VN` — Launch Hour):**
  1. Register on `hackathons.solana.com/hackathons/perps-and-prediction-markets` (connect wallet / Google).
  2. Sign up on `orbitflare.com` & open ticket in `discord.gg/orbitflare` for free 7-day Developer RPC.
  3. Initialize `solana-perps-pm/` workspace, build & test `packages/core` (`>= 30` unit/fuzz tests PASS).
- **Day 1 (`Dec 2`):**
  1. Build `packages/bots` (`seed-markets.cjs`, `oracle-resolver.cjs`, `coherence-keeper.cjs`, `verify-e2e.cjs`).
  2. Generate gitignored devnet builder keypair, claim free Devnet `1,000 mUSDC + 0.2 SOL` via faucet, run full E2E verification + deploy live `GaussPerp` markets, 4-bucket SOL ladder, Commitment Vault, and 1v1 Duel Bet Vault on Solana Devnet.
- **Day 2–3 (`Dec 3–4`):**
  1. Build `apps/web` institutional terminal with 1-click auto-funded burner wallet (`useBurnerWallet`), live Pyth + Hyperliquid/Binance feeds, Perp Hedge Terminal, Range Ladder + 1-click Coherence Arb, LVR Quant Lab, Vaults/Duels, and Live On-Chain Traction Proof.
  2. Deploy live to GitHub Pages (`https://ngominhtam1998.github.io/gaussperp/`), run full Playwright/Chrome DevTools visual + live Devnet swap QA.
- **Day 4–5 (`Dec 5–6`):**
  1. Publish public repo `github.com/ngominhtam1998/gaussperp`, share interactive 1-click burner demo on X (`@Predict_PM_AMM`, `@JustSparkIdeas`, `@solana`, `@orbitflare`) + Spark Telegram (`t.me/sparkdotfun/4496`) to gather real community user trades & feedback (= Spark Traction points!).
  2. Run live Pyth resolution cycles on short-dated 24h markets so judges see completed end-to-end settled markets + active live markets simultaneously.
- **Day 6 (`Dec 7`):**
  1. Record & Gate-3 verify Pitch Video (`2:30`) + Technical Walkthrough Video (`4:00`), update `README.md` with live traction numbers & verified Solscan TX links.
  2. Submit early on `hackathons.solana.com` (`Main Track` + `Best use of the pm-AMM by PREDICT`) well ahead of **`2026-12-08 21:00 UTC`**!
