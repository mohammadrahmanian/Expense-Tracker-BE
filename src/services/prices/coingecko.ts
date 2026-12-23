// Crypto prices via CoinGecko (free, no API key). providerRef is the CoinGecko
// coin id (e.g. "bitcoin"). Returns USD and EUR directly, so no FX call needed.
// https://docs.coingecko.com/reference/introduction

import { getPricesConfig } from "./config";
import { AssetRef, NativePrice, PriceProviderClient } from "./types";
import { fetchJson, formatDdMmYyyy, isToday } from "./util";

const BASE = "https://api.coingecko.com/api/v3";

// A demo API key (optional) is sent as a header; it lifts the historical
// endpoint's 401 and raises rate limits.
const authHeaders = (): Record<string, string> => {
  const key = getPricesConfig().coingeckoApiKey;
  return key ? { "x-cg-demo-api-key": key } : {};
};

const getCurrentPrices = async (
  assets: AssetRef[],
): Promise<Map<string, NativePrice>> => {
  const map = new Map<string, NativePrice>();
  if (assets.length === 0) return map;
  const ids = assets.map((a) => a.providerRef).join(",");
  const url = `${BASE}/simple/price?ids=${encodeURIComponent(ids)}&vs_currencies=usd,eur`;
  const data = await fetchJson<Record<string, { usd?: number; eur?: number }>>(
    url,
    { headers: authHeaders() },
  );
  for (const asset of assets) {
    const entry = data[asset.providerRef];
    if (entry && typeof entry.usd === "number" && typeof entry.eur === "number") {
      map.set(asset.id, {
        priceNative: entry.usd,
        currency: "USD",
        priceUsd: entry.usd,
        priceEur: entry.eur,
      });
    }
  }
  return map;
};

const getPrice = async (
  asset: AssetRef,
  date?: Date,
): Promise<NativePrice | null> => {
  if (!date || isToday(date)) {
    const map = await getCurrentPrices([asset]);
    return map.get(asset.id) ?? null;
  }
  const url = `${BASE}/coins/${encodeURIComponent(asset.providerRef)}/history?date=${formatDdMmYyyy(date)}&localization=false`;
  const data = await fetchJson<{
    market_data?: { current_price?: { usd?: number; eur?: number } };
  }>(url, { headers: authHeaders() });
  const cp = data.market_data?.current_price;
  if (!cp || typeof cp.usd !== "number" || typeof cp.eur !== "number") {
    return null;
  }
  return {
    priceNative: cp.usd,
    currency: "USD",
    priceUsd: cp.usd,
    priceEur: cp.eur,
  };
};

export const coingeckoProvider: PriceProviderClient = {
  getPrice,
  getCurrentPrices,
};
