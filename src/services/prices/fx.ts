import { fetchJson, isCurrentDay, toIsoDate } from "./util";

const BASE = "https://api.frankfurter.app";

export const getFxRate = async (
  from: string,
  to: string,
  date?: Date,
): Promise<number> => {
  if (from === to) return 1;
  const path = date && !isCurrentDay(date) ? toIsoDate(date) : "latest";
  const url = `${BASE}/${path}?from=${from}&to=${to}`;
  const data = await fetchJson<{ rates?: Record<string, number> }>(url);
  const rate = data.rates?.[to];
  if (typeof rate !== "number") {
    throw new Error(`No FX rate ${from}->${to} for ${path}`);
  }
  return rate;
};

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
