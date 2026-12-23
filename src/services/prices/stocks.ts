// ETF / stock prices via Twelve Data (free tier, requires TWELVE_DATA_API_KEY).
// providerRef is the ticker (e.g. "VWCE", "AAPL"). Returns the price in the
// asset's native currency; index.ts converts to USD/EUR via fx.ts.
// https://twelvedata.com/docs

import { getPricesConfig } from "./config";
import { AssetRef, NativePrice, PriceProviderClient } from "./types";
import { fetchJson, getPricesOneByOne, isToday, toIsoDate } from "./util";

const BASE = "https://api.twelvedata.com";

// Twelve Data can report an error (e.g. a used-up quota) with HTTP status 200.
const fetchTwelveData = async <T>(url: string): Promise<T> => {
  const data = await fetchJson<T & { status?: string; message?: string }>(url);
  if (data.status === "error") {
    throw new Error(`Twelve Data error: ${data.message ?? "unknown"}`);
  }
  return data;
};

const getPrice = async (
  asset: AssetRef,
  date?: Date,
): Promise<NativePrice | null> => {
  const key = getPricesConfig().twelveDataApiKey;
  if (!key) return null;

  if (!date || isToday(date)) {
    const url = `${BASE}/price?symbol=${encodeURIComponent(asset.providerRef)}&apikey=${key}`;
    const data = await fetchTwelveData<{ price?: string }>(url);
    const price = data.price ? Number(data.price) : NaN;
    if (!Number.isFinite(price)) return null;
    return { priceNative: price, currency: asset.nativeCurrency };
  }

  const day = toIsoDate(date);
  const url = `${BASE}/time_series?symbol=${encodeURIComponent(asset.providerRef)}&interval=1day&start_date=${day}&end_date=${day}&apikey=${key}`;
  const data = await fetchTwelveData<{ values?: { close: string }[] }>(url);
  const close = data.values?.[0]?.close;
  const price = close ? Number(close) : NaN;
  if (!Number.isFinite(price)) return null;
  return { priceNative: price, currency: asset.nativeCurrency };
};

export const stocksProvider: PriceProviderClient = {
  getPrice,
  getCurrentPrices: (assets, onError) =>
    getPricesOneByOne(assets, getPrice, onError),
  isConfigured: () => getPricesConfig().twelveDataApiKey !== null,
};
