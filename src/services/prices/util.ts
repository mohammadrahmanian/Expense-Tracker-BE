import { AssetRef, NativePrice, PriceErrorHandler } from "./types";

export const fetchJson = async <T>(
  url: string,
  opts: { timeoutMs?: number; headers?: Record<string, string> } = {},
): Promise<T> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 8000);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: opts.headers,
    });
    if (!res.ok) {
      throw new Error(
        `Request to ${new URL(url).host} failed with status ${res.status}`,
      );
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
};

// The time zone that is the furthest ahead of UTC is UTC+14.
const MAX_UTC_LEAD_MS = 14 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// Compares days, so each time of a day that has started in a time zone is valid.
export const isInFuture = (date: Date): boolean => {
  const lastStartedDay = Math.floor((Date.now() + MAX_UTC_LEAD_MS) / DAY_MS);
  return Math.floor(date.getTime() / DAY_MS) > lastStartedDay;
};

// The next UTC day also counts when it can already be today in the user's time
// zone. Providers have no historical price for it yet.
export const isCurrentDay = (date: Date): boolean => {
  const now = Date.now();
  return [now, now + MAX_UTC_LEAD_MS].some(
    (time) => toIsoDate(new Date(time)) === toIsoDate(date),
  );
};

export const formatDdMmYyyy = (date: Date): string => {
  const iso = date.toISOString().slice(0, 10);
  const [y, m, d] = iso.split("-");
  return `${d}-${m}-${y}`;
};

export const toIsoDate = (date: Date): string => date.toISOString().slice(0, 10);

export const getPricesOneByOne = async (
  assets: AssetRef[],
  getPrice: (asset: AssetRef) => Promise<NativePrice | null>,
  onError?: PriceErrorHandler,
): Promise<Map<string, NativePrice>> => {
  const map = new Map<string, NativePrice>();
  for (const asset of assets) {
    try {
      const price = await getPrice(asset);
      if (price) map.set(asset.id, price);
    } catch (error) {
      onError?.(asset.id, error);
    }
  }
  return map;
};
