import FastifyAuth from "@fastify/auth";
import Fastify, { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { assetSchema } from "../schemas/asset";
import { errorSchema } from "../schemas/error";
import { investmentSchema } from "../schemas/investment";
import { dashboardRoutes } from "./dashboard";
import { investmentsRoutes } from "./investments";

vi.mock("@sentry/node", () => ({ captureException: vi.fn() }));

const asset = (id: string, latestPriceEur: number | null = null) => ({
  id,
  symbol: id,
  name: id,
  assetClass: "COMMODITY",
  nativeCurrency: "USD",
  provider: "YAHOO",
  providerRef: id,
  isActive: true,
  latestPriceEur,
});

type Market = {
  usdPrice: Record<string, number>;
  usdPerEur: Record<string, number>;
};

// Stands in for Yahoo Finance and Frankfurter. A day without data returns 404.
const stubMarket = (market: Market) =>
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status });

    if (url.hostname.includes("frankfurter")) {
      const rate = market.usdPerEur[url.pathname.slice(1)];
      if (!rate) return json({}, 404);
      const to = url.searchParams.get("to")!;
      return json({ rates: { [to]: to === "USD" ? rate : 1 / rate } });
    }

    const from = Number(url.searchParams.get("period1"));
    const price =
      market.usdPrice[new Date(from * 1000).toISOString().slice(0, 10)];
    if (!price) return json({}, 404);
    const quote = [{ close: [price] }];
    return json({
      chart: { result: [{ meta: { currency: "USD" }, indicators: { quote } }] },
    });
  });

