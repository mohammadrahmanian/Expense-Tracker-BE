// ETF / stock prices via Twelve Data (free tier, requires TWELVE_DATA_API_KEY).
// providerRef is the ticker (e.g. "VWCE", "AAPL"). Returns the price in the
// asset's native currency; index.ts converts to USD/EUR via fx.ts.
// https://twelvedata.com/docs

import { getPricesConfig } from "./config";
import { AssetRef, NativePrice, PriceProviderClient } from "./types";
import { fetchJson, isToday, toIsoDate } from "./util";

const BASE = "https://api.twelvedata.com";

const getPrice = async (
  asset: AssetRef,
  date?: Date,
): Promise<NativePrice | null> => {
  const key = getPricesConfig().twelveDataApiKey;
  if (!key) return null;

  if (!date || isToday(date)) {
    const url = `${BASE}/price?symbol=${encodeURIComponent(asset.providerRef)}&apikey=${key}`;
    const data = await fetchJson<{ price?: string }>(url);
    const price = data.price ? Number(data.price) : NaN;
    if (!Number.isFinite(price)) return null;
    return { priceNative: price, currency: asset.nativeCurrency };
  }

  const day = toIsoDate(date);
  const url = `${BASE}/time_series?symbol=${encodeURIComponent(asset.providerRef)}&interval=1day&start_date=${day}&end_date=${day}&apikey=${key}`;
  const data = await fetchJson<{ values?: { close: string }[] }>(url);
  const close = data.values?.[0]?.close;
  const price = close ? Number(close) : NaN;
  if (!Number.isFinite(price)) return null;
  return { priceNative: price, currency: asset.nativeCurrency };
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

export const stocksProvider: PriceProviderClient = {
  getPrice,
  getCurrentPrices,
};
