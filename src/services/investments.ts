import {
  Asset,
  AssetClass,
  InvestmentSide,
  InvestmentTransaction,
  Prisma,
  PrismaClient,
} from "@prisma/client";
import { captureException } from "@sentry/node";

import { toAssetDto, toAssetRef } from "./assets";
import { computeAssetPosition, runningQuantityNeverNegative } from "./holdings";
import { getQuote } from "./prices";
import { getFxRate } from "./prices/fx";
import { toIsoDate } from "./prices/util";

const D = Prisma.Decimal;

// Thrown for user-input problems the controller should surface as 400.
class InvestmentValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvestmentValidationError";
  }
}
export const isInvestmentValidationError = (
  error: unknown,
): error is InvestmentValidationError =>
  error instanceof InvestmentValidationError;

type AssetWith = InvestmentTransaction & { asset?: Asset };

export const toInvestmentDto = (tx: AssetWith) => ({
  id: tx.id,
  assetId: tx.assetId,
  side: tx.side,
  date: tx.date.toISOString(),
  quantity: Number(tx.quantity),
  unitPriceNative: Number(tx.unitPriceNative),
  nativeCurrency: tx.nativeCurrency,
  unitPriceUsd: Number(tx.unitPriceUsd),
  unitPriceEur: Number(tx.unitPriceEur),
  fxRateToEur: Number(tx.fxRateToEur),
  fees: Number(tx.fees),
  priceSource: tx.priceSource,
  notes: tx.notes,
  createdAt: tx.createdAt.toISOString(),
  updatedAt: tx.updatedAt.toISOString(),
  ...(tx.asset ? { asset: toAssetDto(tx.asset) } : {}),
});

export type CreateInvestmentInput = {
  assetId: string;
  side: InvestmentSide;
  date: Date;
  quantity: number;
  fees?: number;
  notes?: string | null;
  // Optional price fields. If unitPriceEur is present the trade is treated as a
  // manual entry; otherwise the price is fetched from the provider.
  unitPriceEur?: number;
  unitPriceUsd?: number;
  unitPriceNative?: number;
  nativeCurrency?: string;
  fxRateToEur?: number;
};

type PriceSnapshot = {
  unitPriceNative: number;
  nativeCurrency: string;
  unitPriceUsd: number;
  unitPriceEur: number;
  fxRateToEur: number;
  priceSource: "MANUAL" | "PROVIDER";
};

type ManualPrice = {
  unitPriceEur: number;
  nativeCurrency: string;
  unitPriceUsd?: number;
  unitPriceNative?: number;
  fxRateToEur?: number;
};

// Manual entry: unitPriceEur is the home-currency value that everything
// downstream uses. Fields the client left out are converted from it with the
// FX rate of the trade date, never guessed.
const completeManualPrice = async (
  price: ManualPrice,
  date: Date,
): Promise<PriceSnapshot> => {
  const { unitPriceEur, nativeCurrency } = price;
  const fromEur = async (currency: string) =>
    unitPriceEur * (await getFxRate("EUR", currency, date));

  try {
    const unitPriceUsd = price.unitPriceUsd ?? (await fromEur("USD"));
    const unitPriceNative =
      price.unitPriceNative ??
      (nativeCurrency === "USD" ? unitPriceUsd : await fromEur(nativeCurrency));
    return {
      unitPriceNative,
      nativeCurrency,
      unitPriceUsd,
      unitPriceEur,
      fxRateToEur: price.fxRateToEur ?? unitPriceEur / unitPriceNative,
      priceSource: "MANUAL",
    };
  } catch (error) {
    captureException(error, { level: "warning" });
    throw new InvestmentValidationError(
      "Exchange rate unavailable; provide unitPriceUsd and unitPriceNative too",
    );
  }
};

const fetchProviderPrice = async (
  asset: Asset,
  date: Date,
): Promise<PriceSnapshot | null> => {
  const quote = await getQuote(toAssetRef(asset), date);
  if (!quote) return null;
  const { source, ...prices } = quote;
  return { ...prices, priceSource: source };
};

const resolvePriceSnapshot = async (
  asset: Asset,
  input: CreateInvestmentInput,
): Promise<PriceSnapshot | null> => {
  if (input.unitPriceEur !== undefined) {
    return completeManualPrice(
      {
        unitPriceEur: input.unitPriceEur,
        nativeCurrency: input.nativeCurrency ?? asset.nativeCurrency,
        unitPriceUsd: input.unitPriceUsd,
        unitPriceNative: input.unitPriceNative,
        fxRateToEur: input.fxRateToEur,
      },
      input.date,
    );
  }

  return fetchProviderPrice(asset, input.date);
};

