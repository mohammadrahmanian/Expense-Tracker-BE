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

  test("should send a quote failure to Sentry and return null", async () => {
    mockFetch(() => json({}, 429));
    const { getQuote } = await import("./index");

    expect(await getQuote(asset("a", "YAHOO"))).toBeNull();
    expect(captureException).toHaveBeenCalledOnce();
  });
});
