# Investment Tracking — Original Plan

> This is the plan as approved before implementation. For what was actually
> built (and where it diverged), see `investment-feature-implementation.md`.

## Context

The expense tracker currently models money movement as a single `Transaction`
table (INCOME/EXPENSE) with per-user categories, `Decimal(10,2)` amounts, and no
currency or external-price concepts. We want to add **investments** as a
parallel, self-contained domain: a user records buying/selling an asset (crypto,
ETF, commodity/gold), and the dashboard shows what they hold, what it's worth
now, and their gain/loss.

Decisions made during the interview (all locked in):

- **Separate silo.** Investments do not touch the expense dashboard's
  balance/savings. A buy is not an expense outflow.
- **Buys _and_ sells from day one**, with **FIFO** cost basis for realized gains.
- **Hybrid pricing:** the server fetches a suggested price from an external
  provider, but the user can override it. Prices are snapshotted at trade time.
- **Home currency = EUR.** We also snapshot the USD price at trade time.
  Dashboard totals roll up to EUR.
- **Curated, seeded asset catalog.** Users pick from a predefined `Asset` list;
  each asset carries the provider ID needed to fetch prices. Assets are **global
  reference data**, not per-user.
- **All three asset classes at launch** (crypto + ETF + commodity/gold) plus an
  FX source, and **live valuation with unrealized gain in v1** (a cron job
  snapshots current prices; the dashboard shows current value + unrealized P/L).

The bulk of the effort and risk is the external-provider layer (three classes +
FX, each with its own API, keys, and rate limits) and the FIFO engine.
Everything else mirrors existing patterns closely.

## Design overview: three concepts, not one row

1. **`Asset`** — global reference data (one `BTC` row shared by all users).
   Symbol, name, class, native currency, provider + provider ref, and cached
   latest price. Seeded, not user-created.
2. **`InvestmentTransaction`** — a per-user buy/sell lot: asset, side, date,
   quantity, snapshotted unit prices (native/USD/EUR), fees, FX rate used, price
   source.
3. **Holdings / positions** — **derived, never stored.** Computed on read by
   running the FIFO engine over a user's transactions per asset. (A materialized
   holdings table is a documented future optimization, not v1.)

## Data model (Prisma)

New enums: `AssetClass { CRYPTO ETF COMMODITY }`, `InvestmentSide { BUY SELL }`,
`PriceSource { MANUAL PROVIDER }`, `PriceProvider { COINGECKO TWELVE_DATA METALS }`.

New models (precision matters — do **not** reuse `Decimal(10,2)` for
quantity/price):

- **`Asset`**: `symbol`, `name`, `assetClass`, `nativeCurrency`, `provider`,
  `providerRef`, `isActive`, cached `latestPriceNative/Usd/Eur` `Decimal(24,8)` +
  `latestPriceAt`. `@@unique([provider, providerRef])`.
- **`InvestmentTransaction`**: `userId`, `assetId`, `side`, `date`,
  `quantity Decimal(36,18)`, `unitPriceNative/Usd/Eur Decimal(24,8)`,
  `nativeCurrency`, `fxRateToEur`, `fees Decimal(18,2)`, `priceSource`, `notes`,
  `idempotencyKey`. Indexed on `[userId, assetId, date]` for the FIFO walk.

Migration via `npx prisma migrate dev`. Production applies migrations
out-of-band; the deploy runbook must run `npx prisma migrate deploy` **and** the
asset seed.

## Price provider layer

New `src/services/prices/`. Use global `fetch` (no new dependency) with a
timeout wrapper. Config modeled on the memoized, validated `getOAuthConfig()`.

- **`coingecko.ts`** — crypto, free, no key. Returns USD + EUR directly.
- **`stocks.ts`** — ETFs via Twelve Data (`TWELVE_DATA_API_KEY`).
- **`metals.ts`** — commodities/gold via a metals API (`METALS_API_KEY`).
- **`fx.ts`** — FX via Frankfurter (ECB, free, no key).
- **`index.ts`** — provider registry + `getQuote` (create flow + quote endpoint)
  and batch refresh (cron).

A provider failure logs + `captureException` + is skipped, never crashing the
caller.

## FIFO / holdings engine — `src/services/holdings.ts`

A **pure, unit-testable** function. FIFO queue of buy lots consumed oldest-first
on sells. Outputs per asset: quantity held, cost basis (EUR), realized gain, and
— with `asset.latestPriceEur` — current value, unrealized gain (abs + %). Math
in `Prisma.Decimal`. Reused by the create flow (sell validation) and dashboard.

## API surface

Schemas registered via `fastify.addSchema`; every route guarded by
`fastify.auth([fastify.verifyToken])`, prefixed `/api`; reuse `errorSchema` and
the `{ items, total, count }` list envelope.

- `GET /assets` — curated catalog (filter by class).
- `GET /assets/:id/quote?date=` — hybrid fetch; the FE prefills, user overrides.
- `GET /investments` (paginated, filters), `GET /investments/:id`,
  `POST /investments` (manual vs auto-fetched price; SELL rejected if it exceeds
  holdings), `PUT`/`DELETE` (404 on ownership mismatch; recompute FIFO timeline
  and reject if any point goes negative).

## Cron price refresh — `src/jobs/investment-prices.ts` + `app.ts`

New `fastify-cron` job, production-only, suggested hourly. Load active assets,
group by provider, fetch current prices + FX, write cached `latestPrice*`.
Per-asset try/catch + `captureException` + continue. Batch calls.

## Dashboard — `GET /dashboard/investments`

Separate from `getDashboardStats` to preserve the silo. Returns, in EUR: total
invested (cost basis), current value, unrealized gain (abs + %), realized gain,
breakdowns by asset and by class, plus a holdings list.

## Config / env

Add `TWELVE_DATA_API_KEY`, `METALS_API_KEY` (Frankfurter + CoinGecko need none),
optional cron cadence. A missing key degrades that class to manual entry rather
than crashing.

## Files to create / modify

**Create:** schemas `investment.ts`/`asset.ts`; routes/controllers/services for
assets + investments; `services/holdings.ts`; `services/prices/*`;
`jobs/investment-prices.ts`; asset seed script; tests.

**Modify:** `prisma/schema.prisma`; `app.ts` (schemas, routes, cron);
`.env.example`; `package.json` (seed script); dashboard route + controller.

**Optional follow-on (not v1):** MCP tools `list_investments` / `log_investment`
/ `get_investment_dashboard`, reusing the new services.

## Scalability / future hooks (deferred)

Global asset price cache (scales with #assets, not #users); holdings computed on
read now, materialize `Holding` + `AssetPriceHistory` later; EUR price
precomputed on `Asset` keeps FX off the read path; provider abstraction allows
swapping/adding providers; caching (Redis/in-memory TTL) when volume warrants.

## Verification

1. Unit tests (FIFO engine priority): buys/partial sell/liquidation/over-sell/
   realized+unrealized/negative-holdings guard; provider parsing with mocked
   fetch.
2. Migration applies cleanly; run the asset seed.
3. End-to-end: seed assets; list; quote; create a buy then a sell; assert
   over-sell rejection; dashboard returns coherent numbers.
4. Cron: invoke the job with mocked providers; assert prices populate and a
   provider failure is swallowed.