// One day of tolerance, because the user's time zone can be ahead of UTC.
const assertNotInFuture = (date: Date) => {
  if (date.getTime() > Date.now() + 24 * 60 * 60 * 1000) {
    throw new InvestmentValidationError("date must not be in the future");
  }
};

// Serializes a user's trade writes, so the holdings check and the write that
// follows it cannot interleave with another request. NO KEY UPDATE does not
// block inserts that only reference the user (e.g. expenses).
const withUserTradeLock = <T>(
  prisma: PrismaClient,
  userId: string,
  run: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> =>
  prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR NO KEY UPDATE`;
    return run(tx);
  });

export const createUserInvestment = async ({
  prisma,
  userId,
  input,
}: {
  prisma: PrismaClient;
  userId: string;
  input: CreateInvestmentInput;
}) => {
  if (!(input.quantity > 0)) {
    throw new InvestmentValidationError("quantity must be greater than 0");
  }
  assertNotInFuture(input.date);

  const asset = await prisma.asset.findUnique({ where: { id: input.assetId } });
  if (!asset || !asset.isActive) {
    throw new InvestmentValidationError(
      `Asset with id ${input.assetId} not found`,
    );
  }

  const snapshot = await resolvePriceSnapshot(asset, input);
  if (!snapshot) {
    throw new InvestmentValidationError(
      "Price unavailable from provider; provide unitPriceEur to enter it manually",
    );
  }

  return withUserTradeLock(prisma, userId, async (tx) => {
    // Holdings must never go negative at any point in time (covers back-dated
    // trades). Replay existing trades for this asset plus the new one.
    const existing = await tx.investmentTransaction.findMany({
      where: { userId, assetId: input.assetId },
      select: { side: true, date: true, quantity: true, createdAt: true },
    });
    const check = runningQuantityNeverNegative([
      ...existing,
      { side: input.side, date: input.date, quantity: input.quantity },
    ]);
    if (!check.ok) {
      throw new InvestmentValidationError(
        "Insufficient holdings: this trade would make the quantity held negative",
      );
    }

    const created = await tx.investmentTransaction.create({
      data: {
        side: input.side,
        date: input.date,
        quantity: input.quantity,
        unitPriceNative: snapshot.unitPriceNative,
        nativeCurrency: snapshot.nativeCurrency,
        unitPriceUsd: snapshot.unitPriceUsd,
        unitPriceEur: snapshot.unitPriceEur,
        fxRateToEur: snapshot.fxRateToEur,
        fees: input.fees ?? 0,
        priceSource: snapshot.priceSource,
        notes: input.notes ?? null,
        user: { connect: { id: userId } },
        asset: { connect: { id: input.assetId } },
      },
      include: { asset: true },
    });
    return toInvestmentDto(created);
  });
};

export const getUserInvestments = async ({
  prisma,
  userId,
  limit,
  offset,
  assetId,
  assetClass,
  side,
  fromDate,
  toDate,
}: {
  prisma: PrismaClient;
  userId: string;
  limit?: number;
  offset?: number;
  assetId?: string;
  assetClass?: AssetClass;
  side?: InvestmentSide;
  fromDate?: Date;
  toDate?: Date;
}) => {
  const where: Prisma.InvestmentTransactionWhereInput = {
    userId,
    ...(assetId ? { assetId } : {}),
    ...(side ? { side } : {}),
    ...(assetClass ? { asset: { assetClass } } : {}),
    ...(fromDate || toDate
      ? {
          date: {
            ...(fromDate ? { gte: fromDate } : {}),
            ...(toDate ? { lte: toDate } : {}),
          },
        }
      : {}),
  };

  return prisma.$transaction(async (tx) => {
    const items = await tx.investmentTransaction.findMany({
      where,
      take: limit,
      skip: offset,
      orderBy: { date: "desc" },
      include: { asset: true },
    });
    const total = await tx.investmentTransaction.count({ where });
    return { items: items.map(toInvestmentDto), total, count: items.length };
  });
};

export const getUserInvestment = async ({
  prisma,
  userId,
  id,
}: {
  prisma: PrismaClient;
  userId: string;
  id: string;
}) => {
  const tx = await prisma.investmentTransaction.findFirst({
    where: { id, userId },
    include: { asset: true },
  });
  return tx ? toInvestmentDto(tx) : null;
};

export type EditInvestmentInput = {
  date?: Date;
  quantity?: number;
  fees?: number;
  notes?: string | null;
  // Price correction: requires unitPriceEur and flips priceSource to MANUAL.
  unitPriceEur?: number;
  unitPriceUsd?: number;
  unitPriceNative?: number;
  fxRateToEur?: number;
};

// EUR is the value that all totals use, so a price edit must include it. Fields
// the client left out are converted again. A provider price belongs to its day,
// so moving the trade to another day fetches it again. Returns null when the
// stored price stays valid.
const resolveEditedPrice = async (
  current: InvestmentTransaction & { asset: Asset },
  updates: EditInvestmentInput,
): Promise<PriceSnapshot | null> => {
  const { unitPriceEur, unitPriceUsd, unitPriceNative, fxRateToEur } = updates;
  if (unitPriceEur === undefined) {
    if (unitPriceUsd ?? unitPriceNative ?? fxRateToEur) {
      throw new InvestmentValidationError(
        "unitPriceEur is required to change the price",
      );
    }
    const dayChanged =
      updates.date !== undefined &&
      toIsoDate(updates.date) !== toIsoDate(current.date);
    if (current.priceSource !== "PROVIDER" || !dayChanged) return null;

    const price = await fetchProviderPrice(current.asset, updates.date!);
    if (!price) {
      throw new InvestmentValidationError(
        "Price unavailable from provider for the new date; provide unitPriceEur to enter it manually",
      );
    }
    return price;
  }

  return completeManualPrice(
    {
      unitPriceEur,
      nativeCurrency: current.nativeCurrency,
      unitPriceUsd,
      unitPriceNative,
      fxRateToEur,
    },
    updates.date ?? current.date,
  );
};

// Returns null when the trade doesn't exist or isn't owned by the user (the
// controller maps that to 404, matching editTransaction).
export const editUserInvestment = async ({
  prisma,
  userId,
  id,
  updates,
}: {
  prisma: PrismaClient;
  userId: string;
  id: string;
  updates: EditInvestmentInput;
}) => {
  const current = await prisma.investmentTransaction.findUnique({
    where: { id },
    include: { asset: true },
  });
  if (!current || current.userId !== userId) return null;

  if (updates.quantity !== undefined && !(updates.quantity > 0)) {
    throw new InvestmentValidationError("quantity must be greater than 0");
  }
  if (updates.date) assertNotInFuture(updates.date);

  // Resolved before the lock, because it can call the price and FX providers.
  const price = await resolveEditedPrice(current, updates);

  return withUserTradeLock(prisma, userId, async (tx) => {
    // Read again under the lock: another request may have changed the trade.
    const existing = await tx.investmentTransaction.findUnique({
      where: { id },
    });
    if (!existing) return null;

    if (updates.date !== undefined || updates.quantity !== undefined) {
      const others = await tx.investmentTransaction.findMany({
        where: { userId, assetId: existing.assetId, NOT: { id } },
        select: { side: true, date: true, quantity: true, createdAt: true },
      });
      const check = runningQuantityNeverNegative([
        ...others,
        {
          side: existing.side,
          date: updates.date ?? existing.date,
          quantity: updates.quantity ?? existing.quantity,
          createdAt: existing.createdAt,
        },
      ]);
      if (!check.ok) {
        throw new InvestmentValidationError(
          "This change would make the quantity held negative at some point",
        );
      }
    }

    // Prisma leaves a column unchanged when its value is undefined.
    const updated = await tx.investmentTransaction.update({
      where: { id },
      data: {
        date: updates.date,
        quantity: updates.quantity,
        fees: updates.fees,
        notes: updates.notes,
        ...price,
      },
      include: { asset: true },
    });
    return toInvestmentDto(updated);
  });
};

// Result codes let the controller pick the right HTTP status.
export const deleteUserInvestment = async ({
  prisma,
  userId,
  id,
}: {
  prisma: PrismaClient;
  userId: string;
  id: string;
}): Promise<"deleted" | "not_found" | "would_break_holdings"> => {
  return withUserTradeLock(prisma, userId, async (tx) => {
    const existing = await tx.investmentTransaction.findUnique({
      where: { id },
    });
    if (!existing || existing.userId !== userId) return "not_found";

    // Deleting a BUY may leave a later SELL unfunded — reject if so.
    const others = await tx.investmentTransaction.findMany({
      where: { userId, assetId: existing.assetId, NOT: { id } },
      select: { side: true, date: true, quantity: true, createdAt: true },
    });
    if (!runningQuantityNeverNegative(others).ok) {
      return "would_break_holdings";
    }

    await tx.investmentTransaction.delete({ where: { id } });
    return "deleted";
  });
};

// Portfolio dashboard: per-asset FIFO positions rolled up to EUR totals plus
// per-class breakdown. All money is in the home currency (EUR).
export const getInvestmentDashboard = async ({
  prisma,
  userId,
}: {
  prisma: PrismaClient;
  userId: string;
}) => {
  const txs = await prisma.investmentTransaction.findMany({
    where: { userId },
    include: { asset: true },
    orderBy: { date: "asc" },
  });

  const byAsset = new Map<string, { asset: Asset; txs: InvestmentTransaction[] }>();
  for (const tx of txs) {
    const entry = byAsset.get(tx.assetId) ?? { asset: tx.asset, txs: [] };
    entry.txs.push(tx);
    byAsset.set(tx.assetId, entry);
  }

  let totalCostBasis = new D(0);
  // Cost of only the holdings that have a price, so gains compare like with like.
  let pricedCostBasis = new D(0);
  let totalCurrentValue = new D(0);
  let totalRealized = new D(0);
  let totalUnrealized = new D(0);
  let valuationComplete = true;

  const byClass = new Map<
    AssetClass,
    {
      costBasisEur: Prisma.Decimal;
      pricedCostBasisEur: Prisma.Decimal;
      currentValueEur: Prisma.Decimal;
      unrealizedGainEur: Prisma.Decimal;
    }
  >();
  const holdings: ReturnType<typeof buildHoldingDto>[] = [];

  for (const { asset, txs: assetTxs } of byAsset.values()) {
    const position = computeAssetPosition(
      assetTxs.map((t) => ({
        side: t.side,
        date: t.date,
        quantity: t.quantity,
        unitPriceEur: t.unitPriceEur,
        fees: t.fees,
        createdAt: t.createdAt,
      })),
      asset.latestPriceEur,
    );

    totalCostBasis = totalCostBasis.plus(position.costBasisEur);
    totalRealized = totalRealized.plus(position.realizedGainEur);

    if (position.currentValueEur != null) {
      pricedCostBasis = pricedCostBasis.plus(position.costBasisEur);
      totalCurrentValue = totalCurrentValue.plus(position.currentValueEur);
      totalUnrealized = totalUnrealized.plus(position.unrealizedGainEur!);
    } else if (position.quantityHeld.gt(0)) {
      // Held units we can't value yet (no cached price) — flag it.
      valuationComplete = false;
    }

    const classAgg = byClass.get(asset.assetClass) ?? {
      costBasisEur: new D(0),
      pricedCostBasisEur: new D(0),
      currentValueEur: new D(0),
      unrealizedGainEur: new D(0),
    };
    classAgg.costBasisEur = classAgg.costBasisEur.plus(position.costBasisEur);
    if (position.currentValueEur != null) {
      // Only count valuation for priced holdings, so unrealized stays
      // consistent with the summary (an unpriced holding contributes 0, not a
      // spurious -costBasis).
      classAgg.pricedCostBasisEur = classAgg.pricedCostBasisEur.plus(
        position.costBasisEur,
      );
      classAgg.currentValueEur = classAgg.currentValueEur.plus(
        position.currentValueEur,
      );
      classAgg.unrealizedGainEur = classAgg.unrealizedGainEur.plus(
        position.unrealizedGainEur!,
      );
    }
    byClass.set(asset.assetClass, classAgg);

    // Skip fully-exited assets (no holdings, no realized gain) to keep the list tidy.
    if (position.quantityHeld.gt(0) || !position.realizedGainEur.isZero()) {
      holdings.push(buildHoldingDto(asset, position));
    }
  }

  holdings.sort(
    (a, b) => (b.currentValueEur ?? 0) - (a.currentValueEur ?? 0),
  );

  return {
    summary: {
      totalInvestedEur: Number(totalCostBasis),
      pricedCostBasisEur: Number(pricedCostBasis),
      currentValueEur: Number(totalCurrentValue),
      unrealizedGainEur: Number(totalUnrealized),
      unrealizedGainPct: pricedCostBasis.gt(0)
        ? Number(totalUnrealized.div(pricedCostBasis).times(100))
        : null,
      realizedGainEur: Number(totalRealized),
      valuationComplete,
    },
    holdings,
    byClass: [...byClass.entries()].map(([assetClass, agg]) => ({
      assetClass,
      costBasisEur: Number(agg.costBasisEur),
      pricedCostBasisEur: Number(agg.pricedCostBasisEur),
      currentValueEur: Number(agg.currentValueEur),
      unrealizedGainEur: Number(agg.unrealizedGainEur),
    })),
  };
};

const buildHoldingDto = (
  asset: Asset,
  position: ReturnType<typeof computeAssetPosition>,
) => ({
  assetId: asset.id,
  symbol: asset.symbol,
  name: asset.name,
  assetClass: asset.assetClass,
  quantity: Number(position.quantityHeld),
  averageCostEur:
    position.averageCostEur != null ? Number(position.averageCostEur) : null,
  costBasisEur: Number(position.costBasisEur),
  latestPriceEur:
    asset.latestPriceEur != null ? Number(asset.latestPriceEur) : null,
  currentValueEur:
    position.currentValueEur != null ? Number(position.currentValueEur) : null,
  unrealizedGainEur:
    position.unrealizedGainEur != null
      ? Number(position.unrealizedGainEur)
      : null,
  unrealizedGainPct: position.unrealizedGainPct,
  realizedGainEur: Number(position.realizedGainEur),
});
