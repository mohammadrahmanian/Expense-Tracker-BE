import {
  Asset,
  AssetClass,
  InvestmentSide,
  InvestmentTransaction,
  Prisma,
  PrismaClient,
} from "@prisma/client";

import { toAssetDto, toAssetRef } from "./assets";
import { computeAssetPosition, runningQuantityNeverNegative } from "./holdings";
import { getQuote } from "./prices";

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

// Manual entry: the client provides unitPriceEur (the home-currency value that
// everything downstream uses) and optionally the other snapshot fields. Missing
// snapshot fields are filled best-effort without an FX call — the frontend
// normally submits the full set it got from GET /assets/:id/quote.
const resolvePriceSnapshot = async (
  asset: Asset,
  input: CreateInvestmentInput,
): Promise<PriceSnapshot | null> => {
  if (input.unitPriceEur !== undefined && input.unitPriceEur !== null) {
    const nativeCurrency = input.nativeCurrency ?? asset.nativeCurrency;
    const unitPriceEur = input.unitPriceEur;
    const unitPriceUsd = input.unitPriceUsd ?? unitPriceEur;
    const unitPriceNative =
      input.unitPriceNative ??
      (nativeCurrency === "EUR"
        ? unitPriceEur
        : nativeCurrency === "USD"
          ? unitPriceUsd
          : unitPriceEur);
    const fxRateToEur =
      input.fxRateToEur ??
      (unitPriceNative > 0 ? unitPriceEur / unitPriceNative : 1);
    return {
      unitPriceNative,
      nativeCurrency,
      unitPriceUsd,
      unitPriceEur,
      fxRateToEur,
      priceSource: "MANUAL",
    };
  }

  const quote = await getQuote(toAssetRef(asset), input.date);
  if (!quote) return null;
  return {
    unitPriceNative: quote.unitPriceNative,
    nativeCurrency: quote.nativeCurrency,
    unitPriceUsd: quote.unitPriceUsd,
    unitPriceEur: quote.unitPriceEur,
    fxRateToEur: quote.fxRateToEur,
    priceSource: "PROVIDER",
  };
};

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

  // Holdings must never go negative at any point in time (covers back-dated
  // trades). Replay existing trades for this asset plus the new one.
  const existing = await prisma.investmentTransaction.findMany({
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

  const created = await prisma.investmentTransaction.create({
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
  // Price corrections (manual). Any provided field overrides the snapshot and
  // flips priceSource to MANUAL.
  unitPriceEur?: number;
  unitPriceUsd?: number;
  unitPriceNative?: number;
  fxRateToEur?: number;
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
  const existing = await prisma.investmentTransaction.findUnique({
    where: { id },
  });
  if (!existing || existing.userId !== userId) return null;

  if (updates.quantity !== undefined && !(updates.quantity > 0)) {
    throw new InvestmentValidationError("quantity must be greater than 0");
  }

  const newDate = updates.date ?? existing.date;
  const newQuantity = updates.quantity ?? Number(existing.quantity);

  if (updates.date !== undefined || updates.quantity !== undefined) {
    const others = await prisma.investmentTransaction.findMany({
      where: { userId, assetId: existing.assetId, NOT: { id } },
      select: { side: true, date: true, quantity: true, createdAt: true },
    });
    const check = runningQuantityNeverNegative([
      ...others,
      {
        side: existing.side,
        date: newDate,
        quantity: newQuantity,
        createdAt: existing.createdAt,
      },
    ]);
    if (!check.ok) {
      throw new InvestmentValidationError(
        "This change would make the quantity held negative at some point",
      );
    }
  }

  const priceEdited =
    updates.unitPriceEur !== undefined ||
    updates.unitPriceUsd !== undefined ||
    updates.unitPriceNative !== undefined ||
    updates.fxRateToEur !== undefined;

  const data: Prisma.InvestmentTransactionUpdateInput = {
    ...(updates.date !== undefined ? { date: updates.date } : {}),
    ...(updates.quantity !== undefined ? { quantity: updates.quantity } : {}),
    ...(updates.fees !== undefined ? { fees: updates.fees } : {}),
    ...(updates.notes !== undefined ? { notes: updates.notes } : {}),
    ...(updates.unitPriceEur !== undefined
      ? { unitPriceEur: updates.unitPriceEur }
      : {}),
    ...(updates.unitPriceUsd !== undefined
      ? { unitPriceUsd: updates.unitPriceUsd }
      : {}),
    ...(updates.unitPriceNative !== undefined
      ? { unitPriceNative: updates.unitPriceNative }
      : {}),
    ...(updates.fxRateToEur !== undefined
      ? { fxRateToEur: updates.fxRateToEur }
      : {}),
    ...(priceEdited ? { priceSource: "MANUAL" as const } : {}),
  };

  const updated = await prisma.investmentTransaction.update({
    where: { id },
    data,
    include: { asset: true },
  });
  return toInvestmentDto(updated);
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
  const existing = await prisma.investmentTransaction.findUnique({
    where: { id },
  });
  if (!existing || existing.userId !== userId) return "not_found";

  // Deleting a BUY may leave a later SELL unfunded — reject if so.
  const others = await prisma.investmentTransaction.findMany({
    where: { userId, assetId: existing.assetId, NOT: { id } },
    select: { side: true, date: true, quantity: true, createdAt: true },
  });
  if (!runningQuantityNeverNegative(others).ok) {
    return "would_break_holdings";
  }

  await prisma.investmentTransaction.delete({ where: { id } });
  return "deleted";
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
  let totalCurrentValue = new D(0);
  let totalRealized = new D(0);
  let totalUnrealized = new D(0);
  let valuationComplete = true;

  const byClass = new Map<
    AssetClass,
    {
      costBasisEur: Prisma.Decimal;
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
      totalCurrentValue = totalCurrentValue.plus(position.currentValueEur);
      totalUnrealized = totalUnrealized.plus(position.unrealizedGainEur!);
    } else if (position.quantityHeld.gt(0)) {
      // Held units we can't value yet (no cached price) — flag it.
      valuationComplete = false;
    }

    const classAgg = byClass.get(asset.assetClass) ?? {
      costBasisEur: new D(0),
      currentValueEur: new D(0),
      unrealizedGainEur: new D(0),
    };
    classAgg.costBasisEur = classAgg.costBasisEur.plus(position.costBasisEur);
    if (position.currentValueEur != null) {
      // Only count valuation for priced holdings, so unrealized stays
      // consistent with the summary (an unpriced holding contributes 0, not a
      // spurious -costBasis).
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
      currentValueEur: Number(totalCurrentValue),
      unrealizedGainEur: Number(totalUnrealized),
      unrealizedGainPct: totalCostBasis.gt(0)
        ? Number(totalUnrealized.div(totalCostBasis).times(100))
        : null,
      realizedGainEur: Number(totalRealized),
      valuationComplete,
    },
    holdings,
    byClass: [...byClass.entries()].map(([assetClass, agg]) => ({
      assetClass,
      costBasisEur: Number(agg.costBasisEur),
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