describe("investments", () => {
  let app: FastifyInstance;
  let assets: ReturnType<typeof asset>[];
  let trades: any[];
  let market: Market;

  beforeEach(async () => {
    assets = [asset("gold")];
    trades = [];
    market = {
      usdPrice: { "2026-01-05": 200, "2025-06-15": 160 },
      usdPerEur: { "2026-01-05": 1.25, "2025-06-15": 1.6 },
    };
    stubMarket(market);

    const withAsset = (trade: any) => ({
      ...trade,
      asset: assets.find((a) => a.id === trade.assetId),
    });
    const trade = {
      findMany: async ({ where }: any) => {
        const rows = trades
          .filter((t) => t.userId === where.userId)
          .filter((t) => !where.assetId || t.assetId === where.assetId)
          .filter((t) => t.id !== where.NOT?.id)
          .map(withAsset);
        // Gives a concurrent request the time to read the same rows.
        await new Promise((resolve) => setTimeout(resolve, 5));
        return rows;
      },
      count: async () => trades.length,
      findUnique: async ({ where }: any) => {
        const row = trades.find((t) => t.id === where.id);
        return row ? withAsset(row) : null;
      },
      create: async ({ data: { user, asset, ...data } }: any) => {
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
        const row = trades.find((t) => t.id === where.id);
        for (const [key, value] of Object.entries(data)) {
          if (value !== undefined) row[key] = value;
        }
        return withAsset(row);
      },
      delete: async ({ where }: any) => {
        trades = trades.filter((t) => t.id !== where.id);
      },
    };
    // As in PostgreSQL, a row lock is held until its transaction ends.
    let lastLock = Promise.resolve();
    const db = { investmentTransaction: trade };
    const $transaction = async (run: any) => {
      let release = () => {};
      const $queryRaw = async (sql: TemplateStringsArray) => {
        if (!/FOR (NO KEY )?UPDATE/.test(sql.join("?"))) return;
        const previous = lastLock;
        lastLock = new Promise((resolve) => (release = resolve));
        await previous;
      };
      try {
        return await run({ ...db, $queryRaw });
      } finally {
        release();
      }
    };

    app = Fastify();
    app.decorate("prisma", {
      ...db,
      asset: {
        findUnique: async ({ where }: any) =>
          assets.find((a) => a.id === where.id) ?? null,
      },
      $transaction,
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

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    await app.close();
  });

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
  const sell = (quantity: number) => create({ side: "SELL", quantity });
  const edit = (id: string, payload: object) =>
    app.inject({ method: "PUT", url: `/investments/${id}`, payload });
  const remove = (id: string) =>
    app.inject({ method: "DELETE", url: `/investments/${id}` });
  const list = async () => (await app.inject("/investments")).json().items;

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
    });

    test("should keep all the prices that the client sends, without an exchange rate", async () => {
      market.usdPerEur = {};
      const prices = {
        unitPriceEur: 3000,
        unitPriceUsd: 3300,
        unitPriceNative: 3300,
        fxRateToEur: 0.9,
      };

      expect((await create(prices)).json()).toMatchObject(prices);
    });

    test("should reject the trade when no exchange rate is available", async () => {
      market.usdPerEur = {};

      const response = await create();

      expect(response.statusCode).toBe(400);
      expect(response.json().message).toContain("Exchange rate unavailable");
      expect(await list()).toHaveLength(0);
    });

    test.each([
      { unitPriceUsd: 3300 },
      { unitPriceNative: 3300 },
      { nativeCurrency: "USD" },
      { fxRateToEur: 0.9 },
    ])("should reject a trade with %o but no EUR price", async (price) => {
      const response = await create({ unitPriceEur: undefined, ...price });

      expect(response.statusCode).toBe(400);
      expect(response.json().message).toContain("unitPriceEur is required");
      expect(await list()).toHaveLength(0);
    });

    test("should reject prices that give an exchange rate out of range", async () => {
      const prices = {
        unitPriceEur: 1e12,
        unitPriceUsd: 1,
        unitPriceNative: 1e-8,
      };
      const created = await create(prices);
      await create();
      const edited = await edit("trade-1", prices);

      expect([created.statusCode, edited.statusCode]).toEqual([400, 400]);
      expect(created.json().message).toContain("too large");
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
      ["nativeCurrency", { nativeCurrency: "EUR" }],
    ])("should reject an edit of only %s", async (_, body) => {
      await create();

      const response = await edit("trade-1", body);

      expect(response.statusCode).toBe(400);
      expect(response.json().message).toContain("unitPriceEur is required");
      expect((await list())[0]).toMatchObject({
        unitPriceEur: 3000,
        unitPriceUsd: 3750,
        unitPriceNative: 3750,
        fxRateToEur: 0.8,
      });
    });

    test("should change the currency together with the price", async () => {
      await create();

      const response = await edit("trade-1", {
        unitPriceEur: 4000,
        nativeCurrency: "EUR",
      });

      expect(response.json()).toMatchObject({
        nativeCurrency: "EUR",
        unitPriceNative: 4000,
        unitPriceUsd: 5000,
        fxRateToEur: 1,
      });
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

      const response = await edit("trade-1", { date: "2025-06-15" });

      expect(response.json()).toMatchObject({
        unitPriceEur: 100,
        unitPriceUsd: 160,
        priceSource: "PROVIDER",
      });
    });

    test("should reject the new day when the provider has no price", async () => {
      await create({ unitPriceEur: undefined });
      delete market.usdPrice["2025-06-15"];

      const response = await edit("trade-1", { date: "2025-06-15" });

      expect(response.statusCode).toBe(400);
      expect(response.json().message).toContain("for the new date");
      expect((await list())[0].date).toBe("2026-01-05T00:00:00.000Z");
    });

    test("should keep the provider price when the day stays the same", async () => {
      await create({ unitPriceEur: undefined });
      market.usdPrice["2026-01-05"] = 500;

      const response = await edit("trade-1", { date: "2026-01-05T15:00:00Z" });

      expect(response.json().unitPriceEur).toBe(160);
    });

    test("should accept only one of a new day and a new price sent at the same time", async () => {
      await create({ unitPriceEur: undefined });

      const responses = await Promise.all([
        edit("trade-1", { date: "2025-06-15" }),
        edit("trade-1", { unitPriceEur: 4000 }),
      ]);

      expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 400]);
      const accepted = responses.find((r) => r.statusCode === 200)!;
      expect((await list())[0]).toEqual(accepted.json());
    });

    test("should accept two new times on the same day sent at the same time", async () => {
      await create({ unitPriceEur: undefined });

      const responses = await Promise.all([
        edit("trade-1", { date: "2026-01-05T10:00:00Z" }),
        edit("trade-1", { date: "2026-01-05T15:00:00Z" }),
      ]);

      expect(responses.map((r) => r.statusCode)).toEqual([200, 200]);
      const [stored] = await list();
      expect(stored.unitPriceEur).toBe(160);
      expect([
        "2026-01-05T10:00:00.000Z",
        "2026-01-05T15:00:00.000Z",
      ]).toContain(stored.date);
    });

    test("should keep a manual price when the day changes", async () => {
      await create({ unitPriceEur: 90 });

      const response = await edit("trade-1", { date: "2025-06-15" });

      expect(response.json().unitPriceEur).toBe(90);
    });
  });

  describe("limits", () => {
    // So that a missing rate is not the reason for a rejected date.
    beforeEach(() => {
      market.usdPerEur["2026-01-01"] = 1.25;
      market.usdPerEur["2999-01-01"] = 1.25;
    });

    test.each([
      ["a negative price", { unitPriceEur: -50 }],
      ["a null price", { unitPriceEur: null }],
      ["a price that is too large", { unitPriceEur: 1e18 }],
      ["a quantity that is stored as 0", { quantity: 1e-19 }],
      ["a quantity that is too large", { quantity: 1e20 }],
      ["a future date", { date: "2999-01-01" }],
      ["an incomplete date", { date: "2026" }],
      [
        "an invalid currency",
        { nativeCurrency: "usd&x=1", unitPriceUsd: 3300, unitPriceNative: 3300 },
      ],
    ])("should reject %s", async (_, body) => {
      expect((await create(body)).statusCode).toBe(400);
      expect(await list()).toHaveLength(0);
    });

    test("should accept a date with a time and a very small quantity", async () => {
      const response = await create({
        date: "2026-01-05T10:30:00.000Z",
        quantity: 0.00042,
      });

      expect(response.statusCode).toBe(201);
    });

    test("should accept the next day only when it has started in a time zone", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const createAt = async (now: string) => {
        vi.setSystemTime(new Date(now));
        const prices = { unitPriceUsd: 3300, unitPriceNative: 3300 };
        return (await create({ date: "2026-01-06", ...prices })).statusCode;
      };

      expect(await createAt("2026-01-05T09:59Z")).toBe(400);
      expect(await createAt("2026-01-05T10:00Z")).toBe(201);
    });

    test("should accept a later time on the current day", async () => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-05T00:00Z") });

      const response = await create({
        date: "2026-01-05T23:59:00Z",
        unitPriceUsd: 3300,
        unitPriceNative: 3300,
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

  test.each([
    ["two sells", () => sell(2), () => sell(2)],
    ["a sell and a smaller buy", () => sell(2), () => edit("trade-1", { quantity: 1 })],
    ["a sell and a deleted buy", () => sell(2), () => remove("trade-1")],
  ])("should accept only one of %s sent at the same time", async (_, a, b) => {
    await create({ quantity: 2 });

    const responses = await Promise.all([a(), b()]);

    const rejected = responses.filter((r) => r.statusCode >= 300);
    expect(rejected.map((r) => r.statusCode)).toEqual([400]);
    const held = (await list()).reduce(
      (sum: number, t: any) => sum + (t.side === "BUY" ? 1 : -1) * t.quantity,
      0,
    );
    expect(held).toBeGreaterThanOrEqual(0);
  });

  test.each(["limit=1.5", "offset=0.5"])("should reject %s", async (query) => {
    const response = await app.inject(`/investments?${query}`);

    expect(response.statusCode).toBe(400);
  });

  test("should delete a trade", async () => {
    await create();

    await remove("trade-1");

    expect(await list()).toHaveLength(0);
  });

  test("should reject a sell that exceeds the holdings", async () => {
    await create();

    const response = await sell(2);

    expect(response.statusCode).toBe(400);
    expect(await list()).toHaveLength(1);
  });

  test("should calculate the gain from only the assets with a price", async () => {
    assets = [asset("gold"), asset("silver", 200)];
    await create({ assetId: "gold", unitPriceEur: 900 });
    await create({ assetId: "silver", unitPriceEur: 100 });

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
