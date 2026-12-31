import { describe, expect, test } from "vitest";
import {
  PositionInput,
  computeAssetPosition,
  runningQuantityNeverNegative,
} from "./holdings";

const buy = (
  date: string,
  quantity: number,
  unitPriceEur: number,
  fees = 0,
): PositionInput => ({
  side: "BUY",
  date: new Date(date),
  quantity,
  unitPriceEur,
  fees,
});

const sell = (
  date: string,
  quantity: number,
  unitPriceEur: number,
  fees = 0,
): PositionInput => ({
  side: "SELL",
  date: new Date(date),
  quantity,
  unitPriceEur,
  fees,
});

describe("computeAssetPosition", () => {
  test("single buy: holdings and cost basis, no realized gain", () => {
    const p = computeAssetPosition([buy("2026-01-01", 10, 100)]);
    expect(p.quantityHeld.toNumber()).toBe(10);
    expect(p.costBasisEur.toNumber()).toBe(1000);
    expect(p.averageCostEur?.toNumber()).toBe(100);
    expect(p.realizedGainEur.toNumber()).toBe(0);
  });

  test("buy fees are folded into cost basis", () => {
    const p = computeAssetPosition([buy("2026-01-01", 10, 100, 10)]);
    expect(p.costBasisEur.toNumber()).toBe(1010);
    expect(p.averageCostEur?.toNumber()).toBe(101);
  });

  test("partial sell realizes FIFO gain and leaves remaining lot", () => {
    const p = computeAssetPosition([
      buy("2026-01-01", 10, 100),
      sell("2026-02-01", 4, 150),
    ]);
    // proceeds 600 - consumed cost (4*100) 400 = 200
    expect(p.realizedGainEur.toNumber()).toBe(200);
    expect(p.quantityHeld.toNumber()).toBe(6);
    expect(p.costBasisEur.toNumber()).toBe(600);
  });

  test("sell consumes oldest lots first across price levels", () => {
    const p = computeAssetPosition([
      buy("2026-01-01", 5, 100),
      buy("2026-01-15", 5, 200),
      sell("2026-02-01", 8, 250),
    ]);
    // consumed: 5@100 (500) + 3@200 (600) = 1100; proceeds 8*250 = 2000
    expect(p.realizedGainEur.toNumber()).toBe(900);
    expect(p.quantityHeld.toNumber()).toBe(2);
    expect(p.costBasisEur.toNumber()).toBe(400); // 2 units left from the 200 lot
    expect(p.averageCostEur?.toNumber()).toBe(200);
  });

  test("sell fees reduce proceeds", () => {
    const p = computeAssetPosition([
      buy("2026-01-01", 10, 100, 10), // costPerUnit 101
      sell("2026-02-01", 5, 120, 5),
    ]);
    // proceeds 600 - 5 = 595; consumed 5*101 = 505; realized 90
    expect(p.realizedGainEur.toNumber()).toBe(90);
    expect(p.quantityHeld.toNumber()).toBe(5);
    expect(p.costBasisEur.toNumber()).toBe(505);
  });

  test("full liquidation leaves zero holdings and total realized gain", () => {
    const p = computeAssetPosition([
      buy("2026-01-01", 10, 100),
      sell("2026-02-01", 10, 130),
    ]);
    expect(p.quantityHeld.toNumber()).toBe(0);
    expect(p.costBasisEur.toNumber()).toBe(0);
    expect(p.averageCostEur).toBeNull();
    expect(p.realizedGainEur.toNumber()).toBe(300);
  });

  test("unrealized gain uses latest price when provided", () => {
    const p = computeAssetPosition(
      [buy("2026-01-01", 10, 100), sell("2026-02-01", 4, 150)],
      120,
    );
    // holding 6, cost basis 600, current value 6*120 = 720
    expect(p.currentValueEur?.toNumber()).toBe(720);
    expect(p.unrealizedGainEur?.toNumber()).toBe(120);
    expect(p.unrealizedGainPct).toBe(20);
  });

  test("no latest price leaves valuation fields null", () => {
    const p = computeAssetPosition([buy("2026-01-01", 10, 100)]);
    expect(p.currentValueEur).toBeNull();
    expect(p.unrealizedGainEur).toBeNull();
    expect(p.unrealizedGainPct).toBeNull();
  });

  test("a very small sell of a large holding keeps precision", () => {
    const p = computeAssetPosition([
      buy("2026-01-01", 1000, 100),
      sell("2026-01-02", 1e-18, 100),
    ]);
    expect(p.quantityHeld.toFixed()).toBe("999.999999999999999999");
  });

  test("fractional crypto quantities keep precision", () => {
    const p = computeAssetPosition([
      { side: "BUY", date: new Date("2026-01-01"), quantity: "0.00042", unitPriceEur: "50000", fees: 0 },
    ]);
    expect(p.quantityHeld.toString()).toBe("0.00042");
    expect(p.costBasisEur.toNumber()).toBeCloseTo(21, 10);
  });
});

describe("runningQuantityNeverNegative", () => {
  test("valid buy-then-sell timeline passes", () => {
    const r = runningQuantityNeverNegative([
      buy("2026-01-01", 10, 100),
      sell("2026-02-01", 4, 150),
    ]);
    expect(r.ok).toBe(true);
  });

  test("selling more than held is rejected", () => {
    const r = runningQuantityNeverNegative([
      buy("2026-01-01", 3, 100),
      sell("2026-02-01", 4, 150),
    ]);
    expect(r.ok).toBe(false);
    expect(r.firstNegativeAt).toEqual(new Date("2026-02-01"));
  });

  test("back-dated sell before the funding buy is rejected", () => {
    const r = runningQuantityNeverNegative([
      buy("2026-02-01", 10, 100),
      sell("2026-01-01", 1, 150),
    ]);
    expect(r.ok).toBe(false);
    expect(r.firstNegativeAt).toEqual(new Date("2026-01-01"));
  });

  test("a buy later on the same day funds the sell", () => {
    const r = runningQuantityNeverNegative([
      sell("2026-01-05", 1, 150),
      buy("2026-01-05T15:00:00Z", 1, 100),
    ]);
    expect(r.ok).toBe(true);
  });

  test("a very small oversell of a large holding is rejected", () => {
    const r = runningQuantityNeverNegative([
      buy("2026-01-01", 1000, 100),
      sell("2026-01-02", 1e-18, 100),
      sell("2026-01-03", 1000, 100),
    ]);
    expect(r.ok).toBe(false);
  });

  test("same-day buy funds a same-day sell", () => {
    const r = runningQuantityNeverNegative([
      sell("2026-01-01", 5, 150),
      buy("2026-01-01", 5, 100),
    ]);
    expect(r.ok).toBe(true);
  });
});
