import FastifyAuth from "@fastify/auth";
import { Prisma } from "@prisma/client";
import Fastify, { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { assetSchema } from "../schemas/asset";
import { errorSchema } from "../schemas/error";
import { investmentSchema } from "../schemas/investment";
import { getQuote } from "../services/prices";
import { getFxRate } from "../services/prices/fx";
import { dashboardRoutes } from "./dashboard";
import { investmentsRoutes } from "./investments";

vi.mock("@sentry/node", () => ({ captureException: vi.fn() }));
vi.mock("../services/prices", () => ({ getQuote: vi.fn() }));
vi.mock("../services/prices/fx", () => ({ getFxRate: vi.fn() }));

const asset = (id: string, latestPriceEur: number | null = null) => ({
  id,
  symbol: id,
  name: id,
  assetClass: "COMMODITY",
  nativeCurrency: "USD",
  provider: "METALS",
  providerRef: id,
  isActive: true,
  latestPriceEur,
});

const quote = (unitPriceEur: number) => ({
  unitPriceNative: unitPriceEur * 2,
  nativeCurrency: "USD",
  unitPriceUsd: unitPriceEur * 2,
  unitPriceEur,
  fxRateToEur: 0.5,
  source: "PROVIDER" as const,
});

describe("investments", () => {
  let app: FastifyInstance;
  let assets: ReturnType<typeof asset>[];
  let trades: any[];
  let steps: string[]; // database calls in order, to verify the lock

  beforeEach(async () => {
    assets = [asset("gold")];
    trades = [];
    steps = [];
    vi.mocked(getQuote).mockReset().mockResolvedValue(quote(100));
    vi.mocked(getFxRate).mockReset().mockResolvedValue(1.25);

    const withAsset = (trade: any) => ({
      ...trade,
      asset: assets.find((a) => a.id === trade.assetId),
    });
    const trade = {
      findMany: async ({ where }: any) => {
        steps.push("read");
        return trades
          .filter((t) => !where.assetId || t.assetId === where.assetId)
          .filter((t) => t.id !== where.NOT?.id)
          .map(withAsset);
      },
      findUnique: async ({ where }: any) => {
        const row = trades.find((t) => t.id === where.id);
        return row ? withAsset(row) : null;
      },
      create: async ({ data: { user, asset, ...data } }: any) => {
        steps.push("write");
        const now = new Date();
        const row = {
          id: `trade-${trades.length + 1}`,
          userId: user.connect.id,
          assetId: asset.connect.id,
          createdAt: now,
          updatedAt: now,
          ...data,
        };
        trades.push(row);
        return withAsset(row);
      },
      update: async ({ where, data }: any) => {
        steps.push("write");
        const row = trades.find((t) => t.id === where.id);
        for (const [key, value] of Object.entries(data)) {
          if (value !== undefined) row[key] = value;
        }
        return withAsset(row);
      },
      delete: async ({ where }: any) => {
        steps.push("write");
        trades = trades.filter((t) => t.id !== where.id);
      },
    };
    const tx = {
      investmentTransaction: trade,
      $queryRaw: async (sql: TemplateStringsArray) => {
        steps.push(sql.join("?").includes("FOR NO KEY UPDATE") ? "lock" : "sql");
      },
    };

    app = Fastify();
    app.decorate("prisma", {
      ...tx,
      asset: {
        findUnique: async ({ where }: any) =>
          assets.find((a) => a.id === where.id) ?? null,
      },
      $transaction: async (run: any) => run(tx),
    } as never);
    app.decorate("verifyToken", async (req) => {
      req.user = { id: "user-1" };
    });
    app.register(FastifyAuth);
    app.addSchema(assetSchema);
    app.addSchema(investmentSchema);
    app.addSchema(errorSchema);
    app.register(investmentsRoutes);
    app.register(dashboardRoutes);
    await app.ready();
  });

  afterEach(() => app.close());

  const create = (body: object = {}) =>
    app.inject({
      method: "POST",
      url: "/investments",
      payload: {
        assetId: "gold",
        side: "BUY",
        date: "2026-01-05",
        quantity: 1,
        unitPriceEur: 3000,
        ...body,
      },
    });
  const edit = (id: string, payload: object) =>
    app.inject({ method: "PUT", url: `/investments/${id}`, payload });

  describe("manual price", () => {
    test("should convert the missing prices with the rate of the trade date", async () => {
      const response = await create();

      expect(response.statusCode).toBe(201);
      expect(response.json()).toMatchObject({
        unitPriceEur: 3000,
        unitPriceUsd: 3750,
        unitPriceNative: 3750,
        fxRateToEur: 0.8,
        priceSource: "MANUAL",
      });
      expect(getFxRate).toHaveBeenCalledWith(
        "EUR",
        "USD",
        new Date("2026-01-05"),
      );
    });

    test("should keep all the prices that the client sends", async () => {
      const prices = {
        unitPriceEur: 3000,
        unitPriceUsd: 3300,
        unitPriceNative: 3300,
        fxRateToEur: 0.9,
      };

      expect((await create(prices)).json()).toMatchObject(prices);
      expect(getFxRate).not.toHaveBeenCalled();
    });

    test("should reject the trade when no exchange rate is available", async () => {
      vi.mocked(getFxRate).mockRejectedValue(new Error("down"));

      const response = await create();

      expect(response.statusCode).toBe(400);
      expect(response.json().message).toContain("Exchange rate unavailable");
      expect(trades).toHaveLength(0);
    });

    test("should convert again when only the EUR price is edited", async () => {
      await create({ unitPriceUsd: 3300, unitPriceNative: 3300 });

      const response = await edit("trade-1", { unitPriceEur: 4000 });

      expect(response.json()).toMatchObject({
        unitPriceEur: 4000,
        unitPriceUsd: 5000,
        unitPriceNative: 5000,
        fxRateToEur: 0.8,
      });
    });

    test.each([
      ["unitPriceUsd", { unitPriceUsd: 5000 }],
      ["unitPriceNative", { unitPriceNative: 5000 }],
      ["fxRateToEur", { fxRateToEur: 0.7 }],
    ])("should reject an edit of only %s", async (_, body) => {
      await create();

      const response = await edit("trade-1", body);

      expect(response.statusCode).toBe(400);
      expect(response.json().message).toContain("unitPriceEur is required");
      expect(trades[0].unitPriceNative).toBe(3750);
    });

    test("should not change the prices when only the notes are edited", async () => {
      await create({ unitPriceUsd: 3300, unitPriceNative: 3300 });

      const response = await edit("trade-1", { notes: "Coin" });

      expect(response.json()).toMatchObject({
        unitPriceEur: 3000,
        unitPriceUsd: 3300,
        notes: "Coin",
      });
    });
  });

  describe("date change", () => {
    test("should get a new provider price for the new day", async () => {
      await create({ unitPriceEur: undefined });
      vi.mocked(getQuote).mockResolvedValue(quote(80));

      const response = await edit("trade-1", { date: "2025-06-15" });

      expect(response.json()).toMatchObject({
        unitPriceEur: 80,
        unitPriceUsd: 160,
        priceSource: "PROVIDER",
      });
      expect(getQuote).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: "gold" }),
        new Date("2025-06-15"),
      );
    });

    test("should reject the new day when the provider has no price", async () => {
      await create({ unitPriceEur: undefined });
      vi.mocked(getQuote).mockResolvedValue(null);

      const response = await edit("trade-1", { date: "2025-06-15" });

      expect(response.statusCode).toBe(400);
      expect(response.json().message).toContain("for the new date");
      expect(trades[0].date).toEqual(new Date("2026-01-05"));
    });

    test.each([
      ["the day stays the same", {}, { date: "2026-01-05T15:00:00Z" }],
      ["the price is manual", { unitPriceEur: 90 }, { date: "2025-06-15" }],
    ])("should keep the price when %s", async (_, body, update) => {
      await create({ unitPriceEur: undefined, ...body });
      const price = trades[0].unitPriceEur;
      vi.mocked(getQuote).mockResolvedValue(quote(80));

      const response = await edit("trade-1", update);

      expect(response.json().unitPriceEur).toBe(price);
    });
  });

  describe("limits", () => {
    test.each([
      ["a negative price", { unitPriceEur: -50 }],
      ["a null price", { unitPriceEur: null }],
      ["a price that is too large", { unitPriceEur: 1e18 }],
      ["a quantity that is stored as 0", { quantity: 1e-19 }],
      ["a quantity that is too large", { quantity: 1e20 }],
      ["a future date", { date: "2999-01-01" }],
      ["an incomplete date", { date: "2026" }],
      ["an invalid currency", { nativeCurrency: "usd&x=1" }],
    ])("should reject %s", async (_, body) => {
      expect((await create(body)).statusCode).toBe(400);
      expect(trades).toHaveLength(0);
    });

    test("should accept a date with a time and a very small quantity", async () => {
      const response = await create({
        date: "2026-01-05T10:30:00.000Z",
        quantity: 0.00042,
      });

      expect(response.statusCode).toBe(201);
    });

    test("should reject a future date and a null price on edit", async () => {
      await create();

      const future = await edit("trade-1", { date: "2999-01-01" });
      const noPrice = await edit("trade-1", { unitPriceEur: null });

      expect([future.statusCode, noPrice.statusCode]).toEqual([400, 400]);
    });
  });

  test("should lock the user before each holdings check and write", async () => {
    await create();
    await edit("trade-1", { quantity: 2 });
    await app.inject({ method: "DELETE", url: "/investments/trade-1" });

    const lockedWrite = ["lock", "read", "write"];
    expect(steps).toEqual([...lockedWrite, ...lockedWrite, ...lockedWrite]);
    expect(trades).toHaveLength(0);
  });

  test("should reject a sell that exceeds the holdings", async () => {
    await create();

    const response = await create({ side: "SELL", quantity: 2 });

    expect(response.statusCode).toBe(400);
    expect(trades).toHaveLength(1);
  });

  test("should calculate the gain from only the assets with a price", async () => {
    assets = [asset("gold"), asset("silver", 200)];
    trades = [
      { assetId: "gold", unitPriceEur: 900 },
      { assetId: "silver", unitPriceEur: 100 },
    ].map((t) => ({
      ...t,
      id: t.assetId,
      side: "BUY",
      date: new Date("2026-01-05"),
      createdAt: new Date("2026-01-05"),
      quantity: new Prisma.Decimal(1),
      fees: 0,
    }));

    const response = await app.inject({ url: "/dashboard/investments" });

    expect(response.json().summary).toEqual({
      totalInvestedEur: 1000,
      pricedCostBasisEur: 100,
      currentValueEur: 200,
      unrealizedGainEur: 100,
      unrealizedGainPct: 100,
      realizedGainEur: 0,
      valuationComplete: false,
    });
    expect(response.json().byClass[0]).toMatchObject({
      costBasisEur: 1000,
      pricedCostBasisEur: 100,
    });
  });
});
