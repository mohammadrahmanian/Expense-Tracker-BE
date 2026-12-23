// FX rates via Frankfurter (ECB reference rates, free, no API key).
// https://www.frankfurter.app — supports EUR/USD and other major currencies.
// Weekends/holidays resolve to the most recent business day's rate.

import { fetchJson, toIsoDate } from "./util";

const BASE = "https://api.frankfurter.app";

export const getFxRate = async (
  from: string,
  to: string,
  date?: Date,
): Promise<number> => {
  if (from === to) return 1;
  const path = date ? toIsoDate(date) : "latest";
  const url = `${BASE}/${path}?from=${from}&to=${to}`;
  const data = await fetchJson<{ rates?: Record<string, number> }>(url);
  const rate = data.rates?.[to];
  if (typeof rate !== "number") {
    throw new Error(`No FX rate ${from}->${to} for ${path}`);
  }
  return rate;
};

// Convert a native-currency price to USD and EUR, returning the native->EUR
// rate used (for audit). One fetch per target; from===to short-circuits to 1.
export const toUsdEur = async (
  priceNative: number,
  nativeCurrency: string,
  date?: Date,
): Promise<{ priceUsd: number; priceEur: number; fxRateToEur: number }> => {
  const [eurRate, usdRate] = await Promise.all([
    getFxRate(nativeCurrency, "EUR", date),
    getFxRate(nativeCurrency, "USD", date),
  ]);
  return {
    priceUsd: priceNative * usdRate,
    priceEur: priceNative * eurRate,
    fxRateToEur: eurRate,
  };
};
