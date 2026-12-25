import { getPricesConfig } from "./config";
import { AssetRef, NativePrice, PriceProviderClient } from "./types";
import { fetchJson, isCurrentDay, toIsoDate } from "./util";

const BASE = "https://api.metals.dev/v1";

const fetchLatestMetals = async (
  key: string,
): Promise<Record<string, number>> => {
  const url = `${BASE}/latest?api_key=${key}&currency=USD&unit=toz`;
  const data = await fetchJson<{ metals?: Record<string, number> }>(url);
  return data.metals ?? {};
};

const fetchMetalsOfDay = async (
  key: string,
  date: Date,
): Promise<Record<string, number>> => {
  const day = toIsoDate(date);
  const previousDay = toIsoDate(new Date(date.getTime() - 24 * 60 * 60 * 1000));
  const url = `${BASE}/timeseries?api_key=${key}&start_date=${previousDay}&end_date=${day}`;
  const data = await fetchJson<{
    rates?: Record<string, { metals?: Record<string, number> }>;
  }>(url);
  return data.rates?.[day]?.metals ?? {};
};

const getCurrentPrices = async (
  assets: AssetRef[],
): Promise<Map<string, NativePrice>> => {
  const map = new Map<string, NativePrice>();
  const key = getPricesConfig().metalsApiKey;
  if (!key || assets.length === 0) return map;
  const metals = await fetchLatestMetals(key);
  for (const asset of assets) {
    const price = metals[asset.providerRef];
    if (typeof price === "number") {
      map.set(asset.id, { priceNative: price, currency: "USD" });
    }
  }
  return map;
};

const getPrice = async (
  asset: AssetRef,
  date?: Date,
): Promise<NativePrice | null> => {
  const key = getPricesConfig().metalsApiKey;
  if (!key) return null;
  const metals =
    date && !isCurrentDay(date)
      ? await fetchMetalsOfDay(key, date)
      : await fetchLatestMetals(key);
  const price = metals[asset.providerRef];
  if (typeof price !== "number") return null;
  return { priceNative: price, currency: "USD" };
};

export const metalsProvider: PriceProviderClient = {
  getPrice,
  getCurrentPrices,
  isConfigured: () => getPricesConfig().metalsApiKey !== null,
};
