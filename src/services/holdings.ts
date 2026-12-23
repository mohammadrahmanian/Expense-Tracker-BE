import { Prisma } from "@prisma/client";

// FIFO cost-basis engine for a single asset. Pure and side-effect free so it
// can be unit-tested in isolation and reused by both the write path (sell
// validation) and the dashboard. Money math is done in Prisma.Decimal
// (decimal.js) to avoid floating-point drift on currency values.

const D = Prisma.Decimal;
type DecimalInput = Prisma.Decimal | number | string;

// The minimum needed to replay the quantity-held timeline (the non-negative
// guard). Cost-basis math additionally needs unitPriceEur/fees (PositionInput).
export type TimelineInput = {
  side: "BUY" | "SELL";
  date: Date;
  quantity: DecimalInput;
  createdAt?: Date;
};

export type PositionInput = TimelineInput & {
  unitPriceEur: DecimalInput;
  fees?: DecimalInput | null;
};

export type AssetPosition = {
  quantityHeld: Prisma.Decimal;
  costBasisEur: Prisma.Decimal; // cost of the lots still held
  averageCostEur: Prisma.Decimal | null; // per-unit cost of remaining lots
  realizedGainEur: Prisma.Decimal; // summed across all sells
  currentValueEur: Prisma.Decimal | null; // requires latestPriceEur
  unrealizedGainEur: Prisma.Decimal | null;
  unrealizedGainPct: number | null;
};

// Order trades for FIFO consumption: by date, then buys before sells on the
// same day (so a same-day buy can fund a same-day sell), then insertion order.
const compareForFifo = <T extends TimelineInput>(a: T, b: T): number => {
  const byDate = a.date.getTime() - b.date.getTime();
  if (byDate !== 0) return byDate;
  if (a.side !== b.side) return a.side === "BUY" ? -1 : 1;
  return (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0);
};

export const computeAssetPosition = (
  transactions: PositionInput[],
  latestPriceEur?: DecimalInput | null,
): AssetPosition => {
  const sorted = [...transactions].sort(compareForFifo);
  // FIFO queue of open lots (oldest first).
  const lots: { qty: Prisma.Decimal; costPerUnit: Prisma.Decimal }[] = [];
  let realizedGainEur = new D(0);

  for (const tx of sorted) {
    const qty = new D(tx.quantity);
    const priceEur = new D(tx.unitPriceEur);
    const fees = new D(tx.fees ?? 0);

    if (tx.side === "BUY") {
      if (qty.lte(0)) continue;
      // Buy fees increase cost basis, spread across the units bought.
      const totalCost = qty.times(priceEur).plus(fees);
      lots.push({ qty, costPerUnit: totalCost.div(qty) });
      continue;
    }

    // SELL: proceeds net of fees, matched against oldest lots first.
    const proceeds = qty.times(priceEur).minus(fees);
    let remaining = qty;
    let consumedCost = new D(0);
    while (remaining.gt(0) && lots.length > 0) {
      const lot = lots[0];
      const take = Prisma.Decimal.min(lot.qty, remaining);
      consumedCost = consumedCost.plus(take.times(lot.costPerUnit));
      lot.qty = lot.qty.minus(take);
      remaining = remaining.minus(take);
      if (lot.qty.lte(0)) lots.shift();
    }
    // If `remaining` is still > 0 the sell exceeded holdings. That is blocked on
    // the write path; here we record proceeds against the cost we could match
    // rather than throwing, so a read never crashes on inconsistent data.
    realizedGainEur = realizedGainEur.plus(proceeds.minus(consumedCost));
  }

  const quantityHeld = lots.reduce((sum, l) => sum.plus(l.qty), new D(0));
  const costBasisEur = lots.reduce(
    (sum, l) => sum.plus(l.qty.times(l.costPerUnit)),
    new D(0),
  );
  const averageCostEur = quantityHeld.gt(0)
    ? costBasisEur.div(quantityHeld)
    : null;

  let currentValueEur: Prisma.Decimal | null = null;
  let unrealizedGainEur: Prisma.Decimal | null = null;
  let unrealizedGainPct: number | null = null;
  if (latestPriceEur !== undefined && latestPriceEur !== null) {
    const price = new D(latestPriceEur);
    currentValueEur = quantityHeld.times(price);
    unrealizedGainEur = currentValueEur.minus(costBasisEur);
    unrealizedGainPct = costBasisEur.gt(0)
      ? unrealizedGainEur.div(costBasisEur).times(100).toNumber()
      : null;
  }

  return {
    quantityHeld,
    costBasisEur,
    averageCostEur,
    realizedGainEur,
    currentValueEur,
    unrealizedGainEur,
    unrealizedGainPct,
  };
};

// Guard for the write path: replaying the timeline in date order, the running
// quantity held must never go negative (you cannot sell what you do not hold at
// that point in time). Covers back-dated buys/sells and edits/deletes.
export const runningQuantityNeverNegative = (
  transactions: TimelineInput[],
): { ok: boolean; firstNegativeAt: Date | null } => {
  const sorted = [...transactions].sort(compareForFifo);
  let running = new D(0);
  for (const tx of sorted) {
    running =
      tx.side === "BUY"
        ? running.plus(new D(tx.quantity))
        : running.minus(new D(tx.quantity));
    if (running.isNegative()) {
      return { ok: false, firstNegativeAt: tx.date };
    }
  }
  return { ok: true, firstNegativeAt: null };
};
