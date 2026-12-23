// Commodity / precious-metal prices via metals.dev (requires METALS_API_KEY).
// providerRef is the metal name (e.g. "gold", "silver"). Priced in USD per troy
// ounce; index.ts converts to EUR via fx.ts. The free tier serves current
// prices only, so historical requests return null (fall back to manual entry).
// https://metals.dev/

import { getPricesConfig } from "./config";
import { AssetRef, NativePrice, PriceProviderClient } from "./types";
import { fetchJson, isToday } from "./util";

const BASE = "https://api.metals.dev/v1";

// One call returns every metal, so cache it per invocation.
const fetchLatestMetals = async (
  key: string,
): Promise<Record<string, number>> => {
  const url = `${BASE}/latest?api_key=${key}&currency=USD&unit=toz`;
  const data = await fetchJson<{ metals?: Record<string, number> }>(url);
  return data.metals ?? {};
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
  if (date && !isToday(date)) return null; // historical not on free tier
  const metals = await fetchLatestMetals(key);
  const price = metals[asset.providerRef];
  if (typeof price !== "number") return null;
  return { priceNative: price, currency: "USD" };
};

export const metalsProvider: PriceProviderClient = {
  getPrice,
  getCurrentPrices,
  isConfigured: () => getPricesConfig().metalsApiKey !== null,
};
