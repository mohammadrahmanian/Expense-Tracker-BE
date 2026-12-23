// Memoized provider config. Modeled on getOAuthConfig() in src/mcp/oauth/config.ts.
// Keys are optional: a missing key degrades that asset class to manual price
// entry rather than crashing the app.

export type PricesConfig = {
  // CoinGecko current prices work without a key; historical prices require a
  // (free) demo key. Optional.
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
