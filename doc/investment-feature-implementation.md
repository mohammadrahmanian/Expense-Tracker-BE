# Investment Tracking — Implementation

> What was actually built. For the pre-implementation plan, see
> `investment-feature-plan.md`. Migrations: `20260712084857_add_investments`
> and `20260712193620_add_yahoo_provider`.

## Summary

A self-contained investment domain, separate from expenses. Users record buy/
sell trades against a global, curated asset catalog; holdings and gain/loss are
derived via a FIFO engine; a cron job caches live prices so the dashboard shows
current value and unrealized P/L. Home currency is EUR (USD + EUR snapshotted at
trade time). Follows the existing route → controller → service layering, JWT-
cookie auth, `errorSchema`, and Sentry error handling.

## Data model — `prisma/schema.prisma`

Enums: `AssetClass { CRYPTO ETF COMMODITY }`, `InvestmentSide { BUY SELL }`,
`PriceSource { MANUAL PROVIDER }`,
`PriceProvider { COINGECKO TWELVE_DATA METALS YAHOO }`.

- **`Asset`** (global, shared, seeded — not per-user): `symbol`, `name`,
  `assetClass`, `nativeCurrency`, `provider`, `providerRef`, `isActive`, cached
  `latestPriceNative/Usd/Eur Decimal(24,8)`, `latestPriceAt`.
  `@@unique([provider, providerRef])`, `@@index([assetClass])`.
- **`InvestmentTransaction`** (per-user lot): `userId`, `assetId`, `side`,
  `date`, `quantity Decimal(36,18)`, `unitPriceNative/Usd/Eur Decimal(24,8)`,
  `nativeCurrency`, `fxRateToEur Decimal(24,8)`, `fees Decimal(18,2) @default(0)`,
  `priceSource`, `notes`, `idempotencyKey`. Indexes: `[userId]`, `[assetId]`,
  `[userId, assetId, date]`; `@@unique([userId, idempotencyKey])`.
- `User` gained `investmentTransactions InvestmentTransaction[]`.

Precision is intentionally larger than the app's `Decimal(10,2)` money columns so
fractional crypto/shares and precise prices are preserved.

## Files

**Created**

| File | Purpose |
| --- | --- |
| `src/services/holdings.ts` | Pure FIFO engine: `computeAssetPosition`, `runningQuantityNeverNegative` |
| `src/services/holdings.test.ts` | 13 unit tests for the FIFO engine |
| `src/services/prices/util.ts` | `fetchJson` (timeout), date helpers |
| `src/services/prices/types.ts` | `AssetRef`, `NativePrice`, `PriceQuote`, `PriceProviderClient` |
| `src/services/prices/config.ts` | Memoized provider-key config |
| `src/services/prices/fx.ts` | Frankfurter FX (`getFxRate`, `toUsdEur`) |
| `src/services/prices/coingecko.ts` | Crypto provider (USD+EUR direct) |
| `src/services/prices/stocks.ts` | US-listed ETF provider (Twelve Data) |
| `src/services/prices/yahoo.ts` | EU-listed ETF provider (Yahoo Finance, unofficial, no key) |
| `src/services/prices/metals.ts` | Commodity provider (metals.dev) |
| `src/services/prices/index.ts` | Registry + `getQuote` + `refreshAssetPrices` |
| `src/services/assets.ts` | Catalog listing, asset↔ref/DTO mapping, hybrid quote |
| `src/services/investments.ts` | CRUD, price-snapshot resolution, sell validation, `getInvestmentDashboard` |
| `src/controllers/assets.ts` | `getAssets`, `getAssetQuoteHandler` |
| `src/controllers/investments.ts` | List/get/create/edit/delete handlers |
| `src/routes/assets.ts` | `/assets`, `/assets/:id/quote` |
| `src/routes/investments.ts` | `/investments` CRUD |
| `src/schemas/asset.ts` | `assetSchema`, `assetQuoteSchema` |
| `src/schemas/investment.ts` | `investmentSchema` |
| `src/jobs/investment-prices.ts` | Cron body: `refreshInvestmentPrices` |
| `prisma/seed-assets.ts` | Idempotent global asset seed (8 starter assets) |
| `prisma/migrations/20260712084857_add_investments/` | Migration |

**Modified**: `prisma/schema.prisma`, `app.ts` (register 3 schemas, 2 route
modules, 1 cron job + production start), `.env.example`, `package.json`
(`db:seed:assets` script), `src/controllers/dashboard.ts` +
`src/routes/dashboard.ts` (`GET /dashboard/investments`).

## API

All under `/api`, all auth-guarded.

- `GET /assets?assetClass=&query=` → `{ items, count }`.
- `GET /assets/:id/quote?date=YYYY-MM-DD` → `{ assetId, date, available,
  unitPriceNative, nativeCurrency, unitPriceUsd, unitPriceEur, fxRateToEur,
  source }`. `available:false` ⇒ provider couldn't price it, enter manually.
