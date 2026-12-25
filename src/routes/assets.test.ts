import FastifyAuth from "@fastify/auth";
import Fastify, { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { assetQuoteSchema, assetSchema } from "../schemas/asset";
import { errorSchema } from "../schemas/error";
import { assetsRoutes } from "./assets";

vi.mock("@sentry/node", () => ({ captureException: vi.fn() }));

describe("asset quote", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // Stands in for Yahoo Finance and Frankfurter. It has a price for each day.
    const meta = { currency: "EUR", regularMarketPrice: 10 };
    const indicators = { quote: [{ close: [10] }] };
    const body = {
      rates: { USD: 1.1 },
      chart: { result: [{ meta, indicators }] },
    };
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(body)));

    app = Fastify();
    app.decorate("prisma", {
      asset: {
        findUnique: async () => ({
          id: "etf",
          provider: "YAHOO",
          providerRef: "ETF.DE",
          nativeCurrency: "EUR",
          assetClass: "ETF",
          isActive: true,
        }),
      },
    } as never);
    app.decorate("verifyToken", async () => {});
    app.register(FastifyAuth);
    app.addSchema(assetSchema);
    app.addSchema(assetQuoteSchema);
    app.addSchema(errorSchema);
    app.register(assetsRoutes);
    await app.ready();
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    await app.close();
  });

  test("should give a quote for the next day only when it has started in a time zone", async () => {
    const quoteAt = (now: string) => {
      vi.setSystemTime(new Date(now));
      return app.inject("/assets/etf/quote?date=2026-01-06");
    };

    const early = await quoteAt("2026-01-05T09:59Z");
    const started = await quoteAt("2026-01-05T10:00Z");

    expect(early.statusCode).toBe(400);
    expect(early.json().message).toBe("date must not be in the future");
    expect(started.statusCode).toBe(200);
    expect(started.json()).toMatchObject({ available: true, unitPriceEur: 10 });
  });

  test("should reject a day that does not exist", async () => {
    const response = await app.inject("/assets/etf/quote?date=2025-02-30");

    expect(response.statusCode).toBe(400);
  });

  test("should give a quote for a later time on the current day", async () => {
    vi.setSystemTime(new Date("2026-01-05T00:00Z"));

    const response = await app.inject(
      "/assets/etf/quote?date=2026-01-05T23:59:00Z",
    );

    expect(response.statusCode).toBe(200);
    expect(response.json().available).toBe(true);
  });
});
