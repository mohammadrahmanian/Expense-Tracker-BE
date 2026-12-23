// ETF / stock prices via Yahoo Finance's public chart endpoint. No API key —
// used for EU-listed ETFs that paid tiers gate elsewhere. Unofficial API:
// Yahoo returns 429 without a browser-like User-Agent, and the endpoint can
// change without notice; any failure falls back to manual entry via getQuote.
// providerRef is the Yahoo symbol including exchange suffix (e.g. "VWCE.DE",
// "IWDA.AS").

import { AssetRef, NativePrice, PriceProviderClient } from "./types";
import { fetchJson, isToday, toIsoDate } from "./util";

const BASE = "https://query1.finance.yahoo.com/v8/finance/chart";
const HEADERS = { "User-Agent": "Mozilla/5.0" };

type ChartResponse = {
  chart?: {
    result?: {
      meta?: { currency?: string; regularMarketPrice?: number };
      indicators?: { quote?: { close?: (number | null)[] }[] };
    }[];
  };
};

// London-listed instruments are quoted in pence ("GBp"/"GBX"); convert to
// pounds so the FX conversion isn't off by 100x.
const toNativePrice = (price: number, currency: string): NativePrice =>
  currency === "GBp" || currency === "GBX"
    ? { priceNative: price / 100, currency: "GBP" }
    : { priceNative: price, currency };

const getPrice = async (
  asset: AssetRef,
  date?: Date,
): Promise<NativePrice | null> => {
  const symbol = encodeURIComponent(asset.providerRef);

  if (!date || isToday(date)) {
    const url = `${BASE}/${symbol}?interval=1d&range=1d`;
    const data = await fetchJson<ChartResponse>(url, { headers: HEADERS });
    const meta = data.chart?.result?.[0]?.meta;
    const price = meta?.regularMarketPrice;
    if (typeof price !== "number" || !Number.isFinite(price)) return null;
    return toNativePrice(price, meta?.currency ?? asset.nativeCurrency);
  }

  // Historical: the daily bar inside [midnight, midnight+24h) UTC of that day.
  // Non-trading days (weekends, holidays) have no bar -> null -> manual entry.
  const from = Math.floor(new Date(toIsoDate(date)).getTime() / 1000);
  const to = from + 86400;
  const url = `${BASE}/${symbol}?interval=1d&period1=${from}&period2=${to}`;
  const data = await fetchJson<ChartResponse>(url, { headers: HEADERS });
  const result = data.chart?.result?.[0];
  const close = result?.indicators?.quote?.[0]?.close?.[0];
  if (typeof close !== "number" || !Number.isFinite(close)) return null;
  return toNativePrice(close, result?.meta?.currency ?? asset.nativeCurrency);
};

const getCurrentPrices = async (
  assets: AssetRef[],
): Promise<Map<string, NativePrice>> => {
  const map = new Map<string, NativePrice>();
  for (const asset of assets) {
    const price = await getPrice(asset);
    if (price) map.set(asset.id, price);
  }
  return map;
};

export const yahooProvider: PriceProviderClient = {
  getPrice,
  getCurrentPrices,
};