- `GET /investments` (paginated; filters `assetId`, `assetClass`, `side`,
  `fromDate`, `toDate`) → `{ items, total, count }`.
- `GET /investments/:id`.
- `POST /investments` (required `assetId`, `side`, `date`, `quantity`). If
  `unitPriceEur` is present ⇒ `priceSource=MANUAL` and the missing snapshot
  fields are converted with the FX rate of the trade date (400 if no rate is
  available); otherwise the server fetches (`PROVIDER`). Prices must be positive,
  and dates cannot be in the future. SELL
  rejected (400) if it would make holdings negative at any point in time.
- `PUT /investments/:id` — edits `date`/`quantity`/`fees`/`notes`/price fields;
  re-validates the FIFO timeline; price edits flip `priceSource=MANUAL` and
  must include `unitPriceEur`; the other price fields are converted again if they
  are not sent. Moving a `PROVIDER` trade to another day fetches the price again
  (400 if the provider has none and no `unitPriceEur` is sent).
- `DELETE /investments/:id` — 404 on ownership mismatch, 400 if deleting a buy
  would leave a later sell unfunded, else 204.
- Create, edit and delete lock the user row, so parallel requests cannot make
  the holdings negative.
- `GET /dashboard/investments` → `{ summary, holdings[], byClass[] }`, all EUR:
  `summary` = total invested, `pricedCostBasisEur` (cost of the holdings that
  have a price; the gain % is based on it), current value, unrealized gain (abs + %), realized
  gain, `valuationComplete`; `holdings` per asset; `byClass` per asset class.

## Cron

Job `"investment prices"` in `app.ts`, cadence `INVESTMENT_PRICE_CRON` (default
hourly `0 * * * *`), started only when `NODE_ENV=production` (alongside the
existing recurring-transactions job). Loads active assets, groups by provider,
fetches current prices + FX, writes cached `latestPrice*`. Per-asset/per-provider
failures go to Sentry and are skipped.

## Environment (`.env.example`)

- `COINGECKO_API_KEY` — optional; enables historical crypto prices + higher rate
  limits. Current crypto prices work without it.
- `TWELVE_DATA_API_KEY` — US-listed ETFs. EU-listed ETFs use Yahoo (no key).
- `METALS_API_KEY` — commodities/gold.
- `INVESTMENT_PRICE_CRON` — cron cadence.

A missing key degrades that asset class to **manual price entry** — the app still
runs and the cron skips those assets.

## Deviations from the plan

- **`getInvestmentDashboard` lives in `services/investments.ts`**, not the
  holdings service — `holdings.ts` was kept purely computational (no Prisma) so
  it stays trivially unit-testable.
- **Added `src/services/prices/util.ts`** (HTTP + date helpers) and
  **`assetQuoteSchema`** — not enumerated in the plan.
- **CoinGecko historical prices require a key.** Discovered during testing: the
  public `/coins/{id}/history` endpoint now returns 401 without a key. Handled by
  making `getQuote` return `null` on any provider error (→ manual entry) and
  adding the optional `COINGECKO_API_KEY` demo-key header. Current prices remain
  keyless.
- **MCP tools were not implemented** (explicitly optional in the plan). The
  services are shaped for it if added later.

## Verification (all passed)

- **Unit tests:** 75/75 pass (13 new FIFO tests + existing suite). New files
  typecheck clean (the repo builds via tsup/tsx, not `tsc`).
- **Build:** `npm run build` (tsup) succeeds.
- **Seed:** `npm run db:seed:assets` → 8 assets.
- **End-to-end (live server):** registered a user; `GET /assets/:id/quote`
  returned a live BTC price; recorded 2 buys + 1 FIFO sell; realized gain
  computed correctly (€20,000, matched oldest lot); an over-sell was rejected
  with 400; ran the cron refresh ("3 updated, 0 failed of 8 assets" — crypto
  priced, keyless ETF/commodity skipped); dashboard then showed current value,
  unrealized gain (+1.98%), and `valuationComplete:true`.
- **Bug fixed during verification:** the per-class breakdown reported a spurious
  `-costBasis` unrealized figure for unpriced holdings; now `0`, consistent with
  the summary.

## Deployment

The staging and production workflows run `npx prisma migrate deploy` and then
`npm run db:seed:assets` on each deployment. The seed updates existing assets and
does not change `isActive`. Optionally set `TWELVE_DATA_API_KEY` /
`METALS_API_KEY` for live US ETF and commodity prices.

## Deferred (future work)

Materialized `Holding` + `AssetPriceHistory` tables; Redis / in-memory price
caching; provider-backed asset search / free-form entry; MCP tools. The provider
abstraction and derived-on-read holdings leave clean seams for each.
