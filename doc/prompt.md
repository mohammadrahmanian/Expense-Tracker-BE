# Design brief: Investment section — CRUD pages

You are a product designer exploring UI concepts for the **investment section** of
Expensio, a personal expense-tracker web app. The backend for this feature is
**already built and frozen** — your designs must be implementable against the API
described below, exactly as it exists. Within those constraints, explore freely:
layout, flows, hierarchy, component choices, and visual direction are yours.

## Product context

- Users already track income/expenses in Expensio. Investments are a **separate
  section** — they never mix with expense balances or budgets.
- A user records **trades** (buying or selling an asset) against a **fixed,
  curated asset catalog** (crypto, ETFs, commodities). The app derives what they
  hold and their gain/loss — users never enter "current holdings" directly.
- **Home currency is EUR.** Every total, gain, and valuation is in EUR. Each
  trade also stores the asset's native-currency and USD price at trade time.
- Audience: individual European retail investors, casual (a few trades a month,
  not day traders). Web app, should work well on mobile widths.

## What to design

1. **Investments list page** — the trade history (table/list, filters, pagination).
2. **Record a trade** — the create flow (page, modal, or drawer — your call),
   including the asset picker and the price-prefill behavior described below.
3. **Edit a trade** and **delete a trade** flows, including their error states.
4. *(Optional but encouraged)* **Portfolio overview** — a dashboard section fed
   by the summary endpoint (current value, unrealized/realized gain, holdings
   list, per-class breakdown).

## The backend API (ground truth — do not invent beyond this)

