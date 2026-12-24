import { captureException } from "@sentry/node";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { AssetRef } from "./types";

vi.mock("@sentry/node", () => ({ captureException: vi.fn() }));

const asset = (
  id: string,
  provider: AssetRef["provider"],
  providerRef = id,
): AssetRef => ({
  id,
  provider,
  providerRef,
  nativeCurrency: "EUR",
  assetClass: "ETF",
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });
const yahooPrice = (price: number) =>
  json({
    chart: {
      result: [{ meta: { currency: "EUR", regularMarketPrice: price } }],
    },
  });

// FX requests return a rate of 1.1; every other URL goes to `respond`.
const mockFetch = (respond: (url: string) => Response) =>
  vi.stubGlobal("fetch", async (url: string) => {
    const { hostname, searchParams } = new URL(url);
    if (hostname.includes("frankfurter")) {
      return json({ rates: { [searchParams.get("to")!]: 1.1 } });
    }
    return respond(url);
  });

const refresh = async (assets: AssetRef[]) => {
  const { refreshAssetPrices } = await import("./index");
  const errors: Record<string, string> = {};
  const prices = await refreshAssetPrices(assets, (id, error) => {
    errors[id] = String(error);
  });
  return { priced: [...prices.keys()], errors };
};

describe("price providers", () => {
  beforeEach(() => {
    vi.resetModules(); // the provider config is memoized
    vi.clearAllMocks();
    vi.stubEnv("TWELVE_DATA_API_KEY", "test-key");
    vi.stubEnv("METALS_API_KEY", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  test("should keep the other prices when one asset fails", async () => {
    mockFetch((url) => (url.includes("BAD") ? json({}, 404) : yahooPrice(10)));

    const { priced, errors } = await refresh([
      asset("a", "YAHOO", "A.DE"),
      asset("bad", "YAHOO", "BAD.DE"),
      asset("b", "YAHOO", "B.DE"),
    ]);

    expect(priced).toEqual(["a", "b"]);
    expect(Object.keys(errors)).toEqual(["bad"]);
  });

  test("should report a Twelve Data error sent with status 200", async () => {
    mockFetch(() => json({ status: "error", code: 429, message: "No credits" }));

    const { priced, errors } = await refresh([asset("SPY", "TWELVE_DATA")]);

    expect(priced).toEqual([]);
    expect(errors.SPY).toContain("No credits");
  });

  test("should report an asset for which the provider has no price", async () => {
    mockFetch(() => json({}));

    const { errors } = await refresh([asset("doge", "COINGECKO")]);

    expect(errors.doge).toContain("COINGECKO returned no price");
  });

  test("should not report assets when the API key is missing", async () => {
    mockFetch(() => json({}, 500));

    expect(await refresh([asset("gold", "METALS")])).toEqual({
      priced: [],
      errors: {},
    });
  });

  test("should get the ETF price of a past day, without a correction for later splits", async () => {
    // As in the real API, a range does not include its end date, and prices
    // are corrected for splits by default.
    mockFetch((url) => {
      const query = new URL(url).searchParams;
      const day = "2025-06-16";
      const inRange =
        query.get("start_date")! <= day && day < query.get("end_date")!;
      const close = query.get("adjust") === "none" ? "198.42" : "49.605";
      return query.get("date") === day || inRange
        ? json({ values: [{ datetime: day, close }], status: "ok" })
        : json({ status: "error", code: 400, message: "No data" });
    });
    const { getQuote } = await import("./index");

    const quote = await getQuote(
      asset("SPY", "TWELVE_DATA"),
      new Date("2025-06-16"),
    );

    expect(quote?.unitPriceNative).toBe(198.42);
  });

  test("should get the metal price of a past day, or null without one", async () => {
    vi.stubEnv("METALS_API_KEY", "test-key");
    const goldPrices = { "2025-06-15": 3400, "2025-06-16": 3432.5 };
    mockFetch((url) => {
      const { pathname, searchParams } = new URL(url);
      if (!pathname.endsWith("/timeseries")) {
        return json({ metals: { gold: 4000 } });
      }
      const rates = Object.entries(goldPrices)
        .filter(([day]) => day >= searchParams.get("start_date")!)
        .filter(([day]) => day <= searchParams.get("end_date")!)
        .map(([day, gold]) => [day, { metals: { gold } }]);
      return json({ rates: Object.fromEntries(rates) });
    });
    const { getQuote } = await import("./index");
    const gold = asset("gold", "METALS");

    const quote = await getQuote(gold, new Date("2025-06-16"));
    const missing = await getQuote(gold, new Date("2025-06-17"));

    expect(quote).toMatchObject({
      unitPriceNative: 3432.5,
      nativeCurrency: "USD",
    });
    expect(missing).toBeNull();
  });

  test("should use the current price and rate when the user's day is ahead of UTC", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-05T23:30Z") });
    // The providers have no data for a day that has not started in UTC.
    vi.stubGlobal("fetch", async (input: string) => {
      const { hostname, pathname, searchParams } = new URL(input);
      if (hostname.includes("frankfurter")) {
        return pathname === "/latest"
          ? json({ rates: { [searchParams.get("to")!]: 1.1 } })
          : json({}, 404);
      }
      return searchParams.has("period1") ? json({}, 404) : yahooPrice(10);
    });
    const { getQuote } = await import("./index");

    const quote = await getQuote(asset("a", "YAHOO"), new Date("2026-01-06"));
    const later = await getQuote(asset("a", "YAHOO"), new Date("2026-01-07"));

    expect(quote).toMatchObject({ unitPriceEur: 10, unitPriceUsd: 11 });
    expect(later).toBeNull();

    // Before 10:00 UTC, the next day has not started in any time zone.
    vi.setSystemTime(new Date("2026-01-05T09:59Z"));
    const early = await getQuote(asset("a", "YAHOO"), new Date("2026-01-06"));
    expect(early).toBeNull();
  });

  test("should send a quote failure to Sentry and return null", async () => {
    mockFetch(() => json({}, 429));
    const { getQuote } = await import("./index");

    expect(await getQuote(asset("a", "YAHOO"))).toBeNull();
    expect(captureException).toHaveBeenCalledOnce();
  });
});
