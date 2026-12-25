export type PricesConfig = {
  coingeckoApiKey: string | null;
  twelveDataApiKey: string | null;
  metalsApiKey: string | null;
};

let cached: PricesConfig | null = null;

export const getPricesConfig = (): PricesConfig => {
  if (cached) return cached;
  cached = {
    coingeckoApiKey: process.env.COINGECKO_API_KEY || null,
    twelveDataApiKey: process.env.TWELVE_DATA_API_KEY || null,
    metalsApiKey: process.env.METALS_API_KEY || null,
  };
  return cached;
};