All endpoints are under `/api`, authenticated via session cookie (assume the
user is logged in; you don't design auth). Errors come as
`{ error, message, statusCode }` — the `message` strings below are what the
server actually says and can be shown to users.

### Asset catalog

`GET /assets?assetClass=&query=` → `{ count, items[] }`

- The catalog is **curated and read-only**: users cannot add custom assets or
  free-form tickers. Currently 8 assets, sorted by class then symbol:
  - CRYPTO: BTC (Bitcoin), ETH (Ethereum), SOL (Solana)
  - ETF: IWDA (iShares Core MSCI World), VWCE (Vanguard FTSE All-World), SPY (SPDR S&P 500)
  - COMMODITY: XAU (Gold, troy ounce), XAG (Silver, troy ounce)
- Filterable by `assetClass` (`CRYPTO | ETF | COMMODITY`) and a text `query`
  (matches symbol/name).
- Each asset: `id`, `symbol`, `name`, `assetClass`, `nativeCurrency` (e.g. gold
  and SPY are quoted in USD, VWCE/IWDA in EUR), plus cached
  `latestPriceNative/Usd/Eur` and `latestPriceAt` — **all nullable** (an asset
  may have no cached price yet).

### Price quote (prefill for the trade form)

`GET /assets/:id/quote?date=YYYY-MM-DD` →
`{ assetId, date, available, unitPriceNative, nativeCurrency, unitPriceUsd, unitPriceEur, fxRateToEur, source }`

- This is a **suggestion** the form prefills; the user can override any price
  before saving. Omitting `date` quotes today; a past date requests a
  historical price.
- **`available: false` is a normal, common outcome**, not an edge case
  (historical crypto prices and all ETF/commodity prices can be unavailable
  depending on server configuration). When it happens, the form must pivot to
  **manual price entry**: the user types the EUR unit price themselves.
  Design this state as a first-class path, not an error toast.

### Trades (the CRUD core)

A trade record (`investment`):

| Field | Type | Notes |
| --- | --- | --- |
| `id` | string | |
| `asset` | embedded asset object | see catalog above |
| `side` | `BUY` \| `SELL` | |
| `date` | ISO date-time string | when the trade happened (can be in the past) |
| `quantity` | number | up to 18 decimal places (e.g. 0.004 BTC); always > 0 |
| `unitPriceNative` + `nativeCurrency` | number + string | price in the asset's own currency |
| `unitPriceUsd`, `unitPriceEur` | number | snapshots at trade time |
| `fxRateToEur` | number | rate used for the conversion |
| `fees` | number | EUR, 2 decimals, default 0 |
| `priceSource` | `MANUAL` \| `PROVIDER` | whether the price was user-entered or server-fetched — worth surfacing subtly (badge/icon) |
| `notes` | string \| null | free text |
| `createdAt`, `updatedAt` | ISO strings | |

**List:** `GET /investments` → `{ items, total, count }`.
- Offset pagination (`limit` default 50, `offset`). **No sort options** — always
  newest trade date first. Filters: `assetId`, `assetClass`, `side`,
  `fromDate`, `toDate`. That is the complete filter set.

**Create:** `POST /investments` — required: `assetId`, `side`, `date`,
`quantity`. Optional: `fees`, `notes`, and price fields.
- If the user provides `unitPriceEur` (typed or edited) → saved as `MANUAL`.
  If all price fields are left as fetched/omitted → server fetches and saves as
  `PROVIDER`.
- Failure cases to design (all HTTP 400 with a `message`):
  - Over-sell: `"Insufficient holdings: this trade would make the quantity held
    negative"` — also triggered by **back-dated** sells (selling before you had
    bought). The UI should hint that sells are checked against holdings *as of
    the trade date*.
  - No price available and none entered: `"Price unavailable from provider;
    provide unitPriceEur to enter it manually"`.

**Edit:** `PUT /investments/:id` — can change `date`, `quantity`, `fees`,
`notes`, and price fields **only**.
- **The asset and the side (buy/sell) are immutable.** To change them the user
  must delete and re-create the trade — reflect this in the edit form (show
  asset/side as read-only context, not inputs).
- Editing any price field flips `priceSource` to `MANUAL`.
- Changing date/quantity can be rejected (400): `"This change would make the
  quantity held negative at some point"` (e.g. shrinking a buy that a later
  sell depends on).

**Delete:** `DELETE /investments/:id` → 204.
- Can be rejected (400): `"Deleting this trade would make the quantity held
  negative at some point"` (deleting a buy that funds a later sell). Design how
  this rejection is communicated — it needs explanation, not just "failed".

### Portfolio overview

`GET /dashboard/investments` → `{ summary, holdings[], byClass[] }` — all EUR.

- `summary`: `totalInvestedEur` (cost basis of what's still held),
  `currentValueEur`, `unrealizedGainEur`, `unrealizedGainPct` (nullable),
  `realizedGainEur` (locked-in profit from past sells), and
  **`valuationComplete`** — `false` when some held assets have no cached price
  yet, meaning the totals are partial. Design a clear "valuation incomplete"
  treatment for this.
- `holdings[]` (one row per asset currently held): `symbol`, `name`,
  `assetClass`, `quantity`, `averageCostEur`, `costBasisEur`, and **nullable**
  `latestPriceEur` / `currentValueEur` / `unrealizedGainEur` /
  `unrealizedGainPct` (null = no price yet — needs an "unpriced" cell state,
  not a zero), plus `realizedGainEur`.
- `byClass[]`: `assetClass`, `costBasisEur`, `currentValueEur`,
  `unrealizedGainEur` — enough for a small allocation breakdown.

### Price freshness

Cached prices are refreshed by an **hourly server job** — they are not
real-time and never stream. `latestPriceAt` tells you how stale a price is.
Do not design ticking/live prices; a "as of 14:00" affordance is honest.

## Hard constraints (the backend cannot do these — don't design them)

- No custom/user-created assets, no free-ticker search beyond the curated list.
- No price history / time-series endpoint → **no charts of asset prices or
  portfolio value over time**. If you sketch one, label it explicitly "future".
- No per-lot breakdown or per-sell realized gain — gains exist only as
  per-asset and portfolio aggregates (FIFO is computed server-side, opaquely).
- No sorting controls on the list (fixed: date, newest first); no text search
  across trades.
- No bulk actions, CSV import/export, or draft trades.
- No currency preference — EUR is fixed as the home currency.
- No real-time prices or notifications.

## States you must cover

- Empty portfolio (no trades yet) — this is every user's first experience.
- Trade form with a successful quote prefill vs. `available: false` manual entry.
- Holdings with missing prices (`null` values, `valuationComplete: false`).
- Rejected sell / rejected edit / rejected delete, with the server messages above.
- Gains shown as both negative and positive (loss states must read clearly).
- Loading and pagination on the list.
- Very small quantities (0.00042 BTC) and mixed-currency display: EUR is
  primary everywhere, but a trade knows its native price (e.g. "$3,412.00 /
  oz → €3,158.44") — decide how much of that to expose vs. tuck away.

## Use realistic data in mockups

Use the real catalog above. Plausible magnitudes: BTC ≈ €56,000, ETH ≈ €2,800,
VWCE ≈ €130, gold ≈ €3,100/oz. A believable persona: ~15 trades over a year,
holds BTC + VWCE + a little gold, sold some BTC once (realized gain ≈ €20,000
looks wrong for this persona — keep realized gains modest, e.g. €340).
