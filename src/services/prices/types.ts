// The subset of an Asset a provider needs to fetch its price. Kept structural
// (not the Prisma model) so providers stay decoupled from the DB layer.
export type AssetRef = {
  id: string;
  provider: "COINGECKO" | "TWELVE_DATA" | "METALS" | "YAHOO";
  providerRef: string;
  nativeCurrency: string;
  assetClass: "CRYPTO" | "ETF" | "COMMODITY";
};

// A raw price from a provider, in the asset's native quote currency. Providers
// that already return USD/EUR (CoinGecko) set them here so no FX call is needed.
export type NativePrice = {
  priceNative: number;
  currency: string;
  priceUsd?: number;
  priceEur?: number;
};

// A normalized quote (native + USD + EUR + the native->EUR rate used), ready to
// snapshot onto an InvestmentTransaction.
export type PriceQuote = {
  unitPriceNative: number;
  nativeCurrency: string;
  unitPriceUsd: number;
  unitPriceEur: number;
  fxRateToEur: number;
  source: "PROVIDER";
};

export type PriceErrorHandler = (assetId: string, error: unknown) => void;

export interface PriceProviderClient {
  // Current (date omitted/today) or historical native-currency price for one
  // asset. Returns null when the provider can't price it (e.g. missing API key,
  // unsupported historical date) — callers fall back to manual entry.
  getPrice(asset: AssetRef, date?: Date): Promise<NativePrice | null>;
  // Batch current prices, keyed by asset id. Providers that support batching
  // (CoinGecko, metals) do it in one call; others loop and report each failed
  // asset via onError, so the other assets still get a price.
  getCurrentPrices(
    assets: AssetRef[],
    onError?: PriceErrorHandler,
  ): Promise<Map<string, NativePrice>>;
  // False when a required API key is missing. Omitted when no key is required.
  isConfigured?(): boolean;
}
