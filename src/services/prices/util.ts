// Small shared helpers for the price providers.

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

export const isToday = (date: Date): boolean => {
  const now = new Date();
  return date.toISOString().slice(0, 10) === now.toISOString().slice(0, 10);
};

// CoinGecko's history endpoint wants dd-mm-yyyy.
export const formatDdMmYyyy = (date: Date): string => {
  const iso = date.toISOString().slice(0, 10); // yyyy-mm-dd
  const [y, m, d] = iso.split("-");
  return `${d}-${m}-${y}`;
};

export const toIsoDate = (date: Date): string => date.toISOString().slice(0, 10);
